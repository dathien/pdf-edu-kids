import {
  offlineDb,
  pruneRecognitionCacheIfNeeded,
  type StoredRecognitionCacheRecord,
} from '../storage/offlineDb';
import type { PageAnalysisStatus, Question } from '../types/edu';
import type { ParsedPdfPage, PdfLayoutFeatures } from './pdfParser';

/**
 * Separate version constants so upgrading parser heuristics invalidates ONLY the `questions` layer
 * while reusing valid `pdf_text`, `layout`, and `ocr_*` cache entries!
 */
export const PDF_TEXT_LAYER_VERSION = 'pdf_text_v2';
export const OCR_DATA_VERSION = 'vie_ocr_v4';
export const PARSER_ALGO_VERSION = 'parser_v5';

export type RecognitionCacheLayer = StoredRecognitionCacheRecord['layer'];

export interface CachedPageQuestionsPayload {
  questions: Question[];
  pageStatus: PageAnalysisStatus;
}

// Fast in-memory LRU fallback for environments without IndexedDB (e.g. Node.js benchmarks/tests)
const memoryFallbackCache = new Map<string, StoredRecognitionCacheRecord>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function estimatePayloadBytes(payload: unknown): number {
  try {
    return JSON.stringify(payload).length * 2;
  } catch {
    return 1024;
  }
}

function makeCacheKey(docHash: string, pageNumber: number, layer: RecognitionCacheLayer): string {
  return `${docHash}::p${pageNumber}::${layer}`;
}

function versionForLayer(layer: RecognitionCacheLayer): { algorithmVersion: string; ocrDataVersion: string } {
  switch (layer) {
    case 'pdf_text':
    case 'layout':
      return { algorithmVersion: PDF_TEXT_LAYER_VERSION, ocrDataVersion: 'none' };
    case 'ocr_200':
    case 'ocr_300':
      return { algorithmVersion: OCR_DATA_VERSION, ocrDataVersion: OCR_DATA_VERSION };
    case 'questions':
      return { algorithmVersion: PARSER_ALGO_VERSION, ocrDataVersion: OCR_DATA_VERSION };
  }
}

/**
 * Compute a deterministic document hash from PDF bytes using SHA-256 (Web Crypto API)
 * with a fast deterministic FNV-1a 64-bit fallback if crypto.subtle is unavailable.
 */
