import type { InteractionType } from '../types/edu';

export const ELEMENTARY_GRADES = [1, 2, 3, 4, 5] as const;
export type ElementaryGrade = (typeof ELEMENTARY_GRADES)[number];

export interface SubjectDefinition {
  name: string;
  /** Grades where this subject is part of the main GDPT 2018 curriculum */
  coreGrades: readonly number[];
  /** Grades where this subject may be taught as an elective / optional activity */
  optionalGrades?: readonly number[];
  category: 'compulsory' | 'elective' | 'other';
}

/**
 * Danh mục môn học và hoạt động giáo dục Tiểu học lớp 1–5 theo Chương trình GDPT 2018.
 */
export const GDPT_2018_SUBJECTS: readonly SubjectDefinition[] = [
  { name: 'Toán', coreGrades: [1, 2, 3, 4, 5], category: 'compulsory' },
  { name: 'Tiếng Việt', coreGrades: [1, 2, 3, 4, 5], category: 'compulsory' },
  {
    name: 'Tiếng Anh',
    coreGrades: [3, 4, 5],
    optionalGrades: [1, 2],
    category: 'compulsory',
  },
  { name: 'Đạo đức', coreGrades: [1, 2, 3, 4, 5], category: 'compulsory' },
  { name: 'Tự nhiên và Xã hội', coreGrades: [1, 2, 3], category: 'compulsory' },
  { name: 'Khoa học', coreGrades: [4, 5], category: 'compulsory' },
  { name: 'Lịch sử và Địa lí', coreGrades: [4, 5], category: 'compulsory' },
  { name: 'Tin học', coreGrades: [3, 4, 5], optionalGrades: [1, 2], category: 'compulsory' },
  { name: 'Công nghệ', coreGrades: [3, 4, 5], category: 'compulsory' },
  { name: 'Âm nhạc', coreGrades: [1, 2, 3, 4, 5], category: 'compulsory' },
  { name: 'Mĩ thuật', coreGrades: [1, 2, 3, 4, 5], category: 'compulsory' },
  { name: 'Giáo dục thể chất', coreGrades: [1, 2, 3, 4, 5], category: 'compulsory' },
  { name: 'Hoạt động trải nghiệm', coreGrades: [1, 2, 3, 4, 5], category: 'compulsory' },
  {
    name: 'Ngoại ngữ khác',
    coreGrades: [],
    optionalGrades: [1, 2, 3, 4, 5],
    category: 'elective',
  },
  {
    name: 'Tiếng dân tộc thiểu số',
    coreGrades: [],
    optionalGrades: [1, 2, 3, 4, 5],
    category: 'elective',
  },
  {
    name: 'Nội dung khác',
    coreGrades: [],
    optionalGrades: [1, 2, 3, 4, 5],
    category: 'other',
  },
];

export const ALL_SUBJECT_NAMES: string[] = GDPT_2018_SUBJECTS.map((s) => s.name);

export const DEFAULT_UNSELECTED_SUBJECT = '';

export function getSubjectsForGrade(grade: number): {
  core: SubjectDefinition[];
  optional: SubjectDefinition[];
  all: SubjectDefinition[];
} {
  const g = Math.min(5, Math.max(1, Math.round(grade || 1)));
  const core = GDPT_2018_SUBJECTS.filter((s) => s.coreGrades.includes(g));
  const optional = GDPT_2018_SUBJECTS.filter(
    (s) => !s.coreGrades.includes(g) && (s.optionalGrades?.includes(g) || s.category !== 'compulsory')
  );
  return {
    core,
    optional,
    all: [...core, ...optional],
  };
}

export function formatSubjectDisplay(subject: string | undefined): string {
  const trimmed = (subject || '').trim();
  return trimmed || 'Chưa chọn môn';
}

export interface InteractionShowcaseItem {
  type: InteractionType;
  subjectExamples: string;
  classroomUse: string;
}

/**
 * Minh họa 18 dạng tương tác áp dụng cho toàn bộ môn học Tiểu học lớp 1–5.
 */
