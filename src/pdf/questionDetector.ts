import type {
  ChoiceOption,
  DetectionStatus,
  InteractionConfig,
  InteractionType,
  InventoryRow,
  PageAnalysisStatus,
  Question,
  RelativeRegion,
  SourceRecognitionData,
  SubQuestion,
  Worksheet,
  WorksheetQualityIssue,
} from '../types/edu';
import { INTERACTION_META } from '../types/edu';
import { plainTextToRichHtml } from '../utils/sanitizeHtml';
import {
  auditVietnameseText,
  detectGarbledVietnameseText,
  filterCheckboxesOutsideIllustrations,
  type ParsedPdfPage,
  type PdfLayoutFeatures,
  type PdfTextLine,
} from './pdfParser';
import {
  INLINE_INSTRUCTION_START_RE,
  evaluateInstructionLikelihood,
  filterOptionColumnCheckboxes,
  isInstructionLine,
  normalizeInstructionCheckmarkGlyph,
  reconcileOptionsWithCrossValidation,
  separateInstructionFromBodyLines,
} from './instructionSeparator';
import { PARSER_ALGO_VERSION } from './recognitionCache';

export {
  evaluateInstructionLikelihood,
  filterOptionColumnCheckboxes,
  isInstructionLine,
  reconcileOptionsWithCrossValidation,
  separateInstructionFromBodyLines,
};

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36).slice(-4)}`;
}

const LESSON_RE =
  /^(?:BÀI|Bài|CHỦ ĐỀ|Chủ đề|TUẦN|Tuần|UNIT|Unit|THEME|Theme|LESSON|Lesson)\s+(\d+[A-Za-z]?)\s*[:.\-–]?\s*(.*)$/u;
// Allow optional punctuation after question number (e.g., "Câu 1.", "Câu 1:", "Câu 1 ", "Bài tập 2.")
const MAIN_Q_RE =
  /^(?:Câu|CÂU|Bài tập|BÀI TẬP|Bài|BÀI|Hoạt động|HOẠT ĐỘNG|Thực hành|THỰC HÀNH|Vận dụng|VẬN DỤNG|Exercise|Question|Task|Activity|Part)\s*(\d+[a-z]?)(?:\s*[:.)\-–]\s*|\s+)(.*)$/iu;
const MAIN_Q_BARE_RE =
  /^(?:Câu|CÂU|Bài tập|BÀI TẬP|Hoạt động|HOẠT ĐỘNG|Thực hành|THỰC HÀNH|Vận dụng|VẬN DỤNG|Exercise|Question|Task)\s*(\d+[a-z]?)\s*[:.)\-–]?\s*$/iu;
const NUM_Q_RE = /^(\d{1,2})[\.)\/]\s+(.{4,})$/u;
// Lowercase sub-question markers a), b), c) or a., b., c. (uppercase A. B. C. stay MCQ options)
const SUB_Q_RE = /^([a-eđ])[\.)]\s+(.+)$/u;
const NUM_SUB_Q_RE = /^([1-4])\)\s+(.+)$/u;

// Matches lettered options (A. B. C. D. or (A) (B)) OR checkbox/bullet/OCR-misread checkbox options
const LETTER_OPT_RE = /^(?:\(([A-E])\)|([A-E])[\.)])\s+(.+)$/u;

/**
 * Matches leading checkbox/radio symbols AND common Tesseract OCR misreads of empty square checkboxes:
 * `[L]`, `[J]`, `[I]`, `[1]`, `[l]`, `[|]`, `[C]`, `[O]`, `[0]`, `[_]`, `[]`, `[ ]`, `|_|`, `L]`, `J]`, `C]`, `|]`, `( )`, `☐`, `□`, `○`.
 * Deliberately excludes math intervals like `[0, 1]` or `[a; b]` (only 0–1 single checkbox char inside brackets)
 * and never strips leading real Vietnamese words like `Lan`.
 */
const OCR_CHECKBOX_PREFIX_RE =
  /^(?:[□☐▢⬜■▪▫○◯〇✓✔☑✘×•\-–—\uF06F\uF0A8\uF0FE\uF071]+|\[\s*[xX✓✔vVLJI1l|CO0_]?\s*\]|\(\s*[xX✓✔vV]?\s*\)|\|[_\s|]*\||[LJCI|]\s*\])\s*/u;
const OCR_ZERO_BOX_PREFIX_RE =
  /^[oO0]\s+(?=[A-ZÀÁẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬĐÈÉẺẼẸÊẾỀỂỄỆÌÍỈĨỊÒÓỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÙÚỦŨỤƯỨỪỬỮỰÝỲỶỸỴ])/u;

export function stripLeadingCheckboxArtifact(rawLine: string): { cleaned: string; hadMarker: boolean } {
  const norm = rawLine.replace(/\s+\|\s+/g, ' ').trim().normalize('NFC');
  const hadBox = OCR_CHECKBOX_PREFIX_RE.test(norm);
  const hadZero = !hadBox && OCR_ZERO_BOX_PREFIX_RE.test(norm);
  const cleaned = norm
    .replace(OCR_CHECKBOX_PREFIX_RE, '')
    .replace(OCR_ZERO_BOX_PREFIX_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { cleaned, hadMarker: hadBox || hadZero };
}

const CHECKBOX_OPT_RE =
  /^(?:[□☐▢⬜■▪▫○◯〇✓✔☑✘×•\-–—\uF06F\uF0A8\uF0FE\uF071]+|\[\s*[xX✓✔vVLJI1l|CO0_]?\s*\]|\(\s*[xX✓✔vV]?\s*\)|\|[_\s|]*\||[LJCI|]\s*\])\s*(.{2,})$|^[oO0]\s+([A-ZÀÁẢÃẠĂẮẰẲẴẶÂẤẦẨẪẬĐÈÉẺẼẸÊẾỀỂỄỆÌÍỈĨỊÒÓỎÕỌÔỐỒỔỖỘƠỚỜỞỠỢÙÚỦŨỤƯỨỪỬỮỰÝỲỶỸỴ].{2,})$/u;
// Split inline multiple-choice options even when PDF.js didn't insert `|`, e.g. `A. Màn hình   B. Bàn phím   C. Loa`
const INLINE_LETTER_SPLIT_RE = /\s+(?=(?:\([A-E]\)|[A-E][\.)])\s+)/u;

// Instruction detection, checkmark glyph normalization, and layout-aware separation are
// handled by the dedicated Instruction Separation Engine in `./instructionSeparator.ts`.

// Table/column header words to ignore when extracting True/False statements or matching rows
const TF_HEADER_RE =
  /^(?:(?:stt|tt)\s*\|?\s*)?(?:phát biểu|nội dung|câu|ý kiến|nhận định|statement)?\s*\|?\s*(?:đúng|đ|true|t)\s*\|?\s*(?:sai|s|false|f)$/iu;
const TF_TRAILING_MARKS_RE =
  /\s*(?:\|\s*)?(?:(?:đúng|đ|true|t)\s*\|?\s*(?:sai|s|false|f)|[□☐▢⬜○◯]\s*\|?\s*[□☐▢⬜○◯]?|\[\s*\]\s*\|?\s*\[\s*\]?)\s*$/iu;
const MATCH_HEADER_RE =
  /^(?:cột\s*[ab12]|cột\s*trái|cột\s*phải|column\s*[ab12]|stt|tt)(?:\s*(?:\||\/|\s{2,})\s*(?:cột\s*[ab12]|cột\s*trái|cột\s*phải|column\s*[ab12]|stt|tt))?$/iu;

interface ExtractedOptionCandidate {
  label: string;
  text: string;
  fromCheckbox: boolean;
  sourceLineIndex: number;
  consumedLineIndices?: number[];
  region?: RelativeRegion;
}

/** Slice page vector layout features belonging to a question's vertical band [minY, maxY] */
function sliceLayoutFeaturesForBand(
  features: PdfLayoutFeatures | undefined,
  minY: number,
  maxY: number
): PdfLayoutFeatures | undefined {
  if (!features) return undefined;
  const topBound = minY - 1.5;
  const bottomBound = maxY + 1.2;
  const inBand = (r: { y: number; h: number }) => r.y + r.h >= topBound && r.y <= bottomBound;
  const bandImages = features.imageRegions.filter(inBand);
  const bandCheckboxes = filterCheckboxesOutsideIllustrations(
    features.checkboxes.filter(inBand),
    bandImages
  );
  return {
    checkboxes: bandCheckboxes,
    horizontalLines: features.horizontalLines.filter((l) => l.y >= topBound && l.y <= bottomBound),
    verticalLines: features.verticalLines.filter(
      (l) => l.y + l.h >= topBound && l.y <= bottomBound
    ),
    boxes: features.boxes.filter(inBand),
    imageRegions: bandImages,
  };
}

/** Check whether a line consists purely of standalone dotted/underscore answer lines */
function isStandaloneWritingLine(text: string): boolean {
  const cleaned = text.replace(/\|/g, ' ').trim();
  if (!cleaned) return false;
  return /^[.\u2026_\-–—\s]{4,}$/.test(cleaned) && /[.\u2026_\-–—]{4,}/.test(cleaned);
}

/** Count standalone writing lines from text lines + empty horizontal vector lines */
function countStandaloneWritingLines(
  bodyTexts: string[],
  bodyLineObjs: PdfTextLine[],
  blockLayout?: PdfLayoutFeatures
): number {
  const textDotCount = bodyTexts.filter((t) => isStandaloneWritingLine(t)).length;
  if (!blockLayout || blockLayout.horizontalLines.length === 0) return textDotCount;

  // Count wide horizontal lines (>= 30% width) that don't overlap a table header/border or text baseline closely
  const wideLines = blockLayout.horizontalLines.filter((hl) => hl.w >= 30);
  if (wideLines.length === 0) return textDotCount;
  // Exclude lines that are part of a bordered table (when >= 2 vertical lines cross them)
  const hasTableGrid = blockLayout.verticalLines.length >= 2;
  if (hasTableGrid) return textDotCount;

  let emptyVectorLines = 0;
  for (const hl of wideLines) {
    const hasTextOnSameRow = bodyLineObjs.some(
      (l) => !isStandaloneWritingLine(l.text) && Math.abs(l.baselineY - hl.y) < 1.3
    );
    if (!hasTextOnSameRow) emptyVectorLines += 1;
  }
  return Math.max(textDotCount, emptyVectorLines);
}

/**
 * Detect whether vector/visual checkboxes genuinely form a right-aligned True/False (Đ/S) grid
 * rather than MCQ options or decorative illustration shapes:
 * - Excludes any boxes overlapping illustrations (`imageRegions`),
 * - Rejects whenever left-side option checkboxes (`x < 38`) are present (`>= 2`),
 * - Requires `>= 2` horizontally paired rows at `x >= 62` with consistent 2-column vertical alignment.
 */
function looksLikeRightAlignedTrueFalseCheckboxes(blockLayout?: PdfLayoutFeatures): boolean {
  if (!blockLayout || blockLayout.checkboxes.length < 4) return false;
  const cleanBoxes = filterCheckboxesOutsideIllustrations(
    blockLayout.checkboxes,
    blockLayout.imageRegions
  );
  if (cleanBoxes.length < 4) return false;

  // If left-side option checkboxes exist, this is an option list — NEVER a right-side True/False grid!
  const leftSideOptionBoxes = cleanBoxes.filter((cb) => cb.x < 38);
  if (leftSideOptionBoxes.length >= 2) return false;

  const rightSide = cleanBoxes.filter((cb) => cb.x >= 62);
  if (rightSide.length < 4) return false;

  const pairs: { leftX: number; rightX: number; y: number }[] = [];
  const sorted = [...rightSide].sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    const dx = b.x - a.x;
    if (Math.abs(a.y - b.y) <= 1.8 && dx >= 2.5 && dx <= 24) {
      pairs.push({ leftX: a.x, rightX: b.x, y: a.y });
      i += 1;
    }
  }
  if (pairs.length < 2) return false;

  // Verify pairs align into two consistent Đ / S vertical columns (within ±4.5%)
  const refLeft = pairs[0].leftX;
  const refRight = pairs[0].rightX;
  const alignedPairs = pairs.filter(
    (p) => Math.abs(p.leftX - refLeft) <= 4.5 && Math.abs(p.rightX - refRight) <= 4.5
  );
  return alignedPairs.length >= 2;
}

/**
 * Separate a question header into:
 * - contextText (optional narrative/situation before the task/question)
 * - stemText (clean question content without redundant "Câu N." prefix when body exists)
 * - inlineInstruction (explicit requirement extracted from inline sentence or leading directive)
 */

function splitHeaderContextAndInstruction(rawHeadText: string): {
  contextText?: string;
  stemText: string;
  inlineInstruction?: string;
} {
  const normalized = rawHeadText.trim().normalize('NFC');
  // Strip redundant leading "Câu 1." / "Bài tập 2:" prefix when real text follows
  const strippedMatch = normalized.match(MAIN_Q_RE);
  const withoutNum =
    strippedMatch && strippedMatch[2] && strippedMatch[2].trim().length >= 3
      ? strippedMatch[2].trim()
      : normalized;

  const instrMatch = withoutNum.match(INLINE_INSTRUCTION_START_RE);
  if (instrMatch && instrMatch[1]) {
    const rawInstr = instrMatch[1].trim();
    const instrCandidate = normalizeInstructionCheckmarkGlyph(rawInstr);
    const instrStartIdx = withoutNum.lastIndexOf(rawInstr);
    const beforeInstr = withoutNum.slice(0, instrStartIdx).trim();

    if (beforeInstr.length >= 12) {
      // Situation / stem appears before the inline instruction!
      // Check if beforeInstr itself has [Situation]. [Question?]
      const qSentenceMatch = beforeInstr.match(/^(.{12,}[.!])\s+([^.!?]{8,}[?:])$/u);
      if (qSentenceMatch) {
        return {
          contextText: qSentenceMatch[1].trim(),
          stemText: qSentenceMatch[2].trim(),
          inlineInstruction: instrCandidate,
        };
      }
      return {
        stemText: beforeInstr,
        inlineInstruction: instrCandidate,
      };
    }

    // Entire header starts directly with an instruction sentence (e.g. "Em hãy nối cột A với cột B.")
    // Keep it as both stemText and inlineInstruction so instructionPrompt is never blank!
    return {
      stemText: normalizeInstructionCheckmarkGlyph(withoutNum),
      inlineInstruction: instrCandidate,
    };
  }

  // No inline instruction, check if header has [Situation]. [Question?]
  const situationPlusQ = withoutNum.match(/^(.{14,}[.!])\s+([^.!?]{8,}\?)$/u);
  if (situationPlusQ) {
    return {
      contextText: situationPlusQ[1].trim(),
      stemText: situationPlusQ[2].trim(),
    };
  }

  return { stemText: withoutNum };
}

/**
 * Detect whether a PDF page is front-matter (cover, copyright, table of contents, preface/instructions)
 * rather than an exercise page so we NEVER fabricate fake questions from non-exercise pages.
 */
function detectNonQuestionPageReason(page: ParsedPdfPage): string | null {
  const full = page.rawText.toLowerCase().normalize('NFC');
  const lines = page.lines.map((l) => l.text.trim()).filter(Boolean);

  // Table of Contents page: mentions "mục lục" or has >= 4 lines ending with page numbers (`... 12`)
  if (/(?:^|\n)\s*mục\s+lục\b/i.test(full)) {
    return 'Trang mục lục — không phát hiện câu hỏi trên trang này.';
  }
  const tocLineCount = lines.filter((l) => /(\.{3,}|\s{2,}|\|)\s*\d{1,3}$/.test(l)).length;
  if (tocLineCount >= 4 && !lines.some((l) => MAIN_Q_RE.test(l) || MAIN_Q_BARE_RE.test(l))) {
    return 'Trang mục lục — không phát hiện câu hỏi trên trang này.';
  }

  // Publisher / Copyright / Authors / Title page
  const frontMatterKeywords = [
    /nhà xuất bản/,
    /tổng chủ biên/,
    /chủ biên/,
    /bản quyền thuộc/,
    /chịu trách nhiệm xuất bản/,
    /lời nói đầu/,
    /hướng dẫn sử dụng sách/,
    /kí hiệu dùng trong sách/,
    /ký hiệu dùng trong sách/,
    /cấu trúc sách/,
    /biên tập nội dung/,
    /thiết kế sách/,
    /in xong và nộp lưu chiểu/,
  ];
  const frontHits = frontMatterKeywords.filter((re) => re.test(full)).length;
  if (frontHits >= 2 && !lines.some((l) => MAIN_Q_RE.test(l) || MAIN_Q_BARE_RE.test(l))) {
    return 'Trang bìa / bản quyền / lời nói đầu — không phát hiện câu hỏi trên trang này.';
  }
  if (
    frontHits >= 1 &&
    lines.length <= 16 &&
    !lines.some((l) => MAIN_Q_RE.test(l) || MAIN_Q_BARE_RE.test(l) || NUM_Q_RE.test(l))
  ) {
    return 'Trang giới thiệu / hướng dẫn — không phát hiện câu hỏi trên trang này.';
  }

  return null;
}

function normalizeLineForCompare(s: string): string {
  return s.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().normalize('NFC');
}

const TRAILING_MID_SENTENCE_RE =
  /(?:[,;(–\-]|\b(?:của|và|với|hoặc|nhưng|khi|trong|vào|để|là|gồm|như|tại|từ|theo|về|cho|bằng|trên|dưới|cùng|nên|vì|do|bởi|hay|nếu|thì))$/iu;

function isContinuationFragment(line: string, prevText: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (LETTER_OPT_RE.test(trimmed) || CHECKBOX_OPT_RE.test(trimmed) || SUB_Q_RE.test(trimmed)) {
    return false;
  }
  const startsLower = /^[a-zàáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/.test(
    trimmed
  );
  if (startsLower) return true;

  // Capitalized line is ONLY a continuation if the previous line clearly broke mid-sentence
  // (e.g. ended with a comma/preposition or long wrapped clause without terminal punctuation)
  const prevTrimmed = prevText.trim();
  if (!prevTrimmed || /[.?!:]$/.test(prevTrimmed)) return false;
  return TRAILING_MID_SENTENCE_RE.test(prevTrimmed) && prevTrimmed.length >= 24;
}

/** Compute tight bounding box across a non-empty list of PdfTextLines */
function regionFromLines(lines: PdfTextLine[]): RelativeRegion | undefined {
  if (lines.length === 0) return undefined;
  const minX = Math.max(0, Math.min(...lines.map((l) => l.x)));
  const minY = Math.max(0, Math.min(...lines.map((l) => l.y)));
  const maxX = Math.min(100, Math.max(...lines.map((l) => l.x + l.w)));
  const maxY = Math.min(100, Math.max(...lines.map((l) => l.y + l.h)));
  return {
    x: Math.round(minX * 10) / 10,
    y: Math.round(minY * 10) / 10,
    w: Math.round(Math.max(1, maxX - minX) * 10) / 10,
    h: Math.round(Math.max(1, maxY - minY) * 10) / 10,
  };
}

/**
 * Step 5 of the 13-step pipeline: Semantic Line Reconstruction.
 * Rejoins wrapped PDF/OCR lines that break mid-sentence (e.g., "...Trong tình huống này, thông"
 * + "tin nào giúp Lan đưa ra quyết định?") BEFORE stem/instruction/option splitting and BEFORE
 * interaction classification — while strictly refusing to merge across columns, option markers,
 * checkboxes, sub-questions, instruction boundaries, or table headers.
 */
export function reconstructSemanticLines(
  lines: PdfTextLine[],
  blockLayout?: PdfLayoutFeatures
): PdfTextLine[] {
  if (lines.length <= 1) return lines.map((l) => ({ ...l, spans: [...l.spans] }));

  const cleanCheckboxes = blockLayout
    ? filterCheckboxesOutsideIllustrations(blockLayout.checkboxes, blockLayout.imageRegions)
    : [];

  const hasLeftCheckboxOnRow = (line: PdfTextLine): boolean => {
    if (cleanCheckboxes.length === 0) return false;
    const midY = line.y + line.h * 0.5;
    return cleanCheckboxes.some(
      (cb) =>
        cb.x < 78 &&
        Math.abs(cb.y + cb.h * 0.5 - midY) <= 1.7 &&
        cb.x <= line.x + 2.5
    );
  };

  const out: PdfTextLine[] = [];

  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    const curText = cur.text.trim().normalize('NFC');
    if (!curText) continue;

    const prev = out[out.length - 1];
    if (!prev) {
      out.push({ ...cur, text: curText, spans: [...cur.spans] });
      continue;
    }

    const prevText = prev.text.trim().normalize('NFC');
    const samePage = prev.pageNumber === cur.pageNumber;
    const dy = cur.y - (prev.y + prev.h);
    const maxLineH = Math.max(prev.h, cur.h, 1.4);
    const closeVertically = dy >= -0.8 && dy <= Math.max(2.6, maxLineH * 1.45);
    const noPipeCols = !prevText.includes('|') && !curText.includes('|');
    const curHasCb = hasLeftCheckboxOnRow(cur);
    const notNewBlock =
      !MAIN_Q_RE.test(curText) &&
      !MAIN_Q_BARE_RE.test(curText) &&
      !SUB_Q_RE.test(curText) &&
      !NUM_SUB_Q_RE.test(curText) &&
      !LETTER_OPT_RE.test(curText) &&
      !CHECKBOX_OPT_RE.test(curText) &&
      !OCR_CHECKBOX_PREFIX_RE.test(curText) &&
      !isInstructionLine(curText, { hasAlignedOptionCheckbox: curHasCb }) &&
      !TF_HEADER_RE.test(curText) &&
      !MATCH_HEADER_RE.test(curText) &&
      !isStandaloneWritingLine(curText) &&
      !curHasCb;

    // Do not merge across distant right columns (e.g. 2-column layout), while allowing hanging indent wraps
    const horizontalCompatible =
      Math.abs(cur.x - prev.x) <= 22 ||
      (cur.x < prev.x && prev.x - cur.x <= 24) ||
      (cur.x > prev.x && cur.x - prev.x <= 14);

    // Never merge a subsequent line into a completed instruction line
    const prevIsCompletedInstruction =
      isInstructionLine(prevText) && /[.?!:]$/.test(prevText);
    const prevEndsSentence = /[.?!:]$/.test(prevText);
    const curStartsLower =
      /^[a-zàáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/.test(curText);
    const prevMidClause =
      !prevEndsSentence &&
      (curStartsLower ||
        TRAILING_MID_SENTENCE_RE.test(prevText) ||
        prevText.endsWith('–') ||
        prevText.endsWith('-') ||
        (prevText.length >= 34 && !/^\d{1,2}[\.)]/.test(curText)));

    if (
      samePage &&
      closeVertically &&
      noPipeCols &&
      notNewBlock &&
      horizontalCompatible &&
      !prevIsCompletedInstruction &&
      prevMidClause
    ) {
      const mergedText = `${prevText} ${curText}`.replace(/\s+/g, ' ').trim().normalize('NFC');
      const minX = Math.min(prev.x, cur.x);
      const minY = Math.min(prev.y, cur.y);
      const maxX = Math.max(prev.x + prev.w, cur.x + cur.w);
      const maxY = Math.max(prev.y + prev.h, cur.y + cur.h);
      prev.text = mergedText;
      prev.x = minX;
      prev.y = minY;
      prev.w = Math.max(0.5, maxX - minX);
      prev.h = Math.max(0.8, maxY - minY);
      prev.baselineY = cur.baselineY;
      prev.spans = [...prev.spans, ...cur.spans];
    } else {
      out.push({ ...cur, text: curText, spans: [...cur.spans] });
    }
  }

  return out;
}

function extractOptionCandidates(lines: string[]): ExtractedOptionCandidate[] {
  const candidates: ExtractedOptionCandidate[] = [];
  let autoIndex = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const trimmed = lines[lineIdx].trim().normalize('NFC');
    if (!trimmed) continue;

    // 1. Split by spaced ` | ` first (wide multi-column gap, never breaking OCR checkbox glyphs like |_|),
    //    then also split inline lettered options (A. ... B. ... C. ...)
    const pipeParts = /\s+\|\s+/.test(trimmed)
      ? trimmed
          .split(/\s+\|\s+/)
          .map((p) => p.trim())
          .filter(Boolean)
      : [trimmed];

    const parts: string[] = [];
    for (const p of pipeParts) {
      const inlineSplits = p
        .split(INLINE_LETTER_SPLIT_RE)
        .map((s) => s.trim())
        .filter(Boolean);
      if (inlineSplits.length >= 2 && inlineSplits.every((s) => LETTER_OPT_RE.test(s))) {
        parts.push(...inlineSplits);
      } else {
        parts.push(p);
      }
    }

    let matchedOnThisLine = false;
    for (const part of parts) {
      const letterMatch = part.match(LETTER_OPT_RE);
      if (letterMatch) {
        const label = (letterMatch[1] || letterMatch[2]).toUpperCase();
        const optText = letterMatch[3].trim();
        candidates.push({
          label,
          text: optText,
          fromCheckbox: false,
          sourceLineIndex: lineIdx,
          consumedLineIndices: [lineIdx],
        });
        autoIndex += 1;
        matchedOnThisLine = true;
        continue;
      }

      const boxMatch = part.match(CHECKBOX_OPT_RE);
      if (boxMatch) {
        const cleanText = (boxMatch[1] || boxMatch[2] || '').trim();
        // NEVER treat an instruction prefixed with an OCR bullet/checkbox/checkmark as an option!
        if (
          cleanText.length >= 2 &&
          !/^vào ô/i.test(cleanText) &&
          !isInstructionLine(cleanText, { hasAlignedOptionCheckbox: false })
        ) {
          candidates.push({
            label: String.fromCharCode(65 + autoIndex),
            text: cleanText,
            fromCheckbox: true,
            sourceLineIndex: lineIdx,
            consumedLineIndices: [lineIdx],
          });
          autoIndex += 1;
          matchedOnThisLine = true;
        }
      }
    }

    // Merge wrapped second line of a multi-line option cleanly into the preceding option
    if (
      !matchedOnThisLine &&
      candidates.length > 0 &&
      !isInstructionLine(trimmed) &&
      !TF_HEADER_RE.test(trimmed) &&
      !MATCH_HEADER_RE.test(trimmed) &&
      !trimmed.includes('|')
    ) {
      const last = candidates[candidates.length - 1];
      if (isContinuationFragment(trimmed, last.text)) {
        last.text = `${last.text} ${trimmed}`.replace(/\s+/g, ' ').trim();
        last.consumedLineIndices = [...(last.consumedLineIndices || [last.sourceLineIndex]), lineIdx];
      }
    }
  }

  return candidates;
}

/**
 * Extract choice options EVEN WHEN:
 * - PDF.js omits vector checkbox squares drawn as graphic paths/rectangles (uses `blockLayout.checkboxes` directly!),
 * - The instruction line has minor Vietnamese font garbling (e.g., `ô tr(ng`, `&ánh d*u`),
 * - Or options wrap across 2 lines beneath the question stem / instruction line.
 */
function extractImplicitChoiceOptions(
  bodyLines: string[],
  instructionText = '',
  instructionLineIndex = -1,
  bodyLineObjs: PdfTextLine[] = [],
  blockLayout?: PdfLayoutFeatures,
  instructionLineIndices?: Set<number>
): ExtractedOptionCandidate[] {
  const instrIdxSet = new Set<number>(instructionLineIndices ? Array.from(instructionLineIndices) : []);
  if (instructionLineIndex >= 0) instrIdxSet.add(instructionLineIndex);
  const maxInstrIdx = instrIdxSet.size > 0 ? Math.max(...Array.from(instrIdxSet)) : -1;

  const optionCheckboxes = filterOptionColumnCheckboxes(blockLayout, bodyLineObjs, instrIdxSet);

  const combinedCue = (instructionText || '').normalize('NFC');
  const isFillIntoBoxCue =
    /(?:điền|viết|ghi)\s+(?:số|từ|chữ|dấu|tiếng|vần|tên|kết\s+quả|thích\s+hợp).{0,25}vào\s+[ôơo]\s+tr[ốồổỗộôơo]ng/iu.test(
      combinedCue
    );
  const hasChoiceInstruction =
    !isFillIntoBoxCue &&
    (/(đ[áàảãạa]nh\s+d[ấầẩẫậáàảãạa]u|t[íìỉĩị]ch\s+v[àáảãạa]o|[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng|chọn.*đ[áàảãạăa]p\s+[áàảãạăâa]n|chọn.*câu\s+trả\s+lời|khoanh.*chữ\s+cái|những\s+ý\s+nào|những\s+việc\s+nào|những\s+câu\s+nào|phương\s+án\s+đúng|thông\s+tin\s+nào|đáp\s+án\s+nào|ý\s+nào\s+đúng|câu\s+trả\s+lời\s+đúng|choose\s+the\s+correct|tick\s+the\s+correct|[✓✔☑□☐])/iu.test(
      combinedCue
    ) ||
      /(?:ô\s+tr\S+ng|d\S+u\s*[✓✔x×v]|ch\S+n\s+.*\S+p\s+\S+n)/i.test(combinedCue));

  const computeOptionRegion = (
    indices: number[],
    cb?: RelativeRegion
  ): RelativeRegion | undefined => {
    const matchedLines = indices
      .map((i) => bodyLineObjs[i])
      .filter((l): l is PdfTextLine => Boolean(l));
    if (matchedLines.length === 0 && !cb) return undefined;
    const xs = [...matchedLines.map((l) => l.x), ...(cb ? [cb.x] : [])];
    const ys = [...matchedLines.map((l) => l.y), ...(cb ? [cb.y] : [])];
    const x2s = [...matchedLines.map((l) => l.x + l.w), ...(cb ? [cb.x + cb.w] : [])];
    const y2s = [...matchedLines.map((l) => l.y + l.h), ...(cb ? [cb.y + cb.h] : [])];
    const minX = Math.max(0, Math.min(...xs));
    const minY = Math.max(0, Math.min(...ys));
    const maxX = Math.min(100, Math.max(...x2s));
    const maxY = Math.min(100, Math.max(...y2s));
    return {
      x: Math.round(minX * 10) / 10,
      y: Math.round(minY * 10) / 10,
      w: Math.round(Math.max(4, maxX - minX) * 10) / 10,
      h: Math.round(Math.max(2, maxY - minY) * 10) / 10,
    };
  };

  const explicit = extractOptionCandidates(bodyLines)
    .filter((opt) => !instrIdxSet.has(opt.sourceLineIndex))
    .map((opt) => ({
      ...opt,
      region: opt.region || computeOptionRegion(opt.consumedLineIndices || [opt.sourceLineIndex]),
    }));

  if (explicit.length >= 2) {
    // First-Option Recovery: if Option 1 lost its OCR checkbox marker while Options 2..N had markers,
    // recover unconsumed option lines sitting strictly AFTER any instruction line — NEVER promoting an instruction!
    const firstExpIdx = Math.min(...explicit.map((o) => o.sourceLineIndex));
    let searchStart =
      maxInstrIdx >= 0
        ? maxInstrIdx + 1
        : Math.max(0, firstExpIdx - 2);
    // If instruction was on the prompt line (maxInstrIdx < 0), skip any stem question lines ending in ? or :
    if (maxInstrIdx < 0 && firstExpIdx > 0) {
      for (let i = 0; i < firstExpIdx; i++) {
        const t = (bodyLines[i] || '').trim();
        if (/[?:]\s*$/.test(t) || isInstructionLine(t, { hasAlignedOptionCheckbox: false })) {
          searchStart = Math.max(searchStart, i + 1);
        }
      }
    }
    if (
      firstExpIdx > searchStart &&
      (maxInstrIdx >= 0 ||
        hasChoiceInstruction ||
        optionCheckboxes.length > explicit.length)
    ) {
      const recoveredPrefix: ExtractedOptionCandidate[] = [];
      for (let i = searchStart; i < firstExpIdx; i++) {
        if (instrIdxSet.has(i)) continue;
        const rawLine = bodyLines[i] || '';
        const { cleaned } = stripLeadingCheckboxArtifact(rawLine);
        const lineObj = bodyLineObjs[i];
        const hasNearbyCheckbox = Boolean(
          lineObj &&
            optionCheckboxes.some(
              (cb) => Math.abs(cb.y + cb.h * 0.5 - (lineObj.y + lineObj.h * 0.5)) <= 2.2
            )
        );
        if (
          !cleaned ||
          cleaned.length < 2 ||
          cleaned.length > 220 ||
          isInstructionLine(rawLine, {
            hasAlignedOptionCheckbox: hasNearbyCheckbox,
            lineIndexInBody: i,
            totalBodyLines: bodyLines.length,
          }) ||
          isInstructionLine(cleaned, {
            hasAlignedOptionCheckbox: hasNearbyCheckbox,
            lineIndexInBody: i,
            totalBodyLines: bodyLines.length,
          }) ||
          SUB_Q_RE.test(cleaned) ||
          TF_HEADER_RE.test(cleaned) ||
          MATCH_HEADER_RE.test(cleaned) ||
          /[?:]\s*$/.test(cleaned) ||
          /^[.…_\-\s✓✔□☐()\[\]]+$/.test(cleaned)
        ) {
          continue;
        }
        const promptAlreadyHasChoiceCue =
          maxInstrIdx < 0 && hasChoiceInstruction && explicit.every((o) => o.fromCheckbox);
        if (maxInstrIdx >= 0 || hasNearbyCheckbox || promptAlreadyHasChoiceCue) {
          const prevRec = recoveredPrefix[recoveredPrefix.length - 1];
          if (prevRec && !hasNearbyCheckbox && isContinuationFragment(cleaned, prevRec.text)) {
            prevRec.text = `${prevRec.text} ${cleaned}`.replace(/\s+/g, ' ').trim();
            prevRec.consumedLineIndices = [...(prevRec.consumedLineIndices || [prevRec.sourceLineIndex]), i];
            prevRec.region = computeOptionRegion(prevRec.consumedLineIndices);
          } else {
            recoveredPrefix.push({
              label: 'A',
              text: cleaned,
              fromCheckbox: true,
              sourceLineIndex: i,
              consumedLineIndices: [i],
              region: computeOptionRegion([i]),
            });
          }
        }
      }
      if (recoveredPrefix.length > 0) {
        const merged = [...recoveredPrefix, ...explicit].map((opt, idx) => ({
          ...opt,
          label: String.fromCharCode(65 + idx),
        }));
        return merged;
      }
    }
    return explicit;
  }

  // Pass 0: PDF Vector / Visual Option-Column Checkbox-Guided Extraction
  // Uses `filterOptionColumnCheckboxes` so inline □ boxes on instruction lines or math equations are NEVER counted as options!
  if (
    optionCheckboxes.length >= 2 &&
    bodyLineObjs.length >= 2 &&
    !looksLikeRightAlignedTrueFalseCheckboxes(blockLayout)
  ) {
    const sortedCbs = optionCheckboxes;

    if (sortedCbs.length >= 2 && sortedCbs.length <= 8) {
      // Group checkboxes into visual rows (handles both stacked vertical options & 2-per-row options)
      const cbRows: typeof sortedCbs[] = [];
      for (const cb of sortedCbs) {
        const lastRow = cbRows[cbRows.length - 1];
        if (lastRow && Math.abs(lastRow[0].y - cb.y) <= 2.2) {
          lastRow.push(cb);
        } else {
          cbRows.push([cb]);
        }
      }

      const rowMidYs = cbRows.map((row) => {
        const avgTop = row.reduce((s, c) => s + c.y, 0) / row.length;
        const avgH = row.reduce((s, c) => s + c.h, 0) / row.length;
        return avgTop + avgH * 0.5;
      });
      const avgRowGap =
        rowMidYs.length >= 2
          ? (rowMidYs[rowMidYs.length - 1] - rowMidYs[0]) / (rowMidYs.length - 1)
          : 5.5;

      const vectorOptions: ExtractedOptionCandidate[] = [];
      const claimedSingleColLines = new Set<number>();

      for (let rIdx = 0; rIdx < cbRows.length; rIdx++) {
        const rowCbs = cbRows[rIdx].sort((a, b) => a.x - b.x);
        const rowTop = Math.min(...rowCbs.map((c) => c.y));
        const rowMidY = rowMidYs[rIdx];
        const prevMidY = rIdx > 0 ? rowMidYs[rIdx - 1] : null;
        const nextTop = rIdx < cbRows.length - 1 ? Math.min(...cbRows[rIdx + 1].map((c) => c.y)) : null;

        // Strictly non-overlapping vertical band using line midpoints so adjacent checkboxes never steal each other's text!
        const bandTop =
          prevMidY !== null ? Math.max(rowTop - 1.1, (prevMidY + rowMidY) * 0.5) : rowTop - 1.1;
        const bandBottom =
          nextTop !== null
            ? Math.min(nextTop - 0.35, (rowMidY + rowMidYs[rIdx + 1]) * 0.5)
            : rowMidY + Math.min(8.5, Math.max(3.2, avgRowGap * 0.85));

        for (let cIdx = 0; cIdx < rowCbs.length; cIdx++) {
          const cb = rowCbs[cIdx];
          // Keep full first word directly to the right of the checkbox (never clip short words like "Lan"!)
          const cbRightEdge = cb.x + cb.w;
          const maxX = cIdx < rowCbs.length - 1 ? rowCbs[cIdx + 1].x - 0.6 : 99.5;

          const matchedParts: string[] = [];
          const consumed: number[] = [];

          for (let lIdx = 0; lIdx < bodyLineObjs.length; lIdx++) {
            if (instrIdxSet.has(lIdx)) continue;
            if (rowCbs.length === 1 && claimedSingleColLines.has(lIdx)) continue;
            const line = bodyLineObjs[lIdx];
            const lineMidY = line.y + line.h * 0.5;
            if (lineMidY < bandTop || lineMidY > bandBottom) continue;
            if (isStandaloneWritingLine(line.text) || TF_HEADER_RE.test(line.text.trim())) continue;

            // Include every span whose right half lies past the checkbox's left/center (preserving narrow leading words)
            const matchingSpans = (line.spans || []).filter((s) => {
              const spanCenterX = s.x + s.w * 0.5;
              const isInsideBoxOnly =
                s.x >= cb.x - 0.5 &&
                s.x + s.w <= cbRightEdge + 0.5 &&
                s.str.trim().length <= 3;
              if (isInsideBoxOnly) return false;
              return spanCenterX >= cb.x + cb.w * 0.35 && s.x <= maxX;
            });

            const rawSegment =
              matchingSpans.length > 0
                ? matchingSpans.map((s) => s.str).join(' ')
                : rowCbs.length === 1 && line.x >= cb.x - 2.5
                ? line.text
                : '';

            const { cleaned: segment } = stripLeadingCheckboxArtifact(rawSegment);

            if (
              segment.length >= 2 &&
              !isInstructionLine(segment, { hasAlignedOptionCheckbox: true }) &&
              !/^[.…_\-\s✓✔□☐()\[\]]+$/.test(segment)
            ) {
              matchedParts.push(segment);
              consumed.push(lIdx);
              if (rowCbs.length === 1) claimedSingleColLines.add(lIdx);
            }
          }

          const combinedText = matchedParts.join(' ').replace(/\s+/g, ' ').trim();
          if (
            combinedText.length >= 2 &&
            !isInstructionLine(combinedText, { hasAlignedOptionCheckbox: true })
          ) {
            vectorOptions.push({
              label: String.fromCharCode(65 + vectorOptions.length),
              text: combinedText,
              fromCheckbox: true,
              sourceLineIndex: consumed[0] ?? 0,
              consumedLineIndices: consumed,
              region: computeOptionRegion(consumed, cb),
            });
          }
        }
      }

      if (vectorOptions.length >= 2) {
        return vectorOptions;
      }
    }
  }

  if (!hasChoiceInstruction) return explicit;

  // Determine where candidate options begin:
  // 1) If an explicit instruction line exists inside bodyLines, options start STRICTLY AFTER all instruction lines!
  // 2) Otherwise, skip leading stem continuation lines until a line ends with `?` or `:` (if present in head/body).
  let startIdx = 0;
  if (maxInstrIdx >= 0) {
    startIdx = maxInstrIdx + 1;
  } else {
    const stemAlreadyEnded = /[?:]\s*$/.test(combinedCue);
    if (!stemAlreadyEnded) {
      const qMarkIdx = bodyLines.findIndex((l) => /[?:]\s*$/.test(l.trim()));
      if (qMarkIdx >= 0 && qMarkIdx < bodyLines.length - 1) {
        startIdx = qMarkIdx + 1;
      }
    }
  }

  const implicitLines: ExtractedOptionCandidate[] = [];
  for (let idx = startIdx; idx < bodyLines.length; idx++) {
    if (instrIdxSet.has(idx)) continue;
    const rawLine = bodyLines[idx];
    const { cleaned, hadMarker } = stripLeadingCheckboxArtifact(rawLine);

    if (!cleaned || cleaned.length < 2 || cleaned.length > 220) continue;
    if (
      isInstructionLine(rawLine, {
        hasAlignedOptionCheckbox: hadMarker,
        lineIndexInBody: idx,
        totalBodyLines: bodyLines.length,
      }) ||
      isInstructionLine(cleaned, {
        hasAlignedOptionCheckbox: hadMarker,
        lineIndexInBody: idx,
        totalBodyLines: bodyLines.length,
      })
    ) {
      continue;
    }
    if (SUB_Q_RE.test(cleaned) || TF_HEADER_RE.test(cleaned) || MATCH_HEADER_RE.test(cleaned)) continue;
    if (/^[.…_\-\s✓✔□☐()\[\]]+$/.test(cleaned)) continue;

    const prev = implicitLines[implicitLines.length - 1];
    if (prev && !hadMarker && isContinuationFragment(cleaned, prev.text)) {
      prev.text = `${prev.text} ${cleaned}`.replace(/\s+/g, ' ').trim();
      prev.consumedLineIndices = [...(prev.consumedLineIndices || [prev.sourceLineIndex]), idx];
      prev.region = computeOptionRegion(prev.consumedLineIndices);
    } else {
      implicitLines.push({
        label: String.fromCharCode(65 + implicitLines.length),
        text: cleaned,
        fromCheckbox: true,
        sourceLineIndex: idx,
        consumedLineIndices: [idx],
        region: computeOptionRegion([idx]),
      });
    }
  }

  if (implicitLines.length >= 2 && implicitLines.length <= 8) {
    return implicitLines;
  }

  // Secondary fallback: ONLY when no explicit instruction appeared above options (`maxInstrIdx < 0`),
  // scan remaining non-instruction body lines (never pulling instruction or stem lines into Option A!)
  if (startIdx > 0 && maxInstrIdx < 0) {
    const allImplicit: ExtractedOptionCandidate[] = [];
    for (let idx = 0; idx < bodyLines.length; idx++) {
      if (instrIdxSet.has(idx)) continue;
      const rawLine = bodyLines[idx];
      const { cleaned, hadMarker } = stripLeadingCheckboxArtifact(rawLine);
      if (
        cleaned.length < 2 ||
        cleaned.length > 220 ||
        isInstructionLine(rawLine, { hasAlignedOptionCheckbox: hadMarker }) ||
        isInstructionLine(cleaned, { hasAlignedOptionCheckbox: hadMarker }) ||
        SUB_Q_RE.test(cleaned) ||
        TF_HEADER_RE.test(cleaned) ||
        /[?:]\s*$/.test(cleaned) ||
        /^[.…_\-\s✓✔□☐()\[\]]+$/.test(cleaned)
      ) {
        continue;
      }
      const prev = allImplicit[allImplicit.length - 1];
      if (prev && !hadMarker && isContinuationFragment(cleaned, prev.text)) {
        prev.text = `${prev.text} ${cleaned}`.replace(/\s+/g, ' ').trim();
        prev.consumedLineIndices = [...(prev.consumedLineIndices || [prev.sourceLineIndex]), idx];
        prev.region = computeOptionRegion(prev.consumedLineIndices);
      } else {
        allImplicit.push({
          label: String.fromCharCode(65 + allImplicit.length),
          text: cleaned,
          fromCheckbox: true,
          sourceLineIndex: idx,
          consumedLineIndices: [idx],
          region: computeOptionRegion([idx]),
        });
      }
    }
    if (allImplicit.length >= 2 && allImplicit.length <= 8) {
      return allImplicit;
    }
  }

  return explicit;
}

/** Extract True/False statements cleanly: skip headers, strip trailing Đ/S boxes, merge wrapped continuation lines */
function extractTrueFalseStatements(bodyLines: string[]): string[] {
  const result: string[] = [];

  for (const raw of bodyLines) {
    const trimmed = raw.trim().normalize('NFC');
    if (!trimmed) continue;
    if (isInstructionLine(trimmed)) continue;
    if (TF_HEADER_RE.test(trimmed)) continue;
    if (/^(?:đúng|sai|đ|s|stt|tt|phát biểu|nội dung)$/i.test(trimmed)) continue;

    // Strip trailing Đ | S / checkbox columns
    let cleaned = trimmed
      .replace(TF_TRAILING_MARKS_RE, '')
      .replace(/^\|\s*/, '')
      .replace(/\s*\|\s*$/, '')
      .trim();

    if (!cleaned || TF_HEADER_RE.test(cleaned)) continue;
    if (/^(?:đúng|sai|đ|s)$/i.test(cleaned)) continue;

    // Strip leading row index or bullet (e.g., `1.`, `a)`, `-`, `•`, `☐`)
    const hasRowPrefix =
      /^(?:\d{1,2}[\.)]|[a-eđA-E][\.)]|[□☐▢⬜•\-–—])\s+/.test(cleaned) ||
      /^\d{1,2}\s*\|\s*/.test(cleaned);
    cleaned = cleaned
      .replace(/^\d{1,2}\s*\|\s*/, '')
      .replace(/^(?:\d{1,2}[\.)]|[a-eđA-E][\.)]|[□☐▢⬜•\-–—])\s+/, '')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleaned || cleaned.length < 3) continue;

    // Merge wrapped continuation line into previous statement only when genuinely continuing mid-sentence
    const prev = result[result.length - 1];
    if (prev && !hasRowPrefix && isContinuationFragment(cleaned, prev)) {
      result[result.length - 1] = `${prev} ${cleaned}`.replace(/\s+/g, ' ').trim();
    } else {
      result.push(cleaned);
    }
  }

  return result.filter((s) => s.length >= 4);
}

/** Compute dynamic horizontal gutter X% dividing left and right columns from vector lines or span gaps */
function detectTwoColumnSplitX(
  bodyLineObjs: PdfTextLine[],
  blockLayout?: PdfLayoutFeatures
): number {
  // 1. Prefer a central vertical divider line if present
  if (blockLayout && blockLayout.verticalLines.length > 0) {
    const centralLines = blockLayout.verticalLines
      .filter((vl) => vl.x >= 32 && vl.x <= 66 && vl.h >= 6)
      .sort((a, b) => b.h - a.h);
    if (centralLines.length > 0) {
      return centralLines[0].x;
    }
  }

  // 2. Otherwise measure the largest inter-span horizontal gap across lines inside [30%, 68%]
  const gapMidpoints: number[] = [];
  for (const line of bodyLineObjs) {
    const spans = [...(line.spans || [])].sort((a, b) => a.x - b.x);
    if (spans.length < 2) continue;
    let bestGap = 0;
    let bestMid = 0;
    for (let i = 0; i < spans.length - 1; i++) {
      const leftEnd = spans[i].x + spans[i].w;
      const rightStart = spans[i + 1].x;
      const gap = rightStart - leftEnd;
      const mid = (leftEnd + rightStart) / 2;
      if (gap >= 5 && mid >= 30 && mid <= 68 && gap > bestGap) {
        bestGap = gap;
        bestMid = mid;
      }
    }
    if (bestGap >= 5) {
      gapMidpoints.push(bestMid);
    }
  }

  if (gapMidpoints.length >= 2) {
    gapMidpoints.sort((a, b) => a - b);
    return gapMidpoints[Math.floor(gapMidpoints.length / 2)];
  }

  // 3. Fallback when OCR/PDF emitted separate left-only and right-only lines
  const leftOnlyEnds = bodyLineObjs
    .filter((l) => l.x < 35 && l.x + l.w <= 54)
    .map((l) => l.x + l.w);
  const rightOnlyStarts = bodyLineObjs
    .filter((l) => l.x >= 44)
    .map((l) => l.x);
  if (leftOnlyEnds.length >= 2 && rightOnlyStarts.length >= 2) {
    const maxLeftEnd = Math.max(...leftOnlyEnds);
    const minRightStart = Math.min(...rightOnlyStarts);
    if (minRightStart > maxLeftEnd + 2) {
      return (maxLeftEnd + minRightStart) / 2;
    }
  }

  return 47;
}

/** Extract two-column matching pairs using vector boxes, `|` separators, OR dynamic PDF X-coordinates BEFORE flattening */
function extractMatchingColumns(
  bodyLineObjs: PdfTextLine[],
  extraLines: string[],
  blockLayout?: PdfLayoutFeatures
): { left: string[]; right: string[] } {
  const left: string[] = [];
  const right: string[] = [];

  // Pass 0: Vector Box-Guided 2-Column Matching (when PDF draws cards/boxes for Column A and Column B)
  if (blockLayout && blockLayout.boxes.length >= 4 && bodyLineObjs.length > 0) {
    const candidateBoxes = blockLayout.boxes.filter((b) => b.w >= 14 && b.w <= 48 && b.h >= 2.2);
    if (candidateBoxes.length >= 4) {
      const centers = candidateBoxes.map((b) => b.x + b.w / 2);
      const minC = Math.min(...centers);
      const maxC = Math.max(...centers);
      if (maxC - minC >= 24) {
        const splitCenter = (minC + maxC) / 2;
        const leftBoxes = candidateBoxes
          .filter((b) => b.x + b.w / 2 < splitCenter)
          .sort((a, b) => a.y - b.y);
        const rightBoxes = candidateBoxes
          .filter((b) => b.x + b.w / 2 >= splitCenter)
          .sort((a, b) => a.y - b.y);

        const readBoxText = (box: RelativeRegion, stripPrefix: RegExp) => {
          const parts: string[] = [];
          for (const line of bodyLineObjs) {
            if (line.y + line.h < box.y - 0.8 || line.y > box.y + box.h + 0.8) continue;
            const spansInBox = (line.spans || []).filter(
              (s) => s.x + s.w * 0.5 >= box.x - 1 && s.x + s.w * 0.5 <= box.x + box.w + 1
            );
            const str = spansInBox
              .map((s) => s.str)
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim()
              .normalize('NFC');
            if (str) parts.push(str);
          }
          const full = parts.join(' ').replace(stripPrefix, '').replace(/\s+/g, ' ').trim();
          return MATCH_HEADER_RE.test(full) ? '' : full;
        };

        const boxLeft = leftBoxes
          .map((b) => readBoxText(b, /^(?:\d{1,2}[\.)]|[A-E][\.)]|[•\-–—])\s+/))
          .filter((t) => t.length >= 2);
        const boxRight = rightBoxes
          .map((b) => readBoxText(b, /^(?:[a-eđA-E][\.)]|\d{1,2}[\.)]|[•\-–—])\s+/))
          .filter((t) => t.length >= 2);

        if (boxLeft.length >= 2 && boxRight.length >= 2) {
          return { left: boxLeft, right: boxRight };
        }
      }
    }
  }

  // Pass 1: Lines already containing `|` column breaks
  const pipeLines = extraLines.filter((l) => l.includes('|') && !isInstructionLine(l));
  for (const raw of pipeLines) {
    const parts = raw
      .split('|')
      .map((p) => p.trim().normalize('NFC'))
      .filter(Boolean);
    if (parts.length >= 2) {
      const lText = parts[0].replace(/^(?:\d{1,2}[\.)]|[A-E][\.)]|[•\-–—])\s+/, '').trim();
      const rText = parts
        .slice(1)
        .join(' ')
        .replace(/^(?:[a-eđA-E][\.)]|\d{1,2}[\.)]|[•\-–—])\s+/, '')
        .trim();
      if (MATCH_HEADER_RE.test(lText) || MATCH_HEADER_RE.test(rText)) continue;
      if (lText && rText) {
        left.push(lText);
        right.push(rText);
      }
    }
  }
  if (left.length >= 2 && right.length >= 2) {
    return { left, right };
  }

  // Pass 2: Dynamic Spatial X-Gutter Clustering from PDF spans BEFORE flattening text
  if (bodyLineObjs.length > 0) {
    // Guard: never treat a 2-column MCQ option grid (A. ... B. ... / C. ... D. ...) as a 2-column matching table!
    const multiColChoiceGridRows = bodyLineObjs.filter((line) => {
      const t = line.text.trim().normalize('NFC');
      const splits = t.split(INLINE_LETTER_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
      return splits.length >= 2 && splits.every((s) => LETTER_OPT_RE.test(s));
    });
    if (multiColChoiceGridRows.length >= 2) {
      return { left: [], right: [] };
    }

    const splitX = detectTwoColumnSplitX(bodyLineObjs, blockLayout);
    const spatialLeft: { y: number; text: string }[] = [];
    const spatialRight: { y: number; text: string }[] = [];

    for (const line of bodyLineObjs) {
      const trimmed = line.text.trim().normalize('NFC');
      if (!trimmed || isInstructionLine(trimmed) || MATCH_HEADER_RE.test(trimmed)) continue;

      const spans = line.spans || [];
      const leftSpans = spans.filter((s) => s.x + s.w * 0.45 < splitX);
      const rightSpans = spans.filter((s) => s.x >= splitX - 1.5 && !leftSpans.includes(s));

      const leftStr = leftSpans
        .map((s) => s.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .normalize('NFC');
      const rightStr = rightSpans
        .map((s) => s.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .normalize('NFC');

      if (leftStr && !MATCH_HEADER_RE.test(leftStr) && !isInstructionLine(leftStr)) {
        const hasNewLeftMarker = /^(?:\d{1,2}[\.)]|[A-E][\.)]|[•\-–—])\s+/.test(leftStr);
        const cleanL = leftStr.replace(/^(?:\d{1,2}[\.)]|[A-E][\.)]|[•\-–—])\s+/, '').trim();
        if (cleanL.length >= 2) {
          const prev = spatialLeft[spatialLeft.length - 1];
          const dy = prev ? line.y - prev.y : 99;
          // Only merge wrapped multi-line text inside the same box/item (never collapse distinct short rows!)
          if (prev && !hasNewLeftMarker && (isContinuationFragment(cleanL, prev.text) || dy < 2.1)) {
            prev.text = `${prev.text} ${cleanL}`.trim();
            prev.y = line.y;
          } else {
            spatialLeft.push({ y: line.y, text: cleanL });
          }
        }
      }

      if (rightStr && !MATCH_HEADER_RE.test(rightStr) && !isInstructionLine(rightStr)) {
        const hasNewRightMarker = /^(?:[a-eđA-E][\.)]|\d{1,2}[\.)]|[•\-–—])\s+/.test(rightStr);
        const cleanR = rightStr.replace(/^(?:[a-eđA-E][\.)]|\d{1,2}[\.)]|[•\-–—])\s+/, '').trim();
        if (cleanR.length >= 2) {
          const prev = spatialRight[spatialRight.length - 1];
          const dy = prev ? line.y - prev.y : 99;
          if (prev && !hasNewRightMarker && (isContinuationFragment(cleanR, prev.text) || dy < 2.1)) {
            prev.text = `${prev.text} ${cleanR}`.trim();
            prev.y = line.y;
          } else {
            spatialRight.push({ y: line.y, text: cleanR });
          }
        }
      }
    }

    if (spatialLeft.length >= 2 && spatialRight.length >= 2) {
      return {
        left: spatialLeft.map((i) => i.text),
        right: spatialRight.map((i) => i.text),
      };
    }
  }

  // Pass 3: Separate numbered list (1., 2., 3.) and lettered list (a., b., c.) in body lines
  const numberedItems: string[] = [];
  const letteredItems: string[] = [];
  for (const raw of extraLines) {
    const t = raw.replace(/\|/g, ' ').trim().normalize('NFC');
    if (!t || isInstructionLine(t) || MATCH_HEADER_RE.test(t)) continue;
    const nm = t.match(/^\d{1,2}[\.)]\s+(.+)$/);
    const lm = t.match(/^[a-eđA-E][\.)]\s+(.+)$/);
    if (nm) numberedItems.push(nm[1].trim());
    else if (lm) letteredItems.push(lm[1].trim());
  }
  if (numberedItems.length >= 2 && letteredItems.length >= 2) {
    return { left: numberedItems, right: letteredItems };
  }

  return { left: [], right: [] };
}

/** Determine whether a sub-item line like "a) ..." or "a. ..." is a real sub-question vs an MCQ option */
function isRealSubQuestion(
  label: string,
  text: string,
  parentPrompt: string,
  isMatchingParent: boolean
): boolean {
  if (isMatchingParent) return false;
  const lowerParent = parentPrompt.toLowerCase();
  const lowerText = text.toLowerCase();

  // True/False questions list their statements as a), b), c)... — keep them together as true_false statements, never split into sub-questions!
  const parentLooksLikeTrueFalse =
    /(đúng\s*(hay|hoặc|\/)\s*sai|đúng\s*(?:ghi|điền|viết)\s*(?:chữ\s*)?đ.{0,20}sai\s*(?:ghi|điền|viết)\s*(?:chữ\s*)?s|(?:ghi|điền|viết)\s*(?:chữ\s*)?đ.{0,45}đúng.{0,35}(?:chữ\s*)?s.{0,30}sai|(?:ghi|điền|viết)\s*(?:chữ\s*)?đ\s*(?:\(đúng\)\s*)?(?:hoặc|,|\/)\s*(?:chữ\s*)?s|đánh dấu.*đúng.*sai|phát biểu nào đúng.*sai|\(đ\/s\)|true\s*(or|\/)\s*false|write\s+t\s+or\s+f|\(t\/f\))/i.test(
      lowerParent
    );
  if (parentLooksLikeTrueFalse) return false;

  // If parent explicitly asks to choose A/B/C/D options and item is a short phrase, it's an option
  const parentLooksLikeMcq =
    /(chọn một đáp án|chọn đáp án đúng|khoanh vào chữ cái|đánh dấu.*ô trống trước đáp án)/i.test(
      lowerParent
    );
  const hasQuestionCue =
    text.includes('?') ||
    /^(em hãy|hãy|theo em|vì sao|tại sao|nêu|viết|điền|chọn|nối|vẽ|tô|khoanh|sắp xếp|kể tên|kể|cho biết|giải thích|so sánh|nếu\s.+thì|trong tình huống|thông tin|quyết định|khi\s+|làm thế nào|bạn\s+)/i.test(
      lowerText
    ) ||
    text.length >= 36;

  if (parentLooksLikeMcq && !hasQuestionCue) return false;
  if (hasQuestionCue) return true;
  if (/^[1-4]\)$/.test(label)) return true;

  if (
    /(tình huống|quan sát|đọc đoạn|trả lời các câu hỏi|thực hiện các yêu cầu|cho biết|từ thông tin)/i.test(
      lowerParent
    )
  ) {
    return true;
  }

  return false;
}

/** Extract reusable non-empty text items from any existing InteractionConfig */
function extractReusableItemsFromConfig(
  fromType: InteractionType,
  cfg: InteractionConfig
): string[] {
  const clean = (arr: (string | undefined)[] | undefined) =>
    (arr || []).map((s) => (s || '').trim()).filter((s) => s.length > 0);

  if (fromType === 'single_choice' || fromType === 'multiple_choice') {
    const items = clean(cfg.options?.map((o) => o.text));
    if (items.length > 0) return items;
  }
  if (fromType === 'true_false') {
    const items = clean(cfg.statements?.map((s) => s.text));
    if (items.length > 0) return items;
  }
  if (fromType === 'order_words' || fromType === 'order_images') {
    const items = clean(cfg.orderItems?.map((o) => o.text));
    if (items.length > 0) return items;
  }
  if (fromType === 'drag_drop') {
    const items = clean(cfg.dragTokens?.map((t) => t.text));
    if (items.length > 0) return items;
  }
  if (fromType === 'classify') {
    const items = clean(cfg.classify?.items.map((i) => i.text));
    if (items.length > 0) return items;
  }
  if (fromType === 'matching' || fromType === 'image_text_match') {
    const items = clean(cfg.leftItems?.map((i) => i.text));
    if (items.length > 0) return items;
  }
  if (fromType === 'fill_blank') {
    const items = clean(cfg.blanks?.map((b) => b.prompt));
    if (items.length > 0) return items;
  }

  // Fallback: pull from whichever populated collection exists in config
  return (
    clean(cfg.options?.map((o) => o.text)).length > 0
      ? clean(cfg.options?.map((o) => o.text))
      : clean(cfg.statements?.map((s) => s.text)).length > 0
      ? clean(cfg.statements?.map((s) => s.text))
      : clean(cfg.orderItems?.map((o) => o.text)).length > 0
      ? clean(cfg.orderItems?.map((o) => o.text))
      : clean(cfg.dragTokens?.map((t) => t.text))
  );
}

/** Check whether switching from `fromType` to `toType` moves across structurally incompatible interaction families */
export function isIncompatibleTypeSwitch(
  fromType: InteractionType,
  toType: InteractionType,
  currentConfig: InteractionConfig
): boolean {
  if (fromType === toType) return false;
  // true_false is structurally distinct from single_choice / multiple_choice and MUST trigger preview & confirmation!
  const choiceFamily: InteractionType[] = ['single_choice', 'multiple_choice'];
  const matchFamily: InteractionType[] = ['matching', 'image_text_match'];
  const orderFamily: InteractionType[] = ['order_words', 'order_images'];
  const textFamily: InteractionType[] = ['short_answer', 'essay', 'fill_blank'];
  const visualFamily: InteractionType[] = ['circle_target', 'coloring', 'image_marker', 'draw_write'];

  const sameFamily = [choiceFamily, matchFamily, orderFamily, textFamily, visualFamily].some(
    (fam) => fam.includes(fromType) && fam.includes(toType)
  );
  if (sameFamily) return false;

  // Only warn when the source config actually has non-empty authored content
  const hasAuthoredContent =
    (currentConfig.options || []).some((o) => o.text.trim().length > 0) ||
    (currentConfig.statements || []).some((s) => s.text.trim().length > 0) ||
    (currentConfig.leftItems || []).some((i) => i.text.trim().length > 0) ||
    (currentConfig.rightItems || []).some((i) => i.text.trim().length > 0) ||
    (currentConfig.dragTokens || []).some((t) => t.text.trim().length > 0) ||
    (currentConfig.blanks || []).some((b) => b.prompt.trim().length > 0) ||
    (currentConfig.orderItems || []).some((o) => o.text.trim().length > 0) ||
    Boolean(currentConfig.table && currentConfig.table.rows.length > 0) ||
    Boolean(currentConfig.classify && currentConfig.classify.items.length > 0);

  return hasAuthoredContent;
}

/**
 * Losslessly & non-destructively convert configuration between ANY of the 18 interaction types.
 * Always preserves existing fields (`...currentConfig`) so switching back restores original data,
 * consults independent `sourceRecognition` when recovering clean options/statements across
 * incompatible switches (e.g., `true_false` <-> `single_choice`), and NEVER fabricates or wipes content!
 */
export function convertInteractionConfigPreservingContent(
  fromType: InteractionType,
  toType: InteractionType,
  currentConfig: InteractionConfig,
  promptFallback = '',
  sourceRecognition?: SourceRecognitionData
): InteractionConfig {
  if (fromType === toType) return currentConfig;

  // 1. single_choice <-> multiple_choice: keep 100% of options, regions & HTML!
  if (
    (fromType === 'single_choice' || fromType === 'multiple_choice') &&
    (toType === 'single_choice' || toType === 'multiple_choice')
  ) {
    const existingCorrect = currentConfig.correctOptionIds || [];
    return {
      ...currentConfig,
      options:
        currentConfig.options && currentConfig.options.length > 0
          ? currentConfig.options
          : buildDefaultConfigForType(toType, promptFallback).options,
      correctOptionIds:
        toType === 'single_choice' ? existingCorrect.slice(0, 1) : existingCorrect,
    };
  }

  // 2. single/multiple -> true_false: preserve existing options intact; reuse saved statements or source statements if available
  if (
    (fromType === 'single_choice' || fromType === 'multiple_choice') &&
    toType === 'true_false'
  ) {
    const existingStatements = (currentConfig.statements || []).filter((s) => s.text.trim().length > 0);
    if (existingStatements.length > 0) {
      return {
        ...currentConfig,
        statements: currentConfig.statements,
      };
    }
    if (sourceRecognition?.extractedStatements && sourceRecognition.extractedStatements.length >= 2) {
      return {
        ...currentConfig,
        statements: sourceRecognition.extractedStatements.map((st) => ({
          id: uid('tf'),
          text: st.text,
          region: st.region,
        })),
      };
    }
    if (currentConfig.options && currentConfig.options.length > 0) {
      const correctSet = new Set(currentConfig.correctOptionIds || []);
      return {
        ...currentConfig,
        statements: currentConfig.options.map((opt) => ({
          id: opt.id,
          text: opt.text,
          region: opt.region,
          correct: correctSet.size > 0 ? correctSet.has(opt.id) : undefined,
        })),
      };
    }
  }

  // 3. true_false -> single/multiple: prefer preserved options or clean sourceRecognition.extractedOptions
  //    so leaked instruction/stem rows from a prior misclassified True/False never pollute options!
  if (
    fromType === 'true_false' &&
    (toType === 'single_choice' || toType === 'multiple_choice')
  ) {
    const existingOptions = (currentConfig.options || []).filter(
      (o) => o.text.trim().length > 0 || Boolean(o.imageDataUrl)
    );
    if (existingOptions.length >= 2) {
      return {
        ...currentConfig,
        options: currentConfig.options,
        correctOptionIds:
          toType === 'single_choice'
            ? (currentConfig.correctOptionIds || []).slice(0, 1)
            : currentConfig.correctOptionIds || [],
      };
    }
    if (sourceRecognition?.extractedOptions && sourceRecognition.extractedOptions.length >= 2) {
      return {
        ...currentConfig,
        options: sourceRecognition.extractedOptions.map((o, idx) => ({
          id: uid('opt'),
          label: o.label || String.fromCharCode(65 + idx),
          text: o.text,
          textHtml: plainTextToRichHtml(o.text),
          region: o.region,
        })),
        correctOptionIds: [],
      };
    }
    if (currentConfig.statements && currentConfig.statements.length > 0) {
      // Filter out any accidentally leaked instruction/question fragments while preserving genuine statements
      const cleanStmts = currentConfig.statements.filter((st) => {
        const t = st.text.trim();
        return t.length > 0 && !isInstructionLine(t);
      });
      const sourceList = cleanStmts.length >= 2 ? cleanStmts : currentConfig.statements;
      const options: ChoiceOption[] = sourceList.map((st, idx) => ({
        id: st.id,
        label: String.fromCharCode(65 + idx),
        text: st.text,
        textHtml: plainTextToRichHtml(st.text),
        region: st.region,
      }));
      const correctIds = sourceList.filter((st) => st.correct === true).map((st) => st.id);
      return {
        ...currentConfig,
        options,
        correctOptionIds: toType === 'single_choice' ? correctIds.slice(0, 1) : correctIds,
      };
    }
  }

  // 4. General non-destructive switch across all 18 types:
  // Keep `...currentConfig` intact, reuse already-populated target fields if switching back,
  // or map reusable items from the source config!
  const defaults = buildDefaultConfigForType(toType, promptFallback);
  const reusable = extractReusableItemsFromConfig(fromType, currentConfig);

  switch (toType) {
    case 'single_choice':
    case 'multiple_choice': {
      const existingNonEmpty = (currentConfig.options || []).some((o) => o.text.trim().length > 0);
      const options: ChoiceOption[] = existingNonEmpty
        ? currentConfig.options!
        : reusable.length >= 2
        ? reusable.map((text, idx) => ({
            id: uid('opt'),
            label: String.fromCharCode(65 + idx),
            text,
            textHtml: plainTextToRichHtml(text),
          }))
        : defaults.options!;
      return {
        ...currentConfig,
        options,
        correctOptionIds:
          toType === 'single_choice'
            ? (currentConfig.correctOptionIds || []).slice(0, 1)
            : currentConfig.correctOptionIds || [],
      };
    }
    case 'true_false': {
      const existingNonEmpty = (currentConfig.statements || []).some((s) => s.text.trim().length > 0);
      return {
        ...currentConfig,
        statements: existingNonEmpty
          ? currentConfig.statements
          : reusable.length > 0
          ? reusable.map((text) => ({ id: uid('tf'), text }))
          : defaults.statements,
      };
    }
    case 'matching':
    case 'image_text_match': {
      const hasLeft = (currentConfig.leftItems || []).some((i) => i.text.trim() || i.imageDataUrl);
      const hasRight = (currentConfig.rightItems || []).some((i) => i.text.trim() || i.imageDataUrl);
      return {
        ...currentConfig,
        leftItems: hasLeft
          ? currentConfig.leftItems
          : reusable.length >= 2
          ? reusable.map((text) => ({ id: uid('L'), text }))
          : defaults.leftItems,
        rightItems: hasRight ? currentConfig.rightItems : defaults.rightItems,
        correctMatches: currentConfig.correctMatches || {},
      };
    }
    case 'drag_drop': {
      const hasTokens = (currentConfig.dragTokens || []).some(
        (t) => t.text.trim() && !/^Thẻ \d+$/.test(t.text.trim())
      );
      return {
        ...currentConfig,
        dragTokens: hasTokens
          ? currentConfig.dragTokens
          : reusable.length >= 2
          ? reusable.map((text) => ({ id: uid('tok'), text }))
          : defaults.dragTokens,
        dragSlots:
          currentConfig.dragSlots && currentConfig.dragSlots.length > 0
            ? currentConfig.dragSlots
            : reusable.length >= 2
            ? reusable.map((_, i) => ({ id: uid('slot'), label: `Ô đích ${i + 1}` }))
            : defaults.dragSlots,
      };
    }
    case 'order_words':
    case 'order_images': {
      const hasOrder = (currentConfig.orderItems || []).some(
        (o) => o.text.trim() && !/^(Từ|Bước \/ Tranh) \d+$/.test(o.text.trim())
      );
      return {
        ...currentConfig,
        orderItems: hasOrder
          ? currentConfig.orderItems
          : reusable.length >= 2
          ? reusable.map((text) => ({ id: uid('ord'), text }))
          : defaults.orderItems,
        correctOrderIds: currentConfig.correctOrderIds || [],
      };
    }
    case 'classify': {
      const hasClassify = Boolean(
        currentConfig.classify &&
          currentConfig.classify.items.some((i) => i.text.trim() && !/^Đối tượng \d+$/.test(i.text.trim()))
      );
      return {
        ...currentConfig,
        classify: hasClassify
          ? currentConfig.classify
          : reusable.length >= 2
          ? {
              groups: currentConfig.classify?.groups || defaults.classify!.groups,
              items: reusable.map((text) => ({ id: uid('cit'), text })),
            }
          : defaults.classify,
      };
    }
    case 'fill_blank':
      return {
        ...currentConfig,
        blanks:
          currentConfig.blanks && currentConfig.blanks.length > 0
            ? currentConfig.blanks
            : defaults.blanks,
      };
    case 'math_fill':
      return {
        ...currentConfig,
        mathRows:
          currentConfig.mathRows && currentConfig.mathRows.length > 0
            ? currentConfig.mathRows
            : defaults.mathRows,
      };
    case 'table_complete':
      return {
        ...currentConfig,
        table: currentConfig.table || defaults.table,
      };
    case 'image_marker':
      return {
        ...currentConfig,
        markerLabels: currentConfig.markerLabels || defaults.markerLabels,
        sampleRubric: currentConfig.sampleRubric || defaults.sampleRubric,
      };
    case 'short_answer':
      return {
        ...currentConfig,
        acceptedShortAnswers: currentConfig.acceptedShortAnswers || [],
      };
    default:
      return {
        ...currentConfig,
        sampleRubric: currentConfig.sampleRubric || defaults.sampleRubric,
      };
  }
}

/** Backward-compatible alias for lossless interaction type conversion */
export const convertChoiceInteractionConfig = convertInteractionConfigPreservingContent;

/** Analyze full context (stem + instruction + options + PDF vector layout) to classify into 18 interaction types */
export function classifyInteractionType(
  prompt: string,
  extraLines: string[],
  hasTableLayout: boolean,
  optionCount = 0,
  hasCheckboxStyle = false,
  hasTwoColumnMatchData = false,
  blockLayout?: PdfLayoutFeatures,
  standaloneWritingLineCount = 0,
  filteredOptionCheckboxCount?: number
): {
  type: InteractionType;
  status: DetectionStatus;
  confidence: number;
  notes?: string;
  needsTypeConfirmation?: boolean;
  suggestedInteractionTypes?: InteractionType[];
  evidence?: string[];
} {
  const combined = `${prompt} ${extraLines.join(' ')}`.toLowerCase().normalize('NFC');
  const stemOnly = prompt.toLowerCase().normalize('NFC');
  const cleanCheckboxes = blockLayout
    ? filterCheckboxesOutsideIllustrations(blockLayout.checkboxes, blockLayout.imageRegions)
    : [];
  const vectorCheckboxCount =
    typeof filteredOptionCheckboxCount === 'number'
      ? filteredOptionCheckboxCount
      : cleanCheckboxes.length;
  const vectorImageCount = blockLayout?.imageRegions.length || 0;
  const hasRightTfCheckboxes = looksLikeRightAlignedTrueFalseCheckboxes(blockLayout);

  // Explicit choice-only negative guards so the word "đúng" in "đáp án đúng" NEVER triggers true_false!
  const hasChoiceOnlyDungPhrase =
    /(?:đ[áàảãạăa]p\s+[áàảãạăâa]n\s+đ[úùủũụ]ng|câu\s+trả\s+lời\s+đúng|phương\s+án\s+đúng|ý\s+đúng|[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng\s+trước\s+đ[áàảãạăa]p\s+[áàảãạăâa]n\s+đ[úùủũụ]ng|ô\s+trống\s+trước\s+câu\s+trả\s+lời\s+đúng|ô\s+trống\s+trước\s+ý\s+đúng|chữ\s*(?:cái\s*)?đặt\s+trước\s+(?:câu\s+trả\s+lời|đáp\s+án)\s+đúng)/iu.test(
      combined
    );
  const hasExplicitPluralChoice =
    /(chọn các đáp án đúng|những ý nào đúng|đánh dấu vào các ô thích hợp|những việc nào nên làm|những việc nào không nên làm|chọn nhiều đáp án|chọn tất cả|các phương án đúng|những thiết bị nào|những câu nào đúng|các đáp án đúng|những hành động nào|những thông tin nào|các câu trả lời đúng|choose\s+all\s+correct)/i.test(
      combined
    );
  const hasExplicitSingleChoice =
    !hasExplicitPluralChoice &&
    /(chọn một đáp án đúng|chọn đáp án đúng nhất|chọn phương án đúng nhất|khoanh vào chữ\s*(?:cái\s*)?đặt trước (?:câu trả lời|đáp án) đúng|chọn câu trả lời đúng nhất|[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng\s+trước\s+đ[áàảãạăa]p\s+[áàảãạăâa]n\s+đ[úùủũụ]ng|ô trống trước câu trả lời đúng|ô trống trước ý đúng|đáp án nào đúng|chọn đáp án đúng|chọn phương án đúng|chọn câu đúng|thông tin nào giúp|choose\s+the\s+correct\s+(answer|option|word|letter)|circle\s+the\s+correct\s+(answer|letter|option)|listen\s+and\s+(tick|circle))/iu.test(
      combined
    );

  // 1. Image-text matching vs Two-column matching (Toán, Tiếng Việt, Tiếng Anh, Khoa học, Lịch sử, Tin học)
  if (
    /(nối.{0,30}hình.{0,25}chữ|ghép hình.{0,25}chữ|nối hình.{0,25}mô tả|nối hình.{0,25}tên|nối tranh.{0,25}câu|ghép tranh.{0,25}chữ|nối từ với hình|match\s+(?:the\s+)?pictures?\s+with|match\s+each\s+picture)/i.test(
      stemOnly
    ) ||
    (/(em hãy nối|hãy nối|ghép đôi|ghép mỗi)/i.test(stemOnly) && vectorImageCount >= 2)
  ) {
    return {
      type: 'image_text_match',
      status: 'detected',
      confidence: 0.91,
      evidence: ['Phát hiện yêu cầu nối hình với chữ/mô tả'],
    };
  }
  if (
    /(em hãy nối|hãy nối|nối\s*(hai\s*cột|cột|mỗi|các|phép tính|từ|thông tin|ý|ô|thao tác|ký tự|đối tượng|mốc thời gian|sự kiện|từng)|ghép đôi|ghép cột|ghép mỗi|nối\s+.{2,40}\s+với\s+|match\s+(?:column|the\s+words|each|a\s+with\s+b|the\s+questions))/i.test(
      stemOnly
    ) ||
    (/(nối\s*(hai\s*cột|cột|mỗi|các)|ghép đôi|ghép cột|\bmatch\b)/i.test(combined) &&
      (hasTwoColumnMatchData || hasTableLayout))
  ) {
    return {
      type: 'matching',
      status: 'detected',
      confidence: 0.92,
      evidence: hasTwoColumnMatchData
        ? ['Phát hiện yêu cầu nối và bố cục 2 cột rõ ràng']
        : ['Phát hiện từ khóa yêu cầu nối cặp'],
    };
  }

  // 2. True / False (Multi-evidence: check phrase cues on stem/instruction ONLY, never letting an option containing "đúng hay sai" hijack a choice question!)
  const hasExplicitTrueFalseStemCue =
    /(đúng\s*(hay|hoặc|\/)\s*sai|đúng\s*(?:ghi|điền|viết)\s*(?:chữ\s*)?đ.{0,20}sai\s*(?:ghi|điền|viết)\s*(?:chữ\s*)?s|(?:ghi|điền|viết)\s*(?:chữ\s*)?đ.{0,45}đúng.{0,35}(?:chữ\s*)?s.{0,30}sai|(?:ghi|điền|viết)\s*(?:chữ\s*)?đ\s*(?:\(đúng\)\s*)?(?:hoặc|,|\/)\s*(?:chữ\s*)?s|đánh dấu.*đúng.*sai|phát biểu nào đúng.*sai|\(đ\/s\)|khoanh.*đ.*s|true\s*(or|\/)\s*false|write\s+t\s+or\s+f|\(t\/f\))/i.test(
      stemOnly
    );
  const hasExplicitTrueFalseTableMarker =
    /(?:đ\s*\|\s*s|đúng\s*\|\s*sai|\(đ\/s\)|\(t\/f\))/i.test(combined);
  const hasExplicitTrueFalseText =
    hasExplicitTrueFalseStemCue || hasExplicitTrueFalseTableMarker;
  if (
    hasExplicitTrueFalseText ||
    (hasRightTfCheckboxes && !hasChoiceOnlyDungPhrase && !hasExplicitSingleChoice && !hasExplicitPluralChoice)
  ) {
    return {
      type: 'true_false',
      status: 'detected',
      confidence: hasExplicitTrueFalseText ? 0.94 : 0.86,
      evidence: hasExplicitTrueFalseText
        ? ['Phát hiện cấu trúc Đúng / Sai rõ ràng']
        : ['Phát hiện bảng/cặp ô tích 2 cột Đúng – Sai'],
    };
  }

  // 3. Coloring (Mĩ thuật, Toán phân số, TN&XH, Âm nhạc)
  if (/(tô màu|tô đậm màu|dùng bút màu|\bcolour\b|\bcolor\s+the\b)/i.test(stemOnly)) {
    return { type: 'coloring', status: 'detected', confidence: 0.9, evidence: ['Yêu cầu tô màu'] };
  }

  // 4. Circle target (distinct from "khoanh vào chữ cái" MCQ!)
  if (
    /(khoanh tròn vào|khoanh vào hình|khoanh vào đồ vật|khoanh vào bộ phận|khoanh vào số|circle\s+the\s+picture|circle\s+the\s+object)/i.test(
      stemOnly
    ) &&
    !/chữ cái|đáp án|answer|letter/i.test(stemOnly)
  ) {
    return {
      type: 'circle_target',
      status: 'detected',
      confidence: 0.87,
      evidence: ['Yêu cầu khoanh tròn đối tượng/hình'],
    };
  }

  // 5. Image marker / label on image (Khoa học bộ phận, Lịch sử & Địa lí lược đồ/bản đồ)
  if (
    /(điền nhãn trên hình|chú thích trên hình|đánh dấu vào hình|chỉ ra trên hình|đánh dấu vị trí|đánh dấu trên lược đồ|chỉ trên bản đồ|điền tên bộ phận|label\s+the\s+(picture|diagram|parts))/i.test(
      stemOnly
    )
  ) {
    return {
      type: 'image_marker',
      status: 'detected',
      confidence: 0.86,
      evidence: ['Yêu cầu đánh dấu/chú thích trên hình'],
    };
  }

  // 6. Draw / write (Toán hình học, Mĩ thuật, Tiếng Việt tập viết, Tin học sơ đồ)
  if (
    /(vẽ sơ đồ|sơ đồ hình cây|em hãy vẽ|vẽ hình|vẽ thêm|tập viết|viết chữ mẫu|vẽ lại|\bdraw\s+(a|the)\b)/i.test(
      stemOnly
    )
  ) {
    return {
      type: 'draw_write',
      status: 'detected',
      confidence: 0.89,
      evidence: ['Yêu cầu vẽ/tập viết'],
    };
  }

  // 7. Order images / steps / historical events
  if (
    /(sắp xếp.*tranh|sắp xếp.*hình|thứ tự các bước|sắp xếp.*bước|sắp xếp.*quy trình|sắp xếp.*sự kiện|đánh số thứ tự.*(hình|tranh|bước|sự kiện)|listen\s+and\s+number|number\s+the\s+pictures)/i.test(
      stemOnly
    )
  ) {
    return {
      type: 'order_images',
      status: 'detected',
      confidence: 0.86,
      evidence: ['Yêu cầu sắp xếp thứ tự tranh/bước'],
    };
  }

  // 8. Order words into sentence (Tiếng Việt, Tiếng Anh)
  if (
    /(sắp xếp.*từ.*câu|xếp từ thành câu|sắp xếp lại các từ|put\s+the\s+words\s+in\s+(the\s+correct\s+)?order|reorder\s+the\s+words|unscramble\s+the\s+sentence)/i.test(
      stemOnly
    )
  ) {
    return {
      type: 'order_words',
      status: 'detected',
      confidence: 0.88,
      evidence: ['Yêu cầu sắp xếp từ thành câu'],
    };
  }

  // 9. Classify objects
  if (
    /(phân loại|xếp vào nhóm|chia thành.*nhóm|nhóm nào|thuộc loại nào|xếp các từ.*vào nhóm|sort\s+into\s+groups|categorize)/i.test(
      stemOnly
    )
  ) {
    return {
      type: 'classify',
      status: 'detected',
      confidence: 0.86,
      evidence: ['Yêu cầu phân loại theo nhóm'],
    };
  }

  // 10. Drag & drop
  if (
    /(kéo thả|chọn từ cho sẵn.*điền|dùng các từ sau.*điền|chọn từ thích hợp trong khung|chọn tiếng thích hợp.*điền|choose\s+the\s+words?\s+from\s+the\s+box)/i.test(
      stemOnly
    )
  ) {
    return {
      type: 'drag_drop',
      status: 'detected',
      confidence: 0.85,
      evidence: ['Yêu cầu chọn từ cho sẵn để kéo thả/điền'],
    };
  }

  // 11. Complete table
  if (
    /(hoàn thành bảng|điền vào bảng|bảng sau|điền thông tin vào bảng|hoàn thành sơ đồ|complete\s+the\s+table)/i.test(
      stemOnly
    ) ||
    (hasTableLayout && /bảng|cột|table/.test(stemOnly) && !/đúng|sai|true|false/.test(combined))
  ) {
    return {
      type: 'table_complete',
      status: 'detected',
      confidence: 0.86,
      evidence: ['Phát hiện yêu cầu và bố cục bảng'],
    };
  }

  // 12. Multiple choice (explicit plural cues — NEVER inferred from square checkboxes alone!)
  if (hasExplicitPluralChoice) {
    return {
      type: 'multiple_choice',
      status: optionCount >= 2 ? 'detected' : 'needs_review',
      confidence: optionCount >= 2 ? 0.92 : 0.78,
      evidence: ['Từ khóa yêu cầu chọn nhiều phương án đúng'],
    };
  }

  // 13. Single choice (explicit singular cues + options/checkboxes)
  if (hasExplicitSingleChoice && (optionCount >= 2 || vectorCheckboxCount >= 2)) {
    return {
      type: 'single_choice',
      status: 'detected',
      confidence: 0.93,
      evidence: ['Từ khóa chọn một đáp án đúng + danh sách phương án'],
    };
  }
  if (hasExplicitSingleChoice) {
    return {
      type: 'single_choice',
      status: 'needs_review',
      confidence: 0.78,
      needsTypeConfirmation: false,
      notes: 'Đã nhận diện câu chọn một đáp án, nhưng cần kiểm tra thêm nội dung phương án.',
      evidence: ['Từ khóa chọn một đáp án đúng'],
    };
  }

  // 14. Math fill (Toán: phép tính, đặt tính, tìm x, phân số, tính nhẩm — must run before bare "ô trống" choice cue when <2 options)
  const looksLikeMathFill =
    /(phép tính|đặt tính rồi tính|đặt tính|điền số thích hợp vào ô trống|tính nhẩm|tìm\s+x\b|tính giá trị biểu thức|\d+\s*[+\-×÷x:]\s*(?:\.\.\.|_|\[|\?|□|☐)|\d+\/\d+\s*[+\-×÷:])/iu.test(
      combined
    );
  if (looksLikeMathFill && optionCount < 2) {
    return {
      type: 'math_fill',
      status: 'detected',
      confidence: 0.87,
      evidence: ['Phát hiện biểu thức toán học / điền số'],
    };
  }

  // 15. Checkbox / mark choice phrasing OR >=2 extracted choice options / vector checkboxes
  const isFillIntoBoxCue =
    /(điền\s+(?:số|từ|chữ|dấu|tiếng|vần|tên|kết quả|thích hợp).{0,25}vào\s+ô\s+trống)/i.test(
      combined
    );
  const hasMarkOrChoiceCue =
    !isFillIntoBoxCue &&
    /(đ[áàảãạa]nh\s+d[ấầẩẫậáàảãạa]u\s*[✓✔x×v]?|tích vào ô|[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng\s*(?:trước|sau|ứng với|đặt trước)|chọn đáp án đúng|khoanh vào chữ cái|phương án đúng|choose\s+a,\s*b|tick\s+the\s+correct)/iu.test(
      combined
    );
  if (hasMarkOrChoiceCue || optionCount >= 2 || vectorCheckboxCount >= 2) {
    const looksPlural = /(các\s+ô|những|nhiều|các\s+ý|các\s+phương án|các\s+câu)/.test(combined);
    const usesCheckboxes = hasCheckboxStyle || vectorCheckboxCount >= 2;

    // Never silently force ambiguous checkbox questions to confirmed single_choice — ask teacher to confirm!
    if (usesCheckboxes && !looksPlural && !hasExplicitSingleChoice && !hasChoiceOnlyDungPhrase) {
      return {
        type: 'single_choice',
        status: 'needs_review',
        confidence: 0.74,
        needsTypeConfirmation: true,
        suggestedInteractionTypes: ['single_choice', 'multiple_choice', 'true_false'],
        notes:
          'Phát hiện ô tích nhưng chưa rõ chọn 1 hay nhiều đáp án — giáo viên hãy xác nhận dạng bài.',
        evidence: ['Phát hiện ô tích/phương án trả lời'],
      };
    }
    return {
      type: looksPlural ? 'multiple_choice' : 'single_choice',
      status: optionCount < 2 ? 'needs_review' : 'detected',
      confidence: optionCount >= 2 ? 0.88 : 0.72,
      needsTypeConfirmation: optionCount < 2,
      suggestedInteractionTypes:
        optionCount < 2 ? ['single_choice', 'multiple_choice', 'true_false'] : undefined,
      notes: optionCount < 2 ? 'Cần kiểm tra lại danh sách phương án trả lời.' : undefined,
      evidence: [
        looksPlural ? 'Dấu hiệu chọn nhiều đáp án' : 'Dấu hiệu trắc nghiệm chọn đáp án',
      ],
    };
  }

  if (looksLikeMathFill) {
    return {
      type: 'math_fill',
      status: 'detected',
      confidence: 0.86,
      evidence: ['Phát hiện biểu thức toán học'],
    };
  }

  // 16. Distinguish INLINE fill-in-the-blank from STANDALONE dotted writing lines (short_answer / essay)!
  // Lines consisting purely of dots (`..........`) are writing regions, NEVER separate fill_blank inputs!
  const hasExplicitInlineFillCue =
    /(điền từ|điền chữ|điền tiếng|điền vần|điền số|điền dấu|điền tên|điền khuyết|điền vào chỗ chấm|điền\s+.{1,20}vào\s+ô\s+trống|fill\s+in\s+the\s+blank|complete\s+the\s+sentence|nếu\s+.{3,}\s+thì)/i.test(
      combined
    );
  const nonStandaloneText = [
    prompt,
    ...extraLines.filter((l) => !isStandaloneWritingLine(l)),
  ].join(' ');
  const hasInlineBlankInSentence =
    /[^\s.…_]{2,}\s*(?:\.{4,}|_{3,})|(?:\.{4,}|_{3,})\s*[^\s.…_]{2,}/.test(nonStandaloneText);

  if (hasExplicitInlineFillCue || (hasInlineBlankInSentence && standaloneWritingLineCount === 0)) {
    return {
      type: 'fill_blank',
      status: 'detected',
      confidence: 0.86,
      evidence: ['Phát hiện chỗ trống xen giữa câu văn'],
    };
  }

  // 17. Essay (explicit explanation/paragraph cues OR >= 3 standalone writing lines)
  const hasExplicitEssayCue =
    /(vì sao|tại sao|em hãy giải thích|kể lại|trình bày|nêu cảm nghĩ|viết đoạn văn|đặt\s+(?:một\s+)?câu\s+với|bài giải|theo em.*nên làm gì|write\s+about|write\s+a\s+short\s+paragraph)/i.test(
      combined
    );
  if (hasExplicitEssayCue || standaloneWritingLineCount >= 3) {
    return {
      type: 'essay',
      status: hasExplicitEssayCue ? 'detected' : 'needs_review',
      confidence: hasExplicitEssayCue ? 0.85 : 0.76,
      needsTypeConfirmation: !hasExplicitEssayCue,
      suggestedInteractionTypes: !hasExplicitEssayCue
        ? ['essay', 'short_answer', 'fill_blank']
        : undefined,
      notes: !hasExplicitEssayCue
        ? `Phát hiện ${standaloneWritingLineCount} dòng kẻ viết liên tiếp — đã gộp thành 1 vùng tự luận; giáo viên có thể đổi sang Trả lời ngắn nếu phù hợp.`
        : undefined,
      evidence: [
        hasExplicitEssayCue
          ? 'Từ khóa câu hỏi tự luận / giải thích'
          : `Phát hiện ${standaloneWritingLineCount} dòng chấm viết liên tiếp (gộp 1 vùng trả lời)`,
      ],
    };
  }

  // 18. Short answer (explicit short-answer cues OR 1–2 standalone writing lines)
  const hasExplicitShortCue =
    /(cho biết|kể tên|gọi tên|là gì|bao nhiêu|ở đâu|chu vi|diện tích|hỏi còn lại|tất cả có bao nhiêu|đọc hiểu|read\s+and\s+answer|answer\s+the\s+question|what\s+is|where\s+is|how\s+many|quyết định gì|thông tin gì|viết câu trả lời|em hãy viết)/i.test(
      combined
    );
  if (hasExplicitShortCue || standaloneWritingLineCount >= 1) {
    return {
      type: 'short_answer',
      status: hasExplicitShortCue && standaloneWritingLineCount <= 2 ? 'detected' : 'needs_review',
      confidence: hasExplicitShortCue ? 0.82 : 0.72,
      needsTypeConfirmation: !hasExplicitShortCue,
      suggestedInteractionTypes: ['short_answer', 'essay', 'fill_blank'],
      notes: !hasExplicitShortCue
        ? 'Phát hiện dòng kẻ viết trả lời — giáo viên hãy kiểm tra xác nhận Trả lời ngắn hay Tự luận.'
        : undefined,
      evidence: [
        standaloneWritingLineCount >= 1
          ? `Phát hiện ${standaloneWritingLineCount} dòng chấm viết ngắn`
          : 'Từ khóa câu hỏi trả lời ngắn',
      ],
    };
  }

  // 19. Two-column data without explicit "nối" verb -> suggest matching/table rather than forcing short_answer!
  if (hasTwoColumnMatchData) {
    return {
      type: 'matching',
      status: 'needs_review',
      confidence: 0.68,
      needsTypeConfirmation: true,
      suggestedInteractionTypes: ['matching', 'table_complete', 'short_answer'],
      notes: 'Phát hiện bố cục 2 cột nhưng thiếu từ khóa rõ ràng — giáo viên hãy xác nhận dạng bài.',
      evidence: ['Phát hiện bố cục 2 cột đối xứng'],
    };
  }

  // 20. Insufficient evidence -> NEVER claim confident detection; present ranked suggestions for teacher confirmation!
  const rankedSuggestions: InteractionType[] =
    vectorImageCount > 0
      ? ['image_text_match', 'circle_target', 'image_marker', 'short_answer']
      : hasTableLayout
      ? ['table_complete', 'true_false', 'matching', 'short_answer']
      : ['short_answer', 'single_choice', 'multiple_choice', 'essay'];

  return {
    type: 'short_answer',
    status: 'needs_review',
    confidence: 0.48,
    needsTypeConfirmation: true,
    suggestedInteractionTypes: rankedSuggestions,
    notes: 'Chưa đủ căn cứ tự động xác định chắc chắn dạng bài — giáo viên hãy chọn dạng tương tác phù hợp.',
    evidence: ['Cần giáo viên xác nhận dạng bài phù hợp với PDF gốc'],
  };
}

/** Parse real arithmetic equations like "12 + ... = 20", "... × 3 = 15", "45 - 12 = ..." into MathCell[] rows */
function extractMathRowsFromLines(prompt: string, extraLines: string[]) {
  const cleanExtra = extraLines
    .flatMap((line) => line.split(/[;|]/))
    .map((s) => s.trim())
    .filter(Boolean);
  const candidates =
    cleanExtra.length > 0
      ? cleanExtra
      : prompt
          .split(/[;|]/)
          .map((s) => s.trim())
          .filter(Boolean);

  const eqRe =
    /(\d+(?:[.,\/]\d+)?|\.{2,}|_{2,}|\[\s*\]|\(\s*\)|\?|□|☐)\s*([+\-×÷x:*])\s*(\d+(?:[.,\/]\d+)?|\.{2,}|_{2,}|\[\s*\]|\(\s*\)|\?|□|☐)\s*=\s*(\d+(?:[.,\/]\d+)?|\.{2,}|_{2,}|\[\s*\]|\(\s*\)|\?|□|☐)/gi;

  const isBlankToken = (tok: string) => /^(\.{2,}|_{2,}|\[\s*\]|\(\s*\)|\?|□|☐)$/.test(tok.trim());
  const rows: NonNullable<InteractionConfig['mathRows']> = [];

  for (const text of candidates) {
    let m: RegExpExecArray | null;
    while ((m = eqRe.exec(text)) !== null) {
      const [, left, rawOp, right, res] = m;
      const op = rawOp === 'x' || rawOp === '*' ? '×' : rawOp === ':' ? '÷' : rawOp;
      const leftBlank = isBlankToken(left);
      const rightBlank = isBlankToken(right);
      const resBlank = isBlankToken(res) || (!leftBlank && !rightBlank);
      rows.push([
        { id: uid('m'), isBlank: leftBlank, value: leftBlank ? '' : left },
        { id: uid('m'), isBlank: false, operator: op },
        { id: uid('m'), isBlank: rightBlank, value: rightBlank ? '' : right },
        { id: uid('m'), isBlank: false, operator: '=' },
        { id: uid('m'), isBlank: resBlank, value: resBlank ? '' : res },
      ]);
      if (rows.length >= 6) break;
    }
    if (rows.length >= 6) break;
  }

  return rows;
}

/** Extract real table headers and rows from multi-column `|` lines or spatial spans */
function extractTableFromLines(extraLines: string[], bodyLineObjs: PdfTextLine[]) {
  const rawPipeRows = extraLines
    .filter((l) => l.includes('|') && !isInstructionLine(l))
    .map((l) =>
      l
        .split('|')
        .map((c) => c.trim().normalize('NFC'))
        .filter((_, idx, arr) => !(idx === 0 && arr[0] === '') && !(idx === arr.length - 1 && arr[idx] === ''))
    )
    .filter((r) => r.length >= 2);

  if (rawPipeRows.length >= 2) {
    const colCount = Math.max(2, Math.min(5, Math.max(...rawPipeRows.map((r) => r.length))));
    const headers = Array.from({ length: colCount }, (_, i) => rawPipeRows[0][i] || `Cột ${i + 1}`);
    const dataRows = rawPipeRows.slice(1).map((r) => ({
      id: uid('row'),
      cells: Array.from({ length: colCount }, (_, colIndex) => {
        const val = (r[colIndex] || '').trim();
        const isBlank =
          !val || /^(\.{2,}|_{2,}|\?|□|☐|\[\s*\]|\(\s*\))$/.test(val) || (colIndex > 0 && !val);
        return {
          colIndex,
          fixedText: isBlank ? undefined : val,
          isEditable: isBlank || (colIndex === colCount - 1 && r.length < colCount),
          expectedAnswer: '',
        };
      }),
    }));
    // Ensure at least one editable cell per row
    for (const row of dataRows) {
      if (!row.cells.some((c) => c.isEditable)) {
        const lastCell = row.cells[row.cells.length - 1];
        lastCell.isEditable = true;
        lastCell.expectedAnswer = '';
        lastCell.fixedText = undefined;
      }
    }
    return { headers, rows: dataRows };
  }

  // Fallback: try 2-column spatial extraction
  const cols = extractMatchingColumns(bodyLineObjs, extraLines);
  if (cols.left.length >= 2) {
    return {
      headers: ['Nội dung / Điều kiện', 'Kết quả / Điền vào bảng'],
      rows: cols.left.map((text, idx) => ({
        id: uid('row'),
        cells: [
          { colIndex: 0, fixedText: text, isEditable: false },
          {
            colIndex: 1,
            fixedText: cols.right[idx] && !/\.{2,}|_{2,}/.test(cols.right[idx]) ? undefined : undefined,
            isEditable: true,
            expectedAnswer: '',
          },
        ],
      })),
    };
  }

  return null;
}

/** Extract drag-and-drop word bank tokens and target sentence slots from real PDF lines */
function extractDragDropFromLines(prompt: string, extraLines: string[]) {
  const cleanExtra = extraLines.map((l) => l.trim().normalize('NFC')).filter(Boolean);
  const allLines = cleanExtra.length > 0 ? cleanExtra : [prompt.trim().normalize('NFC')].filter(Boolean);
  let tokens: string[] = [];
  const slots: string[] = [];

  for (const line of allLines) {
    if (isInstructionLine(line)) continue;
    // Detect word bank line: e.g. "(bàn phím, chuột, màn hình)" or "bàn phím / chuột / loa" or "Từ gợi ý: ..."
    const bankMatch =
      line.match(/(?:từ cho sẵn|từ gợi ý|trong khung|cho các từ|words?)\s*[:\-]\s*(.+)$/i) ||
      line.match(/^\(([^()]{4,160})\)$/) ||
      line.match(/^\[([^\[\]]{4,160})\]$/);
    if (bankMatch && tokens.length === 0) {
      const parts = bankMatch[1]
        .split(/[,;\/|]/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && p.length < 48);
      if (parts.length >= 2) {
        tokens = parts;
        continue;
      }
    }
    // Line with blanks becomes a drag slot
    if (/(\.{3,}|_{3,}|\(\s*\d?\s*\)|\[\s*\])/.test(line)) {
      slots.push(line.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim());
    } else if (tokens.length === 0 && /[\/,;|]/.test(line)) {
      const parts = line
        .split(/[\/,;|]/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && p.length < 48);
      if (parts.length >= 2 && parts.length <= 10) {
        tokens = parts;
      }
    }
  }

  // Fallback to prompt if extraLines had no bank/slots
  if (tokens.length === 0 && cleanExtra.length > 0) {
    const promptBank = prompt.match(/(?:từ cho sẵn|từ gợi ý|trong khung|cho các từ)\s*[:\-]\s*([^.\n]+)/i);
    if (promptBank) {
      const parts = promptBank[1]
        .split(/[,;\/|]/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && p.length < 48);
      if (parts.length >= 2) tokens = parts;
    }
  }

  return { tokens, slots };
}

/** Extract classification groups & items from real PDF prompt and body lines */
function extractClassifyFromLines(prompt: string, extraLines: string[]) {
  const groups: string[] = [];
  const items: string[] = [];

  // Look for explicit group names in prompt, e.g. "vào 2 nhóm: Động vật và Thực vật" or "vào hai nhóm Thiết bị vào và Thiết bị ra:"
  const groupPhrase = prompt.match(
    /(?:vào|thành)\s*(?:\d|hai|ba|bốn|các)?\s*nhóm\s*[:]?\s*([^.?:\n]+)/i
  );
  if (groupPhrase) {
    const splitGroups = groupPhrase[1]
      .split(/\s+(?:và|hoặc|&)\s+|[,;\/]/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 60);
    if (splitGroups.length >= 2) {
      groups.push(...splitGroups.slice(0, 4));
    }
  }

  for (const raw of extraLines) {
    const line = raw.trim().normalize('NFC');
    if (!line || isInstructionLine(line)) continue;
    const grpHeader = line.match(/^(?:nhóm\s*\d+|loại\s*\d+)\s*[:\-]\s*(.+)$/i);
    if (grpHeader) {
      groups.push(grpHeader[1].trim());
      continue;
    }
    if (line.includes('|') && groups.length === 0) {
      const cols = line
        .split('|')
        .map((c) => c.trim())
        .filter((c) => c.length >= 2);
      if (cols.length >= 2 && cols.length <= 4) {
        groups.push(...cols);
        continue;
      }
    }
    // Extract comma/slash/bullet separated items
    const parts = line
      .replace(/^[•\-–—□☐]+\s*/, '')
      .split(/[,;\/|]/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 2 && p.length <= 80);
    if (parts.length >= 2) {
      items.push(...parts);
    } else if (line.length >= 2 && line.length <= 100) {
      items.push(line.replace(/^(?:\d{1,2}[\.)]|[a-eA-E][\.)]|[•\-–—□☐])\s+/, '').trim());
    }
  }

  return { groups, items };
}

/** Build a clean InteractionConfig for any of the 18 types, auto-filling REAL extracted PDF content */
export function buildDefaultConfigForType(
  type: InteractionType,
  prompt = '',
  extraLines: string[] = [],
  extractedOptions: ExtractedOptionCandidate[] = [],
  bodyLineObjs: PdfTextLine[] = [],
  blockLayout?: PdfLayoutFeatures
): InteractionConfig {
  const opts =
    extractedOptions.length >= 2
      ? extractedOptions
      : extractImplicitChoiceOptions(extraLines, prompt, -1, bodyLineObjs, blockLayout);

  switch (type) {
    case 'single_choice':
    case 'multiple_choice': {
      // Last-resort check: if explicit/implicit still found <2, see if extraLines has 2..6 clean non-instruction lines
      let finalOpts = opts;
      if (finalOpts.length < 2 && extraLines.length >= 2) {
        const cleanLines = extraLines
          .map((l) =>
            l
              .replace(/\|/g, ' ')
              .replace(/^[□☐▢⬜○◯•\-–—\uF06F\uF0A8\uF0FE\uF071]+\s*/u, '')
              .replace(/\s+/g, ' ')
              .trim()
              .normalize('NFC')
          )
          .filter(
            (l) =>
              l.length >= 2 &&
              l.length <= 220 &&
              !isInstructionLine(l) &&
              !TF_HEADER_RE.test(l) &&
              !/^[.…_\-\s✓✔□☐()\[\]]+$/.test(l)
          );
        if (cleanLines.length >= 2 && cleanLines.length <= 8) {
          finalOpts = cleanLines.map((text, idx) => ({
            label: String.fromCharCode(65 + idx),
            text,
            fromCheckbox: true,
            sourceLineIndex: idx,
          }));
        }
      }

      return {
        options:
          finalOpts.length >= 2
            ? finalOpts.map((o) => {
                const text = o.text.normalize('NFC');
                return {
                  id: uid('opt'),
                  label: o.label,
                  text,
                  textHtml: plainTextToRichHtml(text),
                  region: o.region,
                };
              })
            : [
                { id: uid('opt'), label: 'A', text: '', textHtml: '' },
                { id: uid('opt'), label: 'B', text: '', textHtml: '' },
                { id: uid('opt'), label: 'C', text: '', textHtml: '' },
              ],
        correctOptionIds: [],
      };
    }
    case 'true_false': {
      const statements = extractTrueFalseStatements(extraLines);
      const fallbackStatements =
        statements.length > 0
          ? statements
          : opts.length >= 2
          ? opts.map((o) => o.text.normalize('NFC'))
          : [];
      return {
        statements:
          fallbackStatements.length > 0
            ? fallbackStatements.map((text, idx) => {
                const normText = normalizeLineForCompare(text);
                const matchedLine =
                  bodyLineObjs.find((l) =>
                    normalizeLineForCompare(l.text).includes(normText.slice(0, 18))
                  ) || bodyLineObjs[idx];
                return {
                  id: uid('tf'),
                  text,
                  region: matchedLine ? regionFromLines([matchedLine]) : undefined,
                };
              })
            : [
                { id: uid('tf'), text: '' },
                { id: uid('tf'), text: '' },
              ],
      };
    }
    case 'matching':
    case 'image_text_match': {
      const cols = extractMatchingColumns(bodyLineObjs, extraLines, blockLayout);
      if (cols.left.length >= 2 && cols.right.length >= 2) {
        return {
          leftItems: cols.left.map((text) => ({ id: uid('L'), text })),
          rightItems: cols.right.map((text) => ({ id: uid('R'), text })),
          correctMatches: {},
        };
      }
      // If only one list was found (e.g., descriptions for image_text_match), populate rightItems with real text!
      const singleList = extraLines
        .map((l) => l.replace(/^(?:\d{1,2}[\.)]|[a-eA-E][\.)]|[•\-–—])\s+/, '').trim().normalize('NFC'))
        .filter((l) => l.length >= 2 && !isInstructionLine(l) && !MATCH_HEADER_RE.test(l));
      if (type === 'image_text_match' && singleList.length >= 2) {
        return {
          leftItems: singleList.map((_, i) => ({ id: uid('L'), text: `Hình ${i + 1}` })),
          rightItems: singleList.map((text) => ({ id: uid('R'), text })),
          correctMatches: {},
        };
      }
      return {
        leftItems: [
          { id: uid('L'), text: type === 'image_text_match' ? 'Hình 1' : '' },
          { id: uid('L'), text: type === 'image_text_match' ? 'Hình 2' : '' },
          { id: uid('L'), text: type === 'image_text_match' ? 'Hình 3' : '' },
        ],
        rightItems: [
          { id: uid('R'), text: '' },
          { id: uid('R'), text: '' },
          { id: uid('R'), text: '' },
        ],
        correctMatches: {},
      };
    }
    case 'drag_drop': {
      const { tokens, slots } = extractDragDropFromLines(prompt, extraLines);
      const finalTokens = tokens.length >= 2 ? tokens : ['Thẻ 1', 'Thẻ 2', 'Thẻ 3'];
      const finalSlots =
        slots.length >= 1
          ? slots
          : finalTokens.map((_, i) => `Ô trống ${i + 1}`);
      return {
        dragTokens: finalTokens.map((text) => ({ id: uid('tok'), text })),
        dragSlots: finalSlots.map((label) => ({ id: uid('slot'), label })),
      };
    }
    case 'fill_blank': {
      // Extract actual sentences/lines containing blanks from extraLines first (avoid duplicating merged prompt)
      const cleanExtra = extraLines
        .map((l) => l.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim().normalize('NFC'))
        .filter(Boolean);
      const blankRe = /(\.{3,}|_{3,}|\(\s*\d?\s*\)|\[\s*\])/g;
      const extractBlanksFromList = (lines: string[]) => {
        const result: { id: string; prompt: string; acceptedAnswers: string[] }[] = [];
        for (const line of lines) {
          if (isStandaloneWritingLine(line)) continue;
          if (isInstructionLine(line) && !blankRe.test(line)) continue;
          const matches = line.match(blankRe);
          if (matches && matches.length > 0) {
            if (matches.length === 1) {
              result.push({ id: uid('blk'), prompt: line, acceptedAnswers: [] });
            } else {
              for (let i = 0; i < matches.length; i++) {
                result.push({
                  id: uid('blk'),
                  prompt: `${line} — (Ô ${i + 1})`,
                  acceptedAnswers: [],
                });
              }
            }
          }
          if (result.length >= 8) break;
        }
        return result;
      };

      let blankItems = extractBlanksFromList(cleanExtra);
      if (blankItems.length === 0) {
        blankItems = extractBlanksFromList([
          prompt.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim().normalize('NFC'),
        ]);
      }

      if (blankItems.length > 0) {
        return { blanks: blankItems.slice(0, 8) };
      }
      return {
        blanks: [
          {
            id: uid('blk'),
            prompt: cleanExtra[0] || 'Chỗ trống (1)',
            acceptedAnswers: [],
          },
        ],
      };
    }
    case 'order_words': {
      const cleanExtra = extraLines.filter((l) => l.trim() && !isInstructionLine(l));
      const parseWords = (text: string) =>
        text
          .split(/[\/,;|]/)
          .map((w) => w.replace(/^[•\-–—\s]+/, '').trim())
          .filter((w) => w.length > 0 && w.length < 40);

      let words = cleanExtra.length > 0 ? parseWords(cleanExtra.join(' / ')) : [];
      if (words.length < 2) {
        const afterColon = prompt.replace(/^[^:?]+[?:]/, '').trim();
        words = parseWords(afterColon);
      }
      const list = words.length >= 2 ? words.slice(0, 12) : ['Từ 1', 'Từ 2', 'Từ 3'];
      const items = list.map((text) => ({ id: uid('ord'), text }));
      return { orderItems: items, correctOrderIds: [] };
    }
    case 'order_images': {
      const extractedSteps = extraLines
        .map((l) =>
          l
            .replace(/^(?:\d{1,2}[\.)]|[a-eA-E][\.)]|[•\-–—□☐])\s+/, '')
            .replace(/\|/g, ' ')
            .trim()
            .normalize('NFC')
        )
        .filter((l) => l.length >= 3 && !isInstructionLine(l));
      const list =
        extractedSteps.length >= 2
          ? extractedSteps.slice(0, 8)
          : ['Bước / Tranh 1', 'Bước / Tranh 2', 'Bước / Tranh 3'];
      return {
        orderItems: list.map((text) => ({ id: uid('img'), text })),
        correctOrderIds: [],
      };
    }
    case 'math_fill': {
      const parsedRows = extractMathRowsFromLines(prompt, extraLines);
      if (parsedRows.length > 0) {
        return { mathRows: parsedRows };
      }
      return {
        mathRows: [
          [
            { id: uid('m'), isBlank: false, value: '' },
            { id: uid('m'), isBlank: false, operator: '+' },
            { id: uid('m'), isBlank: true, value: '' },
            { id: uid('m'), isBlank: false, operator: '=' },
            { id: uid('m'), isBlank: false, value: '' },
          ],
        ],
      };
    }
    case 'short_answer':
      return { acceptedShortAnswers: [] };
    case 'essay':
      return { sampleRubric: 'Giáo viên chấm và nhận xét trực tiếp.' };
    case 'circle_target':
      return { sampleRubric: 'Học sinh khoanh tròn trực tiếp lên vùng hình bài tập.' };
    case 'coloring':
      return { sampleRubric: 'Học sinh chọn màu và tô trên khung vẽ.' };
    case 'image_marker': {
      const labels = extraLines
        .map((l) => l.replace(/^(?:\d{1,2}[\.)]|[•\-–—])\s+/, '').trim())
        .filter((l) => l.length >= 2 && l.length <= 40 && !isInstructionLine(l));
      return {
        markerLabels: labels.length >= 2 ? labels.slice(0, 8) : ['1', '2', '3', '4'],
        sampleRubric: 'Học sinh đặt dấu/nhãn lên vị trí đúng trên hình.',
      };
    }
    case 'draw_write':
      return { sampleRubric: 'Học sinh viết hoặc vẽ trên bảng vẽ.' };
    case 'table_complete': {
      const parsedTable = extractTableFromLines(extraLines, bodyLineObjs);
      if (parsedTable) {
        return { table: parsedTable };
      }
      return {
        table: {
          headers: ['Nội dung / Điều kiện', 'Kết quả / Hành động'],
          rows: [
            {
              id: uid('row'),
              cells: [
                { colIndex: 0, fixedText: 'Dòng 1', isEditable: false },
                { colIndex: 1, isEditable: true, expectedAnswer: '' },
              ],
            },
            {
              id: uid('row'),
              cells: [
                { colIndex: 0, fixedText: 'Dòng 2', isEditable: false },
                { colIndex: 1, isEditable: true, expectedAnswer: '' },
              ],
            },
          ],
        },
      };
    }
    case 'classify': {
      const parsed = extractClassifyFromLines(prompt, extraLines);
      const groupTitles = parsed.groups.length >= 2 ? parsed.groups : ['Nhóm 1', 'Nhóm 2'];
      const itemTexts = parsed.items.length >= 2 ? parsed.items : ['Đối tượng 1', 'Đối tượng 2'];
      return {
        classify: {
          groups: groupTitles.map((title) => ({ id: uid('grp'), title })),
          items: itemTexts.map((text) => ({ id: uid('cit'), text })),
        },
      };
    }
  }
}

/**
 * Compute an exact, tight bounding region around the lines AND vector layout elements
 * (checkboxes, boxes, horizontal writing lines, illustrations) of a question (or sub-question)
 * without encroaching on the next question's top boundary (`nextBlockMinY`).
 */
function computeRegion(
  lines: PdfTextLine[],
  fallbackY: number,
  nextBlockMinY?: number,
  blockLayout?: PdfLayoutFeatures
): RelativeRegion {
  if (lines.length === 0) {
    return { x: 6, y: Math.min(82, Math.max(6, fallbackY)), w: 88, h: 10 };
  }
  let minX = Math.min(...lines.map((l) => l.x));
  let maxX = Math.max(...lines.map((l) => l.x + l.w));
  const minY = Math.min(...lines.map((l) => l.y));
  let maxY = Math.max(...lines.map((l) => l.y + l.h));

  // Include vector layout features (checkboxes, boxes, writing lines, illustrations) inside this question's band
  if (blockLayout) {
    const safeMaxBottom = typeof nextBlockMinY === 'number' ? nextBlockMinY - 0.7 : 97.5;
    const regionsToInclude: RelativeRegion[] = [
      ...blockLayout.checkboxes,
      ...blockLayout.boxes,
      ...blockLayout.imageRegions,
      ...blockLayout.horizontalLines.map((hl) => ({ x: hl.x, y: hl.y, w: hl.w, h: 0.8 })),
    ];
    for (const r of regionsToInclude) {
      if (r.y >= minY - 1.5 && r.y + r.h <= safeMaxBottom) {
        minX = Math.min(minX, r.x);
        maxX = Math.max(maxX, r.x + r.w);
        maxY = Math.max(maxY, r.y + r.h);
      }
    }
  }

  const x = Math.max(2, Math.min(20, minX - 1.5));
  const rightEdge = Math.min(98, Math.max(x + 48, maxX + 2.0));
  const w = Math.max(45, Math.min(96 - x, rightEdge - x));

  const y = Math.max(1.5, Math.min(92, minY - 0.6));
  let bottom = Math.min(97.5, maxY + 1.0);
  if (typeof nextBlockMinY === 'number' && nextBlockMinY > y + 2.5) {
    // Strictly clamp bottom above the next question's top edge so boxes NEVER overlap!
    bottom = Math.min(bottom, nextBlockMinY - 0.6);
  }
  const h = Math.max(3.8, Math.min(84, bottom - y));

  return {
    x: Math.round(x * 10) / 10,
    y: Math.round(y * 10) / 10,
    w: Math.round(w * 10) / 10,
    h: Math.round(h * 10) / 10,
  };
}

/** Post-pass guarantee: consecutive questions on the same page NEVER vertically overlap */
function enforceNonOverlappingRegions(questionsOnPage: Question[]): void {
  if (questionsOnPage.length < 2) return;
  const sorted = [...questionsOnPage].sort((a, b) => a.region.y - b.region.y);
  for (let i = 0; i < sorted.length - 1; i++) {
    const cur = sorted[i];
    const next = sorted[i + 1];
    const maxAllowedBottom = next.region.y - 0.5;
    if (cur.region.y + cur.region.h > maxAllowedBottom && maxAllowedBottom > cur.region.y + 3) {
      cur.region = {
        ...cur.region,
        h: Math.round((maxAllowedBottom - cur.region.y) * 10) / 10,
      };
    }
  }
}

interface RawBlockBuildInput {
  questionNumber: string;
  lessonTitle: string;
  pageNumber: number;
  headLines: PdfTextLine[];
  bodyLines: PdfTextLine[];
  hasTableLayout: boolean;
  nextBlockMinY?: number;
  continuationPages?: { pageNumber: number; region: RelativeRegion }[];
  pageLayoutFeatures?: PdfLayoutFeatures;
}

/** Shared structured question builder following the strict 13-step recognition pipeline */
function buildQuestionFromBlock(input: RawBlockBuildInput): Question {
  const rawInputLines = [...input.headLines, ...input.bodyLines];
  const mainPageRawLines = rawInputLines.filter((l) => l.pageNumber === input.pageNumber);
  const blockMinY =
    mainPageRawLines.length > 0 ? Math.min(...mainPageRawLines.map((l) => l.y)) : 10;
  const blockMaxY =
    typeof input.nextBlockMinY === 'number'
      ? input.nextBlockMinY - 0.8
      : Math.min(
          97.5,
          Math.max(...mainPageRawLines.map((l) => l.y + l.h), blockMinY + 12) + 8
        );
  const blockLayout = sliceLayoutFeaturesForBand(
    input.pageLayoutFeatures,
    blockMinY,
    blockMaxY
  );

  // Step 5: Semantic Line Reconstruction BEFORE splitting stem/instruction/options OR classifying!
  let headLines = [...input.headLines];
  let remainingBody = [...input.bodyLines];

  // Handle standalone "Câu 1." on line 1 where the actual prompt starts on bodyLines[0]
  const firstLineClean = headLines[0].text
    .trim()
    .replace(MAIN_Q_RE, '$2')
    .replace(MAIN_Q_BARE_RE, '')
    .trim();
  if (!firstLineClean && remainingBody.length > 0) {
    headLines = [...headLines, remainingBody[0]];
    remainingBody = remainingBody.slice(1);
  }

  const reconstructedAll = reconstructSemanticLines([...headLines, ...remainingBody], blockLayout);
  if (reconstructedAll.length > 0) {
    headLines = [reconstructedAll[0]];
    remainingBody = reconstructedAll.slice(1);
  }

  const rawHeadText = headLines.map((l) => l.text.trim()).join(' ').trim().normalize('NFC');
  const headerSplit = splitHeaderContextAndInstruction(rawHeadText);
  const headText = headerSplit.stemText;
  const mainPageLines = [...headLines, ...remainingBody].filter(
    (l) => l.pageNumber === input.pageNumber
  );

  // Pre-check 2-column matching layout BEFORE checking sub-questions so right-column `a), b), c)`
  // labels are NEVER mistaken for independent sub-questions!
  const prelimBodyTexts = remainingBody.map((l) => l.text.trim().normalize('NFC'));
  const prelimMatchCols = extractMatchingColumns(remainingBody, prelimBodyTexts, blockLayout);
  const prelimHasTwoColMatch =
    prelimMatchCols.left.length >= 2 && prelimMatchCols.right.length >= 2;

  const isMatchingHeader =
    /(em hãy nối|hãy nối|nối\s*(hai\s*cột|cột|mỗi|các|thông tin|ý|ô|thao tác|ký tự|đối tượng|hình|tranh)|ghép đôi|ghép cột|ghép hình|\bmatch\b)/i.test(
      rawHeadText
    ) || prelimHasTwoColMatch;

  const subBlocks: { label: string; lines: PdfTextLine[] }[] = [];
  const nonSubBodyLines: PdfTextLine[] = [];

  let currentSub: { label: string; lines: PdfTextLine[] } | null = null;
  for (const l of remainingBody) {
    const trimmed = l.text.trim().normalize('NFC');
    const subMatch = trimmed.match(SUB_Q_RE) || trimmed.match(NUM_SUB_Q_RE);
    if (
      subMatch &&
      isRealSubQuestion(`${subMatch[1]})`, subMatch[2], rawHeadText, isMatchingHeader)
    ) {
      if (currentSub) subBlocks.push(currentSub);
      currentSub = { label: `${subMatch[1]})`, lines: [l] };
    } else if (currentSub) {
      currentSub.lines.push(l);
    } else {
      nonSubBodyLines.push(l);
    }
  }
  if (currentSub) subBlocks.push(currentSub);

  // Multi-part question with >= 2 independent sub-questions (a), b), c)...)
  if (subBlocks.length >= 2) {
    const subQuestions: SubQuestion[] = subBlocks.map((sb, idx) => {
      const nextSubMinY =
        idx < subBlocks.length - 1 &&
        subBlocks[idx + 1].lines[0]?.pageNumber === sb.lines[0]?.pageNumber
          ? subBlocks[idx + 1].lines[0].y
          : input.nextBlockMinY;

      const subMinY = Math.min(...sb.lines.map((l) => l.y));
      const subMaxY =
        typeof nextSubMinY === 'number'
          ? nextSubMinY - 0.6
          : Math.max(...sb.lines.map((l) => l.y + l.h)) + 4;
      const subLayout = sliceLayoutFeaturesForBand(blockLayout, subMinY, subMaxY);
      const reconSubLines = reconstructSemanticLines(sb.lines, subLayout);

      const subLinesText = reconSubLines.map((l) => l.text.trim().normalize('NFC'));
      const subRawHead = subLinesText[0]
        .replace(SUB_Q_RE, '$2')
        .replace(NUM_SUB_Q_RE, '$2')
        .trim();
      const subHeadSplit = splitHeaderContextAndInstruction(subRawHead);
      const subHead = subHeadSplit.stemText;
      const subRest = subLinesText.slice(1);
      const subRestObjs = reconSubLines.slice(1);
      const subInstrInfo = separateInstructionFromBodyLines(subRestObjs, subRawHead, subLayout);
      const subInstructionIdx = subInstrInfo.primaryInstructionLineIndex;
      const subInstruction = normalizeInstructionCheckmarkGlyph(
        subInstrInfo.instructionText || subHeadSplit.inlineInstruction || ''
      );
      const subOptionCheckboxes = filterOptionColumnCheckboxes(
        subLayout,
        subRestObjs,
        subInstrInfo.instructionLineIndices
      );

      const subOpts = extractImplicitChoiceOptions(
        subRest,
        `${subHead} ${subInstruction}`,
        subInstructionIdx,
        subRestObjs,
        subLayout,
        subInstrInfo.instructionLineIndices
      );
      const subOptIndices = new Set<number>();
      for (const o of subOpts) {
        subOptIndices.add(o.sourceLineIndex);
        for (const ci of o.consumedLineIndices || []) subOptIndices.add(ci);
      }
      const subMatchCols = extractMatchingColumns(subRestObjs, subRest, subLayout);
      const subStandaloneDots = countStandaloneWritingLines(subRest, subRestObjs, subLayout);

      const subPromptText = [
        subHead,
        ...subRest
          .map((l, lIdx) => {
            if (lIdx === subInstructionIdx) return subInstrInfo.stemPrefixOnInstructionLine;
            if (subInstrInfo.instructionLineIndices.has(lIdx)) return '';
            if (
              subOptIndices.has(lIdx) ||
              isStandaloneWritingLine(l) ||
              LETTER_OPT_RE.test(l) ||
              CHECKBOX_OPT_RE.test(l) ||
              TF_HEADER_RE.test(l) ||
              l.includes('|')
            ) {
              return '';
            }
            return l;
          })
          .filter(Boolean),
      ]
        .join(' ')
        .trim()
        .normalize('NFC');

      const classified = classifyInteractionType(
        `${subPromptText} ${subInstruction}`,
        subRest,
        input.hasTableLayout,
        subOpts.length,
        subOpts.some((o) => o.fromCheckbox),
        subMatchCols.left.length >= 2 && subMatchCols.right.length >= 2,
        subLayout,
        subStandaloneDots,
        subOptionCheckboxes.length
      );
      const subConfig = buildDefaultConfigForType(
        classified.type,
        subPromptText || subHead,
        subRest,
        subOpts,
        subRestObjs,
        subLayout
      );
      let resolvedSubInstruction = subInstruction;
      if (
        (classified.type === 'single_choice' || classified.type === 'multiple_choice') &&
        subConfig.options
      ) {
        const subReconciled = reconcileOptionsWithCrossValidation({
          options: subConfig.options,
          instructionPrompt: resolvedSubInstruction || undefined,
          instructionRegion: subInstrInfo.instructionRegion,
          optionCheckboxes: subOptionCheckboxes,
        });
        subConfig.options = subReconciled.options;
        if (!resolvedSubInstruction && subReconciled.recoveredInstruction) {
          resolvedSubInstruction = subReconciled.recoveredInstruction;
        }
      }

      const subAudit = auditVietnameseText(subLinesText.join(' '));
      const subGarbled = detectGarbledVietnameseText(subLinesText.join(' '));
      const subHasIssue = subGarbled.isGarbled || subAudit.corruptCount > 0;

      return {
        id: uid('sq'),
        label: sb.label,
        contextText: subHeadSplit.contextText,
        prompt: subPromptText || subHead,
        promptHtml: plainTextToRichHtml(subPromptText || subHead),
        instructionPrompt: resolvedSubInstruction || undefined,
        interactionType: classified.type,
        region: computeRegion(reconSubLines, 20 + idx * 14, nextSubMinY, subLayout),
        config: subConfig,
        points: 1,
        answerConfirmed: false,
        gradingMode:
          classified.type === 'essay' ||
          classified.type === 'draw_write' ||
          classified.type === 'coloring' ||
          classified.type === 'circle_target' ||
          classified.type === 'image_marker'
            ? 'manual'
            : 'auto',
        detectionStatus: subHasIssue ? 'needs_review' : classified.status,
        confidence: subHasIssue
          ? Math.min(0.45, classified.confidence)
          : classified.confidence,
        needsTypeConfirmation: classified.needsTypeConfirmation,
        suggestedInteractionTypes: classified.suggestedInteractionTypes,
        suspiciousWords:
          subAudit.suspiciousWords.length > 0 ? subAudit.suspiciousWords : undefined,
        notes: subHasIssue
          ? `Phát hiện từ/ký tự tiếng Việt nghi ngờ ("${subGarbled.sample || subAudit.sample || 'cần kiểm tra'}").`
          : classified.notes,
      };
    });

    const stemText = [headText, ...nonSubBodyLines.map((l) => l.text.trim())]
      .filter((t) => !isStandaloneWritingLine(t))
      .join(' ')
      .trim()
      .normalize('NFC');
    const allMultiText = `${stemText} ${subQuestions.map((s) => s.prompt).join(' ')}`;
    const stemAudit = auditVietnameseText(allMultiText);
    const stemGarbled = detectGarbledVietnameseText(allMultiText);
    const stemHasIssue = stemGarbled.isGarbled || stemAudit.corruptCount > 0;

    return {
      id: uid('q'),
      lessonTitle: input.lessonTitle,
      pageNumber: input.pageNumber,
      questionNumber: input.questionNumber,
      contextText: headerSplit.contextText,
      prompt: stemText,
      promptHtml: plainTextToRichHtml(stemText),
      instructionPrompt: headerSplit.inlineInstruction,
      interactionType: subQuestions[0].interactionType,
      subQuestions,
      region: computeRegion(mainPageLines, 15, input.nextBlockMinY, blockLayout),
      continuationPages: input.continuationPages,
      config: {},
      points: subQuestions.reduce((acc, s) => acc + s.points, 0),
      answerConfirmed: false,
      gradingMode: 'hybrid',
      detectionStatus: stemHasIssue ? 'needs_review' : 'detected',
      confidence: 0.88,
      hasGarbledVietnamese: stemHasIssue,
      garbledSample: stemGarbled.sample || stemAudit.sample,
      suspiciousWords:
        stemAudit.suspiciousWords.length > 0 ? stemAudit.suspiciousWords : undefined,
      sourceRecognition: {
        rawLines: rawInputLines.map((l) => ({
          text: l.text,
          x: l.x,
          y: l.y,
          w: l.w,
          h: l.h,
        })),
        extractedContext: headerSplit.contextText,
        extractedStem: stemText,
        extractedInstruction: headerSplit.inlineInstruction,
        layoutCheckboxCount: blockLayout?.checkboxes.length || 0,
        parserVersion: PARSER_ALGO_VERSION,
      },
      notes: `Nhận diện câu hỏi nhiều ý (${subQuestions.length} ý độc lập).`,
    };
  }

  // Single-part question — Step 6 (Instruction Separation) strictly BEFORE Step 7 (Option Zone) & Step 10 (Classification)!
  const bodyTexts = remainingBody.map((l) => l.text.trim().normalize('NFC'));
  const bodyInstrInfo = separateInstructionFromBodyLines(remainingBody, rawHeadText, blockLayout);
  const instructionLineIndex = bodyInstrInfo.primaryInstructionLineIndex;
  const maxInstructionLineIndex =
    bodyInstrInfo.instructionLineIndices.size > 0
      ? Math.max(...Array.from(bodyInstrInfo.instructionLineIndices))
      : -1;
  const instructionLine = normalizeInstructionCheckmarkGlyph(
    bodyInstrInfo.instructionText || headerSplit.inlineInstruction || ''
  );
  const optionColumnCheckboxes = filterOptionColumnCheckboxes(
    blockLayout,
    remainingBody,
    bodyInstrInfo.instructionLineIndices
  );

  const matchCols = prelimMatchCols;
  const hasTwoColumnMatchData = prelimHasTwoColMatch;
  const extractedOpts = isMatchingHeader
    ? []
    : extractImplicitChoiceOptions(
        bodyTexts,
        `${rawHeadText} ${instructionLine}`,
        instructionLineIndex,
        remainingBody,
        blockLayout,
        bodyInstrInfo.instructionLineIndices
      );
  const standaloneWritingLineCount = countStandaloneWritingLines(
    bodyTexts,
    remainingBody,
    blockLayout
  );

  const optIndexSet = new Set<number>();
  for (const o of extractedOpts) {
    optIndexSet.add(o.sourceLineIndex);
    for (const ci of o.consumedLineIndices || []) optIndexSet.add(ci);
  }
  const optNormSet = new Set(extractedOpts.map((o) => normalizeLineForCompare(o.text)));
  const matchNormSet = new Set(
    [...matchCols.left, ...matchCols.right].map((t) => normalizeLineForCompare(t))
  );

  // Check ONLY explicit structural table/TF/matching markers (NEVER prematurely classify!)
  const hasExplicitTfStructure =
    /(đúng\s*(hay|hoặc|\/)\s*sai|đúng\s*(?:ghi|điền|viết)\s*(?:chữ\s*)?đ.{0,20}sai|(?:ghi|điền|viết)\s*(?:chữ\s*)?đ\s*(?:\(đúng\)\s*)?(?:hoặc|,|\/)\s*(?:chữ\s*)?s|\(đ\/s\)|đ\s*\|\s*s|đúng\s*\|\s*sai|true\s*(or|\/)\s*false)/i.test(
      `${rawHeadText} ${instructionLine} ${bodyTexts.join(' ')}`
    );

  // Step 6 & 7: Build clean stem WITHOUT leaking options, instructions, matching items, True/False statements, or standalone dots —
  // AND NEVER cutting mid-sentence!
  const stemContinuation: string[] = [];
  const stemConsumedIndices = new Set<number>();
  const firstOptIdx =
    extractedOpts.length > 0
      ? Math.min(...extractedOpts.map((o) => o.sourceLineIndex))
      : Infinity;

  const hasRowCheckbox = (line: PdfTextLine | undefined): boolean => {
    if (!line || optionColumnCheckboxes.length === 0) return false;
    const midY = line.y + line.h * 0.5;
    return optionColumnCheckboxes.some(
      (cb) => Math.abs(cb.y + cb.h * 0.5 - midY) <= 1.7
    );
  };

  for (let i = 0; i < bodyTexts.length; i++) {
    const lineText = bodyTexts[i];
    if (!lineText) continue;
    if (i === instructionLineIndex) {
      if (bodyInstrInfo.stemPrefixOnInstructionLine) {
        stemContinuation.push(bodyInstrInfo.stemPrefixOnInstructionLine);
      }
      stemConsumedIndices.add(i);
      continue;
    }
    if (bodyInstrInfo.instructionLineIndices.has(i)) {
      stemConsumedIndices.add(i);
      continue;
    }
    if (isStandaloneWritingLine(lineText)) continue;
    if (optIndexSet.has(i)) continue;
    if (LETTER_OPT_RE.test(lineText) || CHECKBOX_OPT_RE.test(lineText)) continue;
    if (lineText.includes('|')) continue;
    if (TF_HEADER_RE.test(lineText) || MATCH_HEADER_RE.test(lineText)) continue;
    if (hasRowCheckbox(remainingBody[i])) continue;

    const norm = normalizeLineForCompare(lineText);
    if (optNormSet.has(norm) || matchNormSet.has(norm)) continue;

    if (i >= firstOptIdx) continue;
    // After an explicit instruction line, remaining lines belong to options/statements, not stem!
    if (maxInstructionLineIndex >= 0 && i > maxInstructionLineIndex) continue;

    if (hasExplicitTfStructure || isMatchingHeader) {
      const currentStemSoFar = [headText, ...stemContinuation].join(' ').trim();
      const stemEnded = /[.?!:]$/.test(currentStemSoFar);
      if (
        /^(?:\d{1,2}[\.)]|[a-eđA-E][\.)])/.test(lineText) ||
        TF_TRAILING_MARKS_RE.test(lineText) ||
        (hasExplicitTfStructure && stemEnded && !isContinuationFragment(lineText, currentStemSoFar))
      ) {
        break;
      }
    }

    stemContinuation.push(lineText);
    stemConsumedIndices.add(i);
  }

  // Separate contextText (situation) from stem (question) cleanly across multi-line stems!
  let finalStem = [headText, ...stemContinuation].join(' ').trim().normalize('NFC');
  let finalContext = headerSplit.contextText;
  let finalInstruction = instructionLine;
  if (stemContinuation.length > 0) {
    const reSplit = splitHeaderContextAndInstruction(finalStem);
    if (!finalInstruction && reSplit.inlineInstruction) {
      finalStem = reSplit.stemText;
      finalContext = finalContext || reSplit.contextText;
      finalInstruction = normalizeInstructionCheckmarkGlyph(reSplit.inlineInstruction);
    } else if (!finalContext && reSplit.contextText) {
      finalContext = reSplit.contextText;
      finalStem = reSplit.stemText;
    }
  }

  const bodyAfterStem = remainingBody.filter(
    (_, idx) => !stemConsumedIndices.has(idx) && !bodyInstrInfo.instructionLineIndices.has(idx)
  );
  const bodyTextsAfterStem = bodyAfterStem.map((l) => l.text.trim().normalize('NFC'));

  // Step 10: Multi-Evidence Classification AFTER full semantic reconstruction and 3-part separation!
  const classified = classifyInteractionType(
    `${finalContext ? `${finalContext} ` : ''}${finalStem} ${finalInstruction}`,
    bodyTextsAfterStem.length > 0 ? bodyTextsAfterStem : bodyTexts,
    input.hasTableLayout,
    extractedOpts.length,
    extractedOpts.some((o) => o.fromCheckbox),
    hasTwoColumnMatchData,
    blockLayout,
    standaloneWritingLineCount,
    optionColumnCheckboxes.length
  );

  const combinedAuditText = `${rawHeadText} ${bodyTexts.join(' ')}`;
  const blockAudit = auditVietnameseText(combinedAuditText);
  const blockGarbled = detectGarbledVietnameseText(combinedAuditText);
  const hasGarbled = blockGarbled.isGarbled || blockAudit.corruptCount > 0;

  // Step 11: Build config + Cross-Validation Reconciliation (NEVER blindly deleting Option #1!)
  const builtConfig = buildDefaultConfigForType(
    classified.type,
    finalStem,
    bodyTextsAfterStem.length > 0 ? bodyTextsAfterStem : bodyTexts,
    extractedOpts,
    bodyAfterStem.length > 0 ? bodyAfterStem : remainingBody,
    blockLayout
  );

  let reconciliationMismatch: string | undefined;
  if (
    (classified.type === 'single_choice' || classified.type === 'multiple_choice') &&
    builtConfig.options &&
    builtConfig.options.length > 0
  ) {
    const reconciled = reconcileOptionsWithCrossValidation({
      options: builtConfig.options,
      instructionPrompt: finalInstruction || undefined,
      instructionRegion: bodyInstrInfo.instructionRegion,
      optionCheckboxes: optionColumnCheckboxes,
    });
    builtConfig.options = reconciled.options;
    if (!finalInstruction && reconciled.recoveredInstruction) {
      finalInstruction = reconciled.recoveredInstruction;
    }
    if (reconciled.recoveredStemFragments.length > 0) {
      finalStem = `${finalStem} ${reconciled.recoveredStemFragments.join(' ')}`
        .replace(/\s+/g, ' ')
        .trim()
        .normalize('NFC');
    }
    if (reconciled.unresolvedMismatch && reconciled.mismatchReason) {
      reconciliationMismatch = reconciled.mismatchReason;
    }
  }

  const stemLineObjs = [
    ...headLines,
    ...remainingBody.filter(
      (_, idx) => stemConsumedIndices.has(idx) && !bodyInstrInfo.instructionLineIndices.has(idx)
    ),
  ];
  const reconciledChoiceOptions =
    classified.type === 'single_choice' || classified.type === 'multiple_choice'
      ? (builtConfig.options || []).filter((o) => o.text.trim().length > 0 || Boolean(o.imageDataUrl))
      : [];

  const sourceRecognition: SourceRecognitionData = {
    rawLines: rawInputLines.map((l) => ({
      text: l.text,
      x: l.x,
      y: l.y,
      w: l.w,
      h: l.h,
    })),
    stemRegion: regionFromLines(stemLineObjs),
    instructionRegion: bodyInstrInfo.instructionRegion,
    optionRegions:
      reconciledChoiceOptions.length >= 2
        ? reconciledChoiceOptions
            .map((o) => o.region)
            .filter((r): r is RelativeRegion => Boolean(r))
        : extractedOpts
            .map((o) => o.region)
            .filter((r): r is RelativeRegion => Boolean(r)),
    extractedContext: finalContext,
    extractedStem: finalStem,
    extractedInstruction: finalInstruction || undefined,
    extractedOptions:
      reconciledChoiceOptions.length >= 2
        ? reconciledChoiceOptions.map((o) => ({ label: o.label, text: o.text, region: o.region }))
        : extractedOpts.length >= 2
        ? extractedOpts.map((o) => ({ label: o.label, text: o.text, region: o.region }))
        : undefined,
    extractedStatements:
      builtConfig.statements && builtConfig.statements.some((s) => s.text.trim())
        ? builtConfig.statements.map((s) => ({ text: s.text, region: s.region }))
        : undefined,
    layoutCheckboxCount: optionColumnCheckboxes.length,
    parserVersion: PARSER_ALGO_VERSION,
  };

  const draftQuestion: Question = {
    id: uid('q'),
    lessonTitle: input.lessonTitle,
    pageNumber: input.pageNumber,
    questionNumber: input.questionNumber,
    contextText: finalContext,
    prompt: finalStem,
    promptHtml: plainTextToRichHtml(finalStem),
    instructionPrompt: finalInstruction || undefined,
    interactionType: classified.type,
    subQuestions: [],
    region: computeRegion(mainPageLines, 15, input.nextBlockMinY, blockLayout),
    continuationPages: input.continuationPages,
    config: builtConfig,
    points: 1,
    answerConfirmed: false,
    gradingMode:
      classified.type === 'essay' ||
      classified.type === 'draw_write' ||
      classified.type === 'coloring' ||
      classified.type === 'circle_target' ||
      classified.type === 'image_marker'
        ? 'manual'
        : 'auto',
    detectionStatus: hasGarbled || reconciliationMismatch ? 'needs_review' : classified.status,
    confidence: hasGarbled ? Math.min(0.45, classified.confidence) : classified.confidence,
    hasGarbledVietnamese: hasGarbled,
    garbledSample: blockGarbled.sample || blockAudit.sample,
    needsTypeConfirmation: classified.needsTypeConfirmation,
    suggestedInteractionTypes: classified.suggestedInteractionTypes,
    detectionEvidence: classified.evidence,
    suspiciousWords:
      blockAudit.suspiciousWords.length > 0 ? blockAudit.suspiciousWords : undefined,
    sourceRecognition,
    notes: hasGarbled
      ? `Phát hiện từ/ký tự lỗi dấu tiếng Việt ("${blockGarbled.sample || blockAudit.sample || 'cần kiểm tra'}") — hãy đối chiếu ảnh PDF gốc.`
      : reconciliationMismatch || classified.notes,
  };

  // Step 12: Cross-Validation Engine & Question Integrity Check
  const integrity = validateQuestionIntegrity(draftQuestion, blockLayout);
  const combinedIssues = [...integrity.issues];
  if (reconciliationMismatch && !combinedIssues.includes(reconciliationMismatch)) {
    combinedIssues.push(reconciliationMismatch);
  }
  if (combinedIssues.length > 0) {
    draftQuestion.integrityIssues = combinedIssues;
    draftQuestion.detectionStatus = 'needs_review';
    if (!hasGarbled) {
      draftQuestion.notes = combinedIssues[0];
    }
  }

  return draftQuestion;
}

/**
 * Re-parse clean Vietnamese OCR text (from automatic or manual Tesseract.js OCR) into full
 * structured question fields: prompt, contextText, instructionPrompt, options, True/False statements,
 * matching items, fill-blanks, or sub-questions — NEVER leaving options empty when text exists!
 */
export function reparseQuestionFromOcrText(
  ocrText: string,
  baseQuestion: Question,
  ocrConfidence: number,
  autoApplied = false,
  ocrLines?: PdfTextLine[],
  pageLayoutFeatures?: PdfLayoutFeatures
): Question {
  const validOcrLines = (ocrLines || []).filter(
    (l) => l.text.trim().length > 0 && !/^\d{1,3}$/.test(l.text.trim())
  );
  const rawLines = ocrText
    .normalize('NFC')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l.length > 0 && !/^\d{1,3}$/.test(l));

  if (validOcrLines.length === 0 && rawLines.length === 0) {
    return {
      ...baseQuestion,
      ocrConfidence,
      ocrAutoApplied: autoApplied,
      detectionStatus: 'needs_review',
      notes: 'OCR không đọc được chữ rõ nét — hãy đối chiếu ảnh PDF gốc và nhập trực tiếp.',
    };
  }

  // Prefer true 2D OCR layout lines (preserves 2-column matching & X/Y coordinates!) when available
  const lineStep = Math.max(1.8, baseQuestion.region.h / Math.max(2, rawLines.length));
  const structuredLines: PdfTextLine[] =
    validOcrLines.length > 0
      ? validOcrLines
      : rawLines.map((text, idx) => ({
          pageNumber: baseQuestion.pageNumber,
          text,
          x: baseQuestion.region.x,
          y: baseQuestion.region.y + idx * lineStep,
          baselineY: baseQuestion.region.y + idx * lineStep + lineStep * 0.8,
          w: baseQuestion.region.w,
          h: Math.min(3.2, lineStep * 0.85),
          spans: [
            {
              str: text,
              x: baseQuestion.region.x,
              y: baseQuestion.region.y + idx * lineStep,
              baselineY: baseQuestion.region.y + idx * lineStep + lineStep * 0.8,
              w: baseQuestion.region.w,
              h: Math.min(3.2, lineStep * 0.85),
              fontSize: 12,
            },
          ],
        }));

  const blockLayout = sliceLayoutFeaturesForBand(
    pageLayoutFeatures,
    baseQuestion.region.y,
    baseQuestion.region.y + baseQuestion.region.h
  );

  const parsed = buildQuestionFromBlock({
    questionNumber: baseQuestion.questionNumber,
    lessonTitle: baseQuestion.lessonTitle,
    pageNumber: baseQuestion.pageNumber,
    headLines: [structuredLines[0]],
    bodyLines: structuredLines.slice(1),
    hasTableLayout:
      structuredLines.some((l) => l.text.includes('|')) ||
      Boolean(blockLayout && blockLayout.verticalLines.length >= 2 && blockLayout.horizontalLines.length >= 3),
    pageLayoutFeatures,
  });

  const ocrAudit = auditVietnameseText(ocrText);
  const stillGarbled = detectGarbledVietnameseText(ocrText);
  const hasViIssues = stillGarbled.isGarbled || ocrAudit.corruptCount > 0;
  const lowConf = ocrConfidence < 78;

  // Preserve visual background image if baseQuestion already had one
  const mergedConfig: InteractionConfig = {
    ...parsed.config,
    backgroundImageDataUrl:
      parsed.config.backgroundImageDataUrl || baseQuestion.config.backgroundImageDataUrl,
  };

  const reparsedIntegrity = validateQuestionIntegrity(
    {
      ...baseQuestion,
      contextText: parsed.contextText,
      prompt: parsed.prompt,
      instructionPrompt: parsed.instructionPrompt,
      interactionType: parsed.interactionType,
      subQuestions: parsed.subQuestions,
      config: mergedConfig,
    },
    blockLayout
  );

  return {
    ...baseQuestion,
    contextText: parsed.contextText,
    prompt: parsed.prompt,
    promptHtml: parsed.promptHtml,
    instructionPrompt: parsed.instructionPrompt,
    interactionType: parsed.interactionType,
    subQuestions: parsed.subQuestions,
    config: mergedConfig,
    gradingMode: parsed.gradingMode,
    answerConfirmed: false, // NEVER auto-confirm answers after OCR!
    hasGarbledVietnamese: hasViIssues,
    garbledSample: stillGarbled.sample || ocrAudit.sample,
    suspiciousWords:
      ocrAudit.suspiciousWords.length > 0 ? ocrAudit.suspiciousWords : undefined,
    integrityIssues: reparsedIntegrity.isValid ? undefined : reparsedIntegrity.issues,
    needsTypeConfirmation: parsed.needsTypeConfirmation,
    suggestedInteractionTypes: parsed.suggestedInteractionTypes,
    detectionEvidence: parsed.detectionEvidence,
    sourceRecognition: parsed.sourceRecognition || baseQuestion.sourceRecognition,
    ocrConfidence,
    ocrAutoApplied: autoApplied,
    detectionStatus:
      lowConf || hasViIssues || !reparsedIntegrity.isValid ? 'needs_review' : parsed.detectionStatus,
    confidence: Math.round(Math.min(0.95, Math.max(0.35, ocrConfidence / 100)) * 100) / 100,
    notes:
      lowConf || hasViIssues
        ? `OCR tiếng Việt (${ocrConfidence}%)${
            ocrAudit.suspiciousWords.length > 0
              ? ` — cần kiểm tra các từ: ${ocrAudit.suspiciousWords.slice(0, 4).join(', ')}`
              : ' — cần giáo viên đối chiếu ảnh PDF gốc.'
          }`
        : !reparsedIntegrity.isValid
        ? reparsedIntegrity.issues[0]
        : autoApplied
        ? `Đã tự động phục hồi tiếng Việt bằng OCR (${ocrConfidence}%) và điền lại câu hỏi cùng phương án.`
        : `Đã áp dụng kết quả OCR tiếng Việt (${ocrConfidence}%) vào câu hỏi và phương án.`,
  };
}

export interface QuestionIntegrityResult {
  isValid: boolean;
  issues: string[];
  expectedCheckboxCount: number;
  extractedOptionCount: number;
  missingOptionRegions: RelativeRegion[];
  needsTargetedRetry: boolean;
}

/**
 * Option Count Validator & Question Integrity Validator (Sections XIX & XX):
 * Verifies option counts against detected checkboxes/radios, flags empty options, residual OCR checkbox
 * artifacts (`[L]`, `[J]`, `|_|`), or option text accidentally mixed into stem/instruction — and returns
 * exact targeted missing-option bands (never full page, never fabricating fake options!).
 */
export function validateQuestionIntegrity(
  question: Question,
  pageOrBlockLayout?: PdfLayoutFeatures
): QuestionIntegrityResult {
  const issues: string[] = [];
  const missingOptionRegions: RelativeRegion[] = [];
  let expectedCheckboxCount = 0;
  let extractedOptionCount = 0;
  let needsTargetedRetry = false;

  if (!question.prompt || question.prompt.trim().length < 2) {
    issues.push('Thiếu nội dung câu dẫn / câu hỏi — cần kiểm tra.');
  }

  const blockLayout =
    pageOrBlockLayout &&
    sliceLayoutFeaturesForBand(
      pageOrBlockLayout,
      question.region.y,
      question.region.y + question.region.h
    );

  // Skip single-question config checks when multi-part subQuestions handle the interactions
  if ((question.subQuestions || []).length > 0) {
    for (const sq of question.subQuestions) {
      if (!sq.prompt.trim()) {
        issues.push(`Ý ${sq.label} chưa có nội dung câu hỏi.`);
      }
      if (sq.interactionType === 'single_choice' || sq.interactionType === 'multiple_choice') {
        const nonEmpty = (sq.config.options || []).filter(
          (o) => o.text.trim().length > 0 || Boolean(o.imageDataUrl)
        );
        if (nonEmpty.length < 2) {
          issues.push(`Ý ${sq.label}: cần kiểm tra phương án (ít hơn 2 phương án có nội dung).`);
        }
      }
    }
    return {
      isValid: issues.length === 0,
      issues,
      expectedCheckboxCount,
      extractedOptionCount,
      missingOptionRegions,
      needsTargetedRetry,
    };
  }

  if (question.interactionType === 'single_choice' || question.interactionType === 'multiple_choice') {
    const opts = question.config.options || [];
    const filledOpts = opts.filter((o) => o.text.trim().length > 0 || Boolean(o.imageDataUrl));
    extractedOptionCount = filledOpts.length;

    if (opts.some((o) => !o.id || !o.id.trim())) {
      issues.push('Cần kiểm tra dữ liệu phương án: có phương án bị thiếu mã định danh ổn định.');
    }

    if (opts.some((o) => !o.text.trim() && !o.imageDataUrl)) {
      issues.push('Cần kiểm tra phương án: có phương án bị trống nội dung.');
      needsTargetedRetry = true;
    }
    if (filledOpts.length < 2) {
      issues.push('Cần kiểm tra phương án: mới nhận diện được dưới 2 phương án.');
      needsTargetedRetry = true;
    }

    // Residual OCR checkbox marker leak inside extracted option text
    const leakedArtifact = filledOpts.find((o) => OCR_CHECKBOX_PREFIX_RE.test(o.text.trim()));
    if (leakedArtifact) {
      issues.push(
        `Cần kiểm tra phương án ${leakedArtifact.label}: còn ký tự ô tích OCR ("${leakedArtifact.text.slice(0, 14)}").`
      );
    }

    // Check if an instruction line leaked into options (multi-signal Instruction Separation check)
    const leakedInstructionOpt = filledOpts.find((o) =>
      isInstructionLine(o.text.trim(), { hasAlignedOptionCheckbox: false })
    );
    if (leakedInstructionOpt) {
      issues.push(
        `Cần kiểm tra phương án ${leakedInstructionOpt.label}: phát hiện câu yêu cầu làm bài bị tách nhầm thành phương án.`
      );
    }

    // Section 8 Data Integrity: ensure NO option shares the exact same source region as instructionRegion
    const instrReg = question.sourceRecognition?.instructionRegion;
    if (instrReg) {
      const overlappingOpt = filledOpts.find((o) => {
        if (!o.region) return false;
        const ix0 = Math.max(o.region.x, instrReg.x);
        const iy0 = Math.max(o.region.y, instrReg.y);
        const ix1 = Math.min(o.region.x + o.region.w, instrReg.x + instrReg.w);
        const iy1 = Math.min(o.region.y + o.region.h, instrReg.y + instrReg.h);
        if (ix1 <= ix0 || iy1 <= iy0) return false;
        const inter = (ix1 - ix0) * (iy1 - iy0);
        const minArea = Math.max(0.01, Math.min(o.region.w * o.region.h, instrReg.w * instrReg.h));
        return inter / minArea >= 0.55;
      });
      if (overlappingOpt) {
        issues.push(
          `Cần kiểm tra vùng dữ liệu: phương án ${overlappingOpt.label} đang trùng tọa độ vùng yêu cầu làm bài.`
        );
      }
    }

    // Option text accidentally leaked into prompt or instructionPrompt
    const stemNorm = normalizeLineForCompare(`${question.prompt} ${question.instructionPrompt || ''}`);
    const leakedIntoStem = filledOpts.find(
      (o) => o.text.trim().length >= 10 && stemNorm.includes(normalizeLineForCompare(o.text))
    );
    if (leakedIntoStem) {
      issues.push(
        `Cần kiểm tra tách câu dẫn và phương án ${leakedIntoStem.label} (nội dung bị trùng lặp).`
      );
    }

    // Compare filtered option-column checkbox count against extracted option count
    let optionMarkers: RelativeRegion[] = [];
    if (
      blockLayout &&
      blockLayout.checkboxes.length >= 2 &&
      !looksLikeRightAlignedTrueFalseCheckboxes(blockLayout)
    ) {
      // Build synthetic body lines from sourceRecognition.rawLines if present so inline □ on instruction lines are excluded
      const rawLines = (question.sourceRecognition?.rawLines || []).map((rl) => ({
        pageNumber: question.pageNumber,
        text: rl.text,
        x: rl.x,
        y: rl.y,
        baselineY: rl.y + rl.h,
        w: rl.w,
        h: rl.h,
        spans: [
          {
            str: rl.text,
            x: rl.x,
            y: rl.y,
            baselineY: rl.y + rl.h,
            w: rl.w,
            h: rl.h,
            fontSize: 12,
          },
        ],
      }));
      const instrIdx = new Set<number>();
      rawLines.forEach((rl, i) => {
        if (isInstructionLine(rl.text)) instrIdx.add(i);
      });
      optionMarkers = filterOptionColumnCheckboxes(blockLayout, rawLines, instrIdx);
      expectedCheckboxCount = optionMarkers.length;
    } else if ((question.sourceRecognition?.layoutCheckboxCount || 0) >= 2) {
      expectedCheckboxCount = question.sourceRecognition!.layoutCheckboxCount!;
    }

    if (expectedCheckboxCount >= 2 && expectedCheckboxCount <= 8) {
      if (expectedCheckboxCount > extractedOptionCount) {
        issues.push(
          `Cần kiểm tra phương án: phát hiện ${expectedCheckboxCount} ô chọn nhưng mới tách được ${extractedOptionCount} phương án.`
        );
        needsTargetedRetry = true;

        if (optionMarkers.length >= 2) {
          const minCbY = Math.max(0, Math.min(...optionMarkers.map((c) => c.y)) - 1.5);
          const maxCbY = Math.min(98, Math.max(...optionMarkers.map((c) => c.y + c.h)) + 4.5);
          const minCbX = Math.max(2, Math.min(...optionMarkers.map((c) => c.x)) - 1.0);
          missingOptionRegions.push({
            x: Math.round(minCbX * 10) / 10,
            y: Math.round(minCbY * 10) / 10,
            w: Math.round(Math.min(98 - minCbX, 94 - minCbX) * 10) / 10,
            h: Math.round(Math.max(4, maxCbY - minCbY) * 10) / 10,
          });
        }
      } else if (extractedOptionCount > expectedCheckboxCount) {
        issues.push(
          `Cần kiểm tra đối chiếu: phát hiện ${expectedCheckboxCount} ô chọn nhưng tách ra ${extractedOptionCount} phương án (nghi thừa dòng không phải phương án).`
        );
      }
    }
  } else if (question.interactionType === 'true_false') {
    const stmts = (question.config.statements || []).filter((s) => s.text.trim().length > 0);
    extractedOptionCount = stmts.length;
    if (stmts.length < 2) {
      issues.push('Cần kiểm tra bảng Đúng / Sai: chưa tách đủ phát biểu.');
    }

    // Cross-Validation: detect True/False misclassification contradictions without fabricating/deleting!
    const fullText = `${question.prompt} ${question.instructionPrompt || ''} ${stmts.map((s) => s.text).join(' ')}`.toLowerCase();
    const hasChoiceCueNoSai =
      /(?:đáp án đúng|câu trả lời đúng|phương án đúng|ô trống trước đáp án đúng)/i.test(fullText) &&
      !/(?:sai|false|\(đ\/s\)|\(t\/f\))/i.test(fullText);
    if (hasChoiceCueNoSai) {
      issues.push(
        'Cảnh báo đối chiếu chéo: dạng Đúng / Sai nhưng đề bài có dấu hiệu câu chọn đáp án đúng (không có từ "Sai").'
      );
    }

    const leakedInstrStmt = stmts.find((s) => isInstructionLine(s.text.trim()));
    if (leakedInstrStmt) {
      issues.push(
        `Phát hiện câu yêu cầu làm bài ("${leakedInstrStmt.text.slice(0, 36)}...") bị đưa nhầm vào danh sách phát biểu Đúng / Sai.`
      );
    }

    const leakedQuestionStmt = stmts.find(
      (s) => s.text.trim().endsWith('?') && /^[a-zàáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/.test(s.text.trim())
    );
    if (leakedQuestionStmt) {
      issues.push(
        `Phát hiện mảnh câu hỏi bị ngắt dòng ("${leakedQuestionStmt.text.slice(0, 36)}...") bị đưa nhầm thành phát biểu Đúng / Sai.`
      );
    }

    const knownLeftCheckboxCount =
      blockLayout && !looksLikeRightAlignedTrueFalseCheckboxes(blockLayout)
        ? blockLayout.checkboxes.filter((cb) => cb.x < 80).length
        : question.sourceRecognition?.layoutCheckboxCount || 0;
    if (knownLeftCheckboxCount >= 2) {
      expectedCheckboxCount = knownLeftCheckboxCount;
      if (stmts.length !== knownLeftCheckboxCount && !/(?:sai|false|\(đ\/s\)|\(t\/f\))/i.test(fullText)) {
        issues.push(
          `Cảnh báo đối chiếu chéo: bố cục có ${knownLeftCheckboxCount} ô chọn nhưng đang tách thành ${stmts.length} phát biểu Đúng / Sai.`
        );
      }
    }
  } else if (question.interactionType === 'matching' || question.interactionType === 'image_text_match') {
    const leftCount = (question.config.leftItems || []).filter((i) => i.text.trim().length > 0).length;
    const rightCount = (question.config.rightItems || []).filter((i) => i.text.trim().length > 0).length;
    if (leftCount < 2 || rightCount < 2) {
      issues.push('Cần kiểm tra nối 2 cột: chưa tách đủ mục ở cột trái hoặc cột phải.');
    }
  }

  return {
    isValid: issues.length === 0,
    issues,
    expectedCheckboxCount,
    extractedOptionCount,
    missingOptionRegions,
    needsTargetedRetry,
  };
}

export interface ReanalyzeQuestionResult {
  candidate: Question;
  changes: string[];
  integrity: QuestionIntegrityResult;
}

/**
 * Section XII: Single-Question Structural Reanalysis ("Phân tích lại câu hỏi").
 * Reuses cached PDF.js/OCR lines & layout features for this question's region (zero full-PDF re-OCR!),
 * runs the full 13-step semantic pipeline, and returns a non-destructive preview candidate + change summary
 * so the teacher can choose "Áp dụng kết quả mới", "Giữ kết quả hiện tại", or "Hủy".
 */
export function reanalyzeQuestionStructure(
  question: Question,
  pageLines: PdfTextLine[],
  pageLayoutFeatures?: PdfLayoutFeatures
): ReanalyzeQuestionResult {
  const regTop = question.region.y - 1.5;
  const regBottom = question.region.y + question.region.h + 1.5;

  let regionLines = pageLines
    .filter((l) => {
      const midY = l.y + l.h * 0.5;
      return (
        l.text.trim().length > 0 &&
        midY >= regTop &&
        midY <= regBottom &&
        !(/^\d{1,3}$/.test(l.text.trim()) && (l.y < 6 || l.y > 92))
      );
    })
    .sort((a, b) => (Math.abs(a.y - b.y) <= 0.8 ? a.x - b.x : a.y - b.y));

  // Fallback to immutable sourceRecognition.rawLines if page lines were unavailable
  if (regionLines.length === 0 && question.sourceRecognition?.rawLines?.length) {
    regionLines = question.sourceRecognition.rawLines.map((rl) => ({
      pageNumber: question.pageNumber,
      text: rl.text,
      x: rl.x,
      y: rl.y,
      baselineY: rl.y + rl.h,
      w: rl.w,
      h: rl.h,
      spans: [
        {
          str: rl.text,
          x: rl.x,
          y: rl.y,
          baselineY: rl.y + rl.h,
          w: rl.w,
          h: rl.h,
          fontSize: 12,
        },
      ],
    }));
  }

  // Last fallback: reconstruct synthetic lines from current question fields so reanalysis never crashes
  if (regionLines.length === 0) {
    const syntheticTexts = [
      question.contextText,
      question.prompt,
      question.instructionPrompt,
      ...(question.config.options || []).map((o) => `${o.label}. ${o.text}`),
      ...(question.config.statements || []).map((s) => s.text),
    ].filter((s): s is string => Boolean(s && s.trim()));
    const step = Math.max(2.0, question.region.h / Math.max(2, syntheticTexts.length));
    regionLines = syntheticTexts.map((t, idx) => ({
      pageNumber: question.pageNumber,
      text: t.trim(),
      x: question.region.x,
      y: question.region.y + idx * step,
      baselineY: question.region.y + idx * step + step * 0.8,
      w: question.region.w,
      h: Math.min(2.8, step * 0.8),
      spans: [
        {
          str: t.trim(),
          x: question.region.x,
          y: question.region.y + idx * step,
          baselineY: question.region.y + idx * step + step * 0.8,
          w: question.region.w,
          h: Math.min(2.8, step * 0.8),
          fontSize: 12,
        },
      ],
    }));
  }

  const blockLayout = sliceLayoutFeaturesForBand(
    pageLayoutFeatures,
    question.region.y,
    question.region.y + question.region.h
  );

  const rebuilt = buildQuestionFromBlock({
    questionNumber: question.questionNumber,
    lessonTitle: question.lessonTitle,
    pageNumber: question.pageNumber,
    headLines: [regionLines[0]],
    bodyLines: regionLines.slice(1),
    hasTableLayout:
      regionLines.some((l) => l.text.includes('|')) ||
      Boolean(blockLayout && blockLayout.verticalLines.length >= 2 && blockLayout.horizontalLines.length >= 3),
    nextBlockMinY: question.region.y + question.region.h + 0.8,
    pageLayoutFeatures,
  });

  const mergedConfig: InteractionConfig = {
    ...rebuilt.config,
    backgroundImageDataUrl:
      rebuilt.config.backgroundImageDataUrl || question.config.backgroundImageDataUrl,
  };

  const candidate: Question = {
    ...rebuilt,
    id: question.id,
    lessonTitle: question.lessonTitle,
    pageNumber: question.pageNumber,
    questionNumber: question.questionNumber,
    region: question.region,
    continuationPages: question.continuationPages,
    points: question.points,
    evaluationMode: question.evaluationMode,
    sourceImageDataUrl: question.sourceImageDataUrl,
    audioDataUrl: question.audioDataUrl,
    audioFileName: question.audioFileName,
    textSource: question.textSource,
    ocrConfidence: question.ocrConfidence,
    config: mergedConfig,
    answerConfirmed: false, // NEVER auto-confirm answers after reanalysis!
  };

  const integrity = validateQuestionIntegrity(candidate, blockLayout);
  if (!integrity.isValid) {
    candidate.integrityIssues = integrity.issues;
    candidate.detectionStatus = 'needs_review';
  }

  const changes: string[] = [];
  if (candidate.interactionType !== question.interactionType) {
    changes.push(
      `Dạng bài: ${INTERACTION_META[question.interactionType].label} → ${INTERACTION_META[candidate.interactionType].label}`
    );
  }
  if (normalizeLineForCompare(candidate.prompt) !== normalizeLineForCompare(question.prompt)) {
    changes.push('Cập nhật câu dẫn (nối đầy đủ câu bị ngắt dòng và loại phần lẫn)');
  }
  if (
    normalizeLineForCompare(candidate.contextText || '') !==
    normalizeLineForCompare(question.contextText || '')
  ) {
    changes.push('Cập nhật phần tình huống / ngữ cảnh');
  }
  if (
    normalizeLineForCompare(candidate.instructionPrompt || '') !==
    normalizeLineForCompare(question.instructionPrompt || '')
  ) {
    changes.push(
      candidate.instructionPrompt
        ? `Tách riêng yêu cầu làm bài: "${candidate.instructionPrompt}"`
        : 'Cập nhật yêu cầu làm bài'
    );
  }
  const oldOptCount =
    question.interactionType === 'true_false'
      ? (question.config.statements || []).filter((s) => s.text.trim()).length
      : (question.config.options || []).filter((o) => o.text.trim()).length;
  const newOptCount =
    candidate.interactionType === 'true_false'
      ? (candidate.config.statements || []).filter((s) => s.text.trim()).length
      : (candidate.config.options || []).filter((o) => o.text.trim()).length;
  if (oldOptCount !== newOptCount || candidate.interactionType !== question.interactionType) {
    changes.push(`Cấu trúc lựa chọn/phát biểu: ${oldOptCount} mục → ${newOptCount} mục`);
  }
  if (changes.length === 0) {
    changes.push('Cấu trúc câu hỏi đã khớp với kết quả phân tích mới nhất.');
  }

  return { candidate, changes, integrity };
}

export type ReOcrComponentTarget =
  | 'question'
  | 'stem'
  | 'instruction'
  | 'options'
  | 'sub_questions';

/**
 * Reconcile newly OCR'd choice options against existing options using stable IDs:
 * - Preserves existing option IDs & images when normalized text matches (or same slot when count matches)
 * - NEVER silently shifts `correctOptionIds` to a different answer!
 * - Flags `answerChanged = true` if a previously confirmed answer option disappeared or changed text.
 */
function reconcileChoiceOptionsPreservingAnswers(
  existingOptions: ChoiceOption[],
  existingCorrectIds: string[],
  freshTexts: string[]
): {
  options: ChoiceOption[];
  correctOptionIds: string[];
  answerStillValid: boolean;
} {
  const usedExistingIds = new Set<string>();
  const newOptions: ChoiceOption[] = freshTexts.map((rawText, idx) => {
    const clean = stripLeadingCheckboxArtifact(rawText).cleaned || rawText.trim();
    const normNew = normalizeLineForCompare(clean);

    // 1. Exact/near-exact text match preserves exact ID & image
    let matched = existingOptions.find(
      (eo) => !usedExistingIds.has(eo.id) && normalizeLineForCompare(eo.text) === normNew
    );
    // 2. Positional match if option count stayed equal and slot wasn't matched yet
    if (!matched && existingOptions.length === freshTexts.length && !usedExistingIds.has(existingOptions[idx]?.id)) {
      matched = existingOptions[idx];
    }

    if (matched) {
      usedExistingIds.add(matched.id);
      return {
        ...matched,
        label: String.fromCharCode(65 + idx),
        text: clean,
        textHtml: plainTextToRichHtml(clean),
      };
    }

    return {
      id: uid('opt'),
      label: String.fromCharCode(65 + idx),
      text: clean,
      textHtml: plainTextToRichHtml(clean),
    };
  });

  if (existingCorrectIds.length === 0) {
    return { options: newOptions, correctOptionIds: [], answerStillValid: true };
  }

  // Verify every previously confirmed correct option still exists with compatible text
  let answerStillValid = true;
  const keptCorrectIds: string[] = [];
  for (const cid of existingCorrectIds) {
    const oldOpt = existingOptions.find((o) => o.id === cid);
    const newOpt = newOptions.find((o) => o.id === cid);
    if (!oldOpt || !newOpt) {
      answerStillValid = false;
      continue;
    }
    const oldNorm = normalizeLineForCompare(oldOpt.text);
    const newNorm = normalizeLineForCompare(newOpt.text);
    const compatible =
      oldNorm === newNorm ||
      (oldNorm.length >= 6 && (newNorm.includes(oldNorm.slice(0, 8)) || oldNorm.includes(newNorm.slice(0, 8))));
    if (compatible) {
      keptCorrectIds.push(cid);
    } else {
      answerStillValid = false;
    }
  }

  return {
    options: newOptions,
    correctOptionIds: answerStillValid ? keptCorrectIds : [],
    answerStillValid,
  };
}

/**
 * Per-Component OCR Re-Recognition (Section XXVI):
 * Re-parses ONLY the requested component (`question`, `stem`, `instruction`, `options`, or `sub_questions`)
 * without wiping other teacher-edited fields or silently shifting confirmed answer keys!
 */
export function reparseComponentFromOcr(
  target: ReOcrComponentTarget,
  ocrText: string,
  baseQuestion: Question,
  ocrConfidence: number,
  ocrLines?: PdfTextLine[],
  pageLayoutFeatures?: PdfLayoutFeatures
): Question {
  if (target === 'question') {
    return reparseQuestionFromOcrText(
      ocrText,
      baseQuestion,
      ocrConfidence,
      false,
      ocrLines,
      pageLayoutFeatures
    );
  }

  const cleanedText = ocrText
    .normalize('NFC')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l.length > 0 && !/^\d{1,3}$/.test(l));

  if (cleanedText.length === 0) {
    return {
      ...baseQuestion,
      ocrConfidence,
      notes: 'OCR không đọc được chữ rõ nét ở phần đã chọn — giữ nguyên nội dung hiện tại.',
    };
  }

  if (target === 'stem') {
    const joined = cleanedText.join(' ').trim();
    const split = splitHeaderContextAndInstruction(joined);
    const nextPrompt = split.stemText || joined;
    const nextContext = split.contextText ?? baseQuestion.contextText;
    const nextInstr = baseQuestion.instructionPrompt || split.inlineInstruction;
    const stemAudit = auditVietnameseText(`${nextContext || ''} ${nextPrompt}`);
    return {
      ...baseQuestion,
      contextText: nextContext,
      prompt: nextPrompt,
      promptHtml: plainTextToRichHtml(nextPrompt),
      instructionPrompt: nextInstr,
      ocrConfidence,
      hasGarbledVietnamese: stemAudit.corruptCount > 0,
      suspiciousWords: stemAudit.suspiciousWords.length > 0 ? stemAudit.suspiciousWords : undefined,
      notes: `Đã nhận diện lại phần Câu dẫn (${ocrConfidence}%) và giữ nguyên phương án cùng đáp án hiện có.`,
    };
  }

  if (target === 'instruction') {
    const joined = cleanedText.join(' ').trim();
    const instrMatch = joined.match(INLINE_INSTRUCTION_START_RE);
    const nextInstr = instrMatch && instrMatch[1] ? instrMatch[1].trim() : joined;
    return {
      ...baseQuestion,
      instructionPrompt: nextInstr,
      ocrConfidence,
      notes: `Đã nhận diện lại phần Yêu cầu làm bài (${ocrConfidence}%) và giữ nguyên câu dẫn cùng phương án.`,
    };
  }

  if (target === 'options') {
    const blockLayout = sliceLayoutFeaturesForBand(
      pageLayoutFeatures,
      baseQuestion.region.y,
      baseQuestion.region.y + baseQuestion.region.h
    );

    if (
      baseQuestion.interactionType === 'single_choice' ||
      baseQuestion.interactionType === 'multiple_choice'
    ) {
      const optOcrLines = ocrLines || [];
      const optInstrSep =
        optOcrLines.length > 0
          ? separateInstructionFromBodyLines(optOcrLines, baseQuestion.prompt, blockLayout)
          : null;
      const extracted = extractImplicitChoiceOptions(
        cleanedText,
        `${baseQuestion.prompt} ${baseQuestion.instructionPrompt || 'Hãy đánh dấu ✓ vào ô trống trước đáp án đúng.'}`,
        optInstrSep ? optInstrSep.primaryInstructionLineIndex : -1,
        optOcrLines,
        blockLayout,
        optInstrSep?.instructionLineIndices
      );
      const freshTexts =
        extracted.length >= 2
          ? extracted.map((o) => o.text)
          : cleanedText
              .map((l) => stripLeadingCheckboxArtifact(l).cleaned)
              .filter((l) => l.length >= 2 && !isInstructionLine(l));

      if (freshTexts.length === 0) {
        return {
          ...baseQuestion,
          ocrConfidence,
          notes: 'Không tách được phương án rõ nét từ vùng OCR — giữ nguyên phương án hiện tại.',
        };
      }

      const reconciled = reconcileChoiceOptionsPreservingAnswers(
        baseQuestion.config.options || [],
        baseQuestion.config.correctOptionIds || [],
        freshTexts
      );
      const optColumnCbs = filterOptionColumnCheckboxes(
        blockLayout,
        optOcrLines,
        optInstrSep?.instructionLineIndices || new Set<number>()
      );
      const crossValidated = reconcileOptionsWithCrossValidation({
        options: reconciled.options,
        instructionPrompt: baseQuestion.instructionPrompt,
        instructionRegion:
          optInstrSep?.instructionRegion || baseQuestion.sourceRecognition?.instructionRegion,
        optionCheckboxes: optColumnCbs,
      });

      const updatedQ: Question = {
        ...baseQuestion,
        instructionPrompt: baseQuestion.instructionPrompt || crossValidated.recoveredInstruction,
        config: {
          ...baseQuestion.config,
          options: crossValidated.options,
          correctOptionIds: reconciled.correctOptionIds.filter((id) =>
            crossValidated.options.some((o) => o.id === id)
          ),
        },
        answerConfirmed: reconciled.answerStillValid ? baseQuestion.answerConfirmed : false,
        ocrConfidence,
      };
      const integrity = validateQuestionIntegrity(updatedQ, pageLayoutFeatures);
      return {
        ...updatedQ,
        integrityIssues: integrity.isValid ? undefined : integrity.issues,
        detectionStatus:
          !integrity.isValid || !reconciled.answerStillValid ? 'needs_review' : baseQuestion.detectionStatus,
        notes: reconciled.answerStillValid
          ? `Đã nhận diện lại ${crossValidated.options.length} phương án (${ocrConfidence}%) và giữ nguyên câu dẫn cùng đáp án đã xác nhận.`
          : `Đã nhận diện lại ${crossValidated.options.length} phương án (${ocrConfidence}%). Do phương án đáp án cũ thay đổi, thầy/cô vui lòng xác nhận lại đáp án đúng.`,
      };
    }

    if (baseQuestion.interactionType === 'true_false') {
      const stmts = extractTrueFalseStatements(cleanedText);
      if (stmts.length >= 1) {
        const existing = baseQuestion.config.statements || [];
        return {
          ...baseQuestion,
          config: {
            ...baseQuestion.config,
            statements: stmts.map((text, idx) => ({
              id: existing[idx]?.id || uid('tf'),
              text,
              correct:
                existing[idx] && normalizeLineForCompare(existing[idx].text) === normalizeLineForCompare(text)
                  ? existing[idx].correct
                  : undefined,
            })),
          },
          ocrConfidence,
          notes: `Đã nhận diện lại ${stmts.length} phát biểu Đúng / Sai (${ocrConfidence}%).`,
        };
      }
    }

    if (
      baseQuestion.interactionType === 'matching' ||
      baseQuestion.interactionType === 'image_text_match'
    ) {
      const cols = extractMatchingColumns(ocrLines || [], cleanedText, blockLayout);
      if (cols.left.length >= 2 && cols.right.length >= 2) {
        return {
          ...baseQuestion,
          config: {
            ...baseQuestion.config,
            leftItems: cols.left.map((t, i) => ({
              id: baseQuestion.config.leftItems?.[i]?.id || uid('L'),
              text: t,
            })),
            rightItems: cols.right.map((t, i) => ({
              id: baseQuestion.config.rightItems?.[i]?.id || uid('R'),
              text: t,
            })),
          },
          answerConfirmed: false,
          ocrConfidence,
          notes: `Đã nhận diện lại bảng nối 2 cột (${cols.left.length} trái – ${cols.right.length} phải).`,
        };
      }
    }

    return {
      ...baseQuestion,
      ocrConfidence,
      notes: 'Đã nhận diện lại phần lựa chọn — thầy/cô kiểm tra lại nội dung trước khi xác nhận.',
    };
  }

  // target === 'sub_questions'
  const reparsedFull = reparseQuestionFromOcrText(
    ocrText,
    baseQuestion,
    ocrConfidence,
    false,
    ocrLines,
    pageLayoutFeatures
  );
  if (reparsedFull.subQuestions.length >= 2) {
    return {
      ...baseQuestion,
      subQuestions: reparsedFull.subQuestions,
      points: reparsedFull.subQuestions.reduce((s, sq) => s + sq.points, 0),
      ocrConfidence,
      notes: `Đã nhận diện lại ${reparsedFull.subQuestions.length} câu hỏi con (${ocrConfidence}%) và giữ nguyên câu dẫn chung.`,
    };
  }
  return {
    ...baseQuestion,
    ocrConfidence,
    notes: 'Không phát hiện cấu trúc câu hỏi con a), b), c) trong vùng OCR — giữ nguyên dữ liệu hiện tại.',
  };
}

/**
 * Run full structural detection across parsed PDF pages, returning BOTH the detected questions
 * AND per-page status reports. Non-question pages (cover, TOC, preface, blank) NEVER produce
 * fake placeholder questions and never block remaining selected pages from being processed.
 * Also supports multi-page questions continuing from page N onto the top of page N+1!
 */
export function detectQuestionsWithReport(pages: ParsedPdfPage[]): {
  questions: Question[];
  pageStatuses: PageAnalysisStatus[];
} {
  const questions: Question[] = [];
  const pageStatuses: PageAnalysisStatus[] = [];
  let currentLesson = 'Bài học chung';

  interface PendingBlock {
    questionNumber: string;
    lessonTitle: string;
    pageNumber: number;
    hasTableLayout: boolean;
    promptLines: PdfTextLine[];
    bodyLines: PdfTextLine[];
    continuationPages?: { pageNumber: number; region: RelativeRegion }[];
  }

  // Collect per-page blocks first so consecutive-page continuations attach cleanly before finalizing!
  const pageBlockGroups: {
    page: ParsedPdfPage;
    blocks: PendingBlock[];
    skippedReason?: string;
    scanned?: boolean;
  }[] = [];

  for (const page of pages) {
    if (page.isScannedPage) {
      pageBlockGroups.push({ page, blocks: [], scanned: true });
      continue;
    }

    const nonQuestionReason = detectNonQuestionPageReason(page);
    if (nonQuestionReason) {
      pageBlockGroups.push({ page, blocks: [], skippedReason: nonQuestionReason });
      continue;
    }

    const isLessonHeaderLine = (l: PdfTextLine): boolean => {
      const t = l.text.trim().normalize('NFC');
      if (!LESSON_RE.test(t) || l.y >= 48) return false;
      const looksLikeExerciseSentence =
        /^Bài\s+\d+\s*[:.)]\s*(?:em hãy|hãy|tính|điền|nối|khoanh|chọn|viết|vẽ|đặt tính|sắp xếp|quan sát|đọc|giải)/iu.test(
          t
        );
      return !looksLikeExerciseSentence;
    };

    const pageHasExplicitCauMarkers = page.lines.some((l) => {
      if (isLessonHeaderLine(l)) return false;
      const t = l.text.trim().normalize('NFC');
      return MAIN_Q_RE.test(t) || MAIN_Q_BARE_RE.test(t);
    });

    const blocks: PendingBlock[] = [];
    const leadingOrphanLines: PdfTextLine[] = [];
    let activeBlock: PendingBlock | null = null;

    for (const line of page.lines) {
      const text = line.text.trim().normalize('NFC');
      if (!text) continue;
      if (/^\d{1,3}$/.test(text) && (line.y < 6 || line.y > 92)) continue;

      if (isLessonHeaderLine(line)) {
        currentLesson = text;
        continue;
      }

      const mainQMatch = text.match(MAIN_Q_RE);
      const bareQMatch = !mainQMatch ? text.match(MAIN_Q_BARE_RE) : null;
      const numQMatch =
        !mainQMatch && !bareQMatch && !pageHasExplicitCauMarkers ? text.match(NUM_Q_RE) : null;

      if (mainQMatch || bareQMatch) {
        if (activeBlock) blocks.push(activeBlock);
        const qNum = mainQMatch ? mainQMatch[1] : bareQMatch![1];
        activeBlock = {
          questionNumber: `Câu ${qNum}`,
          lessonTitle: currentLesson,
          pageNumber: page.pageNumber,
          hasTableLayout: page.hasTableLayout,
          promptLines: [line],
          bodyLines: [],
        };
        continue;
      }

      if (numQMatch && Number(numQMatch[1]) <= 25) {
        const numVal = Number(numQMatch[1]);
        const isTwoColumnMatchingRow =
          text.includes('|') ||
          (line.spans.length >= 2 &&
            line.spans.some((s) => s.x >= 44 && /^[a-eđA-E][\.)]\s+/.test(s.str.trim())));
        const activeHeaderText = activeBlock
          ? activeBlock.promptLines.map((l) => l.text).join(' ').toLowerCase()
          : '';
        const activeNumMatch = activeBlock?.questionNumber.match(/(\d+)/);
        const activeQNum = activeNumMatch ? Number(activeNumMatch[1]) : 0;
        const isSubItemInsideActiveList =
          Boolean(activeBlock) &&
          (isTwoColumnMatchingRow ||
            (/(nối|ghép|sắp xếp|bảng|cột|match)/i.test(activeHeaderText) &&
              activeQNum > 0 &&
              numVal <= activeQNum));

        if (!isSubItemInsideActiveList) {
          if (activeBlock) blocks.push(activeBlock);
          activeBlock = {
            questionNumber: `Câu ${numQMatch[1]}`,
            lessonTitle: currentLesson,
            pageNumber: page.pageNumber,
            hasTableLayout: page.hasTableLayout,
            promptLines: [line],
            bodyLines: [],
          };
          continue;
        }
      }

      if (activeBlock) {
        activeBlock.bodyLines.push(line);
      } else {
        leadingOrphanLines.push(line);
      }
    }

    if (activeBlock) blocks.push(activeBlock);

    // Multi-page question continuation: if previous selected page was `page.pageNumber - 1`
    // and ended with a question, attach leading continuation lines (options / sub-questions / statements)
    // appearing before the first new question on this page!
    const prevGroup = pageBlockGroups[pageBlockGroups.length - 1];
    if (
      leadingOrphanLines.length > 0 &&
      prevGroup &&
      !prevGroup.scanned &&
      !prevGroup.skippedReason &&
      prevGroup.page.pageNumber === page.pageNumber - 1 &&
      prevGroup.blocks.length > 0
    ) {
      const hasContinuationContent = leadingOrphanLines.some((l) => {
        const t = l.text.trim();
        return (
          LETTER_OPT_RE.test(t) ||
          CHECKBOX_OPT_RE.test(t) ||
          SUB_Q_RE.test(t) ||
          NUM_SUB_Q_RE.test(t) ||
          t.includes('|') ||
          l.y < 35
        );
      });
      if (hasContinuationContent) {
        const prevLast = prevGroup.blocks[prevGroup.blocks.length - 1];
        const firstNewBlockY = blocks[0]?.promptLines[0]?.y;
        prevLast.bodyLines.push(...leadingOrphanLines);
        prevLast.continuationPages = [
          ...(prevLast.continuationPages || []),
          {
            pageNumber: page.pageNumber,
            region: computeRegion(leadingOrphanLines, 5, firstNewBlockY),
          },
        ];
      }
    }

    pageBlockGroups.push({ page, blocks });
  }

  // Finalize all blocks into structured Question objects with exact non-overlapping bounding boxes
  for (const group of pageBlockGroups) {
    const { page, blocks } = group;

    if (group.scanned) {
      pageStatuses.push({
        pageNumber: page.pageNumber,
        status: 'scanned_image',
        questionCount: 0,
        message:
          page.pageNumber === 1
            ? 'Trang 1 dạng hình ảnh (có thể là trang bìa) — không tự tạo câu hỏi giả; nếu là trang bài tập hãy dùng nút Thêm câu hoặc OCR.'
            : 'Trang dạng ảnh quét (ít lớp văn bản) — giữ nguyên ảnh PDF gốc, hỗ trợ Thêm câu & OCR tiếng Việt.',
      });
      continue;
    }

    if (group.skippedReason) {
      pageStatuses.push({
        pageNumber: page.pageNumber,
        status: 'no_questions',
        questionCount: 0,
        message: group.skippedReason,
        hasGarbledVietnamese: page.hasGarbledVietnamese,
      });
      continue;
    }

    if (blocks.length === 0) {
      pageStatuses.push({
        pageNumber: page.pageNumber,
        status: 'no_questions',
        questionCount: 0,
        message: 'Không phát hiện câu hỏi trên trang này (trang giới thiệu / lý thuyết / tiêu đề bài).',
        hasGarbledVietnamese: page.hasGarbledVietnamese,
      });
      continue;
    }

    const pageQuestions: Question[] = [];
    for (let idx = 0; idx < blocks.length; idx++) {
      const blk = blocks[idx];
      const nextBlk = blocks[idx + 1];
      const nextBlockMinY = nextBlk ? nextBlk.promptLines[0]?.y : undefined;

      const built = buildQuestionFromBlock({
        questionNumber: blk.questionNumber,
        lessonTitle: blk.lessonTitle,
        pageNumber: blk.pageNumber,
        headLines: blk.promptLines,
        bodyLines: blk.bodyLines,
        hasTableLayout: blk.hasTableLayout,
        nextBlockMinY,
        continuationPages: blk.continuationPages,
        pageLayoutFeatures: page.layoutFeatures,
      });

      const fromOcr = page.recognitionSource === 'ocr' || page.recognitionSource === 'hybrid';
      built.textSource = fromOcr ? 'ocr' : 'pdf_text';
      if (fromOcr) {
        built.ocrAutoApplied = true;
        built.ocrConfidence = page.ocrConfidence;
        if (typeof page.ocrConfidence === 'number' && page.ocrConfidence < 75) {
          built.detectionStatus = 'needs_review';
          built.notes = `OCR tiếng Việt độ tin cậy ${page.ocrConfidence}% — cần giáo viên đối chiếu ảnh PDF gốc.`;
        }
      }

      pageQuestions.push(built);
    }

    // Strict non-overlapping guarantee between consecutive questions on the same page
    enforceNonOverlappingRegions(pageQuestions);
    questions.push(...pageQuestions);

    pageStatuses.push({
      pageNumber: page.pageNumber,
      status: pageQuestions.length > 0 ? 'questions_found' : 'no_questions',
      questionCount: pageQuestions.length,
      message:
        pageQuestions.length > 0
          ? `Đã nhận diện ${pageQuestions.length} câu hỏi${
              page.recognitionSource === 'ocr' || page.recognitionSource === 'hybrid'
                ? ` (OCR tiếng Việt${page.ocrConfidence ? ` ${page.ocrConfidence}%` : ''})`
                : ''
            }.`
          : 'Không phát hiện câu hỏi trên trang này.',
      hasGarbledVietnamese: page.hasGarbledVietnamese,
      recognitionSource: page.recognitionSource || 'pdf_text',
      ocrConfidence: page.ocrConfidence,
    });
  }

  return { questions, pageStatuses };
}

/** Backward-compatible wrapper returning detected questions array */
export function detectQuestionsFromPages(pages: ParsedPdfPage[]): Question[] {
  return detectQuestionsWithReport(pages).questions;
}

/**
 * Pre-assignment Quality Validation Engine (Section XII).
 * Checks Vietnamese diacritic corruption, empty prompts/options, missing matching/TF items,
 * unrecognized interaction types, and unconfirmed answer keys before marking ready or assigning.
 */
export function validateWorksheetQuality(worksheet: Pick<Worksheet, 'questions'>): {
  ready: boolean;
  errors: WorksheetQualityIssue[];
  warnings: WorksheetQualityIssue[];
} {
  const errors: WorksheetQualityIssue[] = [];
  const warnings: WorksheetQualityIssue[] = [];

  if (!worksheet.questions || worksheet.questions.length === 0) {
    errors.push({
      id: 'no_questions',
      severity: 'error',
      message: 'Bài tập chưa có câu hỏi nào. Hãy chọn trang chứa bài tập và nhấn "Tạo bài tập từ trang đã chọn" hoặc thêm câu thủ công.',
    });
    return { ready: false, errors, warnings };
  }

  const validateSingleConfig = (
    itemId: string,
    label: string,
    prompt: string,
    type: InteractionType,
    config: InteractionConfig,
    answerConfirmed: boolean,
    gradingMode: string | undefined,
    detectionStatus: DetectionStatus,
    hasGarbledFlag?: boolean,
    teacherVerified?: boolean
  ) => {
    if (!prompt || !prompt.trim()) {
      errors.push({
        id: `${itemId}_empty_prompt`,
        severity: 'error',
        questionId: itemId,
        questionNumber: label,
        message: `${label}: Nội dung câu hỏi đang trống.`,
      });
    }

    // Check Vietnamese diacritic corruption on prompt + options/statements/matching items
    const allTexts = [
      prompt,
      ...(config.options?.map((o) => o.text) || []),
      ...(config.statements?.map((s) => s.text) || []),
      ...(config.leftItems?.map((i) => i.text) || []),
      ...(config.rightItems?.map((i) => i.text) || []),
    ].join(' ');
    const garbledNow = detectGarbledVietnameseText(allTexts);
    if ((hasGarbledFlag && !teacherVerified) || garbledNow.isGarbled) {
      errors.push({
        id: `${itemId}_garbled_vi`,
        severity: 'error',
        questionId: itemId,
        questionNumber: label,
        message: `${label}: Còn ký tự lỗi dấu tiếng Việt${
          garbledNow.sample ? ` ("${garbledNow.sample}")` : ''
        }. Cần sửa lại trước khi giao học sinh.`,
      });
    }

    if (detectionStatus === 'unrecognized') {
      errors.push({
        id: `${itemId}_unrecognized`,
        severity: 'error',
        questionId: itemId,
        questionNumber: label,
        message: `${label}: Chưa nhận diện được dạng bài tập — giáo viên cần chọn dạng tương tác.`,
      });
    } else if (detectionStatus === 'needs_review') {
      warnings.push({
        id: `${itemId}_needs_review`,
        severity: 'warning',
        questionId: itemId,
        questionNumber: label,
        message: `${label}: Dạng bài (${INTERACTION_META[type].label}) cần giáo viên kiểm tra xác nhận.`,
      });
    }

    if (type === 'single_choice' || type === 'multiple_choice') {
      const opts = config.options || [];
      const nonEmpty = opts.filter((o) => o.text.trim().length > 0 || Boolean(o.imageDataUrl));
      if (nonEmpty.length < 2) {
        errors.push({
          id: `${itemId}_opts_count`,
          severity: 'error',
          questionId: itemId,
          questionNumber: label,
          message: `${label}: Câu trắc nghiệm cần ít nhất 2 phương án trả lời có nội dung.`,
        });
      }
    }

    if (type === 'true_false') {
      const sts = (config.statements || []).filter((s) => s.text.trim().length > 0);
      if (sts.length === 0) {
        errors.push({
          id: `${itemId}_tf_empty`,
          severity: 'error',
          questionId: itemId,
          questionNumber: label,
          message: `${label}: Câu Đúng/Sai chưa có phát biểu hợp lệ.`,
        });
      }
    }

    if (type === 'matching' || type === 'image_text_match') {
      const left = (config.leftItems || []).filter((i) => i.text.trim() || i.imageDataUrl);
      const right = (config.rightItems || []).filter((i) => i.text.trim() || i.imageDataUrl);
      if (left.length < 2 || right.length < 2) {
        errors.push({
          id: `${itemId}_match_count`,
          severity: 'error',
          questionId: itemId,
          questionNumber: label,
          message: `${label}: Câu nối hai cột cần ít nhất 2 mục ở mỗi cột.`,
        });
      }
    }

    if (INTERACTION_META[type].autoGradable && gradingMode !== 'manual' && !answerConfirmed) {
      warnings.push({
        id: `${itemId}_no_key`,
        severity: 'warning',
        questionId: itemId,
        questionNumber: label,
        message: `${label}: Chưa xác nhận đáp án đúng (sẽ chuyển sang chờ giáo viên chấm thủ công).`,
      });
    }
  };

  for (const q of worksheet.questions) {
    if (q.subQuestions && q.subQuestions.length > 0) {
      const stemGarbled = detectGarbledVietnameseText(q.prompt);
      if ((q.hasGarbledVietnamese && !q.teacherVerifiedText) || stemGarbled.isGarbled) {
        errors.push({
          id: `${q.id}_stem_garbled`,
          severity: 'error',
          questionId: q.id,
          questionNumber: q.questionNumber,
          message: `${q.questionNumber}: Câu dẫn còn lỗi dấu tiếng Việt${
            stemGarbled.sample ? ` ("${stemGarbled.sample}")` : ''
          }.`,
        });
      }
      for (const sq of q.subQuestions) {
        validateSingleConfig(
          q.id,
          `${q.questionNumber} - Ý ${sq.label}`,
          sq.prompt,
          sq.interactionType,
          sq.config,
          sq.answerConfirmed,
          sq.gradingMode,
          sq.detectionStatus,
          false,
          sq.teacherVerifiedText
        );
      }
    } else {
      validateSingleConfig(
        q.id,
        q.questionNumber,
        q.prompt,
        q.interactionType,
        q.config,
        q.answerConfirmed,
        q.gradingMode,
        q.detectionStatus,
        q.hasGarbledVietnamese,
        q.teacherVerifiedText
      );

      // Section 7 & 8: Block unresolved structural contradictions (e.g. instruction leaked into options,
      // checkbox vs option count mismatch, or region overlap) until teacher verifies or reanalyzes!
      if (!q.teacherVerifiedText) {
        const liveIntegrity = validateQuestionIntegrity(q);
        const unresolved = [
          ...(q.integrityIssues || []),
          ...liveIntegrity.issues.filter((iss) => !(q.integrityIssues || []).includes(iss)),
        ];
        if (unresolved.length > 0) {
          errors.push({
            id: `${q.id}_integrity_issue`,
            severity: 'error',
            questionId: q.id,
            questionNumber: q.questionNumber,
            message: `${q.questionNumber}: ${unresolved[0]}`,
          });
        }
      }
    }
  }

  return {
    ready: errors.length === 0,
    errors,
    warnings,
  };
}

/** Build the Question Inventory Table (Section 20) */
export function buildQuestionInventory(questions: Question[]): {
  rows: InventoryRow[];
  stats: {
    totalQuestions: number;
    totalSubQuestions: number;
    detectedCount: number;
    needsReviewCount: number;
    unrecognizedCount: number;
    interactiveReadyCount: number;
    testedCount: number;
  };
} {
  const rows: InventoryRow[] = questions.map((q) => {
    const interactionReady = Boolean(q.interactionType) && q.detectionStatus !== 'unrecognized';
    return {
      questionId: q.id,
      lessonTitle: q.lessonTitle,
      pageNumber: q.pageNumber,
      questionNumber: q.questionNumber,
      subQuestionCount: q.subQuestions.length,
      interactionType: q.interactionType,
      detectionStatus: q.detectionStatus,
      interactionReady,
      tested: Boolean(q.tested),
    };
  });

  const stats = {
    totalQuestions: questions.length,
    totalSubQuestions: questions.reduce((sum, q) => sum + q.subQuestions.length, 0),
    detectedCount: questions.filter((q) => q.detectionStatus === 'detected').length,
    needsReviewCount: questions.filter((q) => q.detectionStatus === 'needs_review').length,
    unrecognizedCount: questions.filter((q) => q.detectionStatus === 'unrecognized').length,
    interactiveReadyCount: rows.filter((r) => r.interactionReady).length,
    testedCount: rows.filter((r) => r.tested).length,
  };

  return { rows, stats };
}

/** Priority test lessons from VBT Tin học 3 (VBT3_TinHoc(1).pdf) */
export const VBT3_CHECKLIST_LESSONS = [
  {
    lessonNum: 1,
    title: 'Bài 1 – Thông tin và quyết định',
    focus: 'Đánh dấu đáp án, nối 2 cột, bảng Đúng/Sai, tự luận, Câu 9 (a,b,c), Câu 10 (a,b,c)',
  },
  {
    lessonNum: 3,
    title: 'Bài 3 – Máy tính và em',
    focus: 'Điền từ, chọn hình ảnh, nối hình với mô tả, Đúng/Sai, câu hỏi nhiều ý',
  },
  {
    lessonNum: 4,
    title: 'Bài 4 – Làm việc với máy tính',
    focus: 'Điền nhãn trên hình, chọn đáp án, nối thao tác với kết quả, tự luận nhiều ý',
  },
  {
    lessonNum: 5,
    title: 'Bài 5 – Sử dụng bàn phím',
    focus: 'Điền tên hàng phím, nối ký tự với ngón tay, thực hành gõ phím',
  },
  {
    lessonNum: 8,
    title: 'Bài 8 – Sơ đồ hình cây. Tổ chức thông tin trong máy tính',
    focus: 'Nối đối tượng, điền khuyết, vẽ sơ đồ hình cây',
  },
  {
    lessonNum: 14,
    title: 'Bài 14 – Em thực hiện công việc như thế nào?',
    focus: 'Nhận diện các bước thực hiện, câu hỏi tình huống, câu hỏi nhiều ý',
  },
  {
    lessonNum: 15,
    title: 'Bài 15 – Công việc được thực hiện theo điều kiện',
    focus: 'Cấu trúc Nếu… thì…, chọn nhiều đáp án, hoàn thành bảng, câu hỏi nhiều ý',
  },
];
