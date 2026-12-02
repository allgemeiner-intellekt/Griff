/**
 * Thumbnails for the clipboard list, bounded in number, bytes, and concurrent
 * decodes. Holds nothing after `clear()`.
 */

interface ThumbnailSource {
  id: string;
  content: string;
  metadata?: { sourcePath?: string };
}

export interface ClipboardThumbnails {
  /** Null when neither the saved copy nor its original can be decoded. */
  get(item: ThumbnailSource): Promise<Buffer | null>;
  clear(): void;
  retained(): { entries: number; bytes: number; pending: number };
}

export function createClipboardThumbnails(options: {
  render: (filePath: string) => Promise<Buffer | null>;
  maxEntries?: number;
  maxBytes?: number;
  concurrency?: number;
}): ClipboardThumbnails {
  const { render, maxEntries = 128, maxBytes = 4 * 1024 * 1024, concurrency = 2 } = options;
  let cache = new Map<string, Buffer | null>();
  let bytes = 0;
  let pending = new Map<string, Promise<Buffer | null>>();
  let waiting: Array<() => void> = [];
  let generation = 0;
  // Decodes already handed to the system, including those of a cleared session.
  let running = 0;

  function startNext(): void {
    while (running < concurrency && waiting.length > 0) waiting.shift()!();
  }

  async function renderFirst(item: ThumbnailSource): Promise<Buffer | null> {
    for (const file of [item.content, item.metadata?.sourcePath]) {
      const data = file ? await render(file).catch(() => null) : null;
      if (data && data.length > 0 && data.length <= maxBytes) return data;
    }
    return null;
  }

  function remember(key: string, data: Buffer | null): void {
    cache.set(key, data);
    bytes += data?.length ?? 0;
    for (const [oldest, old] of cache) {
      if (cache.size <= maxEntries && bytes <= maxBytes) return;
      cache.delete(oldest);
      bytes -= old?.length ?? 0;
    }
  }

  function produce(key: string, item: ThumbnailSource): Promise<Buffer | null> {
    const started = generation;
    return new Promise((resolve) => {
      waiting.push(() => {
        if (started !== generation) return resolve(null);
        running++;
        void renderFirst(item).then((data) => {
          running--;
          if (started === generation) {
            pending.delete(key);
            remember(key, data);
          }
          resolve(started === generation ? data : null);
          startNext();
        });
      });
      startNext();
    });
  }

  return {
    async get(item) {
      // An image entry's id names one file for good; the app never rewrites it.
      const key = item.id;
      const cached = cache.get(key);
      if (cached !== undefined) {
        cache.delete(key);
        cache.set(key, cached);
        return cached;
      }
      const existing = pending.get(key);
      if (existing) return existing;
      const promise = produce(key, item);
      pending.set(key, promise);
      return promise;
    },

    clear() {
      generation++;
      cache = new Map();
      pending = new Map();
      bytes = 0;
      const abandoned = waiting;
      waiting = [];
      for (const settle of abandoned) settle();
    },

    retained: () => ({ entries: cache.size, bytes, pending: pending.size }),
  };
}
