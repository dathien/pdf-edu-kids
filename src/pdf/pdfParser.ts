import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { RecognitionMode, RelativeRegion } from '../types/edu';
import {
  getCachedOcrPage,
  getCachedPdfTextPage,
  setCachedOcrPage,
  setCachedPdfTextPage,
} from './recognitionCache';
import {
  getRecommendedOcrConcurrency,
  runWithOcrPoolWorker,
  vietnameseOcrPool,
} from './ocrWorkerPool';
import type { PerformanceMonitor } from './performanceMonitor';

if (typeof pdfWorkerUrl === 'string') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export interface PdfTextSpan {
  str: string;
  x: number; // percentage 0..100 from left
  y: number; // percentage 0..100 from top
  baselineY: number; // percentage 0..100 of text baseline from top (more accurate for mixed font sizes)
  w: number; // percentage width
  h: number; // percentage height
  fontSize: number;
  hasEOL?: boolean;
}

export interface PdfTextLine {
  pageNumber: number;
  text: string;
  x: number;
  y: number;
  baselineY: number;
  w: number;
  h: number;
  spans: PdfTextSpan[];
}

export interface PdfLayoutFeatures {
  checkboxes: RelativeRegion[];
  horizontalLines: RelativeRegion[];
  verticalLines: RelativeRegion[];
  boxes: RelativeRegion[];
  imageRegions: RelativeRegion[];
}

export interface ParsedPdfPage {
  pageNumber: number;
  width: number;
  height: number;
  lines: PdfTextLine[];
  rawText: string;
  isScannedPage: boolean;
  hasGarbledVietnamese: boolean;
  garbledSample?: string;
  suspiciousWords?: string[];
  hasTableLayout: boolean;
  layoutFeatures?: PdfLayoutFeatures;
  recognitionSource?: 'pdf_text' | 'ocr' | 'hybrid';
  ocrConfidence?: number;
}

export interface LoadedPdfHandle {
  doc: pdfjsLib.PDFDocumentProxy;
  numPages: number;
}

/**
 * Validate PDF magic bytes and load with PDF.js using full ToUnicode CMap & Standard Font tables
 * so Vietnamese CID-keyed fonts decode accurately without falling back to raw glyph codes.
 */
export async function loadPdfDocument(data: ArrayBuffer): Promise<LoadedPdfHandle> {
  const bytes = new Uint8Array(data.slice(0));
  if (bytes.length < 8) {
    throw new Error('Tệp quá nhỏ hoặc bị hỏng, không phải tệp PDF hợp lệ.');
  }
  const header = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]);
  if (header !== '%PDF-') {
    throw new Error('Định dạng tệp không hợp lệ. Vui lòng chọn tệp có đuôi .pdf đúng chuẩn.');
  }
  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    cMapUrl: '/pdfjs-cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs-standard-fonts/',
    useSystemFonts: true,
    disableFontFace: false,
  });
  const doc = await loadingTask.promise;
  return { doc, numPages: doc.numPages };
}

/** Render a specific page to a data URL (for thumbnails or page snapshots) */
export async function renderPdfPageToDataUrl(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  scale = 0.45
): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không thể khởi tạo khung vẽ trình duyệt.');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return canvas.toDataURL('image/jpeg', 0.82);
}

// Common unaccented Vietnamese keywords that indicate diacritics were dropped when a whole block has near-zero accents
const UNACCENTED_VI_CUES = new Set([
  'cau', 'chon', 'dung', 'sai', 'khong', 'nhung', 'trong', 'thong', 'quyet', 'dinh',
  'hoat', 'dong', 'trinh', 'phuong', 'tra', 'loi', 'hinh', 'tranh', 'bang', 'dien',
  'viet', 'nghe', 'noi', 'ghep', 'khoanh', 'danh', 'dau', 'trong', 'truoc', 'sau',
  'thiet', 'bi', 'may', 'tinh', 'ban', 'phim', 'chuot', 'man', 'hinh', 'tiep', 'theo',
  'bai', 'tap', 'hoc', 'sinh', 'giao', 'vien', 'tinh', 'huong', 'yeu', 'cau', 'sap', 'xep',
]);

// Valid Vietnamese consonant-only abbreviations / Roman numerals / English short words to NEVER flag
const VALID_CONSONANT_OR_SHORT_TOKENS = new Set([
  'sgk', 'vbt', 'gdpt', 'ths', 'gv', 'hs', 'stt', 'tt', 'thpt', 'thcs', 'cntt', 'tv', 'tnxh',
  'kg', 'km', 'cm', 'mm', 'dm', 'hm', 'dam', 'ml', 'dl', 'cl', 'vnd', 'usd', 'tv', 'pc', 'cpu',
  'ram', 'rom', 'usb', 'pdf', 'jpg', 'png', 'mp3', 'mp4', 'www', 'http', 'https', 'html', 'css',
  'ctrl', 'alt', 'shift', 'esc', 'tab', 'del', 'fn', 'cmd', 'mr', 'mrs', 'ms', 'dr', 'st', 'rd',
  'nd', 'th', 'ii', 'iii', 'iv', 'vi', 'vii', 'viii', 'ix', 'xi', 'xii', 'xiii', 'xiv', 'xv',
]);

