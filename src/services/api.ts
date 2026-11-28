import type {
  AnswerMap,
  Assignment,
  Classroom,
  ItemGrade,
  StudentItem,
  StudentSession,
  SubmissionRecord,
  Worksheet,
} from '../types/edu';
import {
  listQueuedSubmissions,
  removeQueuedSubmission,
  saveAnswerDraftOffline,
} from '../storage/offlineDb';

// In-memory auth tokens (never stored in localStorage/sessionStorage for security)
let teacherToken: string | null = null;
let studentSessionMem: StudentSession | null = null;

export function setTeacherToken(token: string | null) {
  teacherToken = token;
}

export function getTeacherToken(): string | null {
  return teacherToken;
}

export function setStudentSessionMem(session: StudentSession | null) {
  studentSessionMem = session;
}

export function getStudentSessionMem(): StudentSession | null {
  return studentSessionMem;
}

async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
  authMode: 'none' | 'teacher' | 'student' = 'none'
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (authMode === 'teacher' && teacherToken) {
    headers.set('Authorization', `Bearer ${teacherToken}`);
  } else if (authMode === 'student' && studentSessionMem?.token) {
    headers.set('Authorization', `Bearer ${studentSessionMem.token}`);
  }

  const res = await fetch(url, { ...options, headers });
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    let msg = `Lỗi máy chủ (${res.status})`;
    if (contentType.includes('application/json')) {
      const errBody = await res.json().catch(() => null);
      if (errBody?.error) msg = String(errBody.error);
    }
    throw new Error(msg);
  }
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.arrayBuffer()) as unknown as T;
}

// --- TEACHER AUTH ---
export const teacherAuthApi = {
  status: () =>
    apiFetch<{ configured: boolean; authenticated: boolean }>(
      '/api/auth/teacher/status',
      {},
      'teacher'
    ),
  setup: async (passcode: string) => {
    const res = await apiFetch<{ ok: boolean; token: string }>('/api/auth/teacher/setup', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    });
    teacherToken = res.token;
    return res;
  },
  login: async (passcode: string) => {
    const res = await apiFetch<{ ok: boolean; token: string }>('/api/auth/teacher/login', {
      method: 'POST',
      body: JSON.stringify({ passcode }),
    });
    teacherToken = res.token;
    return res;
  },
  changePassword: (currentPasscode: string, newPasscode: string) =>
    apiFetch<{ ok: boolean }>(
      '/api/auth/teacher/change-password',
      {
        method: 'POST',
        body: JSON.stringify({ currentPasscode, newPasscode }),
      },
      'teacher'
    ),
  logout: async () => {
    if (teacherToken) {
      await apiFetch('/api/auth/logout', { method: 'POST' }, 'teacher').catch(() => {});
    }
    teacherToken = null;
  },
};

