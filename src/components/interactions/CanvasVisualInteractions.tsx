import React, { useEffect, useRef, useState } from 'react';
import { Eraser, PenTool, RotateCcw, Trash2, Undo2 } from 'lucide-react';
import type { InteractionConfig, QuestionAnswer } from '../../types/edu';

interface Props {
  config: InteractionConfig;
  answer: QuestionAnswer;
  onChange: (next: QuestionAnswer) => void;
  readOnly?: boolean;
}

/** 13. Khoanh tròn (SVG interactive circles on visual board / PDF crop) */
export const CircleTargetInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
}) => {
  const circles = answer.circles || [];
  const [radius, setRadius] = useState(8);

  const handleBoardClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (readOnly) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10;
    const y = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10;
    const next = [
      ...circles,
      { id: `cir_${Date.now().toString(36)}`, x, y, r: radius },
    ];
    onChange({ ...answer, circles: next });
  };

  return (
    <div className="space-y-3">
      {!readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div className="flex items-center gap-3">
            <span className="text-slate-600 font-medium">Cỡ vòng khoanh:</span>
            {[6, 8, 12].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRadius(r)}
                className={`px-3 py-1.5 rounded-lg border text-sm font-medium ${
                  radius === r
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-white text-slate-700 border-slate-300'
                }`}
              >
                {r === 6 ? 'Nhỏ' : r === 8 ? 'Vừa' : 'Lớn'}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChange({ ...answer, circles: circles.slice(0, -1) })}
              disabled={circles.length === 0}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 disabled:opacity-40"
            >
              <Undo2 className="w-4 h-4" /> Hoàn tác
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...answer, circles: [] })}
              disabled={circles.length === 0}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-rose-600 disabled:opacity-40"
            >
              <Trash2 className="w-4 h-4" /> Xóa hết
            </button>
          </div>
        </div>
      )}

      <div
        onClick={handleBoardClick}
        className={`relative w-full h-56 rounded-xl border-2 border-slate-300 bg-white overflow-hidden select-none ${
          readOnly ? 'cursor-default' : 'cursor-crosshair'
        }`}
      >
        {config.backgroundImageDataUrl ? (
          <img
            src={config.backgroundImageDataUrl}
            alt="Vùng bài tập khoanh tròn"
            referrerPolicy="no-referrer"
            className="w-full h-full object-contain pointer-events-none"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 p-4 text-center pointer-events-none bg-[radial-gradient(#e2e8f0_1px,transparent_1px)] [background-size:16px_16px]">
            <p className="text-base font-medium text-slate-500">
              Nhấn trực tiếp vào khung này để khoanh tròn đáp án
            </p>
            <p className="text-sm mt-1">
              Đã khoanh {circles.length} vòng tròn
            </p>
          </div>
        )}

        <svg className="absolute inset-0 w-full h-full pointer-events-none" viewBox="0 0 100 100" preserveAspectRatio="none">
          {circles.map((c) => (
            <ellipse
              key={c.id}
              cx={c.x}
              cy={c.y}
              rx={c.r * 0.7}
              ry={c.r * 1.1}
              fill="rgba(220, 38, 38, 0.08)"
              stroke="#DC2626"
              strokeWidth="1.2"
            />
          ))}
        </svg>
      </div>
    </div>
  );
};

