import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { Question, Worksheet } from '../types/edu';

/**
 * Generates a real multi-page PDF binary (using pdf-lib + canvas-rendered crisp Vietnamese text)
 * clearly labeled as a test/demo worksheet covering all 18 interaction types + multi-part questions,
 * so teachers/students can verify real PDF loading, parsing, interaction, grading, and export immediately.
 */
async function renderWorksheetPagePng(
  pageTitle: string,
  subtitle: string,
  sections: { heading: string; lines: string[]; visualBox?: string }[],
  pageNum: number
): Promise<Uint8Array> {
  const w = 1190;
  const h = 1684;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  // Subtle top bar
  ctx.fillStyle = '#EFF6FF';
  ctx.fillRect(0, 0, w, 130);
  ctx.fillStyle = '#1D4ED8';
  ctx.fillRect(0, 126, w, 4);

  ctx.fillStyle = '#1E3A8A';
  ctx.font = '700 34px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(pageTitle, 70, 62);

  ctx.fillStyle = '#475569';
  ctx.font = '500 22px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText(subtitle, 70, 102);

  let y = 185;
  for (const sec of sections) {
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 26px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(sec.heading, 70, y);
    y += 38;

    ctx.fillStyle = '#334155';
    ctx.font = '400 23px "Be Vietnam Pro", system-ui, sans-serif';
    for (const line of sec.lines) {
      ctx.fillText(line, 90, y);
      y += 34;
    }

    if (sec.visualBox) {
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(90, y + 6, w - 180, 120);
      ctx.setLineDash([]);
      ctx.fillStyle = '#64748B';
      ctx.font = 'italic 20px "Be Vietnam Pro", system-ui, sans-serif';
      ctx.fillText(sec.visualBox, 115, y + 72);
      y += 148;
    } else {
      y += 26;
    }
  }

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 20px "Be Vietnam Pro", system-ui, sans-serif';
  ctx.fillText(`Tài liệu mẫu kiểm thử hệ thống PDF EDU KIDS — Trang ${pageNum}`, 70, h - 45);

  const dataUrl = canvas.toDataURL('image/png');
  const res = await fetch(dataUrl);
  return new Uint8Array(await res.arrayBuffer());
}

