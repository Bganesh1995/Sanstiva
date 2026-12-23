import type { SchedulerRuntimeStatus } from "@/lib/models/types";
import { InferenceError } from "./types";

interface QueueWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

export interface AcquireSlotOptions {
  signal?: AbortSignal;
  maxQueueSize: number;
  queueTimeoutMs: number;
}

export interface AcquiredSlot {
  queueTimeMs: number;
  startedAt: number;
  setActiveModelId: (modelId: string | null) => void;
  release: () => void;
}

/**
 * Enforces max 1 active generation for local GPU VRAM safety,
 * with a bounded FIFO wait queue, queue timeout, and abort cleanup.
 */
export class InferenceScheduler {
  private active = false;
  private activeModelId: string | null = null;
  private readonly waiters: QueueWaiter[] = [];

  get isBusy(): boolean {
    return this.active;
  }

  get pendingCount(): number {
    return this.waiters.length;
  }

  getStatus(maxQueueSize: number, queueTimeoutMs: number): SchedulerRuntimeStatus {
    return {
      maxConcurrent: 1,
      activeCount: this.active ? 1 : 0,
      queuedCount: this.waiters.length,
      maxQueueSize,
      queueTimeoutMs,
      activeModelId: this.activeModelId,
    };
  }

  async acquire(options: AcquireSlotOptions): Promise<AcquiredSlot> {
    const enqueuedAt = Date.now();
    const { signal, maxQueueSize, queueTimeoutMs } = options;

    if (signal?.aborted) {
      throw new InferenceError(
        "CANCELLED",
        499,
        "Request was cancelled before inference started."
      );
    }

    if (!this.active) {
      this.active = true;
      const startedAt = Date.now();
      return this.createSlotHandle(0, startedAt);
    }

    if (this.waiters.length >= maxQueueSize) {
      throw new InferenceError(
        "OVERLOADED",
        429,
        `Inference scheduler overloaded: 1 active generation and ${this.waiters.length}/${maxQueueSize} queued. Please retry shortly.`
      );
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const removeFromWaiters = (entry: QueueWaiter) => {
        const idx = this.waiters.indexOf(entry);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        entry.cleanup();
        removeFromWaiters(entry);
        reject(
          new InferenceError(
            "CANCELLED",
            499,
            "Queued inference request was cancelled by the caller."
          )
        );
      };

      const onQueueTimeout = () => {
        if (settled) return;
        settled = true;
        entry.cleanup();
        removeFromWaiters(entry);
        reject(
          new InferenceError(
            "QUEUE_TIMEOUT",
            503,
            `Inference request waited longer than ${queueTimeoutMs}ms in queue.`
          )
        );
      };

      const entry: QueueWaiter = {
        resolve: () => {
          if (settled) return;
          settled = true;
          entry.cleanup();
          resolve();
        },
        reject: (err: Error) => {
          if (settled) return;
          settled = true;
          entry.cleanup();
          reject(err);
        },
        cleanup: () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          signal?.removeEventListener("abort", onAbort);
        },
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      timer = setTimeout(onQueueTimeout, queueTimeoutMs);

      this.waiters.push(entry);
    });

    const startedAt = Date.now();
    return this.createSlotHandle(startedAt - enqueuedAt, startedAt);
  }

  private createSlotHandle(queueTimeMs: number, startedAt: number): AcquiredSlot {
    let released = false;

    return {
      queueTimeMs,
      startedAt,
      setActiveModelId: (modelId: string | null) => {
        if (!released) {
          this.activeModelId = modelId;
        }
      },
      release: () => {
        if (released) return;
        released = true;
        this.activeModelId = null;

        const next = this.waiters.shift();
        if (next) {
          next.resolve();
        } else {
          this.active = false;
        }
      },
    };
  }
}

const globalForScheduler = globalThis as typeof globalThis & {
  __sanctivaInferenceScheduler?: InferenceScheduler;
};

export const inferenceScheduler =
  globalForScheduler.__sanctivaInferenceScheduler ??
  (globalForScheduler.__sanctivaInferenceScheduler = new InferenceScheduler());