const VI_VOWEL_RE = /[aeiouyàáảãạăắằẳẵặâấầẩẫậèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựýỳỷỹỵ]/i;
const VI_DIACRITIC_CHAR_RE = /[ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/gi;

/**
 * Detect broken Vietnamese diacritic extraction AND OCR orthographic anomalies
 * (e.g., `tình hu!ng`, `quy”t định`, `áo m%a`, `M+`, `tr0i`, `thng`, `tHông`, replacement chars
 * `\uFFFD`, private-use glyphs, legacy TCVN3/VNI artifacts, or stripped-diacritic Vietnamese).
 * Strictly audits & flags suspicious tokens without EVER guessing or altering original text,
 * while protecting valid primary-school Math, Science, and English tokens.
 */
export function detectGarbledVietnameseText(text: string): {
  isGarbled: boolean;
  sample?: string;
  corruptCount: number;
  suspiciousWords: string[];
} {
  if (!text || text.trim().length < 2) {
    return { isGarbled: false, corruptCount: 0, suspiciousWords: [] };
  }

  let corruptCount = 0;
  let firstSample: string | undefined;
  const suspiciousSet = new Set<string>();
  const record = (sample: string, weight = 1) => {
    corruptCount += weight;
    const cleanSample = sample.trim();
    if (cleanSample) {
      if (!firstSample) firstSample = cleanSample;
      if (suspiciousSet.size < 16) suspiciousSet.add(cleanSample);
    }
  };

  // 1. Unicode replacement character or private-use area characters
  const puaRe = /\S*[\uFFFD\uE000-\uF8FF\u0080-\u009F]\S*/g;
  let m: RegExpExecArray | null;
  while ((m = puaRe.exec(text)) !== null) {
    record(m[0]);
  }

  // 2. Corrupted symbols, punctuation, or digits embedded INSIDE Vietnamese/Latin words:
  //    e.g. hu!ng, tr!ng, quy”t, ti”t, m%a, th(i, d%a, d)u, th)y, tr0i, b7ng, Ch%8ng, ng%8i
  const intraWordRe =
    /(?:^|[\s"“‘(\[])([A-Za-zÀ-ỹĐđ]{1,8}[!+()%@#$^&*`~_=|<>\\“”"0-9]{1,3}[A-Za-zÀ-ỹĐđ]{1,8})(?=[\s.,;:?!"”’)\]]|$)/gu;
  while ((m = intraWordRe.exec(text)) !== null) {
    const candidate = m[1];
    const isValidCode =
      /^(?:[1-5][A-E]|H2O|CO2|O2|N2|VBT3|GDPT2018|MP3|MP4|PDF3D|Windows1[01]|Win1[01]|Word\d+|Excel\d+|PowerPoint\d+)$/i.test(
        candidate
      ) ||
      /^(?:Ctrl|Alt|Shift|Fn|Cmd)\+[A-Za-z0-9]{1,4}$/i.test(candidate) ||
      /^[a-z]\+[a-z]$/i.test(candidate) ||
      /^[A-Z]{1,4}\d{1,3}$/.test(candidate) ||
      /^\d{1,2}[a-z]$/i.test(candidate);
    if (!isValidCode) {
      record(candidate);
    }
  }

  // 3. Corrupted symbols immediately attached to Vietnamese/Latin word boundaries:
  //    e.g. `M+` (Mẹ), `d%`, `th%`, `tr%`, `m%`, `nh+`, `c+`, `đ+`, `v+`
  const attachedCorruptRe =
    /(?:^|[\s"“‘(])([A-Za-zÀ-ỹĐđ]{1,6}[%^#@~`\\+])(?=\s|[.,;:?!)]|$)/gu;
  while ((m = attachedCorruptRe.exec(text)) !== null) {
    const candidate = m[1];
    const isValidGradeOrMath =
      /^(?:[A-DF]\+|C\+\+|O\+|AB\+|Rh\+)$/.test(candidate) ||
      (/^[a-z]\+$/i.test(candidate) && /\+\s*\d/.test(text.slice(m.index, m.index + 12)));
    if (!isValidGradeOrMath) {
      record(candidate);
    }
  }

  // 4. Legacy TCVN3 / VNI accented byte clusters (strictly non-Vietnamese Latin-1 sequences)
  const legacyRe =
    /[µ¸¹»¼½¾ÆÇÏÐÑÖ×ØÜÞßæçïðñö÷øüþ]{2,}/g;
  while ((m = legacyRe.exec(text)) !== null) {
    record(m[0]);
  }

  // 5. Orphan combining diacritics separated by spaces (broken NFD rendering)
  if (/\s[\u0300-\u036f]/.test(text)) {
    record('Dấu thanh bị tách rời khỏi chữ cái');
  }

  // 6. OCR-specific Vietnamese orthographic anomalies (never guessed/rewritten — only flagged for verification):
  //    a) Mixed lowercase -> uppercase inside a Vietnamese syllable (e.g. `tHông`, `cHọn`, `đÚng`, `nhỮng`)
  //    b) Vowel-less consonant cluster >= 3 chars not in valid abbreviations (e.g. `thng`, `trng`, `nhng`, `khng`)
  //    c) Invalid Vietnamese syllable ending with impossible consonant after diacritic vowel (e.g. `đánhk`, `trờif`, `câul`)
  const rawTokens = text
    .normalize('NFC')
    .split(/[\s,.;:!?()\[\]"{}«»“”‘’/\\|–—-]+/)
    .filter(Boolean);

  for (const tok of rawTokens) {
    if (tok.length < 2 || tok.length > 24) continue;
    const lower = tok.toLowerCase();
    if (VALID_CONSONANT_OR_SHORT_TOKENS.has(lower)) continue;
    if (/^\d+$/.test(tok)) continue;

    // 6a. Lowercase followed by uppercase inside a single Vietnamese/accented word (exclude camelCase English/tech terms like iPad, PowerPoint, YouTube, OneDrive)
    if (
      /\p{Ll}\p{Lu}/u.test(tok) &&
      /[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựýỳỷỹỵ]/i.test(tok)
    ) {
      record(tok);
      continue;
    }

    // 6b. Consonant-only lowercase token >= 3 letters (Vietnamese syllables ALWAYS contain a vowel!)
    if (
      tok.length >= 3 &&
      /^[bcdfghjklmnpqrstvwxzđ]+$/.test(tok) &&
      !VI_VOWEL_RE.test(tok)
    ) {
      record(tok);
      continue;
    }

    // 6c. Vietnamese accented syllable ending with an impossible coda consonant (b, d, f, j, k, l, q, r, s, v, w, x, z)
    if (
      /[ăâđêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụưứừửữựýỳỷỹỵ]/i.test(tok) &&
      /[bdfjklqrsvwxz]$/i.test(tok) &&
      tok.length >= 3
    ) {
      record(tok);
      continue;
    }

    // 6d. Pure rule-based Vietnamese phonotactics validation (ZERO hardcoded word-replacement tables):
    //     - Impossible onsets that do not exist in Vietnamese or standard primary-school English (e.g. `ndgy`, `dl-`, `dn-`, `hl-`, `hn-`, `ln-`, `mn-`, `nl-`, `tl-`)
    if (/^(?:nd|dg|dl|dn|hl|hn|ln|mn|nl|tl|bh|dh|fh|jh|lh|mh|gb|gd|gp|gt|nb|nc|nf|nk|np|nq|nt|nv|mb|mc|md|mf|mg|mk|ml|mp|mq|mt|mv|tb|tc|td|tf|tg|tk|tm|tn|tp|tq|tv)/i.test(lower)) {
      record(tok);
      continue;
    }

    //     - Vietnamese `ng` can NEVER precede `i, e, ê, y` (Vietnamese strictly requires `ngh` before `i/e/ê`, and never `ngy`)
    if (/^ng[ieêéèẻẽẹếềểễệíìỉĩịyýỳỷỹỵ]/i.test(lower)) {
      record(tok);
      continue;
    }

    //     - Impossible Vietnamese vowel-diacritic combinations (English has no Vietnamese diacritics, so zero false positives on English!):
    //       1) `ư` + un-horned `o` (`mưo`, `trưoc`, `đưoc`) — Vietnamese strictly uses `ươ` or `ưa`
    //       2) `u` + horned `ơ` (`uơ`) except valid `huơ` ("huơ tay")
    //       3) Impossible Vietnamese vowel + `y` codas: accented `o/ô/ơ/e/ê/ă/ư/i` + `y` (`Hõy`, `Hăy`, `Hĩy`, `nóy`, `rồy`, `hưy`, `hêy`)
    //          (Vietnamese allows `ay`, `ây`, `uy`, `oay`, `uây` — NEVER `ăy`, `ưy`, `êy`, `iy`, or accented `oy`/`ôy`/`ơy`/`ey`!)
    //       4) Open word-final `ă` (Vietnamese `ă` always requires a coda consonant, e.g. `ăn`, `ăm`, `ăng`, `ăc`, `ăp`, `ăt`)
    //       5) Vietnamese accented syllable containing non-Vietnamese letters `f, j, w, z`
    //       6) `đ` followed directly by another consonant (`đng`, `đh`)
    if (
      /[ưứừửữự][oóòỏõọôốồổỗộ]/i.test(lower) ||
      (/[uúùủũụ][ơớờởỡợ]/i.test(lower) && !/^hu[ơớờởỡợ]$/i.test(lower)) ||
      /[óòỏõọôốồổỗộơớờởỡợăắằẳẵặưứừửữựêếềểễệéèẻẽẹíìỉĩị]y(?:$|[bcdfghjklmnpqrstvwxz])/i.test(lower) ||
      (tok.length >= 2 && /[ăắằẳẵặ]$/i.test(lower)) ||
      (VI_DIACRITIC_CHAR_RE.test(lower) && /[fjwz]/i.test(lower)) ||
      /^đ[bcdfghjklmnpqrstvwxz]/i.test(lower)
    ) {
      VI_DIACRITIC_CHAR_RE.lastIndex = 0;
      record(tok);
      continue;
    }
    VI_DIACRITIC_CHAR_RE.lastIndex = 0;
  }

  // 7. Detect long Vietnamese passages that lost almost all diacritics (e.g., broken font mapping / failed OCR)
  const alphaWords = rawTokens.filter((t) => /^[A-Za-zÀ-ỹĐđ]{2,}$/.test(t));
  if (alphaWords.length >= 10) {
    const unaccentedViHits = alphaWords.filter((w) => UNACCENTED_VI_CUES.has(w.toLowerCase())).length;
    const diacriticCount = (text.match(VI_DIACRITIC_CHAR_RE) || []).length;
    const letterCount = (text.match(/[A-Za-zÀ-ỹĐđ]/g) || []).length;
    const ratio = letterCount > 0 ? diacriticCount / letterCount : 0;
    if (unaccentedViHits >= 4 && ratio < 0.035) {
      record('Văn bản tiếng Việt bị mất dấu gần như toàn bộ', 2);
    }
  }

  return {
    isGarbled: corruptCount > 0,
    sample: firstSample,
    corruptCount,
    suspiciousWords: Array.from(suspiciousSet),
  };
}

/**
 * Compute an objective 0..100 Vietnamese text quality score to compare PDF.js text layer vs OCR output
 * without guessing or fabricating content.
 */
export function scoreVietnameseTextQuality(text: string): number {
  const clean = text.normalize('NFC').trim();
  if (!clean) return 0;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;

  const garbled = detectGarbledVietnameseText(clean);
  const viDiacriticChars = (clean.match(VI_DIACRITIC_CHAR_RE) || []).length;
  const letterChars = (clean.match(/[A-Za-zÀ-ỹĐđ]/g) || []).length;
  const diacriticRatio = letterChars > 0 ? viDiacriticChars / letterChars : 0;

  // Base score starts at 70; valid Vietnamese prose typically has 12%-45% accented letters
  let score = 70 + Math.min(25, Math.round(diacriticRatio * 120));
  // Heavy penalty per detected corruption or orthographic anomaly token
  const corruptRate = garbled.corruptCount / Math.max(1, words.length);
  score -= Math.min(85, garbled.corruptCount * 14 + Math.round(corruptRate * 120));
  // Slight penalty for too few recognizable characters
  if (letterChars < 12) score -= 25;

  return Math.max(0, Math.min(100, score));
}

export interface VietnameseAuditReport {
  isClean: boolean;
  qualityScore: number;
  corruptCount: number;
  sample?: string;
  suspiciousWords: string[];
}

/** Comprehensive Vietnamese text audit combining orthographic check + diacritic density score */
export function auditVietnameseText(text: string): VietnameseAuditReport {
  const garbled = detectGarbledVietnameseText(text);
  const qualityScore = scoreVietnameseTextQuality(text);
  return {
    isClean: !garbled.isGarbled && qualityScore >= 72,
    qualityScore,
    corruptCount: garbled.corruptCount,
    sample: garbled.sample,
    suspiciousWords: garbled.suspiciousWords,
  };
}

/** Multiply two 2D affine PDF transform matrices [a, b, c, d, e, f] */
function multiplyMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyPointTransform(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function deduplicateRegions(regions: RelativeRegion[], tol = 0.7): RelativeRegion[] {
  const out: RelativeRegion[] = [];
  for (const r of regions) {
    const exists = out.some(
      (o) =>
        Math.abs(o.x - r.x) <= tol &&
        Math.abs(o.y - r.y) <= tol &&
        Math.abs(o.w - r.w) <= tol &&
        Math.abs(o.h - r.h) <= tol
    );
    if (!exists) out.push(r);
  }
  return out;
}

/**
 * Exclude small decorative squares/circles that sit inside embedded textbook illustrations
 * so cartoon drawings next to a question never generate false checkbox/True-False columns.
 */
export function filterCheckboxesOutsideIllustrations(
  checkboxes: RelativeRegion[],
  imageRegions: RelativeRegion[]
): RelativeRegion[] {
  if (checkboxes.length === 0 || imageRegions.length === 0) return checkboxes;
  const illustrations = imageRegions.filter(
    (img) => img.w >= 7 && img.h >= 5 && !(img.w > 85 && img.h > 85)
  );
  if (illustrations.length === 0) return checkboxes;

  return checkboxes.filter((cb) => {
    const cx = cb.x + cb.w / 2;
    const cy = cb.y + cb.h / 2;
    const cbArea = Math.max(0.01, cb.w * cb.h);
    for (const img of illustrations) {
      const centerInside =
        cx >= img.x - 0.3 &&
        cx <= img.x + img.w + 0.3 &&
        cy >= img.y - 0.3 &&
        cy <= img.y + img.h + 0.3;
      if (centerInside) return false;
      const ix0 = Math.max(cb.x, img.x);
      const iy0 = Math.max(cb.y, img.y);
      const ix1 = Math.min(cb.x + cb.w, img.x + img.w);
      const iy1 = Math.min(cb.y + cb.h, img.y + img.h);
      if (ix1 > ix0 && iy1 > iy0 && ((ix1 - ix0) * (iy1 - iy0)) / cbArea >= 0.5) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Extract geometric layout primitives (checkbox squares, horizontal/vertical lines, table/matching boxes,
 * and embedded raster images) directly from a PDF page's vector operator list.
 * Runs safely with zero impact if a page has an unusual operator stream.
 */
export async function extractPageLayoutFeatures(
  page: pdfjsLib.PDFPageProxy,
  viewport: pdfjsLib.PageViewport
): Promise<PdfLayoutFeatures> {
  const checkboxes: RelativeRegion[] = [];
  const horizontalLines: RelativeRegion[] = [];
  const verticalLines: RelativeRegion[] = [];
  const boxes: RelativeRegion[] = [];
  const imageRegions: RelativeRegion[] = [];

  try {
    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const vw = Math.max(1, viewport.width);
    const vh = Math.max(1, viewport.height);
    const vpTransform = viewport.transform; // converts PDF user space -> viewport top-left pixels

    let ctm = [1, 0, 0, 1, 0, 0];
    const stack: number[][] = [];

    const toRegion = (x0: number, y0: number, x1: number, y1: number): RelativeRegion | null => {
      const m = multiplyMatrix(vpTransform, ctm);
      const pts = [
        applyPointTransform(m, x0, y0),
        applyPointTransform(m, x1, y0),
        applyPointTransform(m, x1, y1),
        applyPointTransform(m, x0, y1),
      ];
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);

      const x = Math.max(0, Math.min(100, (minX / vw) * 100));
      const y = Math.max(0, Math.min(100, (minY / vh) * 100));
      const w = Math.max(0, Math.min(100 - x, ((maxX - minX) / vw) * 100));
      const h = Math.max(0, Math.min(100 - y, ((maxY - minY) / vh) * 100));
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
        return null;
      }
      return {
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        w: Math.round(w * 10) / 10,
        h: Math.round(h * 10) / 10,
      };
    };

    const classifyRect = (x: number, y: number, w: number, h: number) => {
      const reg = toRegion(x, y, x + w, y + h);
      if (!reg) return;
      // Ignore full-page background borders / frames
      if (reg.w > 92 && reg.h > 92) return;

      // Convert back to aspect ratio in physical pixels (using viewport ratio)
      const pxW = (reg.w / 100) * vw;
      const pxH = (reg.h / 100) * vh;
      const aspect = pxH > 0 ? pxW / pxH : 99;

      if (reg.w >= 1.0 && reg.w <= 4.8 && reg.h >= 0.8 && reg.h <= 4.0 && aspect >= 0.6 && aspect <= 1.65) {
        checkboxes.push({ ...reg, markerKind: 'checkbox' });
      } else if (reg.w >= 10 && reg.h <= 0.9) {
        horizontalLines.push(reg);
      } else if (reg.h >= 4.0 && reg.w <= 0.9) {
        verticalLines.push(reg);
      } else if (reg.w >= 7 && reg.h >= 2.0 && reg.w <= 90 && reg.h <= 45) {
        boxes.push(reg);
      }
    };

    const classifySegment = (x0: number, y0: number, x1: number, y1: number) => {
      const reg = toRegion(x0, y0, x1, y1);
      if (!reg) return;
      if (reg.w >= 10 && reg.h <= 0.9) {
        horizontalLines.push(reg);
      } else if (reg.h >= 4.0 && reg.w <= 0.9) {
        verticalLines.push(reg);
      }
    };

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        if (stack.length > 0) ctm = stack.pop()!;
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyMatrix(ctm, args as number[]);
      } else if (fn === OPS.rectangle && Array.isArray(args) && args.length >= 4) {
        classifyRect(args[0], args[1], args[2], args[3]);
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const subOps = args[0] as number[];
        const coords = args[1] as number[];
        if (Array.isArray(subOps) && Array.isArray(coords)) {
          let ci = 0;
          let curX = 0;
          let curY = 0;
          // Track compact closed sub-paths (4-segment hand-drawn checkboxes or 4-bezier radio circles)
          let pathMinX = Infinity;
          let pathMaxX = -Infinity;
          let pathMinY = Infinity;
          let pathMaxY = -Infinity;
          let curveCount = 0;
          let lineCount = 0;

          const recordPt = (px: number, py: number) => {
            if (px < pathMinX) pathMinX = px;
            if (px > pathMaxX) pathMaxX = px;
            if (py < pathMinY) pathMinY = py;
            if (py > pathMaxY) pathMaxY = py;
          };

          const flushSubPathMarker = () => {
            if (
              Number.isFinite(pathMinX) &&
              Number.isFinite(pathMaxX) &&
              ((curveCount >= 2 && curveCount <= 8) || (lineCount >= 3 && lineCount <= 5))
            ) {
              const reg = toRegion(pathMinX, pathMinY, pathMaxX, pathMaxY);
              if (reg && reg.w >= 1.0 && reg.w <= 4.6 && reg.h >= 0.8 && reg.h <= 3.8) {
                const pxW = (reg.w / 100) * vw;
                const pxH = (reg.h / 100) * vh;
                const aspect = pxH > 0 ? pxW / pxH : 99;
                if (aspect >= 0.65 && aspect <= 1.55) {
                  checkboxes.push({
                    ...reg,
                    markerKind: curveCount >= 2 ? 'radio' : 'checkbox',
                  });
                }
              }
            }
            pathMinX = Infinity;
            pathMaxX = -Infinity;
            pathMinY = Infinity;
            pathMaxY = -Infinity;
            curveCount = 0;
            lineCount = 0;
          };

          for (const sop of subOps) {
            if (sop === OPS.moveTo) {
              flushSubPathMarker();
              curX = coords[ci] ?? 0;
              curY = coords[ci + 1] ?? 0;
              recordPt(curX, curY);
              ci += 2;
            } else if (sop === OPS.lineTo) {
              const nx = coords[ci] ?? curX;
              const ny = coords[ci + 1] ?? curY;
              classifySegment(curX, curY, nx, ny);
              recordPt(nx, ny);
              lineCount += 1;
              curX = nx;
              curY = ny;
              ci += 2;
            } else if (sop === OPS.curveTo) {
              const x1 = coords[ci] ?? curX;
              const y1 = coords[ci + 1] ?? curY;
              const x2 = coords[ci + 2] ?? curX;
              const y2 = coords[ci + 3] ?? curY;
              const x3 = coords[ci + 4] ?? curX;
              const y3 = coords[ci + 5] ?? curY;
              recordPt(x1, y1);
              recordPt(x2, y2);
              recordPt(x3, y3);
              curveCount += 1;
              curX = x3;
              curY = y3;
              ci += 6;
            } else if (sop === OPS.curveTo2 || sop === OPS.curveTo3) {
              const x2 = coords[ci] ?? curX;
              const y2 = coords[ci + 1] ?? curY;
              const x3 = coords[ci + 2] ?? curX;
              const y3 = coords[ci + 3] ?? curY;
              recordPt(x2, y2);
              recordPt(x3, y3);
              curveCount += 1;
              curX = x3;
              curY = y3;
              ci += 4;
            } else if (sop === OPS.closePath) {
              flushSubPathMarker();
            } else if (sop === OPS.rectangle) {
              const rx = coords[ci] ?? 0;
              const ry = coords[ci + 1] ?? 0;
              const rw = coords[ci + 2] ?? 0;
              const rh = coords[ci + 3] ?? 0;
              classifyRect(rx, ry, rw, rh);
              ci += 4;
            }
          }
          flushSubPathMarker();
        }
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageMaskXObject
      ) {
        // In PDF, images are painted into the unit square [0,0]..[1,1] transformed by current CTM
        const reg = toRegion(0, 0, 1, 1);
        if (reg && reg.w >= 4.0 && reg.h >= 3.5 && !(reg.w > 85 && reg.h > 85)) {
          imageRegions.push(reg);
        }
      }
    }
  } catch {
    // Graceful fallback: layout features remain empty if operator list cannot be inspected
  }

  const dedupImages = deduplicateRegions(imageRegions, 1.0).sort((a, b) => a.y - b.y || a.x - b.x);
  const dedupCheckboxes = filterCheckboxesOutsideIllustrations(
    deduplicateRegions(checkboxes, 0.6),
    dedupImages
  ).sort((a, b) => a.y - b.y || a.x - b.x);

  return {
    checkboxes: dedupCheckboxes,
    horizontalLines: deduplicateRegions(horizontalLines, 0.7).sort((a, b) => a.y - b.y),
    verticalLines: deduplicateRegions(verticalLines, 0.7).sort((a, b) => a.x - b.x),
    boxes: deduplicateRegions(boxes, 0.8).sort((a, b) => a.y - b.y || a.x - b.x),
    imageRegions: dedupImages,
  };
}

const COMBINING_START_RE = /^[\u0300-\u036f\u1AB0-\u1AFF\u1DC0-\u1DFF]/;
const PUNCT_NO_LEADING_SPACE_RE = /^[.,;:!?)}\]]/;
const OPEN_NO_TRAILING_SPACE_RE = /[(\[{\u201C]$/;
// Standalone Wingdings/Symbol/Webdings PUA checkbox glyphs used in Vietnamese textbooks
const STANDALONE_CHECKBOX_PUA_RE = /^[\uF06F\uF0A8\uF0FE\uF071\uF0A3\uF052\uF053\uF0FB\uF0FC\uF0B7\u25A1\u25A2\u25FB\u25FD\u2610\u2611\u2751\u2752]$/;
// Prefixes that often have an indentation tab before the question/option text — should NOT be turned into `|` column breaks
const PREFIX_ONLY_RE =
  /^(?:(?:Câu|CÂU|Bài|BÀI|Bài tập|Hoạt động|Thực hành|Vận dụng)\s*\d+[a-z]?[:.)\-–]?|\d{1,2}[\.)\/]|[a-eđA-E][\.)]|[□☐▢⬜■▪▫○◯〇✓✔☑•\-–—])$/iu;

/** Extract text items with coordinates, preserve combining diacritics, and normalize Unicode NFC */
export async function parsePdfPages(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumbers: number[],
  onProgress?: (current: number, total: number) => void
): Promise<ParsedPdfPage[]> {
  const results: ParsedPdfPage[] = [];

  for (let idx = 0; idx < pageNumbers.length; idx++) {
    const pageNumber = pageNumbers[idx];
    const page = await doc.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 1 });
    const textContent = await page.getTextContent({
      includeMarkedContent: false,
    });

    const spans: PdfTextSpan[] = [];
    for (const item of textContent.items) {
      if (!('str' in item)) continue;
      const rawStr = item.str;
      if (!rawStr) continue;
      // Preserve single combining mark spans even if trim() would strip them; skip pure whitespace
      if (!rawStr.trim() && !COMBINING_START_RE.test(rawStr)) continue;

      // Normalize standalone Wingdings/Symbol checkbox glyphs into standard Unicode `☐`
      // without touching any actual Vietnamese characters.
      const trimmedRaw = rawStr.trim();
      const normalizedStr = STANDALONE_CHECKBOX_PUA_RE.test(trimmedRaw)
        ? '☐'
        : rawStr.normalize('NFC');

      const tx = item.transform;
      const fontSize = Math.hypot(tx[0], tx[1]) || item.height || 10;
      const xPx = tx[4];
      const yBottomPx = tx[5];
      const baselineFromTopPx = viewport.height - yBottomPx;
      const yTopPx = baselineFromTopPx - fontSize;
      const wPx = item.width || rawStr.length * fontSize * 0.48;

      spans.push({
        str: normalizedStr,
        x: Math.max(0, Math.min(100, (xPx / viewport.width) * 100)),
        y: Math.max(0, Math.min(100, (yTopPx / viewport.height) * 100)),
        baselineY: Math.max(0, Math.min(100, (baselineFromTopPx / viewport.height) * 100)),
        w: Math.max(0.1, Math.min(100, (wPx / viewport.width) * 100)),
        h: Math.max(0.8, Math.min(20, (fontSize / viewport.height) * 100)),
        fontSize,
        hasEOL: 'hasEOL' in item ? Boolean(item.hasEOL) : false,
      });
    }

    // Sort by baseline Y top-to-bottom, then X left-to-right (keeps bold headers & accented uppercase on the same line)
    spans.sort((a, b) => {
      const yTol = Math.max(0.75, Math.min(a.h, b.h) * 0.52);
      if (Math.abs(a.baselineY - b.baselineY) <= yTol) {
        if (Math.abs(a.x - b.x) <= 0.15) return 0;
        return a.x - b.x;
      }
      return a.baselineY - b.baselineY;
    });

    // Cluster spans into logical lines using baselineY
    const lines: PdfTextLine[] = [];
    for (const span of spans) {
      const last = lines[lines.length - 1];
      const lineTol = Math.max(0.85, Math.max(last?.h || 0, span.h) * 0.58);
      if (last && Math.abs(last.baselineY - span.baselineY) <= lineTol) {
        last.spans.push(span);
        const minX = Math.min(last.x, span.x);
        const maxRight = Math.max(last.x + last.w, span.x + span.w);
        last.x = minX;
        last.y = Math.min(last.y, span.y);
        last.w = maxRight - minX;
        last.h = Math.max(last.h, span.h);
      } else {
        lines.push({
          pageNumber,
          text: '',
          x: span.x,
          y: span.y,
          baselineY: span.baselineY,
          w: span.w,
          h: span.h,
          spans: [span],
        });
      }
    }

    let multiColumnLineCount = 0;
    for (const line of lines) {
      line.spans.sort((a, b) => (Math.abs(a.x - b.x) <= 0.1 ? 0 : a.x - b.x));
      let joined = '';
      let gapCount = 0;

      for (let i = 0; i < line.spans.length; i++) {
        const cur = line.spans[i];
        const curStr = cur.str;
        if (i > 0) {
          const prev = line.spans[i - 1];
          const gap = cur.x - (prev.x + prev.w);
          const isCombining = COMBINING_START_RE.test(curStr);
          const avgCharW = Math.max(0.28, (prev.fontSize / viewport.width) * 100 * 0.42);
          const leftTrimmed = joined.trim();

          if (isCombining || gap <= avgCharW * 0.32) {
            // Directly attach diacritic or intra-word glyph without inserting space
          } else if (gap > 8.0 && !PREFIX_ONLY_RE.test(leftTrimmed)) {
            // Only emit column separator `|` when the left side is real column content, NOT a question/option prefix
            gapCount += 1;
            joined += '   |   ';
          } else if (
            !joined.endsWith(' ') &&
            !curStr.startsWith(' ') &&
            !PUNCT_NO_LEADING_SPACE_RE.test(curStr) &&
            !OPEN_NO_TRAILING_SPACE_RE.test(joined)
          ) {
            joined += ' ';
          }
        }
        joined += curStr;
      }

      // Normalize Unicode NFC after assembling all diacritics cleanly
      line.text = joined
        .normalize('NFC')
        .replace(/[ \t]{2,}/g, (m) => (m.includes('|') ? m : ' '))
        .trim();

      if (gapCount >= 1) multiColumnLineCount += 1;
    }

    const rawText = lines.map((l) => l.text).join('\n').normalize('NFC');
    const meaningfulChars = rawText.replace(/\s+/g, '').length;
    const isScannedPage = meaningfulChars < 20;
    const garbledCheck = detectGarbledVietnameseText(rawText);
    const layoutFeatures = await extractPageLayoutFeatures(page, viewport);
    const hasTableLayout =
      multiColumnLineCount >= 3 ||
      (layoutFeatures.verticalLines.length >= 2 && layoutFeatures.horizontalLines.length >= 3);

    results.push({
      pageNumber,
      width: viewport.width,
      height: viewport.height,
      lines,
      rawText,
      isScannedPage,
      hasGarbledVietnamese: garbledCheck.isGarbled,
      garbledSample: garbledCheck.sample,
      suspiciousWords: garbledCheck.suspiciousWords,
      hasTableLayout,
      layoutFeatures,
    });

    onProgress?.(idx + 1, pageNumbers.length);
  }

  return results;
}

/** Render a PDF page once to an offscreen canvas so multiple question regions can be cropped cheaply */
export async function renderPdfPageToCanvas(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  scale = 2.0
): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Không thể khởi tạo khung vẽ trình duyệt.');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return canvas;
}

/** Crop a relative percentage region (0..100) from a rendered PDF page canvas into a crisp image DataURL */
export function cropCanvasRegionToDataUrl(
  fullCanvas: HTMLCanvasElement,
  region: RelativeRegion,
  format: 'image/png' | 'image/jpeg' = 'image/jpeg',
  quality = 0.88,
  padPct = 0.8
): string {
  const padX = Math.max(0, region.x - padPct);
  const padY = Math.max(0, region.y - padPct);
  const padW = Math.min(100 - padX, region.w + padPct * 2);
  const padH = Math.min(100 - padY, region.h + padPct * 2);

  const sx = Math.floor((padX / 100) * fullCanvas.width);
  const sy = Math.floor((padY / 100) * fullCanvas.height);
  const sw = Math.max(24, Math.floor((padW / 100) * fullCanvas.width));
  const sh = Math.max(24, Math.floor((padH / 100) * fullCanvas.height));

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = sw;
  cropCanvas.height = sh;
  const cropCtx = cropCanvas.getContext('2d');
  if (!cropCtx) throw new Error('Không thể cắt vùng hình ảnh PDF.');
  cropCtx.fillStyle = '#FFFFFF';
  cropCtx.fillRect(0, 0, sw, sh);
  cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return format === 'image/png'
    ? cropCanvas.toDataURL('image/png')
    : cropCanvas.toDataURL('image/jpeg', quality);
}

/** Convenience helper to crop a region directly from a PDF document */
export async function cropPdfRegionToDataUrl(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  region: RelativeRegion,
  scale = 1.8,
  cachedPageCanvas?: HTMLCanvasElement
): Promise<string> {
  const fullCanvas =
    cachedPageCanvas || (await renderPdfPageToCanvas(doc, pageNumber, scale));
  return cropCanvasRegionToDataUrl(fullCanvas, region, 'image/jpeg', 0.88, 0.8);
}

export interface OcrLayoutLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  confidence: number;
  words: { text: string; x: number; y: number; w: number; h: number; confidence?: number }[];
}

export interface VietnameseOcrWorkerHandle {
  recognize: (
    image: string | HTMLCanvasElement,
    psm?: string,
    dpi?: number
  ) => Promise<{ text: string; confidence: number }>;
  recognizeWithLayout: (
    canvas: HTMLCanvasElement,
    psm?: string,
    dpi?: number
  ) => Promise<{ text: string; confidence: number; lines: OcrLayoutLine[] }>;
  terminate: () => Promise<void>;
}

/**
 * Fast hollow-box / radio-circle visual detector for scanned worksheet pages (where PDF vector ops are absent).
 * Downsamples onto a ~680px working buffer, finds dark-ink connected components whose bounding box matches
 * elementary worksheet checkbox/radio dimensions (1.1%..4.5% width, 0.85%..3.8% height, aspect 0.68..1.45),
 * and verifies hollow bright interior + closed outer perimeter. Never mutates sourceCanvas.
 */
export function detectVisualCheckboxesOnCanvas(sourceCanvas: HTMLCanvasElement): RelativeRegion[] {
  if (typeof document === 'undefined' || sourceCanvas.width < 120 || sourceCanvas.height < 120) {
    return [];
  }
  const targetW = Math.min(680, sourceCanvas.width);
  const scale = targetW / sourceCanvas.width;
  const targetH = Math.max(80, Math.round(sourceCanvas.height * scale));

  const tmp = document.createElement('canvas');
  tmp.width = targetW;
  tmp.height = targetH;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(sourceCanvas, 0, 0, targetW, targetH);
  const img = ctx.getImageData(0, 0, targetW, targetH).data;

  // Binary dark-ink map
  const totalPx = targetW * targetH;
  const dark = new Uint8Array(totalPx);
  for (let p = 0; p < totalPx; p++) {
    const i = p * 4;
    const lum = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
    if (lum < 175) dark[p] = 1;
  }

  const visited = new Uint8Array(totalPx);
  const queue = new Int32Array(Math.min(4096, totalPx));
  const minW = Math.max(7, Math.floor(targetW * 0.011));
  const maxW = Math.max(minW + 4, Math.ceil(targetW * 0.046));
  const minH = Math.max(7, Math.floor(targetH * 0.0085));
  const maxH = Math.max(minH + 4, Math.ceil(targetH * 0.038));

  const found: RelativeRegion[] = [];

  for (let y = 4; y < targetH - 4; y++) {
    for (let x = 4; x < targetW - 4; x++) {
      const start = y * targetW + x;
      if (!dark[start] || visited[start]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;
      let overflow = false;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % targetW;
        const cy = (cur - cx) / targetW;
        count += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (maxX - minX > maxW + 6 || maxY - minY > maxH + 6 || count > 900) {
          overflow = true;
        }

        const n1 = cur - 1;
        const n2 = cur + 1;
        const n3 = cur - targetW;
        const n4 = cur + targetW;
        if (cx > 0 && dark[n1] && !visited[n1] && tail < queue.length) {
          visited[n1] = 1;
          queue[tail++] = n1;
        }
        if (cx + 1 < targetW && dark[n2] && !visited[n2] && tail < queue.length) {
          visited[n2] = 1;
          queue[tail++] = n2;
        }
        if (cy > 0 && dark[n3] && !visited[n3] && tail < queue.length) {
          visited[n3] = 1;
          queue[tail++] = n3;
        }
        if (cy + 1 < targetH && dark[n4] && !visited[n4] && tail < queue.length) {
          visited[n4] = 1;
          queue[tail++] = n4;
        }
      }

      if (overflow) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < minW || bw > maxW || bh < minH || bh > maxH) continue;
      const aspect = bw / Math.max(1, bh);
      if (aspect < 0.68 || aspect > 1.45) continue;

      // Verify hollow bright interior (eliminates solid icons, bold letters like 'O', and dots)
      const padX = Math.max(2, Math.floor(bw * 0.26));
      const padY = Math.max(2, Math.floor(bh * 0.26));
      if (bw - padX * 2 < 3 || bh - padY * 2 < 3) continue;

      let interiorTotal = 0;
      let interiorWhite = 0;
      for (let iy = minY + padY; iy <= maxY - padY; iy++) {
        for (let ix = minX + padX; ix <= maxX - padX; ix++) {
          interiorTotal += 1;
          if (!dark[iy * targetW + ix]) interiorWhite += 1;
        }
      }
      const whiteRatio = interiorTotal > 0 ? interiorWhite / interiorTotal : 0;
      if (whiteRatio < 0.68) continue;

      // Verify strong outer edge coverage on all 4 sides (distinguishes true boxes/circles from brackets `[` or `C`)
      let topHits = 0;
      let botHits = 0;
      let leftHits = 0;
      let rightHits = 0;
      for (let ix = minX; ix <= maxX; ix++) {
        if (dark[minY * targetW + ix] || dark[(minY + 1) * targetW + ix]) topHits += 1;
        if (dark[maxY * targetW + ix] || dark[(maxY - 1) * targetW + ix]) botHits += 1;
      }
      for (let iy = minY; iy <= maxY; iy++) {
        if (dark[iy * targetW + minX] || dark[iy * targetW + minX + 1]) leftHits += 1;
        if (dark[iy * targetW + maxX] || dark[iy * targetW + maxX - 1]) rightHits += 1;
      }
      if (
        topHits / bw < 0.45 ||
        botHits / bw < 0.45 ||
        leftHits / bh < 0.45 ||
        rightHits / bh < 0.45
      ) {
        continue;
      }

      // Check corner ink density to distinguish square checkbox vs circular radio
      const cornersDark =
        (dark[minY * targetW + minX] || dark[(minY + 1) * targetW + minX + 1] ? 1 : 0) +
        (dark[minY * targetW + maxX] || dark[(minY + 1) * targetW + maxX - 1] ? 1 : 0) +
        (dark[maxY * targetW + minX] || dark[(maxY - 1) * targetW + minX + 1] ? 1 : 0) +
        (dark[maxY * targetW + maxX] || dark[(maxY - 1) * targetW + maxX - 1] ? 1 : 0);

      found.push({
        x: Math.round((minX / targetW) * 1000) / 10,
        y: Math.round((minY / targetH) * 1000) / 10,
        w: Math.round((bw / targetW) * 1000) / 10,
        h: Math.round((bh / targetH) * 1000) / 10,
        markerKind: cornersDark >= 3 ? 'checkbox' : 'radio',
      });
    }
  }

  tmp.width = 1;
  tmp.height = 1;
  return deduplicateRegions(found, 0.7).sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * Estimate subtle page skew angle (-2.5°..+2.5°, step 0.5°) using horizontal row-projection variance
 * on a lightweight downscaled sample. Never modifies the source canvas.
 */
function estimateSkewAngleDegrees(canvas: HTMLCanvasElement): number {
  const sampleW = Math.min(360, canvas.width);
  const scale = sampleW / Math.max(1, canvas.width);
  const sampleH = Math.max(24, Math.floor(canvas.height * scale));
  if (sampleW < 80 || sampleH < 80) return 0;

  const tmp = document.createElement('canvas');
  tmp.width = sampleW;
  tmp.height = sampleH;
  const tCtx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tCtx) return 0;
  tCtx.fillStyle = '#FFFFFF';
  tCtx.fillRect(0, 0, sampleW, sampleH);
  tCtx.drawImage(canvas, 0, 0, sampleW, sampleH);
  const img = tCtx.getImageData(0, 0, sampleW, sampleH).data;

  // Collect dark ink pixel coordinates (downsampled every 2px for speed)
  const inkPts: { x: number; y: number }[] = [];
  const cx = sampleW / 2;
  const cy = sampleH / 2;
  for (let y = 4; y < sampleH - 4; y += 2) {
    for (let x = 4; x < sampleW - 4; x += 2) {
      const idx = (y * sampleW + x) * 4;
      const lum = 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
      if (lum < 175) {
        inkPts.push({ x: x - cx, y: y - cy });
      }
    }
  }
  if (inkPts.length < 120) return 0;

  const scoreAngle = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    const sin = Math.sin(rad);
    const cos = Math.cos(rad);
    const bins = new Int32Array(sampleH);
    for (let i = 0; i < inkPts.length; i++) {
      const ry = Math.round(inkPts[i].x * sin + inkPts[i].y * cos + cy);
      if (ry >= 0 && ry < sampleH) bins[ry] += 1;
    }
    let sumSq = 0;
    for (let i = 0; i < sampleH; i++) {
      sumSq += bins[i] * bins[i];
    }
    return sumSq;
  };

  const zeroScore = scoreAngle(0);
  let bestDeg = 0;
  let bestScore = zeroScore;
  for (let deg = -2.5; deg <= 2.5; deg += 0.5) {
    if (deg === 0) continue;
    const s = scoreAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestDeg = deg;
    }
  }

  // Only deskew if variance improves measurably (> 6% gain) so crisp digital PDFs remain 0°
  return bestScore > zeroScore * 1.06 ? bestDeg : 0;
}

