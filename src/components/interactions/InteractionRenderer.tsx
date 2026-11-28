import React from 'react';
import { CheckCircle2, Clock, RotateCcw, Square, Volume2, XCircle } from 'lucide-react';
import type {
  AnswerMap,
  InteractionConfig,
  InteractionType,
  ItemGrade,
  Question,
  QuestionAnswer,
} from '../../types/edu';
import { INTERACTION_META } from '../../types/edu';
import {
  MultipleChoiceInteraction,
  SingleChoiceInteraction,
  TrueFalseInteraction,
} from './ChoiceInteractions';
import { MatchingInteraction } from './MatchingInteractions';
import {
  ClassifyInteraction,
  DragDropInteraction,
  SortableOrderInteraction,
} from './DragDropInteractions';
import {
  EssayInteraction,
  FillBlankInteraction,
  MathFillInteraction,
  ShortAnswerInteraction,
  TableCompleteInteraction,
} from './TextMathTableInteractions';
import {
  CanvasBoardInteraction,
  CircleTargetInteraction,
  ImageMarkerInteraction,
} from './CanvasVisualInteractions';
import { RichTextContent } from '../editor/RichTextEditor';

interface SingleInteractionProps {
  type: InteractionType;
  config: InteractionConfig;
  answer: QuestionAnswer;
  onChange: (next: QuestionAnswer) => void;
  readOnly?: boolean;
  showCorrectKey?: boolean;
}

