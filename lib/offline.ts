export type OfflineSession = { id: string; name: string; role: string };
export type OfflineWorkspace = { id: "current"; session: OfflineSession; data: any; savedAt: number };
export type OfflineOperation = {
  id: string;
  kind: "order_create" | "order_add_items" | "payment_create" | "item_status" | "stock_adjust";
  payload: Record<string, any>;
  createdAt: number;
};

const DB_NAME = "restora-pos-device";
const DB_VERSION = 1;
const WORKSPACE_STORE = "workspace";
const QUEUE_STORE = "queue";

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("This browser does not support local offline storage."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(WORKSPACE_STORE)) db.createObjectStore(WORKSPACE_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open the offline database."));
    request.onblocked = () => reject(new Error("The offline database is busy in another Restora tab. Close the other tab and retry."));
  });
}

async function storeRequest<T>(storeName: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = run(tx.objectStore(storeName));
    let value: T | undefined;
    request.onsuccess = () => { value = request.result; };
    request.onerror = () => { db.close(); reject(request.error || new Error("Offline storage request failed.")); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error("Offline storage transaction was aborted.")); };
    tx.oncomplete = () => { db.close(); resolve(value as T); };
    tx.onerror = () => { db.close(); reject(tx.error || new Error("Offline storage transaction failed.")); };
  });
}

export async function saveOfflineWorkspace(session: OfflineSession, data: any): Promise<void> {
  await storeRequest(WORKSPACE_STORE, "readwrite", store => store.put({ id: "current", session, data, savedAt: Date.now() } satisfies OfflineWorkspace));
}

export async function readOfflineWorkspace(): Promise<OfflineWorkspace | null> {
  return (await storeRequest<OfflineWorkspace | undefined>(WORKSPACE_STORE, "readonly", store => store.get("current"))) || null;
}

export async function clearOfflineWorkspace(): Promise<void> {
  await storeRequest(WORKSPACE_STORE, "readwrite", store => store.delete("current"));
}

export async function enqueueOfflineOperation(operation: OfflineOperation): Promise<void> {
  await storeRequest(QUEUE_STORE, "readwrite", store => store.put(operation));
}

export async function readOfflineQueue(): Promise<OfflineOperation[]> {
  const all = await storeRequest<OfflineOperation[]>(QUEUE_STORE, "readonly", store => store.getAll());
  return (all || []).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export async function removeOfflineOperation(id: string): Promise<void> {
  await storeRequest(QUEUE_STORE, "readwrite", store => store.delete(id));
}

export async function clearOfflineQueue(): Promise<void> {
  await storeRequest(QUEUE_STORE, "readwrite", store => store.clear());
}


export async function requestOfflineBackgroundSync(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.ready as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    };
    if (registration.sync?.register) await registration.sync.register("restora-offline-sync");
  } catch {
    // Background Sync is an enhancement; foreground sync remains available.
  }
}
