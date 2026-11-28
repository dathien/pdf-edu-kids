export type UserRole = 'home' | 'teacher' | 'student' | 'parent';

export type InteractionType =
  | 'single_choice'       // 1. Trắc nghiệm một đáp án
  | 'multiple_choice'     // 2. Trắc nghiệm nhiều đáp án
  | 'true_false'          // 3. Đúng/Sai
  | 'matching'            // 4. Nối hai cột
  | 'image_text_match'    // 5. Ghép hình với chữ
  | 'drag_drop'           // 6. Kéo thả từ hoặc hình
  | 'fill_blank'          // 7. Điền chữ, từ, số
  | 'order_words'         // 8. Sắp xếp từ thành câu
  | 'order_images'        // 9. Sắp xếp tranh
  | 'math_fill'           // 10. Điền số vào phép tính
  | 'short_answer'        // 11. Trả lời ngắn
  | 'essay'               // 12. Tự luận
  | 'circle_target'       // 13. Khoanh tròn
  | 'coloring'            // 14. Tô màu
  | 'image_marker'        // 15. Đánh dấu vào hình
  | 'draw_write'          // 16. Viết hoặc vẽ
  | 'table_complete'      // 17. Hoàn thành bảng
  | 'classify';           // 18. Phân loại đối tượng

export const INTERACTION_META: Record<
  InteractionType,
  {
    code: number;
    label: string;
    shortLabel: string;
    instruction: string;
    autoGradable: boolean;
  }
> = {
  single_choice: {
    code: 1,
    label: 'Trắc nghiệm một đáp án',
    shortLabel: 'Chọn 1 đáp án',
    instruction: 'Chọn một đáp án đúng nhất.',
    autoGradable: true,
  },
  multiple_choice: {
    code: 2,
    label: 'Trắc nghiệm nhiều đáp án',
    shortLabel: 'Chọn nhiều đáp án',
    instruction: 'Chọn tất cả các đáp án đúng.',
    autoGradable: true,
  },
  true_false: {
    code: 3,
    label: 'Đúng / Sai',
    shortLabel: 'Đúng / Sai',
    instruction: 'Chọn Đúng (Đ) hoặc Sai (S) cho từng phát biểu.',
    autoGradable: true,
  },
  matching: {
    code: 4,
    label: 'Nối hai cột',
    shortLabel: 'Nối 2 cột',
    instruction: 'Nhấn một mục ở cột trái rồi nhấn mục tương ứng ở cột phải để nối.',
    autoGradable: true,
  },
  image_text_match: {
    code: 5,
    label: 'Ghép hình với chữ',
    shortLabel: 'Ghép hình - chữ',
    instruction: 'Nối mỗi hình minh họa với mô tả chữ phù hợp.',
    autoGradable: true,
  },
  drag_drop: {
    code: 6,
    label: 'Kéo thả từ hoặc hình',
    shortLabel: 'Kéo thả',
    instruction: 'Kéo thẻ từ hoặc hình vào đúng ô đích (hoặc nhấn để chọn).',
    autoGradable: true,
  },
  fill_blank: {
    code: 7,
    label: 'Điền chữ, từ, số',
    shortLabel: 'Điền khuyết',
    instruction: 'Điền chữ, từ hoặc số thích hợp vào chỗ trống.',
    autoGradable: true,
  },
  order_words: {
    code: 8,
    label: 'Sắp xếp từ thành câu',
    shortLabel: 'Sắp xếp từ',
    instruction: 'Kéo thả các thẻ từ theo đúng thứ tự để tạo thành câu hoàn chỉnh.',
    autoGradable: true,
  },
  order_images: {
    code: 9,
    label: 'Sắp xếp tranh',
    shortLabel: 'Sắp xếp tranh',
    instruction: 'Kéo thả các tranh/bước theo đúng thứ tự thực hiện.',
    autoGradable: true,
  },
  math_fill: {
    code: 10,
    label: 'Điền số vào phép tính',
    shortLabel: 'Phép tính',
    instruction: 'Điền các chữ số còn thiếu vào ô trống của phép tính.',
    autoGradable: true,
  },
  short_answer: {
    code: 11,
    label: 'Trả lời ngắn',
    shortLabel: 'Trả lời ngắn',
    instruction: 'Nhập câu trả lời ngắn gọn của em.',
    autoGradable: true,
  },
  essay: {
    code: 12,
    label: 'Tự luận',
    shortLabel: 'Tự luận',
    instruction: 'Viết câu trả lời đầy đủ theo suy nghĩ của em.',
    autoGradable: false,
  },
  circle_target: {
    code: 13,
    label: 'Khoanh tròn',
    shortLabel: 'Khoanh tròn',
    instruction: 'Nhấn hoặc khoanh tròn trực tiếp vào đối tượng cần chọn.',
    autoGradable: false,
  },
  coloring: {
    code: 14,
    label: 'Tô màu',
    shortLabel: 'Tô màu',
    instruction: 'Chọn màu sắc và tô lên vùng bài tập.',
    autoGradable: false,
  },
  image_marker: {
    code: 15,
    label: 'Đánh dấu vào hình',
    shortLabel: 'Đánh dấu hình',
    instruction: 'Nhấn trực tiếp lên hình để đặt dấu hoặc gắn nhãn.',
    autoGradable: false,
  },
  draw_write: {
    code: 16,
    label: 'Viết hoặc vẽ',
    shortLabel: 'Viết / Vẽ',
    instruction: 'Dùng bút vẽ hoặc viết trực tiếp vào khung bên dưới.',
    autoGradable: false,
  },
  table_complete: {
    code: 17,
    label: 'Hoàn thành bảng',
    shortLabel: 'Hoàn thành bảng',
    instruction: 'Điền thông tin phù hợp vào các ô trống trong bảng.',
    autoGradable: true,
  },
  classify: {
    code: 18,
    label: 'Phân loại đối tượng',
    shortLabel: 'Phân loại',
    instruction: 'Kéo từng thẻ đối tượng vào đúng nhóm phân loại.',
    autoGradable: true,
  },
};

