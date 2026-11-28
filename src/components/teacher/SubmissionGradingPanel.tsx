import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Eye,
  Inbox,
  Save,
  Send,
} from 'lucide-react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  SUBMISSION_STATUS_LABEL,
  type Assignment,
  type Classroom,
  type ItemGrade,
  type SubmissionRecord,
  type SubmissionStatus,
  type Worksheet,
} from '../../types/edu';
import { teacherSubmissionApi, worksheetApi } from '../../services/api';
import { getPdfOffline, savePdfOffline } from '../../storage/offlineDb';
import { loadPdfDocument } from '../../pdf/pdfParser';
import { exportAnsweredPdf } from '../../pdf/pdfExporter';
import { PdfPageViewer } from '../pdf/PdfPageViewer';
import { QuestionInteractionCard } from '../interactions/InteractionRenderer';

interface Props {
  classes: Classroom[];
  assignments: Assignment[];
  worksheets: Worksheet[];
  submissions: SubmissionRecord[];
  onRefreshSubmissions: () => Promise<void>;
}

export const SubmissionGradingPanel: React.FC<Props> = ({
  classes,
  assignments,
  worksheets,
  submissions,
  onRefreshSubmissions,
}) => {
  const [filterClassId, setFilterClassId] = useState<string>('');
  const [filterAssignmentId, setFilterAssignmentId] = useState<string>('');
  const [activeSubmissionId, setActiveSubmissionId] = useState<string | null>(null);

  // Active grading state
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [gradesDraft, setGradesDraft] = useState<Record<string, ItemGrade>>({});
  const [teacherComment, setTeacherComment] = useState('');
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const filteredAssignments = useMemo(
    () => (filterClassId ? assignments.filter((a) => a.classId === filterClassId) : assignments),
    [assignments, filterClassId]
  );

  const selectedAssignment =
    filteredAssignments.find((a) => a.id === filterAssignmentId) || filteredAssignments[0] || null;

  const selectedClass = selectedAssignment
    ? classes.find((c) => c.id === selectedAssignment.classId) || null
    : classes.find((c) => c.id === filterClassId) || null;

  const rosterRows = useMemo(() => {
    if (!selectedAssignment || !selectedClass) return [];
    const targetIds = selectedAssignment.targetStudentIds
      ? new Set(selectedAssignment.targetStudentIds)
      : null;
    const students = selectedClass.students.filter((st) => (!targetIds ? true : targetIds.has(st.id)));
    return students.map((st) => {
      const sub = submissions.find(
        (s) => s.assignmentId === selectedAssignment.id && s.studentId === st.id
      );
      const status: SubmissionStatus = sub ? sub.status : 'not_started';
      return { student: st, submission: sub || null, status };
    });
  }, [selectedAssignment, selectedClass, submissions]);

  const activeSubmission = useMemo(
    () => submissions.find((s) => s.id === activeSubmissionId) || null,
    [submissions, activeSubmissionId]
  );

  const activeWorksheet = useMemo(() => {
    if (!activeSubmission) return null;
    const linkedAssignment = assignments.find((a) => a.id === activeSubmission.assignmentId);
    if (linkedAssignment?.snapshotWorksheet) {
      return linkedAssignment.snapshotWorksheet;
    }
    return worksheets.find((w) => w.id === activeSubmission.worksheetId) || null;
  }, [assignments, worksheets, activeSubmission]);

  // Load PDF when opening a submission to grade
  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!activeSubmission || !activeWorksheet) {
        setPdfDoc(null);
        setPdfBytes(null);
        return;
      }
      setGradesDraft(activeSubmission.itemGrades || {});
      setTeacherComment(activeSubmission.teacherComment || '');
      setCurrentPage(activeWorksheet.selectedPages[0] || 1);
      setNotice(null);

      try {
        let local = await getPdfOffline(activeWorksheet.pdfId);
        let bytes = local?.data;
        if (!bytes) {
          bytes = await worksheetApi.downloadPdf(activeWorksheet.pdfId, 'teacher');
          await savePdfOffline({
            id: activeWorksheet.pdfId,
            name: activeWorksheet.pdfName,
            size: bytes.byteLength,
            pageCount: activeWorksheet.totalPages,
            data: bytes,
            createdAt: new Date().toISOString(),
          });
        }
        if (cancelled) return;
        setPdfBytes(bytes);
        const loaded = await loadPdfDocument(bytes);
        if (!cancelled) setPdfDoc(loaded.doc);
      } catch (err) {
        console.error('Failed loading submission PDF:', err);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [activeSubmission, activeWorksheet]);

  const computedTotal = useMemo(() => {
    const vals = Object.values(gradesDraft) as ItemGrade[];
    let sum = 0;
    let max = 0;
    for (const g of vals) {
      max += g.maxScore;
      if (typeof g.score === 'number') sum += g.score;
    }
    return {
      score: Math.round(sum * 100) / 100,
      max: Math.round(max * 100) / 100,
    };
  }, [gradesDraft]);

  const handleSaveGrade = async (publish: boolean) => {
    if (!activeSubmission) return;
    setSaving(true);
    setNotice(null);
    try {
      await teacherSubmissionApi.grade(activeSubmission.id, {
        itemGrades: gradesDraft,
        finalScore: computedTotal.score,
        teacherComment,
        published: publish,
      });
      await onRefreshSubmissions();
      setNotice(
        publish
          ? 'Đã lưu điểm và công bố kết quả cho học sinh và phụ huynh.'
          : 'Đã lưu kết quả chấm (chưa công bố).'
      );
    } catch (err: unknown) {
      setNotice(err instanceof Error ? err.message : 'Lỗi khi lưu điểm.');
    } finally {
      setSaving(false);
    }
  };

  const handleExportGradedPdf = async () => {
    if (!activeSubmission || !activeWorksheet || !pdfBytes) return;
    setExporting(true);
    try {
      const outBytes = await exportAnsweredPdf({
        originalPdfBytes: pdfBytes,
        worksheet: activeWorksheet,
        answers: activeSubmission.answers,
        studentName: activeSubmission.studentName,
        className: activeSubmission.className,
        itemGrades: gradesDraft,
        finalScore: computedTotal.score,
        maxScore: computedTotal.max || activeSubmission.maxScore,
        teacherComment,
      });
      const blob = new Blob([outBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `DaCham_${(activeSubmission.studentName || 'HocSinh').replace(/\s+/g, '_')}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  // --- GRADING DETAIL VIEW ---
  if (activeSubmission && activeWorksheet) {
    const questionsOnPage = activeWorksheet.questions.filter((q) => q.pageNumber === currentPage);

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setActiveSubmissionId(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50"
            >
              <ArrowLeft className="w-4 h-4" /> Quay lại hộp thu bài
            </button>
            <div>
              <h3 className="text-lg font-bold text-slate-900">
                Bài làm của {activeSubmission.studentName} ({activeSubmission.className})
              </h3>
              <p className="text-sm text-slate-500">
                {activeWorksheet.title} · Tổng điểm tạm tính:{' '}
                <strong className="font-mono-tabular text-blue-700">
                  {computedTotal.score} / {computedTotal.max || activeSubmission.maxScore}
                </strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting || !pdfBytes}
              onClick={handleExportGradedPdf}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              {exporting ? 'Đang xuất PDF...' : 'Xuất PDF đã chấm'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSaveGrade(false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-sm font-semibold text-blue-800"
            >
              <Save className="w-4 h-4" /> Lưu chấm
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSaveGrade(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
            >
              <Send className="w-4 h-4" /> Lưu & Công bố kết quả
            </button>
          </div>
        </div>

        {notice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
            {notice}
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Original PDF page */}
          <div className="xl:col-span-6 xl:sticky xl:top-4">
            <PdfPageViewer
              pdfDoc={pdfDoc}
              pageNumber={currentPage}
              availablePages={activeWorksheet.selectedPages}
              onPageChange={setCurrentPage}
              questionsOnPage={questionsOnPage}
            />
          </div>

          {/* Right: Student answers + Per-item / Per-subquestion grading */}
          <div className="xl:col-span-6 space-y-5">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
              <label className="block text-sm font-bold text-slate-900">
                Nhận xét chung của giáo viên cho học sinh:
              </label>
              <textarea
                rows={3}
                value={teacherComment}
                onChange={(e) => setTeacherComment(e.target.value)}
                placeholder="VD: Em làm rất tốt phần nối và trắc nghiệm, cần chú ý trình bày rõ hơn ở câu tự luận nhé!"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base"
              />
            </div>

            {activeWorksheet.questions.map((q) => {
              const items =
                q.subQuestions.length > 0
                  ? q.subQuestions.map((sq) => ({
                      id: sq.id,
                      label: `${q.questionNumber} - Ý ${sq.label}`,
                      max: sq.points,
                      guide: sq.gradingGuide || sq.config.sampleRubric,
                      sampleComment: sq.sampleComment,
                    }))
                  : [
                      {
                        id: q.id,
                        label: q.questionNumber,
                        max: q.points,
                        guide: q.gradingGuide || q.config.sampleRubric,
                        sampleComment: q.sampleComment,
                      },
                    ];

              return (
                <div key={q.id} className="space-y-3">
                  <QuestionInteractionCard
                    question={q}
                    answers={activeSubmission.answers}
                    onAnswerChange={() => {}}
                    readOnly
                    showCorrectKey
                    itemGrades={gradesDraft}
                    onSelectQuestion={() => setCurrentPage(q.pageNumber)}
                  />
                  {/* Per-item manual/override score controls + teacher grading guide */}
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                    {items.map((it) => {
                      const g = gradesDraft[it.id] || {
                        itemId: it.id,
                        score: null,
                        maxScore: it.max,
                        autoGraded: false,
                        needsManualReview: true,
                      };
                      return (
                        <div key={it.id} className="space-y-1.5">
                          {it.guide && (
                            <p className="text-xs text-slate-600 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
                              <strong>Hướng dẫn chấm ({it.label}):</strong> {it.guide}
                            </p>
                          )}
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="text-sm font-bold text-slate-800 min-w-[110px]">{it.label}:</span>
                            <input
                              type="number"
                              min={0}
                              max={g.maxScore}
                              step={0.25}
                              value={g.score === null ? '' : g.score}
                              onChange={(e) => {
                                const val = e.target.value === '' ? null : Number(e.target.value);
                                setGradesDraft((prev) => ({
                                  ...prev,
                                  [it.id]: {
                                    ...g,
                                    score: val,
                                    needsManualReview: val === null,
                                    isCorrect: val !== null ? val >= g.maxScore : undefined,
                                  },
                                }));
                              }}
                              placeholder="Điểm"
                              className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-mono-tabular text-sm"
                            />
                            <span className="text-sm text-slate-500 font-mono-tabular">/ {g.maxScore} đ</span>
                            <input
                              type="text"
                              value={g.comment || ''}
                              onChange={(e) =>
                                setGradesDraft((prev) => ({
                                  ...prev,
                                  [it.id]: { ...g, comment: e.target.value },
                                }))
                              }
                              placeholder="Nhận xét riêng cho ý này..."
                              className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm"
                            />
                            {it.sampleComment && !g.comment && (
                              <button
                                type="button"
                                onClick={() =>
                                  setGradesDraft((prev) => ({
                                    ...prev,
                                    [it.id]: { ...g, comment: it.sampleComment },
                                  }))
                                }
                                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
                              >
                                Dùng nhận xét mẫu
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // --- INBOX LIST VIEW ---
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Inbox className="w-5 h-5 text-blue-700" />
            Hộp thu bài giáo viên
          </h3>
          <p className="text-sm text-slate-600">
            Theo dõi trạng thái làm bài, mở trực tiếp trên PDF gốc để chấm điểm, nhận xét và xuất PDF đã chấm.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={filterClassId}
            onChange={(e) => {
              setFilterClassId(e.target.value);
              setFilterAssignmentId('');
            }}
            className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium"
          >
            <option value="">Tất cả lớp học</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={selectedAssignment?.id || ''}
            onChange={(e) => setFilterAssignmentId(e.target.value)}
            className="px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium"
          >
            {filteredAssignments.length === 0 ? (
              <option value="">Chưa có bài giao</option>
            ) : (
              filteredAssignments.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title} ({a.className})
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {!selectedAssignment ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500">
          Chưa có bài giao nào. Thầy/cô hãy sang mục <strong>Lớp học & Giao bài</strong> để giao bài cho học sinh.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-sm text-slate-600">
                <th className="py-3 px-4 font-semibold">Học sinh</th>
                <th className="py-3 px-4 font-semibold">Trạng thái</th>
                <th className="py-3 px-4 font-semibold">Thời gian nộp</th>
                <th className="py-3 px-4 font-semibold">Điểm</th>
                <th className="py-3 px-4 font-semibold">Nhận xét</th>
                <th className="py-3 px-4 font-semibold text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-base">
              {rosterRows.map(({ student, submission, status }) => (
                <tr key={student.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4 font-semibold text-slate-900">{student.name}</td>
                  <td className="py-3 px-4 text-sm font-semibold">
                    <span
                      className={
                        status === 'graded'
                          ? 'text-emerald-700'
                          : status === 'submitted' || status === 'waiting_grade'
                          ? 'text-blue-700'
                          : status === 'queued'
                          ? 'text-amber-700'
                          : 'text-slate-500'
                      }
                    >
                      {SUBMISSION_STATUS_LABEL[status]}
                    </span>
                    {submission?.published && (
                      <span className="ml-2 text-xs text-emerald-700 inline-flex items-center gap-0.5">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Đã công bố
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-sm text-slate-600 font-mono-tabular">
                    {submission?.submittedAt
                      ? new Date(submission.submittedAt).toLocaleString('vi-VN')
                      : '—'}
                  </td>
                  <td className="py-3 px-4 font-mono-tabular font-semibold text-slate-900">
                    {submission
                      ? submission.finalScore !== null
                        ? `${submission.finalScore} / ${submission.maxScore}`
                        : `${submission.autoScore} / ${submission.maxScore} (tạm)`
                      : '—'}
                  </td>
                  <td className="py-3 px-4 text-sm text-slate-600 max-w-[220px] truncate">
                    {submission?.teacherComment || '—'}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {submission ? (
                      <button
                        type="button"
                        onClick={() => setActiveSubmissionId(submission.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
                      >
                        <Eye className="w-4 h-4" /> Mở & Chấm bài
                      </button>
                    ) : (
                      <span className="text-sm text-slate-400">Chưa có bài nộp</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
