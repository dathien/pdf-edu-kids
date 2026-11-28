import { PDFDocument, rgb } from 'pdf-lib';
import type { AnswerMap, ItemGrade, Question, SubQuestion, Worksheet } from '../types/edu';
import { INTERACTION_META } from '../types/edu';

/** Render a Vietnamese text box onto an offscreen canvas and return PNG bytes so diacritics never break in PDF viewers */
async function renderVietnameseOverlayPng(
  lines: string[],
  options: {
    widthPx?: number;
    bgColor?: string;
    borderColor?: string;
    textColor?: string;
    title?: string;
  } = {}
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const widthPx = options.widthPx || 680;
  const padding = 16;
  const lineHeight = 26;
  const headerH = options.title ? 30 : 0;
  const wrappedLines: string[] = [];

  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d')!;
  mctx.font = '500 18px "Be Vietnam Pro", system-ui, sans-serif';
  const maxTextW = widthPx - padding * 2;

  for (const rawLine of lines) {
    const words = rawLine.split(' ');
    let current = '';
    for (const w of words) {
      const candidate = current ? `${current} ${w}` : w;
      if (mctx.measureText(candidate).width > maxTextW && current) {
        wrappedLines.push(current);
        current = w;
      } else {
        current = candidate;
      }
    }
    if (current) wrappedLines.push(current);
  }

  const heightPx = Math.max(54, padding * 2 + headerH + wrappedLines.length * lineHeight);
  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = options.bgColor || 'rgba(239, 246, 255, 0.94)';
  ctx.fillRect(0, 0, widthPx, heightPx);
  ctx.strokeStyle = options.borderColor || '#2563EB';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, widthPx - 3, heightPx - 3);

  let y = padding + 20;
  if (options.title) {
    ctx.fillStyle = '#1E3A8A';
    ctx.font = '700 19px "Plus Jakarta Sans", system-ui, sans-serif';
    ctx.fillText(options.title, padding, y);
    y += headerH;
  }

  ctx.fillStyle = options.textColor || '#0F172A';
  ctx.font = '500 18px "Be Vietnam Pro", system-ui, sans-serif';
  for (const line of wrappedLines) {
    ctx.fillText(line, padding, y);
    y += lineHeight;
  }

  const dataUrl = canvas.toDataURL('image/png');
  const res = await fetch(dataUrl);
  const buf = await res.arrayBuffer();
  return { bytes: new Uint8Array(buf), width: widthPx, height: heightPx };
}