export const ALL_INTERACTION_TYPES = Object.keys(INTERACTION_META) as InteractionType[];

export type DetectionStatus = 'detected' | 'needs_review' | 'unrecognized';

/** Relative percentage coordinates (0..100) on the PDF page so zoom stays exact */
export interface RelativeRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  markerKind?: 'checkbox' | 'radio';
}

export type GradingMode = 'auto' | 'manual' | 'hybrid';

export interface ChoiceOption {
  id: string;
  label: string;
  text: string;
  textHtml?: string;
  imageDataUrl?: string;
  region?: RelativeRegion;
}

export interface TrueFalseStatement {
  id: string;
  text: string;
  correct?: boolean;
  region?: RelativeRegion;
}

export interface MatchPairItem {
  id: string;
  text: string;
  imageDataUrl?: string;
  iconHint?: string;
}

export interface DragSlot {
  id: string;
  label: string;
  correctTokenId?: string;
}

export interface DragToken {
  id: string;
  text: string;
  imageDataUrl?: string;
}

export interface MathCell {
  id: string;
  prefix?: string;
  operator?: string;
  isBlank: boolean;
  value?: string; // fixed value if not blank, or expected answer if blank
}

export interface TableConfig {
  headers: string[];
  rows: {
    id: string;
    cells: {
      colIndex: number;
      fixedText?: string;
      isEditable: boolean;
      expectedAnswer?: string;
    }[];
  }[];
}

export interface ClassifyConfig {
  groups: { id: string; title: string }[];
  items: { id: string; text: string; correctGroupId?: string }[];
}

export interface InteractionConfig {
  options?: ChoiceOption[];
  correctOptionIds?: string[]; // single_choice (len 1) or multiple_choice
  statements?: TrueFalseStatement[]; // true_false
  leftItems?: MatchPairItem[]; // matching, image_text_match
  rightItems?: MatchPairItem[];
  correctMatches?: Record<string, string>; // leftId -> rightId
  dragSlots?: DragSlot[]; // drag_drop
  dragTokens?: DragToken[];
  blanks?: { id: string; prompt: string; acceptedAnswers: string[] }[]; // fill_blank
  orderItems?: { id: string; text: string; imageDataUrl?: string }[]; // order_words, order_images
  correctOrderIds?: string[];
  mathRows?: MathCell[][]; // math_fill
  acceptedShortAnswers?: string[]; // short_answer
  sampleRubric?: string; // essay, draw_write, coloring, circle_target, image_marker
  backgroundImageDataUrl?: string; // optional cropped PDF image for coloring / circle_target / image_marker
  markerLabels?: string[]; // image_marker
  table?: TableConfig; // table_complete
  classify?: ClassifyConfig; // classify
}

