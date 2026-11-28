import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  db,
  hashSecret,
  verifySecret,
  createSession,
  getSession,
  revokeSession,
  generateClassCode,
  generateStudentPin,
  resolveSafePdfPath,
  type SessionInfo,
} from './server/db.ts';
import type { AnswerMap, ItemGrade, Question, SubQuestion } from './src/types/edu.ts';

interface AuthedRequest extends Request {
  session?: SessionInfo;
  bearerToken?: string;
}

function extractBearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice(7).trim();
}

function requireAuth(role?: 'teacher' | 'student') {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const token = extractBearer(req);
    const session = getSession(token);
    if (!session) {
      res.status(401).json({ error: 'Phiên đăng nhập chưa hợp lệ hoặc đã hết hạn.' });
      return;
    }
    if (role && session.role !== role) {
      res.status(403).json({ error: 'Bạn không có quyền thực hiện thao tác này.' });
      return;
    }
    req.session = session;
    req.bearerToken = token;
    next();
  };
}

function isTeacherConfigured(): boolean {
  const row = db.prepare(`SELECT id FROM teacher_auth WHERE id = 1`).get();
  return Boolean(row);
}

// Simple in-memory brute-force protection for login endpoints (max 10 failed attempts / 15 min)
const loginFailureMap = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

function getRateLimitKey(req: Request, scope: string): string {
  const ip = (req.ip || req.socket.remoteAddress || 'unknown').trim();
  return `${scope}:${ip}`;
}