/**
 * Gentle diacritic-preserving image preprocessing on a NEW offscreen clone canvas:
 * - Preserves original source canvas untouched.
 * - Upscales small regions smoothly so fine Vietnamese diacritics (dấu hỏi, dấu ngã, dấu nặng, mũ ă/â/ơ/ư) stay crisp.
 * - Optionally deskews tilted scans.
 * - Applies soft percentile contrast stretching (NO hard binarization that erases thin tone marks!).
 */
export function preprocessCanvasForVietnameseOcr(
  sourceCanvas: HTMLCanvasElement,
  options?: {
    upscaleFactor?: number;
    minTargetHeight?: number;
    enableDeskew?: boolean;
    contrastStretch?: boolean;
  }
): HTMLCanvasElement {
  const baseW = Math.max(1, sourceCanvas.width);
  const baseH = Math.max(1, sourceCanvas.height);
  let scale = options?.upscaleFactor ?? 1;
  if (options?.minTargetHeight && baseH * scale < options.minTargetHeight) {
    scale = Math.min(2.4, options.minTargetHeight / baseH);
  }
  const maxAllowedDim = 2800;
  if (Math.max(baseW * scale, baseH * scale) > maxAllowedDim) {
    scale = Math.max(1, maxAllowedDim / Math.max(baseW, baseH));
  }

  const outW = Math.max(1, Math.round(baseW * scale));
  const outH = Math.max(1, Math.round(baseH * scale));
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return sourceCanvas;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const skewDeg = options?.enableDeskew ? estimateSkewAngleDegrees(sourceCanvas) : 0;
  if (Math.abs(skewDeg) >= 0.5) {
    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((skewDeg * Math.PI) / 180);
    ctx.drawImage(sourceCanvas, -outW / 2, -outH / 2, outW, outH);
    ctx.restore();
  } else {
    ctx.drawImage(sourceCanvas, 0, 0, outW, outH);
  }

  if (options?.contrastStretch !== false) {
    const imgData = ctx.getImageData(0, 0, outW, outH);
    const data = imgData.data;
    const hist = new Uint32Array(256);
    const totalPx = outW * outH;
    // Build luminance histogram (sample stride 2 on huge canvases for speed)
    const stride = totalPx > 1_200_000 ? 2 : 1;
    let counted = 0;
    for (let p = 0; p < totalPx; p += stride) {
      const i = p * 4;
      const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      hist[lum] += 1;
      counted += 1;
    }

    // Find gentle 1.5% black point and 96% white point so faint strokes stay intact and gray paper turns clean white
    let acc = 0;
    let lo = 0;
    let hi = 255;
    const loCut = counted * 0.015;
    const hiCut = counted * 0.96;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (lo === 0 && acc >= loCut) lo = v;
      if (acc >= hiCut) {
        hi = v;
        break;
      }
    }

    const span = Math.max(30, hi - lo);
    // Soft grayscale contrast stretch keeping smooth anti-aliased edges for Vietnamese diacritics
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      let norm = ((lum - lo) / span) * 255;
      if (norm > 235) norm = 255; // clean light paper background
      else if (norm < 20) norm = 12; // crisp dark ink without clipping fine marks
      else norm = Math.max(0, Math.min(255, norm));
      const v = Math.round(norm);
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
    }
    ctx.putImageData(imgData, 0, 0);
  }

  return out;
}

