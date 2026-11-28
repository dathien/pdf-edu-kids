import Dexie, { type Table } from 'dexie';
import type { AnswerMap, SubmissionStatus, Worksheet } from '../types/edu';

export interface StoredPdfRecord {
  id: string;
  name: string;
  size: number;
  pageCount: number;
  data: ArrayBuffer;
  createdAt: string;
}

export interface LocalAnswerDraft {
  /** key format: `${scope}_${worksheetId}` where scope is 'preview' | studentId | 'offline' */
  key: string;
  worksheetId: string;
  assignmentId?: string;
  studentName?: string;
  answers: AnswerMap;
  status: SubmissionStatus;
  updatedAt: string;
}

export interface QueuedSubmission {
  clientSubmissionId: string;
  assignmentId: string;
  worksheetId: string;
  studentId: string;
  studentName: string;
  answers: AnswerMap;
  queuedAt: string;
  lastError?: string;
}

export interface StoredRecognitionCacheRecord {
  /** key format: `${docHash}::p${pageNumber}::${layer}` */
  key: string;
  docHash: string;
  pageNumber: number;
  layer: 'pdf_text' | 'layout' | 'ocr_200' | 'ocr_300' | 'questions';
  algorithmVersion: string;
  ocrDataVersion: string;
  sizeBytes: number;
  payload: unknown;
  updatedAt: number;
}

class PdfEduKidsDB extends Dexie {
  pdfs!: Table<StoredPdfRecord, string>;
  worksheets!: Table<Worksheet, string>;
  answerDrafts!: Table<LocalAnswerDraft, string>;
  submissionQueue!: Table<QueuedSubmission, string>;
  recognitionCache!: Table<StoredRecognitionCacheRecord, string>;

  constructor() {
    super('pdf_edu_kids_offline_v1');
    this.version(1).stores({
      pdfs: 'id, name, createdAt',
      worksheets: 'id, pdfId, grade, isDraft, updatedAt',
      answerDrafts: 'key, worksheetId, assignmentId, updatedAt',
      submissionQueue: 'clientSubmissionId, assignmentId, studentId, queuedAt',
    });
    this.version(2).stores({
      pdfs: 'id, name, createdAt',
      worksheets: 'id, pdfId, grade, isDraft, updatedAt',
      answerDrafts: 'key, worksheetId, assignmentId, updatedAt',
      submissionQueue: 'clientSubmissionId, assignmentId, studentId, queuedAt',
      recognitionCache: 'key, docHash, pageNumber, layer, updatedAt',
    });
  }
}

export const offlineDb = new PdfEduKidsDB();

const MAX_RECOGNITION_CACHE_ENTRIES = 260;
const MAX_RECOGNITION_CACHE_BYTES = 20 * 1024 * 1024; // 20 MB cap strictly on cache table

/**
 * Safely prune ONLY the recognitionCache table by LRU (oldest updatedAt first)
 * when entry count or total bytes exceed budget. Never touches user PDFs, worksheets, drafts, or queue.
 */
export async function pruneRecognitionCacheIfNeeded(): Promise<void> {
  try {
    const all = await offlineDb.recognitionCache.orderBy('updatedAt').toArray();
    if (all.length === 0) return;
    let totalBytes = all.reduce((sum, rec) => sum + (rec.sizeBytes || 0), 0);
    if (all.length <= MAX_RECOGNITION_CACHE_ENTRIES && totalBytes <= MAX_RECOGNITION_CACHE_BYTES) {
      return;
    }
    const keysToDelete: string[] = [];
    let remainingCount = all.length;
    for (const rec of all) {
      if (remainingCount <= MAX_RECOGNITION_CACHE_ENTRIES && totalBytes <= MAX_RECOGNITION_CACHE_BYTES) {
        break;
      }
      keysToDelete.push(rec.key);
      remainingCount -= 1;
      totalBytes -= rec.sizeBytes || 0;
    }
    if (keysToDelete.length > 0) {
      await offlineDb.recognitionCache.bulkDelete(keysToDelete);
    }
  } catch {
    // Cache pruning is best-effort and must never break authoring or OCR flows
  }
}

export async function savePdfOffline(record: StoredPdfRecord): Promise<void> {
  await offlineDb.pdfs.put(record);
}

export async function getPdfOffline(pdfId: string): Promise<StoredPdfRecord | undefined> {
  return offlineDb.pdfs.get(pdfId);
}

export async function saveWorksheetOffline(worksheet: Worksheet): Promise<void> {
  await offlineDb.worksheets.put(worksheet);
}

export async function listWorksheetsOffline(): Promise<Worksheet[]> {
  return offlineDb.worksheets.orderBy('updatedAt').reverse().toArray();
}

export async function deleteWorksheetOffline(worksheetId: string): Promise<void> {
  await offlineDb.worksheets.delete(worksheetId);
}

export async function saveAnswerDraftOffline(draft: LocalAnswerDraft): Promise<void> {
  await offlineDb.answerDrafts.put(draft);
}

export async function getAnswerDraftOffline(key: string): Promise<LocalAnswerDraft | undefined> {
  return offlineDb.answerDrafts.get(key);
}

export async function listAnswerDraftsOffline(): Promise<LocalAnswerDraft[]> {
  return offlineDb.answerDrafts.orderBy('updatedAt').reverse().toArray();
}

export async function enqueueSubmissionOffline(item: QueuedSubmission): Promise<void> {
  await offlineDb.submissionQueue.put(item);
}

export async function listQueuedSubmissions(): Promise<QueuedSubmission[]> {
  return offlineDb.submissionQueue.orderBy('queuedAt').toArray();
}

export async function removeQueuedSubmission(clientSubmissionId: string): Promise<void> {
  await offlineDb.submissionQueue.delete(clientSubmissionId);
}
