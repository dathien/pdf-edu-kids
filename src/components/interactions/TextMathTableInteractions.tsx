import React from 'react';
import type { InteractionConfig, QuestionAnswer } from '../../types/edu';

interface Props {
  config: InteractionConfig;
  answer: QuestionAnswer;
  onChange: (next: QuestionAnswer) => void;
  readOnly?: boolean;
  showCorrectKey?: boolean;
}

/** 7. Điền chữ, từ, số */
export const FillBlankInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const blanks = config.blanks || [{ id: 'b1', prompt: 'Ô điền đáp án', acceptedAnswers: [] }];
  const vals = answer.blankValues || {};

  return (
    <div className="space-y-3">
      {blanks.map((b, idx) => (
        <div key={b.id} className="flex flex-col sm:flex-row sm:items-center gap-2">
          <label className="text-base font-medium text-slate-700 sm:min-w-[180px]">
            {b.prompt || `Chỗ trống ${idx + 1}`}:
          </label>
          <input
            type="text"
            disabled={readOnly}
            value={vals[b.id] || ''}
            onChange={(e) =>
              onChange({
                ...answer,
                blankValues: { ...vals, [b.id]: e.target.value },
              })
            }
            placeholder="Nhập chữ, từ hoặc số..."
            className="flex-1 min-h-[46px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
          />
          {showCorrectKey && b.acceptedAnswers.length > 0 && (
            <span className="text-sm font-medium text-emerald-700">
              Đáp án: {b.acceptedAnswers.join(' / ')}
            </span>
          )}
        </div>
      ))}
    </div>
  );
};

/** 10. Điền số vào phép tính */
export const MathFillInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const rows = config.mathRows || [];
  const vals = answer.mathValues || {};

  return (
    <div className="space-y-3">
      {rows.map((row, rIdx) => (
        <div
          key={rIdx}
          className="flex flex-wrap items-center gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200"
        >
          {row.map((cell) => {
            if (cell.isBlank) {
              return (
                <div key={cell.id} className="inline-flex flex-col items-center">
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={readOnly}
                    value={vals[cell.id] || ''}
                    onChange={(e) =>
                      onChange({
                        ...answer,
                        mathValues: { ...vals, [cell.id]: e.target.value },
                      })
                    }
                    placeholder="?"
                    aria-label="Điền số vào phép tính"
                    className="w-20 h-12 text-center font-mono-tabular text-xl font-bold rounded-xl border-2 border-blue-500 bg-white text-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:bg-slate-100"
                  />
                  {showCorrectKey && cell.value && (
                    <span className="text-xs font-semibold text-emerald-700 mt-1">
                      Đáp án: {cell.value}
                    </span>
                  )}
                </div>
              );
            }
            return (
              <span
                key={cell.id}
                className="font-mono-tabular text-xl font-bold text-slate-800 px-1.5"
              >
                {cell.operator || cell.value}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
};

/** 11. Trả lời ngắn */
export const ShortAnswerInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  return (
    <div className="space-y-2">
      <input
        type="text"
        disabled={readOnly}
        value={answer.textValue || ''}
        onChange={(e) => onChange({ ...answer, textValue: e.target.value })}
        placeholder="Nhập câu trả lời ngắn gọn của em..."
        className="w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
      />
      {showCorrectKey && config.acceptedShortAnswers && config.acceptedShortAnswers.length > 0 && (
        <p className="text-sm text-emerald-700 font-medium">
          Đáp án chấp nhận: {config.acceptedShortAnswers.join(' / ')}
        </p>
      )}
    </div>
  );
};

/** 12. Tự luận */
export const EssayInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  return (
    <div className="space-y-2">
      <textarea
        rows={4}
        disabled={readOnly}
        value={answer.textValue || ''}
        onChange={(e) => onChange({ ...answer, textValue: e.target.value })}
        placeholder="Viết câu trả lời đầy đủ của em vào đây..."
        className="w-full px-4 py-3 rounded-xl border border-slate-300 bg-white text-base text-slate-900 leading-relaxed focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50"
      />
      {showCorrectKey && config.sampleRubric && (
        <p className="text-sm text-slate-600">
          <span className="font-semibold text-slate-800">Gợi ý chấm: </span>
          {config.sampleRubric}
        </p>
      )}
    </div>
  );
};

/** 17. Hoàn thành bảng */
export const TableCompleteInteraction: React.FC<Props> = ({
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  const table = config.table;
  const vals = answer.tableValues || {};

  if (!table) {
    return <p className="text-sm text-slate-500">Bảng chưa được cấu hình cột/dòng.</p>;
  }

  return (
    <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
      <table className="w-full text-left border-collapse">
        <thead>
          <tr className="bg-slate-50 border-b border-slate-200">
            {table.headers.map((h, i) => (
              <th key={i} className="py-3 px-4 text-sm font-semibold text-slate-700 border-r last:border-r-0 border-slate-200">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">
          {table.rows.map((row) => (
            <tr key={row.id}>
              {row.cells.map((cell) => {
                const cellKey = `${row.id}_${cell.colIndex}`;
                return (
                  <td
                    key={cellKey}
                    className="py-2.5 px-3 border-r last:border-r-0 border-slate-200 align-top"
                  >
                    {cell.isEditable ? (
                      <div className="space-y-1">
                        <input
                          type="text"
                          disabled={readOnly}
                          value={vals[cellKey] || ''}
                          onChange={(e) =>
                            onChange({
                              ...answer,
                              tableValues: { ...vals, [cellKey]: e.target.value },
                            })
                          }
                          placeholder="Điền vào ô..."
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-lg border border-slate-300 text-base text-slate-900 focus:outline-none focus:border-blue-600 disabled:bg-slate-50"
                        />
                        {showCorrectKey && cell.expectedAnswer && (
                          <span className="block text-xs font-medium text-emerald-700">
                            Đáp án: {cell.expectedAnswer}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-base text-slate-800 block py-1.5">
                        {cell.fixedText}
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