/**
 * Create a single reusable client-side Tesseract.js Vietnamese (`vie`) Web Worker
 * with IndexedDB offline caching (`cacheMethod: 'write'`), interword space preservation,
 * and dynamic PSM switching for multi-pass retries.
 */
export async function createVietnameseOcrWorker(
  onProgress?: (statusText: string, pct?: number) => void
): Promise<VietnameseOcrWorkerHandle> {
  onProgress?.('Đang khởi tạo bộ nhận diện tiếng Việt (OCR)...', 5);
  const { createWorker, PSM } = await import('tesseract.js');
  const worker = await createWorker('vie', 1, {
    cacheMethod: 'write',
    logger: (m) => {
      if (m.status === 'loading language traineddata') {
        const pct = Math.round((m.progress || 0) * 100);
        onProgress?.(`Đang tải dữ liệu tiếng Việt OCR (${pct}%)...`, pct);
      } else if (m.status === 'recognizing text') {
        const pct = Math.round((m.progress || 0) * 100);
        onProgress?.(`Đang nhận diện tiếng Việt (${pct}%)...`, pct);
      }
    },
  });

  await worker.setParameters({
    preserve_interword_spaces: '1',
    user_defined_dpi: '300',
    tessedit_pageseg_mode: PSM.AUTO,
  });

  return {
    async recognize(image: string | HTMLCanvasElement, psm?: string, dpi = 240) {
      await worker.setParameters({
        preserve_interword_spaces: '1',
        user_defined_dpi: String(Math.max(150, Math.min(350, Math.round(dpi)))),
        tessedit_pageseg_mode: (psm as typeof PSM.AUTO) || PSM.SINGLE_BLOCK,
      });
      const result = await worker.recognize(image);
      const cleanText = (result.data.text || '')
        .normalize('NFC')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return {
        text: cleanText,
        confidence: Math.round(result.data.confidence || 0),
      };
    },
    async recognizeWithLayout(canvas: HTMLCanvasElement, psm?: string, dpi = 220) {
      await worker.setParameters({
        preserve_interword_spaces: '1',
        user_defined_dpi: String(Math.max(150, Math.min(350, Math.round(dpi)))),
        tessedit_pageseg_mode: (psm as typeof PSM.AUTO) || PSM.AUTO,
      });
      // Request structured blocks -> paragraphs -> lines -> words with bounding boxes
      const result = await worker.recognize(canvas, undefined, { blocks: true });
      const cw = Math.max(1, canvas.width);
      const ch = Math.max(1, canvas.height);
      const lines: OcrLayoutLine[] = [];

      const rawBlocks = (result.data as {
        blocks?: Array<{
          paragraphs?: Array<{
            lines?: Array<{
              text?: string;
              confidence?: number;
              bbox?: { x0: number; y0: number; x1: number; y1: number };
              words?: Array<{
                text?: string;
                confidence?: number;
                bbox?: { x0: number; y0: number; x1: number; y1: number };
              }>;
            }>;
          }>;
        }>;
      }).blocks;

      if (Array.isArray(rawBlocks)) {
        for (const block of rawBlocks) {
          for (const para of block.paragraphs || []) {
            for (const ln of para.lines || []) {
              const txt = (ln.text || '').normalize('NFC').replace(/\s+/g, ' ').trim();
              if (!txt || !ln.bbox) continue;
              const x = Math.max(0, Math.min(100, (ln.bbox.x0 / cw) * 100));
              const y = Math.max(0, Math.min(100, (ln.bbox.y0 / ch) * 100));
              const w = Math.max(0.5, Math.min(100 - x, ((ln.bbox.x1 - ln.bbox.x0) / cw) * 100));
              const h = Math.max(0.8, Math.min(25, ((ln.bbox.y1 - ln.bbox.y0) / ch) * 100));
              const words = (ln.words || [])
                .filter((wd) => wd.text && wd.text.trim() && wd.bbox)
                .map((wd) => ({
                  text: (wd.text || '').normalize('NFC').trim(),
                  x: Math.max(0, Math.min(100, (wd.bbox!.x0 / cw) * 100)),
                  y: Math.max(0, Math.min(100, (wd.bbox!.y0 / ch) * 100)),
                  w: Math.max(0.2, Math.min(100, ((wd.bbox!.x1 - wd.bbox!.x0) / cw) * 100)),
                  h: Math.max(0.6, Math.min(20, ((wd.bbox!.y1 - wd.bbox!.y0) / ch) * 100)),
                  confidence:
                    typeof wd.confidence === 'number' ? Math.round(wd.confidence) : undefined,
                }));
              lines.push({
                text: txt,
                x,
                y,
                w,
                h,
                confidence: Math.round(ln.confidence || result.data.confidence || 0),
                words,
              });
            }
          }
        }
      }

      const cleanText = (result.data.text || '')
        .normalize('NFC')
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

      if (lines.length === 0 && cleanText) {
        const splitLines = cleanText.split('\n').map((s) => s.trim()).filter(Boolean);
        const step = Math.min(4.5, 86 / Math.max(1, splitLines.length));
        splitLines.forEach((t, idx) => {
          lines.push({
            text: t,
            x: 6,
            y: Math.min(92, 6 + idx * step),
            w: 88,
            h: 2.4,
            confidence: Math.round(result.data.confidence || 0),
            words: [],
          });
        });
      }

      return {
        text: cleanText,
        confidence: Math.round(result.data.confidence || 0),
        lines,
      };
    },
    async terminate() {
      await worker.terminate();
    },
  };
}