export async function generateInteractiveTestPdfAndWorksheet(): Promise<{
  pdfBytes: ArrayBuffer;
  worksheet: Worksheet;
}> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const pageSpecs = [
    {
      title: 'PHIẾU MẪU KHÁM PHÁ 18 DẠNG TƯƠNG TÁC TIỂU HỌC',
      sub: 'Tài liệu mẫu đa môn (Toán, Tiếng Việt, Tiếng Anh, Khoa học, Lịch sử & Địa lí, Tin học)',
      sections: [
        {
          heading: 'Câu 1. Chọn một đáp án đúng: Thiết bị nào giúp em nhập chữ vào máy tính?',
          lines: ['A. Màn hình    B. Bàn phím    C. Loa ngoài    D. Máy in'],
        },
        {
          heading: 'Câu 2. Chọn các đáp án đúng: Những việc nào nên làm khi sử dụng máy tính?',
          lines: [
            'A. Ngồi đúng tư thế, giữ khoảng cách mắt an toàn',
            'B. Ăn uống ngay trên bàn phím máy tính',
            'C. Tắt máy tính đúng cách sau khi học xong',
          ],
        },
        {
          heading: 'Câu 3. Đánh dấu Đúng (Đ) hoặc Sai (S) vào các phát biểu sau:',
          lines: [
            '1. Thông tin giúp con người đưa ra quyết định phù hợp.',
            '2. Chuột máy tính dùng để in văn bản ra giấy.',
          ],
        },
        {
          heading: 'Câu 4. Nối mỗi bộ phận máy tính ở cột trái với chức năng ở cột phải:',
          lines: [
            'Màn hình  |  Hiển thị thông tin chữ và hình ảnh',
            'Bàn phím  |  Nhập chữ cái, chữ số và ký hiệu',
            'Chuột     |  Điều khiển con trỏ và chọn đối tượng',
          ],
        },
      ],
    },
    {
      title: 'PHIẾU BÀI TẬP MẪU KIỂM THỬ – TRANG 2 (NHIỀU Ý & KÉO THẢ)',
      sub: 'Kiểm thử Câu hỏi nhiều ý a, b, c + Ghép hình chữ + Kéo thả + Sắp xếp',
      sections: [
        {
          heading: 'Câu 5. Tình huống: Nam nghe tiếng chuông báo giờ ra chơi và nhìn thấy trời sắp mưa.',
          lines: [
            'a) Tiếng chuông và đám mây đen là loại gì? (Điền từ)',
            'b) Nam nên làm gì tiếp theo? (Chọn đáp án đúng)',
            'c) Theo em, vì sao cần chú ý thông tin xung quanh? (Tự luận)',
          ],
        },
        {
          heading: 'Câu 6. Ghép hình biểu tượng với mô tả đúng (Ảnh - Chữ) & Kéo thả từ:',
          lines: ['Thực hiện ghép hình biểu tượng thư mục, loa, máy tính và kéo thả từ khóa vào ô trống.'],
        },
        {
          heading: 'Câu 7. Sắp xếp từ thành câu & Sắp xếp các bước bật máy tính:',
          lines: ['Sắp xếp các thẻ từ theo đúng trật tự câu tiếng Việt và thứ tự các bước thực hiện.'],
        },
      ],
    },
    {
      title: 'PHIẾU BÀI TẬP MẪU KIỂM THỬ – TRANG 3 (TOÁN, BẢNG, PHÂN LOẠI & VẼ)',
      sub: 'Kiểm thử Điền số phép tính, Hoàn thành bảng Nếu… thì…, Phân loại, Khoanh, Tô màu, Đánh dấu, Vẽ',
      sections: [
        {
          heading: 'Câu 8. Điền số thích hợp vào phép tính & Hoàn thành bảng Nếu… thì…:',
          lines: [
            '15 + ... = 24  ;  30 - ... = 18',
            'Bảng điều kiện: Nếu đèn giao thông đỏ -> Em dừng lại ; Nếu trời nắng -> ...',
          ],
        },
        {
          heading: 'Câu 9. Phân loại thiết bị máy tính & Khoanh tròn / Đánh dấu trên hình:',
          lines: ['Phân loại vào nhóm Thiết bị nhập và Thiết bị xuất.'],
          visualBox: 'Vùng bài tập trực quan: Khoanh tròn, Đánh dấu nhãn vị trí, Tô màu hoặc Vẽ sơ đồ hình cây',
        },
      ],
    },
  ];

  for (let i = 0; i < pageSpecs.length; i++) {
    const spec = pageSpecs[i];
    const page = pdfDoc.addPage([595.28, 841.89]);
    const pngBytes = await renderWorksheetPagePng(spec.title, spec.sub, spec.sections, i + 1);
    const img = await pdfDoc.embedPng(pngBytes);
    page.drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
    // Tiny invisible PDF text layer so PDF.js text extractor also reads structured lines
    page.drawText(`Page ${i + 1}`, { x: 10, y: 10, size: 1, font, color: rgb(1, 1, 1) });
  }

  const saved = await pdfDoc.save();
  const pdfBytes = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;
  const pdfId = crypto.randomUUID();
  const now = new Date().toISOString();

  const questions: Question[] = [
    // 1. single_choice
    {
      id: 'demo_q1',
      lessonTitle: 'Phần 1 – Trắc nghiệm & Đúng/Sai',
      pageNumber: 1,
      questionNumber: 'Câu 1',
      prompt: 'Chọn một đáp án đúng: Thiết bị nào giúp em nhập chữ vào máy tính?',
      interactionType: 'single_choice',
      subQuestions: [],
      region: { x: 6, y: 12, w: 88, h: 12 },
      config: {
        options: [
          { id: 'q1_a', label: 'A', text: 'Màn hình' },
          { id: 'q1_b', label: 'B', text: 'Bàn phím' },
          { id: 'q1_c', label: 'C', text: 'Loa ngoài' },
          { id: 'q1_d', label: 'D', text: 'Máy in' },
        ],
        correctOptionIds: ['q1_b'],
      },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.96,
      tested: true,
    },
    // 2. multiple_choice
    {
      id: 'demo_q2',
      lessonTitle: 'Phần 1 – Trắc nghiệm & Đúng/Sai',
      pageNumber: 1,
      questionNumber: 'Câu 2',
      prompt: 'Chọn các đáp án đúng: Những việc nào nên làm khi sử dụng máy tính?',
      interactionType: 'multiple_choice',
      subQuestions: [],
      region: { x: 6, y: 26, w: 88, h: 16 },
      config: {
        options: [
          { id: 'q2_a', label: 'A', text: 'Ngồi đúng tư thế, giữ khoảng cách mắt an toàn' },
          { id: 'q2_b', label: 'B', text: 'Ăn uống ngay trên bàn phím máy tính' },
          { id: 'q2_c', label: 'C', text: 'Tắt máy tính đúng cách sau khi học xong' },
        ],
        correctOptionIds: ['q2_a', 'q2_c'],
      },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.95,
      tested: true,
    },
    // 3. true_false
    {
      id: 'demo_q3',
      lessonTitle: 'Phần 1 – Trắc nghiệm & Đúng/Sai',
      pageNumber: 1,
      questionNumber: 'Câu 3',
      prompt: 'Chọn Đúng (Đ) hoặc Sai (S) cho từng phát biểu sau:',
      interactionType: 'true_false',
      subQuestions: [],
      region: { x: 6, y: 45, w: 88, h: 14 },
      config: {
        statements: [
          { id: 'tf_1', text: 'Thông tin giúp con người đưa ra quyết định phù hợp.', correct: true },
          { id: 'tf_2', text: 'Chuột máy tính dùng để in văn bản ra giấy.', correct: false },
        ],
      },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.94,
      tested: true,
    },
    // 4. matching
    {
      id: 'demo_q4',
      lessonTitle: 'Phần 1 – Trắc nghiệm & Đúng/Sai',
      pageNumber: 1,
      questionNumber: 'Câu 4',
      prompt: 'Nối mỗi bộ phận máy tính ở cột trái với chức năng đúng ở cột phải:',
      interactionType: 'matching',
      subQuestions: [],
      region: { x: 6, y: 63, w: 88, h: 20 },
      config: {
        leftItems: [
          { id: 'm_l1', text: 'Màn hình' },
          { id: 'm_l2', text: 'Bàn phím' },
          { id: 'm_l3', text: 'Chuột máy tính' },
        ],
        rightItems: [
          { id: 'm_r1', text: 'Nhập chữ cái, chữ số và ký hiệu' },
          { id: 'm_r2', text: 'Điều khiển con trỏ và chọn đối tượng' },
          { id: 'm_r3', text: 'Hiển thị thông tin chữ và hình ảnh' },
        ],
        correctMatches: { m_l1: 'm_r3', m_l2: 'm_r1', m_l3: 'm_r2' },
      },
      points: 1.5,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.92,
      tested: true,
    },
    // 5. Multi-part question with 3 independent sub-questions (fill_blank + single_choice + essay)
    {
      id: 'demo_q5',
      lessonTitle: 'Phần 2 – Câu hỏi nhiều ý & Kéo thả',
      pageNumber: 2,
      questionNumber: 'Câu 5',
      prompt: 'Tình huống: Nam nghe tiếng chuông báo giờ ra chơi và nhìn thấy mây đen kéo đến sắp mưa.',
      interactionType: 'fill_blank',
      region: { x: 6, y: 12, w: 88, h: 28 },
      config: {},
      points: 3,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.93,
      tested: true,
      subQuestions: [
        {
          id: 'demo_q5_a',
          label: 'a)',
          prompt: 'Tiếng chuông và mây đen là ...... giúp Nam nhận biết sự việc. (Điền từ: thông tin)',
          interactionType: 'fill_blank',
          region: { x: 8, y: 17, w: 84, h: 7 },
          config: {
            blanks: [{ id: 'b5a', prompt: 'Điền từ còn thiếu', acceptedAnswers: ['thông tin'] }],
          },
          points: 1,
          answerConfirmed: true,
          detectionStatus: 'detected',
          confidence: 0.92,
        },
        {
          id: 'demo_q5_b',
          label: 'b)',
          prompt: 'Nam nên đưa ra quyết định nào khi thấy trời sắp mưa?',
          interactionType: 'single_choice',
          region: { x: 8, y: 25, w: 84, h: 7 },
          config: {
            options: [
              { id: 'q5b_1', label: 'A', text: 'Chuẩn bị áo mưa hoặc ở trong lớp học an toàn' },
              { id: 'q5b_2', label: 'B', text: 'Chạy ra giữa sân trường đứng' },
            ],
            correctOptionIds: ['q5b_1'],
          },
          points: 1,
          answerConfirmed: true,
          detectionStatus: 'detected',
          confidence: 0.95,
        },
        {
          id: 'demo_q5_c',
          label: 'c)',
          prompt: 'Theo em, vì sao chúng ta cần chú ý thông tin xung quanh?',
          interactionType: 'essay',
          region: { x: 8, y: 33, w: 84, h: 7 },
          config: { sampleRubric: 'Nêu được vai trò giúp đưa ra quyết định an toàn, phù hợp.' },
          points: 1,
          answerConfirmed: false,
          detectionStatus: 'detected',
          confidence: 0.9,
        },
      ],
    },
    // 6. image_text_match
    {
      id: 'demo_q6',
      lessonTitle: 'Phần 2 – Câu hỏi nhiều ý & Kéo thả',
      pageNumber: 2,
      questionNumber: 'Câu 6',
      prompt: 'Ghép hình biểu tượng với mô tả chữ phù hợp:',
      interactionType: 'image_text_match',
      subQuestions: [],
      region: { x: 6, y: 44, w: 88, h: 16 },
      config: {
        leftItems: [
          { id: 'im_l1', text: 'Thư mục (Folder)', iconHint: 'folder' },
          { id: 'im_l2', text: 'Loa âm thanh', iconHint: 'speaker' },
          { id: 'im_l3', text: 'Màn hình máy tính', iconHint: 'monitor' },
        ],
        rightItems: [
          { id: 'im_r1', text: 'Phát ra âm thanh để em nghe' },
          { id: 'im_r2', text: 'Lưu trữ và sắp xếp các tệp tin' },
          { id: 'im_r3', text: 'Hiển thị nội dung bài học' },
        ],
        correctMatches: { im_l1: 'im_r2', im_l2: 'im_r1', im_l3: 'im_r3' },
      },
      points: 1.5,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.9,
      tested: true,
    },
    // 7. drag_drop
    {
      id: 'demo_q7',
      lessonTitle: 'Phần 2 – Câu hỏi nhiều ý & Kéo thả',
      pageNumber: 2,
      questionNumber: 'Câu 7',
      prompt: 'Kéo thả đúng hàng phím vào vị trí tương ứng:',
      interactionType: 'drag_drop',
      subQuestions: [],
      region: { x: 6, y: 62, w: 88, h: 14 },
      config: {
        dragTokens: [
          { id: 'dd_t1', text: 'Hàng phím cơ sở' },
          { id: 'dd_t2', text: 'Hàng phím trên' },
          { id: 'dd_t3', text: 'Hàng phím số' },
        ],
        dragSlots: [
          { id: 'dd_s1', label: 'Chứa các phím 1, 2, 3...', correctTokenId: 'dd_t3' },
          { id: 'dd_s2', label: 'Chứa các phím A, S, D, F, J, K, L', correctTokenId: 'dd_t1' },
          { id: 'dd_s3', label: 'Chứa các phím Q, W, E, R, T', correctTokenId: 'dd_t2' },
        ],
      },
      points: 1.5,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.91,
      tested: true,
    },
    // 8. order_words + order_images
    {
      id: 'demo_q8',
      lessonTitle: 'Phần 2 – Câu hỏi nhiều ý & Kéo thả',
      pageNumber: 2,
      questionNumber: 'Câu 8',
      prompt: 'Sắp xếp từ thành câu hoàn chỉnh:',
      interactionType: 'order_words',
      subQuestions: [],
      region: { x: 6, y: 78, w: 88, h: 10 },
      config: {
        orderItems: [
          { id: 'ow_3', text: 'sắp xếp' },
          { id: 'ow_1', text: 'Sơ đồ hình cây' },
          { id: 'ow_4', text: 'thông tin khoa học.' },
          { id: 'ow_2', text: 'giúp em' },
        ],
        correctOrderIds: ['ow_1', 'ow_2', 'ow_3', 'ow_4'],
      },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.92,
      tested: true,
    },
    // 9. order_images
    {
      id: 'demo_q9',
      lessonTitle: 'Phần 2 – Câu hỏi nhiều ý & Kéo thả',
      pageNumber: 2,
      questionNumber: 'Câu 9',
      prompt: 'Sắp xếp tranh các bước bật máy tính đúng thứ tự:',
      interactionType: 'order_images',
      subQuestions: [],
      region: { x: 6, y: 88, w: 88, h: 10 },
      config: {
        orderItems: [
          { id: 'oi_2', text: 'Bật nút nguồn thân máy' },
          { id: 'oi_3', text: 'Chờ màn hình nền xuất hiện' },
          { id: 'oi_1', text: 'Kiểm tra nguồn điện an toàn' },
        ],
        correctOrderIds: ['oi_1', 'oi_2', 'oi_3'],
      },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.9,
      tested: true,
    },
    // 10. math_fill
    {
      id: 'demo_q10',
      lessonTitle: 'Phần 3 – Toán, Bảng, Phân loại & Thực hành vẽ',
      pageNumber: 3,
      questionNumber: 'Câu 10',
      prompt: 'Điền số còn thiếu vào phép tính:',
      interactionType: 'math_fill',
      subQuestions: [],
      region: { x: 6, y: 12, w: 88, h: 12 },
      config: {
        mathRows: [
          [
            { id: 'mf_1', isBlank: false, value: '15' },
            { id: 'mf_2', isBlank: false, operator: '+' },
            { id: 'mf_3', isBlank: true, value: '9' },
            { id: 'mf_4', isBlank: false, operator: '=' },
            { id: 'mf_5', isBlank: false, value: '24' },
          ],
          [
            { id: 'mf_6', isBlank: false, value: '30' },
            { id: 'mf_7', isBlank: false, operator: '-' },
            { id: 'mf_8', isBlank: true, value: '12' },
            { id: 'mf_9', isBlank: false, operator: '=' },
            { id: 'mf_10', isBlank: false, value: '18' },
          ],
        ],
      },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.95,
      tested: true,
    },
    // 11. short_answer
    {
      id: 'demo_q11',
      lessonTitle: 'Phần 3 – Toán, Bảng, Phân loại & Thực hành vẽ',
      pageNumber: 3,
      questionNumber: 'Câu 11',
      prompt: 'Trả lời ngắn: Phím nào dài nhất trên bàn phím dùng để tạo dấu cách?',
      interactionType: 'short_answer',
      subQuestions: [],
      region: { x: 6, y: 25, w: 88, h: 10 },
      config: { acceptedShortAnswers: ['phím cách', 'space', 'spacebar', 'phím space'] },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.91,
      tested: true,
    },
    // 12. table_complete
    {
      id: 'demo_q12',
      lessonTitle: 'Phần 3 – Toán, Bảng, Phân loại & Thực hành vẽ',
      pageNumber: 3,
      questionNumber: 'Câu 12',
      prompt: 'Hoàn thành bảng cấu trúc Nếu… thì…:',
      interactionType: 'table_complete',
      subQuestions: [],
      region: { x: 6, y: 36, w: 88, h: 14 },
      config: {
        table: {
          headers: ['Điều kiện (Nếu…)', 'Việc thực hiện (thì…)'],
          rows: [
            {
              id: 'tb_r1',
              cells: [
                { colIndex: 0, fixedText: 'Nếu đèn giao thông màu đỏ', isEditable: false },
                { colIndex: 1, isEditable: true, expectedAnswer: 'dừng lại' },
              ],
            },
            {
              id: 'tb_r2',
              cells: [
                { colIndex: 0, fixedText: 'Nếu trời mưa', isEditable: false },
                { colIndex: 1, isEditable: true, expectedAnswer: 'mặc áo mưa' },
              ],
            },
          ],
        },
      },
      points: 1,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.9,
      tested: true,
    },
    // 13. classify
    {
      id: 'demo_q13',
      lessonTitle: 'Phần 3 – Toán, Bảng, Phân loại & Thực hành vẽ',
      pageNumber: 3,
      questionNumber: 'Câu 13',
      prompt: 'Phân loại các thiết bị sau vào hai nhóm Thiết bị vào và Thiết bị ra:',
      interactionType: 'classify',
      subQuestions: [],
      region: { x: 6, y: 52, w: 88, h: 16 },
      config: {
        classify: {
          groups: [
            { id: 'cl_in', title: 'Thiết bị vào (Nhập thông tin)' },
            { id: 'cl_out', title: 'Thiết bị ra (Xuất thông tin)' },
          ],
          items: [
            { id: 'cl_1', text: 'Bàn phím', correctGroupId: 'cl_in' },
            { id: 'cl_2', text: 'Màn hình', correctGroupId: 'cl_out' },
            { id: 'cl_3', text: 'Chuột máy tính', correctGroupId: 'cl_in' },
            { id: 'cl_4', text: 'Loa', correctGroupId: 'cl_out' },
          ],
        },
      },
      points: 2,
      answerConfirmed: true,
      detectionStatus: 'detected',
      confidence: 0.93,
      tested: true,
    },
    // 14. circle_target + coloring + image_marker + draw_write as independent sub-parts so all 18 types are testable!
    {
      id: 'demo_q14',
      lessonTitle: 'Phần 3 – Toán, Bảng, Phân loại & Thực hành vẽ',
      pageNumber: 3,
      questionNumber: 'Câu 14',
      prompt: 'Bài tập thực hành trực quan (Khoanh tròn, Tô màu, Đánh dấu trên hình, Vẽ sơ đồ hình cây):',
      interactionType: 'draw_write',
      region: { x: 6, y: 70, w: 88, h: 25 },
      config: {},
      points: 4,
      answerConfirmed: false,
      detectionStatus: 'detected',
      confidence: 0.92,
      tested: true,
      subQuestions: [
        {
          id: 'demo_q14_a',
          label: 'a)',
          prompt: 'Khoanh tròn vào các đối tượng phù hợp trên khung hình.',
          interactionType: 'circle_target',
          region: { x: 8, y: 72, w: 40, h: 10 },
          config: { sampleRubric: 'Giáo viên kiểm tra vị trí khoanh tròn.' },
          points: 1,
          answerConfirmed: false,
          detectionStatus: 'detected',
          confidence: 0.9,
        },
        {
          id: 'demo_q14_b',
          label: 'b)',
          prompt: 'Tô màu biểu tượng em yêu thích bằng bảng màu.',
          interactionType: 'coloring',
          region: { x: 52, y: 72, w: 40, h: 10 },
          config: { sampleRubric: 'Giáo viên chấm bài tô màu.' },
          points: 1,
          answerConfirmed: false,
          detectionStatus: 'detected',
          confidence: 0.9,
        },
        {
          id: 'demo_q14_c',
          label: 'c)',
          prompt: 'Đánh dấu nhãn vị trí 1, 2, 3 trực tiếp lên sơ đồ.',
          interactionType: 'image_marker',
          region: { x: 8, y: 84, w: 40, h: 10 },
          config: { markerLabels: ['1', '2', '3', '4'] },
          points: 1,
          answerConfirmed: false,
          detectionStatus: 'detected',
          confidence: 0.9,
        },
        {
          id: 'demo_q14_d',
          label: 'd)',
          prompt: 'Vẽ sơ đồ hình cây thư mục góc học tập của em.',
          interactionType: 'draw_write',
          region: { x: 52, y: 84, w: 40, h: 10 },
          config: { sampleRubric: 'Giáo viên chấm hình vẽ sơ đồ cây.' },
          points: 1,
          answerConfirmed: false,
          detectionStatus: 'detected',
          confidence: 0.9,
        },
      ],
    },
  ];

  const worksheet: Worksheet = {
    id: crypto.randomUUID(),
    pdfId,
    pdfName: 'Phieu_Mau_18_Dang_Tuong_Tac_Tieu_Hoc.pdf',
    pdfSize: pdfBytes.byteLength,
    totalPages: 3,
    title: 'Phiếu mẫu khám phá 18 dạng tương tác Tiểu học (Đa môn)',
    grade: 3,
    subject: 'Nội dung khác',
    topic: 'Khám phá 18 dạng tương tác',
    selectedPages: [1, 2, 3],
    questions,
    isDraft: false,
    isVbtTinHoc3: false,
    createdAt: now,
    updatedAt: now,
  };

  return { pdfBytes, worksheet };
}

