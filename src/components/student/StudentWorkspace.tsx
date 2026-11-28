import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  KeyRound,
  LogOut,
  RefreshCw,
  Save,
  Send,
  WifiOff,
} from 'lucide-react';
import type * as pdfjsLib from 'pdfjs-dist';
import {
  SUBMISSION_STATUS_LABEL,
  type AnswerMap,
  type StudentSession,
  type SubmissionStatus,
  type Worksheet,
} from '../../types/edu';
import {
  assignmentApi,
  classApi,
  flushOfflineSubmissionQueue,
  getStudentSessionMem,
  studentApi,
  worksheetApi,
  type StudentAssignmentPayload,
} from '../../services/api';
import {
  enqueueSubmissionOffline,
  getAnswerDraftOffline,
  getPdfOffline,
  listWorksheetsOffline,
  saveAnswerDraftOffline,
  savePdfOffline,
} from '../../storage/offlineDb';
import { loadPdfDocument } from '../../pdf/pdfParser';
import { exportAnsweredPdf } from '../../pdf/pdfExporter';
import { countAnsweredItems } from '../../engine/gradingEngine';
import { useSpeechVN } from '../../hooks/useSpeechVN';
import { useOnlineStatus } from '../../hooks/usePWAInstall';
import { PdfPageViewer } from '../pdf/PdfPageViewer';
import { QuestionInteractionCard } from '../interactions/InteractionRenderer';

interface StudentWorkspaceProps {
  initialJoinCode?: string;
  onQueueChanged?: () => void;
}