/** Combine OCR confidence AND Vietnamese orthographic quality into a strict selection score (never trusts confidence alone!) */
function evaluateOcrCandidate(text: string, confidence: number): number {
  const audit = auditVietnameseText(text);
  const meaningfulLen = text.replace(/\s+/g, '').length;
  if (meaningfulLen < 6) return 0;
  // Weight orthographic cleanliness & diacritic quality higher than raw Tesseract confidence
  return Math.round(audit.qualityScore * 0.68 + Math.min(100, confidence) * 0.32 - audit.corruptCount * 6);
}

/**
 * Assemble OCR layout lines into visual `PdfTextLine[]`, merging separate left/right OCR blocks
 * that sit on the same horizontal row (critical for 2-column matching & True/False tables!)
 * while preserving word X/Y spans and wide-gap ` | ` column separators.
 */
export function assembleOcrLayoutLinesToPdfLines(
  ocrLines: OcrLayoutLine[],
  pageNumber: number,
  baseViewportHeight = 842
): { lines: PdfTextLine[]; multiColCount: number } {
  const sorted = [...ocrLines].sort((a, b) =>
    Math.abs(a.y - b.y) <= 0.9 ? a.x - b.x : a.y - b.y
  );

  // Merge non-overlapping OCR blocks that belong to the same visual row (left col + right col)
  const mergedRows: OcrLayoutLine[] = [];
  for (const ln of sorted) {
    const lnCy = ln.y + ln.h * 0.5;
    let targetRow: OcrLayoutLine | null = null;
    for (let i = mergedRows.length - 1; i >= Math.max(0, mergedRows.length - 6); i--) {
      const cand = mergedRows[i];
      const candCy = cand.y + cand.h * 0.5;
      const yTol = Math.max(1.1, Math.min(2.4, Math.max(ln.h, cand.h) * 0.65));
      if (Math.abs(lnCy - candCy) <= yTol) {
        // Ensure horizontal non-overlap so distinct stacked lines are never collapsed
        const noHOverlap = ln.x >= cand.x + cand.w - 0.5 || cand.x >= ln.x + ln.w - 0.5;
        if (noHOverlap) {
          targetRow = cand;
          break;
        }
      }
    }

    if (targetRow) {
      const wordsA =
        targetRow.words.length > 0
          ? targetRow.words
          : [{ text: targetRow.text, x: targetRow.x, y: targetRow.y, w: targetRow.w, h: targetRow.h }];
      const wordsB =
        ln.words.length > 0
          ? ln.words
          : [{ text: ln.text, x: ln.x, y: ln.y, w: ln.w, h: ln.h }];
      const combinedWords = [...wordsA, ...wordsB].sort((a, b) => a.x - b.x);
      const minX = Math.min(targetRow.x, ln.x);
      const minY = Math.min(targetRow.y, ln.y);
      const maxX = Math.max(targetRow.x + targetRow.w, ln.x + ln.w);
      const maxY = Math.max(targetRow.y + targetRow.h, ln.y + ln.h);
      targetRow.x = minX;
      targetRow.y = minY;
      targetRow.w = maxX - minX;
      targetRow.h = maxY - minY;
      targetRow.confidence = Math.round((targetRow.confidence + ln.confidence) / 2);
      targetRow.words = combinedWords;
      targetRow.text = combinedWords.map((w) => w.text).join(' ').normalize('NFC');
    } else {
      mergedRows.push({
        ...ln,
        words: [...ln.words],
      });
    }
  }

  let multiColCount = 0;
  const pdfLines: PdfTextLine[] = mergedRows
    .sort((a, b) => (Math.abs(a.y - b.y) <= 0.8 ? a.x - b.x : a.y - b.y))
    .map((ln) => {
      const spans: PdfTextSpan[] =
        ln.words.length > 0
          ? [...ln.words]
              .sort((a, b) => a.x - b.x)
              .map((wd) => ({
                str: wd.text,
                x: wd.x,
                y: wd.y,
                baselineY: wd.y + wd.h,
                w: wd.w,
                h: wd.h,
                fontSize: Math.max(10, Math.round((wd.h / 100) * baseViewportHeight)),
              }))
          : [
              {
                str: ln.text,
                x: ln.x,
                y: ln.y,
                baselineY: ln.y + ln.h,
                w: ln.w,
                h: ln.h,
                fontSize: Math.max(10, Math.round((ln.h / 100) * baseViewportHeight)),
              },
            ];

      let assembled = ln.text;
      if (spans.length >= 2) {
        let joined = spans[0].str;
        let gaps = 0;
        for (let i = 1; i < spans.length; i++) {
          const prev = spans[i - 1];
          const cur = spans[i];
          const gap = cur.x - (prev.x + prev.w);
          if (gap > 6.5 && !PREFIX_ONLY_RE.test(joined.trim())) {
            joined += '   |   ' + cur.str;
            gaps += 1;
          } else {
            joined += ' ' + cur.str;
          }
        }
        if (gaps > 0) {
          assembled = joined.normalize('NFC').trim();
          multiColCount += 1;
        }
      }

      return {
        pageNumber,
        text: assembled.normalize('NFC'),
        x: ln.x,
        y: ln.y,
        baselineY: ln.y + ln.h,
        w: ln.w,
        h: ln.h,
        spans,
      };
    });

  return { lines: pdfLines, multiColCount };
}

/**
 * Render a PDF page at adaptive DPI (~200 DPI baseline for speed, ~300 DPI for deep mode),
 * run gentle diacritic-preserving preprocessing + visual checkbox detection (for scanned pages)
 * + layout-preserving Vietnamese OCR, and retry only genuinely weak/corrupted regions.
 */
