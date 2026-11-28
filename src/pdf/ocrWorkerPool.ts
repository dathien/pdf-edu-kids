import {
  createVietnameseOcrWorker,
  type VietnameseOcrWorkerHandle,
} from './pdfParser';

interface PooledWorkerEntry {
  id: number;
  handle: VietnameseOcrWorkerHandle;
  busy: boolean;
  lastUsedAt: number;
}

const IDLE_TTL_MS = 3 * 60 * 1000; // Auto-release after 3 minutes idle to stay RAM-safe

/**
 * Determine adaptive OCR worker concurrency based on real device hardware:
 * - Low-spec mobile/tablet (<= 4 cores or <= 4GB RAM): 1 worker
 * - Standard laptop/desktop (5–8 cores): 2 workers
 * - High-spec desktop (>= 9 cores & >= 8GB RAM): 3 workers
 * Never exceeds `Math.min(recommended, tasksCount)`.
 */
export function getRecommendedOcrConcurrency(tasksCount = 1): number {
  const safeTasks = Math.max(1, tasksCount);
  const cores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  const memGb =
    typeof navigator !== 'undefined' &&
    typeof (navigator as Navigator & { deviceMemory?: number }).deviceMemory === 'number'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory!
      : 8;

  let recommended = 2;
  if (cores <= 4 || memGb <= 4) {
    recommended = 1;
  } else if (cores >= 9 && memGb >= 8) {
    recommended = 3;
  }

  return Math.max(1, Math.min(3, recommended, safeTasks));
}

class VietnameseOcrWorkerPool {
  private entries: PooledWorkerEntry[] = [];
  private nextId = 1;
  private creatingCount = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private warmupPromise: Promise<void> | null = null;

  private scheduleIdleCleanup(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.entries.length === 0) return;
    this.idleTimer = setTimeout(() => {
      const now = Date.now();
      const anyBusy = this.entries.some((e) => e.busy);
      if (anyBusy) {
        this.scheduleIdleCleanup();
        return;
      }
      const allExpired = this.entries.every((e) => now - e.lastUsedAt >= IDLE_TTL_MS);
      if (allExpired) {
        void this.terminateAll();
      } else {
        this.scheduleIdleCleanup();
      }
    }, IDLE_TTL_MS + 1000);
  }

  public getActiveWorkerCount(): number {
    return this.entries.length;
  }

  /**
   * Ensure at least `desiredCount` Vietnamese OCR workers exist in the persistent pool.
   * Reuses already-initialized workers immediately with ~0ms init overhead!
   */
  public async ensureWorkers(
    desiredCount: number,
    onProgress?: (statusText: string, pct?: number) => void
  ): Promise<void> {
    const target = Math.max(1, Math.min(3, desiredCount));
    const needed = target - (this.entries.length + this.creatingCount);
    if (needed <= 0) return;

    const createTasks: Promise<void>[] = [];
    for (let i = 0; i < needed; i++) {
      this.creatingCount += 1;
      const p = createVietnameseOcrWorker(i === 0 ? onProgress : undefined)
        .then((handle) => {
          this.entries.push({
            id: this.nextId++,
            handle,
            busy: false,
            lastUsedAt: Date.now(),
          });
        })
        .finally(() => {
          this.creatingCount = Math.max(0, this.creatingCount - 1);
        });
      createTasks.push(p);
    }

    await Promise.all(createTasks);
    this.scheduleIdleCleanup();
  }

  /**
   * Acquire an idle worker from the pool, waiting cleanly if all workers are busy,
   * and respecting AbortSignal.
   */
  public async acquireWorker(
    desiredPoolSize = 1,
    onProgress?: (statusText: string, pct?: number) => void,
    signal?: AbortSignal
  ): Promise<{ worker: VietnameseOcrWorkerHandle; release: () => void }> {
    if (signal?.aborted) {
      throw new DOMException('Đã hủy nhận diện OCR.', 'AbortError');
    }

    if (this.entries.length < Math.min(3, Math.max(1, desiredPoolSize))) {
      await this.ensureWorkers(desiredPoolSize, onProgress);
    }

    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Đã hủy nhận diện OCR.', 'AbortError');
      }
      const free = this.entries.find((e) => !e.busy);
      if (free) {
        free.busy = true;
        free.lastUsedAt = Date.now();
        return {
          worker: free.handle,
          release: () => {
            free.busy = false;
            free.lastUsedAt = Date.now();
            this.scheduleIdleCleanup();
          },
        };
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  /**
   * Execute a callback with a leased pooled worker and guarantee release even on error/abort.
   */
  public async runWithWorker<T>(
    fn: (worker: VietnameseOcrWorkerHandle) => Promise<T>,
    options?: {
      desiredPoolSize?: number;
      onProgress?: (statusText: string, pct?: number) => void;
      signal?: AbortSignal;
    }
  ): Promise<T> {
    const lease = await this.acquireWorker(
      options?.desiredPoolSize ?? 1,
      options?.onProgress,
      options?.signal
    );
    try {
      return await fn(lease.worker);
    } finally {
      lease.release();
    }
  }

  /**
   * Lazy warm-up of 1 Vietnamese OCR worker when the browser is idle (e.g., while teacher picks pages in Step 2).
   * Strictly non-blocking; ignores errors if offline without cached traineddata yet.
   */
  public warmUpOnIdle(): void {
    if (this.entries.length > 0 || this.creatingCount > 0 || this.warmupPromise) return;
    if (typeof window === 'undefined') return;

    const trigger = () => {
      if (this.entries.length > 0 || this.creatingCount > 0) return;
      this.warmupPromise = this.ensureWorkers(1)
        .catch(() => {
          // Silent — will retry cleanly on demand when user starts OCR
        })
        .finally(() => {
          this.warmupPromise = null;
        });
    };

    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    if (typeof ric === 'function') {
      ric(trigger, { timeout: 2500 });
    } else {
      setTimeout(trigger, 900);
    }
  }

  public async terminateAll(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const toClose = this.entries;
    this.entries = [];
    await Promise.allSettled(toClose.map((e) => e.handle.terminate()));
  }
}

export const vietnameseOcrPool = new VietnameseOcrWorkerPool();

export function warmUpVietnameseOcrOnIdle(): void {
  vietnameseOcrPool.warmUpOnIdle();
}

export async function terminateOcrPool(): Promise<void> {
  await vietnameseOcrPool.terminateAll();
}

export async function runWithOcrPoolWorker<T>(
  fn: (worker: VietnameseOcrWorkerHandle) => Promise<T>,
  options?: {
    desiredPoolSize?: number;
    onProgress?: (statusText: string, pct?: number) => void;
    signal?: AbortSignal;
  }
): Promise<T> {
  return vietnameseOcrPool.runWithWorker(fn, options);
}
