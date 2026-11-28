import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Folder, Image as ImageIcon, Monitor, RotateCcw, Volume2 } from 'lucide-react';
import type { InteractionConfig, MatchPairItem, QuestionAnswer } from '../../types/edu';

interface Props {
  config: InteractionConfig;
  answer: QuestionAnswer;
  onChange: (next: QuestionAnswer) => void;
  readOnly?: boolean;
  isImageMode?: boolean;
  showCorrectKey?: boolean;
}

const LINE_COLORS = ['#1D4ED8', '#059669', '#D97706', '#7C3AED', '#DC2626', '#0284C7'];
const EMPTY_MATCHES: Record<string, string> = {};

function renderVisualThumb(item: MatchPairItem) {
  if (item.imageDataUrl) {
    return (
      <img
        src={item.imageDataUrl}
        alt={item.text}
        referrerPolicy="no-referrer"
        className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
      />
    );
  }
  const iconCls = 'w-7 h-7 text-blue-700';
  let glyph = <ImageIcon className={iconCls} />;
  if (item.iconHint === 'folder') glyph = <Folder className="w-7 h-7 text-amber-600" />;
  if (item.iconHint === 'speaker') glyph = <Volume2 className="w-7 h-7 text-emerald-600" />;
  if (item.iconHint === 'monitor') glyph = <Monitor className="w-7 h-7 text-blue-600" />;

  return (
    <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
      {glyph}
    </div>
  );
}

