import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Award,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Eye,
  FileEdit,
  History,
  ImagePlus,
  Layers,
  Merge,
  Pencil,
  Plus,
  Redo2,
  RefreshCw,
  Save,
  ScanText,
  Split,
  Trash2,
  Undo2,
  Volume2,
  X,
} from 'lucide-react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  INTERACTION_META,
  type ChoiceOption,
  type DetectionStatus,
  type EvaluationMode,
  type GradingMode,
  type InteractionConfig,
  type InteractionType,
  type Question,
  type QuestionAnswer,
  type QuestionSnapshot,
  type SubQuestion,
} from '../../types/edu';
import {
  buildDefaultConfigForType,
  buildQuestionInventory,
  convertInteractionConfigPreservingContent,
  isIncompatibleTypeSwitch,
  reanalyzeQuestionStructure,
  reparseComponentFromOcr,
  reparseQuestionFromOcrText,
  type ReOcrComponentTarget,
  type ReanalyzeQuestionResult,
} from '../../pdf/questionDetector';
import {
  cropPdfRegionToDataUrl,
  getCachedOrExtractPageForReanalysis,
  ocrPdfRegionVietnamese,
  type PdfTextLine,
} from '../../pdf/pdfParser';
import { useSpeechVN } from '../../hooks/useSpeechVN';
import { plainTextToRichHtml } from '../../utils/sanitizeHtml';
import { RichTextEditor } from '../editor/RichTextEditor';
import { QuestionInteractionCard } from '../interactions/InteractionRenderer';

export type QuestionEditorTab = 'content' | 'grading' | 'preview';

interface QuestionEditorPanelProps {
  questions: Question[];
  activeQuestionId: string | null;
  onSelectQuestion: (id: string) => void;
  onChangeQuestions: (next: Question[]) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  selectedPages: number[];
  pdfDoc?: pdfjsLib.PDFDocumentProxy | null;
  pdfDocHash?: string;
  editorTab?: QuestionEditorTab;
  onEditorTabChange?: (tab: QuestionEditorTab) => void;
  ocrTrigger?: { questionId: string; seq: number } | null;
  onSaveDraft?: () => void;
  autoSavedAt?: string | null;
}

