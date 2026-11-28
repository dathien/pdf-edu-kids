import type {
  ChoiceOption,
  RelativeRegion,
} from '../types/edu';
import {
  filterCheckboxesOutsideIllustrations,
  type PdfLayoutFeatures,
  type PdfTextLine,
} from './pdfParser';

/**
 * Normalize ONLY OCR checkmark glyph misreads (e.g. `v`, `V`, `\/`, `Y`) specifically inside
 * a verified instruction phrase ("đánh dấu v vào ô" -> "đánh dấu ✓ vào ô").
 * Never alters regular Vietnamese words or option text.
 */
export function normalizeInstructionCheckmarkGlyph(text: string): string {
  return text
    .replace(
      /(đ[áàảãạăắằẳẵặâấầẩẫậa]nh\s+d[ấầẩẫậaáàảãạ]u\s+)(?:[vVyY]|\\\/|\/\\|\[\s*[vVxX✓✔]?\s*\])(\s+v[àáảãạa]o\s+[ôơoóòỏõọốồổỗộớờởỡợ])/giu,
      '$1✓$2'
    )
    .replace(
      /(đánh\s+dấu\s+)[vV](\s+vào\s+ô)/giu,
      '$1✓$2'
    )
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC');
}

/** Strip stray leading OCR bullet/dash/checkmark/box glyphs before evaluating instruction semantics */
const LEADING_NOISE_MARKER_RE =
  /^(?:[□☐▢⬜■▪▫○◯〇✓✔☑✘×•·▪▸►›»\-–—\uF06F\uF0A8\uF0FE\uF071]+|\[\s*[xX✓✔vVLJI1l|CO0_]?\s*\]|\(\s*[xX✓✔vV]?\s*\)|\|[_\s|]*\||[LJCI|]\s*\])\s*/u;

export function stripLeadingNoiseMarker(text: string): { cleaned: string; hadNoiseMarker: boolean } {
  const norm = text.trim().normalize('NFC');
  const hadNoiseMarker = LEADING_NOISE_MARKER_RE.test(norm);
  const cleaned = norm.replace(LEADING_NOISE_MARKER_RE, '').replace(/\s+/g, ' ').trim();
  return { cleaned, hadNoiseMarker };
}

/**
 * Explicit exercise-instruction patterns paired with exercise targets (Vietnamese & English, Grades 1–5).
 * Deliberately requires BOTH directive intent AND an exercise object/target (e.g. `ô trống`, `đáp án`,
 * `câu trả lời`, `chữ cái`, `cột`, `chỗ chấm`, `bảng`, `thứ tự`, `nhóm`, `tranh`, `hình`, `câu hỏi`),
 * so ordinary option sentences starting with "Hãy..." (e.g. "Hãy rửa tay trước khi ăn.") or containing
 * "chọn" / "đúng" / "sai" are NEVER misclassified as instructions!
 */