export async function computeDocumentHash(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer);
  const lenHex = bytes.byteLength.toString(16);

  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      // Hash full buffer for files <= 12MB; for huge PDFs sample head + middle + tail + length to stay < 15ms
      let sample: Uint8Array;
      if (bytes.byteLength <= 12 * 1024 * 1024) {
        sample = bytes;
      } else {
        const chunk = 512 * 1024;
        const midStart = Math.max(0, Math.floor(bytes.byteLength / 2) - chunk / 2);
        const tailStart = Math.max(0, bytes.byteLength - chunk);
        sample = new Uint8Array(chunk * 3);
        sample.set(bytes.subarray(0, chunk), 0);
        sample.set(bytes.subarray(midStart, midStart + chunk), chunk);
        sample.set(bytes.subarray(tailStart, tailStart + chunk), chunk * 2);
      }
      const digest = await crypto.subtle.digest('SHA-256', sample.slice().buffer);
      const hashHex = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 32);
      return `sha256_${lenHex}_${hashHex}`;
    } catch {
      // Fallback below
    }
  }

  // Deterministic FNV-1a fallback
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const step = Math.max(1, Math.floor(bytes.length / 65536));
  for (let i = 0; i < bytes.length; i += step) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return `fnv_${lenHex}_${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

export async function getCachedPageLayer<T>(
  docHash: string | undefined,
  pageNumber: number,
  layer: RecognitionCacheLayer
): Promise<T | null> {
  if (!docHash) return null;
  const key = makeCacheKey(docHash, pageNumber, layer);
  const expected = versionForLayer(layer);

  try {
    const rec = hasIndexedDb()
      ? await offlineDb.recognitionCache.get(key)
      : memoryFallbackCache.get(key);

    if (!rec) return null;
    if (
      rec.algorithmVersion !== expected.algorithmVersion ||
      rec.ocrDataVersion !== expected.ocrDataVersion
    ) {
      return null;
    }

    // Touch LRU timestamp lazily without blocking reads
    const now = Date.now();
    if (now - rec.updatedAt > 30_000) {
      if (hasIndexedDb()) {
        void offlineDb.recognitionCache.update(key, { updatedAt: now }).catch(() => {});
      } else {
        rec.updatedAt = now;
      }
    }

    return rec.payload as T;
  } catch {
    return null;
  }
}

export async function setCachedPageLayer<T>(
  docHash: string | undefined,
  pageNumber: number,
  layer: RecognitionCacheLayer,
  payload: T
): Promise<void> {
  if (!docHash) return;
  const key = makeCacheKey(docHash, pageNumber, layer);
  const expected = versionForLayer(layer);
  const record: StoredRecognitionCacheRecord = {
    key,
    docHash,
    pageNumber,
    layer,
    algorithmVersion: expected.algorithmVersion,
    ocrDataVersion: expected.ocrDataVersion,
    sizeBytes: estimatePayloadBytes(payload),
    payload,
    updatedAt: Date.now(),
  };

  try {
    if (hasIndexedDb()) {
      await offlineDb.recognitionCache.put(record);
      void pruneRecognitionCacheIfNeeded();
    } else {
      memoryFallbackCache.set(key, record);
      if (memoryFallbackCache.size > 260) {
        const oldestKey = memoryFallbackCache.keys().next().value;
        if (oldestKey) memoryFallbackCache.delete(oldestKey);
      }
    }
  } catch {
    // Caching is best-effort
  }
}

export async function getCachedPdfTextPage(
  docHash: string | undefined,
  pageNumber: number
): Promise<ParsedPdfPage | null> {
  return getCachedPageLayer<ParsedPdfPage>(docHash, pageNumber, 'pdf_text');
}

export async function setCachedPdfTextPage(
  docHash: string | undefined,
  pageNumber: number,
  page: ParsedPdfPage
): Promise<void> {
  await setCachedPageLayer(docHash, pageNumber, 'pdf_text', page);
}

export async function getCachedOcrPage(
  docHash: string | undefined,
  pageNumber: number,
  tier: 'ocr_200' | 'ocr_300'
): Promise<ParsedPdfPage | null> {
  return getCachedPageLayer<ParsedPdfPage>(docHash, pageNumber, tier);
}

export async function setCachedOcrPage(
  docHash: string | undefined,
  pageNumber: number,
  tier: 'ocr_200' | 'ocr_300',
  page: ParsedPdfPage
): Promise<void> {
  await setCachedPageLayer(docHash, pageNumber, tier, page);
}

export async function getCachedLayoutFeatures(
  docHash: string | undefined,
  pageNumber: number
): Promise<PdfLayoutFeatures | null> {
  return getCachedPageLayer<PdfLayoutFeatures>(docHash, pageNumber, 'layout');
}

export async function setCachedLayoutFeatures(
  docHash: string | undefined,
  pageNumber: number,
  layout: PdfLayoutFeatures
): Promise<void> {
  await setCachedPageLayer(docHash, pageNumber, 'layout', layout);
}

export async function getCachedParsedQuestions(
  docHash: string | undefined,
  pageNumber: number
): Promise<CachedPageQuestionsPayload | null> {
  return getCachedPageLayer<CachedPageQuestionsPayload>(docHash, pageNumber, 'questions');
}

export async function setCachedParsedQuestions(
  docHash: string | undefined,
  pageNumber: number,
  payload: CachedPageQuestionsPayload
): Promise<void> {
  await setCachedPageLayer(docHash, pageNumber, 'questions', payload);
}

/** Clear stale cache rows belonging to older algorithm/OCR versions */
export async function clearExpiredRecognitionCache(): Promise<number> {
  if (!hasIndexedDb()) return 0;
  try {
    const all = await offlineDb.recognitionCache.toArray();
    const staleKeys: string[] = [];
    for (const rec of all) {
      const expected = versionForLayer(rec.layer);
      if (
        rec.algorithmVersion !== expected.algorithmVersion ||
        rec.ocrDataVersion !== expected.ocrDataVersion
      ) {
        staleKeys.push(rec.key);
      }
    }
    if (staleKeys.length > 0) {
      await offlineDb.recognitionCache.bulkDelete(staleKeys);
    }
    return staleKeys.length;
  } catch {
    return 0;
  }
}

export function clearMemoryRecognitionCacheForTests(): void {
  memoryFallbackCache.clear();
}
