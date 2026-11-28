export type PerfStageKey =
  | 'pdfLoadMs'
  | 'cacheLookupMs'
  | 'pdfTextExtractMs'
  | 'layoutAnalyzeMs'
  | 'workerInitMs'
  | 'preprocessMs'
  | 'ocrFullPageMs'
  | 'ocrRegionMs'
  | 'questionParseMs'
  | 'integrityValidateMs'
  | 'snippetCropMs'
  | 'idbSaveMs';

export interface PerformanceReport {
  runLabel: string;
  totalPages: number;
  completedPages: number;
  cacheHits: number;
  ocrPagesRun: number;
  ocrRegionsRun: number;
  selectiveRegionPages: number;
  stages: Record<PerfStageKey, number>;
  totalMs: number;
  avgPageMs: number;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Lightweight real-time Performance API instrumentation for PDF parsing, OCR,
 * question detection, and IndexedDB caching. Never fabricates durations or fake ETAs.
 */
export class PerformanceMonitor {
  private readonly startTime: number;
  private readonly runLabel: string;
  private readonly totalPages: number;
  private completedPages = 0;
  private cacheHits = 0;
  private ocrPagesRun = 0;
  private ocrRegionsRun = 0;
  private selectiveRegionPages = 0;
  private readonly pageDurations: number[] = [];
  private readonly stages: Record<PerfStageKey, number> = {
    pdfLoadMs: 0,
    cacheLookupMs: 0,
    pdfTextExtractMs: 0,
    layoutAnalyzeMs: 0,
    workerInitMs: 0,
    preprocessMs: 0,
    ocrFullPageMs: 0,
    ocrRegionMs: 0,
    questionParseMs: 0,
    integrityValidateMs: 0,
    snippetCropMs: 0,
    idbSaveMs: 0,
  };

  constructor(runLabel: string, totalPages: number) {
    this.runLabel = runLabel;
    this.totalPages = Math.max(0, totalPages);
    this.startTime = nowMs();
  }

  public startStage(): number {
    return nowMs();
  }

  public endStage(key: PerfStageKey, startedAt: number): number {
    const dt = Math.max(0, nowMs() - startedAt);
    this.stages[key] += dt;
    return dt;
  }

  public async measure<T>(key: PerfStageKey, fn: () => Promise<T>): Promise<T> {
    const t0 = nowMs();
    try {
      return await fn();
    } finally {
      this.stages[key] += Math.max(0, nowMs() - t0);
    }
  }

  public measureSync<T>(key: PerfStageKey, fn: () => T): T {
    const t0 = nowMs();
    try {
      return fn();
    } finally {
      this.stages[key] += Math.max(0, nowMs() - t0);
    }
  }

  public recordCacheHit(count = 1): void {
    this.cacheHits += count;
  }

  public recordOcrPage(count = 1): void {
    this.ocrPagesRun += count;
  }

  public recordOcrRegion(count = 1): void {
    this.ocrRegionsRun += count;
  }

  public recordSelectiveRegionPage(count = 1): void {
    this.selectiveRegionPages += count;
  }

  public recordPageCompleted(pageDurationMs?: number): void {
    this.completedPages += 1;
    if (typeof pageDurationMs === 'number' && Number.isFinite(pageDurationMs) && pageDurationMs >= 0) {
      this.pageDurations.push(pageDurationMs);
    }
  }

  public getElapsedMs(): number {
    return Math.max(0, nowMs() - this.startTime);
  }

  /**
   * Returns a realistic ETA in ms ONLY once >= 1 page has actually completed.
   * Returns null before any page completes (never guesses a fake ETA!).
   */
  public estimateRemainingMs(completed = this.completedPages, total = this.totalPages): number | null {
    if (completed <= 0 || total <= completed) return null;
    const remaining = total - completed;
    const elapsed = this.getElapsedMs();
    // Weighted blend of real wall-clock throughput per page (reflects actual parallelism)
    const wallAvgPerPage = elapsed / completed;
    return Math.max(0, Math.round(wallAvgPerPage * remaining));
  }

  public snapshot(): PerformanceReport {
    const totalMs = Math.round(this.getElapsedMs() * 100) / 100;
    const roundedStages = { ...this.stages };
    (Object.keys(roundedStages) as PerfStageKey[]).forEach((k) => {
      roundedStages[k] = Math.round(roundedStages[k] * 100) / 100;
    });
    const avgPageMs =
      this.completedPages > 0 ? Math.round((totalMs / this.completedPages) * 100) / 100 : 0;

    return {
      runLabel: this.runLabel,
      totalPages: this.totalPages,
      completedPages: this.completedPages,
      cacheHits: this.cacheHits,
      ocrPagesRun: this.ocrPagesRun,
      ocrRegionsRun: this.ocrRegionsRun,
      selectiveRegionPages: this.selectiveRegionPages,
      stages: roundedStages,
      totalMs,
      avgPageMs,
    };
  }
}

export function formatDurationVietnamese(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '';
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec} giây`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins} phút ${secs} giây` : `${mins} phút`;
}