export const SingleInteractionControl: React.FC<SingleInteractionProps> = ({
  type,
  config,
  answer,
  onChange,
  readOnly,
  showCorrectKey,
}) => {
  switch (type) {
    case 'single_choice':
      return (
        <SingleChoiceInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'multiple_choice':
      return (
        <MultipleChoiceInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'true_false':
      return (
        <TrueFalseInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'matching':
      return (
        <MatchingInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          isImageMode={false}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'image_text_match':
      return (
        <MatchingInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          isImageMode={true}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'drag_drop':
      return (
        <DragDropInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'fill_blank':
      return (
        <FillBlankInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'order_words':
      return (
        <SortableOrderInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          isImageMode={false}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'order_images':
      return (
        <SortableOrderInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          isImageMode={true}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'math_fill':
      return (
        <MathFillInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'short_answer':
      return (
        <ShortAnswerInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'essay':
      return (
        <EssayInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'circle_target':
      return (
        <CircleTargetInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
        />
      );
    case 'coloring':
      return (
        <CanvasBoardInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          mode="coloring"
        />
      );
    case 'image_marker':
      return (
        <ImageMarkerInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
        />
      );
    case 'draw_write':
      return (
        <CanvasBoardInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          mode="draw_write"
        />
      );
    case 'table_complete':
      return (
        <TableCompleteInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
    case 'classify':
      return (
        <ClassifyInteraction
          config={config}
          answer={answer}
          onChange={onChange}
          readOnly={readOnly}
          showCorrectKey={showCorrectKey}
        />
      );
  }
};

function GradeIndicator({ grade }: { grade?: ItemGrade }) {
  if (!grade) return null;
  if (grade.needsManualReview && grade.score === null) {
    return (
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-700">
        <Clock className="w-4 h-4" />
        Chờ giáo viên chấm ({grade.maxScore} điểm)
      </span>
    );
  }
  if (grade.score !== null) {
    const good = grade.score >= grade.maxScore;
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-sm font-semibold ${
          good ? 'text-emerald-700' : 'text-rose-700'
        }`}
      >
        {good ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
        Điểm: {grade.score} / {grade.maxScore}
        {grade.comment ? ` · ${grade.comment}` : ''}
      </span>
    );
  }
  return null;
}

interface QuestionCardProps {
  question: Question;
  answers: AnswerMap;
  onAnswerChange: (itemId: string, next: QuestionAnswer) => void;
  readOnly?: boolean;
  showCorrectKey?: boolean;
  itemGrades?: Record<string, ItemGrade>;
  speech?: {
    isSupported: boolean;
    isSpeaking: boolean;
    hasVietnameseVoice?: boolean;
    voiceError?: string | null;
    clearVoiceError?: () => void;
    speak: (text: string) => void;
    replay: () => void;
    stop: () => void;
  };
  isActive?: boolean;
  onSelectQuestion?: () => void;
}

export const QuestionInteractionCard: React.FC<QuestionCardProps> = ({
  question,
  answers,
  onAnswerChange,
  readOnly,
  showCorrectKey,
  itemGrades,
  speech,
  isActive,
  onSelectQuestion,
}) => {
  const hasSubs = question.subQuestions && question.subQuestions.length > 0;
  const meta = INTERACTION_META[question.interactionType];
  const hasUnverifiedGarbled = Boolean(question.hasGarbledVietnamese && !question.teacherVerifiedText);

  const speakPrompt = () => {
    if (!speech) return;
    if (hasUnverifiedGarbled) {
      speech.speak(
        `${question.questionNumber}. Em hãy quan sát hình ảnh đề bài gốc trên màn hình để làm bài.`
      );
      return;
    }
    const instruction = question.instructionPrompt || meta.instruction;
    const parts: string[] = [
      question.contextText
        ? `${question.questionNumber}. ${question.contextText}. ${question.prompt}`
        : `${question.questionNumber}. ${question.prompt}`,
    ];
    if (instruction) {
      parts.push(`Yêu cầu: ${instruction}`);
    }
    if (hasSubs) {
      for (const sq of question.subQuestions) {
        const sqText = [`Ý ${sq.label} ${sq.prompt}`];
        if (sq.instructionPrompt) sqText.push(sq.instructionPrompt);
        if (
          (sq.interactionType === 'single_choice' || sq.interactionType === 'multiple_choice') &&
          sq.config.options &&
          sq.config.options.length > 0
        ) {
          sqText.push(
            sq.config.options
              .filter((o) => o.text.trim())
              .map((o) => `Phương án ${o.label}: ${o.text}`)
              .join('. ')
          );
        }
        parts.push(sqText.join('. '));
      }
    } else if (
      (question.interactionType === 'single_choice' || question.interactionType === 'multiple_choice') &&
      question.config.options &&
      question.config.options.length > 0
    ) {
      const optSpoken = question.config.options
        .filter((o) => o.text.trim())
        .map((o) => `Phương án ${o.label}: ${o.text}`)
        .join('. ');
      if (optSpoken) parts.push(optSpoken);
    } else if (
      question.interactionType === 'true_false' &&
      question.config.statements &&
      question.config.statements.length > 0
    ) {
      const stSpoken = question.config.statements
        .filter((s) => s.text.trim())
        .map((s, idx) => `Phát biểu ${idx + 1}: ${s.text}`)
        .join('. ');
      if (stSpoken) parts.push(stSpoken);
    }
    speech.speak(parts.join('. '));
  };

  return (
    <div
      onClick={onSelectQuestion}
      className={`rounded-2xl bg-white border p-5 sm:p-6 transition-colors space-y-4 ${
        isActive ? 'border-blue-600 ring-2 ring-blue-100' : 'border-slate-200'
      }`}
    >
      {/* Clean Header & Unboxed Metadata */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1 flex-1 min-w-[220px]">
          <div className="flex flex-wrap items-center gap-2 text-sm text-slate-500">
            <span className="font-semibold text-blue-700">{question.questionNumber}</span>
            <span aria-hidden="true">·</span>
            <span>Trang {question.pageNumber}</span>
            <span aria-hidden="true">·</span>
            <span>{hasSubs ? `Câu hỏi nhiều ý (${question.subQuestions.length} ý)` : meta.label}</span>
            <span aria-hidden="true">·</span>
            {question.evaluationMode === 'comment' ? (
              <span>Đánh giá nhận xét</span>
            ) : (
              <span className="font-mono-tabular">{question.points} điểm</span>
            )}
          </div>
          {hasUnverifiedGarbled && question.sourceImageDataUrl ? (
            <div className="space-y-2 pt-1">
              <img
                src={question.sourceImageDataUrl}
                alt={`Ảnh đề bài gốc ${question.questionNumber}`}
                className="max-h-72 w-auto rounded-xl border border-slate-200 bg-white object-contain"
              />
              <p className="text-xs text-slate-500">
                Đang hiển thị ảnh trang PDF gốc để đảm bảo chính xác dấu tiếng Việt.
              </p>
            </div>
          ) : (
            <>
              {question.contextText && (
                <p className="text-base text-slate-700 leading-relaxed bg-slate-50 rounded-xl px-3.5 py-2 border border-slate-200/80">
                  {question.contextText}
                </p>
              )}
              <div className="text-lg font-semibold text-slate-900 leading-snug">
                <RichTextContent html={question.promptHtml} fallbackText={question.prompt} />
              </div>
              {question.instructionPrompt && (
                <p className="text-base font-medium text-blue-800 pt-0.5">
                  {question.instructionPrompt}
                </p>
              )}
            </>
          )}
        </div>

        {/* Vietnamese Speech Reader Controls (never auto-plays, never falls back to English) */}
        {speech?.isSupported && (
          <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={speakPrompt}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 text-sm font-medium text-slate-700 whitespace-nowrap"
              title="Nghe đọc câu hỏi và hướng dẫn bằng tiếng Việt"
            >
              <Volume2 className="w-4 h-4 text-blue-600" />
              Nghe hướng dẫn
            </button>
            {speech.isSpeaking && (
              <>
                <button
                  type="button"
                  onClick={speech.replay}
                  className="p-2 rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-blue-700"
                  title="Nghe lại"
                  aria-label="Nghe lại"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={speech.stop}
                  className="p-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                  title="Dừng đọc"
                  aria-label="Dừng đọc"
                >
                  <Square className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {speech?.voiceError && (
        <div className="flex items-start justify-between gap-2 text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2">
          <span>{speech.voiceError}</span>
          {speech.clearVoiceError && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                speech.clearVoiceError?.();
              }}
              className="text-xs font-semibold text-amber-800 hover:underline shrink-0"
            >
              Đóng
            </button>
          )}
        </div>
      )}

      {hasUnverifiedGarbled && !question.sourceImageDataUrl && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2">
          Lưu ý: Văn bản trích xuất từ PDF gốc chưa được kiểm tra dấu tiếng Việt — hãy đối chiếu trực tiếp với hình ảnh trang PDF gốc.
        </p>
      )}

      {question.audioDataUrl && (
        <div
          className="rounded-xl border border-blue-200 bg-blue-50/60 px-3.5 py-2.5 space-y-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <p className="text-xs font-semibold text-blue-900">
            Tệp âm thanh bài nghe{question.audioFileName ? `: ${question.audioFileName}` : ''}
          </p>
          <audio controls src={question.audioDataUrl} className="w-full h-10" preload="metadata" />
        </div>
      )}

      {/* Multi-part independent sub-questions OR single question */}
      {hasSubs ? (
        <div className="space-y-5 pt-2 border-t border-slate-100">
          {question.subQuestions.map((sq) => {
            const sqMeta = INTERACTION_META[sq.interactionType];
            return (
              <div key={sq.id} className="space-y-3 pt-2 first:pt-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1 flex-1 min-w-[200px]">
                    <div className="flex items-center gap-2 text-sm text-slate-500">
                      <span className="font-bold text-slate-900">Ý {sq.label}</span>
                      <span aria-hidden="true">·</span>
                      <span>{sqMeta.label}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">{sq.points} điểm</span>
                    </div>
                    <div className="text-base font-medium text-slate-900">
                      <RichTextContent html={sq.promptHtml} fallbackText={sq.prompt} />
                    </div>
                    {sq.instructionPrompt && (
                      <p className="text-base font-medium text-blue-800">{sq.instructionPrompt}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {speech?.isSupported && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          speech.speak(
                            `Ý ${sq.label}. ${sq.prompt}. ${sq.instructionPrompt || sqMeta.instruction}`
                          );
                        }}
                        className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:text-blue-700"
                        title="Nghe ý này"
                        aria-label="Nghe ý này"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                    )}
                    <GradeIndicator grade={itemGrades?.[sq.id]} />
                  </div>
                </div>
                {sq.audioDataUrl && (
                  <div
                    className="rounded-xl border border-blue-200 bg-blue-50/60 px-3 py-2 space-y-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <p className="text-xs font-semibold text-blue-900">
                      Âm thanh ý {sq.label}
                      {sq.audioFileName ? `: ${sq.audioFileName}` : ''}
                    </p>
                    <audio controls src={sq.audioDataUrl} className="w-full h-9" preload="metadata" />
                  </div>
                )}
                <SingleInteractionControl
                  type={sq.interactionType}
                  config={sq.config}
                  answer={answers[sq.id] || {}}
                  onChange={(next) => onAnswerChange(sq.id, next)}
                  readOnly={readOnly}
                  showCorrectKey={showCorrectKey}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-3 pt-1">
          <SingleInteractionControl
            type={question.interactionType}
            config={question.config}
            answer={answers[question.id] || {}}
            onChange={(next) => onAnswerChange(question.id, next)}
            readOnly={readOnly}
            showCorrectKey={showCorrectKey}
          />
          <GradeIndicator grade={itemGrades?.[question.id]} />
        </div>
      )}
    </div>
  );
};
