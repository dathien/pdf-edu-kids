import React from 'react';
import { Check, CheckSquare, Circle, Square } from 'lucide-react';
import type { InteractionConfig, QuestionAnswer } from '../../types/edu';
import { RichTextContent } from '../editor/RichTextEditor';

interface Props {
  config: InteractionConfig;
  answer: QuestionAnswer;
  onChange: (next: QuestionAnswer) => void;
  readOnly?: boolean;
  showCorrectKey?: boolean;
}

export const SingleChoiceInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const selectedId = answer.selectedOptionIds?.[0] || '';
  const options = config.options || [];
  const correctIds = config.correctOptionIds || [];

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {options.map((opt) => {
        const isSelected = selectedId === opt.id;
        const isCorrectKey = showCorrectKey && correctIds.includes(opt.id);
        return (
          <button
            key={opt.id}
            type="button"
            disabled={readOnly}
            onClick={() => onChange({ ...answer, selectedOptionIds: [opt.id] })}
            className={`min-h-[54px] text-left px-4 py-3 rounded-xl border transition-colors flex items-start gap-3 ${
              isSelected
                ? 'bg-blue-50 border-blue-600 text-blue-950'
                : isCorrectKey
                ? 'bg-emerald-50 border-emerald-500 text-emerald-950'
                : 'bg-white border-slate-200 text-slate-800 hover:border-blue-300 hover:bg-slate-50'
            } ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}
          >
            <span
              className={`mt-0.5 w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-sm font-bold border ${
                isSelected
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'bg-slate-50 border-slate-300 text-slate-700'
              }`}
            >
              {opt.label}
            </span>
            <div className="flex-1 space-y-2 min-w-0">
              {opt.imageDataUrl && /^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(opt.imageDataUrl) && (
                <img
                  src={opt.imageDataUrl}
                  alt={`Hình minh họa phương án ${opt.label}`}
                  className="max-h-36 rounded-lg border border-slate-200 object-contain bg-white"
                />
              )}
              <RichTextContent
                html={opt.textHtml}
                fallbackText={opt.text}
                className="text-base leading-snug"
              />
            </div>
            {isSelected ? (
              <Check className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
            ) : (
              <Circle className="w-5 h-5 text-slate-300 shrink-0 mt-0.5" />
            )}
          </button>
        );
      })}
    </div>
  );
};

export const MultipleChoiceInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const selected = new Set(answer.selectedOptionIds || []);
  const options = config.options || [];
  const correctIds = config.correctOptionIds || [];

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange({ ...answer, selectedOptionIds: Array.from(next) });
  };

  return (
    <div className="space-y-2.5">
      <p className="text-sm text-blue-700 font-medium">
        Có thể chọn nhiều đáp án đúng.
      </p>
      <div className="grid grid-cols-1 gap-2.5">
        {options.map((opt) => {
          const isSelected = selected.has(opt.id);
          const isCorrectKey = showCorrectKey && correctIds.includes(opt.id);
          return (
            <button
              key={opt.id}
              type="button"
              disabled={readOnly}
              onClick={() => toggle(opt.id)}
              className={`min-h-[54px] text-left px-4 py-3 rounded-xl border transition-colors flex items-start gap-3 ${
                isSelected
                  ? 'bg-blue-50 border-blue-600 text-blue-950'
                  : isCorrectKey
                  ? 'bg-emerald-50 border-emerald-500 text-emerald-950'
                  : 'bg-white border-slate-200 text-slate-800 hover:border-blue-300 hover:bg-slate-50'
              } ${readOnly ? 'cursor-default' : 'cursor-pointer'}`}
            >
              {isSelected ? (
                <CheckSquare className="w-6 h-6 text-blue-600 shrink-0 mt-0.5" />
              ) : (
                <Square className="w-6 h-6 text-slate-400 shrink-0 mt-0.5" />
              )}
              <span className="font-bold text-slate-700 shrink-0">{opt.label}.</span>
              <div className="flex-1 space-y-2 min-w-0">
                {opt.imageDataUrl && /^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(opt.imageDataUrl) && (
                  <img
                    src={opt.imageDataUrl}
                    alt={`Hình minh họa phương án ${opt.label}`}
                    className="max-h-36 rounded-lg border border-slate-200 object-contain bg-white"
                  />
                )}
                <RichTextContent
                  html={opt.textHtml}
                  fallbackText={opt.text}
                  className="text-base leading-snug"
                />
              </div>
              {isCorrectKey && (
                <span className="text-xs font-semibold text-emerald-700 shrink-0">Đáp án đúng</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const TrueFalseInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const statements = config.statements || [];
  const tfMap = answer.trueFalseMap || {};

  const setVal = (id: string, val: boolean) => {
    onChange({
      ...answer,
      trueFalseMap: { ...tfMap, [id]: val },
    });
  };

  return (
    <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-slate-50 border-b border-slate-200 text-sm text-slate-600">
            <th className="py-3 px-4 font-semibold">Phát biểu</th>
            <th className="py-3 px-3 font-semibold text-center w-24">Đúng (Đ)</th>
            <th className="py-3 px-3 font-semibold text-center w-24">Sai (S)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">
          {statements.map((st, idx) => {
            const val = tfMap[st.id];
            return (
              <tr key={st.id} className="hover:bg-slate-50/70">
                <td className="py-3 px-4 text-base text-slate-800">
                  <span className="font-semibold text-slate-500 mr-2">{idx + 1}.</span>
                  {st.text}
                  {showCorrectKey && typeof st.correct === 'boolean' && (
                    <span className="ml-2 text-xs font-semibold text-emerald-700">
                      (Đáp án: {st.correct ? 'Đúng' : 'Sai'})
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-center">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => setVal(st.id, true)}
                    className={`w-12 h-11 rounded-lg font-bold text-base border transition-colors ${
                      val === true
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'bg-white border-slate-300 text-slate-700 hover:border-emerald-500'
                    }`}
                  >
                    Đ
                  </button>
                </td>
                <td className="py-2.5 px-3 text-center">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => setVal(st.id, false)}
                    className={`w-12 h-11 rounded-lg font-bold text-base border transition-colors ${
                      val === false
                        ? 'bg-rose-600 border-rose-600 text-white'
                        : 'bg-white border-slate-300 text-slate-700 hover:border-rose-500'
                    }`}
                  >
                    S
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