function summarizeItemAnswer(
  item: Pick<Question | SubQuestion, 'id' | 'interactionType' | 'config'>,
  answers: AnswerMap
): string[] {
  const ans = answers[item.id];
  if (!ans) return ['(Chưa trả lời)'];
  const cfg = item.config || {};

  switch (item.interactionType) {
    case 'single_choice':
    case 'multiple_choice': {
      const selected = ans.selectedOptionIds || [];
      if (selected.length === 0) return ['(Chưa chọn đáp án)'];
      const labels = selected.map((id) => {
        const opt = cfg.options?.find((o) => o.id === id);
        return opt ? `${opt.label}. ${opt.text}` : id;
      });
      return [`Đã chọn: ${labels.join(' ; ')}`];
    }
    case 'true_false': {
      const map = ans.trueFalseMap || {};
      return (cfg.statements || []).map((st, idx) => {
        const v = map[st.id];
        const txt = v === true ? 'Đúng (Đ)' : v === false ? 'Sai (S)' : 'Chưa chọn';
        return `${idx + 1}. ${st.text}: ${txt}`;
      });
    }
    case 'matching':
    case 'image_text_match': {
      const matches = ans.matches || {};
      const lines = Object.entries(matches).map(([lId, rId]) => {
        const l = cfg.leftItems?.find((x) => x.id === lId)?.text || lId;
        const r = cfg.rightItems?.find((x) => x.id === rId)?.text || rId;
        return `${l}  →  ${r}`;
      });
      return lines.length > 0 ? lines : ['(Chưa nối cặp nào)'];
    }
    case 'drag_drop': {
      const assigned = ans.dragAssignments || {};
      return (cfg.dragSlots || []).map((slot) => {
        const tokId = assigned[slot.id];
        const tok = cfg.dragTokens?.find((t) => t.id === tokId)?.text || '(Trống)';
        return `${slot.label}: ${tok}`;
      });
    }
    case 'fill_blank': {
      const vals = ans.blankValues || {};
      return (cfg.blanks || []).map((b, i) => `Ô ${i + 1}: ${vals[b.id] || '(Trống)'}`);
    }
    case 'order_words':
    case 'order_images': {
      const ordered = ans.orderedIds || [];
      if (ordered.length === 0) return ['(Chưa sắp xếp)'];
      const texts = ordered.map((id) => cfg.orderItems?.find((x) => x.id === id)?.text || id);
      return [`Thứ tự: ${texts.join(' → ')}`];
    }
    case 'math_fill': {
      const vals = ans.mathValues || {};
      return (cfg.mathRows || []).map((row, idx) => {
        const expr = row
          .map((c) => (c.isBlank ? `[${vals[c.id] || '?'}]` : c.operator || c.value || ''))
          .join(' ');
        return `Phép tính ${idx + 1}: ${expr}`;
      });
    }
    case 'short_answer':
    case 'essay':
      return [ans.textValue?.trim() || '(Chưa viết câu trả lời)'];
    case 'circle_target':
      return [`Đã khoanh tròn ${ans.circles?.length || 0} vị trí trên bài.`];
    case 'image_marker': {
      const markers = ans.markers || [];
      if (markers.length === 0) return ['(Chưa đánh dấu trên hình)'];
      return [`Đã đặt ${markers.length} dấu nhãn: ${markers.map((m) => m.label).join(', ')}`];
    }
    case 'coloring':
    case 'draw_write':
      return [ans.canvasDataUrl ? '(Xem hình vẽ / tô màu đính kèm bên dưới)' : '(Chưa vẽ / tô màu)'];
    case 'table_complete': {
      const vals = ans.tableValues || {};
      const lines: string[] = [];
      for (const row of cfg.table?.rows || []) {
        const rowStr = row.cells
          .map((c) => (c.isEditable ? vals[`${row.id}_${c.colIndex}`] || '...' : c.fixedText || ''))
          .join(' | ');
        lines.push(rowStr);
      }
      return lines.length > 0 ? lines : ['(Bảng trống)'];
    }
    case 'classify': {
      const map = ans.classifyMap || {};
      const groups = cfg.classify?.groups || [];
      return groups.map((g) => {
        const members = (cfg.classify?.items || [])
          .filter((it) => map[it.id] === g.id)
          .map((it) => it.text);
        return `${g.title}: ${members.length > 0 ? members.join(', ') : '(Trống)'}`;
      });
    }
  }
}

export interface ExportPdfOptions {
  originalPdfBytes: ArrayBuffer;
  worksheet: Worksheet;
  answers: AnswerMap;
  studentName?: string;
  className?: string;
  itemGrades?: Record<string, ItemGrade>;
  finalScore?: number | null;
  maxScore?: number;
  teacherComment?: string;
}

/**
 * Exports a real PDF preserving every original PDF page untouched,
 * drawing direct visual marks (circles, markers, matching connectors, canvas drawings)
 * on the original pages AND appending a crisp Vietnamese summary/grading sheet so every answer is 100% readable in any PDF viewer.
 */
