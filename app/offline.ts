// Offline-first helpers: a durable queue of changes made without a connection.
// Ids for orders, items and payments are created on the device (UUIDs), so queued
// changes can reference each other and the server can safely ignore retries.

export type QueuedOp = {
  id: string;
  restaurantId: string;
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
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

function read<T>(key: string): T[] {
  try { const raw = localStorage.getItem(key); const v = raw ? JSON.parse(raw) : []; return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function write(key: string, value: unknown[]) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  try { window.dispatchEvent(new Event("restora-queue")); } catch {}
}

export const getQueue = (): QueuedOp[] => read<QueuedOp>(QUEUE_KEY);
export const getFailed = (): FailedOp[] => read<FailedOp>(FAILED_KEY);
export const dismissFailed = (id?: string) => write(FAILED_KEY, id ? getFailed().filter(f => f.id !== id) : []);

export function enqueue(op: Omit<QueuedOp, "id" | "createdAt">): QueuedOp {
  const full: QueuedOp = { ...op, id: uuid(), createdAt: new Date().toISOString() };
  write(QUEUE_KEY, [...getQueue(), full]);
  return full;
}

let flushing: Promise<{ synced: number; failed: number; blocked: "network" | "auth" | null }> | null = null;

/** Sends queued changes in order. Stops on no-connection or expired sign-in; moves rejected changes to the failed list. */
export function flushQueue(
  send: (op: QueuedOp) => Promise<unknown>,
  restaurantId?: string
) {
  if (flushing) return flushing;
  flushing = (async () => {
    let synced = 0, failed = 0;
    let blocked: "network" | "auth" | null = null;
    for (;;) {
      const queue = getQueue();
      const op = queue.find(o => !restaurantId || o.restaurantId === restaurantId);
      if (!op) break;
      try {
        await send(op);
        write(QUEUE_KEY, getQueue().filter(o => o.id !== op.id));
        synced++;
      } catch (e) {
        if (e instanceof NetworkError) { blocked = "network"; break; }
        if (e instanceof AuthError) { blocked = "auth"; break; }
        write(QUEUE_KEY, getQueue().filter(o => o.id !== op.id));
        write(FAILED_KEY, [...getFailed(), { ...op, error: e instanceof Error ? e.message : "Rejected by the server." }]);
        failed++;
      }
    }
    return { synced, failed, blocked };
  })().finally(() => { flushing = null; });
  return flushing;
}