function uid(prefix: string) {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

const DETECTION_LABEL: Record<DetectionStatus, string> = {
  detected: 'Đã nhận diện',
  needs_review: 'Cần xác nhận',
  unrecognized: 'Chưa nhận diện',
};

const MAX_OPTION_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_QUESTION_AUDIO_BYTES = 5 * 1024 * 1024;

function relabelOptions(opts: ChoiceOption[]): ChoiceOption[] {
  return opts.map((o, idx) => ({
    ...o,
    label: String.fromCharCode(65 + idx),
  }));
}

function hasAnswerKeyConfigured(type: InteractionType, config: InteractionConfig): boolean {
  switch (type) {
    case 'single_choice':
    case 'multiple_choice':
      return (config.correctOptionIds || []).length > 0;
    case 'true_false':
      return (config.statements || []).some((s) => typeof s.correct === 'boolean');
    case 'matching':
    case 'image_text_match':
      return Object.keys(config.correctMatches || {}).length > 0;
    case 'drag_drop':
      return (config.dragSlots || []).some((s) => Boolean(s.correctTokenId));
    case 'fill_blank':
      return (config.blanks || []).some((b) => b.acceptedAnswers.length > 0);
    case 'order_words':
    case 'order_images':
      return (config.correctOrderIds || []).length > 0;
    case 'math_fill':
      return (config.mathRows || []).some((r) => r.some((c) => c.isBlank && Boolean(c.value)));
    case 'short_answer':
      return (config.acceptedShortAnswers || []).length > 0;
    case 'table_complete':
      return (config.table?.rows || []).some((r) =>
        r.cells.some((c) => c.isEditable && Boolean(c.expectedAnswer))
      );
    case 'classify':
      return (config.classify?.items || []).some((i) => Boolean(i.correctGroupId));
    default:
      return false;
  }
}

/** Grouped list of all 18 elementary interaction types (6 clean pedagogical groups — single source of truth) */
const INTERACTION_TYPE_GROUPS: { label: string; types: InteractionType[] }[] = [
  {
    label: 'Chọn đáp án',
    types: ['single_choice', 'multiple_choice', 'true_false'],
  },
  {
    label: 'Điền và viết',
    types: ['fill_blank', 'short_answer', 'essay', 'math_fill'],
  },
  {
    label: 'Nối và ghép',
    types: ['matching', 'image_text_match'],
  },
  {
    label: 'Kéo thả và sắp xếp',
    types: ['drag_drop', 'order_words', 'order_images'],
  },
  {
    label: 'Vẽ và tô màu',
    types: ['draw_write', 'coloring', 'circle_target', 'image_marker'],
  },
  {
    label: 'Bảng biểu và phân loại',
    types: ['table_complete', 'classify'],
  },
];

const GroupedInteractionTypeSelect: React.FC<{
  value: InteractionType;
  onChange: (nextType: InteractionType) => void;
  className?: string;
  ariaLabel?: string;
}> = ({ value, onChange, className, ariaLabel }) => (
  <select
    value={value}
    aria-label={ariaLabel || 'Chọn dạng bài tập tương tác'}
    onChange={(e) => onChange(e.target.value as InteractionType)}
    className={
      className ||
      'w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-600'
    }
  >
    {INTERACTION_TYPE_GROUPS.map((group) => (
      <optgroup key={group.label} label={group.label}>
        {group.types.map((t) => (
          <option key={t} value={t}>
            {INTERACTION_META[t].label}
          </option>
        ))}
      </optgroup>
    ))}
  </select>
);

function createQuestionSnapshot(q: Question): QuestionSnapshot {
  return {
    savedAt: new Date().toISOString(),
    contextText: q.contextText,
    prompt: q.prompt,
    promptHtml: q.promptHtml,
    instructionPrompt: q.instructionPrompt,
    interactionType: q.interactionType,
    config: JSON.parse(JSON.stringify(q.config)) as InteractionConfig,
    subQuestions: JSON.parse(JSON.stringify(q.subQuestions)) as SubQuestion[],
    textSource: q.textSource,
  };
}

/** TAB 1: Content & Options Editor (Component 2) — full control over every option, image, reorder, add/delete */
const QuestionContentConfigEditor: React.FC<{
  type: InteractionType;
  config: InteractionConfig;
  onChange: (cfg: InteractionConfig) => void;
}> = ({ type, config, onChange }) => {
  const [imgErr, setImgErr] = useState<string | null>(null);
  const [richOptionId, setRichOptionId] = useState<string | null>(null);

  const handleOptionImageUpload = (optIdx: number, file: File) => {
    setImgErr(null);
    if (!/^image\/(png|jpeg|jpg|gif|webp)$/i.test(file.type)) {
      setImgErr('Chỉ hỗ trợ ảnh PNG, JPG, GIF hoặc WebP.');
      return;
    }
    if (file.size > MAX_OPTION_IMAGE_BYTES) {
      setImgErr('Ảnh phương án vượt quá 2MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const options = config.options || [];
      onChange({
        ...config,
        options: options.map((o, i) => (i === optIdx ? { ...o, imageDataUrl: dataUrl } : o)),
      });
    };
    reader.readAsDataURL(file);
  };

  switch (type) {
    case 'single_choice':
    case 'multiple_choice': {
      const options = config.options || [];
      const moveOption = (from: number, to: number) => {
        if (to < 0 || to >= options.length) return;
        const copy = [...options];
        const [moved] = copy.splice(from, 1);
        copy.splice(to, 0, moved);
        onChange({ ...config, options: relabelOptions(copy) });
      };
      return (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-800">
              Danh sách phương án ({options.length} phương án):
            </span>
            <button
              type="button"
              onClick={() => {
                const label = String.fromCharCode(65 + options.length);
                onChange({
                  ...config,
                  options: [...options, { id: uid('opt'), label, text: '' }],
                });
              }}
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm phương án
            </button>
          </div>
          {imgErr && <p className="text-xs font-medium text-rose-700">{imgErr}</p>}
          <div className="space-y-2">
            {options.map((opt, idx) => (
              <div
                key={opt.id}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-2"
              >
                <div className="flex items-center gap-2">
                  <span className="w-8 h-8 rounded-lg bg-white border border-slate-300 flex items-center justify-center text-sm font-bold text-slate-800 shrink-0">
                    {opt.label}
                  </span>
                  <input
                    type="text"
                    value={opt.text}
                    onChange={(e) => {
                      const val = e.target.value.normalize('NFC');
                      const next = options.map((o, i) =>
                        i === idx ? { ...o, text: val, textHtml: plainTextToRichHtml(val) } : o
                      );
                      onChange({ ...config, options: next });
                    }}
                    placeholder={`Nhập nội dung phương án ${opt.label}...`}
                    className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-base text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={() => setRichOptionId((cur) => (cur === opt.id ? null : opt.id))}
                    className={`px-2 py-1.5 rounded-lg border text-xs font-semibold shrink-0 transition-colors ${
                      richOptionId === opt.id
                        ? 'bg-blue-700 text-white border-blue-700'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-blue-300 hover:text-blue-700'
                    }`}
                    title="Định dạng đậm, nghiêng, phân số, công thức toán cho phương án này"
                  >
                    Định dạng
                  </button>
                  <label
                    className="p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-blue-700 hover:border-blue-300 cursor-pointer shrink-0"
                    title="Chèn hình ảnh cho phương án"
                  >
                    <ImagePlus className="w-4 h-4" />
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleOptionImageUpload(idx, f);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveOption(idx, idx - 1)}
                    className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-900 disabled:opacity-35"
                    title="Đưa phương án lên trên"
                    aria-label="Đưa lên"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === options.length - 1}
                    onClick={() => moveOption(idx, idx + 1)}
                    className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-900 disabled:opacity-35"
                    title="Đưa phương án xuống dưới"
                    aria-label="Đưa xuống"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const remaining = relabelOptions(options.filter((o) => o.id !== opt.id));
                      onChange({
                        ...config,
                        options: remaining,
                        correctOptionIds: (config.correctOptionIds || []).filter((id) => id !== opt.id),
                      });
                    }}
                    className="p-1.5 text-slate-400 hover:text-rose-600"
                    title="Xóa phương án"
                    aria-label="Xóa phương án"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {richOptionId === opt.id && (
                  <div className="pl-10 pt-1">
                    <RichTextEditor
                      compact
                      editorKey={`opt_rt_${opt.id}`}
                      htmlValue={opt.textHtml}
                      plainFallback={opt.text}
                      placeholder={`Định dạng phong phú cho phương án ${opt.label}...`}
                      onChange={(nextHtml, nextPlain) => {
                        const next = options.map((o, i) =>
                          i === idx ? { ...o, text: nextPlain, textHtml: nextHtml } : o
                        );
                        onChange({ ...config, options: next });
                      }}
                    />
                  </div>
                )}

                {opt.imageDataUrl && (
                  <div className="flex items-center gap-2 pl-10">
                    <img
                      src={opt.imageDataUrl}
                      alt={`Ảnh phương án ${opt.label}`}
                      className="h-16 rounded-lg border border-slate-200 bg-white object-contain"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onChange({
                          ...config,
                          options: options.map((o, i) =>
                            i === idx ? { ...o, imageDataUrl: undefined } : o
                          ),
                        })
                      }
                      className="text-xs font-semibold text-rose-600 hover:underline inline-flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" /> Gỡ ảnh
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      );
    }

    case 'true_false': {
      const statements = config.statements || [];
      return (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-800">
              Các phát biểu Đúng / Sai ({statements.length} phát biểu):
            </span>
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...config,
                  statements: [...statements, { id: uid('tf'), text: '' }],
                })
              }
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm phát biểu
            </button>
          </div>
          {statements.map((st, idx) => (
            <div key={st.id} className="flex items-center gap-2">
              <span className="text-sm font-bold text-slate-500 w-6 text-center">{idx + 1}.</span>
              <input
                type="text"
                value={st.text}
                onChange={(e) =>
                  onChange({
                    ...config,
                    statements: statements.map((s, i) =>
                      i === idx ? { ...s, text: e.target.value.normalize('NFC') } : s
                    ),
                  })
                }
                placeholder="Nhập nội dung phát biểu..."
                className="flex-1 min-h-[40px] px-3 py-1.5 rounded-lg border border-slate-300 text-base"
              />
              <button
                type="button"
                onClick={() =>
                  onChange({ ...config, statements: statements.filter((s) => s.id !== st.id) })
                }
                className="p-2 text-slate-400 hover:text-rose-600"
                aria-label="Xóa phát biểu"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      );
    }

    case 'matching':
    case 'image_text_match': {
      const left = config.leftItems || [];
      const right = config.rightItems || [];
      const matches = config.correctMatches || {};
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-800">Nội dung hai cột cần nối:</span>
            <button
              type="button"
              onClick={() => {
                const lId = uid('L');
                const rId = uid('R');
                onChange({
                  ...config,
                  leftItems: [...left, { id: lId, text: `Mục ${left.length + 1}` }],
                  rightItems: [...right, { id: rId, text: `Mô tả ${right.length + 1}` }],
                });
              }}
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm dòng nối
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-500">Cột trái</p>
              {left.map((lItem, idx) => (
                <div key={lItem.id} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={lItem.text}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        leftItems: left.map((x, i) =>
                          i === idx ? { ...x, text: e.target.value.normalize('NFC') } : x
                        ),
                      })
                    }
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const nextMatches = { ...matches };
                      delete nextMatches[lItem.id];
                      onChange({
                        ...config,
                        leftItems: left.filter((x) => x.id !== lItem.id),
                        correctMatches: nextMatches,
                      });
                    }}
                    className="p-1.5 text-slate-400 hover:text-rose-600"
                    aria-label="Xóa mục trái"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-500">Cột phải</p>
              {right.map((rItem, idx) => (
                <div key={rItem.id} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={rItem.text}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        rightItems: right.map((x, i) =>
                          i === idx ? { ...x, text: e.target.value.normalize('NFC') } : x
                        ),
                      })
                    }
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...config,
                        rightItems: right.filter((x) => x.id !== rItem.id),
                      })
                    }
                    className="p-1.5 text-slate-400 hover:text-rose-600"
                    aria-label="Xóa mục phải"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }

    case 'fill_blank': {
      const blanks = config.blanks || [];
      return (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-800">Các ô điền khuyết:</span>
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...config,
                  blanks: [
                    ...blanks,
                    { id: uid('blk'), prompt: `Ô (${blanks.length + 1})`, acceptedAnswers: [] },
                  ],
                })
              }
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm ô trống
            </button>
          </div>
          {blanks.map((b, idx) => (
            <div key={b.id} className="flex items-center gap-2">
              <input
                type="text"
                value={b.prompt}
                onChange={(e) =>
                  onChange({
                    ...config,
                    blanks: blanks.map((x, i) =>
                      i === idx ? { ...x, prompt: e.target.value.normalize('NFC') } : x
                    ),
                  })
                }
                placeholder="Nhãn chỗ trống"
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
              />
              <button
                type="button"
                onClick={() => onChange({ ...config, blanks: blanks.filter((x) => x.id !== b.id) })}
                className="p-2 text-slate-400 hover:text-rose-600"
                aria-label="Xóa ô trống"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      );
    }

    case 'drag_drop': {
      const tokens = config.dragTokens || [];
      const slots = config.dragSlots || [];
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-800">Thẻ kéo thả & Ô đích:</span>
            <button
              type="button"
              onClick={() => {
                const tid = uid('tok');
                onChange({
                  ...config,
                  dragTokens: [...tokens, { id: tid, text: `Thẻ ${tokens.length + 1}` }],
                  dragSlots: [...slots, { id: uid('slot'), label: `Ô đích ${slots.length + 1}` }],
                });
              }}
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm thẻ & ô
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-500">Các ô đích</p>
              {slots.map((slot, idx) => (
                <div key={slot.id} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={slot.label}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        dragSlots: slots.map((s, i) =>
                          i === idx ? { ...s, label: e.target.value.normalize('NFC') } : s
                        ),
                      })
                    }
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...config, dragSlots: slots.filter((s) => s.id !== slot.id) })
                    }
                    className="p-1.5 text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-500">Các thẻ kéo</p>
              {tokens.map((tok, idx) => (
                <div key={tok.id} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={tok.text}
                    onChange={(e) =>
                      onChange({
                        ...config,
                        dragTokens: tokens.map((t, i) =>
                          i === idx ? { ...t, text: e.target.value.normalize('NFC') } : t
                        ),
                      })
                    }
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onChange({ ...config, dragTokens: tokens.filter((t) => t.id !== tok.id) })
                    }
                    className="p-1.5 text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }

    case 'order_words':
    case 'order_images': {
      const items = config.orderItems || [];
      return (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-800">Các thẻ cần sắp xếp:</span>
            <button
              type="button"
              onClick={() => {
                const next = [...items, { id: uid('ord'), text: `Mục ${items.length + 1}` }];
                onChange({ ...config, orderItems: next });
              }}
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm thẻ
            </button>
          </div>
          {items.map((it, idx) => (
            <div key={it.id} className="flex items-center gap-2">
              <span className="w-6 text-center text-sm font-bold text-slate-500">{idx + 1}.</span>
              <input
                type="text"
                value={it.text}
                onChange={(e) =>
                  onChange({
                    ...config,
                    orderItems: items.map((x, i) =>
                      i === idx ? { ...x, text: e.target.value.normalize('NFC') } : x
                    ),
                  })
                }
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
              />
              <button
                type="button"
                onClick={() => {
                  const next = items.filter((x) => x.id !== it.id);
                  onChange({
                    ...config,
                    orderItems: next,
                    correctOrderIds: (config.correctOrderIds || []).filter((id) => id !== it.id),
                  });
                }}
                className="p-1.5 text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      );
    }

    case 'table_complete': {
      const table = config.table || { headers: ['Cột 1', 'Cột 2'], rows: [] };
      return (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-800">Cấu trúc bảng cần hoàn thành:</span>
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...config,
                  table: {
                    ...table,
                    rows: [
                      ...table.rows,
                      {
                        id: uid('row'),
                        cells: [
                          { colIndex: 0, fixedText: `Dòng ${table.rows.length + 1}`, isEditable: false },
                          { colIndex: 1, isEditable: true, expectedAnswer: '' },
                        ],
                      },
                    ],
                  },
                })
              }
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm dòng
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {table.headers.map((h, hIdx) => (
              <input
                key={hIdx}
                type="text"
                value={h}
                onChange={(e) =>
                  onChange({
                    ...config,
                    table: {
                      ...table,
                      headers: table.headers.map((x, i) =>
                        i === hIdx ? e.target.value.normalize('NFC') : x
                      ),
                    },
                  })
                }
                placeholder={`Tiêu đề cột ${hIdx + 1}`}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-sm font-semibold"
              />
            ))}
          </div>
          {table.rows.map((row, rIdx) => (
            <div key={row.id} className="flex items-center gap-2">
              <input
                type="text"
                value={row.cells[0]?.fixedText || ''}
                onChange={(e) =>
                  onChange({
                    ...config,
                    table: {
                      ...table,
                      rows: table.rows.map((r, i) =>
                        i === rIdx
                          ? {
                              ...r,
                              cells: r.cells.map((c, ci) =>
                                ci === 0 ? { ...c, fixedText: e.target.value.normalize('NFC') } : c
                              ),
                            }
                          : r
                      ),
                    },
                  })
                }
                placeholder="Cột gợi ý (cố định)"
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
              />
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...config,
                    table: { ...table, rows: table.rows.filter((r) => r.id !== row.id) },
                  })
                }
                className="p-2 text-slate-400 hover:text-rose-600"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      );
    }

    case 'classify': {
      const cls = config.classify || { groups: [], items: [] };
      return (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-800">Nhóm phân loại & Đối tượng:</span>
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...config,
                  classify: {
                    ...cls,
                    items: [...cls.items, { id: uid('cit'), text: `Đối tượng ${cls.items.length + 1}` }],
                  },
                })
              }
              className="text-sm font-semibold text-blue-700 hover:underline inline-flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Thêm đối tượng
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {cls.groups.map((g, idx) => (
              <input
                key={g.id}
                type="text"
                value={g.title}
                onChange={(e) =>
                  onChange({
                    ...config,
                    classify: {
                      ...cls,
                      groups: cls.groups.map((x, i) =>
                        i === idx ? { ...x, title: e.target.value.normalize('NFC') } : x
                      ),
                    },
                  })
                }
                placeholder={`Tên nhóm ${idx + 1}`}
                className="px-3 py-2 rounded-lg border border-slate-300 text-base font-medium"
              />
            ))}
          </div>
          <div className="space-y-2">
            {cls.items.map((it, idx) => (
              <div key={it.id} className="flex items-center gap-2">
                <input
                  type="text"
                  value={it.text}
                  onChange={(e) =>
                    onChange({
                      ...config,
                      classify: {
                        ...cls,
                        items: cls.items.map((x, i) =>
                          i === idx ? { ...x, text: e.target.value.normalize('NFC') } : x
                        ),
                      },
                    })
                  }
                  className="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-base"
                />
                <button
                  type="button"
                  onClick={() =>
                    onChange({
                      ...config,
                      classify: { ...cls, items: cls.items.filter((x) => x.id !== it.id) },
                    })
                  }
                  className="p-2 text-slate-400 hover:text-rose-600"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      );
    }

    case 'math_fill': {
      const rows = config.mathRows || [];
      return (
        <div className="space-y-2.5">
          <p className="text-sm font-semibold text-slate-800">
            Cấu hình phép tính ({rows.length} dòng) — thiết lập đáp án từng ô trống ở tab Đáp án & Chấm điểm.
          </p>
          {rows.map((row, rIdx) => (
            <div key={rIdx} className="flex flex-wrap items-center gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
              {row.map((cell, cIdx) => (
                <div key={cell.id} className="flex items-center gap-1">
                  {cell.operator && <span className="font-bold text-slate-700">{cell.operator}</span>}
                  <input
                    type="text"
                    value={cell.value || ''}
                    onChange={(e) => {
                      const nextRows = rows.map((r, ri) =>
                        ri === rIdx
                          ? r.map((c, ci) => (ci === cIdx ? { ...c, value: e.target.value } : c))
                          : r
                      );
                      onChange({ ...config, mathRows: nextRows });
                    }}
                    className={`w-16 px-2 py-1.5 rounded-lg border text-center font-mono-tabular text-base ${
                      cell.isBlank
                        ? 'border-blue-400 bg-blue-50 text-blue-900'
                        : 'border-slate-300 bg-white text-slate-800'
                    }`}
                    title={cell.isBlank ? 'Ô học sinh điền (nhập số đáp án)' : 'Số cho sẵn'}
                  />
                </div>
              ))}
            </div>
          ))}
        </div>
      );
    }

    default:
      return (
        <p className="text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
          Học sinh sẽ trả lời trực tiếp trên vùng tương tác <strong>{INTERACTION_META[type].label}</strong>. Thầy/cô có thể nhập đáp án đúng hoặc hướng dẫn chấm ở tab <strong>Đáp án & Chấm điểm</strong>.
        </p>
      );
  }
};

/** TAB 2: Dedicated Answer Key Editor (Component 3) */
const AnswerKeyEditor: React.FC<{
  type: InteractionType;
  config: InteractionConfig;
  answerConfirmed: boolean;
  onChangeConfig: (cfg: InteractionConfig) => void;
  onConfirmChange: (confirmed: boolean) => void;
}> = ({ type, config, answerConfirmed, onChangeConfig, onConfirmChange }) => {
  const autoCapable = INTERACTION_META[type].autoGradable;
  const hasKey = hasAnswerKeyConfigured(type, config);

  const renderKeyWidget = () => {
    switch (type) {
      case 'single_choice':
      case 'multiple_choice': {
        const options = config.options || [];
        const correctIds = new Set(config.correctOptionIds || []);
        const toggle = (id: string) => {
          if (type === 'single_choice') {
            onChangeConfig({ ...config, correctOptionIds: [id] });
          } else {
            const next = new Set(correctIds);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            onChangeConfig({ ...config, correctOptionIds: Array.from(next) });
          }
        };
        if (options.length === 0) {
          return (
            <p className="text-sm text-amber-800">
              Chưa có phương án nào. Hãy thêm phương án ở tab Soạn câu hỏi & Phương án trước.
            </p>
          );
        }
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">
              {type === 'single_choice'
                ? 'Nhấn chọn 1 phương án đúng:'
                : 'Nhấn chọn tất cả các phương án đúng:'}
            </p>
            <div className="space-y-1.5">
              {options.map((opt) => {
                const selected = correctIds.has(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => toggle(opt.id)}
                    className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition-colors flex items-center gap-3 text-base ${
                      selected
                        ? 'bg-emerald-50 border-emerald-600 text-emerald-950 font-semibold'
                        : 'bg-white border-slate-200 text-slate-800 hover:border-emerald-400'
                    }`}
                  >
                    <span
                      className={`w-7 h-7 rounded-lg flex items-center justify-center text-sm font-bold shrink-0 ${
                        selected ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {opt.label}
                    </span>
                    <span className="flex-1">{opt.text || `(Phương án ${opt.label} chưa nhập chữ)`}</span>
                    {selected && <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>
        );
      }

      case 'true_false': {
        const statements = config.statements || [];
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">Chọn Đúng (Đ) hoặc Sai (S) cho từng phát biểu:</p>
            {statements.map((st, idx) => (
              <div
                key={st.id}
                className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 bg-white"
              >
                <span className="text-base text-slate-800 flex-1">
                  <strong>{idx + 1}.</strong> {st.text || '(Chưa nhập phát biểu)'}
                </span>
                <div className="inline-flex gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onChangeConfig({
                        ...config,
                        statements: statements.map((s, i) => (i === idx ? { ...s, correct: true } : s)),
                      })
                    }
                    className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${
                      st.correct === true
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    Đúng
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeConfig({
                        ...config,
                        statements: statements.map((s, i) => (i === idx ? { ...s, correct: false } : s)),
                      })
                    }
                    className={`px-3 py-1.5 rounded-lg text-sm font-bold border ${
                      st.correct === false
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    Sai
                  </button>
                </div>
              </div>
            ))}
          </div>
        );
      }

      case 'matching':
      case 'image_text_match': {
        const left = config.leftItems || [];
        const right = config.rightItems || [];
        const matches = config.correctMatches || {};
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">Ghép cặp đáp án đúng (Trái → Phải):</p>
            {left.map((lItem) => (
              <div key={lItem.id} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-base text-slate-800">
                  {lItem.text}
                </div>
                <select
                  value={matches[lItem.id] || ''}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      correctMatches: { ...matches, [lItem.id]: e.target.value },
                    })
                  }
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-base"
                >
                  <option value="">-- Chọn mục nối đúng --</option>
                  {right.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.text}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        );
      }

      case 'drag_drop': {
        const slots = config.dragSlots || [];
        const tokens = config.dragTokens || [];
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">Chọn thẻ kéo đúng cho từng ô đích:</p>
            {slots.map((slot, idx) => (
              <div key={slot.id} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                <div className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-base text-slate-800">
                  {slot.label}
                </div>
                <select
                  value={slot.correctTokenId || ''}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      dragSlots: slots.map((s, i) =>
                        i === idx ? { ...s, correctTokenId: e.target.value || undefined } : s
                      ),
                    })
                  }
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-base"
                >
                  <option value="">-- Chọn thẻ đúng --</option>
                  {tokens.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.text}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        );
      }

      case 'fill_blank': {
        const blanks = config.blanks || [];
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">
              Nhập đáp án chấp nhận cho từng ô trống (nhiều đáp án cách nhau bằng dấu chấm phẩy ;):
            </p>
            {blanks.map((b, idx) => (
              <div key={b.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <span className="sm:col-span-4 text-sm font-semibold text-slate-700">{b.prompt}:</span>
                <input
                  type="text"
                  value={b.acceptedAnswers.join('; ')}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      blanks: blanks.map((x, i) =>
                        i === idx
                          ? {
                              ...x,
                              acceptedAnswers: e.target.value
                                .normalize('NFC')
                                .split(';')
                                .map((s) => s.trim())
                                .filter(Boolean),
                            }
                          : x
                      ),
                    })
                  }
                  placeholder="Ví dụ: màn hình; màn hình máy tính"
                  className="sm:col-span-8 px-3 py-2 rounded-lg border border-slate-300 text-base"
                />
              </div>
            ))}
          </div>
        );
      }

      case 'order_words':
      case 'order_images': {
        const items = config.orderItems || [];
        const orderIds =
          config.correctOrderIds && config.correctOrderIds.length === items.length
            ? config.correctOrderIds
            : items.map((i) => i.id);
        const orderedItems = orderIds
          .map((id) => items.find((i) => i.id === id))
          .filter((x): x is NonNullable<typeof x> => Boolean(x));

        const moveOrder = (from: number, to: number) => {
          if (to < 0 || to >= orderedItems.length) return;
          const copy = orderedItems.map((x) => x.id);
          const [m] = copy.splice(from, 1);
          copy.splice(to, 0, m);
          onChangeConfig({ ...config, correctOrderIds: copy });
        };

        return (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-slate-700">Thứ tự đáp án chuẩn:</p>
              <button
                type="button"
                onClick={() => onChangeConfig({ ...config, correctOrderIds: items.map((i) => i.id) })}
                className="text-xs font-semibold text-blue-700 hover:underline"
              >
                Lấy theo thứ tự danh sách hiện tại
              </button>
            </div>
            {orderedItems.map((it, idx) => (
              <div
                key={it.id}
                className="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-white"
              >
                <span className="font-mono-tabular font-bold text-emerald-700 w-6">{idx + 1}.</span>
                <span className="flex-1 text-base text-slate-800">{it.text}</span>
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => moveOrder(idx, idx - 1)}
                  className="p-1 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={idx === orderedItems.length - 1}
                  onClick={() => moveOrder(idx, idx + 1)}
                  className="p-1 text-slate-500 hover:text-slate-900 disabled:opacity-30"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        );
      }

      case 'math_fill': {
        const rows = config.mathRows || [];
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">Số đáp án cho các ô trống trong phép tính:</p>
            {rows.map((row, rIdx) => (
              <div key={rIdx} className="flex flex-wrap items-center gap-2">
                {row.map((cell, cIdx) => (
                  <div key={cell.id} className="flex items-center gap-1">
                    {cell.operator && <span className="font-bold">{cell.operator}</span>}
                    {cell.isBlank ? (
                      <input
                        type="text"
                        value={cell.value || ''}
                        onChange={(e) => {
                          const nextRows = rows.map((r, ri) =>
                            ri === rIdx
                              ? r.map((c, ci) => (ci === cIdx ? { ...c, value: e.target.value } : c))
                              : r
                          );
                          onChangeConfig({ ...config, mathRows: nextRows });
                        }}
                        placeholder="?"
                        className="w-16 px-2 py-1.5 rounded-lg border-2 border-emerald-500 bg-emerald-50 text-center font-mono-tabular font-bold text-base"
                      />
                    ) : (
                      <span className="px-2.5 py-1.5 rounded-lg bg-slate-100 font-mono-tabular text-base">
                        {cell.value}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        );
      }

      case 'short_answer':
        return (
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-700">
              Các câu trả lời đúng được chấp nhận (cách nhau bằng dấu chấm phẩy ;):
            </label>
            <input
              type="text"
              value={(config.acceptedShortAnswers || []).join('; ')}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  acceptedShortAnswers: e.target.value
                    .normalize('NFC')
                    .split(';')
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
              placeholder="Ví dụ: bàn phím; phím cách"
              className="w-full px-3 py-2 rounded-lg border border-slate-300 text-base"
            />
          </div>
        );

      case 'table_complete': {
        const table = config.table || { headers: ['Cột 1', 'Cột 2'], rows: [] };
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">Đáp án các ô học sinh cần điền trong bảng:</p>
            {table.rows.map((row, rIdx) => (
              <div key={row.id} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                <span className="text-sm font-semibold text-slate-700">{row.cells[0]?.fixedText}</span>
                <input
                  type="text"
                  value={row.cells[1]?.expectedAnswer || ''}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      table: {
                        ...table,
                        rows: table.rows.map((r, i) =>
                          i === rIdx
                            ? {
                                ...r,
                                cells: r.cells.map((c, ci) =>
                                  ci === 1
                                    ? { ...c, expectedAnswer: e.target.value.normalize('NFC') }
                                    : c
                                ),
                              }
                            : r
                        ),
                      },
                    })
                  }
                  placeholder="Nhập đáp án đúng..."
                  className="px-3 py-2 rounded-lg border border-slate-300 text-base"
                />
              </div>
            ))}
          </div>
        );
      }

      case 'classify': {
        const cls = config.classify || { groups: [], items: [] };
        return (
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-700">Chọn nhóm đúng cho từng đối tượng:</p>
            {cls.items.map((it, idx) => (
              <div key={it.id} className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                <span className="text-base text-slate-800">{it.text}</span>
                <select
                  value={it.correctGroupId || ''}
                  onChange={(e) =>
                    onChangeConfig({
                      ...config,
                      classify: {
                        ...cls,
                        items: cls.items.map((x, i) =>
                          i === idx ? { ...x, correctGroupId: e.target.value || undefined } : x
                        ),
                      },
                    })
                  }
                  className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-base"
                >
                  <option value="">-- Chọn nhóm đúng --</option>
                  {cls.groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        );
      }

      default:
        return (
          <p className="text-sm text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
            Dạng bài <strong>{INTERACTION_META[type].label}</strong> là câu tự luận / thực hành — giáo viên chấm trực tiếp dựa trên hướng dẫn chấm bên dưới.
          </p>
        );
    }
  };

  return (
    <div className="space-y-3">
      {autoCapable && (!answerConfirmed || !hasKey) && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-900">
          Chưa có đáp án được xác nhận.
        </div>
      )}

      {renderKeyWidget()}

      {autoCapable && (
        <label className="flex items-center gap-2.5 pt-1 text-sm font-semibold text-slate-800 cursor-pointer">
          <input
            type="checkbox"
            checked={answerConfirmed}
            onChange={(e) => onConfirmChange(e.target.checked)}
            className="w-4 h-4 accent-emerald-600"
          />
          Xác nhận đáp án đúng (cho phép hệ thống tự chấm khi học sinh nộp bài)
        </label>
      )}
    </div>
  );
};

export const QuestionEditorPanel: React.FC<QuestionEditorPanelProps> = ({
  questions,
  activeQuestionId,
  onSelectQuestion,
  onChangeQuestions,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  selectedPages,
  pdfDoc,
  pdfDocHash,
  editorTab: controlledTab,
  onEditorTabChange,
  ocrTrigger,
  onSaveDraft,
  autoSavedAt,
}) => {
  const [subTab, setSubTab] = useState<'editor' | 'inventory'>('editor');
  const [internalTab, setInternalTab] = useState<QuestionEditorTab>('content');
  const activeEditorTab = controlledTab ?? internalTab;
  const setActiveEditorTab = (tab: QuestionEditorTab) => {
    setInternalTab(tab);
    onEditorTabChange?.(tab);
  };

  const [bulkSelectedIds, setBulkSelectedIds] = useState<string[]>([]);
  const [bulkType, setBulkType] = useState<InteractionType>('multiple_choice');
  const [previewSampleAnswers, setPreviewSampleAnswers] = useState<Record<string, QuestionAnswer>>({});
  const [editingMeta, setEditingMeta] = useState(false);
  const [showMediaDrawer, setShowMediaDrawer] = useState(false);
  const [justSavedNotice, setJustSavedNotice] = useState(false);

  // Regional Vietnamese OCR state (supports full question OR targeted per-component re-OCR)
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrStatus, setOcrStatus] = useState('');
  const [ocrResult, setOcrResult] = useState<{
    target: ReOcrComponentTarget;
    text: string;
    confidence: number;
    croppedImageDataUrl: string;
    suspiciousWords?: string[];
    lines?: PdfTextLine[];
  } | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [reanalyzing, setReanalyzing] = useState(false);
  const [reanalysisPreview, setReanalysisPreview] = useState<ReanalyzeQuestionResult | null>(null);
  const [croppingSnippet, setCroppingSnippet] = useState(false);
  const [pendingTypeSwitch, setPendingTypeSwitch] = useState<{
    questionId: string;
    subQuestionIdx?: number;
    fromType: InteractionType;
    toType: InteractionType;
    previewConfig?: InteractionConfig;
  } | null>(null);
  const lastOcrSeqRef = useRef<number>(0);
  const previewSpeech = useSpeechVN();

  const activeQuestion = useMemo(
    () => questions.find((q) => q.id === activeQuestionId) || questions[0] || null,
    [questions, activeQuestionId]
  );
  const activeIndex = useMemo(
    () => (activeQuestion ? questions.findIndex((q) => q.id === activeQuestion.id) : -1),
    [questions, activeQuestion]
  );

  const inventory = useMemo(() => buildQuestionInventory(questions), [questions]);

  // Clear transient dialogs when switching active question
  useEffect(() => {
    setOcrResult(null);
    setOcrError(null);
    setReanalysisPreview(null);
    setPendingTypeSwitch(null);
    setEditingMeta(false);
    setShowMediaDrawer(Boolean(activeQuestion?.audioDataUrl));
  }, [activeQuestion?.id, activeQuestion?.audioDataUrl]);

  const handleRecropSnippet = async (q: Question) => {
    if (!pdfDoc) return;
    setCroppingSnippet(true);
    setOcrError(null);
    try {
      const dataUrl = await cropPdfRegionToDataUrl(pdfDoc, q.pageNumber, q.region, 2.0);
      updateQuestion(q.id, (cur) => ({
        ...cur,
        sourceImageDataUrl: dataUrl,
      }));
    } catch {
      setOcrError('Không thể chụp lại vùng hình ảnh từ trang PDF.');
    } finally {
      setCroppingSnippet(false);
    }
  };

  const applyInteractionTypeChange = (
    qId: string,
    nextType: InteractionType,
    subIdx?: number,
    skipConfirm = false
  ) => {
    const targetQ = questions.find((item) => item.id === qId);
    if (!targetQ) return;

    if (typeof subIdx === 'number') {
      const sq = targetQ.subQuestions[subIdx];
      if (!sq || sq.interactionType === nextType) return;
      if (!skipConfirm && isIncompatibleTypeSwitch(sq.interactionType, nextType, sq.config)) {
        setPendingTypeSwitch({
          questionId: qId,
          subQuestionIdx: subIdx,
          fromType: sq.interactionType,
          toType: nextType,
        });
        return;
      }
      setPendingTypeSwitch(null);
      updateQuestion(qId, (q) => ({
        ...q,
        subQuestions: q.subQuestions.map((s, i) =>
          i === subIdx
            ? {
                ...s,
                interactionType: nextType,
                config: convertInteractionConfigPreservingContent(
                  s.interactionType,
                  nextType,
                  s.config,
                  s.prompt
                ),
                gradingMode: INTERACTION_META[nextType].autoGradable
                  ? s.gradingMode || 'auto'
                  : 'manual',
                detectionStatus: 'detected',
                needsTypeConfirmation: false,
              }
            : s
        ),
      }));
      return;
    }

    if (targetQ.interactionType === nextType) {
      if (targetQ.needsTypeConfirmation || targetQ.detectionStatus === 'needs_review') {
        updateQuestion(qId, (q) => ({
          ...q,
          needsTypeConfirmation: false,
          detectionStatus: q.hasGarbledVietnamese && !q.teacherVerifiedText ? 'needs_review' : 'detected',
        }));
      }
      return;
    }
    if (!skipConfirm && isIncompatibleTypeSwitch(targetQ.interactionType, nextType, targetQ.config)) {
      const previewConfig = convertInteractionConfigPreservingContent(
        targetQ.interactionType,
        nextType,
        targetQ.config,
        targetQ.prompt,
        targetQ.sourceRecognition
      );
      setPendingTypeSwitch({
        questionId: qId,
        fromType: targetQ.interactionType,
        toType: nextType,
        previewConfig,
      });
      return;
    }
    setPendingTypeSwitch(null);
    const VISUAL_BG_TYPES: InteractionType[] = [
      'circle_target',
      'coloring',
      'image_marker',
      'draw_write',
      'image_text_match',
    ];
    updateQuestion(qId, (q) => {
      const converted = convertInteractionConfigPreservingContent(
        q.interactionType,
        nextType,
        q.config,
        q.prompt,
        q.sourceRecognition
      );
      return {
        ...q,
        previousSnapshot: createQuestionSnapshot(q),
        interactionType: nextType,
        config:
          VISUAL_BG_TYPES.includes(nextType) && !converted.backgroundImageDataUrl && q.sourceImageDataUrl
            ? { ...converted, backgroundImageDataUrl: q.sourceImageDataUrl }
            : converted,
        gradingMode: INTERACTION_META[nextType].autoGradable ? q.gradingMode || 'auto' : 'manual',
        detectionStatus: q.hasGarbledVietnamese && !q.teacherVerifiedText ? 'needs_review' : 'detected',
        needsTypeConfirmation: false,
      };
    });
  };

  /** Section XII: Reanalyze ONLY this question's structure from cached page lines & layout (no full-PDF re-OCR) */
  const handleReanalyzeQuestion = async (q: Question) => {
    setReanalyzing(true);
    setOcrError(null);
    setReanalysisPreview(null);
    try {
      const pageData = await getCachedOrExtractPageForReanalysis(
        pdfDoc || null,
        q.pageNumber,
        pdfDocHash
      );
      const result = reanalyzeQuestionStructure(
        q,
        pageData?.lines || [],
        pageData?.layoutFeatures
      );
      setReanalysisPreview(result);
    } catch (err: unknown) {
      setOcrError(
        err instanceof Error ? err.message : 'Không thể phân tích lại cấu trúc câu hỏi này.'
      );
    } finally {
      setReanalyzing(false);
    }
  };

  const updateQuestion = (qId: string, updater: (q: Question) => Question) => {
    onChangeQuestions(questions.map((q) => (q.id === qId ? updater(q) : q)));
  };

  const COMPONENT_OCR_LABELS: Record<ReOcrComponentTarget, string> = {
    question: 'Toàn câu hỏi',
    stem: 'Câu dẫn / đề bài',
    instruction: 'Yêu cầu làm bài',
    options: 'Phương án trả lời',
    sub_questions: 'Câu hỏi con',
  };

  const computeSubRegionForComponent = (
    q: Question,
    target: ReOcrComponentTarget
  ) => {
    const r = q.region;
    if (target === 'stem') {
      return {
        ...r,
        h: Math.max(4, Math.round(r.h * 0.52 * 10) / 10),
      };
    }
    if (target === 'instruction') {
      return {
        ...r,
        y: Math.min(94, Math.round((r.y + r.h * 0.18) * 10) / 10),
        h: Math.max(3.5, Math.round(r.h * 0.42 * 10) / 10),
      };
    }
    if (target === 'options') {
      return {
        ...r,
        y: Math.min(94, Math.round((r.y + r.h * 0.34) * 10) / 10),
        h: Math.max(4.5, Math.round(r.h * 0.68 * 10) / 10),
      };
    }
    return r;
  };

  const runVietnameseOcrOnQuestion = async (
    q: Question,
    target: ReOcrComponentTarget = 'question'
  ) => {
    if (!pdfDoc) {
      setOcrError('Không tìm thấy tài liệu PDF để nhận diện OCR.');
      return;
    }
    setOcrBusy(true);
    setOcrStatus(`Đang nhận diện lại ${COMPONENT_OCR_LABELS[target].toLowerCase()}...`);
    setOcrError(null);
    setOcrResult(null);
    try {
      const scanRegion = computeSubRegionForComponent(q, target);
      const res = await ocrPdfRegionVietnamese(pdfDoc, q.pageNumber, scanRegion, (status) =>
        setOcrStatus(status)
      );
      if (!res.text) {
        setOcrError('OCR không tìm thấy chữ rõ ràng trong khung hiện tại. Thầy/cô hãy kéo khung bao sát nội dung câu hỏi trên trang PDF rồi thử lại.');
      } else {
        setOcrResult({ ...res, target });
      }
    } catch (err: unknown) {
      setOcrError(err instanceof Error ? err.message : 'Lỗi khi chạy nhận diện OCR tiếng Việt.');
    } finally {
      setOcrBusy(false);
      setOcrStatus('');
    }
  };

  // Trigger OCR when teacher clicks "OCR tiếng Việt" right on the PDF overlay
  useEffect(() => {
    if (!ocrTrigger || ocrTrigger.seq === lastOcrSeqRef.current) return;
    lastOcrSeqRef.current = ocrTrigger.seq;
    const target = questions.find((q) => q.id === ocrTrigger.questionId);
    if (target) {
      setSubTab('editor');
      setActiveEditorTab('content');
      void runVietnameseOcrOnQuestion(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ocrTrigger]);

  const handleAddQuestion = () => {
    const targetPage = activeQuestion?.pageNumber || selectedPages[0] || 1;
    const promptText = 'Nhập nội dung câu hỏi mới theo tài liệu PDF...';
    const newQ: Question = {
      id: uid('q'),
      lessonTitle: activeQuestion?.lessonTitle || 'Bài học',
      pageNumber: targetPage,
      questionNumber: `Câu ${questions.length + 1}`,
      prompt: promptText,
      promptHtml: plainTextToRichHtml(promptText),
      instructionPrompt: '',
      interactionType: 'single_choice',
      subQuestions: [],
      region: { x: 8, y: 20, w: 84, h: 14 },
      config: buildDefaultConfigForType('single_choice', ''),
      points: 1,
      answerConfirmed: false,
      gradingMode: 'auto',
      teacherVerifiedText: true,
      detectionStatus: 'detected',
      confidence: 1,
    };
    onChangeQuestions([...questions, newQ]);
    onSelectQuestion(newQ.id);
    setActiveEditorTab('content');
  };

  const handleDeleteQuestion = (qId: string) => {
    const next = questions.filter((q) => q.id !== qId);
    onChangeQuestions(next);
    if (next[0]) onSelectQuestion(next[0].id);
  };

  const handleAddSubQuestion = (q: Question) => {
    const nextLabel = `${String.fromCharCode(97 + q.subQuestions.length)})`;
    const defaultPrompt = `Nội dung ý ${nextLabel}`;
    const newSub: SubQuestion = {
      id: uid('sq'),
      label: nextLabel,
      prompt: defaultPrompt,
      promptHtml: plainTextToRichHtml(defaultPrompt),
      instructionPrompt: '',
      interactionType: 'single_choice',
      region: { x: q.region.x, y: Math.min(85, q.region.y + 8), w: q.region.w, h: 10 },
      config: buildDefaultConfigForType('single_choice', ''),
      points: 1,
      answerConfirmed: false,
      gradingMode: 'auto',
      teacherVerifiedText: true,
      detectionStatus: 'detected',
      confidence: 1,
    };
    updateQuestion(q.id, (cur) => ({
      ...cur,
      subQuestions: [...cur.subQuestions, newSub],
      points: cur.subQuestions.reduce((s, x) => s + x.points, 0) + newSub.points,
    }));
  };

  /** Split a single question into 2 independent sub-questions a) and b) */
  const handleSplitIntoSubs = (q: Question) => {
    if (q.subQuestions.length > 0) return;
    const sqA: SubQuestion = {
      id: uid('sq'),
      label: 'a)',
      prompt: q.prompt,
      promptHtml: q.promptHtml || plainTextToRichHtml(q.prompt),
      instructionPrompt: q.instructionPrompt,
      interactionType: q.interactionType,
      region: { ...q.region, h: Math.max(6, Math.round(q.region.h / 2)) },
      config: q.config,
      points: Math.max(0.5, q.points / 2),
      answerConfirmed: q.answerConfirmed,
      gradingMode: q.gradingMode,
      gradingGuide: q.gradingGuide,
      sampleComment: q.sampleComment,
      teacherVerifiedText: q.teacherVerifiedText,
      detectionStatus: q.detectionStatus,
      confidence: q.confidence,
    };
    const sqB: SubQuestion = {
      id: uid('sq'),
      label: 'b)',
      prompt: 'Nhập nội dung ý b)...',
      promptHtml: plainTextToRichHtml('Nhập nội dung ý b)...'),
      interactionType: 'short_answer',
      region: {
        ...q.region,
        y: Math.min(88, q.region.y + Math.max(6, Math.round(q.region.h / 2))),
        h: Math.max(6, Math.round(q.region.h / 2)),
      },
      config: buildDefaultConfigForType('short_answer', ''),
      points: Math.max(0.5, q.points / 2),
      answerConfirmed: false,
      gradingMode: 'auto',
      teacherVerifiedText: true,
      detectionStatus: 'detected',
      confidence: 1,
    };
    updateQuestion(q.id, (cur) => ({
      ...cur,
      subQuestions: [sqA, sqB],
      points: sqA.points + sqB.points,
    }));
  };

  /** Merge all sub-questions back into one main question */
  const handleMergeSubs = (q: Question) => {
    if (q.subQuestions.length === 0) return;
    const first = q.subQuestions[0];
    const mergedPrompt = `${q.prompt}\n${q.subQuestions.map((s) => `${s.label} ${s.prompt}`).join('\n')}`;
    updateQuestion(q.id, (cur) => ({
      ...cur,
      prompt: mergedPrompt,
      promptHtml: plainTextToRichHtml(mergedPrompt),
      interactionType: first.interactionType,
      config: first.config,
      subQuestions: [],
      textSource: 'teacher',
      teacherVerifiedText: true,
    }));
  };

  /** Reorder a sub-question up or down without losing its content or answers */
  const handleMoveSubQuestion = (qId: string, fromIdx: number, toIdx: number) => {
    updateQuestion(qId, (cur) => {
      if (toIdx < 0 || toIdx >= cur.subQuestions.length) return cur;
      const copy = [...cur.subQuestions];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return {
        ...cur,
        subQuestions: copy.map((sq, idx) => ({
          ...sq,
          label: /^[a-z]\)$/.test(sq.label.trim()) ? `${String.fromCharCode(97 + idx)})` : sq.label,
        })),
      };
    });
  };

  /** Restore a question to its snapshot taken right before OCR / re-recognition */
  const handleRestorePreviousSnapshot = (q: Question) => {
    if (!q.previousSnapshot) return;
    const snap = q.previousSnapshot;
    updateQuestion(q.id, (cur) => ({
      ...cur,
      contextText: snap.contextText,
      prompt: snap.prompt,
      promptHtml: snap.promptHtml,
      instructionPrompt: snap.instructionPrompt,
      interactionType: snap.interactionType,
      config: snap.config,
      subQuestions: snap.subQuestions,
      textSource: snap.textSource || 'teacher',
      previousSnapshot: undefined,
    }));
  };

  const applyBulkType = () => {
    if (bulkSelectedIds.length === 0) return;
    const idSet = new Set(bulkSelectedIds);
    onChangeQuestions(
      questions.map((q) => {
        if (!idSet.has(q.id)) return q;
        const nextConfig = convertInteractionConfigPreservingContent(
          q.interactionType,
          bulkType,
          q.config,
          q.prompt
        );
        return {
          ...q,
          interactionType: bulkType,
          config: nextConfig,
          gradingMode: INTERACTION_META[bulkType].autoGradable ? q.gradingMode || 'auto' : 'manual',
          detectionStatus: 'detected',
        };
      })
    );
    setBulkSelectedIds([]);
  };

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Editor vs Inventory + Undo/Redo + Add Question */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
        <div className="inline-flex p-1 rounded-xl bg-slate-100">
          <button
            type="button"
            onClick={() => setSubTab('editor')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
              subTab === 'editor' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="w-4 h-4" />
            Trình biên soạn ({questions.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('inventory')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
              subTab === 'inventory' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ClipboardList className="w-4 h-4" />
            Bảng kiểm kê
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <Undo2 className="w-4 h-4" /> Hoàn tác
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <Redo2 className="w-4 h-4" /> Làm lại
          </button>
          <button
            type="button"
            onClick={handleAddQuestion}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
          >
            <Plus className="w-4 h-4" /> Thêm câu hỏi
          </button>
        </div>
      </div>

      {subTab === 'inventory' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="p-3.5 rounded-xl bg-white border border-slate-200">
              <p className="text-xs text-slate-500">Tổng số câu gốc</p>
              <p className="font-mono-tabular text-xl font-bold text-slate-900">{inventory.stats.totalQuestions}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-white border border-slate-200">
              <p className="text-xs text-slate-500">Đã nhận diện</p>
              <p className="font-mono-tabular text-xl font-bold text-emerald-700">{inventory.stats.detectedCount}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-white border border-slate-200">
              <p className="text-xs text-slate-500">Có tương tác</p>
              <p className="font-mono-tabular text-xl font-bold text-blue-700">{inventory.stats.interactiveReadyCount}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-white border border-slate-200">
              <p className="text-xs text-slate-500">Cần xác nhận</p>
              <p className="font-mono-tabular text-xl font-bold text-amber-700">{inventory.stats.needsReviewCount}</p>
            </div>
            <div className="p-3.5 rounded-xl bg-white border border-slate-200">
              <p className="text-xs text-slate-500">Chưa xử lý</p>
              <p className="font-mono-tabular text-xl font-bold text-rose-700">{inventory.stats.unrecognizedCount}</p>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="py-2.5 px-3 font-semibold">Bài</th>
                  <th className="py-2.5 px-3 font-semibold">Trang</th>
                  <th className="py-2.5 px-3 font-semibold">Số câu</th>
                  <th className="py-2.5 px-3 font-semibold">Ý con</th>
                  <th className="py-2.5 px-3 font-semibold">Loại câu hỏi</th>
                  <th className="py-2.5 px-3 font-semibold">Nhận diện</th>
                  <th className="py-2.5 px-3 font-semibold">Tương tác</th>
                  <th className="py-2.5 px-3 font-semibold">Kiểm thử</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {inventory.rows.map((row) => (
                  <tr
                    key={row.questionId}
                    onClick={() => {
                      onSelectQuestion(row.questionId);
                      setSubTab('editor');
                    }}
                    className="hover:bg-blue-50/50 cursor-pointer"
                  >
                    <td className="py-2.5 px-3 text-slate-800 max-w-[180px] truncate">{row.lessonTitle}</td>
                    <td className="py-2.5 px-3 font-mono-tabular">{row.pageNumber}</td>
                    <td className="py-2.5 px-3 font-semibold text-blue-700">{row.questionNumber}</td>
                    <td className="py-2.5 px-3 font-mono-tabular">{row.subQuestionCount}</td>
                    <td className="py-2.5 px-3">{INTERACTION_META[row.interactionType].shortLabel}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`font-medium ${
                          row.detectionStatus === 'detected'
                            ? 'text-emerald-700'
                            : row.detectionStatus === 'needs_review'
                            ? 'text-amber-700'
                            : 'text-rose-700'
                        }`}
                      >
                        {DETECTION_LABEL[row.detectionStatus]}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {row.interactionReady ? 'Đã tạo' : 'Chưa tạo'}
                    </td>
                    <td className="py-2.5 px-3">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateQuestion(row.questionId, (q) => ({ ...q, tested: !q.tested }));
                        }}
                        className={`text-xs font-semibold underline ${
                          row.tested ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {row.tested ? 'Đã kiểm thử' : 'Đánh dấu đã thử'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Bulk Edit Bar */}
          {questions.length > 1 && (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                <CheckSquare className="w-4 h-4 text-blue-700" />
                Sửa hàng loạt ({bulkSelectedIds.length} câu đã chọn):
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <GroupedInteractionTypeSelect
                  value={bulkType}
                  onChange={setBulkType}
                  ariaLabel="Chọn dạng bài áp dụng hàng loạt"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-800"
                />
                <button
                  type="button"
                  disabled={bulkSelectedIds.length === 0}
                  onClick={applyBulkType}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-medium disabled:opacity-40 whitespace-nowrap"
                >
                  Áp dụng dạng bài
                </button>
              </div>
            </div>
          )}

          {/* Question Selector Strip */}
          <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto pb-1">
            {questions.map((q) => {
              const isAct = activeQuestion?.id === q.id;
              const isBulk = bulkSelectedIds.includes(q.id);
              const needsAttention =
                q.detectionStatus === 'needs_review' ||
                (q.hasGarbledVietnamese && !q.teacherVerifiedText);
              return (
                <div
                  key={q.id}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-sm transition-colors ${
                    isAct
                      ? 'bg-blue-700 text-white border-blue-700'
                      : needsAttention
                      ? 'bg-amber-50 text-amber-950 border-amber-300'
                      : 'bg-white text-slate-800 border-slate-200 hover:border-blue-400'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isBulk}
                    onChange={(e) => {
                      if (e.target.checked) setBulkSelectedIds([...bulkSelectedIds, q.id]);
                      else setBulkSelectedIds(bulkSelectedIds.filter((id) => id !== q.id));
                    }}
                    aria-label={`Chọn ${q.questionNumber} để sửa hàng loạt`}
                    className="accent-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => onSelectQuestion(q.id)}
                    className="font-semibold whitespace-nowrap inline-flex items-center gap-1"
                  >
                    {q.questionNumber}
                    <span className="opacity-75 text-xs">tr.{q.pageNumber}</span>
                    {needsAttention && !isAct && (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>

          {!activeQuestion ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
              Chưa có câu hỏi nào. Nhấn <strong>Thêm câu hỏi</strong> để tạo thủ công.
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              {/* Compact Single-Line Question Header: "Câu 1 · Bài 1 · Trang 2" + Edit Pencil + Quiet Status */}
              <div className="px-4 py-3 border-b border-slate-200 bg-white space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <h3 className="text-base font-bold text-slate-900 truncate">
                      {activeQuestion.questionNumber}
                      {activeQuestion.lessonTitle ? ` · ${activeQuestion.lessonTitle}` : ''}
                      {` · Trang ${activeQuestion.pageNumber}`}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setEditingMeta((v) => !v)}
                      className={`p-1.5 rounded-lg border text-xs transition-colors ${
                        editingMeta
                          ? 'bg-blue-50 border-blue-300 text-blue-700'
                          : 'border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50'
                      }`}
                      title="Sửa số câu, bài học và trang nguồn"
                      aria-label="Sửa số câu, bài học và trang nguồn"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-slate-300 select-none">·</span>
                    {activeQuestion.hasGarbledVietnamese && !activeQuestion.teacherVerifiedText ? (
                      <span className="text-xs font-semibold text-amber-700">Cần kiểm tra tiếng Việt</span>
                    ) : activeQuestion.detectionStatus === 'needs_review' ? (
                      <span className="text-xs font-semibold text-amber-700">Cần kiểm tra</span>
                    ) : activeQuestion.answerConfirmed ? (
                      <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Đã xác nhận
                      </span>
                    ) : (
                      <span className="text-xs font-medium text-slate-500">
                        {autoSavedAt ? `Đã lưu ${autoSavedAt}` : 'Đã lưu'}
                      </span>
                    )}
                    {activeQuestion.textSource === 'ocr' && (
                      <span className="text-xs text-slate-500">
                        · OCR{activeQuestion.ocrConfidence ? ` ${activeQuestion.ocrConfidence}%` : ''}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={reanalyzing || ocrBusy}
                      onClick={() => handleReanalyzeQuestion(activeQuestion)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100 hover:border-blue-300 text-xs font-semibold text-blue-800 whitespace-nowrap disabled:opacity-50"
                      title="Phân tích lại cấu trúc câu dẫn, yêu cầu, phương án và dạng bài từ dữ liệu trang đã lưu (không quét lại toàn bộ PDF)"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reanalyzing ? 'animate-spin' : ''}`} />
                      {reanalyzing ? 'Đang phân tích lại...' : 'Phân tích lại cấu trúc câu hỏi'}
                    </button>
                    {pdfDoc && (
                      <button
                        type="button"
                        disabled={ocrBusy || reanalyzing}
                        onClick={() => runVietnameseOcrOnQuestion(activeQuestion)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 text-xs font-semibold text-slate-700 whitespace-nowrap disabled:opacity-50"
                        title="Quét nhận diện lại chữ tiếng Việt (OCR) từ vùng PDF gốc của câu này"
                      >
                        {ocrBusy ? (
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <ScanText className="w-3.5 h-3.5" />
                        )}
                        {ocrBusy ? ocrStatus || 'Đang nhận diện...' : 'OCR tiếng Việt câu này'}
                      </button>
                    )}
                    {activeQuestion.previousSnapshot && (
                      <button
                        type="button"
                        onClick={() => handleRestorePreviousSnapshot(activeQuestion)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap"
                        title="Khôi phục nội dung trước khi nhận diện lại"
                      >
                        <History className="w-3.5 h-3.5" /> Khôi phục bản trước
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteQuestion(activeQuestion.id)}
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                      title="Xóa câu hỏi này"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Xóa
                    </button>
                  </div>
                </div>

                {/* Inline Editable Metadata Drawer (only opens when pencil clicked) */}
                {editingMeta && (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 pt-2.5 border-t border-slate-100">
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Số câu</label>
                      <input
                        type="text"
                        value={activeQuestion.questionNumber}
                        onChange={(e) =>
                          updateQuestion(activeQuestion.id, (q) => ({
                            ...q,
                            questionNumber: e.target.value.normalize('NFC'),
                          }))
                        }
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-semibold"
                      />
                    </div>
                    <div className="sm:col-span-6">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Bài học / Chủ đề</label>
                      <input
                        type="text"
                        value={activeQuestion.lessonTitle}
                        onChange={(e) =>
                          updateQuestion(activeQuestion.id, (q) => ({
                            ...q,
                            lessonTitle: e.target.value.normalize('NFC'),
                          }))
                        }
                        className="w-full px-3 py-1.5 rounded-lg border border-slate-300 text-sm"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Trang nguồn</label>
                      <select
                        value={activeQuestion.pageNumber}
                        onChange={(e) =>
                          updateQuestion(activeQuestion.id, (q) => ({
                            ...q,
                            pageNumber: Number(e.target.value),
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-sm font-mono-tabular"
                      >
                        {selectedPages.map((p) => (
                          <option key={p} value={p}>
                            Trang {p}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}

                {activeQuestion.continuationPages && activeQuestion.continuationPages.length > 0 && (
                  <p className="text-xs font-medium text-blue-700">
                    Câu nối tiếp sang trang {activeQuestion.continuationPages.map((c) => c.pageNumber).join(', ')}
                  </p>
                )}
              </div>

              {/* Clean 3-Tab Navigation: Soạn câu hỏi | Đáp án | Xem thử */}
              <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                <div className="inline-flex p-1 rounded-xl bg-slate-200/75 gap-1">
                  <button
                    type="button"
                    onClick={() => setActiveEditorTab('content')}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                      activeEditorTab === 'content'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-700 hover:text-slate-900'
                    }`}
                  >
                    <FileEdit className="w-4 h-4" />
                    Soạn câu hỏi
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEditorTab('grading')}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                      activeEditorTab === 'grading'
                        ? 'bg-white text-emerald-700 shadow-xs'
                        : 'text-slate-700 hover:text-slate-900'
                    }`}
                  >
                    <Award className="w-4 h-4" />
                    Đáp án
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEditorTab('preview')}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                      activeEditorTab === 'preview'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-700 hover:text-slate-900'
                    }`}
                  >
                    <Eye className="w-4 h-4" />
                    Xem thử
                  </button>
                </div>

                <span className="text-xs font-mono-tabular text-slate-500 hidden sm:inline">
                  Câu {activeIndex + 1}/{questions.length}
                </span>
              </div>

              <div className="p-5 space-y-5">
                {/* Compact Verification Notice (suspicious Vietnamese words + original PDF snippet reference) */}
                {((activeQuestion.hasGarbledVietnamese && !activeQuestion.teacherVerifiedText) ||
                  activeQuestion.detectionStatus === 'needs_review') && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-3 space-y-2.5 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-amber-950 inline-flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                        {activeQuestion.hasGarbledVietnamese && !activeQuestion.teacherVerifiedText
                          ? `Phát hiện từ/ký tự tiếng Việt cần kiểm tra${
                              activeQuestion.garbledSample ? ` ("${activeQuestion.garbledSample}")` : ''
                            } — đối chiếu ảnh PDF gốc hoặc chạy OCR.`
                          : activeQuestion.notes || 'Vui lòng xác nhận dạng bài và nội dung câu hỏi này.'}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {pdfDoc && activeQuestion.hasGarbledVietnamese && !activeQuestion.teacherVerifiedText && (
                          <button
                            type="button"
                            disabled={ocrBusy}
                            onClick={() => runVietnameseOcrOnQuestion(activeQuestion)}
                            className="px-2.5 py-1 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold whitespace-nowrap"
                          >
                            OCR tiếng Việt
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            updateQuestion(activeQuestion.id, (q) => ({
                              ...q,
                              teacherVerifiedText: true,
                              hasGarbledVietnamese: false,
                              suspiciousWords: undefined,
                              needsTypeConfirmation: false,
                              detectionStatus: 'detected',
                            }))
                          }
                          className="px-2.5 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 text-xs font-semibold whitespace-nowrap"
                        >
                          Đã kiểm tra
                        </button>
                      </div>
                    </div>
                    {activeQuestion.hasGarbledVietnamese &&
                      !activeQuestion.teacherVerifiedText &&
                      activeQuestion.suspiciousWords &&
                      activeQuestion.suspiciousWords.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-amber-950">
                          <span className="font-semibold">Từ nghi ngờ sai dấu/ký tự:</span>
                          {activeQuestion.suspiciousWords.slice(0, 8).map((w, i) => (
                            <span
                              key={`${w}_${i}`}
                              className="px-2 py-0.5 rounded bg-white border border-amber-300 font-mono text-amber-950"
                            >
                              {w}
                            </span>
                          ))}
                        </div>
                      )}
                    {activeQuestion.integrityIssues && activeQuestion.integrityIssues.length > 0 && (
                      <div className="space-y-1 text-xs text-amber-950 border-t border-amber-200/70 pt-2">
                        {activeQuestion.integrityIssues.map((iss, idx) => (
                          <p key={idx} className="font-medium">
                            • {iss}
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Per-Component Targeted Re-Recognition Strip (never wipes untouched fields or confirmed answers) */}
                {pdfDoc && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                    <span className="font-semibold text-slate-600 mr-1 inline-flex items-center gap-1">
                      <ScanText className="w-3.5 h-3.5 text-blue-700" />
                      Nhận diện lại từng phần:
                    </span>
                    {(
                      [
                        { id: 'stem' as ReOcrComponentTarget, label: 'Câu dẫn' },
                        { id: 'instruction' as ReOcrComponentTarget, label: 'Yêu cầu' },
                        { id: 'options' as ReOcrComponentTarget, label: 'Phương án' },
                        ...(activeQuestion.subQuestions.length > 0
                          ? [{ id: 'sub_questions' as ReOcrComponentTarget, label: 'Câu hỏi con' }]
                          : []),
                      ]
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={ocrBusy}
                        onClick={() => runVietnameseOcrOnQuestion(activeQuestion, item.id)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:border-blue-400 hover:text-blue-700 font-semibold text-slate-700 disabled:opacity-50 transition-colors"
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Single-Question Structural Reanalysis Preview Card (Section XII) */}
                {reanalysisPreview && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-bold text-indigo-950">
                        Xem trước kết quả phân tích lại cấu trúc câu hỏi
                      </p>
                      <span className="text-xs font-semibold text-indigo-800">
                        Chưa ghi đè dữ liệu hiện tại
                      </span>
                    </div>

                    {(activeQuestion.answerConfirmed || activeQuestion.teacherVerifiedText) && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 font-medium">
                        Lưu ý: Câu hỏi này đã được giáo viên xác nhận nội dung/đáp án. Kết quả mới sẽ chỉ được áp dụng khi thầy/cô bấm "Áp dụng kết quả mới" (và có thể khôi phục bản trước bất cứ lúc nào).
                      </div>
                    )}

                    <div className="rounded-lg bg-white border border-indigo-200/80 p-3 space-y-1.5 text-xs text-slate-700">
                      <p className="font-semibold text-indigo-950">Thay đổi phát hiện:</p>
                      {reanalysisPreview.changes.map((chg, idx) => (
                        <p key={idx}>• {chg}</p>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-1.5">
                        <p className="font-bold text-slate-700">Kết quả hiện tại</p>
                        <p>
                          <span className="font-semibold">Dạng bài:</span>{' '}
                          {INTERACTION_META[activeQuestion.interactionType].label}
                        </p>
                        <p className="line-clamp-3">
                          <span className="font-semibold">Câu dẫn:</span>{' '}
                          {activeQuestion.prompt || '(Trống)'}
                        </p>
                        <p>
                          <span className="font-semibold">Yêu cầu:</span>{' '}
                          {activeQuestion.instructionPrompt || '(Chưa tách)'}
                        </p>
                        <p>
                          <span className="font-semibold">Số mục tương tác:</span>{' '}
                          {activeQuestion.interactionType === 'true_false'
                            ? `${(activeQuestion.config.statements || []).length} phát biểu`
                            : `${(activeQuestion.config.options || []).length} phương án`}
                        </p>
                      </div>

                      <div className="rounded-lg border border-indigo-300 bg-white p-3 space-y-1.5">
                        <p className="font-bold text-indigo-900">Kết quả phân tích mới</p>
                        <p>
                          <span className="font-semibold">Dạng bài:</span>{' '}
                          <span className="text-indigo-800 font-semibold">
                            {INTERACTION_META[reanalysisPreview.candidate.interactionType].label}
                          </span>
                        </p>
                        <p className="line-clamp-3">
                          <span className="font-semibold">Câu dẫn:</span>{' '}
                          {reanalysisPreview.candidate.prompt || '(Trống)'}
                        </p>
                        <p>
                          <span className="font-semibold">Yêu cầu:</span>{' '}
                          {reanalysisPreview.candidate.instructionPrompt || '(Không có riêng)'}
                        </p>
                        <div>
                          <span className="font-semibold">
                            {reanalysisPreview.candidate.interactionType === 'true_false'
                              ? `Phát biểu (${(reanalysisPreview.candidate.config.statements || []).length}):`
                              : `Phương án (${(reanalysisPreview.candidate.config.options || []).length}):`}
                          </span>
                          <ul className="mt-1 space-y-0.5 pl-3 list-disc text-slate-700">
                            {reanalysisPreview.candidate.interactionType === 'true_false'
                              ? (reanalysisPreview.candidate.config.statements || []).slice(0, 6).map((st, i) => (
                                  <li key={st.id || i} className="truncate">
                                    {st.text || '(Trống)'}
                                  </li>
                                ))
                              : (reanalysisPreview.candidate.config.options || []).slice(0, 6).map((opt) => (
                                  <li key={opt.id} className="truncate">
                                    <strong>{opt.label}.</strong> {opt.text || '(Trống)'}
                                  </li>
                                ))}
                          </ul>
                        </div>
                      </div>
                    </div>

                    {!reanalysisPreview.integrity.isValid && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <strong>Lưu ý kiểm tra chéo:</strong>{' '}
                        {reanalysisPreview.integrity.issues.join(' · ')}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          updateQuestion(activeQuestion.id, (q) => ({
                            ...reanalysisPreview.candidate,
                            previousSnapshot: createQuestionSnapshot(q),
                          }));
                          setReanalysisPreview(null);
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-semibold"
                      >
                        Áp dụng kết quả mới
                      </button>
                      <button
                        type="button"
                        onClick={() => setReanalysisPreview(null)}
                        className="px-3.5 py-1.5 rounded-lg border border-indigo-300 bg-white hover:bg-indigo-50 text-indigo-900 text-xs font-semibold"
                      >
                        Giữ kết quả hiện tại
                      </button>
                      <button
                        type="button"
                        onClick={() => setReanalysisPreview(null)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold"
                      >
                        Hủy
                      </button>
                    </div>
                  </div>
                )}

                {/* OCR Result Review Card (never overwrites without teacher confirmation; saves snapshot) */}
                {ocrError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800">
                    {ocrError}
                  </div>
                )}
                {ocrResult && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-bold text-blue-950">
                        Kết quả OCR tiếng Việt · {COMPONENT_OCR_LABELS[ocrResult.target]}
                      </p>
                      <span className="text-xs font-semibold text-blue-800 font-mono-tabular">
                        Độ tin cậy: {Math.round(ocrResult.confidence)}%
                      </span>
                    </div>
                    {ocrResult.croppedImageDataUrl && (
                      <img
                        src={ocrResult.croppedImageDataUrl}
                        alt="Ảnh vùng PDF gốc được quét OCR"
                        className="max-h-36 rounded-lg border border-blue-200 bg-white object-contain"
                      />
                    )}
                    <p className="text-base text-slate-900 bg-white rounded-lg border border-blue-200 p-3 whitespace-pre-line">
                      {ocrResult.text}
                    </p>
                    {ocrResult.suspiciousWords && ocrResult.suspiciousWords.length > 0 && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                        <strong>Cần kiểm tra chính tả tiếng Việt:</strong>{' '}
                        {ocrResult.suspiciousWords.slice(0, 6).join(', ')} (đối chiếu với ảnh PDF gốc phía trên trước khi xác nhận).
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          updateQuestion(activeQuestion.id, (q) => {
                            const snapshot = createQuestionSnapshot(q);
                            const reparsed =
                              ocrResult.target === 'question'
                                ? reparseQuestionFromOcrText(
                                    ocrResult.text,
                                    q,
                                    ocrResult.confidence,
                                    false,
                                    ocrResult.lines
                                  )
                                : reparseComponentFromOcr(
                                    ocrResult.target,
                                    ocrResult.text,
                                    q,
                                    ocrResult.confidence,
                                    ocrResult.lines
                                  );
                            const stillHasViIssues = Boolean(
                              ocrResult.suspiciousWords && ocrResult.suspiciousWords.length > 0
                            );
                            return {
                              ...reparsed,
                              sourceImageDataUrl:
                                ocrResult.target === 'question'
                                  ? ocrResult.croppedImageDataUrl || q.sourceImageDataUrl
                                  : q.sourceImageDataUrl,
                              textSource: 'ocr',
                              previousSnapshot: snapshot,
                              teacherVerifiedText:
                                ocrResult.target === 'question'
                                  ? !stillHasViIssues
                                  : q.teacherVerifiedText,
                              hasGarbledVietnamese:
                                ocrResult.target === 'question'
                                  ? stillHasViIssues
                                  : reparsed.hasGarbledVietnamese,
                            };
                          });
                          setOcrResult(null);
                        }}
                        className="px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold"
                      >
                        {ocrResult.target === 'question'
                          ? 'Áp dụng & tự động điền câu hỏi + phương án'
                          : `Áp dụng chỉ vào ${COMPONENT_OCR_LABELS[ocrResult.target].toLowerCase()} (giữ nguyên phần khác)`}
                      </button>
                      {ocrResult.target === 'question' && (
                        <button
                          type="button"
                          onClick={() => {
                            updateQuestion(activeQuestion.id, (q) => ({
                              ...q,
                              previousSnapshot: createQuestionSnapshot(q),
                              prompt: ocrResult.text,
                              promptHtml: plainTextToRichHtml(ocrResult.text),
                              sourceImageDataUrl:
                                ocrResult.croppedImageDataUrl || q.sourceImageDataUrl,
                              textSource: 'ocr',
                              teacherVerifiedText: true,
                              hasGarbledVietnamese: false,
                            }));
                            setOcrResult(null);
                          }}
                          className="px-3.5 py-1.5 rounded-lg border border-blue-300 bg-white hover:bg-blue-50 text-blue-800 text-xs font-semibold"
                        >
                          Chỉ dán vào đề bài
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setOcrResult(null)}
                        className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold"
                      >
                        Đóng
                      </button>
                    </div>
                  </div>
                )}

                {/* ==================== TAB 1: SOẠN CÂU HỎI (5-PART ORDER) ==================== */}
                {activeEditorTab === 'content' && (
                  <div className="space-y-5">
                    {/* 1. Dạng bài tập (Single Grouped 18-Type Dropdown + Ranked Suggestions when uncertain) */}
                    {activeQuestion.subQuestions.length === 0 && (
                      <div className="space-y-2">
                        <label className="block text-sm font-bold text-slate-800">
                          1. Dạng bài tập
                        </label>
                        <GroupedInteractionTypeSelect
                          value={activeQuestion.interactionType}
                          onChange={(nextType) =>
                            applyInteractionTypeChange(activeQuestion.id, nextType)
                          }
                        />
                        {activeQuestion.needsTypeConfirmation &&
                          activeQuestion.suggestedInteractionTypes &&
                          activeQuestion.suggestedInteractionTypes.length > 0 && (
                            <div className="rounded-xl border border-blue-200 bg-blue-50/60 px-3.5 py-2.5 space-y-2">
                              <p className="text-xs font-semibold text-blue-950">
                                Cần xác nhận dạng bài — chọn nhanh gợi ý phù hợp (giữ nguyên toàn bộ nội dung đã trích xuất):
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {activeQuestion.suggestedInteractionTypes.map((sugType) => {
                                  const isCurrent = activeQuestion.interactionType === sugType;
                                  return (
                                    <button
                                      key={sugType}
                                      type="button"
                                      onClick={() =>
                                        applyInteractionTypeChange(
                                          activeQuestion.id,
                                          sugType,
                                          undefined,
                                          true
                                        )
                                      }
                                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                                        isCurrent
                                          ? 'bg-blue-700 text-white border-blue-700'
                                          : 'bg-white text-slate-800 border-blue-200 hover:border-blue-500 hover:text-blue-700'
                                      }`}
                                    >
                                      {INTERACTION_META[sugType].shortLabel}
                                      {isCurrent ? ' (Xác nhận)' : ''}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                      </div>
                    )}

                    {/* Inline confirmation + target structure preview when switching between incompatible interaction types */}
                    {pendingTypeSwitch && pendingTypeSwitch.questionId === activeQuestion.id && (
                      <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-2.5">
                        <p className="text-sm font-bold text-amber-950">
                          Xác nhận chuyển dạng bài: {INTERACTION_META[pendingTypeSwitch.fromType].label} →{' '}
                          {INTERACTION_META[pendingTypeSwitch.toType].label}
                        </p>
                        <p className="text-xs text-amber-900">
                          Câu dẫn, yêu cầu làm bài và dữ liệu nhận diện gốc vẫn được giữ độc lập (có thể nhấn <strong>Khôi phục bản trước</strong> hoặc <strong>Hoàn tác</strong> nếu cần).
                        </p>
                        {pendingTypeSwitch.previewConfig && (
                          <div className="rounded-lg border border-amber-200 bg-white/90 p-2.5 text-xs text-slate-700 space-y-1">
                            <p className="font-semibold text-slate-800">Xem trước dữ liệu sau khi chuyển:</p>
                            {(pendingTypeSwitch.toType === 'single_choice' ||
                              pendingTypeSwitch.toType === 'multiple_choice') &&
                              pendingTypeSwitch.previewConfig.options && (
                                <ul className="pl-4 list-disc space-y-0.5">
                                  {pendingTypeSwitch.previewConfig.options.slice(0, 6).map((opt) => (
                                    <li key={opt.id} className="truncate">
                                      <strong>{opt.label}.</strong> {opt.text || '(Trống)'}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            {pendingTypeSwitch.toType === 'true_false' &&
                              pendingTypeSwitch.previewConfig.statements && (
                                <ul className="pl-4 list-disc space-y-0.5">
                                  {pendingTypeSwitch.previewConfig.statements.slice(0, 6).map((st, idx) => (
                                    <li key={st.id || idx} className="truncate">
                                      {idx + 1}. {st.text || '(Trống)'}
                                    </li>
                                  ))}
                                </ul>
                              )}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              applyInteractionTypeChange(
                                pendingTypeSwitch.questionId,
                                pendingTypeSwitch.toType,
                                pendingTypeSwitch.subQuestionIdx,
                                true
                              )
                            }
                            className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold"
                          >
                            Xác nhận chuyển dạng
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingTypeSwitch(null)}
                            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold"
                          >
                            Hủy
                          </button>
                        </div>
                      </div>
                    )}

                    {/* 2. Nội dung câu hỏi (kèm tình huống tách riêng nếu có) */}
                    <div className="space-y-2.5">
                      {activeQuestion.contextText !== undefined && (
                        <div className="space-y-1">
                          <label className="block text-xs font-semibold text-slate-600">
                            Tình huống / Ngữ cảnh (trích từ PDF)
                          </label>
                          <textarea
                            rows={2}
                            value={activeQuestion.contextText}
                            onChange={(e) =>
                              updateQuestion(activeQuestion.id, (q) => ({
                                ...q,
                                contextText: e.target.value.normalize('NFC'),
                                textSource: 'teacher',
                                teacherVerifiedText: true,
                              }))
                            }
                            placeholder="Nhập ngữ cảnh hoặc tình huống của câu hỏi..."
                            className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-slate-50/70 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
                          />
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <label className="block text-sm font-bold text-slate-800">
                          {activeQuestion.subQuestions.length === 0 ? '2. Nội dung câu hỏi' : '1. Đề dẫn chung của câu hỏi'}
                        </label>
                        <RichTextEditor
                          editorKey={activeQuestion.id}
                          htmlValue={activeQuestion.promptHtml}
                          plainFallback={activeQuestion.prompt}
                          placeholder="Nhập nội dung câu hỏi, tình huống, phép tính, phân số hoặc chèn hình ảnh..."
                          onChange={(nextHtml, nextPlain) =>
                            updateQuestion(activeQuestion.id, (q) => ({
                              ...q,
                              promptHtml: nextHtml,
                              prompt: nextPlain,
                              textSource: 'teacher',
                              teacherVerifiedText: true,
                              hasGarbledVietnamese: false,
                            }))
                          }
                        />
                      </div>
                    </div>

                    {/* 3. Yêu cầu làm bài (tuỳ chọn) */}
                    <div className="space-y-1">
                      <label className="block text-sm font-bold text-slate-800">
                        {activeQuestion.subQuestions.length === 0
                          ? '3. Yêu cầu làm bài (tuỳ chọn)'
                          : '2. Yêu cầu chung (tuỳ chọn)'}
                      </label>
                      <input
                        type="text"
                        value={activeQuestion.instructionPrompt || ''}
                        onChange={(e) =>
                          updateQuestion(activeQuestion.id, (q) => ({
                            ...q,
                            instructionPrompt: e.target.value.normalize('NFC'),
                            textSource: 'teacher',
                          }))
                        }
                        placeholder='Ví dụ: "Em hãy chọn đáp án đúng nhất." hoặc để trống nếu đã nêu trong đề bài'
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base text-slate-900"
                      />
                    </div>

                    {/* 4. Phương án / Đối tượng tương tác (when single-part question) */}
                    {activeQuestion.subQuestions.length === 0 && (
                      <div className="space-y-3 pt-2 border-t border-slate-100">
                        <span className="block text-sm font-bold text-slate-800">
                          4. Phương án & đối tượng tương tác
                        </span>
                        <QuestionContentConfigEditor
                          type={activeQuestion.interactionType}
                          config={activeQuestion.config}
                          onChange={(cfg) =>
                            updateQuestion(activeQuestion.id, (q) => ({
                              ...q,
                              config: cfg,
                              textSource: 'teacher',
                              teacherVerifiedText: true,
                            }))
                          }
                        />
                      </div>
                    )}

                    {/* Collapsible PDF Snippet & Audio Drawer (keeps editor spacious and scannable) */}
                    <div className="rounded-xl border border-slate-200 bg-slate-50/60 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setShowMediaDrawer((v) => !v)}
                        className="w-full px-3.5 py-2.5 flex items-center justify-between text-left text-sm font-semibold text-slate-700 hover:bg-slate-100/70 transition-colors"
                      >
                        <span className="inline-flex items-center gap-2">
                          <Volume2 className="w-4 h-4 text-slate-500" />
                          Ảnh vùng PDF gốc & Âm thanh bài nghe
                          {activeQuestion.audioDataUrl && (
                            <span className="text-xs font-medium text-blue-700">· Đã đính kèm âm thanh</span>
                          )}
                        </span>
                        {showMediaDrawer ? (
                          <ChevronUp className="w-4 h-4 text-slate-500" />
                        ) : (
                          <ChevronDown className="w-4 h-4 text-slate-500" />
                        )}
                      </button>

                      {showMediaDrawer && (
                        <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-200 space-y-3">
                          <div className="flex flex-wrap items-center gap-2">
                            {pdfDoc && (
                              <button
                                type="button"
                                disabled={croppingSnippet}
                                onClick={() => handleRecropSnippet(activeQuestion)}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-50"
                              >
                                {croppingSnippet ? 'Đang cắt ảnh...' : 'Chụp lại từ vùng PDF hiện tại'}
                              </button>
                            )}
                            {activeQuestion.sourceImageDataUrl &&
                              ['circle_target', 'coloring', 'image_marker', 'draw_write', 'image_text_match'].includes(
                                activeQuestion.interactionType
                              ) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateQuestion(activeQuestion.id, (q) => ({
                                      ...q,
                                      config: {
                                        ...q.config,
                                        backgroundImageDataUrl: q.sourceImageDataUrl,
                                      },
                                    }))
                                  }
                                  className="px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-xs font-semibold text-blue-800"
                                >
                                  Đặt làm ảnh nền tương tác
                                </button>
                              )}
                          </div>

                          {activeQuestion.sourceImageDataUrl && (
                            <img
                              src={activeQuestion.sourceImageDataUrl}
                              alt={`Vùng PDF gốc của ${activeQuestion.questionNumber}`}
                              className="max-h-44 w-full rounded-lg border border-slate-200 bg-white object-contain p-1"
                            />
                          )}

                          {/* Optional teacher-uploaded audio for Tiếng Anh / Âm nhạc / Nghe hiểu */}
                          <div className="pt-2 border-t border-slate-200/80 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-slate-700">
                                Tệp âm thanh bài nghe (MP3 / WAV / M4A, tối đa 5MB)
                              </span>
                              <div className="flex items-center gap-2">
                                <label className="px-3 py-1 rounded-lg border border-blue-200 bg-white hover:bg-blue-50 text-xs font-semibold text-blue-700 cursor-pointer">
                                  {activeQuestion.audioDataUrl ? 'Đổi tệp âm thanh' : 'Đính kèm âm thanh'}
                                  <input
                                    type="file"
                                    accept="audio/mpeg,audio/wav,audio/ogg,audio/mp4,audio/x-m4a,.mp3,.wav,.ogg,.m4a"
                                    className="hidden"
                                    onChange={(e) => {
                                      const f = e.target.files?.[0];
                                      e.target.value = '';
                                      if (!f) return;
                                      if (
                                        !/^audio\/(mpeg|mp3|wav|x-wav|ogg|mp4|x-m4a|aac)$/i.test(f.type) &&
                                        !/\.(mp3|wav|ogg|m4a)$/i.test(f.name)
                                      ) {
                                        setOcrError('Chỉ hỗ trợ tệp âm thanh MP3, WAV, OGG hoặc M4A.');
                                        return;
                                      }
                                      if (f.size > MAX_QUESTION_AUDIO_BYTES) {
                                        setOcrError('Tệp âm thanh vượt quá giới hạn 5MB.');
                                        return;
                                      }
                                      setOcrError(null);
                                      const reader = new FileReader();
                                      reader.onload = () => {
                                        const dataUrl = typeof reader.result === 'string' ? reader.result : '';
                                        if (!dataUrl) return;
                                        updateQuestion(activeQuestion.id, (q) => ({
                                          ...q,
                                          audioDataUrl: dataUrl,
                                          audioFileName: f.name,
                                        }));
                                      };
                                      reader.readAsDataURL(f);
                                    }}
                                  />
                                </label>
                                {activeQuestion.audioDataUrl && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateQuestion(activeQuestion.id, (q) => ({
                                        ...q,
                                        audioDataUrl: undefined,
                                        audioFileName: undefined,
                                      }))
                                    }
                                    className="px-2.5 py-1 rounded-lg border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                                  >
                                    Gỡ âm thanh
                                  </button>
                                )}
                              </div>
                            </div>
                            {activeQuestion.audioDataUrl && (
                              <div className="space-y-1">
                                {activeQuestion.audioFileName && (
                                  <p className="text-xs text-slate-600">{activeQuestion.audioFileName}</p>
                                )}
                                <audio
                                  controls
                                  src={activeQuestion.audioDataUrl}
                                  className="w-full h-9"
                                  preload="metadata"
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 5. Câu hỏi con (chỉ hiển thị chi tiết khi có ý con; câu đơn chỉ hiện nút gọn để thêm/tách) */}
                    <div className="pt-3 border-t border-slate-200 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-bold text-slate-800">
                          {activeQuestion.subQuestions.length > 0
                            ? `Câu hỏi con (${activeQuestion.subQuestions.length} ý độc lập)`
                            : 'Câu hỏi nhiều ý (a, b, c...)'}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          {activeQuestion.subQuestions.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => handleSplitIntoSubs(activeQuestion)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                            >
                              <Split className="w-3.5 h-3.5" /> Tách thành nhiều ý (a, b)
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleAddSubQuestion(activeQuestion)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                              >
                                <Plus className="w-3.5 h-3.5" /> Thêm ý con
                              </button>
                              <button
                                type="button"
                                onClick={() => handleMergeSubs(activeQuestion)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                <Merge className="w-3.5 h-3.5" /> Gộp về 1 câu
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {activeQuestion.subQuestions.length > 0 && (
                        <div className="space-y-4">
                          {activeQuestion.subQuestions.map((sq, sqIdx) => (
                            <div
                              key={sq.id}
                              className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={sq.label}
                                    onChange={(e) =>
                                      updateQuestion(activeQuestion.id, (q) => ({
                                        ...q,
                                        subQuestions: q.subQuestions.map((s, i) =>
                                          i === sqIdx ? { ...s, label: e.target.value } : s
                                        ),
                                      }))
                                    }
                                    className="w-16 px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-sm font-bold text-center"
                                  />
                                  <span className="text-xs font-semibold text-slate-600">
                                    {INTERACTION_META[sq.interactionType].label}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={sqIdx === 0}
                                    onClick={() => handleMoveSubQuestion(activeQuestion.id, sqIdx, sqIdx - 1)}
                                    className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-900 disabled:opacity-35"
                                    title="Đưa ý này lên trên"
                                    aria-label="Đưa ý lên"
                                  >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={sqIdx === activeQuestion.subQuestions.length - 1}
                                    onClick={() => handleMoveSubQuestion(activeQuestion.id, sqIdx, sqIdx + 1)}
                                    className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-slate-900 disabled:opacity-35"
                                    title="Đưa ý này xuống dưới"
                                    aria-label="Đưa ý xuống"
                                  >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateQuestion(activeQuestion.id, (q) => {
                                        const nextSubs = q.subQuestions.filter((s) => s.id !== sq.id);
                                        return {
                                          ...q,
                                          subQuestions: nextSubs,
                                          points:
                                            nextSubs.length > 0
                                              ? nextSubs.reduce((sum, x) => sum + x.points, 0)
                                              : q.points,
                                        };
                                      })
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 rounded-lg"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" /> Xóa ý
                                  </button>
                                </div>
                              </div>

                              <div>
                                <label className="block text-xs font-semibold text-slate-600 mb-1">
                                  Dạng bài của ý {sq.label}
                                </label>
                                <GroupedInteractionTypeSelect
                                  value={sq.interactionType}
                                  onChange={(nextType) =>
                                    applyInteractionTypeChange(activeQuestion.id, nextType, sqIdx)
                                  }
                                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-900"
                                />
                              </div>

                              <RichTextEditor
                                compact
                                editorKey={sq.id}
                                htmlValue={sq.promptHtml}
                                plainFallback={sq.prompt}
                                placeholder={`Nội dung ý ${sq.label}...`}
                                onChange={(nextHtml, nextPlain) =>
                                  updateQuestion(activeQuestion.id, (q) => ({
                                    ...q,
                                    textSource: 'teacher',
                                    subQuestions: q.subQuestions.map((s, i) =>
                                      i === sqIdx
                                        ? {
                                            ...s,
                                            promptHtml: nextHtml,
                                            prompt: nextPlain,
                                            teacherVerifiedText: true,
                                          }
                                        : s
                                    ),
                                  }))
                                }
                              />

                              <input
                                type="text"
                                value={sq.instructionPrompt || ''}
                                onChange={(e) =>
                                  updateQuestion(activeQuestion.id, (q) => ({
                                    ...q,
                                    subQuestions: q.subQuestions.map((s, i) =>
                                      i === sqIdx
                                        ? { ...s, instructionPrompt: e.target.value.normalize('NFC') }
                                        : s
                                    ),
                                  }))
                                }
                                placeholder="Yêu cầu làm bài riêng cho ý này (tuỳ chọn)..."
                                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
                              />

                              <QuestionContentConfigEditor
                                type={sq.interactionType}
                                config={sq.config}
                                onChange={(cfg) =>
                                  updateQuestion(activeQuestion.id, (q) => ({
                                    ...q,
                                    textSource: 'teacher',
                                    subQuestions: q.subQuestions.map((s, i) =>
                                      i === sqIdx ? { ...s, config: cfg } : s
                                    ),
                                  }))
                                }
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* ==================== TAB 2: ĐÁP ÁN & ĐÁNH GIÁ (THÔNG TƯ 27) ==================== */}
                {activeEditorTab === 'grading' && (
                  <div className="space-y-5">
                    {/* Thông tư 27 Evaluation Mode Toggle: Đánh giá bằng nhận xét vs Tính điểm số */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
                      <span className="text-sm font-bold text-slate-800">Hình thức đánh giá câu này:</span>
                      <div className="inline-flex p-1 rounded-xl bg-slate-100 gap-1">
                        {(
                          [
                            { id: 'score', label: 'Tính điểm số' },
                            { id: 'comment', label: 'Đánh giá bằng nhận xét (TT 27)' },
                          ] as { id: EvaluationMode; label: string }[]
                        ).map((mode) => {
                          const currentMode: EvaluationMode = activeQuestion.evaluationMode || 'score';
                          const active = currentMode === mode.id;
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() =>
                                updateQuestion(activeQuestion.id, (q) => ({
                                  ...q,
                                  evaluationMode: mode.id,
                                }))
                              }
                              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                                active
                                  ? 'bg-white text-blue-700 shadow-xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              {mode.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {activeQuestion.subQuestions.length === 0 ? (
                      <>
                        <div className="space-y-3">
                          <h4 className="text-sm font-bold text-slate-900">
                            Đáp án đúng ({INTERACTION_META[activeQuestion.interactionType].label})
                          </h4>
                          <AnswerKeyEditor
                            type={activeQuestion.interactionType}
                            config={activeQuestion.config}
                            answerConfirmed={activeQuestion.answerConfirmed}
                            onChangeConfig={(cfg) =>
                              updateQuestion(activeQuestion.id, (q) => ({ ...q, config: cfg }))
                            }
                            onConfirmChange={(confirmed) =>
                              updateQuestion(activeQuestion.id, (q) => ({
                                ...q,
                                answerConfirmed: confirmed,
                              }))
                            }
                          />
                        </div>

                        <div className="pt-4 border-t border-slate-200 space-y-4">
                          <h4 className="text-sm font-bold text-slate-900">
                            {activeQuestion.evaluationMode === 'comment'
                              ? 'Hướng dẫn đánh giá & Nhận xét mẫu'
                              : 'Điểm số & Hướng dẫn chấm'}
                          </h4>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {activeQuestion.evaluationMode !== 'comment' && (
                              <div>
                                <label className="block text-xs font-semibold text-slate-600 mb-1">
                                  Điểm số của câu hỏi
                                </label>
                                <input
                                  type="number"
                                  min={0}
                                  step={0.25}
                                  value={activeQuestion.points}
                                  onChange={(e) =>
                                    updateQuestion(activeQuestion.id, (q) => ({
                                      ...q,
                                      points: Math.max(0, Number(e.target.value) || 0),
                                    }))
                                  }
                                  className="w-full px-3 py-2 rounded-xl border border-slate-300 text-base font-mono-tabular font-semibold"
                                />
                              </div>
                            )}
                            <div>
                              <label className="block text-xs font-semibold text-slate-600 mb-1">
                                Cách chấm bài
                              </label>
                              <select
                                value={
                                  activeQuestion.gradingMode ||
                                  (INTERACTION_META[activeQuestion.interactionType].autoGradable
                                    ? 'auto'
                                    : 'manual')
                                }
                                onChange={(e) =>
                                  updateQuestion(activeQuestion.id, (q) => ({
                                    ...q,
                                    gradingMode: e.target.value as GradingMode,
                                  }))
                                }
                                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base"
                              >
                                <option value="auto">Tự động đối chiếu đáp án</option>
                                <option value="manual">Giáo viên chấm trực tiếp</option>
                                <option value="hybrid">Kết hợp tự động & giáo viên</option>
                              </select>
                            </div>
                          </div>

                          <div>
                            <label className="block text-xs font-semibold text-slate-600 mb-1">
                              Hướng dẫn chấm / Tiêu chí đánh giá
                            </label>
                            <textarea
                              rows={2}
                              value={activeQuestion.gradingGuide ?? activeQuestion.config.sampleRubric ?? ''}
                              onChange={(e) => {
                                const val = e.target.value.normalize('NFC');
                                updateQuestion(activeQuestion.id, (q) => ({
                                  ...q,
                                  gradingGuide: val,
                                  config: { ...q.config, sampleRubric: val },
                                }));
                              }}
                              placeholder="Nhập tiêu chí chấm điểm hoặc gợi ý đánh giá cho giáo viên..."
                              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base"
                            />
                          </div>

                          <div>
                            <label className="block text-xs font-semibold text-slate-600 mb-1">
                              Nhận xét mẫu gửi học sinh (tuỳ chọn)
                            </label>
                            <input
                              type="text"
                              value={activeQuestion.sampleComment || ''}
                              onChange={(e) =>
                                updateQuestion(activeQuestion.id, (q) => ({
                                  ...q,
                                  sampleComment: e.target.value.normalize('NFC'),
                                }))
                              }
                              placeholder="Ví dụ: Em nắm chắc kiến thức bài học, trình bày rõ ràng!"
                              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base"
                            />
                          </div>
                        </div>
                      </>
                    ) : (
                      /* Multi-part answer keys, per-subquestion score & grading rules */
                      <div className="space-y-4">
                        {activeQuestion.evaluationMode !== 'comment' && (
                          <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5">
                            <span className="text-sm font-semibold text-slate-700">
                              Tổng điểm của {activeQuestion.questionNumber} ({activeQuestion.subQuestions.length} ý):
                            </span>
                            <span className="font-mono-tabular text-lg font-bold text-blue-700">
                              {activeQuestion.points} điểm
                            </span>
                          </div>
                        )}

                        {activeQuestion.subQuestions.map((sq, sqIdx) => (
                          <div
                            key={sq.id}
                            className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                              <div>
                                <p className="text-sm font-bold text-slate-900">
                                  Ý {sq.label} · {INTERACTION_META[sq.interactionType].label}
                                </p>
                                <p className="text-xs text-slate-600 line-clamp-1">{sq.prompt}</p>
                              </div>
                              {activeQuestion.evaluationMode !== 'comment' && (
                                <div className="flex items-center gap-2">
                                  <label className="text-xs font-semibold text-slate-600">Điểm:</label>
                                  <input
                                    type="number"
                                    min={0}
                                    step={0.25}
                                    value={sq.points}
                                    onChange={(e) => {
                                      const pts = Math.max(0, Number(e.target.value) || 0);
                                      updateQuestion(activeQuestion.id, (q) => {
                                        const nextSubs = q.subQuestions.map((s, i) =>
                                          i === sqIdx ? { ...s, points: pts } : s
                                        );
                                        return {
                                          ...q,
                                          subQuestions: nextSubs,
                                          points: nextSubs.reduce((sum, x) => sum + x.points, 0),
                                        };
                                      });
                                    }}
                                    className="w-20 px-2.5 py-1 rounded-lg border border-slate-300 bg-white font-mono-tabular text-sm font-semibold"
                                  />
                                </div>
                              )}
                            </div>

                            <AnswerKeyEditor
                              type={sq.interactionType}
                              config={sq.config}
                              answerConfirmed={sq.answerConfirmed}
                              onChangeConfig={(cfg) =>
                                updateQuestion(activeQuestion.id, (q) => ({
                                  ...q,
                                  subQuestions: q.subQuestions.map((s, i) =>
                                    i === sqIdx ? { ...s, config: cfg } : s
                                  ),
                                }))
                              }
                              onConfirmChange={(confirmed) =>
                                updateQuestion(activeQuestion.id, (q) => ({
                                  ...q,
                                  subQuestions: q.subQuestions.map((s, i) =>
                                    i === sqIdx ? { ...s, answerConfirmed: confirmed } : s
                                  ),
                                }))
                              }
                            />

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-200">
                              <select
                                value={
                                  sq.gradingMode ||
                                  (INTERACTION_META[sq.interactionType].autoGradable ? 'auto' : 'manual')
                                }
                                onChange={(e) =>
                                  updateQuestion(activeQuestion.id, (q) => ({
                                    ...q,
                                    subQuestions: q.subQuestions.map((s, i) =>
                                      i === sqIdx
                                        ? { ...s, gradingMode: e.target.value as GradingMode }
                                        : s
                                    ),
                                  }))
                                }
                                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
                              >
                                <option value="auto">Tự động đối chiếu đáp án</option>
                                <option value="manual">Giáo viên chấm trực tiếp</option>
                                <option value="hybrid">Kết hợp</option>
                              </select>
                              <input
                                type="text"
                                value={sq.gradingGuide || ''}
                                onChange={(e) =>
                                  updateQuestion(activeQuestion.id, (q) => ({
                                    ...q,
                                    subQuestions: q.subQuestions.map((s, i) =>
                                      i === sqIdx
                                        ? { ...s, gradingGuide: e.target.value.normalize('NFC') }
                                        : s
                                    ),
                                  }))
                                }
                                placeholder="Hướng dẫn chấm ý này..."
                                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* ==================== TAB 3: XEM THỬ (GIAO DIỆN HỌC SINH, ẨN ĐÁP ÁN) ==================== */}
                {activeEditorTab === 'preview' && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5">
                      <p className="text-sm font-medium text-slate-700">
                        Đang xem thử theo góc nhìn học sinh (ẩn đáp án đúng).
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          const next = { ...previewSampleAnswers };
                          delete next[activeQuestion.id];
                          for (const sq of activeQuestion.subQuestions) delete next[sq.id];
                          setPreviewSampleAnswers(next);
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-800 whitespace-nowrap"
                      >
                        Làm lại
                      </button>
                    </div>

                    <QuestionInteractionCard
                      question={activeQuestion}
                      answers={previewSampleAnswers}
                      onAnswerChange={(itemId, next) =>
                        setPreviewSampleAnswers((prev) => ({ ...prev, [itemId]: next }))
                      }
                      showCorrectKey={false}
                      speech={previewSpeech}
                    />
                  </div>
                )}
              </div>

              {/* Sticky Bottom Action Bar: Câu trước · Lưu thay đổi · Xem thử · Câu tiếp theo */}
              <div className="sticky bottom-0 z-10 px-4 py-3 bg-white/95 backdrop-blur-xs border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={activeIndex <= 0}
                  onClick={() => {
                    if (activeIndex > 0) onSelectQuestion(questions[activeIndex - 1].id);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 disabled:opacity-40 whitespace-nowrap"
                >
                  <ChevronLeft className="w-4 h-4" /> Câu trước
                </button>

                <div className="flex flex-wrap items-center gap-2">
                  {onSaveDraft && (
                    <button
                      type="button"
                      onClick={() => {
                        onSaveDraft();
                        setJustSavedNotice(true);
                        window.setTimeout(() => setJustSavedNotice(false), 2000);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
                    >
                      <Save className="w-4 h-4" />
                      {justSavedNotice ? 'Đã lưu!' : 'Lưu thay đổi'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setActiveEditorTab(activeEditorTab === 'preview' ? 'content' : 'preview')
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 whitespace-nowrap"
                  >
                    <Eye className="w-4 h-4" />
                    {activeEditorTab === 'preview' ? 'Quay lại soạn' : 'Xem thử'}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={activeIndex < 0 || activeIndex >= questions.length - 1}
                  onClick={() => {
                    if (activeIndex >= 0 && activeIndex < questions.length - 1) {
                      onSelectQuestion(questions[activeIndex + 1].id);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 disabled:opacity-40 whitespace-nowrap"
                >
                  Câu tiếp theo <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
