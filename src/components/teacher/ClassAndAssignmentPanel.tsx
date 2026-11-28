import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type { Assignment, Classroom, Worksheet } from '../../types/edu';
import { assignmentApi, classApi, worksheetApi } from '../../services/api';
import { getPdfOffline } from '../../storage/offlineDb';
import { validateWorksheetQuality } from '../../pdf/questionDetector';

interface Props {
  worksheets: Worksheet[];
  classes: Classroom[];
  assignments: Assignment[];
  onRefreshAll: () => Promise<void>;
  onEditWorksheet?: (ws: Worksheet) => void;
}

export const ClassAndAssignmentPanel: React.FC<Props> = ({
  worksheets,
  classes,
  assignments,
  onRefreshAll,
  onEditWorksheet,
}) => {
  const [newClassName, setNewClassName] = useState('');
  const [newClassGrade, setNewClassGrade] = useState(3);
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [newStudentName, setNewStudentName] = useState('');
  const [freshPinBanner, setFreshPinBanner] = useState<{ studentName: string; pin: string; classCode: string } | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedCode, setCopiedCode] = useState(false);

  // Assign worksheet form
  const [assignWorksheetId, setAssignWorksheetId] = useState('');
  const [assignClassId, setAssignClassId] = useState('');
  const [assignTitle, setAssignTitle] = useState('');
  const [assignDueDate, setAssignDueDate] = useState('');
  const [assignTargetMode, setAssignTargetMode] = useState<'all' | 'selected'>('all');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedClass = classes.find((c) => c.id === selectedClassId) || classes[0] || null;
  const assignClass = classes.find((c) => c.id === assignClassId) || classes[0] || null;
  const selectedAssignWorksheet = useMemo(
    () => worksheets.find((w) => w.id === assignWorksheetId) || null,
    [worksheets, assignWorksheetId]
  );
  const assignQuality = useMemo(
    () => (selectedAssignWorksheet ? validateWorksheetQuality(selectedAssignWorksheet) : null),
    [selectedAssignWorksheet]
  );

  useEffect(() => {
    if (!selectedClassId && classes[0]) setSelectedClassId(classes[0].id);
    if (!assignClassId && classes[0]) setAssignClassId(classes[0].id);
  }, [classes, selectedClassId, assignClassId]);

  useEffect(() => {
    if (!assignWorksheetId && worksheets[0]) {
      setAssignWorksheetId(worksheets[0].id);
      setAssignTitle(worksheets[0].title);
    }
  }, [worksheets, assignWorksheetId]);

  useEffect(() => {
    if (!selectedClass) {
      setQrDataUrl('');
      return;
    }
    const joinUrl = `${window.location.origin}/?join=${encodeURIComponent(selectedClass.code)}`;
    QRCode.toDataURL(joinUrl, { width: 220, margin: 2 }).then(setQrDataUrl).catch(() => setQrDataUrl(''));
  }, [selectedClass]);

  const handleCreateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClassName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { classroom } = await classApi.create(newClassName.trim(), newClassGrade);
      setNewClassName('');
      setSelectedClassId(classroom.id);
      setAssignClassId(classroom.id);
      setFeedback(`Đã tạo lớp ${classroom.name} với mã kết nối ${classroom.code}.`);
      await onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể tạo lớp học.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClass || !newStudentName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { student } = await classApi.addStudent(selectedClass.id, newStudentName.trim());
      setNewStudentName('');
      if (student.freshPin) {
        setFreshPinBanner({
          studentName: student.name,
          pin: student.freshPin,
          classCode: selectedClass.code,
        });
      }
      await onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể thêm học sinh.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPin = async (studentId: string, studentName: string) => {
    if (!selectedClass) return;
    setBusy(true);
    try {
      const res = await classApi.resetStudentPin(selectedClass.id, studentId);
      setFreshPinBanner({
        studentName,
        pin: res.freshPin,
        classCode: selectedClass.code,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể tạo lại mã PIN.');
    } finally {
      setBusy(false);
    }
  };

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    const ws = worksheets.find((w) => w.id === assignWorksheetId);
    const cls = assignClass;
    if (!ws || !cls) {
      setError('Vui lòng chọn bài tập và lớp học trước khi giao bài.');
      return;
    }
    const check = validateWorksheetQuality(ws);
    if (!check.ready) {
      setError(
        `Bài tập còn ${check.errors.length} lỗi nghiêm trọng (chưa có câu hỏi, lỗi dấu tiếng Việt hoặc thiếu phương án). Thầy/cô vui lòng mở chỉnh sửa trước khi giao cho học sinh.`
      );
      return;
    }
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      // Ensure PDF and worksheet are synced to server before assigning (creates immutable snapshot on server)
      const localPdf = await getPdfOffline(ws.pdfId);
      if (localPdf) {
        await worksheetApi.uploadPdf(localPdf.id, localPdf.name, localPdf.pageCount, localPdf.data);
      }
      await worksheetApi.save(ws);
      await assignmentApi.create({
        worksheetId: ws.id,
        classId: cls.id,
        title: assignTitle.trim() || ws.title,
        dueDate: assignDueDate || null,
        targetStudentIds: assignTargetMode === 'selected' ? selectedStudentIds : null,
      });
      setFeedback(
        `Đã giao bài "${assignTitle.trim() || ws.title}" cho lớp ${cls.name} (đã khóa bản chụp nội dung giao bài để đảm bảo đồng bộ ổn định với học sinh).`
      );
      setSelectedStudentIds([]);
      await onRefreshAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể giao bài tập.');
    } finally {
      setBusy(false);
    }
  };

  const copyJoinInfo = () => {
    if (!selectedClass) return;
    const url = `${window.location.origin}/?join=${selectedClass.code}`;
    navigator.clipboard?.writeText(`Mã lớp ${selectedClass.name}: ${selectedClass.code} — Mở tại: ${url}`);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  return (
    <div className="space-y-8">
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
          {feedback}
        </div>
      )}

      {freshPinBanner && (
        <div className="rounded-2xl border border-blue-300 bg-blue-50 p-5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-bold text-blue-950 text-base flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-blue-700" />
              Mã xác thực riêng cho học sinh: {freshPinBanner.studentName}
            </h4>
            <button
              type="button"
              onClick={() => setFreshPinBanner(null)}
              className="text-sm font-semibold text-blue-700 hover:underline"
            >
              Đóng
            </button>
          </div>
          <p className="text-base text-blue-900">
            Mã lớp: <strong className="font-mono-tabular text-lg">{freshPinBanner.classCode}</strong>
            {' · '}
            Mã PIN riêng của học sinh: <strong className="font-mono-tabular text-xl text-blue-700">{freshPinBanner.pin}</strong>
          </p>
          <p className="text-sm text-blue-800">
            Thầy/cô hãy ghi lại mã PIN 4 số này gửi riêng cho học sinh/phụ huynh (hệ thống chỉ lưu mã băm bảo mật để bảo vệ bài làm từng em).
          </p>
        </div>
      )}

      {/* Row 1: Class Management & Student Roster + QR */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-5">
          <div className="space-y-1">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-blue-700" />
              Quản lý lớp học
            </h3>
            <p className="text-sm text-slate-600">
              Tạo lớp để sinh mã kết nối và mã QR riêng cho học sinh tiểu học.
            </p>
          </div>

          <form onSubmit={handleCreateClass} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={newClassName}
              onChange={(e) => setNewClassName(e.target.value)}
              placeholder="Tên lớp (VD: Lớp 3A)"
              className="flex-1 min-w-[140px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-base"
            />
            <select
              value={newClassGrade}
              onChange={(e) => setNewClassGrade(Number(e.target.value))}
              className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-base"
            >
              {[1, 2, 3, 4, 5].map((g) => (
                <option key={g} value={g}>
                  Khối {g}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={busy || !newClassName.trim()}
              className="px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" /> Tạo lớp
            </button>
          </form>

          <div className="space-y-2">
            {classes.length === 0 ? (
              <p className="text-sm text-slate-500 py-4 text-center">
                Chưa có lớp học nào. Hãy tạo lớp đầu tiên ở trên.
              </p>
            ) : (
              classes.map((cls) => (
                <div
                  key={cls.id}
                  onClick={() => setSelectedClassId(cls.id)}
                  className={`p-3.5 rounded-xl border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                    selectedClass?.id === cls.id
                      ? 'bg-blue-50 border-blue-600'
                      : 'bg-white border-slate-200 hover:border-blue-300'
                  }`}
                >
                  <div>
                    <p className="font-bold text-slate-900 text-base">{cls.name}</p>
                    <p className="text-xs text-slate-600">
                      Khối {cls.grade} · Mã lớp <span className="font-mono-tabular font-bold text-blue-700">{cls.code}</span> · {cls.students.length} học sinh
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      await classApi.remove(cls.id);
                      await onRefreshAll();
                    }}
                    className="p-2 text-slate-400 hover:text-rose-600"
                    title="Xóa lớp"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Selected Class Roster + QR Code */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-5 space-y-5">
          {selectedClass ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
                <div className="space-y-1">
                  <h3 className="text-lg font-bold text-slate-900">
                    {selectedClass.name} — Danh sách học sinh & Mã QR
                  </h3>
                  <p className="text-sm text-slate-600">
                    Mã kết nối lớp:{' '}
                    <span className="font-mono-tabular text-base font-bold text-blue-700">
                      {selectedClass.code}
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={copyJoinInfo}
                    className="mt-1 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {copiedCode ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    {copiedCode ? 'Đã sao chép liên kết lớp' : 'Sao chép mã & đường dẫn lớp'}
                  </button>
                </div>

                {qrDataUrl && (
                  <div className="flex flex-col items-center p-2.5 rounded-xl border border-slate-200 bg-white">
                    <img src={qrDataUrl} alt={`Mã QR lớp ${selectedClass.name}`} className="w-28 h-28" />
                    <span className="text-xs font-medium text-slate-500 mt-1 inline-flex items-center gap-1">
                      <QrCode className="w-3.5 h-3.5" /> Quét để vào lớp
                    </span>
                  </div>
                )}
              </div>

              <form onSubmit={handleAddStudent} className="flex gap-2">
                <input
                  type="text"
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  placeholder="Nhập họ tên học sinh (VD: Nguyễn Minh An)"
                  className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-300 text-base"
                />
                <button
                  type="submit"
                  disabled={busy || !newStudentName.trim()}
                  className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-base disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <UserPlus className="w-4 h-4" /> Thêm học sinh
                </button>
              </form>

              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-64 overflow-y-auto">
                {selectedClass.students.length === 0 ? (
                  <p className="text-sm text-slate-500 p-4 text-center">
                    Lớp chưa có học sinh. Thêm học sinh để tự động cấp mã PIN bảo vệ bài làm.
                  </p>
                ) : (
                  selectedClass.students.map((st, idx) => (
                    <div key={st.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                      <div className="text-base text-slate-900">
                        <span className="text-slate-400 font-mono-tabular text-sm mr-2">{idx + 1}.</span>
                        {st.name}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleResetPin(st.id, st.name)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-blue-700 hover:bg-blue-50 whitespace-nowrap"
                        >
                          <RefreshCw className="w-3.5 h-3.5" /> Cấp lại PIN
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await classApi.removeStudent(selectedClass.id, st.id);
                            await onRefreshAll();
                          }}
                          className="p-1.5 text-slate-400 hover:text-rose-600"
                          aria-label="Xóa học sinh"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <p className="text-base text-slate-500 py-10 text-center">
              Chọn hoặc tạo một lớp học ở cột bên trái để quản lý danh sách học sinh và mã QR.
            </p>
          )}
        </div>
      </div>

      {/* Row 2: Assign Worksheet to Class or Individual Students */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="space-y-1">
          <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Send className="w-5 h-5 text-blue-700" />
            Giao bài tập trực tuyến
          </h3>
          <p className="text-sm text-slate-600">
            Đồng bộ tài liệu PDF tương tác lên máy chủ và giao theo cả lớp hoặc từng học sinh cụ thể.
          </p>
        </div>

        <form onSubmit={handleAssign} className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Chọn bài tập</label>
            <select
              value={assignWorksheetId}
              onChange={(e) => {
                setAssignWorksheetId(e.target.value);
                const w = worksheets.find((x) => x.id === e.target.value);
                if (w) setAssignTitle(w.title);
              }}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base"
            >
              <option value="">-- Chọn bài tập trong thư viện --</option>
              {worksheets.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.title} ({w.questions.length} câu)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Chọn lớp học</label>
            <select
              value={assignClassId}
              onChange={(e) => {
                setAssignClassId(e.target.value);
                setSelectedStudentIds([]);
              }}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base"
            >
              <option value="">-- Chọn lớp --</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} (Mã {c.code} · {c.students.length} HS)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Tiêu đề bài giao</label>
            <input
              type="text"
              value={assignTitle}
              onChange={(e) => setAssignTitle(e.target.value)}
              placeholder="VD: Bài tập tuần 1 – Thông tin và quyết định"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1">Hạn nộp (tùy chọn)</label>
            <input
              type="date"
              value={assignDueDate}
              onChange={(e) => setAssignDueDate(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-base"
            />
          </div>

          <div className="md:col-span-2 space-y-2.5">
            <div className="flex flex-wrap items-center gap-4 text-sm font-medium text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  checked={assignTargetMode === 'all'}
                  onChange={() => setAssignTargetMode('all')}
                  className="accent-blue-600"
                />
                Giao cho cả lớp
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  checked={assignTargetMode === 'selected'}
                  onChange={() => setAssignTargetMode('selected')}
                  className="accent-blue-600"
                />
                Giao riêng cho một số học sinh
              </label>
            </div>

            {assignTargetMode === 'selected' && assignClass && (
              <div className="flex flex-wrap gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                {assignClass.students.map((st) => {
                  const checked = selectedStudentIds.includes(st.id);
                  return (
                    <label
                      key={st.id}
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm cursor-pointer ${
                        checked ? 'bg-blue-50 border-blue-500 text-blue-900' : 'bg-white border-slate-300 text-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          if (e.target.checked) setSelectedStudentIds([...selectedStudentIds, st.id]);
                          else setSelectedStudentIds(selectedStudentIds.filter((id) => id !== st.id));
                        }}
                        className="accent-blue-600"
                      />
                      {st.name}
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Pre-assignment Quality Check Summary (Section XII) */}
          {selectedAssignWorksheet && assignQuality && (
            <div className="md:col-span-2">
              {!assignQuality.ready ? (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-bold text-rose-900 inline-flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                      Kiểm tra chất lượng trước khi giao: còn {assignQuality.errors.length} lỗi cần sửa
                    </p>
                    {onEditWorksheet && (
                      <button
                        type="button"
                        onClick={() => onEditWorksheet(selectedAssignWorksheet)}
                        className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold"
                      >
                        Mở trình biên soạn để sửa ngay
                      </button>
                    )}
                  </div>
                  <ul className="list-disc pl-5 space-y-1 text-sm text-rose-900 max-h-36 overflow-y-auto">
                    {assignQuality.errors.slice(0, 8).map((err) => (
                      <li key={err.id}>{err.message}</li>
                    ))}
                  </ul>
                </div>
              ) : assignQuality.warnings.length > 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-1.5">
                  <p className="text-sm font-bold text-amber-900 inline-flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0" />
                    Nội dung hợp lệ để giao · Lưu ý {assignQuality.warnings.length} mục khuyến nghị kiểm tra thêm
                  </p>
                  <ul className="list-disc pl-5 space-y-0.5 text-xs text-amber-900 max-h-28 overflow-y-auto">
                    {assignQuality.warnings.slice(0, 5).map((w) => (
                      <li key={w.id}>{w.message}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-900 inline-flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  Đạt kiểm tra chất lượng: tiếng Việt chuẩn, đủ phương án và đáp án sẵn sàng giao bài.
                </div>
              )}
            </div>
          )}

          <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-500">
              Hệ thống sẽ lưu bản chụp cố định (snapshot) của bài tập tại thời điểm giao để không ảnh hưởng bài làm học sinh khi giáo viên chỉnh sửa về sau.
            </p>
            <button
              type="submit"
              disabled={busy || !assignWorksheetId || !assignClassId || Boolean(assignQuality && !assignQuality.ready)}
              className="min-h-[46px] px-6 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white font-semibold text-base disabled:opacity-50 inline-flex items-center gap-2"
            >
              <Send className="w-4 h-4" />
              {busy ? 'Đang đồng bộ & giao bài...' : 'Giao bài ngay'}
            </button>
          </div>
        </form>

        {/* Active Assignments List */}
        {assignments.length > 0 && (
          <div className="pt-4 border-t border-slate-200 space-y-2.5">
            <h4 className="text-sm font-bold text-slate-800">Danh sách bài đã giao ({assignments.length}):</h4>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {assignments.map((a) => (
                <div key={a.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-900 text-base">{a.title}</p>
                    <p className="text-sm text-slate-500">
                      Lớp {a.className} · {a.targetStudentIds ? `${a.targetStudentIds.length} học sinh chọn lọc` : 'Cả lớp'}
                      {a.dueDate ? ` · Hạn nộp: ${a.dueDate}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await assignmentApi.remove(a.id);
                      await onRefreshAll();
                    }}
                    className="p-2 text-slate-400 hover:text-rose-600"
                    title="Xóa bài giao"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