// --- CLASSES & STUDENTS ---
export const classApi = {
  list: () => apiFetch<{ classes: Classroom[] }>('/api/classes', {}, 'teacher'),
  create: (name: string, grade: number) =>
    apiFetch<{ classroom: Classroom }>(
      '/api/classes',
      { method: 'POST', body: JSON.stringify({ name, grade }) },
      'teacher'
    ),
  remove: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/classes/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'teacher'),
  addStudent: (classId: string, name: string) =>
    apiFetch<{ student: StudentItem }>(
      `/api/classes/${encodeURIComponent(classId)}/students`,
      { method: 'POST', body: JSON.stringify({ name }) },
      'teacher'
    ),
  resetStudentPin: (classId: string, studentId: string) =>
    apiFetch<{ ok: boolean; freshPin: string }>(
      `/api/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}/reset-pin`,
      { method: 'POST' },
      'teacher'
    ),
  removeStudent: (classId: string, studentId: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}`,
      { method: 'DELETE' },
      'teacher'
    ),
  lookupByCode: (code: string) =>
    apiFetch<{
      classroom: { id: string; name: string; grade: number; code: string; students: { id: string; name: string }[] };
    }>(`/api/classes/lookup/${encodeURIComponent(code)}`),
};

// --- PDFs & WORKSHEETS ---
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const worksheetApi = {
  uploadPdf: (id: string, name: string, pageCount: number, data: ArrayBuffer) =>
    apiFetch<{ ok: boolean; id: string; size: number }>(
      '/api/pdfs',
      {
        method: 'POST',
        body: JSON.stringify({ id, name, pageCount, base64Data: arrayBufferToBase64(data) }),
      },
      'teacher'
    ),
  downloadPdf: (pdfId: string, role: 'teacher' | 'student') =>
    apiFetch<ArrayBuffer>(`/api/pdfs/${encodeURIComponent(pdfId)}`, {}, role),
  list: () => apiFetch<{ worksheets: Worksheet[] }>('/api/worksheets', {}, 'teacher'),
  save: (worksheet: Worksheet) =>
    apiFetch<{ ok: boolean; id: string; updatedAt: string }>(
      '/api/worksheets',
      { method: 'POST', body: JSON.stringify({ worksheet }) },
      'teacher'
    ),
  remove: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/worksheets/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'teacher'),
};

// --- ASSIGNMENTS ---
export interface StudentAssignmentPayload {
  id: string;
  worksheetId: string;
  classId: string;
  className: string;
  title: string;
  dueDate: string | null;
  createdAt: string;
  worksheet: Worksheet;
  submission: {
    id: string;
    status: string;
    submittedAt: string | null;
    gradedAt: string | null;
    finalScore: number | null;
    maxScore: number;
    teacherComment: string;
    published: boolean;
    answers: AnswerMap;
    itemGrades: Record<string, ItemGrade>;
  } | null;
}

export const assignmentApi = {
  listTeacher: () => apiFetch<{ assignments: Assignment[] }>('/api/assignments', {}, 'teacher'),
  create: (payload: {
    worksheetId: string;
    classId: string;
    title: string;
    dueDate?: string | null;
    targetStudentIds?: string[] | null;
  }) =>
    apiFetch<{ assignment: Assignment }>(
      '/api/assignments',
      { method: 'POST', body: JSON.stringify(payload) },
      'teacher'
    ),
  remove: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/assignments/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'teacher'),
  listStudent: () =>
    apiFetch<{ assignments: StudentAssignmentPayload[] }>('/api/assignments', {}, 'student'),
};

// --- STUDENT AUTH & SUBMISSIONS ---
export const studentApi = {
  login: async (classCode: string, studentId: string, pin: string) => {
    const res = await apiFetch<{ session: StudentSession }>('/api/auth/student/login', {
      method: 'POST',
      body: JSON.stringify({ classCode, studentId, pin }),
    });
    studentSessionMem = res.session;
    return res.session;
  },
  logout: async () => {
    if (studentSessionMem?.token) {
      await apiFetch('/api/auth/logout', { method: 'POST' }, 'student').catch(() => {});
    }
    studentSessionMem = null;
  },
  submit: (payload: { assignmentId: string; clientSubmissionId: string; answers: AnswerMap }) =>
    apiFetch<{ ok: boolean; submissionId: string; status: string; submittedAt: string }>(
      '/api/submissions',
      { method: 'POST', body: JSON.stringify(payload) },
      'student'
    ),
};

export const teacherSubmissionApi = {
  list: () => apiFetch<{ submissions: SubmissionRecord[] }>('/api/submissions', {}, 'teacher'),
  grade: (
    submissionId: string,
    payload: {
      itemGrades: Record<string, ItemGrade>;
      finalScore: number | null;
      teacherComment: string;
      published: boolean;
    }
  ) =>
    apiFetch<{ ok: boolean; gradedAt: string; published: boolean }>(
      `/api/submissions/${encodeURIComponent(submissionId)}/grade`,
      { method: 'PATCH', body: JSON.stringify(payload) },
      'teacher'
    ),
};

// --- PARENT LOOKUP ---
export interface ParentLookupItem {
  assignmentId: string;
  title: string;
  worksheetTitle: string;
  subject: string;
  dueDate: string | null;
  status: string;
  submittedAt: string | null;
  gradedAt: string | null;
  finalScore: number | null;
  maxScore: number | null;
  teacherComment: string;
  published: boolean;
}

export const parentApi = {
  lookup: (classCode: string, studentId: string, pin: string) =>
    apiFetch<{
      student: { id: string; name: string };
      classroom: { id: string; name: string; grade: number; code: string };
      items: ParentLookupItem[];
    }>('/api/parent/lookup', {
      method: 'POST',
      body: JSON.stringify({ classCode, studentId, pin }),
    }),
};

/** Flush queued offline submissions when network returns and student session is valid */
export async function flushOfflineSubmissionQueue(): Promise<{
  syncedCount: number;
  remainingCount: number;
}> {
  const queue = await listQueuedSubmissions();
  if (queue.length === 0 || !navigator.onLine || !studentSessionMem?.token) {
    return { syncedCount: 0, remainingCount: queue.length };
  }
  let syncedCount = 0;
  for (const item of queue) {
    if (item.studentId !== studentSessionMem.studentId) continue;
    try {
      await studentApi.submit({
        assignmentId: item.assignmentId,
        clientSubmissionId: item.clientSubmissionId,
        answers: item.answers,
      });
      await removeQueuedSubmission(item.clientSubmissionId);
      await saveAnswerDraftOffline({
        key: `${item.studentId}_${item.worksheetId}`,
        worksheetId: item.worksheetId,
        assignmentId: item.assignmentId,
        studentName: item.studentName,
        answers: item.answers,
        status: 'submitted',
        updatedAt: new Date().toISOString(),
      });
      syncedCount += 1;
    } catch {
      // Keep in queue for next attempt
    }
  }
  const remaining = await listQueuedSubmissions();
  return { syncedCount, remainingCount: remaining.length };
}