export interface SubQuestion {
  id: string;
  label: string; // e.g., "a)", "b)", "c)", "1)"
  prompt: string;
  promptHtml?: string;
  contextText?: string;
  instructionPrompt?: string;
  interactionType: InteractionType;
  region: RelativeRegion;
  config: InteractionConfig;
  points: number;
  answerConfirmed: boolean;
  gradingMode?: GradingMode;
  gradingGuide?: string;
  sampleComment?: string;
  teacherVerifiedText?: boolean;
  detectionStatus: DetectionStatus;
  needsTypeConfirmation?: boolean;
  suggestedInteractionTypes?: InteractionType[];
  suspiciousWords?: string[];
  integrityIssues?: string[];
  confidence: number;
  audioDataUrl?: string;
  audioFileName?: string;
  notes?: string;
}

export type RecognitionMode = 'auto' | 'pdf_text' | 'ocr_all';
export type EvaluationMode = 'score' | 'comment';

export interface QuestionSnapshot {
  prompt: string;
  promptHtml?: string;
  contextText?: string;
  instructionPrompt?: string;
  interactionType: InteractionType;
  config: InteractionConfig;
  subQuestions: SubQuestion[];
  textSource?: 'pdf_text' | 'ocr' | 'teacher';
  savedAt: string;
}

export interface SourceRecognitionLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SourceRecognitionData {
  rawLines: SourceRecognitionLine[];
  stemRegion?: RelativeRegion;
  instructionRegion?: RelativeRegion;
  optionRegions?: RelativeRegion[];
  extractedContext?: string;
  extractedStem: string;
  extractedInstruction?: string;
  extractedOptions?: { label: string; text: string; region?: RelativeRegion }[];
  extractedStatements?: { text: string; region?: RelativeRegion }[];
  layoutCheckboxCount?: number;
  parserVersion?: string;
}

export interface Question {
  id: string;
  lessonTitle: string;
  pageNumber: number;
  questionNumber: string; // e.g., "Câu 1", "Câu 9", "Bài 2"
  prompt: string;
  promptHtml?: string;
  contextText?: string;
  instructionPrompt?: string;
  interactionType: InteractionType;
  subQuestions: SubQuestion[]; // If non-empty, renders independent regions & interactions per sub-question
  region: RelativeRegion;
  config: InteractionConfig;
  points: number;
  evaluationMode?: EvaluationMode;
  answerConfirmed: boolean;
  gradingMode?: GradingMode;
  gradingGuide?: string;
  sampleComment?: string;
  teacherVerifiedText?: boolean;
  textSource?: 'pdf_text' | 'ocr' | 'teacher';
  detectionStatus: DetectionStatus;
  needsTypeConfirmation?: boolean;
  suggestedInteractionTypes?: InteractionType[];
  detectionEvidence?: string[];
  confidence: number;
  hasGarbledVietnamese?: boolean;
  garbledSample?: string;
  suspiciousWords?: string[];
  integrityIssues?: string[];
  isScannedPage?: boolean;
  sourceImageDataUrl?: string;
  ocrConfidence?: number;
  ocrAutoApplied?: boolean;
  continuationPages?: { pageNumber: number; region: RelativeRegion }[];
  previousSnapshot?: QuestionSnapshot;
  sourceRecognition?: SourceRecognitionData;
  audioDataUrl?: string;
  audioFileName?: string;
  tested?: boolean;
  notes?: string;
}

export interface InventoryRow {
  questionId: string;
  lessonTitle: string;
  pageNumber: number;
  questionNumber: string;
  subQuestionCount: number;
  interactionType: InteractionType;
  detectionStatus: DetectionStatus;
  interactionReady: boolean;
  tested: boolean;
}