export async function ocrPdfPageToParsedPage(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  worker: VietnameseOcrWorkerHandle,
  targetDpi = 200,
  existingLayoutFeatures?: PdfLayoutFeatures,
  perf?: PerformanceMonitor,
  deepMode = false
): Promise<ParsedPdfPage> {
  const page = await doc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const rawScale = targetDpi / 72; // 225 DPI ≈ 3.12x, 300 DPI ≈ 4.16x PDF 72pt scale
  const maxDim = Math.max(baseViewport.width, baseViewport.height);
  const pixelBudget = targetDpi >= 260 ? 2600 : 2200;
  const minScale = targetDpi >= 260 ? 2.4 : 2.15;
  const safeScale = Math.max(minScale, Math.min(rawScale, pixelBudget / Math.max(1, maxDim)));

  const baseLayoutFeatures =
    existingLayoutFeatures || (await extractPageLayoutFeatures(page, baseViewport));

  const rawCanvas = await renderPdfPageToCanvas(doc, pageNumber, safeScale);

  // If no PDF vector checkboxes exist (e.g. scanned page), detect visual checkboxes/radios from raster canvas
  // and exclude any hollow shapes embedded inside detected illustration image regions
  let layoutFeatures = baseLayoutFeatures;
  if (baseLayoutFeatures.checkboxes.length === 0) {
    const tLayout = perf?.startStage();
    const visualBoxes = filterCheckboxesOutsideIllustrations(
      detectVisualCheckboxesOnCanvas(rawCanvas),
      baseLayoutFeatures.imageRegions
    );
    if (tLayout !== undefined) perf?.endStage('layoutAnalyzeMs', tLayout);
    if (visualBoxes.length > 0) {
      layoutFeatures = {
        ...baseLayoutFeatures,
        checkboxes: visualBoxes,
      };
    }
  }

  const tPre = perf?.startStage();
  const preCanvas = preprocessCanvasForVietnameseOcr(rawCanvas, {
    enableDeskew: deepMode,
    contrastStretch: true,
  });
  if (tPre !== undefined) perf?.endStage('preprocessMs', tPre);

  // Pass 1: Gentle preprocessed adaptive-DPI canvas with PSM.AUTO ('3')
  const tOcr = perf?.startStage();
  let bestOcr = await worker.recognizeWithLayout(preCanvas, '3', targetDpi);
  let bestScore = evaluateOcrCandidate(bestOcr.text, bestOcr.confidence);
  const pass1Audit = auditVietnameseText(bestOcr.text);

  // Pass 2 (Adaptive Retry): Only re-run full-page OCR if truly low confidence or multiple corruptions!
  const needsFullPageRetry =
    bestOcr.confidence < (deepMode ? 80 : 74) ||
    pass1Audit.corruptCount >= (deepMode ? 1 : 2);
  if (needsFullPageRetry) {
    try {
      const retryOcr = await worker.recognizeWithLayout(rawCanvas, '4', targetDpi);
      const retryScore = evaluateOcrCandidate(retryOcr.text, retryOcr.confidence);
      if (retryScore > bestScore + 2) {
        bestOcr = retryOcr;
        bestScore = retryScore;
      }
    } catch {
      // Keep Pass 1 result if retry fails
    }
  }
  if (tOcr !== undefined) perf?.endStage('ocrFullPageMs', tOcr);
  perf?.recordOcrPage(1);

  // Pass 3 (Targeted small-text / low-confidence word / phonotactically corrupted line upscaling at 300 DPI):
  // Crop & 2x-upscale ONLY individual lines that have Vietnamese phonotactic anomalies, low line confidence,
  // OR any single low-confidence word (catches isolated misreads like Lan / nay / Hãy / đáp án without guessing!).
  const maxWeakLines = deepMode ? 12 : 8;
  const weakLineIndices = bestOcr.lines
    .map((ln, idx) => {
      if (ln.text.trim().length < 5) return -1;
      const lineAudit = auditVietnameseText(ln.text);
      const hasLowConfWord = ln.words.some(
        (wd) => wd.text.length >= 2 && typeof wd.confidence === 'number' && wd.confidence < (deepMode ? 74 : 68)
      );
      const isWeak =
        lineAudit.corruptCount > 0 ||
        ln.confidence < (deepMode ? 80 : 76) ||
        hasLowConfWord ||
        (deepMode && ln.h < 1.6);
      return isWeak ? idx : -1;
    })
    .filter((idx) => idx >= 0)
    .slice(0, maxWeakLines);

  for (const idx of weakLineIndices) {
    const ln = bestOcr.lines[idx];
    const lineRegion: RelativeRegion = {
      x: Math.max(0, ln.x - 1.4),
      y: Math.max(0, ln.y - 1.0),
      w: Math.min(100 - Math.max(0, ln.x - 1.4), ln.w + 2.8),
      h: Math.min(100 - Math.max(0, ln.y - 1.0), Math.max(2.4, ln.h + 2.0)),
    };
    let lineCrop: HTMLCanvasElement | null = null;
    let upscaledPreCrop: HTMLCanvasElement | null = null;
    let upscaledRawCrop: HTMLCanvasElement | null = null;
    const tReg = perf?.startStage();
    try {
      lineCrop = cropRegionToCanvas(rawCanvas, lineRegion, 0.25);
      upscaledPreCrop = preprocessCanvasForVietnameseOcr(lineCrop, {
        upscaleFactor: 2.1,
        minTargetHeight: 104,
        enableDeskew: false,
        contrastStretch: true,
      });
      const retryPre = await worker.recognizeWithLayout(upscaledPreCrop, '7', 300);
      perf?.recordOcrRegion(1);

      let chosenRetry = retryPre;
      let chosenText = retryPre.text.replace(/\s+/g, ' ').trim();
      let chosenScore = chosenText.length >= 4 ? evaluateOcrCandidate(chosenText, retryPre.confidence) : 0;

      // If preprocessed crop still has orthographic issues or modest confidence, compare against un-stretched 2x crop
      // so thin Vietnamese tone marks (dấu hỏi/ngã/nặng) are never clipped by contrast stretching
      if (chosenText.length < 4 || auditVietnameseText(chosenText).corruptCount > 0 || retryPre.confidence < 80) {
        upscaledRawCrop = preprocessCanvasForVietnameseOcr(lineCrop, {
          upscaleFactor: 2.1,
          minTargetHeight: 104,
          enableDeskew: false,
          contrastStretch: false,
        });
        const retryRaw = await worker.recognizeWithLayout(upscaledRawCrop, '7', 300);
        perf?.recordOcrRegion(1);
        const rawTextCand = retryRaw.text.replace(/\s+/g, ' ').trim();
        const rawScore = rawTextCand.length >= 4 ? evaluateOcrCandidate(rawTextCand, retryRaw.confidence) : 0;
        if (rawScore > chosenScore + 1) {
          chosenRetry = retryRaw;
          chosenText = rawTextCand;
          chosenScore = rawScore;
        }
      }

      if (chosenText.length >= 4) {
        const oldScore = evaluateOcrCandidate(ln.text, ln.confidence);
        if (chosenScore > oldScore + 2) {
          // Map word-level bounding boxes back into page coordinates to preserve multi-column layout fidelity
          const mappedWords =
            chosenRetry.lines.length > 0 && chosenRetry.lines[0].words.length > 0
              ? chosenRetry.lines[0].words.map((wd) => ({
                  text: wd.text,
                  x: Math.round((lineRegion.x + (wd.x / 100) * lineRegion.w) * 10) / 10,
                  y: Math.round((lineRegion.y + (wd.y / 100) * lineRegion.h) * 10) / 10,
                  w: Math.round(((wd.w / 100) * lineRegion.w) * 10) / 10,
                  h: Math.round(((wd.h / 100) * lineRegion.h) * 10) / 10,
                  confidence: wd.confidence,
                }))
              : [
                  {
                    text: chosenText,
                    x: ln.x,
                    y: ln.y,
                    w: ln.w,
                    h: ln.h,
                    confidence: chosenRetry.confidence,
                  },
                ];
          bestOcr.lines[idx] = {
            ...ln,
            text: chosenText,
            confidence: chosenRetry.confidence,
            words: mappedWords,
          };
        }
      }
    } catch {
      // Preserve original line on error
    } finally {
      if (tReg !== undefined) perf?.endStage('ocrRegionMs', tReg);
      for (const c of [lineCrop, upscaledPreCrop, upscaledRawCrop]) {
        if (c) {
          c.width = 1;
          c.height = 1;
        }
      }
    }
  }

  const { lines: pdfLines, multiColCount } = assembleOcrLayoutLinesToPdfLines(
    bestOcr.lines,
    pageNumber,
    baseViewport.height
  );

  // Free canvas pixels promptly for multi-page memory safety
  rawCanvas.width = 1;
  rawCanvas.height = 1;
  if (preCanvas !== rawCanvas) {
    preCanvas.width = 1;
    preCanvas.height = 1;
  }

  const rawText = pdfLines.map((l) => l.text).join('\n').normalize('NFC');
  const garbled = detectGarbledVietnameseText(rawText);

  return {
    pageNumber,
    width: baseViewport.width,
    height: baseViewport.height,
    lines: pdfLines,
    rawText,
    isScannedPage: rawText.replace(/\s+/g, '').length < 15,
    hasGarbledVietnamese: garbled.isGarbled,
    garbledSample: garbled.sample,
    suspiciousWords: garbled.suspiciousWords,
    hasTableLayout:
      multiColCount >= 3 ||
      (layoutFeatures.verticalLines.length >= 2 && layoutFeatures.horizontalLines.length >= 3),
    layoutFeatures,
    recognitionSource: 'ocr',
    ocrConfidence: bestOcr.confidence,
  };
}

/**
 * Selective Region OCR for mostly-clean PDF pages that only have a few broken Vietnamese lines
 * (< 35% corrupted lines). Crops and OCRs ONLY those compact vertical bands instead of full-page OCR!
 */