export async function exportAnsweredPdf(options: ExportPdfOptions): Promise<Uint8Array> {
  const {
    originalPdfBytes,
    worksheet,
    answers,
    studentName,
    className,
    itemGrades,
    finalScore,
    maxScore,
    teacherComment,
  } = options;

  const pdfDoc = await PDFDocument.load(originalPdfBytes.slice(0));
  const pages = pdfDoc.getPages();

  // Store lightweight reference metadata (never claims full round-trip editability without verification)
  pdfDoc.setTitle(`${worksheet.title} - PDF EDU KIDS`);
  pdfDoc.setCreator('PDF EDU KIDS');
  pdfDoc.setSubject(
    JSON.stringify({
      app: 'PDF_EDU_KIDS',
      worksheetId: worksheet.id,
      studentName: studentName || '',
      exportedAt: new Date().toISOString(),
    })
  );

  // 1. Draw direct overlays onto the original PDF pages at their exact relative positions
  for (const q of worksheet.questions) {
    const pageIndex = q.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= pages.length) continue;
    const page = pages[pageIndex];
    const { width, height } = page.getSize();

    const items: (Question | SubQuestion)[] =
      q.subQuestions.length > 0 ? q.subQuestions : [q];

    for (const item of items) {
      const ans = answers[item.id];
      if (!ans) continue;
      const reg = item.region;
      const boxX = (reg.x / 100) * width;
      const boxW = (reg.w / 100) * width;
      const boxH = (reg.h / 100) * height;
      const boxYBottom = height - ((reg.y + reg.h) / 100) * height;

      // Draw circles directly on page
      if (ans.circles && ans.circles.length > 0) {
        for (const c of ans.circles) {
          const cx = boxX + (c.x / 100) * boxW;
          const cy = boxYBottom + ((100 - c.y) / 100) * boxH;
          const rad = Math.max(8, (c.r / 100) * Math.min(boxW, boxH));
          page.drawCircle({
            x: cx,
            y: cy,
            size: rad,
            borderColor: rgb(0.86, 0.15, 0.15),
            borderWidth: 2,
          });
        }
      }

      // Draw markers directly on page
      if (ans.markers && ans.markers.length > 0) {
        for (const m of ans.markers) {
          const mx = boxX + (m.x / 100) * boxW;
          const my = boxYBottom + ((100 - m.y) / 100) * boxH;
          page.drawCircle({
            x: mx,
            y: my,
            size: 9,
            color: rgb(0.02, 0.59, 0.41),
            borderColor: rgb(1, 1, 1),
            borderWidth: 1.5,
          });
        }
      }

      // Draw matching lines visually inside region
      if (ans.matches && Object.keys(ans.matches).length > 0 && item.config.leftItems && item.config.rightItems) {
        const left = item.config.leftItems;
        const right = item.config.rightItems;
        for (const [lId, rId] of Object.entries(ans.matches)) {
          const li = left.findIndex((x) => x.id === lId);
          const ri = right.findIndex((x) => x.id === rId);
          if (li >= 0 && ri >= 0) {
            const ly = boxYBottom + boxH - ((li + 0.5) / Math.max(1, left.length)) * boxH;
            const ry = boxYBottom + boxH - ((ri + 0.5) / Math.max(1, right.length)) * boxH;
            page.drawLine({
              start: { x: boxX + boxW * 0.3, y: ly },
              end: { x: boxX + boxW * 0.7, y: ry },
              thickness: 2,
              color: rgb(0.11, 0.31, 0.85),
            });
          }
        }
      }

      // Embed canvas drawing / coloring directly inside the region
      if (ans.canvasDataUrl && ans.canvasDataUrl.startsWith('data:image/png')) {
        try {
          const imgRes = await fetch(ans.canvasDataUrl);
          const imgBytes = await imgRes.arrayBuffer();
          const png = await pdfDoc.embedPng(imgBytes);
          const fitW = Math.min(boxW, width * 0.75);
          const fitH = Math.min(boxH, fitW * (png.height / Math.max(1, png.width)));
          page.drawImage(png, {
            x: boxX,
            y: Math.max(12, boxYBottom),
            width: fitW,
            height: fitH,
            opacity: 0.92,
          });
        } catch {
          // Ignore malformed canvas data
        }
      }
    }
  }

  // 2. Append clean, crisp Vietnamese Answer & Grading Sheet pages so EVERY text answer, table, drawing, score, and teacher comment is clearly legible
  let summaryPage = pdfDoc.addPage([595.28, 841.89]); // A4
  let cursorY = 805;

  const ensureSpace = (neededH: number) => {
    if (cursorY - neededH < 45) {
      summaryPage = pdfDoc.addPage([595.28, 841.89]);
      cursorY = 805;
    }
  };

  const headerLines = [
    `Bài tập: ${worksheet.title}`,
    `Học sinh: ${studentName || 'Học sinh tự luyện'}   |   Lớp: ${className || `Khối ${worksheet.grade}`}`,
  ];
  if (typeof finalScore === 'number' && typeof maxScore === 'number') {
    headerLines.push(`Điểm số: ${finalScore} / ${maxScore} điểm`);
  }
  if (teacherComment && teacherComment.trim()) {
    headerLines.push(`Nhận xét của giáo viên: ${teacherComment.trim()}`);
  }

  const headerImg = await renderVietnameseOverlayPng(headerLines, {
    widthPx: 760,
    title: 'PHIẾU GHI NHẬN BÀI LÀM & KẾT QUẢ – PDF EDU KIDS',
    bgColor: '#EFF6FF',
    borderColor: '#1D4ED8',
  });
  const embeddedHeader = await pdfDoc.embedPng(headerImg.bytes);
  const drawHeaderW = 515;
  const drawHeaderH = drawHeaderW * (headerImg.height / headerImg.width);
  summaryPage.drawImage(embeddedHeader, {
    x: 40,
    y: cursorY - drawHeaderH,
    width: drawHeaderW,
    height: drawHeaderH,
  });
  cursorY -= drawHeaderH + 18;

  for (const q of worksheet.questions) {
    const items: { label: string; item: Question | SubQuestion }[] =
      q.subQuestions.length > 0
        ? q.subQuestions.map((sq) => ({ label: `${q.questionNumber} - Ý ${sq.label}`, item: sq }))
        : [{ label: q.questionNumber, item: q }];

    for (const entry of items) {
      const { item, label } = entry;
      const answerLines = summarizeItemAnswer(item, answers);
      const grade = itemGrades?.[item.id];
      const gradeText = grade
        ? grade.score !== null
          ? `Điểm: ${grade.score}/${grade.maxScore}${grade.comment ? ` — ${grade.comment}` : ''}`
          : 'Trạng thái: Chờ giáo viên chấm'
        : '';

      const boxLines = [
        `Dạng bài: ${INTERACTION_META[item.interactionType].label} (Trang ${q.pageNumber})`,
        ...answerLines,
      ];
      if (gradeText) boxLines.push(gradeText);

      const boxImg = await renderVietnameseOverlayPng(boxLines, {
        widthPx: 760,
        title: `${label}: ${item.prompt.slice(0, 88)}`,
        bgColor: grade?.isCorrect === true ? '#ECFDF5' : grade?.isCorrect === false ? '#FEF2F2' : '#FFFFFF',
        borderColor: grade?.isCorrect === true ? '#059669' : grade?.isCorrect === false ? '#DC2626' : '#CBD5E1',
      });
      const embeddedBox = await pdfDoc.embedPng(boxImg.bytes);
      const drawW = 515;
      const drawH = drawW * (boxImg.height / boxImg.width);
      ensureSpace(drawH + 12);
      summaryPage.drawImage(embeddedBox, {
        x: 40,
        y: cursorY - drawH,
        width: drawW,
        height: drawH,
      });
      cursorY -= drawH + 12;

      // Also attach high-res drawing/coloring snapshot in summary sheet if present
      const canvasUrl = answers[item.id]?.canvasDataUrl;
      if (canvasUrl && canvasUrl.startsWith('data:image/png')) {
        try {
          const imgRes = await fetch(canvasUrl);
          const png = await pdfDoc.embedPng(await imgRes.arrayBuffer());
          const imgW = 300;
          const imgH = Math.min(200, imgW * (png.height / Math.max(1, png.width)));
          ensureSpace(imgH + 12);
          summaryPage.drawImage(png, {
            x: 40,
            y: cursorY - imgH,
            width: imgW,
            height: imgH,
          });
          cursorY -= imgH + 14;
        } catch {
          // ignore
        }
      }
    }
  }

  return pdfDoc.save();
}