/** 15. Đánh dấu vào hình (interactive labeled pins on visual frame) */
export const ImageMarkerInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
}) => {
  const markers = answer.markers || [];
  const labelChoices = config.markerLabels && config.markerLabels.length > 0
    ? config.markerLabels
    : ['1', '2', '3', '4', '✓'];
  const [activeLabel, setActiveLabel] = useState(labelChoices[0]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (readOnly) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10;
    const y = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10;
    const next = [
      ...markers,
      { id: `mk_${Date.now().toString(36)}`, x, y, label: activeLabel },
    ];
    onChange({ ...answer, markers: next });
    // Advance to next label automatically for convenience
    const curIdx = labelChoices.indexOf(activeLabel);
    if (curIdx >= 0 && curIdx + 1 < labelChoices.length) {
      setActiveLabel(labelChoices[curIdx + 1]);
    }
  };

  return (
    <div className="space-y-3">
      {!readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-slate-600">Chọn nhãn cần gắn:</span>
            {labelChoices.map((lb) => (
              <button
                key={lb}
                type="button"
                onClick={() => setActiveLabel(lb)}
                className={`min-w-[40px] h-10 px-3 rounded-lg font-bold text-sm border transition-colors ${
                  activeLabel === lb
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-300 hover:border-emerald-400'
                }`}
              >
                {lb}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onChange({ ...answer, markers: [] })}
            disabled={markers.length === 0}
            className="inline-flex items-center gap-1 text-sm px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-rose-600 disabled:opacity-40"
          >
            <RotateCcw className="w-4 h-4" /> Xóa dấu
          </button>
        </div>
      )}

      <div
        onClick={handleClick}
        className={`relative w-full h-56 rounded-xl border-2 border-slate-300 bg-white overflow-hidden select-none ${
          readOnly ? 'cursor-default' : 'cursor-crosshair'
        }`}
      >
        {config.backgroundImageDataUrl ? (
          <img
            src={config.backgroundImageDataUrl}
            alt="Hình bài tập đánh dấu"
            referrerPolicy="no-referrer"
            className="w-full h-full object-contain pointer-events-none"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 p-4 text-center pointer-events-none bg-slate-50">
            <p className="text-base font-medium text-slate-600">
              Nhấn trực tiếp lên khung hình để đặt nhãn "{activeLabel}"
            </p>
            <p className="text-sm text-slate-500 mt-1">
              Đã đánh dấu {markers.length} vị trí
            </p>
          </div>
        )}

        {markers.map((m) => (
          <div
            key={m.id}
            style={{ left: `${m.x}%`, top: `${m.y}%` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-emerald-600 text-white border-2 border-white shadow-md flex items-center justify-center text-sm font-bold pointer-events-none"
          >
            {m.label}
          </div>
        ))}
      </div>
    </div>
  );
};

const PALETTE_COLORING = ['#EF4444', '#F59E0B', '#10B981', '#2563EB', '#8B5CF6', '#EC4899', '#1E293B'];
const PALETTE_DRAW = ['#0F172A', '#1D4ED8', '#059669', '#DC2626', '#D97706'];

/** 14. Tô màu & 16. Viết hoặc vẽ (Real HTML5 Canvas with touch + mouse + undo) */
export const CanvasBoardInteraction: React.FC<Props & { mode: 'coloring' | 'draw_write' }> = ({
  answer,
  onChange,
  readOnly,
  mode,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawingRef = useRef(false);
  const historyRef = useRef<string[]>([]);

  const colors = mode === 'coloring' ? PALETTE_COLORING : PALETTE_DRAW;
  const [color, setColor] = useState(colors[0]);
  const [lineWidth, setLineWidth] = useState(mode === 'coloring' ? 16 : 4);
  const [isEraser, setIsEraser] = useState(false);

  // Restore saved canvas snapshot when loaded
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle notebook lines for draw_write or simple shape outlines for coloring
    if (mode === 'coloring' && !answer.canvasDataUrl) {
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      ctx.strokeRect(40, 36, 150, 120);
      ctx.beginPath();
      ctx.arc(320, 96, 60, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(490, 36);
      ctx.lineTo(570, 156);
      ctx.lineTo(410, 156);
      ctx.closePath();
      ctx.stroke();
    }

    if (answer.canvasDataUrl) {
      const img = new Image();
      img.onload = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      };
      img.src = answer.canvasDataUrl;
    }
  }, [answer.canvasDataUrl, mode]);

  const getCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (readOnly) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    historyRef.current = [...historyRef.current.slice(-12), canvas.toDataURL('image/png')];
    isDrawingRef.current = true;
    const { x, y } = getCoords(e);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = isEraser ? '#FFFFFF' : color;
    ctx.lineWidth = isEraser ? Math.max(16, lineWidth * 2) : lineWidth;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || readOnly) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { x, y } = getCoords(e);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const finishStroke = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    onChange({ ...answer, canvasDataUrl: canvas.toDataURL('image/png') });
  };

  const handleUndo = () => {
    const prev = historyRef.current.pop();
    if (!prev) return;
    onChange({ ...answer, canvasDataUrl: prev });
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    onChange({ ...answer, canvasDataUrl: '' });
  };

  return (
    <div className="space-y-3">
      {!readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            {colors.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  setColor(c);
                  setIsEraser(false);
                }}
                aria-label={`Chọn màu ${c}`}
                style={{ backgroundColor: c }}
                className={`w-8 h-8 rounded-full border-2 transition-transform ${
                  !isEraser && color === c ? 'border-slate-900 scale-110' : 'border-white shadow-sm'
                }`}
              />
            ))}
            <button
              type="button"
              onClick={() => setIsEraser((prev) => !prev)}
              className={`ml-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border ${
                isEraser
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-slate-700 border-slate-300'
              }`}
            >
              {isEraser ? <PenTool className="w-4 h-4" /> : <Eraser className="w-4 h-4" />}
              {isEraser ? 'Dùng bút' : 'Tẩy'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-slate-600 flex items-center gap-2">
              Nét: {lineWidth}px
              <input
                type="range"
                min={2}
                max={28}
                value={lineWidth}
                onChange={(e) => setLineWidth(Number(e.target.value))}
                className="w-20 accent-blue-600"
              />
            </label>
            <button
              type="button"
              onClick={handleUndo}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-sm text-slate-700 hover:bg-slate-100"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-sm text-rose-600 hover:bg-rose-50"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <div className="rounded-xl border-2 border-slate-300 overflow-hidden bg-white">
        <canvas
          ref={canvasRef}
          width={640}
          height={240}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          className={`w-full h-56 block touch-none ${
            readOnly ? 'cursor-default' : 'cursor-crosshair'
          }`}
        />
      </div>
    </div>
  );
};