export const MatchingInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  isImageMode = false,
  showCorrectKey,
}) => {
  const leftItems = config.leftItems || [];
  const rightItems = config.rightItems || [];
  const matches = answer.matches ?? EMPTY_MATCHES;
  const matchesKey = Object.entries(matches)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lId, rId]) => `${lId}=${rId}`)
    .join('|');
  const [selectedLeft, setSelectedLeft] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const leftRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const rightRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const matchesRef = useRef(matches);
  matchesRef.current = matches;

  const [lines, setLines] = useState<
    { id: string; x1: number; y1: number; x2: number; y2: number; color: string }[]
  >([]);

  const computeLines = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const cRect = container.getBoundingClientRect();
    const nextLines: { id: string; x1: number; y1: number; x2: number; y2: number; color: string }[] = [];

    Object.entries(matchesRef.current).forEach(([lId, rId], idx) => {
      const lEl = leftRefs.current[lId];
      const rEl = rightRefs.current[rId];
      if (!lEl || !rEl) return;
      const lr = lEl.getBoundingClientRect();
      const rr = rEl.getBoundingClientRect();
      nextLines.push({
        id: `${lId}_${rId}`,
        x1: Math.round((lr.right - cRect.left) * 10) / 10,
        y1: Math.round((lr.top + lr.height / 2 - cRect.top) * 10) / 10,
        x2: Math.round((rr.left - cRect.left) * 10) / 10,
        y2: Math.round((rr.top + rr.height / 2 - cRect.top) * 10) / 10,
        color: LINE_COLORS[idx % LINE_COLORS.length],
      });
    });

    setLines((prev) => {
      if (
        prev.length === nextLines.length &&
        prev.every(
          (line, i) =>
            line.id === nextLines[i].id &&
            line.x1 === nextLines[i].x1 &&
            line.y1 === nextLines[i].y1 &&
            line.x2 === nextLines[i].x2 &&
            line.y2 === nextLines[i].y2 &&
            line.color === nextLines[i].color
        )
      ) {
        return prev;
      }
      return nextLines;
    });
  }, []);

  useLayoutEffect(() => {
    computeLines();
  }, [computeLines, matchesKey, leftItems.length, rightItems.length]);

  useEffect(() => {
    window.addEventListener('resize', computeLines);
    const container = containerRef.current;
    const observer =
      container && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => computeLines())
        : null;
    if (observer && container) {
      observer.observe(container);
    }
    return () => {
      window.removeEventListener('resize', computeLines);
      observer?.disconnect();
    };
  }, [computeLines]);

  const handleLeftClick = (lId: string) => {
    if (readOnly) return;
    if (selectedLeft === lId) {
      setSelectedLeft(null);
      return;
    }
    setSelectedLeft(lId);
  };

  const handleRightClick = (rId: string) => {
    if (readOnly || !selectedLeft) return;
    const nextMatches = { ...matches };
    // Remove any existing link pointing to the same right item to keep 1-to-1 clean
    for (const [k, v] of Object.entries(nextMatches)) {
      if (v === rId) delete nextMatches[k];
    }
    nextMatches[selectedLeft] = rId;
    onChange({ ...answer, matches: nextMatches });
    setSelectedLeft(null);
  };

  const clearPair = (lId: string) => {
    if (readOnly) return;
    const next = { ...matches };
    delete next[lId];
    onChange({ ...answer, matches: next });
  };

  const clearAll = () => {
    if (readOnly) return;
    onChange({ ...answer, matches: {} });
    setSelectedLeft(null);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
        <span>
          {selectedLeft
            ? 'Bây giờ hãy nhấn vào một mục ở cột phải để tạo đường nối.'
            : 'Nhấn một mục ở cột trái, rồi nhấn mục tương ứng ở cột phải.'}
        </span>
        {!readOnly && Object.keys(matches).length > 0 && (
          <button
            type="button"
            onClick={clearAll}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-rose-600 whitespace-nowrap"
          >
            <RotateCcw className="w-4 h-4" />
            Xóa tất cả đường nối
          </button>
        )}
      </div>

      <div ref={containerRef} className="relative grid grid-cols-2 gap-12 sm:gap-20 py-2">
        {/* SVG Connector Overlay */}
        <svg
          className="pointer-events-none absolute inset-0 w-full h-full overflow-visible"
          aria-hidden="true"
        >
          {lines.map((line) => {
            const dx = Math.max(24, (line.x2 - line.x1) * 0.45);
            const pathD = `M ${line.x1} ${line.y1} C ${line.x1 + dx} ${line.y1}, ${line.x2 - dx} ${line.y2}, ${line.x2} ${line.y2}`;
            return (
              <g key={line.id}>
                <path
                  d={pathD}
                  fill="none"
                  stroke={line.color}
                  strokeWidth={3.5}
                  strokeLinecap="round"
                />
                <circle cx={line.x1} cy={line.y1} r={5} fill={line.color} />
                <circle cx={line.x2} cy={line.y2} r={5} fill={line.color} />
              </g>
            );
          })}
        </svg>

        {/* Left Column */}
        <div className="space-y-3 relative z-10">
          {leftItems.map((item, idx) => {
            const isSelected = selectedLeft === item.id;
            const linkedRight = matches[item.id];
            return (
              <button
                key={item.id}
                ref={(el) => {
                  leftRefs.current[item.id] = el;
                }}
                type="button"
                disabled={readOnly}
                onClick={() => handleLeftClick(item.id)}
                onDoubleClick={() => clearPair(item.id)}
                className={`w-full min-h-[56px] px-3.5 py-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                  isSelected
                    ? 'bg-blue-600 border-blue-700 text-white'
                    : linkedRight
                    ? 'bg-blue-50 border-blue-400 text-slate-900'
                    : 'bg-white border-slate-200 text-slate-800 hover:border-blue-400'
                }`}
              >
                {isImageMode ? (
                  renderVisualThumb(item)
                ) : (
                  <span
                    className={`w-7 h-7 rounded-lg flex items-center justify-center text-sm font-bold shrink-0 ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {idx + 1}
                  </span>
                )}
                <span className="text-base leading-snug flex-1">{item.text}</span>
              </button>
            );
          })}
        </div>

        {/* Right Column */}
        <div className="space-y-3 relative z-10">
          {rightItems.map((item, idx) => {
            const isLinked = Object.values(matches).includes(item.id);
            return (
              <button
                key={item.id}
                ref={(el) => {
                  rightRefs.current[item.id] = el;
                }}
                type="button"
                disabled={readOnly}
                onClick={() => handleRightClick(item.id)}
                className={`w-full min-h-[56px] px-3.5 py-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors ${
                  selectedLeft
                    ? 'bg-emerald-50/70 border-emerald-400 text-slate-900 hover:bg-emerald-100'
                    : isLinked
                    ? 'bg-blue-50 border-blue-400 text-slate-900'
                    : 'bg-white border-slate-200 text-slate-800'
                }`}
              >
                <span className="w-7 h-7 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center text-sm font-bold shrink-0">
                  {String.fromCharCode(65 + idx)}
                </span>
                <span className="text-base leading-snug flex-1">{item.text}</span>
              </button>
            );
          })}
        </div>
      </div>

      {showCorrectKey && config.correctMatches && Object.keys(config.correctMatches).length > 0 && (
        <div className="pt-2 border-t border-slate-200 text-sm text-emerald-800">
          <span className="font-semibold">Đáp án nối đúng: </span>
          {Object.entries(config.correctMatches)
            .map(([lId, rId]) => {
              const l = leftItems.find((x) => x.id === lId)?.text || lId;
              const r = rightItems.find((x) => x.id === rId)?.text || rId;
              return `${l} → ${r}`;
            })
            .join(' · ')}
        </div>
      )}
    </div>
  );
};