const EXPLICIT_TASK_INSTRUCTION_PATTERNS: RegExp[] = [
  // Marking / ticking / checking into boxes or before answers (tolerant of minor OCR diacritic noise)
  /^(?:(?:em|hs|học\s+sinh)\s+)?(?:h[ãàáảạăắằẳẵặâấầẩẫậõòóỏọôốồổỗộĩíìỉịeêa]y\s+)?(?:đ[áàảãạa]nh\s+d[ấầẩẫậáàảãạa]u|t[íìỉĩị]ch|đ[áàảãạa]nh\s+t[íìỉĩị]ch)\s*(?:[✓✔☑x×vVyY□☐]|\\\/)?\s*(?:v[àáảãạa]o\s+)?(?:(?:c[áàảãạa]c\s+)?[ôơoóòỏõọốồổỗộ]\s+tr[ốồổỗộôơo]ng|tr[ưu]ớc|sau|[ôơo]\s+đ[úùủũụ]ng|[ôơo]\s+ch[ữự]|[ôơo]\s+tương\s+ứng)/iu,
  // Leading 1-word OCR-corrupted "Hãy" (e.g. "Hẫy", "Hõy", "Hây", "Hày") + "đánh dấu ... vào ô trống / đáp án"
  /^(?:em\s+)?\S{2,6}\s+đ[áàảãạa]nh\s+d[ấầẩẫậáàảãạa]u\s*(?:[✓✔☑x×vVyY□☐]|\\\/)?\s*v[àáảãạa]o\s+[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng/iu,
  // Even if "Hãy" was dropped by OCR: "vào ô trống trước đáp án đúng" / "đánh dấu ✓ vào ô trống"
  /^(?:[✓✔☑x×vV]\s*)?v[àáảãạa]o\s+[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng\s+(?:tr[ưu]ớc|đặt\s+trước|ứng\s+với|tương\s+ứng|phù\s+hợp)/iu,
  // Choosing / circling answers or letters
  /^(?:(?:em)\s+)?(?:h[ãàáảạăâõôa]y\s+)?(?:chọn|lựa\s+chọn|khoanh(?:\s+tròn)?)\s+(?:vào\s+)?(?:(?:một|các|những|tất\s+cả\s+các)?\s*(?:đ[áàảãạăa]p\s+[áàảãạăâa]n|câu\s+trả\s+lời|phương\s+án|ý|chữ(?:\s+cái)?|số|hình|đồ\s+vật|bộ\s+phận|từ\s+(?:ngữ|thích\s+hợp|cho\s+sẵn))(?:\s+(?:đúng|đặt\s+trước|thích\s+hợp|phù\s+hợp|tương\s+ứng|nhất|dưới\s+đây|sau|trong\s+khung))?)/iu,
  // Matching two columns / image-text matching
  /^(?:(?:em)\s+)?(?:h[ãàáảạăâõôa]y\s+)?(?:nối|ghép(?:\s+đôi)?)\s+(?:hai\s+cột|cột\s*[ab12]?|mỗi|các|từng|hình|tranh|từ|phép\s+tính|ý|thông\s+tin|đối\s+tượng)/iu,
  // Fill in blanks / numbers / words / True-False letters Đ/S
  /^(?:(?:em)\s+)?(?:h[ãàáảạăâõôa]y\s+)?(?:điền|ghi|viết)\s+(?:chữ|từ|tiếng|vần|số|dấu|kết\s+quả|thông\s+tin|tên|đ\s*(?:\(đúng\))?\s*(?:hoặc|,|\/)\s*s|câu\s+trả\s+lời|vào\s+(?:chỗ\s+(?:trống|chấm)|ô\s+trống|bảng))/iu,
  /^(?:đúng\s+(?:ghi|điền|viết)\s*(?:chữ\s*)?đ.{0,25}sai\s+(?:ghi|điền|viết)\s*(?:chữ\s*)?s)/iu,
  // Coloring, drawing, ordering, classifying, completing table, dragging
  /^(?:(?:em)\s+)?(?:h[ãàáảạăâõôa]y\s+)?(?:tô\s+màu|sắp\s+xếp(?:\s+lại)?|xếp\s+(?:các\s+)?(?:từ|tranh|hình|đối\s+tượng)|hoàn\s+thành\s+(?:bảng|sơ\s+đồ|câu|phép\s+tính)|phân\s+loại\s+(?:các\s+)?|kéo\s+thả|vẽ\s+(?:sơ\s+đồ|hình|thêm|lại)|tập\s+viết|đặt\s+tính\s+rồi\s+tính)/iu,
  // Observation / reading instructions
  /^(?:(?:em)\s+)?(?:h[ãàáảạăâõôa]y\s+)?(?:quan\s+sát\s+(?:hình|tranh|bảng|sơ\s+đồ|lược\s+đồ|bản\s+đồ).{0,35}(?:và|rồi)\s+(?:trả\s+lời|cho\s+biết|nêu|điền|chọn|viết|đánh\s+dấu|nối)|đọc\s+(?:đoạn\s+văn|bài|tình\s+huống|thông\s+tin).{0,30}(?:và|rồi)\s+(?:trả\s+lời|thực\s+hiện|chọn|đánh\s+dấu|điền))/iu,
  // English elementary textbook instructions
  /^(?:please\s+)?(?:choose|circle|tick|check|match|fill\s+in|complete|put\s+the\s+words|reorder|unscramble|sort\s+into|write\s+(?:t\s+or\s+f|true\s+or\s+false|your\s+answer)|read\s+and\s+(?:answer|match|tick|circle|complete)|listen\s+and\s+(?:tick|circle|number|match)|look\s+and\s+(?:write|match|tick|circle)|colour|color\s+the|draw\s+(?:a|the)|label\s+the)\b/iu,
];

/** Mid-line inline instruction starter (after `.`, `?`, `!`, `:`, or quote end `”`) */
export const INLINE_INSTRUCTION_START_RE =
  /(?:^|[.?!:”"]\s+)((?:(?:(?:em|hs)\s+)?(?:h[ãàáảạăắằẳẵặâấầẩẫậõòóỏọôốồổỗộĩíìỉịeêa]y\s+)?(?:đ[áàảãạa]nh\s+d[ấầẩẫậáàảãạa]u|t[íìỉĩị]ch\s+vào|chọn\s+(?:một|các|những|tất\s+cả|đáp\s+án|câu\s+trả\s+lời|phương\s+án|từ\s+thích\s+hợp)|khoanh(?:\s+tròn)?\s+vào|điền\s+(?:từ|chữ|tiếng|vần|số|dấu|thông\s+tin|vào\s+(?:chỗ|ô|bảng))|nối\s+(?:hai\s+cột|cột|mỗi|các|hình|tranh)|ghép\s+(?:đôi|cột|hình|mỗi)|sắp\s+xếp|tô\s+màu|viết\s+câu\s+trả\s+lời|hoàn\s+thành\s+(?:bảng|sơ\s+đồ)|phân\s+loại|ghi\s*đ|quan\s+sát\s+.{2,40}\s+và|choose\s+(?:the|all)|circle\s+the|tick\s+the|match\s+(?:column|the|each)|fill\s+in|read\s+and|listen\s+and|put\s+the\s+words|complete\s+the)|(?:em\s+)?\S{2,6}\s+đ[áàảãạa]nh\s+d[ấầẩẫậáàảãạa]u\s*(?:[✓✔☑x×vVyY□☐]|\\\/)?\s*v[àáảãạa]o\s+[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng)[^]*)$/iu;

const LETTER_OPTION_MARKER_RE = /^(?:\(([A-E])\)|([A-E])[\.)])\s+(.+)$/u;

export interface InstructionScoreResult {
  isInstruction: boolean;
  score: number; // 0..100
  reasons: string[];
  cleanedText: string;
}

/**
 * Multi-signal Instruction Separation scorer combining semantics, directive+target pairing,
 * inline checkmark/box cues, and layout context (NEVER relies on a single keyword like "hãy", "chọn", "đúng", "sai").
 */
export function evaluateInstructionLikelihood(
  rawText: string,
  context?: {
    hasAlignedOptionCheckbox?: boolean;
    hasExplicitLetterMarker?: boolean;
    lineIndexInBody?: number;
    totalBodyLines?: number;
    previousLineIsStemOrQuestion?: boolean;
  }
): InstructionScoreResult {
  const { cleaned: stripped, hadNoiseMarker } = stripLeadingNoiseMarker(rawText);
  const candidate = stripped || rawText.trim().normalize('NFC');
  if (!candidate || candidate.length < 6) {
    return { isInstruction: false, score: 0, reasons: [], cleanedText: candidate };
  }

  // An explicit lettered choice option ("A. Hãy rửa tay trước khi ăn.") is an OPTION, not an instruction!
  if (context?.hasExplicitLetterMarker || LETTER_OPTION_MARKER_RE.test(rawText.trim().normalize('NFC'))) {
    return { isInstruction: false, score: 0, reasons: ['Có ký hiệu phương án A/B/C/D'], cleanedText: candidate };
  }

  const reasons: string[] = [];
  let score = 0;

  // 1. Strong semantic directive + exercise-target match
  const matchedExplicit = EXPLICIT_TASK_INSTRUCTION_PATTERNS.some((re) => re.test(candidate));
  if (matchedExplicit) {
    score += 78;
    reasons.push('Cấu trúc động từ mệnh lệnh + đối tượng bài tập rõ ràng');
  }

  // 2. Semantic exercise meta-phrases (task framing: "trước đáp án đúng", "vào ô trống", "tương ứng với mỗi phát biểu")
  const hasMetaExerciseTarget =
    /(?:v[àáảãạa]o\s+[ôơoốồổỗộ]\s+tr[ốồổỗộôơo]ng|tr[ưu]ớc\s+(?:c[áàảãạa]c\s+|nh[ữự]ng\s+)?(?:đ[áàảãạăa]p\s+[áàảãạăâa]n|câu\s+trả\s+lời|phương\s+án|ý)\s+đ[úùủũụ]ng|chữ\s*(?:cái\s*)?đặt\s+trước\s+(?:câu\s+trả\s+lời|đáp\s+án)|vào\s+chỗ\s+(?:trống|chấm)|tương\s+ứng\s+với\s+(?:mỗi|từng)\s+(?:phát\s+biểu|hình|cột)|đúng\s*(?:ghi|điền|viết)\s*đ.*sai\s*(?:ghi|điền|viết)\s*s)/iu.test(
      candidate
    );
  if (hasMetaExerciseTarget) {
    score += 36;
    reasons.push('Chứa cụm mục tiêu thao tác làm bài (ô trống / đáp án đúng / chỗ chấm)');
  }

  // 3. Inline checkmark / symbol INSIDE the sentence (e.g. "đánh dấu ✓ vào ô trống", "đánh dấu v vào ô trống")
  const hasInlineMarkDirective =
    /đ[áàảãạa]nh\s+d[ấầẩẫậáàảãạa]u\s*(?:[✓✔☑x×vVyY□☐]|\\\/)?\s*v[àáảãạa]o/iu.test(candidate);
  if (hasInlineMarkDirective) {
    score += 35;
    reasons.push('Chứa dấu ✓/x nội dòng thuộc câu hướng dẫn thao tác');
  }

  // 4. Negative guard: sentence is an everyday action/advice/option statement without exercise target
  //    e.g. "Hãy rửa tay trước khi ăn.", "Hãy giúp đỡ bạn bè.", "Chọn thực phẩm tươi sạch.", "Đó là việc làm đúng."
  if (!matchedExplicit && !hasMetaExerciseTarget && !hasInlineMarkDirective) {
    // Never classify from isolated words like "hãy", "chọn", "đúng", "sai"
    return { isInstruction: false, score: 0, reasons: [], cleanedText: candidate };
  }

  // 5. Layout & position context
  if (context?.hasAlignedOptionCheckbox && !hasInlineMarkDirective && !hasMetaExerciseTarget) {
    // If this line sits directly beside an aligned option-column checkbox AND lacks strong meta-exercise phrasing,
    // treat it as an option (e.g., an option like "☐ Tô màu bức tranh cho đẹp" or "☐ Viết câu trả lời cẩn thận")
    score -= 48;
    reasons.push('Nằm thẳng hàng với cột ô chọn phương án');
  } else if (context?.hasAlignedOptionCheckbox && (hasInlineMarkDirective || hasMetaExerciseTarget)) {
    // Even if OCR/layout falsely attached a checkbox to "Hãy đánh dấu ✓ vào ô trống trước đáp án đúng.",
    // strong meta-exercise phrasing still dominates!
    score -= 10;
  }

  if (context?.previousLineIsStemOrQuestion) {
    score += 12;
    reasons.push('Đứng ngay sau câu dẫn / câu hỏi');
  }

  // Slight bonus if it is near the top of the body block (before options)
  if (
    typeof context?.lineIndexInBody === 'number' &&
    typeof context?.totalBodyLines === 'number' &&
    context.lineIndexInBody <= 2 &&
    context.totalBodyLines >= 3
  ) {
    score += 8;
  }

  // If the line had a leading bullet/checkbox artifact AND is NOT strongly meta-exercise, be conservative
  if (hadNoiseMarker && !hasMetaExerciseTarget && !hasInlineMarkDirective) {
    score -= 25;
  }

  // Very long multi-sentence prose (> 200 chars) is rarely a pure standalone instruction
  if (candidate.length > 200 && !hasMetaExerciseTarget) {
    score -= 30;
  }

  const finalScore = Math.max(0, Math.min(100, score));
  return {
    isInstruction: finalScore >= 65,
    score: finalScore,
    reasons,
    cleanedText: normalizeInstructionCheckmarkGlyph(candidate),
  };
}

/** Convenience boolean check for standalone instruction lines */
export function isInstructionLine(
  rawText: string,
  context?: Parameters<typeof evaluateInstructionLikelihood>[1]
): boolean {
  return evaluateInstructionLikelihood(rawText, context).isInstruction;
}

/**
 * Check whether a detected square/circle box is a genuine OPTION-COLUMN selection marker
 * rather than:
 * - a decorative shape inside an illustration (`imageRegions`),
 * - an inline `□` or boxed `✓` inside an instruction sentence (e.g., `"Hãy đánh dấu ✓ vào ô trống □ trước đáp án đúng."`),
 * - a Math fill-in-the-blank box inside an arithmetic expression (`12 + □ = 20`),
 * - or a table cell box.
 */
export function filterOptionColumnCheckboxes(
  blockLayout: PdfLayoutFeatures | undefined,
  bodyLines: PdfTextLine[],
  instructionLineIndices: Set<number>
): RelativeRegion[] {
  if (!blockLayout || blockLayout.checkboxes.length === 0) return [];
  const outsideImages = filterCheckboxesOutsideIllustrations(
    blockLayout.checkboxes,
    blockLayout.imageRegions
  );
  if (outsideImages.length === 0) return [];

  const filtered = outsideImages.filter((cb) => {
    if (cb.x >= 80) return false; // right-margin ticks / right-side Đ/S columns handled separately
    const cbCy = cb.y + cb.h * 0.5;

    // 1. Exclude boxes sitting directly on an identified instruction line (inline □ or boxed ✓ inside instruction!)
    for (const instrIdx of instructionLineIndices) {
      const instrLine = bodyLines[instrIdx];
      if (!instrLine) continue;
      const lineMidY = instrLine.y + instrLine.h * 0.5;
      if (Math.abs(cbCy - lineMidY) <= Math.max(1.8, instrLine.h * 0.75)) {
        return false;
      }
    }

    // 2. Exclude boxes sitting inline in the middle of a math arithmetic equation (e.g., `12 + □ = 20`)
    for (const line of bodyLines) {
      const lineMidY = line.y + line.h * 0.5;
      if (Math.abs(cbCy - lineMidY) > Math.max(1.6, line.h * 0.7)) continue;
      // Box sits horizontally INSIDE text (there is real text both to its left AND to its right on the same row)
      const hasTextLeft = (line.spans || []).some(
        (s) => s.str.trim().length >= 2 && s.x + s.w <= cb.x + 0.8
      );
      const hasTextRight = (line.spans || []).some(
        (s) => s.str.trim().length >= 1 && s.x >= cb.x + cb.w - 0.8
      );
      if (hasTextLeft && hasTextRight) {
        // Inline math box (e.g. `12 + □ = 20`) or inline instruction box (`vào ô □ trước đáp án`)!
        const isMathRow = /[+\-×÷=<>:]/.test(line.text) || /\d/.test(line.text);
        const isInstrRow = isInstructionLine(line.text);
        if (isMathRow || isInstrRow) {
          return false;
        }
      }
    }

    return true;
  });

  // 3. Column consistency check: when >= 3 boxes exist and all except 1 outlier align cleanly on a vertical X-column
  //    (e.g., 3 option checkboxes at x=10% plus 1 stray mid-line box at x=42% on an upper line), drop the stray outlier!
  if (filtered.length >= 3) {
    const sortedByY = [...filtered].sort((a, b) => a.y - b.y || a.x - b.x);
    // Group by X-alignment (±4.5%)
    const xClusters: RelativeRegion[][] = [];
    for (const cb of sortedByY) {
      const target = xClusters.find((cl) => Math.abs(cl[0].x - cb.x) <= 4.5);
      if (target) target.push(cb);
      else xClusters.push([cb]);
    }
    const primaryCluster = xClusters.sort((a, b) => b.length - a.length)[0];
    // Keep all clusters that have >= 2 aligned boxes (supports both 1-column & 2-column option grids!)
    // and drop a single isolated outlier sitting above the primary column at a distant X (> 14% away)
    if (primaryCluster && primaryCluster.length >= 2) {
      const primaryTopY = Math.min(...primaryCluster.map((c) => c.y));
      const validClusters = xClusters.filter((cl) => {
        if (cl.length >= 2) return true;
        const single = cl[0];
        const farInX = Math.abs(single.x - primaryCluster[0].x) > 14;
        const sitsAboveColumn = single.y < primaryTopY - 1.2;
        return !(farInX && sitsAboveColumn);
      });
      return validClusters.flat().sort((a, b) => (Math.abs(a.y - b.y) <= 2.2 ? a.x - b.x : a.y - b.y));
    }
  }

  return filtered.sort((a, b) => (Math.abs(a.y - b.y) <= 2.2 ? a.x - b.x : a.y - b.y));
}

export interface SeparatedInstructionResult {
  instructionLineIndices: Set<number>;
  primaryInstructionLineIndex: number;
  instructionText: string;
  stemPrefixOnInstructionLine: string;
  instructionRegion?: RelativeRegion;
}

/**
 * Step 6 of the pipeline: Independent Instruction Separation Engine over body lines.
 * - Handles leading OCR bullets/dashes/checkmarks WITHOUT aborting early.
 * - Handles wrapped 2-line instructions (e.g. "Hãy đánh dấu ✓ vào ô trống" + "trước đáp án đúng.").
 * - Handles mid-line inline instructions (e.g. "...quyết định? Hãy đánh dấu ✓ vào ô trống trước đáp án đúng.").
 * - Protects real options that start with "Hãy..." or contain "đúng"/"sai".
 */
export function separateInstructionFromBodyLines(
  bodyLines: PdfTextLine[],
  headText: string,
  blockLayout?: PdfLayoutFeatures
): SeparatedInstructionResult {
  const instructionLineIndices = new Set<number>();
  let primaryInstructionLineIndex = -1;
  let instructionText = '';
  let stemPrefixOnInstructionLine = '';

  const rawCheckboxes = blockLayout
    ? filterCheckboxesOutsideIllustrations(blockLayout.checkboxes, blockLayout.imageRegions).filter(
        (cb) => cb.x < 80
      )
    : [];

  // Identify dominant left option checkbox X column (if >= 2 checkboxes share a vertical column)
  let optionColX: number | null = null;
  if (rawCheckboxes.length >= 2) {
    const clusters: RelativeRegion[][] = [];
    for (const cb of rawCheckboxes) {
      const c = clusters.find((cl) => Math.abs(cl[0].x - cb.x) <= 4.5);
      if (c) c.push(cb);
      else clusters.push([cb]);
    }
    clusters.sort((a, b) => b.length - a.length);
    if (clusters[0].length >= 2) {
      optionColX = clusters[0].reduce((s, c) => s + c.x, 0) / clusters[0].length;
    }
  }

  const hasAlignedCheckbox = (line: PdfTextLine): boolean => {
    if (rawCheckboxes.length === 0) return false;
    const midY = line.y + line.h * 0.5;
    return rawCheckboxes.some((cb) => {
      const yMatch = Math.abs(cb.y + cb.h * 0.5 - midY) <= 1.8;
      if (!yMatch) return false;
      if (optionColX !== null) {
        return Math.abs(cb.x - optionColX) <= 4.5 && cb.x <= line.x + 2.5;
      }
      return cb.x <= line.x + 2.5;
    });
  };

  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i];
    const raw = line.text.trim().normalize('NFC');
    if (!raw) continue;

    // Stop scanning once we hit explicit lettered options (A. B. C. D.)
    if (LETTER_OPTION_MARKER_RE.test(raw)) break;

    const prevLineText = i > 0 ? bodyLines[i - 1].text.trim() : headText.trim();
    const prevIsStemOrQ = /[?.!:”"]\s*$/.test(prevLineText) || i === 0;
    const alignedCb = hasAlignedCheckbox(line);

    // 1. Check full-line instruction (even if OCR prefixed it with a stray bullet/dash/checkmark!)
    const evalRes = evaluateInstructionLikelihood(raw, {
      hasAlignedOptionCheckbox: alignedCb,
      hasExplicitLetterMarker: false,
      lineIndexInBody: i,
      totalBodyLines: bodyLines.length,
      previousLineIsStemOrQuestion: prevIsStemOrQ,
    });

    if (evalRes.isInstruction) {
      primaryInstructionLineIndex = i;
      instructionLineIndices.add(i);
      instructionText = evalRes.cleanedText;

      // Check if instruction wrapped onto the very next line (e.g. "Hãy đánh dấu ✓ vào ô trống" + "trước đáp án đúng.")
      if (i + 1 < bodyLines.length && !/[.?!:]$/.test(instructionText)) {
        const nextLine = bodyLines[i + 1];
        const nextRaw = nextLine.text.trim().normalize('NFC');
        const nextStartsLower =
          /^[a-zàáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/.test(nextRaw);
        const nextHasOptionMarker =
          LETTER_OPTION_MARKER_RE.test(nextRaw) || hasAlignedCheckbox(nextLine);
        if (nextRaw && nextStartsLower && !nextHasOptionMarker && nextRaw.length <= 90) {
          instructionLineIndices.add(i + 1);
          instructionText = normalizeInstructionCheckmarkGlyph(`${instructionText} ${nextRaw}`);
        }
      }
      break;
    }

    // 2. Check mid-line inline instruction after `.`, `?`, `!`, `:`, or `”`
    const { cleaned: stripped } = stripLeadingNoiseMarker(raw);
    const inlineMatch = stripped.match(INLINE_INSTRUCTION_START_RE);
    if (inlineMatch && inlineMatch[1]) {
      const candidateInstr = inlineMatch[1].trim();
      const candidateEval = evaluateInstructionLikelihood(candidateInstr, {
        hasAlignedOptionCheckbox: false,
        lineIndexInBody: i,
        totalBodyLines: bodyLines.length,
        previousLineIsStemOrQuestion: true,
      });
      if (candidateEval.isInstruction) {
        const idxInLine = stripped.lastIndexOf(candidateInstr);
        stemPrefixOnInstructionLine = idxInLine > 0 ? stripped.slice(0, idxInLine).trim() : '';
        primaryInstructionLineIndex = i;
        instructionLineIndices.add(i);
        instructionText = candidateEval.cleanedText;

        // Also absorb wrapped tail of inline instruction if incomplete
        if (i + 1 < bodyLines.length && !/[.?!:]$/.test(instructionText)) {
          const nextLine = bodyLines[i + 1];
          const nextRaw = nextLine.text.trim().normalize('NFC');
          const nextStartsLower =
            /^[a-zàáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/.test(nextRaw);
          if (nextRaw && nextStartsLower && !hasAlignedCheckbox(nextLine) && nextRaw.length <= 90) {
            instructionLineIndices.add(i + 1);
            instructionText = normalizeInstructionCheckmarkGlyph(`${instructionText} ${nextRaw}`);
          }
        }
        break;
      }
    }
  }

  let instructionRegion: RelativeRegion | undefined;
  if (instructionLineIndices.size > 0) {
    const instrObjs = Array.from(instructionLineIndices)
      .map((idx) => bodyLines[idx])
      .filter((l): l is PdfTextLine => Boolean(l));
    if (instrObjs.length > 0) {
      const minX = Math.max(0, Math.min(...instrObjs.map((l) => l.x)));
      const minY = Math.max(0, Math.min(...instrObjs.map((l) => l.y)));
      const maxX = Math.min(100, Math.max(...instrObjs.map((l) => l.x + l.w)));
      const maxY = Math.min(100, Math.max(...instrObjs.map((l) => l.y + l.h)));
      instructionRegion = {
        x: Math.round(minX * 10) / 10,
        y: Math.round(minY * 10) / 10,
        w: Math.round(Math.max(4, maxX - minX) * 10) / 10,
        h: Math.round(Math.max(2, maxY - minY) * 10) / 10,
      };
    }
  }

  return {
    instructionLineIndices,
    primaryInstructionLineIndex,
    instructionText,
    stemPrefixOnInstructionLine,
    instructionRegion,
  };
}

export interface OptionReconciliationResult {
  options: ChoiceOption[];
  recoveredInstruction?: string;
  recoveredStemFragments: string[];
  actionsTaken: string[];
  unresolvedMismatch: boolean;
  mismatchReason?: string;
}

const TABLE_HEADER_LIKE_RE =
  /^(?:(?:stt|tt)\s*\|?\s*)?(?:phát biểu|nội dung|câu|ý kiến|cột\s*[ab12]|column\s*[ab12]|đúng|sai|đ\s*\|\s*s|đúng\s*\|\s*sai)$/iu;

function normalizeCompare(s: string): string {
  return s.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().normalize('NFC');
}

function regionsOverlapSignificantly(a?: RelativeRegion, b?: RelativeRegion): boolean {
  if (!a || !b) return false;
  const ix0 = Math.max(a.x, b.x);
  const iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.w, b.x + b.w);
  const iy1 = Math.min(a.y + a.h, b.y + b.h);
  if (ix1 <= ix0 || iy1 <= iy0) return false;
  const inter = (ix1 - ix0) * (iy1 - iy0);
  const minArea = Math.max(0.01, Math.min(a.w * a.h, b.w * b.h));
  return inter / minArea >= 0.55;
}

/**
 * Section 7 & 8: Cross-Validation Reconciler for extracted choice options.
 * Checks EVERY extracted option against:
 * 1. Instruction leakage (moves instruction to `recoveredInstruction` instead of silently deleting!)
 * 2. Overlapping source region with the instruction region
 * 3. Trailing stem fragment leakage (starts lowercase + ends with `?`)
 * 4. Table header leakage
 * 5. Exact duplicate option text
 * 6. Broken multi-line option split (when count exceeds detected option checkboxes and a line lacks its own checkbox)
 *
 * STRICT RULE: NEVER blindly deletes option #1 just to force the count to match checkboxes!
 * If a mismatch still remains after verified structural reconciliation, flags `unresolvedMismatch = true`
 * for teacher verification.
 */
export function reconcileOptionsWithCrossValidation(params: {
  options: ChoiceOption[];
  instructionPrompt?: string;
  instructionRegion?: RelativeRegion;
  optionCheckboxes: RelativeRegion[];
}): OptionReconciliationResult {
  const { options, instructionPrompt, instructionRegion, optionCheckboxes } = params;
  const actionsTaken: string[] = [];
  const recoveredStemFragments: string[] = [];
  let recoveredInstruction: string | undefined;

  const expectedCount = optionCheckboxes.length >= 2 && optionCheckboxes.length <= 8 ? optionCheckboxes.length : 0;
  const instrNorm = instructionPrompt ? normalizeCompare(instructionPrompt) : '';

  const hasMatchingCheckboxForRegion = (reg?: RelativeRegion): boolean => {
    if (!reg || optionCheckboxes.length === 0) return false;
    const midY = reg.y + reg.h * 0.5;
    return optionCheckboxes.some(
      (cb) => Math.abs(cb.y + cb.h * 0.5 - midY) <= Math.max(2.0, reg.h * 0.65)
    );
  };

  const kept: ChoiceOption[] = [];
  const seenText = new Set<string>();

  for (let i = 0; i < options.length; i++) {
    const opt = options[i];
    const trimmed = (opt.text || '').trim().normalize('NFC');
    const norm = normalizeCompare(trimmed);

    // Keep image-only options untouched
    if (!trimmed && opt.imageDataUrl) {
      kept.push(opt);
      continue;
    }
    if (!trimmed) continue;

    // 1. Exact text or region overlap with already-extracted instruction (Section 8: never classify same region as both!)
    if (
      (instrNorm && norm === instrNorm) ||
      regionsOverlapSignificantly(opt.region, instructionRegion)
    ) {
      actionsTaken.push(`Loại dòng trùng vùng yêu cầu làm bài khỏi phương án ("${trimmed.slice(0, 42)}")`);
      continue;
    }

    // 2. Instruction leaked into options list (e.g. OCR-noised "Hãy đánh dấu ✓ vào ô trống trước đáp án đúng.")
    const hasCb = hasMatchingCheckboxForRegion(opt.region);
    const instrEval = evaluateInstructionLikelihood(trimmed, {
      hasAlignedOptionCheckbox: hasCb,
      hasExplicitLetterMarker: false,
      lineIndexInBody: i,
      totalBodyLines: options.length,
      previousLineIsStemOrQuestion: i === 0,
    });
    if (instrEval.isInstruction) {
      if (!instructionPrompt && !recoveredInstruction) {
        recoveredInstruction = instrEval.cleanedText;
      }
      actionsTaken.push(`Chuyển câu yêu cầu làm bài về đúng trường hướng dẫn ("${instrEval.cleanedText.slice(0, 46)}")`);
      continue;
    }

    // 3. Trailing stem fragment leaked into options (starts lowercase AND ends with `?`)
    const startsLower =
      /^[a-zàáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/.test(trimmed);
    if (startsLower && trimmed.endsWith('?') && !hasCb) {
      recoveredStemFragments.push(trimmed);
      actionsTaken.push(`Trả mảnh cuối câu dẫn về nội dung câu hỏi ("${trimmed.slice(0, 42)}")`);
      continue;
    }

    // 4. Table header leaked into options
    if (TABLE_HEADER_LIKE_RE.test(trimmed)) {
      actionsTaken.push(`Loại tiêu đề bảng khỏi danh sách phương án ("${trimmed}")`);
      continue;
    }

    // 5. Exact duplicate option text
    if (seenText.has(norm)) {
      actionsTaken.push(`Gộp bỏ phương án trùng lặp ("${trimmed.slice(0, 36)}")`);
      continue;
    }

    // 6. Broken multi-line option split (only when we have MORE options than checkboxes,
    //    this candidate has NO checkbox of its own, starts lowercase, and continues the previous option)
    const prev = kept[kept.length - 1];
    if (
      prev &&
      expectedCount >= 2 &&
      options.length > expectedCount &&
      !hasCb &&
      startsLower &&
      !/[.?!]$/.test(prev.text.trim())
    ) {
      const mergedText = `${prev.text.trim()} ${trimmed}`.replace(/\s+/g, ' ').trim();
      prev.text = mergedText;
      if (prev.region && opt.region) {
        const minX = Math.min(prev.region.x, opt.region.x);
        const minY = Math.min(prev.region.y, opt.region.y);
        const maxX = Math.max(prev.region.x + prev.region.w, opt.region.x + opt.region.w);
        const maxY = Math.max(prev.region.y + prev.region.h, opt.region.y + opt.region.h);
        prev.region = {
          x: Math.round(minX * 10) / 10,
          y: Math.round(minY * 10) / 10,
          w: Math.round((maxX - minX) * 10) / 10,
          h: Math.round((maxY - minY) * 10) / 10,
        };
      }
      seenText.add(normalizeCompare(mergedText));
      actionsTaken.push(`Ghép dòng gãy vào phương án trước ("${trimmed.slice(0, 36)}")`);
      continue;
    }

    seenText.add(norm);
    kept.push(opt);
  }

  // Re-label cleanly (A, B, C...) while preserving stable `opt.id` & `opt.region`
  const relabeled: ChoiceOption[] = kept.map((o, idx) => ({
    ...o,
    label: String.fromCharCode(65 + idx),
  }));

  let unresolvedMismatch = false;
  let mismatchReason: string | undefined;
  if (expectedCount >= 2 && relabeled.length !== expectedCount) {
    unresolvedMismatch = true;
    mismatchReason =
      relabeled.length > expectedCount
        ? `PDF có ${expectedCount} ô lựa chọn nhưng vẫn còn ${relabeled.length} phương án sau kiểm tra chéo — cần giáo viên kiểm tra.`
        : `PDF có ${expectedCount} ô lựa chọn nhưng mới tách được ${relabeled.length} phương án — cần giáo viên kiểm tra.`;
  }

  return {
    options: relabeled,
    recoveredInstruction,
    recoveredStemFragments,
    actionsTaken,
    unresolvedMismatch,
    mismatchReason,
  };
}
