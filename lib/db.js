// lib/db.js
// Minimal IndexedDB wrapper. Lives in the extension (service worker) origin.
// Two stores: "sessions" (metadata) and "lines" (one record per caption line,
// keyed by [sessionId, lineId] so provisional updates upsert cleanly).

const DB_NAME = "meet-transcriber";
const DB_VERSION = 1;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("sessions")) {
        db.createObjectStore("sessions", { keyPath: "sessionId" });
      }
      if (!db.objectStoreNames.contains("lines")) {
        const s = db.createObjectStore("lines", { keyPath: ["sessionId", "lineId"] });
        s.createIndex("bySession", "sessionId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const os = t.objectStore(store);
    const out = fn(os);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const DB = {
  async putSession(session) {
    const db = await open();
    await tx(db, "sessions", "readwrite", (os) => os.put(session));
  },

  async getSession(sessionId) {
    const db = await open();
    return tx(db, "sessions", "readonly", (os) => {
      return new Promise((res) => {
        const r = os.get(sessionId);
        r.onsuccess = () => res(r.result || null);
      });
    });
  },

  async patchSession(sessionId, patch) {
    const existing = (await this.getSession(sessionId)) || { sessionId };
    await this.putSession({ ...existing, ...patch });
  },

  // Upsert a line: provisional updates and the final version share a lineId,
  // so this naturally collapses Meet's progressive revisions to one record.
  async putLine(line) {
    const db = await open();
    await tx(db, "lines", "readwrite", (os) => os.put(line));
  },

  async getLines(sessionId) {
    const db = await open();
    return tx(db, "lines", "readonly", (os) => {
      return new Promise((res) => {
        const idx = os.index("bySession");
        const out = [];
        idx.openCursor(IDBKeyRange.only(sessionId)).onsuccess = (e) => {
          const cur = e.target.result;
          if (cur) { out.push(cur.value); cur.continue(); }
          else res(out.sort((a, b) => a.lineId - b.lineId));
        };
      });
    });
  },

  async deleteSession(sessionId) {
    const db = await open();
    await tx(db, "sessions", "readwrite", (os) => os.delete(sessionId));
    await tx(db, "lines", "readwrite", (os) => {
      const idx = os.index("bySession");
      idx.openCursor(IDBKeyRange.only(sessionId)).onsuccess = (e) => {
        const cur = e.target.result;
        if (cur) { cur.delete(); cur.continue(); }
      };
    });
  },

  async listSessions() {
    const db = await open();
    return tx(db, "sessions", "readonly", (os) => {
      return new Promise((res) => {
        const out = [];
        os.openCursor().onsuccess = (e) => {
          const cur = e.target.result;
          if (cur) { out.push(cur.value); cur.continue(); }
          else res(out.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)));
        };
      });
    });
  }
};
