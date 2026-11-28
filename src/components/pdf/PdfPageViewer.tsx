import React, { useEffect, useRef, useState } from 'react';
import { Award, ChevronLeft, ChevronRight, Eye, EyeOff, Pencil, ScanText, ZoomIn, ZoomOut } from 'lucide-react';
import type * as pdfjsLib from 'pdfjs-dist';
import type { Question, RelativeRegion } from '../../types/edu';

interface PdfPageViewerProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  pageNumber: number;
  availablePages: number[];
  onPageChange: (page: number) => void;
  questionsOnPage: Question[];
  activeQuestionId?: string | null;
  onSelectQuestion?: (questionId: string) => void;
  editableRegions?: boolean;
  onUpdateRegion?: (questionId: string, region: RelativeRegion) => void;
  onQuickAction?: (questionId: string, action: 'edit' | 'grading' | 'ocr') => void;
}

export const PdfPageViewer: React.FC<PdfPageViewerProps> = ({
  pdfDoc,
  pageNumber,
  availablePages,
  onPageChange,
  questionsOnPage,
  activeQuestionId,
  onSelectQuestion,
  editableRegions = false,
  onUpdateRegion,
  onQuickAction,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const activeBoxRef = useRef<HTMLDivElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

  const [zoom, setZoom] = useState(1.1);
  const [showOverlays, setShowOverlays] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [isDraggingRegion, setIsDraggingRegion] = useState(false);
  const [pageSize, setPageSize] = useState<{ w: number; h: number }>({ w: 600, h: 850 });

  // Automatically scroll the active question highlight into view when switching questions
  useEffect(() => {
    if (!activeQuestionId || !showOverlays) return;
    const timer = window.setTimeout(() => {
      activeBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [activeQuestionId, pageNumber, showOverlays]);

  // Interactive drag/resize state (no raw coordinates ever displayed)
  const dragStateRef = useRef<{
    questionId: string;
    mode: 'move' | 'resize-br' | 'resize-top' | 'resize-bottom';
    startX: number;
    startY: number;
    initial: RelativeRegion;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function renderPage() {
      if (!pdfDoc || !canvasRef.current) return;
      setRendering(true);
      try {
        if (renderTaskRef.current) {
          renderTaskRef.current.cancel();
        }
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: zoom });
        const hiDpiViewport = page.getViewport({ scale: zoom * dpr });

        const canvas = canvasRef.current;
        canvas.width = Math.floor(hiDpiViewport.width);
        canvas.height = Math.floor(hiDpiViewport.height);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        setPageSize({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) });

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const task = page.render({ canvasContext: ctx, viewport: hiDpiViewport, canvas });
        renderTaskRef.current = task;
        await task.promise;
      } catch (err: unknown) {
        if ((err as { name?: string })?.name !== 'RenderingCancelledException') {
          console.error('PDF render error:', err);
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    }
    renderPage();
    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
      }
    };
  }, [pdfDoc, pageNumber, zoom]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    const container = overlayRef.current;
    if (!st || !container || !onUpdateRegion) return;
    const rect = container.getBoundingClientRect();
    const dxPct = ((e.clientX - st.startX) / rect.width) * 100;
    const dyPct = ((e.clientY - st.startY) / rect.height) * 100;

    if (st.mode === 'move') {
      const nextX = Math.max(0, Math.min(100 - st.initial.w, st.initial.x + dxPct));
      const nextY = Math.max(0, Math.min(100 - st.initial.h, st.initial.y + dyPct));
      onUpdateRegion(st.questionId, {
        ...st.initial,
        x: Math.round(nextX * 10) / 10,
        y: Math.round(nextY * 10) / 10,
      });
    } else if (st.mode === 'resize-top') {
      const initialBottom = st.initial.y + st.initial.h;
      const nextY = Math.max(0.5, Math.min(initialBottom - 4, st.initial.y + dyPct));
      const nextH = Math.max(4, initialBottom - nextY);
      onUpdateRegion(st.questionId, {
        ...st.initial,
        y: Math.round(nextY * 10) / 10,
        h: Math.round(nextH * 10) / 10,
      });
    } else if (st.mode === 'resize-bottom') {
      const nextH = Math.max(4, Math.min(99 - st.initial.y, st.initial.h + dyPct));
      onUpdateRegion(st.questionId, {
        ...st.initial,
        h: Math.round(nextH * 10) / 10,
      });
    } else {
      const nextW = Math.max(12, Math.min(100 - st.initial.x, st.initial.w + dxPct));
      const nextH = Math.max(4, Math.min(99 - st.initial.y, st.initial.h + dyPct));
      onUpdateRegion(st.questionId, {
        ...st.initial,
        w: Math.round(nextW * 10) / 10,
        h: Math.round(nextH * 10) / 10,
      });
    }
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
    setIsDraggingRegion(false);
  };

  const pageIdx = availablePages.indexOf(pageNumber);
  const canPrev = pageIdx > 0;
  const canNext = pageIdx >= 0 && pageIdx < availablePages.length - 1;

  return (
    <div className="flex flex-col rounded-2xl border border-slate-200 bg-white overflow-hidden">
      {/* Compact Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 bg-slate-50">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!canPrev}
            onClick={() => canPrev && onPageChange(availablePages[pageIdx - 1])}
            className="p-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            aria-label="Trang trước"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-sm font-semibold text-slate-800 font-mono-tabular whitespace-nowrap">
            Trang {pageNumber} / {availablePages[availablePages.length - 1] || pageNumber}
          </span>
          <button
            type="button"
            disabled={!canNext}
            onClick={() => canNext && onPageChange(availablePages[pageIdx + 1])}
            className="p-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            aria-label="Trang sau"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100))}
            className="p-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
            aria-label="Thu nhỏ"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-sm font-mono-tabular text-slate-700 min-w-[48px] text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2.0, Math.round((z + 0.15) * 100) / 100))}
            className="p-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
            aria-label="Phóng to"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowOverlays((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            {showOverlays ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            {showOverlays ? 'Ẩn khung vùng' : 'Hiện khung vùng'}
          </button>
        </div>
      </div>

      {/* Scrollable PDF Canvas Stage */}
      <div className="relative overflow-auto bg-slate-100/80 p-4 pt-8 flex justify-center min-h-[420px] max-h-[76vh]">
        {!pdfDoc ? (
          <div className="flex items-center justify-center text-slate-500 text-base py-16">
            Đang tải trang PDF gốc...
          </div>
        ) : (
          <div
            ref={overlayRef}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={handlePointerUp}
            style={{ width: pageSize.w, height: pageSize.h }}
            className="relative shrink-0 shadow-sm bg-white border border-slate-200 select-none"
          >
            <canvas ref={canvasRef} className="block" />

            {rendering && (
              <div className="absolute inset-0 bg-white/40 flex items-center justify-center pointer-events-none">
                <span className="text-sm font-medium text-slate-700 bg-white/90 px-3 py-1.5 rounded-lg border border-slate-200">
                  Đang hiển thị trang {pageNumber}...
                </span>
              </div>
            )}

            {/* Percentage-positioned interactive regions — transparent fill never covers original PDF text */}
            {showOverlays &&
              (() => {
                const sortedByY = [...questionsOnPage].sort((a, b) => a.region.y - b.region.y);
                return sortedByY.map((q, idx) => {
                  const isActive = q.id === activeQuestionId;
                  const prevQ = idx > 0 ? sortedByY[idx - 1] : null;
                  const tightAbove = Boolean(prevQ && prevQ.region.y + prevQ.region.h > q.region.y - 3.6);
                  const placeBarBelow = q.region.y < 7.5 || (tightAbove && q.region.y + q.region.h < 92);
                  const badgeAlignRight = !isActive && tightAbove && !placeBarBelow;
                  return (
                    <div
                      key={q.id}
                      ref={isActive ? activeBoxRef : undefined}
                      style={{
                        left: `${q.region.x}%`,
                        top: `${q.region.y}%`,
                        width: `${q.region.w}%`,
                        height: `${q.region.h}%`,
                      }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelectQuestion?.(q.id);
                        if (editableRegions) {
                          setIsDraggingRegion(true);
                          dragStateRef.current = {
                            questionId: q.id,
                            mode: 'move',
                            startX: e.clientX,
                            startY: e.clientY,
                            initial: { ...q.region },
                          };
                        }
                      }}
                      className={`absolute rounded-lg transition-colors ${
                        isActive
                          ? 'border-2 border-blue-600 bg-transparent ring-2 ring-blue-500/20 z-20'
                          : q.detectionStatus === 'needs_review' ||
                            q.needsTypeConfirmation ||
                            (q.hasGarbledVietnamese && !q.teacherVerifiedText)
                          ? 'border-[1.5px] border-dashed border-amber-500 bg-transparent hover:bg-amber-400/5 z-10'
                          : 'border-[1.5px] border-blue-500/60 bg-transparent hover:bg-blue-500/5 z-10'
                      } ${editableRegions ? 'cursor-move' : 'cursor-pointer'}`}
                    >
                      {/* Compact region badge & direct-edit toolbar positioned strictly OUTSIDE PDF text */}
                      {!(isDraggingRegion && isActive) && (
                        <div
                          onPointerDown={(e) => e.stopPropagation()}
                          className={`absolute flex items-center gap-1 pointer-events-auto ${
                            badgeAlignRight ? 'right-0' : 'left-0'
                          } ${placeBarBelow ? '-bottom-7' : '-top-7'}`}
                        >
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap shadow-xs ${
                              isActive
                                ? 'bg-blue-700 text-white'
                                : q.detectionStatus === 'needs_review' || q.needsTypeConfirmation
                                ? 'bg-amber-700 text-white'
                                : 'bg-slate-800/90 text-white'
                            }`}
                          >
                            {q.questionNumber}
                          </span>

                          {editableRegions && isActive && onQuickAction && (
                            <div className="inline-flex items-center gap-1 bg-white/95 border border-slate-200 rounded-lg px-1 py-0.5 shadow-sm">
                              <button
                                type="button"
                                onClick={() => onQuickAction(q.id, 'edit')}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700 whitespace-nowrap"
                                title="Mở trình soạn câu hỏi"
                              >
                                <Pencil className="w-3 h-3" /> Sửa câu
                              </button>
                              <button
                                type="button"
                                onClick={() => onQuickAction(q.id, 'grading')}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-700 whitespace-nowrap"
                                title="Thiết lập đáp án và điểm số"
                              >
                                <Award className="w-3 h-3" /> Đáp án & Điểm
                              </button>
                              <button
                                type="button"
                                onClick={() => onQuickAction(q.id, 'ocr')}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-semibold text-amber-800 hover:bg-amber-50 whitespace-nowrap"
                                title="Quét nhận diện lại chữ tiếng Việt trong khung này"
                              >
                                <ScanText className="w-3 h-3" /> OCR tiếng Việt
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {editableRegions && isActive && (
                        <>
                          {/* Top-edge vertical resize handle */}
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setIsDraggingRegion(true);
                              dragStateRef.current = {
                                questionId: q.id,
                                mode: 'resize-top',
                                startX: e.clientX,
                                startY: e.clientY,
                                initial: { ...q.region },
                              };
                            }}
                            title="Kéo để chỉnh mép trên của câu hỏi"
                            className="absolute left-1/2 -translate-x-1/2 -top-1.5 w-10 h-3 rounded-full bg-blue-700 border-2 border-white cursor-ns-resize shadow"
                          />
                          {/* Bottom-edge vertical resize handle */}
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setIsDraggingRegion(true);
                              dragStateRef.current = {
                                questionId: q.id,
                                mode: 'resize-bottom',
                                startX: e.clientX,
                                startY: e.clientY,
                                initial: { ...q.region },
                              };
                            }}
                            title="Kéo để chỉnh mép dưới của câu hỏi"
                            className="absolute left-1/2 -translate-x-1/2 -bottom-1.5 w-10 h-3 rounded-full bg-blue-700 border-2 border-white cursor-ns-resize shadow"
                          />
                          {/* Bottom-right corner resize handle */}
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setIsDraggingRegion(true);
                              dragStateRef.current = {
                                questionId: q.id,
                                mode: 'resize-br',
                                startX: e.clientX,
                                startY: e.clientY,
                                initial: { ...q.region },
                              };
                            }}
                            title="Kéo góc để thay đổi kích thước khung"
                            className="absolute -right-2 -bottom-2 w-5 h-5 rounded-full bg-blue-700 border-2 border-white cursor-nwse-resize shadow"
                          />
                        </>
                      )}
                    </div>
                  );
                });
              })()}
          </div>
        )}
      </div>
    </div>
  );
};