export interface PageAnalysisStatus {
  pageNumber: number;
  status: 'questions_found' | 'no_questions' | 'scanned_image';
  questionCount: number;
  message: string;
  hasGarbledVietnamese?: boolean;
  recognitionSource?: 'pdf_text' | 'ocr' | 'hybrid';
  ocrConfidence?: number;
}

export interface WorksheetQualityIssue {
  id: string;
  severity: 'error' | 'warning';
  questionId?: string;
  questionNumber?: string;
  message: string;
}

export interface Worksheet {
  id: string;
  pdfId: string;
  pdfName: string;
  pdfSize: number;
  totalPages: number;
  title: string;
  grade: number; // 1..5
  subject: string;
  topic?: string;
  selectedPages: number[];
  questions: Question[];
  pageStatuses?: PageAnalysisStatus[];
  isDraft: boolean;
  isVbtTinHoc3?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Answer data stored per questionId or subQuestionId */
export interface QuestionAnswer {
  selectedOptionIds?: string[]; // single_choice, multiple_choice
  trueFalseMap?: Record<string, boolean | null>; // true_false
  matches?: Record<string, string>; // matching, image_text_match (leftId -> rightId)
  dragAssignments?: Record<string, string>; // drag_drop (slotId -> tokenId)
  blankValues?: Record<string, string>; // fill_blank (blankId -> text)
  orderedIds?: string[]; // order_words, order_images
  mathValues?: Record<string, string>; // math_fill (cellId -> value)
  textValue?: string; // short_answer, essay
  circles?: { id: string; x: number; y: number; r: number }[]; // circle_target (0..100%)
  markers?: { id: string; x: number; y: number; label: string }[]; // image_marker (0..100%)
  canvasDataUrl?: string; // coloring, draw_write
  tableValues?: Record<string, string>; // table_complete (`${rowId}_${colIndex}` -> text)
  classifyMap?: Record<string, string>; // classify (itemId -> groupId)
}

export type AnswerMap = Record<string, QuestionAnswer>; // key = question.id OR subQuestion.id

export type SubmissionStatus =
  | 'not_started'   // Chưa làm
  | 'in_progress'   // Đang làm
  | 'queued'        // Chờ gửi (offline)
  | 'submitted'     // Đã nộp
  | 'waiting_grade' // Chờ chấm
  | 'graded';       // Đã chấm

export const SUBMISSION_STATUS_LABEL: Record<SubmissionStatus, string> = {
  not_started: 'Chưa làm',
  in_progress: 'Đang làm',
  queued: 'Chờ gửi',
  submitted: 'Đã nộp',
  waiting_grade: 'Chờ chấm',
  graded: 'Đã chấm',
};

export interface ItemGrade {
  itemId: string;
  score: number | null;
  maxScore: number;
  autoGraded: boolean;
  isCorrect?: boolean;
  needsManualReview: boolean;
  comment?: string;
}

export interface SubmissionRecord {
  id: string;
  clientSubmissionId: string;
  assignmentId: string;
  worksheetId: string;
  studentId: string;
  studentName?: string;
  classId: string;
  className?: string;
  answers: AnswerMap;
  status: SubmissionStatus;
  itemGrades: Record<string, ItemGrade>;
  autoScore: number;
  maxScore: number;
  finalScore: number | null;
  teacherComment: string;
  published: boolean;
  submittedAt: string | null;
  gradedAt: string | null;
  updatedAt: string;
}

export interface Classroom {
  id: string;
  name: string;
  grade: number;
  code: string;
  createdAt: string;
  students: StudentItem[];
}

export interface StudentItem {
  id: string;
  classId: string;
  name: string;
  createdAt: string;
  /** Only returned transiently when newly created or PIN reset */
  freshPin?: string;
}

export interface Assignment {
  id: string;
  worksheetId: string;
  worksheetTitle?: string;
  pdfId?: string;
  classId: string;
  className?: string;
  targetStudentIds: string[] | null; // null = whole class
  title: string;
  dueDate: string | null;
  createdAt: string;
  /** Frozen immutable worksheet snapshot captured when teacher assigned the task */
  snapshotWorksheet?: Worksheet | null;
}

export interface StudentSession {
  token: string;
  studentId: string;
  studentName: string;
  classId: string;
  className: string;
  classCode: string;
}
