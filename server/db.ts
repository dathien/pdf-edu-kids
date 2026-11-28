import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const PDF_STORAGE_DIR = path.resolve(DATA_DIR, 'pdfs');
fs.mkdirSync(PDF_STORAGE_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'pdf_edu_kids.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS teacher_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    passcode_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
    student_id TEXT,
    class_id TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS classes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    grade INTEGER NOT NULL,
    code TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY,
    class_id TEXT NOT NULL,
    name TEXT NOT NULL,
    pin_hash TEXT NOT NULL,
    pin_salt TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS pdf_files (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    page_count INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS worksheets (
    id TEXT PRIMARY KEY,
    pdf_id TEXT NOT NULL,
    pdf_name TEXT NOT NULL,
    pdf_size INTEGER NOT NULL,
    total_pages INTEGER NOT NULL,
    title TEXT NOT NULL,
    grade INTEGER NOT NULL,
    subject TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    selected_pages_json TEXT NOT NULL,
    questions_json TEXT NOT NULL,
    is_draft INTEGER NOT NULL DEFAULT 0,
    is_vbt_tinhoc3 INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS assignments (
    id TEXT PRIMARY KEY,
    worksheet_id TEXT NOT NULL,
    class_id TEXT NOT NULL,
    target_student_ids_json TEXT,
    title TEXT NOT NULL,
    due_date TEXT,
    snapshot_json TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (worksheet_id) REFERENCES worksheets(id) ON DELETE CASCADE,
    FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY,
    client_submission_id TEXT UNIQUE NOT NULL,
    assignment_id TEXT NOT NULL,
    worksheet_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    class_id TEXT NOT NULL,
    answers_json TEXT NOT NULL,
    status TEXT NOT NULL,
    item_grades_json TEXT NOT NULL,
    auto_score REAL NOT NULL DEFAULT 0,
    max_score REAL NOT NULL DEFAULT 0,
    final_score REAL,
    teacher_comment TEXT NOT NULL DEFAULT '',
    published INTEGER NOT NULL DEFAULT 0,
    submitted_at TEXT,
    graded_at TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
  );
`);

// Safe migrations for pre-existing databases
try {
  const assignmentCols = db.prepare(`PRAGMA table_info(assignments)`).all() as { name: string }[];
  if (!assignmentCols.some((c) => c.name === 'snapshot_json')) {
    db.exec(`ALTER TABLE assignments ADD COLUMN snapshot_json TEXT`);
  }
  const worksheetCols = db.prepare(`PRAGMA table_info(worksheets)`).all() as { name: string }[];
  if (!worksheetCols.some((c) => c.name === 'topic')) {
    db.exec(`ALTER TABLE worksheets ADD COLUMN topic TEXT NOT NULL DEFAULT ''`);
  }
} catch {
  // Ignore if already migrated
}

export function hashSecret(secret: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(secret, actualSalt, 32).toString('hex');
  return { hash: derived, salt: actualSalt };
}

export function verifySecret(secret: string, expectedHash: string, salt: string): boolean {
  const actual = crypto.scryptSync(secret, salt, 32);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(
  role: 'teacher' | 'student',
  meta?: { studentId?: string; classId?: string }
): string {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const now = new Date();
  const expires = new Date(now.getTime() + 1000 * 60 * 60 * 24 * 7); // 7 days
  db.prepare(
    `INSERT INTO sessions (token_hash, role, student_id, class_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(tokenHash, role, meta?.studentId ?? null, meta?.classId ?? null, now.toISOString(), expires.toISOString());
  return token;
}

export interface SessionInfo {
  role: 'teacher' | 'student';
  studentId: string | null;
  classId: string | null;
}

export function getSession(token: string | undefined): SessionInfo | null {
  if (!token || token.length < 20) return null;
  const tokenHash = hashToken(token);
  const row = db
    .prepare(
      `SELECT role, student_id, class_id, expires_at FROM sessions WHERE token_hash = ?`
    )
    .get(tokenHash) as
    | { role: 'teacher' | 'student'; student_id: string | null; class_id: string | null; expires_at: string }
    | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    return null;
  }
  return {
    role: row.role,
    studentId: row.student_id,
    classId: row.class_id,
  };
}

export function revokeSession(token: string): void {
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(token));
}

export function generateClassCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return code;
}

export function generateStudentPin(): string {
  const num = crypto.randomInt(1000, 10000);
  return String(num);
}

const UUID_REGEX = /^[a-f0-9-]{8,64}$/i;

export function resolveSafePdfPath(fileName: string): string | null {
  const base = path.basename(fileName);
  if (!base.endsWith('.pdf')) return null;
  const stem = base.slice(0, -4);
  if (!UUID_REGEX.test(stem)) return null;
  const resolved = path.resolve(PDF_STORAGE_DIR, base);
  if (!resolved.startsWith(PDF_STORAGE_DIR + path.sep)) return null;
  return resolved;
}