function isLoginRateLimited(req: Request, scope: string): boolean {
  const key = getRateLimitKey(req, scope);
  const entry = loginFailureMap.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    loginFailureMap.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(req: Request, scope: string): void {
  const key = getRateLimitKey(req, scope);
  const now = Date.now();
  const entry = loginFailureMap.get(key);
  if (!entry || now > entry.resetAt) {
    loginFailureMap.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearLoginFailures(req: Request, scope: string): void {
  loginFailureMap.delete(getRateLimitKey(req, scope));
}

/** Strip answer keys when delivering a worksheet to a student */
function sanitizeQuestionsForStudent(questions: Question[]): Question[] {
  const stripConfig = (cfg: Question['config']): Question['config'] => ({
    ...cfg,
    correctOptionIds: undefined,
    correctMatches: undefined,
    correctOrderIds: undefined,
    acceptedShortAnswers: undefined,
    sampleRubric: undefined,
    statements: cfg.statements?.map((s) => ({ id: s.id, text: s.text })),
    dragSlots: cfg.dragSlots?.map((s) => ({ id: s.id, label: s.label })),
    blanks: cfg.blanks?.map((b) => ({ id: b.id, prompt: b.prompt, acceptedAnswers: [] })),
    mathRows: cfg.mathRows?.map((row) =>
      row.map((cell) => (cell.isBlank ? { ...cell, value: undefined } : cell))
    ),
    table: cfg.table
      ? {
          headers: cfg.table.headers,
          rows: cfg.table.rows.map((r) => ({
            id: r.id,
            cells: r.cells.map((c) => ({
              colIndex: c.colIndex,
              fixedText: c.fixedText,
              isEditable: c.isEditable,
            })),
          })),
        }
      : undefined,
    classify: cfg.classify
      ? {
          groups: cfg.classify.groups,
          items: cfg.classify.items.map((it) => ({ id: it.id, text: it.text })),
        }
      : undefined,
  });

  return questions.map((q) => ({
    ...q,
    config: stripConfig(q.config),
    subQuestions: q.subQuestions.map((sq) => ({
      ...sq,
      config: stripConfig(sq.config),
    })),
  }));
}

function normalizeVietnamese(val: string): string {
  return val.trim().toLowerCase().replace(/\s+/g, ' ');
}

function gradeItemServer(
  item: Pick<
    Question | SubQuestion,
    'id' | 'interactionType' | 'config' | 'points' | 'answerConfirmed' | 'gradingMode'
  >,
  answers: AnswerMap
): ItemGrade {
  const ans = answers[item.id];
  const maxScore = Number(item.points) || 1;
  const manualOnly = new Set([
    'essay',
    'circle_target',
    'coloring',
    'image_marker',
    'draw_write',
  ]);

  if (
    manualOnly.has(item.interactionType) ||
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

  let isCorrect = false;
  let partialRatio: number | null = null;
  const cfg = item.config || {};

  switch (item.interactionType) {
    case 'single_choice': {
      const expected = cfg.correctOptionIds?.[0];
      const chosen = ans.selectedOptionIds?.[0];
      isCorrect = Boolean(expected && chosen && expected === chosen);
      break;
    }
    case 'multiple_choice': {
      const expected = new Set(cfg.correctOptionIds || []);
      const chosen = new Set(ans.selectedOptionIds || []);
      isCorrect =
        expected.size > 0 &&
        expected.size === chosen.size &&
        [...expected].every((id) => chosen.has(id));
      break;
    }
    case 'true_false': {
      const statements = cfg.statements || [];
      const keyCount = statements.filter((s) => typeof s.correct === 'boolean').length;
      if (keyCount === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const s of statements) {
        if (typeof s.correct === 'boolean' && ans.trueFalseMap?.[s.id] === s.correct) {
          right += 1;
        }
      }
      partialRatio = right / keyCount;
      isCorrect = right === keyCount;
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
      for (const slot of slots) {
        if (ans.dragAssignments?.[slot.id] === slot.correctTokenId) right += 1;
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
        const val = normalizeVietnamese(ans.blankValues?.[b.id] || '');
        if (b.acceptedAnswers.some((acc) => normalizeVietnamese(acc) === val)) right += 1;
      }
      partialRatio = right / blanks.length;
      isCorrect = right === blanks.length;
      break;
    }
    case 'order_words':
    case 'order_images': {
      const expected = cfg.correctOrderIds || [];
      const actual = ans.orderedIds || [];
      if (expected.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      isCorrect =
        expected.length === actual.length && expected.every((id, idx) => actual[idx] === id);
      break;
    }
    case 'math_fill': {
      const blanks = (cfg.mathRows || []).flat().filter((c) => c.isBlank && c.value);
      if (blanks.length === 0) {
        return { itemId: item.id, score: null, maxScore, autoGraded: false, needsManualReview: true };
      }
      let right = 0;
      for (const cell of blanks) {
        if (normalizeVietnamese(ans.mathValues?.[cell.id] || '') === normalizeVietnamese(cell.value || '')) {
          right += 1;
        }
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
      const val = normalizeVietnamese(ans.textValue || '');
      isCorrect = accepted.some((acc) => normalizeVietnamese(acc) === val);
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
        if (normalizeVietnamese(ans.tableValues?.[cell.key] || '') === normalizeVietnamese(cell.val)) {
          right += 1;
        }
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

function autoGradeWorksheetServer(questions: Question[], answers: AnswerMap) {
  const itemGrades: Record<string, ItemGrade> = {};
  let autoScore = 0;
  let maxScore = 0;
  let needsManual = false;

  for (const q of questions) {
    if (q.subQuestions && q.subQuestions.length > 0) {
      for (const sq of q.subQuestions) {
        const g = gradeItemServer(sq, answers);
        itemGrades[sq.id] = g;
        maxScore += g.maxScore;
        if (g.needsManualReview) needsManual = true;
        if (typeof g.score === 'number') autoScore += g.score;
      }
    } else {
      const g = gradeItemServer(q, answers);
      itemGrades[q.id] = g;
      maxScore += g.maxScore;
      if (g.needsManualReview) needsManual = true;
      if (typeof g.score === 'number') autoScore += g.score;
    }
  }

  return {
    itemGrades,
    autoScore: Math.round(autoScore * 100) / 100,
    maxScore: Math.round(maxScore * 100) / 100,
    needsManual,
  };
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '55mb' }));

  // Serve PDF.js CMap and standard font binaries so Vietnamese ToUnicode CMaps decode accurately
  app.use(
    '/pdfjs-cmaps',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/cmaps'), {
      maxAge: '7d',
    })
  );
  app.use(
    '/pdfjs-standard-fonts',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts'), {
      maxAge: '7d',
    })
  );

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  // --- TEACHER AUTH (Self-contained server-side scrypt hash, zero env vars required) ---
  app.get('/api/auth/teacher/status', (req: AuthedRequest, res) => {
    const token = extractBearer(req);
    const session = getSession(token);
    res.json({
      configured: isTeacherConfigured(),
      authenticated: session?.role === 'teacher',
    });
  });

  app.post('/api/auth/teacher/setup', (req, res) => {
    if (isTeacherConfigured()) {
      res.status(409).json({ error: 'Tài khoản giáo viên đã được thiết lập trước đó.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (passcode.length < 6 || passcode.length > 64) {
      res.status(400).json({ error: 'Mật khẩu giáo viên cần có từ 6 đến 64 ký tự.' });
      return;
    }
    const { hash, salt } = hashSecret(passcode);
    try {
      db.prepare(
        `INSERT INTO teacher_auth (id, passcode_hash, salt, created_at) VALUES (1, ?, ?, ?)`
      ).run(hash, salt, new Date().toISOString());
    } catch {
      res.status(409).json({ error: 'Tài khoản giáo viên đã được thiết lập.' });
      return;
    }
    const token = createSession('teacher');
    res.json({ ok: true, token });
  });

  app.post('/api/auth/teacher/login', (req, res) => {
    if (isLoginRateLimited(req, 'teacher')) {
      res.status(429).json({ error: 'Nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.' });
      return;
    }
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
    if (!passcode) {
      res.status(400).json({ error: 'Vui lòng nhập mật khẩu giáo viên.' });
      return;
    }
    const row = db
      .prepare(`SELECT passcode_hash, salt FROM teacher_auth WHERE id = 1`)
      .get() as { passcode_hash: string; salt: string } | undefined;
    if (!row) {
      res.status(400).json({ error: 'Chưa tạo mật khẩu giáo viên. Hãy thiết lập lần đầu.' });
      return;
    }
    const valid = verifySecret(passcode, row.passcode_hash, row.salt);
    if (!valid) {
      recordLoginFailure(req, 'teacher');
      res.status(401).json({ error: 'Mật khẩu giáo viên không đúng.' });
      return;
    }
    clearLoginFailures(req, 'teacher');
    const token = createSession('teacher');
    res.json({ ok: true, token });
  });

  app.post('/api/auth/teacher/change-password', requireAuth('teacher'), (req, res) => {
    const currentPasscode =
      typeof req.body?.currentPasscode === 'string' ? req.body.currentPasscode.trim() : '';
    const newPasscode =
      typeof req.body?.newPasscode === 'string' ? req.body.newPasscode.trim() : '';
    if (newPasscode.length < 6 || newPasscode.length > 64) {
      res.status(400).json({ error: 'Mật khẩu mới cần có từ 6 đến 64 ký tự.' });
      return;
    }
    const row = db
      .prepare(`SELECT passcode_hash, salt FROM teacher_auth WHERE id = 1`)
      .get() as { passcode_hash: string; salt: string } | undefined;
    if (!row || !verifySecret(currentPasscode, row.passcode_hash, row.salt)) {
      res.status(401).json({ error: 'Mật khẩu hiện tại không đúng.' });
      return;
    }
    const { hash, salt } = hashSecret(newPasscode);
    db.prepare(`UPDATE teacher_auth SET passcode_hash = ?, salt = ? WHERE id = 1`).run(hash, salt);
    res.json({ ok: true });
  });

  app.post('/api/auth/logout', (req, res) => {
    const token = extractBearer(req);
    if (token) revokeSession(token);
    res.json({ ok: true });
  });

  // --- CLASSES & STUDENTS ---
  app.get('/api/classes', requireAuth('teacher'), (_req, res) => {
    const classes = db
      .prepare(`SELECT id, name, grade, code, created_at FROM classes ORDER BY created_at DESC`)
      .all() as { id: string; name: string; grade: number; code: string; created_at: string }[];

    const studentStmt = db.prepare(
      `SELECT id, class_id, name, created_at FROM students WHERE class_id = ? ORDER BY name ASC`
    );

    const result = classes.map((c) => ({
      id: c.id,
      name: c.name,
      grade: c.grade,
      code: c.code,
      createdAt: c.created_at,
      students: (
        studentStmt.all(c.id) as { id: string; class_id: string; name: string; created_at: string }[]
      ).map((s) => ({
        id: s.id,
        classId: s.class_id,
        name: s.name,
        createdAt: s.created_at,
      })),
    }));
    res.json({ classes: result });
  });

  app.post('/api/classes', requireAuth('teacher'), (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const grade = Number(req.body?.grade);
    if (!name || name.length > 80 || !Number.isInteger(grade) || grade < 1 || grade > 5) {
      res.status(400).json({ error: 'Tên lớp không hợp lệ hoặc khối lớp phải từ 1 đến 5.' });
      return;
    }
    const id = crypto.randomUUID();
    let code = generateClassCode();
    while (db.prepare(`SELECT id FROM classes WHERE code = ?`).get(code)) {
      code = generateClassCode();
    }
    const createdAt = new Date().toISOString();
    db.prepare(`INSERT INTO classes (id, name, grade, code, created_at) VALUES (?, ?, ?, ?, ?)`).run(
      id,
      name,
      grade,
      code,
      createdAt
    );
    res.status(201).json({
      classroom: { id, name, grade, code, createdAt, students: [] },
    });
  });

  app.delete('/api/classes/:id', requireAuth('teacher'), (req, res) => {
    db.prepare(`DELETE FROM classes WHERE id = ?`).run(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/classes/:id/students', requireAuth('teacher'), (req, res) => {
    const classId = req.params.id;
    const cls = db.prepare(`SELECT id FROM classes WHERE id = ?`).get(classId);
    if (!cls) {
      res.status(404).json({ error: 'Không tìm thấy lớp học.' });
      return;
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 100) {
      res.status(400).json({ error: 'Vui lòng nhập họ tên học sinh hợp lệ.' });
      return;
    }
    const id = crypto.randomUUID();
    const freshPin = generateStudentPin();
    const { hash, salt } = hashSecret(freshPin);
    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO students (id, class_id, name, pin_hash, pin_salt, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, classId, name, hash, salt, createdAt);
    res.status(201).json({
      student: { id, classId, name, createdAt, freshPin },
    });
  });

  app.post('/api/classes/:id/students/:studentId/reset-pin', requireAuth('teacher'), (req, res) => {
    const { id: classId, studentId } = req.params;
    const exists = db
      .prepare(`SELECT id FROM students WHERE id = ? AND class_id = ?`)
      .get(studentId, classId);
    if (!exists) {
      res.status(404).json({ error: 'Không tìm thấy học sinh.' });
      return;
    }
    const freshPin = generateStudentPin();
    const { hash, salt } = hashSecret(freshPin);
    db.prepare(`UPDATE students SET pin_hash = ?, pin_salt = ? WHERE id = ?`).run(
      hash,
      salt,
      studentId
    );
    res.json({ ok: true, freshPin });
  });

  app.delete('/api/classes/:id/students/:studentId', requireAuth('teacher'), (req, res) => {
    db.prepare(`DELETE FROM students WHERE id = ? AND class_id = ?`).run(
      req.params.studentId,
      req.params.id
    );
    res.json({ ok: true });
  });

  // Public class lookup by code (ONLY returns class info & student display names — zero PINs or submissions)
  app.get('/api/classes/lookup/:code', (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,12}$/.test(code)) {
      res.status(400).json({ error: 'Mã lớp không đúng định dạng.' });
      return;
    }
    const cls = db
      .prepare(`SELECT id, name, grade, code FROM classes WHERE code = ?`)
      .get(code) as { id: string; name: string; grade: number; code: string } | undefined;
    if (!cls) {
      res.status(404).json({ error: 'Không tìm thấy lớp học với mã này.' });
      return;
    }
    const students = db
      .prepare(`SELECT id, name FROM students WHERE class_id = ? ORDER BY name ASC`)
      .all(cls.id) as { id: string; name: string }[];
    res.json({ classroom: { ...cls, students } });
  });

  // Student PIN authentication (no email required, strictly scoped to that student)
  app.post('/api/auth/student/login', (req, res) => {
    if (isLoginRateLimited(req, 'student')) {
      res.status(429).json({ error: 'Nhập sai mã PIN quá nhiều lần. Vui lòng thử lại sau 15 phút.' });
      return;
    }
    const classCode = String(req.body?.classCode || '').trim().toUpperCase();
    const studentId = String(req.body?.studentId || '').trim();
    const pin = String(req.body?.pin || '').trim();
    if (!classCode || !studentId || !/^\d{4}$/.test(pin)) {
      res.status(400).json({ error: 'Vui lòng chọn lớp, tên học sinh và nhập mã PIN 4 chữ số.' });
      return;
    }
    const cls = db
      .prepare(`SELECT id, name, code FROM classes WHERE code = ?`)
      .get(classCode) as { id: string; name: string; code: string } | undefined;
    if (!cls) {
      recordLoginFailure(req, 'student');
      res.status(404).json({ error: 'Không tìm thấy lớp học.' });
      return;
    }
    const student = db
      .prepare(`SELECT id, name, pin_hash, pin_salt FROM students WHERE id = ? AND class_id = ?`)
      .get(studentId, cls.id) as
      | { id: string; name: string; pin_hash: string; pin_salt: string }
      | undefined;
    if (!student || !verifySecret(pin, student.pin_hash, student.pin_salt)) {
      recordLoginFailure(req, 'student');
      res.status(401).json({ error: 'Mã PIN không đúng. Em hãy kiểm tra lại mã thầy/cô đã phát nhé.' });
      return;
    }
    clearLoginFailures(req, 'student');
    const token = createSession('student', { studentId: student.id, classId: cls.id });
    res.json({
      session: {
        token,
        studentId: student.id,
        studentName: student.name,
        classId: cls.id,
        className: cls.name,
        classCode: cls.code,
      },
    });
  });

  // --- PDF UPLOAD & DOWNLOAD ---
  app.post('/api/pdfs', requireAuth('teacher'), (req, res) => {
    const id = typeof req.body?.id === 'string' && /^[a-f0-9-]{8,64}$/i.test(req.body.id)
      ? req.body.id
      : crypto.randomUUID();
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 180) : 'document.pdf';
    const pageCount = Number(req.body?.pageCount) || 1;
    const base64Data = typeof req.body?.base64Data === 'string' ? req.body.base64Data : '';
    if (!base64Data) {
      res.status(400).json({ error: 'Thiếu dữ liệu tệp PDF.' });
      return;
    }
    const buf = Buffer.from(base64Data, 'base64');
    if (buf.length < 8 || buf.subarray(0, 5).toString('ascii') !== '%PDF-') {
      res.status(400).json({ error: 'Tệp tải lên không phải định dạng PDF hợp lệ.' });
      return;
    }
    if (buf.length > 50 * 1024 * 1024) {
      res.status(413).json({ error: 'Tệp PDF vượt quá giới hạn 50MB.' });
      return;
    }
    const fileName = `${id}.pdf`;
    const safePath = resolveSafePdfPath(fileName);
    if (!safePath) {
      res.status(400).json({ error: 'Mã định danh tệp không hợp lệ.' });
      return;
    }
    fs.writeFileSync(safePath, buf);
    db.prepare(
      `INSERT OR REPLACE INTO pdf_files (id, name, size, page_count, file_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, name, buf.length, pageCount, fileName, new Date().toISOString());
    res.status(201).json({ ok: true, id, size: buf.length });
  });

  app.get('/api/pdfs/:id', requireAuth(), (req: AuthedRequest, res) => {
    const pdfId = String(req.params.id || '');
    const row = db
      .prepare(`SELECT id, name, file_name FROM pdf_files WHERE id = ?`)
      .get(pdfId) as { id: string; name: string; file_name: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Không tìm thấy tệp PDF trên máy chủ.' });
      return;
    }
    // If student, verify they actually have an assignment referencing this PDF
    if (req.session?.role === 'student') {
      const assigned = db
        .prepare(
          `SELECT a.id, a.target_student_ids_json
           FROM assignments a
           JOIN worksheets w ON w.id = a.worksheet_id
           WHERE a.class_id = ? AND w.pdf_id = ?`
        )
        .all(req.session.classId, pdfId) as { id: string; target_student_ids_json: string | null }[];
      const allowed = assigned.some((a) => {
        if (!a.target_student_ids_json) return true;
        try {
          const ids = JSON.parse(a.target_student_ids_json) as string[];
          return ids.includes(req.session!.studentId!);
        } catch {
          return false;
        }
      });
      if (!allowed) {
        res.status(403).json({ error: 'Bạn không có quyền truy cập tài liệu này.' });
        return;
      }
    }
    const safePath = resolveSafePdfPath(row.file_name);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Tệp PDF không còn tồn tại trong kho lưu trữ.' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(safePath);
  });

  // --- WORKSHEETS ---
  app.get('/api/worksheets', requireAuth('teacher'), (_req, res) => {
    const rows = db
      .prepare(`SELECT * FROM worksheets ORDER BY updated_at DESC`)
      .all() as Record<string, unknown>[];
    const worksheets = rows.map((r) => ({
      id: r.id,
      pdfId: r.pdf_id,
      pdfName: r.pdf_name,
      pdfSize: r.pdf_size,
      totalPages: r.total_pages,
      title: r.title,
      grade: r.grade,
      subject: r.subject,
      topic: typeof r.topic === 'string' ? r.topic : '',
      selectedPages: JSON.parse(String(r.selected_pages_json)),
      questions: JSON.parse(String(r.questions_json)),
      isDraft: Boolean(r.is_draft),
      isVbtTinHoc3: Boolean(r.is_vbt_tinhoc3),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
    res.json({ worksheets });
  });

  app.post('/api/worksheets', requireAuth('teacher'), (req, res) => {
    const w = req.body?.worksheet;
    if (!w || typeof w.id !== 'string' || typeof w.title !== 'string') {
      res.status(400).json({ error: 'Dữ liệu bài tập không hợp lệ.' });
      return;
    }
    const now = new Date().toISOString();
    db.prepare(
      `INSERT OR REPLACE INTO worksheets
       (id, pdf_id, pdf_name, pdf_size, total_pages, title, grade, subject, topic, selected_pages_json, questions_json, is_draft, is_vbt_tinhoc3, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      w.id,
      String(w.pdfId || ''),
      String(w.pdfName || ''),
      Number(w.pdfSize) || 0,
      Number(w.totalPages) || 1,
      String(w.title).trim().slice(0, 200),
      Math.min(5, Math.max(1, Number(w.grade) || 1)),
      String(w.subject || 'Nội dung khác').slice(0, 80),
      String(w.topic || '').trim().slice(0, 140),
      JSON.stringify(Array.isArray(w.selectedPages) ? w.selectedPages : []),
      JSON.stringify(Array.isArray(w.questions) ? w.questions : []),
      w.isDraft ? 1 : 0,
      w.isVbtTinHoc3 ? 1 : 0,
      String(w.createdAt || now),
      now
    );
    res.status(201).json({ ok: true, id: w.id, updatedAt: now });
  });

  app.delete('/api/worksheets/:id', requireAuth('teacher'), (req, res) => {
    db.prepare(`DELETE FROM worksheets WHERE id = ?`).run(req.params.id);
    res.json({ ok: true });
  });

  // --- ASSIGNMENTS ---
  app.get('/api/assignments', requireAuth(), (req: AuthedRequest, res) => {
    if (req.session?.role === 'teacher') {
      const rows = db
        .prepare(
          `SELECT a.*, w.title AS worksheet_title, w.pdf_id, c.name AS class_name
           FROM assignments a
           JOIN worksheets w ON w.id = a.worksheet_id
           JOIN classes c ON c.id = a.class_id
           ORDER BY a.created_at DESC`
        )
        .all() as Record<string, unknown>[];
      res.json({
        assignments: rows.map((r) => {
          let snapshotWorksheet = null;
          if (typeof r.snapshot_json === 'string' && r.snapshot_json) {
            try {
              snapshotWorksheet = JSON.parse(r.snapshot_json);
            } catch {
              snapshotWorksheet = null;
            }
          }
          return {
            id: r.id,
            worksheetId: r.worksheet_id,
            worksheetTitle: r.worksheet_title,
            pdfId: r.pdf_id,
            classId: r.class_id,
            className: r.class_name,
            targetStudentIds: r.target_student_ids_json
              ? JSON.parse(String(r.target_student_ids_json))
              : null,
            title: r.title,
            dueDate: r.due_date,
            createdAt: r.created_at,
            snapshotWorksheet,
          };
        }),
      });
      return;
    }

    // Student sees ONLY assignments for their class & targeted to them (or whole class)
    const rows = db
      .prepare(
        `SELECT a.*, w.pdf_id, w.pdf_name, w.pdf_size, w.total_pages, w.title AS worksheet_title,
                w.grade, w.subject, w.topic, w.selected_pages_json, w.questions_json, c.name AS class_name
         FROM assignments a
         JOIN worksheets w ON w.id = a.worksheet_id
         JOIN classes c ON c.id = a.class_id
         WHERE a.class_id = ?
         ORDER BY a.created_at DESC`
      )
      .all(req.session!.classId) as Record<string, unknown>[];

    const filtered = rows.filter((r) => {
      if (!r.target_student_ids_json) return true;
      try {
        const ids = JSON.parse(String(r.target_student_ids_json)) as string[];
        return ids.includes(req.session!.studentId!);
      } catch {
        return false;
      }
    });

    const subStmt = db.prepare(
      `SELECT id, status, final_score, max_score, teacher_comment, published, submitted_at, graded_at, answers_json, item_grades_json
       FROM submissions WHERE assignment_id = ? AND student_id = ? ORDER BY updated_at DESC LIMIT 1`
    );

    res.json({
      assignments: filtered.map((r) => {
        const sub = subStmt.get(r.id, req.session!.studentId) as Record<string, unknown> | undefined;
        // Prefer immutable assignment snapshot captured at assignment time (fallback to live worksheet only for legacy rows)
        let snapshot: Record<string, unknown> | null = null;
        if (typeof r.snapshot_json === 'string' && r.snapshot_json) {
          try {
            snapshot = JSON.parse(r.snapshot_json) as Record<string, unknown>;
          } catch {
            snapshot = null;
          }
        }
        const rawQuestions = Array.isArray(snapshot?.questions)
          ? (snapshot!.questions as Question[])
          : (JSON.parse(String(r.questions_json)) as Question[]);
        const questions = sanitizeQuestionsForStudent(rawQuestions);
        const published = Boolean(sub?.published);
        return {
          id: r.id,
          worksheetId: r.worksheet_id,
          classId: r.class_id,
          className: r.class_name,
          title: r.title,
          dueDate: r.due_date,
          createdAt: r.created_at,
          worksheet: {
            id: r.worksheet_id,
            pdfId: snapshot?.pdfId ?? r.pdf_id,
            pdfName: snapshot?.pdfName ?? r.pdf_name,
            pdfSize: snapshot?.pdfSize ?? r.pdf_size,
            totalPages: snapshot?.totalPages ?? r.total_pages,
            title: snapshot?.title ?? r.worksheet_title,
            grade: snapshot?.grade ?? r.grade,
            subject: snapshot?.subject ?? r.subject,
            topic: snapshot?.topic ?? (typeof r.topic === 'string' ? r.topic : ''),
            selectedPages: Array.isArray(snapshot?.selectedPages)
              ? snapshot!.selectedPages
              : JSON.parse(String(r.selected_pages_json)),
            questions,
            isDraft: false,
            createdAt: r.created_at,
            updatedAt: snapshot?.updatedAt ?? r.created_at,
          },
          submission: sub
            ? {
                id: sub.id,
                status: sub.status,
                submittedAt: sub.submitted_at,
                gradedAt: published ? sub.graded_at : null,
                finalScore: published ? sub.final_score : null,
                maxScore: sub.max_score,
                teacherComment: published ? sub.teacher_comment : '',
                published,
                answers: JSON.parse(String(sub.answers_json)),
                itemGrades: published ? JSON.parse(String(sub.item_grades_json)) : {},
              }
            : null,
        };
      }),
    });
  });

  app.post('/api/assignments', requireAuth('teacher'), (req, res) => {
    const worksheetId = String(req.body?.worksheetId || '');
    const classId = String(req.body?.classId || '');
    const title = String(req.body?.title || '').trim();
    const dueDate = typeof req.body?.dueDate === 'string' && req.body.dueDate ? req.body.dueDate : null;
    const targetStudentIds = Array.isArray(req.body?.targetStudentIds) && req.body.targetStudentIds.length > 0
      ? req.body.targetStudentIds.map(String)
      : null;

    if (!worksheetId || !classId || !title) {
      res.status(400).json({ error: 'Vui lòng chọn bài tập, lớp học và tiêu đề bài giao.' });
      return;
    }
    const ws = db.prepare(`SELECT * FROM worksheets WHERE id = ?`).get(worksheetId) as
      | Record<string, unknown>
      | undefined;
    const cls = db.prepare(`SELECT id FROM classes WHERE id = ?`).get(classId);
    if (!ws || !cls) {
      res.status(404).json({ error: 'Không tìm thấy bài tập hoặc lớp học trên máy chủ.' });
      return;
    }
    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    // Capture an immutable snapshot of the teacher's confirmed worksheet at assignment time
    const snapshotObj = {
      id: ws.id,
      pdfId: ws.pdf_id,
      pdfName: ws.pdf_name,
      pdfSize: ws.pdf_size,
      totalPages: ws.total_pages,
      title: ws.title,
      grade: ws.grade,
      subject: ws.subject,
      topic: typeof ws.topic === 'string' ? ws.topic : '',
      selectedPages: JSON.parse(String(ws.selected_pages_json)),
      questions: JSON.parse(String(ws.questions_json)),
      isDraft: false,
      isVbtTinHoc3: Boolean(ws.is_vbt_tinhoc3),
      createdAt: ws.created_at,
      updatedAt: ws.updated_at,
    };
    db.prepare(
      `INSERT INTO assignments (id, worksheet_id, class_id, target_student_ids_json, title, due_date, snapshot_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      worksheetId,
      classId,
      targetStudentIds ? JSON.stringify(targetStudentIds) : null,
      title,
      dueDate,
      JSON.stringify(snapshotObj),
      createdAt
    );
    res.status(201).json({
      assignment: {
        id,
        worksheetId,
        classId,
        targetStudentIds,
        title,
        dueDate,
        createdAt,
        snapshotWorksheet: snapshotObj,
      },
    });
  });

  app.delete('/api/assignments/:id', requireAuth('teacher'), (req, res) => {
    db.prepare(`DELETE FROM assignments WHERE id = ?`).run(req.params.id);
    res.json({ ok: true });
  });

  // --- SUBMISSIONS (SERVER-VERIFIED & IDEMPOTENT) ---
  app.post('/api/submissions', requireAuth('student'), (req: AuthedRequest, res) => {
    const assignmentId = String(req.body?.assignmentId || '');
    const clientSubmissionId = String(req.body?.clientSubmissionId || '').trim();
    const answers = (req.body?.answers || {}) as AnswerMap;

    if (!assignmentId || !clientSubmissionId) {
      res.status(400).json({ error: 'Thiếu thông tin bài giao hoặc mã xác nhận nộp bài.' });
      return;
    }

    // Check idempotency key to prevent duplicate submissions from offline queue retry
    const existing = db
      .prepare(`SELECT id, status, submitted_at FROM submissions WHERE client_submission_id = ?`)
      .get(clientSubmissionId) as { id: string; status: string; submitted_at: string } | undefined;
    if (existing) {
      res.json({
        ok: true,
        deduplicated: true,
        submissionId: existing.id,
        status: existing.status,
        submittedAt: existing.submitted_at,
      });
      return;
    }

    const assignment = db
      .prepare(
        `SELECT a.id, a.worksheet_id, a.class_id, a.target_student_ids_json, a.snapshot_json, w.questions_json
         FROM assignments a
         JOIN worksheets w ON w.id = a.worksheet_id
         WHERE a.id = ?`
      )
      .get(assignmentId) as
      | {
          id: string;
          worksheet_id: string;
          class_id: string;
          target_student_ids_json: string | null;
          snapshot_json: string | null;
          questions_json: string;
        }
      | undefined;

    if (!assignment || assignment.class_id !== req.session!.classId) {
      res.status(403).json({ error: 'Bạn không có quyền nộp bài cho bài giao này.' });
      return;
    }
    if (assignment.target_student_ids_json) {
      const allowedIds = JSON.parse(assignment.target_student_ids_json) as string[];
      if (!allowedIds.includes(req.session!.studentId!)) {
        res.status(403).json({ error: 'Bài tập này không được giao cho tài khoản học sinh của em.' });
        return;
      }
    }

    let questions: Question[];
    if (assignment.snapshot_json) {
      try {
        const snap = JSON.parse(assignment.snapshot_json) as { questions?: Question[] };
        questions = Array.isArray(snap.questions)
          ? snap.questions
          : (JSON.parse(assignment.questions_json) as Question[]);
      } catch {
        questions = JSON.parse(assignment.questions_json) as Question[];
      }
    } else {
      questions = JSON.parse(assignment.questions_json) as Question[];
    }
    const graded = autoGradeWorksheetServer(questions, answers);
    const now = new Date().toISOString();
    const status = graded.needsManual ? 'waiting_grade' : 'submitted';

    // Replace previous draft/submission by same student for same assignment or create new
    const prev = db
      .prepare(`SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?`)
      .get(assignmentId, req.session!.studentId) as { id: string } | undefined;

    const submissionId = prev?.id || crypto.randomUUID();
    if (prev) {
      db.prepare(
        `UPDATE submissions
         SET client_submission_id = ?, answers_json = ?, status = ?, item_grades_json = ?,
             auto_score = ?, max_score = ?, submitted_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        clientSubmissionId,
        JSON.stringify(answers),
        status,
        JSON.stringify(graded.itemGrades),
        graded.autoScore,
        graded.maxScore,
        now,
        now,
        submissionId
      );
    } else {
      db.prepare(
        `INSERT INTO submissions
         (id, client_submission_id, assignment_id, worksheet_id, student_id, class_id, answers_json, status,
          item_grades_json, auto_score, max_score, final_score, teacher_comment, published, submitted_at, graded_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', 0, ?, NULL, ?)`
      ).run(
        submissionId,
        clientSubmissionId,
        assignment.id,
        assignment.worksheet_id,
        req.session!.studentId,
        assignment.class_id,
        JSON.stringify(answers),
        status,
        JSON.stringify(graded.itemGrades),
        graded.autoScore,
        graded.maxScore,
        now,
        now
      );
    }

    res.status(201).json({
      ok: true,
      submissionId,
      status,
      submittedAt: now,
    });
  });

  // Teacher Inbox: all submissions with class/student info
  app.get('/api/submissions', requireAuth('teacher'), (_req, res) => {
    const rows = db
      .prepare(
        `SELECT s.*, st.name AS student_name, c.name AS class_name
         FROM submissions s
         JOIN students st ON st.id = s.student_id
         JOIN classes c ON c.id = s.class_id
         ORDER BY s.updated_at DESC`
      )
      .all() as Record<string, unknown>[];

    res.json({
      submissions: rows.map((r) => ({
        id: r.id,
        clientSubmissionId: r.client_submission_id,
        assignmentId: r.assignment_id,
        worksheetId: r.worksheet_id,
        studentId: r.student_id,
        studentName: r.student_name,
        classId: r.class_id,
        className: r.class_name,
        answers: JSON.parse(String(r.answers_json)),
        status: r.status,
        itemGrades: JSON.parse(String(r.item_grades_json)),
        autoScore: r.auto_score,
        maxScore: r.max_score,
        finalScore: r.final_score,
        teacherComment: r.teacher_comment,
        published: Boolean(r.published),
        submittedAt: r.submitted_at,
        gradedAt: r.graded_at,
        updatedAt: r.updated_at,
      })),
    });
  });

  // Teacher grading & publishing
  app.patch('/api/submissions/:id/grade', requireAuth('teacher'), (req, res) => {
    const subId = req.params.id;
    const row = db.prepare(`SELECT id FROM submissions WHERE id = ?`).get(subId);
    if (!row) {
      res.status(404).json({ error: 'Không tìm thấy bài nộp.' });
      return;
    }
    const itemGrades = (req.body?.itemGrades || {}) as Record<string, ItemGrade>;
    const finalScore =
      typeof req.body?.finalScore === 'number' && Number.isFinite(req.body.finalScore)
        ? Math.round(req.body.finalScore * 100) / 100
        : null;
    const teacherComment =
      typeof req.body?.teacherComment === 'string' ? req.body.teacherComment.slice(0, 2000) : '';
    const published = Boolean(req.body?.published);
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE submissions
       SET item_grades_json = ?, final_score = ?, teacher_comment = ?, status = 'graded',
           published = ?, graded_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(JSON.stringify(itemGrades), finalScore, teacherComment, published ? 1 : 0, now, now, subId);

    res.json({ ok: true, gradedAt: now, published });
  });

  // --- PARENT READ-ONLY PROGRESS & RESULTS LOOKUP ---
  app.post('/api/parent/lookup', (req, res) => {
    if (isLoginRateLimited(req, 'parent')) {
      res.status(429).json({ error: 'Tra cứu sai quá nhiều lần. Vui lòng thử lại sau 15 phút.' });
      return;
    }
    const classCode = String(req.body?.classCode || '').trim().toUpperCase();
    const studentId = String(req.body?.studentId || '').trim();
    const pin = String(req.body?.pin || '').trim();
    if (!classCode || !studentId || !/^\d{4}$/.test(pin)) {
      res.status(400).json({ error: 'Vui lòng nhập đầy đủ mã lớp, tên con và mã PIN 4 số.' });
      return;
    }
    const cls = db
      .prepare(`SELECT id, name, grade, code FROM classes WHERE code = ?`)
      .get(classCode) as { id: string; name: string; grade: number; code: string } | undefined;
    if (!cls) {
      recordLoginFailure(req, 'parent');
      res.status(404).json({ error: 'Không tìm thấy lớp học.' });
      return;
    }
    const student = db
      .prepare(`SELECT id, name, pin_hash, pin_salt FROM students WHERE id = ? AND class_id = ?`)
      .get(studentId, cls.id) as
      | { id: string; name: string; pin_hash: string; pin_salt: string }
      | undefined;
    if (!student || !verifySecret(pin, student.pin_hash, student.pin_salt)) {
      recordLoginFailure(req, 'parent');
      res.status(401).json({ error: 'Mã PIN không chính xác.' });
      return;
    }
    clearLoginFailures(req, 'parent');

    const assignments = db
      .prepare(
        `SELECT a.id, a.title, a.due_date, a.created_at, a.target_student_ids_json, w.title AS worksheet_title, w.subject
         FROM assignments a
         JOIN worksheets w ON w.id = a.worksheet_id
         WHERE a.class_id = ?
         ORDER BY a.created_at DESC`
      )
      .all(cls.id) as Record<string, unknown>[];

    const subStmt = db.prepare(
      `SELECT status, submitted_at, graded_at, final_score, max_score, teacher_comment, published
       FROM submissions WHERE assignment_id = ? AND student_id = ? LIMIT 1`
    );

    const items = assignments
      .filter((a) => {
        if (!a.target_student_ids_json) return true;
        try {
          return (JSON.parse(String(a.target_student_ids_json)) as string[]).includes(student.id);
        } catch {
          return false;
        }
      })
      .map((a) => {
        const sub = subStmt.get(a.id, student.id) as Record<string, unknown> | undefined;
        const published = Boolean(sub?.published);
        return {
          assignmentId: a.id,
          title: a.title,
          worksheetTitle: a.worksheet_title,
          subject: a.subject,
          dueDate: a.due_date,
          status: sub ? String(sub.status) : 'not_started',
          submittedAt: sub?.submitted_at ?? null,
          gradedAt: published ? sub?.graded_at ?? null : null,
          finalScore: published ? sub?.final_score ?? null : null,
          maxScore: sub?.max_score ?? null,
          teacherComment: published ? String(sub?.teacher_comment || '') : '',
          published,
        };
      });

    res.json({
      student: { id: student.id, name: student.name },
      classroom: { id: cls.id, name: cls.name, grade: cls.grade, code: cls.code },
      items,
    });
  });

  // Serve PDF.js ToUnicode CMaps & standard fonts in BOTH dev and production so Vietnamese CID fonts decode accurately
  const pdfCmapsDir = path.resolve(process.cwd(), 'node_modules/pdfjs-dist/cmaps');
  const pdfStdFontsDir = path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts');
  if (fs.existsSync(pdfCmapsDir)) {
    app.use('/pdfjs-cmaps', express.static(pdfCmapsDir, { maxAge: '7d' }));
  }
  if (fs.existsSync(pdfStdFontsDir)) {
    app.use('/pdfjs-standard-fonts', express.static(pdfStdFontsDir, { maxAge: '7d' }));
  }

  // Vite middleware in dev, static serving in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PDF EDU KIDS server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start PDF EDU KIDS server:', err);
  process.exit(1);
});