async function selectiveRegionOcrForPage(
  doc: pdfjsLib.PDFDocumentProxy,
  pdfPage: ParsedPdfPage,
  corruptLineIndices: number[],
  worker: VietnameseOcrWorkerHandle,
  perf?: PerformanceMonitor
): Promise<ParsedPdfPage | null> {
  if (corruptLineIndices.length === 0 || pdfPage.lines.length === 0) return null;

  // Group adjacent corrupt lines into compact vertical bands (max 4 bands)
  const sortedIdx = [...corruptLineIndices].sort((a, b) => a - b);
  const clusters: number[][] = [];
  for (const idx of sortedIdx) {
    const last = clusters[clusters.length - 1];
    if (last && idx - last[last.length - 1] <= 1) {
      last.push(idx);
    } else {
      clusters.push([idx]);
    }
  }
  if (clusters.length > 4) return null; // Too scattered — full-page adaptive OCR is faster & cleaner

  const page = await doc.getPage(pdfPage.pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const maxDim = Math.max(baseViewport.width, baseViewport.height);
  const safeScale = Math.max(2.4, Math.min(280 / 72, 2300 / Math.max(1, maxDim)));
  const fullCanvas = await renderPdfPageToCanvas(doc, pdfPage.pageNumber, safeScale);

  const updatedLines = pdfPage.lines.map((l) => ({ ...l, spans: [...l.spans] }));
  let improvedBands = 0;
  let totalConf = 0;

  try {
    for (const cluster of clusters) {
      const clusterLines = cluster.map((i) => pdfPage.lines[i]);
      const minX = Math.max(0, Math.min(...clusterLines.map((l) => l.x)) - 1.5);
      const minY = Math.max(0, Math.min(...clusterLines.map((l) => l.y)) - 0.9);
      const maxX = Math.min(100, Math.max(...clusterLines.map((l) => l.x + l.w)) + 1.5);
      const maxY = Math.min(100, Math.max(...clusterLines.map((l) => l.y + l.h)) + 0.9);
      const bandRegion: RelativeRegion = {
        x: minX,
        y: minY,
        w: Math.max(10, maxX - minX),
        h: Math.max(2.4, maxY - minY),
      };

      let rawCrop: HTMLCanvasElement | null = null;
      let preCrop: HTMLCanvasElement | null = null;
      const tReg = perf?.startStage();
      try {
        rawCrop = cropRegionToCanvas(fullCanvas, bandRegion, 0.3);
        preCrop = preprocessCanvasForVietnameseOcr(rawCrop, {
          upscaleFactor: rawCrop.height < 140 ? 1.8 : 1.2,
          minTargetHeight: 110,
          enableDeskew: false,
          contrastStretch: true,
        });
        const psm = cluster.length === 1 ? '7' : '6';
        const res = await worker.recognizeWithLayout(preCrop, psm, 280);
        perf?.recordOcrRegion(1);

        const oldBandText = clusterLines.map((l) => l.text).join('\n');
        const newBandText = res.text.trim();
        if (
          newBandText.length >= 4 &&
          scoreVietnameseTextQuality(newBandText) > scoreVietnameseTextQuality(oldBandText) + 2
        ) {
          const splitNew = newBandText.split('\n').map((s) => s.trim()).filter(Boolean);
          if (splitNew.length === cluster.length) {
            cluster.forEach((lineIdx, k) => {
              const orig = updatedLines[lineIdx];
              updatedLines[lineIdx] = {
                ...orig,
                text: splitNew[k].normalize('NFC'),
                spans: [
                  {
                    str: splitNew[k].normalize('NFC'),
                    x: orig.x,
                    y: orig.y,
                    baselineY: orig.baselineY,
                    w: orig.w,
                    h: orig.h,
                    fontSize: orig.spans[0]?.fontSize || 12,
                  },
                ],
              };
            });
          } else {
            // Map band OCR lines cleanly into page coordinates and replace cluster indices
            const mapped: OcrLayoutLine[] = res.lines.map((ln) => ({
              ...ln,
              x: bandRegion.x + (ln.x / 100) * bandRegion.w,
              y: bandRegion.y + (ln.y / 100) * bandRegion.h,
              w: (ln.w / 100) * bandRegion.w,
              h: (ln.h / 100) * bandRegion.h,
              words: ln.words.map((wd) => ({
                ...wd,
                x: bandRegion.x + (wd.x / 100) * bandRegion.w,
                y: bandRegion.y + (wd.y / 100) * bandRegion.h,
                w: (wd.w / 100) * bandRegion.w,
                h: (wd.h / 100) * bandRegion.h,
              })),
            }));
            const assembled = assembleOcrLayoutLinesToPdfLines(
              mapped,
              pdfPage.pageNumber,
              baseViewport.height
            ).lines;
            if (assembled.length > 0) {
              const firstIdx = cluster[0];
              updatedLines[firstIdx] = assembled[0];
              for (let k = 1; k < cluster.length; k++) {
                updatedLines[cluster[k]] = assembled[k] || {
                  ...updatedLines[cluster[k]],
                  text: '',
                  spans: [],
                };
              }
            }
          }
          improvedBands += 1;
          totalConf += res.confidence;
        }
      } catch {
        // Keep original lines for this band
      } finally {
        if (tReg !== undefined) perf?.endStage('ocrRegionMs', tReg);
        if (rawCrop) {
          rawCrop.width = 1;
          rawCrop.height = 1;
        }
        if (preCrop && preCrop !== rawCrop) {
          preCrop.width = 1;
          preCrop.height = 1;
        }
      }
    }
  } finally {
    fullCanvas.width = 1;
    fullCanvas.height = 1;
  }

  if (improvedBands === 0) return null;

  perf?.recordSelectiveRegionPage(1);
  const nonEmptyLines = updatedLines.filter((l) => l.text.trim().length > 0);
  const rawText = nonEmptyLines.map((l) => l.text).join('\n').normalize('NFC');
  const garbled = detectGarbledVietnameseText(rawText);

  return {
    ...pdfPage,
    lines: nonEmptyLines,
    rawText,
    hasGarbledVietnamese: garbled.isGarbled,
    garbledSample: garbled.sample,
    suspiciousWords: garbled.suspiciousWords,
    recognitionSource: 'hybrid',
    ocrConfidence: Math.round(totalConf / Math.max(1, improvedBands)),
  };
}

export interface HybridParseProgress {
  phase: 'pdf_text' | 'ocr' | 'layout' | 'done';
  currentPage: number;
  totalPages: number;
  percent: number;
  message: string;
}

export interface PageReadyMeta {
  fromCache: boolean;
  usedOcr: boolean;
  pageIndex: number;
  totalPages: number;
  durationMs: number;
}

/**
 * Unified 3-Mode Smart Hybrid PDF Extraction Engine:
 * - Layered IndexedDB Smart Recognition Cache (docHash + pageNumber + layer)
 * - Persistent Adaptive Vietnamese OCR Worker Pool (1–3 workers, zero re-init per run)
 * - Selective Region OCR for mostly-clean PDF pages (< 35% corrupted lines)
 * - Adaptive DPI (~200 DPI baseline in 'auto', ~300 DPI in 'ocr_all')
 * - Progressive page-by-page streaming via `onPageReady`
 */
export async function parsePdfPagesHybrid(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumbers: number[],
  mode: RecognitionMode = 'auto',
  options?: {
    docHash?: string;
    bypassCache?: boolean;
    signal?: AbortSignal;
    perf?: PerformanceMonitor;
    onProgress?: (progress: HybridParseProgress) => void;
    onPageReady?: (page: ParsedPdfPage, meta: PageReadyMeta) => void | Promise<void>;
  }
): Promise<{
  pages: ParsedPdfPage[];
  ocrUsedPages: number[];
  cacheHitPages: number[];
}> {
  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const onPageReady = options?.onPageReady;
  const docHash = options?.docHash;
  const bypassCache = Boolean(options?.bypassCache);
  const perf = options?.perf;
  const total = Math.max(1, pageNumbers.length);

  const checkAborted = () => {
    if (signal?.aborted) {
      throw new DOMException('Đã hủy quá trình nhận diện theo yêu cầu của giáo viên.', 'AbortError');
    }
  };

  checkAborted();

  const pdfTextPages: ParsedPdfPage[] = new Array(pageNumbers.length);
  const cacheHitPages: number[] = [];
  const finalPages: ParsedPdfPage[] = new Array(pageNumbers.length);
  const ocrUsedPages: number[] = [];
  const readyEmitted = new Set<number>();

  const emitReady = async (
    idx: number,
    page: ParsedPdfPage,
    fromCache: boolean,
    usedOcr: boolean,
    durationMs: number
  ) => {
    if (readyEmitted.has(idx)) return;
    readyEmitted.add(idx);
    finalPages[idx] = page;
    perf?.recordPageCompleted(durationMs);
    if (onPageReady) {
      await onPageReady(page, {
        fromCache,
        usedOcr,
        pageIndex: idx,
        totalPages: pageNumbers.length,
        durationMs,
      });
    }
  };

  // Step 1: Extract PDF.js text layer + vector layout (with per-page cache lookup)
  for (let idx = 0; idx < pageNumbers.length; idx++) {
    checkAborted();
    const pageNumber = pageNumbers[idx];
    const tPageStart = perf?.startStage() ?? Date.now();

    let cachedText: ParsedPdfPage | null = null;
    if (docHash && !bypassCache) {
      const tCache = perf?.startStage();
      cachedText = await getCachedPdfTextPage(docHash, pageNumber);
      if (tCache !== undefined) perf?.endStage('cacheLookupMs', tCache);
    }

    if (cachedText) {
      pdfTextPages[idx] = { ...cachedText, recognitionSource: 'pdf_text' };
      perf?.recordCacheHit(1);
    } else {
      const tExt = perf?.startStage();
      const [extracted] = await parsePdfPages(doc, [pageNumber]);
      if (tExt !== undefined) perf?.endStage('pdfTextExtractMs', tExt);
      extracted.recognitionSource = 'pdf_text';
      pdfTextPages[idx] = extracted;
      if (docHash) {
        const tSave = perf?.startStage();
        await setCachedPdfTextPage(docHash, pageNumber, extracted);
        if (tSave !== undefined) perf?.endStage('idbSaveMs', tSave);
      }
    }

    const pct =
      mode === 'pdf_text'
        ? Math.round(((idx + 1) / total) * 100)
        : Math.round(((idx + 1) / total) * 28);
    onProgress?.({
      phase: 'pdf_text',
      currentPage: idx + 1,
      totalPages: total,
      percent: pct,
      message: `Đang đọc PDF và bố cục Trang ${pageNumber} (${idx + 1}/${total})...`,
    });

    if (mode === 'pdf_text') {
      if (cachedText) cacheHitPages.push(pageNumber);
      await emitReady(idx, pdfTextPages[idx], Boolean(cachedText), false, (perf?.startStage() ?? Date.now()) - tPageStart);
    }
  }

  checkAborted();

  if (mode === 'pdf_text') {
    onProgress?.({
      phase: 'done',
      currentPage: total,
      totalPages: total,
      percent: 100,
      message: 'Hoàn tất đọc văn bản và bố cục PDF.',
    });
    return { pages: finalPages, ocrUsedPages: [], cacheHitPages };
  }

  // Step 2: Classify pages into: clean (stream immediately!), cached OCR (stream immediately!),
  // selective-region OCR, or full-page adaptive OCR
  type OcrTask = {
    idx: number;
    pdfPage: ParsedPdfPage;
    strategy: 'selective' | 'full_200' | 'full_300';
    corruptLineIndices: number[];
  };

  const ocrTasks: OcrTask[] = [];
  const cacheTier: 'ocr_200' | 'ocr_300' = mode === 'ocr_all' ? 'ocr_300' : 'ocr_200';

  for (let idx = 0; idx < pdfTextPages.length; idx++) {
    checkAborted();
    const pdfPage = pdfTextPages[idx];
    const t0 = perf?.startStage() ?? Date.now();

    if (mode === 'auto') {
      const audit = auditVietnameseText(pdfPage.rawText);
      const needsOcr = pdfPage.isScannedPage || pdfPage.hasGarbledVietnamese || !audit.isClean;
      if (!needsOcr) {
        await emitReady(idx, pdfPage, false, false, (perf?.startStage() ?? Date.now()) - t0);
        continue;
      }
    }

    // Check cached OCR result for this exact docHash + page + resolution tier
    if (docHash && !bypassCache) {
      const tCache = perf?.startStage();
      const cachedOcr =
        (await getCachedOcrPage(docHash, pdfPage.pageNumber, cacheTier)) ||
        (cacheTier === 'ocr_200' ? await getCachedOcrPage(docHash, pdfPage.pageNumber, 'ocr_300') : null);
      if (tCache !== undefined) perf?.endStage('cacheLookupMs', tCache);

      if (cachedOcr) {
        perf?.recordCacheHit(1);
        cacheHitPages.push(pdfPage.pageNumber);
        ocrUsedPages.push(pdfPage.pageNumber);
        const mergedCached: ParsedPdfPage = {
          ...cachedOcr,
          layoutFeatures:
            pdfPage.layoutFeatures && pdfPage.layoutFeatures.checkboxes.length > 0
              ? pdfPage.layoutFeatures
              : cachedOcr.layoutFeatures,
        };
        await emitReady(idx, mergedCached, true, true, (perf?.startStage() ?? Date.now()) - t0);
        continue;
      }
    }

    if (mode === 'ocr_all') {
      ocrTasks.push({ idx, pdfPage, strategy: 'full_300', corruptLineIndices: [] });
      continue;
    }

    // Decide Selective Region OCR vs Full-Page Adaptive OCR (200 DPI)
    if (!pdfPage.isScannedPage && pdfPage.lines.length >= 6) {
      const corruptIndices = pdfPage.lines
        .map((ln, li) => (detectGarbledVietnameseText(ln.text).isGarbled ? li : -1))
        .filter((li) => li >= 0);
      const corruptRatio = corruptIndices.length / Math.max(1, pdfPage.lines.length);
      if (corruptIndices.length > 0 && corruptRatio < 0.35) {
        ocrTasks.push({ idx, pdfPage, strategy: 'selective', corruptLineIndices: corruptIndices });
        continue;
      }
    }

    ocrTasks.push({ idx, pdfPage, strategy: 'full_200', corruptLineIndices: [] });
  }

  if (ocrTasks.length === 0) {
    onProgress?.({
      phase: 'done',
      currentPage: total,
      totalPages: total,
      percent: 100,
      message:
        cacheHitPages.length > 0
          ? `Đã tải nhanh ${cacheHitPages.length} trang từ bộ nhớ đệm thông minh.`
          : 'Văn bản tiếng Việt đạt chuẩn — hoàn tất phân tích.',
    });
    return { pages: finalPages, ocrUsedPages, cacheHitPages };
  }

  // Step 3: Execute OCR tasks in parallel using Persistent Adaptive Worker Pool (1–3 workers)
  const poolSize = getRecommendedOcrConcurrency(ocrTasks.length);
  onProgress?.({
    phase: 'ocr',
    currentPage: 0,
    totalPages: ocrTasks.length,
    percent: 32,
    message: `Đang khởi động bộ nhận diện tiếng Việt (${poolSize} luồng) cho ${ocrTasks.length} trang...`,
  });

  const tPool = perf?.startStage();
  await vietnameseOcrPool.ensureWorkers(poolSize, (msg, subPct) => {
    if (signal?.aborted) return;
    onProgress?.({
      phase: 'ocr',
      currentPage: 0,
      totalPages: ocrTasks.length,
      percent: Math.min(44, 32 + Math.round(((subPct || 0) / 100) * 12)),
      message: msg,
    });
  });
  if (tPool !== undefined) perf?.endStage('workerInitMs', tPool);

  let completedOcr = 0;
  let nextTaskCursor = 0;

  const runWorkerLoop = async () => {
    while (true) {
      checkAborted();
      const cursor = nextTaskCursor++;
      if (cursor >= ocrTasks.length) break;
      const task = ocrTasks[cursor];
      const { idx, pdfPage, strategy, corruptLineIndices } = task;
      const tTaskStart = perf?.startStage() ?? Date.now();

      onProgress?.({
        phase: 'ocr',
        currentPage: completedOcr + 1,
        totalPages: ocrTasks.length,
        percent: Math.min(96, 44 + Math.round((completedOcr / ocrTasks.length) * 50)),
        message:
          strategy === 'selective'
            ? `Đang nhận diện vùng lỗi tiếng Việt trên Trang ${pdfPage.pageNumber}...`
            : `Đang nhận diện tiếng Việt (${strategy === 'full_300' ? '300 DPI' : '200 DPI'}) Trang ${pdfPage.pageNumber}...`,
      });

      const resolvedPage = await runWithOcrPoolWorker(
        async (worker) => {
          checkAborted();
          if (strategy === 'selective') {
            const selectiveRes = await selectiveRegionOcrForPage(
              doc,
              pdfPage,
              corruptLineIndices,
              worker,
              perf
            );
            if (selectiveRes && !selectiveRes.hasGarbledVietnamese) {
              return { page: selectiveRes, usedOcr: true, tier: 'ocr_200' as const };
            }
          }

          const targetDpi = strategy === 'full_300' ? 300 : 225;
          const ocrPage = await ocrPdfPageToParsedPage(
            doc,
            pdfPage.pageNumber,
            worker,
            targetDpi,
            pdfPage.layoutFeatures,
            perf,
            strategy === 'full_300'
          );

          if (mode === 'ocr_all') {
            return { page: ocrPage, usedOcr: true, tier: 'ocr_300' as const };
          }

          const pdfScore = pdfPage.isScannedPage ? 0 : scoreVietnameseTextQuality(pdfPage.rawText);
          const ocrScore = scoreVietnameseTextQuality(ocrPage.rawText);
          const ocrMeaningful = ocrPage.rawText.replace(/\s+/g, '').length >= 15;

          if (ocrMeaningful && (pdfPage.isScannedPage || ocrScore >= pdfScore)) {
            return {
              page: {
                ...ocrPage,
                layoutFeatures:
                  pdfPage.layoutFeatures && pdfPage.layoutFeatures.checkboxes.length > 0
                    ? pdfPage.layoutFeatures
                    : ocrPage.layoutFeatures,
                recognitionSource: pdfPage.isScannedPage ? ('ocr' as const) : ('hybrid' as const),
              },
              usedOcr: true,
              tier: 'ocr_200' as const,
            };
          }

          return { page: pdfPage, usedOcr: false, tier: 'ocr_200' as const };
        },
        { desiredPoolSize: poolSize, signal }
      );

      checkAborted();
      if (resolvedPage.usedOcr) {
        ocrUsedPages.push(pdfPage.pageNumber);
        if (docHash) {
          const tSave = perf?.startStage();
          await setCachedOcrPage(docHash, pdfPage.pageNumber, resolvedPage.tier, resolvedPage.page);
          if (tSave !== undefined) perf?.endStage('idbSaveMs', tSave);
        }
      }

      completedOcr += 1;
      await emitReady(
        idx,
        resolvedPage.page,
        false,
        resolvedPage.usedOcr,
        (perf?.startStage() ?? Date.now()) - tTaskStart
      );

      onProgress?.({
        phase: 'ocr',
        currentPage: completedOcr,
        totalPages: ocrTasks.length,
        percent: Math.min(98, 44 + Math.round((completedOcr / ocrTasks.length) * 52)),
        message: `Đã hoàn thành Trang ${pdfPage.pageNumber} (${completedOcr}/${ocrTasks.length} trang OCR)...`,
      });
    }
  };

  await Promise.all(Array.from({ length: poolSize }, () => runWorkerLoop()));

  onProgress?.({
    phase: 'done',
    currentPage: total,
    totalPages: total,
    percent: 100,
    message: 'Hoàn tất đọc PDF và nhận diện tiếng Việt.',
  });

  return { pages: finalPages, ocrUsedPages, cacheHitPages };
}

/** Crop a relative percentage region onto a new HTMLCanvasElement (preserves raw pixels for OCR & snippet) */
function cropRegionToCanvas(
  fullCanvas: HTMLCanvasElement,
  region: RelativeRegion,
  padPct = 1.0
): HTMLCanvasElement {
  const padX = Math.max(0, region.x - padPct);
  const padY = Math.max(0, region.y - padPct);
  const padW = Math.min(100 - padX, region.w + padPct * 2);
  const padH = Math.min(100 - padY, region.h + padPct * 2);

  const sx = Math.floor((padX / 100) * fullCanvas.width);
  const sy = Math.floor((padY / 100) * fullCanvas.height);
  const sw = Math.max(24, Math.floor((padW / 100) * fullCanvas.width));
  const sh = Math.max(24, Math.floor((padH / 100) * fullCanvas.height));

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = sw;
  cropCanvas.height = sh;
  const cropCtx = cropCanvas.getContext('2d');
  if (!cropCtx) throw new Error('Không thể cắt vùng hình ảnh PDF.');
  cropCtx.fillStyle = '#FFFFFF';
  cropCtx.fillRect(0, 0, sw, sh);
  cropCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return cropCanvas;
}

/**
 * High-DPI Vietnamese OCR for a specific question region on the original PDF page
 * with small-text upscaling, diacritic-preserving contrast preprocessing, 2D coordinate
 * preservation (`lines: PdfTextLine[]`), and automatic retry when confidence or Vietnamese
 * orthographic quality is low. Preserves untouched original image!
 */
export async function ocrPdfRegionVietnamese(
  doc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  region: RelativeRegion,
  onProgress?: (statusText: string) => void,
  sharedWorker?: VietnameseOcrWorkerHandle,
  cachedPageCanvas?: HTMLCanvasElement
): Promise<{
  text: string;
  confidence: number;
  croppedImageDataUrl: string;
  suspiciousWords: string[];
  lines: PdfTextLine[];
}> {
  onProgress?.('Đang trích ảnh độ nét cao (~300 DPI) từ vùng câu hỏi PDF gốc...');
  // Only reuse cached canvas if it is genuinely high-DPI (>= 1800px wide); never OCR a low-res thumbnail!
  const canReuseCached = Boolean(cachedPageCanvas && cachedPageCanvas.width >= 1800);
  const fullCanvas = canReuseCached
    ? cachedPageCanvas!
    : await renderPdfPageToCanvas(doc, pageNumber, 3.5);
  const ownsFullCanvas = !canReuseCached;

  const padPct = 1.0;
  const cropBox: RelativeRegion = {
    x: Math.max(0, region.x - padPct),
    y: Math.max(0, region.y - padPct),
    w: Math.min(100 - Math.max(0, region.x - padPct), region.w + padPct * 2),
    h: Math.min(100 - Math.max(0, region.y - padPct), region.h + padPct * 2),
  };

  const rawCropCanvas = cropRegionToCanvas(fullCanvas, region, padPct);
  // Preserve untouched original image for teacher/student reference
  const croppedImageDataUrl = rawCropCanvas.toDataURL('image/png');

  // Upscale small text regions smoothly & normalize contrast gently without damaging diacritics
  const preCropCanvas = preprocessCanvasForVietnameseOcr(rawCropCanvas, {
    upscaleFactor: rawCropCanvas.height < 280 ? 1.75 : 1.25,
    minTargetHeight: 260,
    enableDeskew: false,
    contrastStretch: true,
  });

  const mapCropLinesToPage = (cropLines: OcrLayoutLine[]): PdfTextLine[] => {
    const mapped: OcrLayoutLine[] = cropLines.map((ln) => ({
      ...ln,
      x: cropBox.x + (ln.x / 100) * cropBox.w,
      y: cropBox.y + (ln.y / 100) * cropBox.h,
      w: (ln.w / 100) * cropBox.w,
      h: (ln.h / 100) * cropBox.h,
      words: ln.words.map((wd) => ({
        ...wd,
        x: cropBox.x + (wd.x / 100) * cropBox.w,
        y: cropBox.y + (wd.y / 100) * cropBox.h,
        w: (wd.w / 100) * cropBox.w,
        h: (wd.h / 100) * cropBox.h,
      })),
    }));
    return assembleOcrLayoutLinesToPdfLines(mapped, pageNumber, 842).lines;
  };

  const runPasses = async (worker: VietnameseOcrWorkerHandle) => {
    // Pass 1: Preprocessed upscaled crop with PSM.AUTO ('3') to preserve multi-column layout
    let best = await worker.recognizeWithLayout(preCropCanvas, '3');
    let bestScore = evaluateOcrCandidate(best.text, best.confidence);
    const audit1 = auditVietnameseText(best.text);

    // Pass 2 (Retry): If confidence < 82 or orthographic audit detects suspicious tokens,
    // retry with higher upscale + PSM.SINGLE_BLOCK ('6') on original tone pixels
    if (best.confidence < 82 || !audit1.isClean) {
      onProgress?.('Đang kiểm tra bổ sung OCR tiếng Việt độ nét cao...');
      const retryCanvas = preprocessCanvasForVietnameseOcr(rawCropCanvas, {
        upscaleFactor: 2.0,
        minTargetHeight: 340,
        enableDeskew: true,
        contrastStretch: false,
      });
      try {
        const retry = await worker.recognizeWithLayout(retryCanvas, '6');
        const retryScore = evaluateOcrCandidate(retry.text, retry.confidence);
        if (retryScore > bestScore + 2) {
          best = retry;
          bestScore = retryScore;
        }
      } finally {
        if (retryCanvas !== rawCropCanvas) {
          retryCanvas.width = 1;
          retryCanvas.height = 1;
        }
      }
    }

    const pageLines = mapCropLinesToPage(best.lines);
    const assembledText =
      pageLines.length > 0
        ? pageLines.map((l) => l.text).join('\n').normalize('NFC')
        : best.text;
    const finalAudit = auditVietnameseText(assembledText);
    return {
      text: assembledText,
      confidence: best.confidence,
      croppedImageDataUrl,
      suspiciousWords: finalAudit.suspiciousWords,
      lines: pageLines,
    };
  };

  try {
    if (sharedWorker) {
      return await runPasses(sharedWorker);
    }
    // Reuse persistent Vietnamese OCR Worker Pool instead of cold-starting a new worker per question/component!
    return await runWithOcrPoolWorker((pooledWorker) => runPasses(pooledWorker), {
      desiredPoolSize: 1,
      onProgress: onProgress ? (msg) => onProgress(msg) : undefined,
    });
  } finally {
    rawCropCanvas.width = 1;
    rawCropCanvas.height = 1;
    if (preCropCanvas !== rawCropCanvas) {
      preCropCanvas.width = 1;
      preCropCanvas.height = 1;
    }
    if (ownsFullCanvas) {
      fullCanvas.width = 1;
      fullCanvas.height = 1;
    }
  }
}

/**
 * Retrieve cached OCR or PDF.js page lines + layout features for single-question structural
 * reanalysis ("Phân tích lại câu hỏi") without re-OCRing the entire PDF.
 * Falls back to extracting only the requested single page if cache is empty.
 */
export async function getCachedOrExtractPageForReanalysis(
  doc: pdfjsLib.PDFDocumentProxy | null,
  pageNumber: number,
  docHash?: string
): Promise<ParsedPdfPage | null> {
  if (docHash) {
    const cachedOcr300 = await getCachedOcrPage(docHash, pageNumber, 'ocr_300');
    const cachedOcr200 = cachedOcr300 ? null : await getCachedOcrPage(docHash, pageNumber, 'ocr_200');
    const cachedPdfText = await getCachedPdfTextPage(docHash, pageNumber);
    const bestOcr = cachedOcr300 || cachedOcr200;
    if (bestOcr) {
      return {
        ...bestOcr,
        layoutFeatures:
          cachedPdfText?.layoutFeatures && cachedPdfText.layoutFeatures.checkboxes.length > 0
            ? cachedPdfText.layoutFeatures
            : bestOcr.layoutFeatures,
      };
    }
    if (cachedPdfText) {
      return cachedPdfText;
    }
  }

  if (!doc) return null;
  const [extracted] = await parsePdfPages(doc, [pageNumber]);
  if (!extracted) return null;
  extracted.recognitionSource = 'pdf_text';
  if (docHash) {
    await setCachedPdfTextPage(docHash, pageNumber, extracted);
  }
  return extracted;
}