export const StudentWorkspace: React.FC<StudentWorkspaceProps> = ({
  initialJoinCode = '',
  onQueueChanged,
}) => {
  const isOnline = useOnlineStatus();
  const speech = useSpeechVN();

  // Class join flow (No email required — Class Code + Student Name + 4-digit PIN)
  const [session, setSession] = useState<StudentSession | null>(() => getStudentSessionMem());
  const [classCodeInput, setClassCodeInput] = useState(initialJoinCode);
  const [lookedUpClass, setLookedUpClass] = useState<{
    id: string;
    name: string;
    grade: number;
    code: string;
    students: { id: string; name: string }[];
  } | null>(null);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  // Assignments & offline worksheets
  const [assignments, setAssignments] = useState<StudentAssignmentPayload[]>([]);
  const [offlineWorksheets, setOfflineWorksheets] = useState<Worksheet[]>([]);

  // Active solving state
  const [activeAssignment, setActiveAssignment] = useState<StudentAssignmentPayload | null>(null);
  const [activeOfflineWs, setActiveOfflineWs] = useState<Worksheet | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [saveStateText, setSaveStateText] = useState('Đã sẵn sàng');
  const [submissionStatus, setSubmissionStatus] = useState<SubmissionStatus>('in_progress');
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const activeWorksheet = activeAssignment?.worksheet || activeOfflineWs || null;

  const refreshStudentAssignments = useCallback(async () => {
    const localWs = await listWorksheetsOffline();
    setOfflineWorksheets(localWs);
    if (!session || !navigator.onLine) return;
    try {
      const res = await assignmentApi.listStudent();
      setAssignments(res.assignments);
    } catch {
      // Keep offline cache if network fails
    }
  }, [session]);

  useEffect(() => {
    refreshStudentAssignments();
  }, [refreshStudentAssignments]);

  // Auto-lookup class code if provided via QR link (?join=CODE)
  useEffect(() => {
    if (initialJoinCode && !session) {
      setClassCodeInput(initialJoinCode);
      classApi
        .lookupByCode(initialJoinCode)
        .then((res) => setLookedUpClass(res.classroom))
        .catch(() => {});
    }
  }, [initialJoinCode, session]);

  // Auto-flush offline queue when connection returns
  useEffect(() => {
    if (isOnline && session) {
      flushOfflineSubmissionQueue().then(({ syncedCount }) => {
        if (syncedCount > 0) {
          setNotice(`Đã tự động gửi ${syncedCount} bài làm đang chờ lên máy chủ.`);
          refreshStudentAssignments();
          onQueueChanged?.();
        }
      });
    }
  }, [isOnline, session, refreshStudentAssignments, onQueueChanged]);

  const handleLookupClass = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const res = await classApi.lookupByCode(classCodeInput.trim().toUpperCase());
      setLookedUpClass(res.classroom);
      setSelectedStudentId(res.classroom.students[0]?.id || '');
    } catch (err: unknown) {
      setLookedUpClass(null);
      setAuthError(err instanceof Error ? err.message : 'Không tìm thấy mã lớp.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleStudentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookedUpClass || !selectedStudentId) return;
    setAuthError(null);
    setAuthLoading(true);
    try {
      const sess = await studentApi.login(lookedUpClass.code, selectedStudentId, pinInput.trim());
      setSession(sess);
      setPinInput('');
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Đăng nhập không thành công.');
    } finally {
      setAuthLoading(false);
    }
  };

  // Open an assigned worksheet OR offline local worksheet
  const openWorksheetSession = async (
    ws: Worksheet,
    assignment: StudentAssignmentPayload | null
  ) => {
    setNotice(null);
    setActiveAssignment(assignment);
    setActiveOfflineWs(assignment ? null : ws);
    setCurrentPage(ws.selectedPages[0] || 1);

    const draftKey = `${session?.studentId || 'offline'}_${ws.id}`;
    const localDraft = await getAnswerDraftOffline(draftKey);
    if (assignment?.submission?.answers && Object.keys(assignment.submission.answers).length > 0) {
      setAnswers(assignment.submission.answers);
      setSubmissionStatus(assignment.submission.status as SubmissionStatus);
    } else if (localDraft) {
      setAnswers(localDraft.answers);
      setSubmissionStatus(localDraft.status);
    } else {
      setAnswers({});
      setSubmissionStatus('in_progress');
    }

    try {
      let localPdf = await getPdfOffline(ws.pdfId);
      let bytes = localPdf?.data;
      if (!bytes && session && navigator.onLine) {
        bytes = await worksheetApi.downloadPdf(ws.pdfId, 'student');
        await savePdfOffline({
          id: ws.pdfId,
          name: ws.pdfName,
          size: bytes.byteLength,
          pageCount: ws.totalPages,
          data: bytes,
          createdAt: ws.createdAt,
        });
      }
      if (bytes) {
        setPdfBytes(bytes);
        const loaded = await loadPdfDocument(bytes);
        setPdfDoc(loaded.doc);
      } else {
        setPdfBytes(null);
        setPdfDoc(null);
      }
    } catch {
      setPdfDoc(null);
    }
  };

  // Auto-save every answer change directly into IndexedDB (Dexie)
  const handleAnswerChange = async (itemId: string, nextVal: AnswerMap[string]) => {
    if (!activeWorksheet) return;
    const nextAnswers = { ...answers, [itemId]: nextVal };
    setAnswers(nextAnswers);
    setSaveStateText('Đang lưu vào máy...');
    const draftKey = `${session?.studentId || 'offline'}_${activeWorksheet.id}`;
    await saveAnswerDraftOffline({
      key: draftKey,
      worksheetId: activeWorksheet.id,
      assignmentId: activeAssignment?.id,
      studentName: session?.studentName || 'Học sinh tự luyện',
      answers: nextAnswers,
      status: submissionStatus === 'queued' ? 'queued' : 'in_progress',
      updatedAt: new Date().toISOString(),
    });
    setSaveStateText('Đã tự động lưu trên máy');
  };

  const progress = useMemo(
    () => (activeWorksheet ? countAnsweredItems(activeWorksheet.questions, answers) : { answered: 0, total: 0 }),
    [activeWorksheet, answers]
  );

  // REAL Online + Offline Submission Pipeline (Section 13)
  const executeSubmit = async () => {
    if (!activeWorksheet || !activeAssignment || !session) return;
    setSubmitting(true);
    setShowConfirmModal(false);
    setNotice(null);

    const clientSubmissionId = `sub_${session.studentId}_${activeAssignment.id}_${Date.now()}`;
    const draftKey = `${session.studentId}_${activeWorksheet.id}`;

    // Always persist latest draft offline first
    await saveAnswerDraftOffline({
      key: draftKey,
      worksheetId: activeWorksheet.id,
      assignmentId: activeAssignment.id,
      studentName: session.studentName,
      answers,
      status: 'in_progress',
      updatedAt: new Date().toISOString(),
    });

    if (!navigator.onLine) {
      await enqueueSubmissionOffline({
        clientSubmissionId,
        assignmentId: activeAssignment.id,
        worksheetId: activeWorksheet.id,
        studentId: session.studentId,
        studentName: session.studentName,
        answers,
        queuedAt: new Date().toISOString(),
      });
      await saveAnswerDraftOffline({
        key: draftKey,
        worksheetId: activeWorksheet.id,
        assignmentId: activeAssignment.id,
        studentName: session.studentName,
        answers,
        status: 'queued',
        updatedAt: new Date().toISOString(),
      });
      setSubmissionStatus('queued');
      setNotice('Không có kết nối Internet — Bài làm đã được xếp vào hàng đợi (Chờ gửi) và sẽ tự động gửi khi có mạng trở lại.');
      onQueueChanged?.();
      setSubmitting(false);
      return;
    }

    try {
      const serverConfirm = await studentApi.submit({
        assignmentId: activeAssignment.id,
        clientSubmissionId,
        answers,
      });
      if (serverConfirm.ok) {
        const confirmedStatus = (serverConfirm.status as SubmissionStatus) || 'submitted';
        setSubmissionStatus(confirmedStatus);
        await saveAnswerDraftOffline({
          key: draftKey,
          worksheetId: activeWorksheet.id,
          assignmentId: activeAssignment.id,
          studentName: session.studentName,
          answers,
          status: confirmedStatus,
          updatedAt: serverConfirm.submittedAt,
        });
        setNotice(
          `Đã nộp bài thành công lên máy chủ lúc ${new Date(serverConfirm.submittedAt).toLocaleTimeString('vi-VN')}!`
        );
        await refreshStudentAssignments();
      }
    } catch (err: unknown) {
      // Network failure during submit -> queue safely rather than faking submission!
      await enqueueSubmissionOffline({
        clientSubmissionId,
        assignmentId: activeAssignment.id,
        worksheetId: activeWorksheet.id,
        studentId: session.studentId,
        studentName: session.studentName,
        answers,
        queuedAt: new Date().toISOString(),
        lastError: err instanceof Error ? err.message : 'Lỗi kết nối',
      });
      setSubmissionStatus('queued');
      setNotice(
        `Chưa gửi được bài lên máy chủ (${err instanceof Error ? err.message : 'lỗi mạng'}). Bài đã được lưu ở trạng thái Chờ gửi để không bị mất.`
      );
      onQueueChanged?.();
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportStudentPdf = async () => {
    if (!activeWorksheet || !pdfBytes) return;
    setExporting(true);
    try {
      const sub = activeAssignment?.submission;
      const out = await exportAnsweredPdf({
        originalPdfBytes: pdfBytes,
        worksheet: activeWorksheet,
        answers,
        studentName: session?.studentName || 'Học sinh',
        className: session?.className || `Lớp ${activeWorksheet.grade}`,
        itemGrades: sub?.published ? sub.itemGrades : undefined,
        finalScore: sub?.published ? sub.finalScore : undefined,
        maxScore: sub?.published ? sub.maxScore : undefined,
        teacherComment: sub?.published ? sub.teacherComment : undefined,
      });
      const blob = new Blob([out.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `BaiLam_${(session?.studentName || 'HocSinh').replace(/\s+/g, '_')}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  // --- SOLVING WORKSHEET VIEW ---
  if (activeWorksheet) {
    const publishedSub = activeAssignment?.submission?.published ? activeAssignment.submission : null;
    const isLockedSubmitted = submissionStatus === 'graded' && Boolean(publishedSub);

    return (
      <div className="space-y-5">
        {/* Top Action Bar */}
        <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                speech.stop();
                setActiveAssignment(null);
                setActiveOfflineWs(null);
              }}
              className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-base font-semibold text-slate-800"
            >
              <ArrowLeft className="w-5 h-5" /> Quay lại
            </button>
            <div>
              <h2 className="text-lg font-bold text-slate-900">{activeWorksheet.title}</h2>
              <p className="text-sm text-slate-600">
                Đã làm <strong className="font-mono-tabular text-emerald-700">{progress.answered}/{progress.total}</strong> câu
                {' · '}
                <span>{saveStateText}</span>
                {' · '}
                <strong className="text-blue-700">{SUBMISSION_STATUS_LABEL[submissionStatus]}</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting || !pdfBytes}
              onClick={handleExportStudentPdf}
              className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-800 disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              {exporting ? 'Đang xuất PDF...' : 'Xuất PDF bài làm'}
            </button>

            {activeAssignment && session ? (
              <button
                type="button"
                disabled={submitting || isLockedSubmitted}
                onClick={() => setShowConfirmModal(true)}
                className="min-h-[46px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-base font-bold disabled:opacity-50"
              >
                <Send className="w-5 h-5" />
                {submitting
                  ? 'Đang nộp bài...'
                  : submissionStatus === 'queued'
                  ? 'Chờ gửi (Bấm thử lại)'
                  : 'Nộp bài cho thầy/cô'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setNotice('Bài làm của em đã được lưu an toàn trong máy. Em có thể xuất PDF để gửi thầy/cô hoặc phụ huynh.')}
                className="min-h-[46px] inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-base font-semibold"
              >
                <Save className="w-5 h-5" /> Lưu bài
              </button>
            )}
          </div>
        </div>

        {notice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-base font-medium text-emerald-950">
            {notice}
          </div>
        )}

        {/* Published Teacher Result Banner */}
        {publishedSub && (
          <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-5 space-y-1.5">
            <div className="flex items-center gap-2 text-emerald-900 font-bold text-lg">
              <CheckCircle2 className="w-6 h-6 text-emerald-600" />
              Kết quả thầy/cô đã chấm:{' '}
              <span className="font-mono-tabular">
                {publishedSub.finalScore ?? '—'} / {publishedSub.maxScore} điểm
              </span>
            </div>
            {publishedSub.teacherComment && (
              <p className="text-base text-emerald-950">
                <strong>Lời nhận xét:</strong> {publishedSub.teacherComment}
              </p>
            )}
          </div>
        )}

        {/* Two-Zone Layout: Original PDF never covered + Clear Interactive Cards */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-6 xl:sticky xl:top-4">
            <PdfPageViewer
              pdfDoc={pdfDoc}
              pageNumber={currentPage}
              availablePages={activeWorksheet.selectedPages}
              onPageChange={setCurrentPage}
              questionsOnPage={activeWorksheet.questions.filter((q) => q.pageNumber === currentPage)}
            />
          </div>

          <div className="xl:col-span-6 space-y-5">
            {activeWorksheet.questions.map((q) => (
              <QuestionInteractionCard
                key={q.id}
                question={q}
                answers={answers}
                onAnswerChange={handleAnswerChange}
                readOnly={isLockedSubmitted}
                itemGrades={publishedSub?.itemGrades}
                speech={speech}
                onSelectQuestion={() => setCurrentPage(q.pageNumber)}
              />
            ))}
          </div>
        </div>

        {/* Submission Confirmation Modal */}
        {showConfirmModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
            <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
              <h3 className="text-xl font-bold text-slate-900">Xác nhận nộp bài</h3>
              <p className="text-base text-slate-700">
                Em đã hoàn thành <strong>{progress.answered} / {progress.total}</strong> câu hỏi.
                {progress.answered < progress.total
                  ? ' Vẫn còn câu chưa làm, em có muốn kiểm tra lại không?'
                  : ' Em đã làm đầy đủ tất cả các câu!'}
              </p>
              {!isOnline && (
                <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-2">
                  <WifiOff className="w-4 h-4 shrink-0" />
                  Đang mất mạng: Bài sẽ được lưu vào hàng đợi Chờ gửi và tự động gửi khi có Internet.
                </p>
              )}
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowConfirmModal(false)}
                  className="min-h-[46px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-base font-semibold text-slate-700"
                >
                  Kiểm tra lại
                </button>
                <button
                  type="button"
                  onClick={executeSubmit}
                  className="min-h-[46px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-base font-bold"
                >
                  Đồng ý nộp bài
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // --- STUDENT DASHBOARD / JOIN CLASS VIEW ---
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Góc Học Sinh</h1>
          <p className="text-base text-slate-600">
            Mở bài tập thầy cô giao hoặc tự luyện ngoại tuyến. Không cần đăng nhập email.
          </p>
        </div>

        {session && (
          <div className="flex items-center gap-3">
            <div className="text-right">
              <p className="font-bold text-slate-900 text-base">{session.studentName}</p>
              <p className="text-sm text-emerald-700">
                Lớp {session.className} · Mã {session.classCode}
              </p>
            </div>
            <button
              type="button"
              onClick={async () => {
                await studentApi.logout();
                setSession(null);
                setAssignments([]);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:text-rose-600"
            >
              <LogOut className="w-4 h-4" /> Đổi học sinh
            </button>
          </div>
        )}
      </div>

      {/* Connected Class Section OR Join Form */}
      {!session ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 max-w-2xl space-y-5">
          <div className="space-y-1">
            <h2 className="text-xl font-bold text-slate-900">Kết nối vào lớp học của em</h2>
            <p className="text-base text-slate-600">
              Nhập mã lớp 6 ký tự (hoặc quét mã QR của thầy cô), chọn tên em và nhập mã PIN 4 số riêng.
            </p>
          </div>

          {authError && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
              {authError}
            </div>
          )}

          <form onSubmit={handleLookupClass} className="flex flex-wrap gap-3">
            <input
              type="text"
              value={classCodeInput}
              onChange={(e) => setClassCodeInput(e.target.value.toUpperCase())}
              placeholder="Nhập mã lớp (VD: A3B7K2)"
              className="flex-1 min-w-[200px] min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 font-mono-tabular text-lg uppercase"
              required
            />
            <button
              type="submit"
              disabled={authLoading || !classCodeInput.trim()}
              className="min-h-[48px] px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-base disabled:opacity-50"
            >
              Tìm lớp
            </button>
          </form>

          {lookedUpClass && (
            <form onSubmit={handleStudentLogin} className="space-y-4 pt-4 border-t border-slate-200">
              <p className="text-base font-bold text-emerald-800">
                Đã tìm thấy: {lookedUpClass.name} (Khối {lookedUpClass.grade})
              </p>

              {lookedUpClass.students.length === 0 ? (
                <p className="text-sm text-slate-500">
                  Lớp chưa có tên học sinh. Hãy nhờ thầy/cô thêm tên em vào danh sách lớp.
                </p>
              ) : (
                <>
                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                      Chọn tên của em
                    </label>
                    <select
                      value={selectedStudentId}
                      onChange={(e) => setSelectedStudentId(e.target.value)}
                      className="w-full min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-base"
                    >
                      {lookedUpClass.students.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                      Nhập mã PIN riêng (4 chữ số thầy/cô cấp)
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={4}
                      value={pinInput}
                      onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="••••"
                      className="w-44 min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 font-mono-tabular text-xl tracking-widest text-center"
                      required
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={authLoading || pinInput.length !== 4}
                    className="min-h-[48px] px-6 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    <KeyRound className="w-5 h-5" />
                    Vào xem bài thầy/cô giao
                  </button>
                </>
              )}
            </form>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold text-slate-900">
              Bài tập được giao cho em ({assignments.length})
            </h2>
            <button
              type="button"
              onClick={refreshStudentAssignments}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="w-4 h-4" /> Tải mới
            </button>
          </div>

          {assignments.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
              Hiện chưa có bài tập nào được giao trong lớp {session.className}.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {assignments.map((asg) => {
                const sub = asg.submission;
                const status = (sub?.status as SubmissionStatus) || 'not_started';
                return (
                  <div
                    key={asg.id}
                    className="rounded-2xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 text-sm text-slate-500">
                        <span>{asg.worksheet.subject}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-blue-700">
                          {SUBMISSION_STATUS_LABEL[status] || status}
                        </span>
                        {asg.dueDate && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Hạn: {asg.dueDate}</span>
                          </>
                        )}
                      </div>
                      <h3 className="text-lg font-bold text-slate-900">{asg.title}</h3>
                      {sub?.published && (
                        <p className="text-sm font-semibold text-emerald-700">
                          Điểm: {sub.finalScore ?? '—'} / {sub.maxScore}
                          {sub.teacherComment ? ` · "${sub.teacherComment}"` : ''}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => openWorksheetSession(asg.worksheet, asg)}
                      className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-base inline-flex items-center justify-center gap-2"
                    >
                      <BookOpen className="w-5 h-5" />
                      {sub?.published ? 'Xem kết quả bài làm' : sub ? 'Tiếp tục / Xem lại bài' : 'Bắt đầu làm bài'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Offline Library Section (works 100% without Internet or class login) */}
      <div className="space-y-4 pt-4 border-t border-slate-200">
        <div>
          <h2 className="text-xl font-bold text-slate-900">
            Bài tập lưu sẵn trên máy (làm bài ngoại tuyến)
          </h2>
          <p className="text-sm text-slate-600">
            Các bài tập thầy/cô đã tạo hoặc lưu trong máy này đều có thể mở làm ngay ngay cả khi không có Internet.
          </p>
        </div>

        {offlineWorksheets.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
            Chưa có bài tập nào lưu trên máy này. Thầy/cô có thể vào Góc Giáo Viên để tạo bài tập hoặc tạo Phiếu mẫu kiểm thử 18 dạng.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {offlineWorksheets.map((ws) => (
              <div
                key={ws.id}
                className="rounded-2xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-1">
                  <p className="text-xs text-slate-500">
                    Lớp {ws.grade} · {ws.subject} · {ws.questions.length} câu hỏi
                  </p>
                  <h3 className="text-base font-bold text-slate-900">{ws.title}</h3>
                </div>
                <button
                  type="button"
                  onClick={() => openWorksheetSession(ws, null)}
                  className="w-full min-h-[46px] px-4 py-2 rounded-xl border border-emerald-600 text-emerald-700 hover:bg-emerald-50 font-semibold text-base inline-flex items-center justify-center gap-2"
                >
                  <Clock className="w-4 h-4" /> Mở làm bài ngay
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