export const INTERACTION_SHOWCASE_ITEMS: InteractionShowcaseItem[] = [
  {
    type: 'single_choice',
    subjectExamples: 'Toán, Tiếng Việt, Tiếng Anh, Khoa học, Lịch sử & Địa lí',
    classroomUse: 'Khoanh tròn chữ cái A/B/C/D hoặc chọn một đáp án đúng nhất.',
  },
  {
    type: 'multiple_choice',
    subjectExamples: 'Đạo đức, Tự nhiên & Xã hội, Khoa học, Tin học',
    classroomUse: 'Đánh dấu nhiều ý đúng, chọn các hành vi nên làm hoặc nhiều đặc điểm.',
  },
  {
    type: 'true_false',
    subjectExamples: 'Toán, Tiếng Việt, Khoa học, Lịch sử & Địa lí, Tiếng Anh',
    classroomUse: 'Đánh giá Đúng (Đ) hoặc Sai (S) cho từng nhận định hoặc câu đọc hiểu.',
  },
  {
    type: 'matching',
    subjectExamples: 'Toán (phép tính–kết quả), Tiếng Việt (từ–nghĩa), Tiếng Anh, Lịch sử',
    classroomUse: 'Nối hai cột bằng đường nối trực quan, chạm hoặc nhấp để ghép cặp.',
  },
  {
    type: 'image_text_match',
    subjectExamples: 'Tiếng Anh, Tự nhiên & Xã hội, Khoa học, Công nghệ, Âm nhạc',
    classroomUse: 'Ghép hình minh họa với tên gọi, từ vựng hoặc mô tả tương ứng.',
  },
  {
    type: 'drag_drop',
    subjectExamples: 'Tiếng Việt, Tiếng Anh, Khoa học, Lịch sử & Địa lí',
    classroomUse: 'Kéo thả thẻ từ hoặc hình vào đúng vị trí trong câu hoặc sơ đồ.',
  },
  {
    type: 'fill_blank',
    subjectExamples: 'Toán (điền dấu >, <, =), Tiếng Việt (điền vần/chữ), Tiếng Anh',
    classroomUse: 'Điền chữ cái, vần, từ vựng, số hoặc đơn vị đo vào chỗ chấm.',
  },
  {
    type: 'order_words',
    subjectExamples: 'Tiếng Việt, Tiếng Anh',
    classroomUse: 'Sắp xếp các thẻ từ xáo trộn thành câu hoàn chỉnh đúng ngữ pháp.',
  },
  {
    type: 'order_images',
    subjectExamples: 'Lịch sử & Địa lí, Khoa học, Công nghệ, Hoạt động trải nghiệm',
    classroomUse: 'Sắp xếp tranh minh họa, mốc sự kiện hoặc các bước quy trình đúng thứ tự.',
  },
  {
    type: 'math_fill',
    subjectExamples: 'Toán lớp 1–5',
    classroomUse: 'Điền chữ số còn thiếu trong phép cộng, trừ, nhân, chia và tìm x.',
  },
  {
    type: 'short_answer',
    subjectExamples: 'Toán (bài toán lời văn), Tiếng Việt, Khoa học, Lịch sử & Địa lí',
    classroomUse: 'Nhập đáp số ngắn gọn, tên địa danh, nhân vật hoặc câu trả lời ngắn.',
  },
  {
    type: 'essay',
    subjectExamples: 'Tiếng Việt (viết đoạn văn), Đạo đức, Hoạt động trải nghiệm',
    classroomUse: 'Viết câu, đoạn văn, giải thích tình huống để giáo viên chấm và nhận xét.',
  },
  {
    type: 'circle_target',
    subjectExamples: 'Toán (hình học), Tiếng Việt lớp 1, Tự nhiên & Xã hội, Tiếng Anh',
    classroomUse: 'Khoanh tròn trực tiếp lên đối tượng, hình khối hoặc chi tiết trên hình.',
  },
  {
    type: 'coloring',
    subjectExamples: 'Mĩ thuật, Toán (tô phân số), Tự nhiên & Xã hội, Âm nhạc',
    classroomUse: 'Chọn màu và tô trực tiếp lên hình vẽ, phần phân số hoặc biểu tượng.',
  },
  {
    type: 'image_marker',
    subjectExamples: 'Khoa học (bộ phận cơ thể/cây), Lịch sử & Địa lí (lược đồ/bản đồ)',
    classroomUse: 'Đặt dấu hoặc gắn nhãn trực tiếp lên các vị trí trên hình ảnh, lược đồ.',
  },
  {
    type: 'draw_write',
    subjectExamples: 'Toán (vẽ hình), Mĩ thuật, Tiếng Việt (tập viết), Tin học (sơ đồ)',
    classroomUse: 'Dùng bút vẽ hoặc viết tay trực tiếp trên khung tương tác.',
  },
  {
    type: 'table_complete',
    subjectExamples: 'Toán (thống kê), Lịch sử & Địa lí, Khoa học, Công nghệ',
    classroomUse: 'Điền số liệu, mốc thời gian hoặc thông tin còn thiếu vào các ô trong bảng.',
  },
  {
    type: 'classify',
    subjectExamples: 'Tiếng Việt (từ loại), Tự nhiên & Xã hội, Khoa học, Đạo đức',
    classroomUse: 'Kéo các đối tượng vào đúng nhóm phân loại theo tiêu chí bài học.',
  },
];
