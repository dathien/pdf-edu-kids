import React, { useEffect, useState } from 'react';
import { BookOpen, CheckCircle2, Clock, KeyRound, Search, ShieldCheck } from 'lucide-react';
import {
  SUBMISSION_STATUS_LABEL,
  type SubmissionStatus,
} from '../../types/edu';
import { classApi, parentApi, type ParentLookupItem } from '../../services/api';
import {
  listAnswerDraftsOffline,
  listQueuedSubmissions,
  type LocalAnswerDraft,
  type QueuedSubmission,
} from '../../storage/offlineDb';

interface ParentWorkspaceProps {
  onOpenStudentCorner: (joinCode?: string) => void;
}

export const ParentWorkspace: React.FC<ParentWorkspaceProps> = ({ onOpenStudentCorner }) => {
  const [classCode, setClassCode] = useState('');
  const [lookedUpClass, setLookedUpClass] = useState<{
    id: string;
    name: string;
    grade: number;
    code: string;
    students: { id: string; name: string }[];
  } | null>(null);
  const [studentId, setStudentId] = useState('');
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [report, setReport] = useState<{
    student: { id: string; name: string };
    classroom: { id: string; name: string; grade: number; code: string };
    items: ParentLookupItem[];
  } | null>(null);

  const [localDrafts, setLocalDrafts] = useState<LocalAnswerDraft[]>([]);
  const [queuedItems, setQueuedItems] = useState<QueuedSubmission[]>([]);

  useEffect(() => {
    Promise.all([listAnswerDraftsOffline(), listQueuedSubmissions()]).then(([d, q]) => {
      setLocalDrafts(d);
      setQueuedItems(q);
    });
  }, []);

  const handleFindClass = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await classApi.lookupByCode(classCode.trim().toUpperCase());
      setLookedUpClass(res.classroom);
      setStudentId(res.classroom.students[0]?.id || '');
    } catch (err: unknown) {
      setLookedUpClass(null);
      setError(err instanceof Error ? err.message : 'Không tìm thấy mã lớp.');
    } finally {
      setLoading(false);
    }
  };

  const handleLookupResults = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookedUpClass || !studentId) return;
    setError(null);
    setLoading(true);
    try {
      const res = await parentApi.lookup(lookedUpClass.code, studentId, pin.trim());
      setReport(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Không thể tra cứu kết quả.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-slate-200 space-y-1">
        <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">Góc Phụ Huynh</h1>
        <p className="text-base text-slate-600">
          Hỗ trợ con mở bài tập, theo dõi trạng thái lưu/nộp bài và xem điểm, lời nhận xét thầy cô đã công bố.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Parent Lookup Form */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-amber-600" />
              Tra cứu kết quả học tập của con
            </h2>
            <p className="text-sm text-slate-600">
              Sử dụng mã lớp và mã PIN 4 số riêng của con để bảo vệ quyền riêng tư bài làm.
            </p>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-medium text-rose-800">
              {error}
            </div>
          )}

          <form onSubmit={handleFindClass} className="flex gap-2">
            <input
              type="text"
              value={classCode}
              onChange={(e) => setClassCode(e.target.value.toUpperCase())}
              placeholder="Nhập mã lớp (VD: A3B7K2)"
              className="flex-1 min-h-[46px] px-3.5 py-2 rounded-xl border border-slate-300 font-mono-tabular uppercase text-base"
              required
            />
            <button
              type="submit"
              disabled={loading || !classCode.trim()}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-sm inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Search className="w-4 h-4" /> Tìm lớp
            </button>
          </form>

          {lookedUpClass && (
            <form onSubmit={handleLookupResults} className="space-y-4 pt-4 border-t border-slate-200">
              <p className="text-sm font-semibold text-amber-800">
                Lớp {lookedUpClass.name} (Khối {lookedUpClass.grade})
              </p>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">Chọn tên con</label>
                <select
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-base"
                >
                  {lookedUpClass.students.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-semibold text-slate-700 mb-1">
                  Mã PIN riêng của con (4 chữ số)
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="••••"
                  className="w-40 min-h-[46px] px-3.5 py-2 rounded-xl border border-slate-300 font-mono-tabular text-xl tracking-widest text-center"
                  required
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={loading || pin.length !== 4}
                  className="flex-1 min-h-[46px] px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-base disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                  <KeyRound className="w-4 h-4" /> Xem trạng thái & kết quả
                </button>
                <button
                  type="button"
                  onClick={() => onOpenStudentCorner(lookedUpClass.code)}
                  className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 font-semibold text-sm inline-flex items-center gap-1.5"
                >
                  <BookOpen className="w-4 h-4" /> Mở bài cho con
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Right: Results Report + Local Device Offline Status */}
        <div className="lg:col-span-7 space-y-6">
          {report ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h2 className="text-xl font-bold text-slate-900">Học sinh: {report.student.name}</h2>
                  <p className="text-sm text-slate-600">
                    {report.classroom.name} · Mã lớp {report.classroom.code}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenStudentCorner(report.classroom.code)}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                >
                  Hỗ trợ con mở bài làm
                </button>
              </div>

              {report.items.length === 0 ? (
                <p className="text-base text-slate-500 py-6 text-center">
                  Thầy/cô chưa giao bài tập nào cho lớp này.
                </p>
              ) : (
                <div className="space-y-3">
                  {report.items.map((item) => {
                    const stLabel =
                      SUBMISSION_STATUS_LABEL[item.status as SubmissionStatus] || item.status;
                    return (
                      <div
                        key={item.assignmentId}
                        className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="font-bold text-base text-slate-900">{item.title}</h3>
                          <span
                            className={`text-sm font-bold ${
                              item.status === 'graded'
                                ? 'text-emerald-700'
                                : item.status === 'submitted' || item.status === 'waiting_grade'
                                ? 'text-blue-700'
                                : 'text-slate-500'
                            }`}
                          >
                            {stLabel}
                          </span>
                        </div>
                        <div className="text-sm text-slate-600 flex flex-wrap gap-x-3 gap-y-1">
                          <span>Môn {item.subject}</span>
                          {item.submittedAt && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                Đã nộp: {new Date(item.submittedAt).toLocaleString('vi-VN')}
                              </span>
                            </>
                          )}
                        </div>
                        {item.published ? (
                          <div className="pt-2 border-t border-slate-200 space-y-1">
                            <p className="text-base font-bold text-emerald-800 inline-flex items-center gap-1.5">
                              <CheckCircle2 className="w-4 h-4" />
                              Điểm giáo viên công bố:{' '}
                              <span className="font-mono-tabular">
                                {item.finalScore ?? '—'} / {item.maxScore ?? '—'} điểm
                              </span>
                            </p>
                            {item.teacherComment && (
                              <p className="text-sm text-slate-800">
                                <strong>Nhận xét của thầy/cô:</strong> {item.teacherComment}
                              </p>
                            )}
                          </div>
                        ) : (
                          item.submittedAt && (
                            <p className="text-xs text-slate-500">
                              Kết quả chi tiết sẽ hiển thị sau khi thầy/cô chấm và công bố.
                            </p>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-500">
              Nhập mã lớp, chọn tên con và mã PIN bên trái để xem tình hình làm bài và nhận xét của giáo viên.
            </div>
          )}

          {/* Local Device Offline Drafts & Queue Status */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <Clock className="w-5 h-5 text-blue-700" />
              Trạng thái lưu bài trên thiết bị này
            </h3>
            {queuedItems.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-900 font-medium">
                Đang có <strong>{queuedItems.length}</strong> bài làm ở trạng thái <strong>Chờ gửi</strong> (khi thiết bị có Internet và học sinh mở Góc Học Sinh, hệ thống sẽ tự động gửi lên máy chủ).
              </div>
            )}
            {localDrafts.length === 0 ? (
              <p className="text-sm text-slate-500">
                Chưa có bản lưu bài làm nào trên thiết bị này.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
                {localDrafts.slice(0, 6).map((d) => (
                  <div key={d.key} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div>
                      <p className="font-semibold text-slate-900">{d.studentName || 'Bài làm trên máy'}</p>
                      <p className="text-xs text-slate-500 font-mono-tabular">
                        Lưu gần nhất: {new Date(d.updatedAt).toLocaleString('vi-VN')}
                      </p>
                    </div>
                    <span className="font-semibold text-blue-700">
                      {SUBMISSION_STATUS_LABEL[d.status]}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