/**
 * Generates a clean 1-page blank elementary worksheet PDF via pdf-lib so teachers can
 * author interactive exercises directly from scratch ("Tự biên soạn bài tập") without needing an existing PDF.
 */
export async function createBlankAuthoringPdfAndWorksheet(opts?: {
  title?: string;
  grade?: number;
  subject?: string;
  topic?: string;
}): Promise<{
  pdfBytes: ArrayBuffer;
  worksheet: Worksheet;
}> {
  const grade = Math.min(5, Math.max(1, opts?.grade || 3));
  const subject = (opts?.subject || '').trim();
  const topic = (opts?.topic || '').trim();
  const title = (opts?.title || '').trim() || `Phiếu bài tập tự biên soạn – Lớp ${grade}`;

  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const imgBytes = await renderWorksheetPagePng(
    title.toUpperCase(),
    `Khối lớp: Lớp ${grade}${subject ? ` · Môn: ${subject}` : ''}${topic ? ` · Chủ đề: ${topic}` : ''}`,
    [
      {
        heading: 'Phiếu bài tập tương tác tự biên soạn',
        lines: [
          'Giáo viên có thể thêm câu hỏi mới, chọn 1 trong 18 dạng tương tác,',
          'chỉnh sửa nội dung, phương án, đáp án đúng và biểu điểm ngay bên phải.',
        ],
      },
    ],
    1
  );

  const png = await pdfDoc.embedPng(imgBytes);
  const page = pdfDoc.addPage([595, 842]);
  page.drawImage(png, { x: 0, y: 0, width: 595, height: 842 });
  page.drawText('PDF EDU KIDS - Tu bien soan bai tap tuong tac', {
    x: 40,
    y: 12,
    size: 7,
    font,
    color: rgb(1, 1, 1),
    opacity: 0.01,
  });

  const saved = await pdfDoc.save();
  const pdfBytes = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;

  const now = new Date().toISOString();
  const pdfId = crypto.randomUUID();
  const firstQuestion: Question = {
    id: `manual_q_${Date.now().toString(36)}`,
    lessonTitle: topic || 'Bài tự biên soạn',
    pageNumber: 1,
    questionNumber: 'Câu 1',
    prompt: 'Nhập nội dung câu hỏi tại đây...',
    instructionPrompt: 'Chọn một đáp án đúng nhất.',
    interactionType: 'single_choice',
    subQuestions: [],
    region: { x: 8, y: 18, w: 84, h: 16 },
    config: {
      options: [
        { id: 'opt_a', label: 'A', text: 'Phương án A' },
        { id: 'opt_b', label: 'B', text: 'Phương án B' },
        { id: 'opt_c', label: 'C', text: 'Phương án C' },
      ],
      correctOptionIds: [],
    },
    points: 1,
    answerConfirmed: false,
    gradingMode: 'auto',
    teacherVerifiedText: true,
    detectionStatus: 'detected',
    confidence: 1,
  };

  const worksheet: Worksheet = {
    id: crypto.randomUUID(),
    pdfId,
    pdfName: `${title.replace(/[^\p{L}\p{N}\-_ ]/gu, '').trim().replace(/\s+/g, '_') || 'Phieu_Tu_Bien_Soan'}.pdf`,
    pdfSize: pdfBytes.byteLength,
    totalPages: 1,
    title,
    grade,
    subject,
    topic,
    selectedPages: [1],
    questions: [firstQuestion],
    isDraft: true,
    isVbtTinHoc3: false,
    createdAt: now,
    updatedAt: now,
  };

  return { pdfBytes, worksheet };
}
