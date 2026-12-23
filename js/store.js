// Two interchangeable stores: this device only (IndexedDB), or Firestore with its offline copy.
import { COLLS, emptyDb, applyTo } from './model.js';

const clean = o => JSON.parse(JSON.stringify(o)); // drops undefined, which Firestore rejects

export async function localStore({ name = 'study-tracker', onChange = () => {} } = {}) {
  const idb = await new Promise((ok, no) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('docs');
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  idb.onversionchange = () => { idb.close(); globalThis.location?.reload(); }; // never hold up another tab
  const db = emptyDb();
  const load =() => new Promise((ok, no) => {
    const fresh = emptyDb();
    const r = idb.transaction('docs').objectStore('docs').openCursor();
    r.onsuccess = () => {
      const c = r.result;
      if (!c) { Object.assign(db, fresh); return ok(); }
      const [coll, id] = String(c.key).split('/');
      fresh[coll]?.set(id, c.value); c.continue();
    };
    r.onerror = () => no(r.error);
  });
  await load();
  const bc = new BroadcastChannel(name);
  bc.onmessage = async () => { await load(); onChange(); };
  return {
    db, mode: 'local', status: () => ({ text: 'Saved on this device only', level: 'local' }),
    async apply(ops) {
      const tx = idb.transaction('docs', 'readwrite'), s = tx.objectStore('docs');
      const done = new Promise((ok, no) => { tx.oncomplete = ok; tx.onerror = tx.onabort = () => no(tx.error); });
      for (const op of ops.map(clean)) {
        applyTo(db, op);
        const d = db[op.c].get(op.id), key = `${op.c}/${op.id}`;
        if (d) s.put(d, key); else s.delete(key);
      }
      onChange();
      try { await done; } catch (e) { await load(); onChange(); throw e; }
      bc.postMessage(1);
    },
    close() { bc.close(); idb.close(); },
  };
}

let fb;
export async function firebase(config) {
  if (fb) return fb;
  const [A, U, F] = await Promise.all([
    import('../vendor/firebase-app.js'), import('../vendor/firebase-auth.js'), import('../vendor/firebase-firestore.js')]);
  const app = A.initializeApp(config);
  const auth = U.initializeAuth(app, { persistence: [U.indexedDBLocalPersistence, U.browserLocalPersistence] });
  const fs = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) });
  return fb = {
    U, F, auth, fs,
    user: () => new Promise(ok => { const stop = U.onAuthStateChanged(auth, u => { stop(); ok(u); }); }),
    signIn: (email, pw) => U.signInWithEmailAndPassword(auth, email, pw),
    async signOut() {
      await U.signOut(auth);
      await F.terminate(fs);
      await F.clearIndexedDbPersistence(fs).catch(() => {});
    },
  };
}

export async function cloudStore({ F, fs }, uid, { onChange = () => {}, onError = () => {} } = {}) {
  const db = emptyDb(), meta = {};
  const ref = (c, id) => F.doc(fs, 'users', uid, c, id);
  let inFlight = 0;
  await Promise.all(COLLS.map(c => new Promise((ok, no) => {
    F.onSnapshot(F.collection(fs, 'users', uid, c), { includeMetadataChanges: true }, snap => {
      for (const ch of snap.docChanges()) {
        if (ch.type === 'removed') db[c].delete(ch.doc.id);
        else db[c].set(ch.doc.id, { ...ch.doc.data(), id: ch.doc.id });
      }
      meta[c] = snap.metadata;
      ok(); onChange();
    }, e => { onError(e); no(e); });
  })));
  return {
    db, mode: 'cloud',
    pending: () => inFlight > 0 || Object.values(meta).some(m => m.hasPendingWrites),
    status() {
      const pend = this.pending();
      if (!navigator.onLine) return { text: pend ? 'Offline, changes waiting' : 'Offline', level: 'wait' };
      if (pend) return { text: 'Syncing', level: 'wait' };
      return Object.values(meta).some(m => m.fromCache) ? { text: 'Connecting', level: 'wait' } : { text: 'Synced', level: 'ok' };
    },
    // Resolves once saved on this device; the server copy follows when online.
    async apply(ops) {
      ops = ops.map(clean);
      for (const op of ops) applyTo(db, op); // visible at once, so a quick second tap sees the first
      onChange();
      // Timer taps are sent one by one: if a row was deleted on another device, only the change to
      // that row is refused, never the rest. Imports go in large all-or-nothing groups.
      const size = ops.length <= 20 ? 1 : 400;
      for (let i = 0; i < ops.length; i += size) {
        const b = F.writeBatch(fs);
        for (const op of ops.slice(i, i + size)) {
          if (op.t === 'del') b.delete(ref(op.c, op.id));
          else if (op.t === 'set') b.set(ref(op.c, op.id), op.v);
          else b.update(ref(op.c, op.id), op.v);
        }
        inFlight++;
        b.commit().catch(onError).finally(() => { inFlight--; onChange(); });
      }
    },
    close() {},
  };
}
