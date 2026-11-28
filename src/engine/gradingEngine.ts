import type { AnswerMap, ItemGrade, Question, SubQuestion } from '../types/edu';

function normalizeVN(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, ' ');
}

const MANUAL_ONLY_TYPES = new Set([
  'essay',
  'circle_target',
  'coloring',
  'image_marker',
  'draw_write',
]);

export function gradeSingleItem(
  item: Pick<
    Question | SubQuestion,
    'id' | 'interactionType' | 'config' | 'points' | 'answerConfirmed' | 'gradingMode'
  >,
  answers: AnswerMap
): ItemGrade {
  const maxScore = Number(item.points) || 1;
  if (
    MANUAL_ONLY_TYPES.has(item.interactionType) ||
    item.gradingMode === 'manual' ||
    !item.answerConfirmed
  ) {
    return {
      itemId: item.id,
      score: null,
      maxScore,
      autoGraded: false,
      needsManualReview: true,
    };
  }

  const ans = answers[item.id];
  if (!ans) {
    return {
      itemId: item.id,
      score: 0,
      maxScore,
      autoGraded: true,
      isCorrect: false,
      needsManualReview: false,
    };
  }

  const cfg = item.config || {};
  let isCorrect = false;
  let partialRatio: number | null = null;

  switch (item.interactionType) {
    case 'single_choice': {
      const expected = cfg.correctOptionIds?.[0];
      const chosen = ans.selectedOptionIds?.[0];
      if (!expected) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      isCorrect = expected === chosen;
      break;
    }
    case 'multiple_choice': {
      const expected = new Set(cfg.correctOptionIds || []);
      if (expected.size === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      const chosen = new Set(ans.selectedOptionIds || []);
      isCorrect = expected.size === chosen.size && [...expected].every((id) => chosen.has(id));
      break;
    }
    case 'true_false': {
      const statements = (cfg.statements || []).filter((s) => typeof s.correct === 'boolean');
      if (statements.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const st of statements) {
        if (ans.trueFalseMap?.[st.id] === st.correct) right += 1;
      }
      partialRatio = right / statements.length;
      isCorrect = right === statements.length;
      break;
    }
    case 'matching':
    case 'image_text_match': {
      const expected = cfg.correctMatches || {};
      const keys = Object.keys(expected);
      if (keys.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const k of keys) {
        if (ans.matches?.[k] === expected[k]) right += 1;
      }
      partialRatio = right / keys.length;
      isCorrect = right === keys.length;
      break;
    }
    case 'drag_drop': {
      const slots = (cfg.dragSlots || []).filter((s) => s.correctTokenId);
      if (slots.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const s of slots) {
        if (ans.dragAssignments?.[s.id] === s.correctTokenId) right += 1;
      }
      partialRatio = right / slots.length;
      isCorrect = right === slots.length;
      break;
    }
    case 'fill_blank': {
      const blanks = (cfg.blanks || []).filter((b) => b.acceptedAnswers.length > 0);
      if (blanks.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const b of blanks) {
        const val = normalizeVN(ans.blankValues?.[b.id] || '');
        if (b.acceptedAnswers.some((acc) => normalizeVN(acc) === val)) right += 1;
      }
      partialRatio = right / blanks.length;
      isCorrect = right === blanks.length;
      break;
    }
    case 'order_words':
    case 'order_images': {
      const expected = cfg.correctOrderIds || [];
      if (expected.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      const actual = ans.orderedIds || [];
      isCorrect = expected.length === actual.length && expected.every((id, idx) => actual[idx] === id);
      break;
    }
    case 'math_fill': {
      const blanks = (cfg.mathRows || []).flat().filter((c) => c.isBlank && c.value);
      if (blanks.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const c of blanks) {
        if (normalizeVN(ans.mathValues?.[c.id] || '') === normalizeVN(c.value || '')) right += 1;
      }
      partialRatio = right / blanks.length;
      isCorrect = right === blanks.length;
      break;
    }
    case 'short_answer': {
      const accepted = cfg.acceptedShortAnswers || [];
      if (accepted.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      const val = normalizeVN(ans.textValue || '');
      isCorrect = accepted.some((acc) => normalizeVN(acc) === val);
      break;
    }
    case 'table_complete': {
      const expectedCells: { key: string; val: string }[] = [];
      for (const row of cfg.table?.rows || []) {
        for (const c of row.cells) {
          if (c.isEditable && c.expectedAnswer) {
            expectedCells.push({ key: `${row.id}_${c.colIndex}`, val: c.expectedAnswer });
          }
        }
      }
      if (expectedCells.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const cell of expectedCells) {
        if (normalizeVN(ans.tableValues?.[cell.key] || '') === normalizeVN(cell.val)) right += 1;
      }
      partialRatio = right / expectedCells.length;
      isCorrect = right === expectedCells.length;
      break;
    }
    case 'classify': {
      const items = (cfg.classify?.items || []).filter((i) => i.correctGroupId);
      if (items.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const it of items) {
        if (ans.classifyMap?.[it.id] === it.correctGroupId) right += 1;
      }
      partialRatio = right / items.length;
      isCorrect = right === items.length;
      break;
    }
    default:
      return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
  }

  const score =
    partialRatio !== null
      ? Math.round(maxScore * partialRatio * 100) / 100
      : isCorrect
      ? maxScore
      : 0;

  return {
    itemId: item.id,
    score,
    maxScore,
    autoGraded: true,
    isCorrect,
    needsManualReview: false,
  };
}

export function gradeWorksheetAnswers(questions: Question[], answers: AnswerMap) {
  const itemGrades: Record<string, ItemGrade> = {};
  let autoScore = 0;
  let maxScore = 0;
  let manualPendingCount = 0;

  for (const q of questions) {
    if (q.subQuestions.length > 0) {
      for (const sq of q.subQuestions) {
        const g = gradeSingleItem(sq, answers);
        itemGrades[sq.id] = g;
        maxScore += g.maxScore;
        if (g.needsManualReview) manualPendingCount += 1;
        if (typeof g.score === 'number') autoScore += g.score;
      }
    } else {
      const g = gradeSingleItem(q, answers);
      itemGrades[q.id] = g;
      maxScore += g.maxScore;
      if (g.needsManualReview) manualPendingCount += 1;
      if (typeof g.score === 'number') autoScore += g.score;
    }
  }

  return {
    itemGrades,
    autoScore: Math.round(autoScore * 100) / 100,
    maxScore: Math.round(maxScore * 100) / 100,
    manualPendingCount,
  };
}

export function countAnsweredItems(questions: Question[], answers: AnswerMap): {
  answered: number;
  total: number;
} {
  let total = 0;
  let answered = 0;

  const hasAnswer = (id: string) => {
    const a = answers[id];
    if (!a) return false;
    if (a.selectedOptionIds && a.selectedOptionIds.length > 0) return true;
    if (a.trueFalseMap && Object.values(a.trueFalseMap).some((v) => v !== null && v !== undefined)) return true;
    if (a.matches && Object.keys(a.matches).length > 0) return true;
    if (a.dragAssignments && Object.keys(a.dragAssignments).length > 0) return true;
    if (a.blankValues && Object.values(a.blankValues).some((v) => v.trim().length > 0)) return true;
    if (a.orderedIds && a.orderedIds.length > 0) return true;
    if (a.mathValues && Object.values(a.mathValues).some((v) => v.trim().length > 0)) return true;
    if (a.textValue && a.textValue.trim().length > 0) return true;
    if (a.circles && a.circles.length > 0) return true;
    if (a.markers && a.markers.length > 0) return true;
    if (a.canvasDataUrl && a.canvasDataUrl.length > 40) return true;
    if (a.tableValues && Object.values(a.tableValues).some((v) => v.trim().length > 0)) return true;
    if (a.classifyMap && Object.keys(a.classifyMap).length > 0) return true;
    return false;
  };

  for (const q of questions) {
    if (q.subQuestions.length > 0) {
      for (const sq of q.subQuestions) {
        total += 1;
        if (hasAnswer(sq.id)) answered += 1;
      }
    } else {
      total += 1;
      if (hasAnswer(q.id)) answered += 1;
    }
  }
  return { answered, total };
}
