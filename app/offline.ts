// Offline-first helpers: keep queued changes until the server confirms them.
// The queue is stored separately from the cached sign-in snapshot so signing out
// or an expired session never deletes unsent work.

export type QueuedOp = {
  id: string;
  restaurantId: string;
  userId?: string;
  path: string;
  method: "POST" | "PATCH" | "DELETE";
  body: string;
  label: string;
  createdAt: string;
};
export type FailedOp = QueuedOp & { error: string };

const QUEUE_KEY = "restora-queue";
const FAILED_KEY = "restora-queue-failed";

export class NetworkError extends Error {
  constructor(message = "No internet connection.") { super(message); this.name = "NetworkError"; }
}
export class AuthError extends Error {
  constructor(message = "Sign in to continue.") { super(message); this.name = "AuthError"; }
}

export const uuid = (): string => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  (typeof crypto !== "undefined" ? crypto : (null as any))?.getRandomValues?.(bytes);
  for (let i = 0; i < 16; i++) if (!bytes[i]) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
};

function read<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    const value = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** Never pretend an offline operation was saved if browser storage rejected it. */
function write(key: string, value: unknown[]) {
  const serialized = JSON.stringify(value);
  try {
    localStorage.setItem(key, serialized);
    if (localStorage.getItem(key) !== serialized) throw new Error("Storage verification failed.");
  } catch {
    throw new Error("This device could not save the offline change. Free up browser storage and try again while online before continuing.");
  }
  try { window.dispatchEvent(new Event("restora-queue")); } catch {}
}

export const getQueue = (): QueuedOp[] => read<QueuedOp>(QUEUE_KEY);
export const getFailed = (): FailedOp[] => read<FailedOp>(FAILED_KEY);
export const dismissFailed = (id?: string) => write(FAILED_KEY, id ? getFailed().filter(f => f.id !== id) : []);

export function retryFailed(): number {
  const failed = getFailed();
  if (!failed.length) return getQueue().length;
  const queue = getQueue();
  const queuedIds = new Set(queue.map(op => op.id));
  // Retry failed changes before newer changes so dependent orders/items stay in sequence.
  const restored = failed.filter(op => !queuedIds.has(op.id));
  const merged = [...restored, ...queue].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  write(QUEUE_KEY, merged);
  write(FAILED_KEY, []);
  return merged.length;
}

export function enqueue(op: Omit<QueuedOp, "id" | "createdAt">): QueuedOp {
  const full: QueuedOp = { ...op, id: uuid(), createdAt: new Date().toISOString() };
  write(QUEUE_KEY, [...getQueue(), full]);
  return full;
}

let flushing: Promise<{ synced: number; failed: number; blocked: "network" | "auth" | null }> | null = null;

/**
 * Sends queued changes in creation order for one restaurant.
 * A rejected operation is moved to the recovery list and stops that restaurant's
 * queue so later operations cannot overtake a missing order or order item.
 */
export function flushQueue(
  send: (op: QueuedOp) => Promise<unknown>,
  restaurantId?: string,
  userId?: string
) {
  if (flushing) return flushing;
  flushing = (async () => {
    let synced = 0, failed = 0;
    let blocked: "network" | "auth" | null = null;
    for (;;) {
      const queue = getQueue();
      const op = queue.find(o => (!restaurantId || o.restaurantId === restaurantId) && (!userId || !o.userId || o.userId === userId));
      if (!op) break;
      try {
        await send(op);
        // If removal fails, keep the operation in the queue. Server endpoints
        // use stable client UUIDs or idempotent state transitions for safe retries.
        write(QUEUE_KEY, getQueue().filter(o => o.id !== op.id));
        synced++;
      } catch (error) {
        if (error instanceof NetworkError) { blocked = "network"; break; }
        if (error instanceof AuthError) { blocked = "auth"; break; }

        const existing = getFailed().filter(item => item.id !== op.id);
        const message = error instanceof Error ? error.message : "Rejected by the server.";
        // Write recovery copy first. If this fails, the original queue entry remains.
        write(FAILED_KEY, [...existing, { ...op, error: message }]);
        write(QUEUE_KEY, getQueue().filter(item => item.id !== op.id));
        failed++;
        // Do not replay later operations that may depend on the rejected operation.
        break;
      }
    }
    return { synced, failed, blocked };
  })().finally(() => { flushing = null; });
  return flushing;
}
