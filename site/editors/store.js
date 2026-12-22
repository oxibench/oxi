/* Oxibench · where the editors keep work on this device (IndexedDB).
 *
 *   const db = OXI_EDSTORE.database("oxibench-doc-editor", ["kv"]);
 *   const docs = OXI_EDSTORE.shelf("doc", db, { shared: ["signatures"], legacy: async (kv) => ({ name, t }) || null });
 *   await docs.kv.set("session", {...});   // the open document's own keys; the first write starts a new document
 *
 * One database holds many documents. A document's keys start with "doc:<id>:"; its name and time are in "meta:<id>".
 * Keys without a prefix are the one document older versions kept (id "0") and the editor's shared settings.
 * Every call rejects when the browser cannot store, so a failed save is never taken for a good one.
 * Loaded by editors/loader.js before frame.js. */
"use strict";

(function () {
  if (window.OXI_EDSTORE) return;

  function database(name, stores = ["kv"]) {
    let opening = null;
    const open = () => {
      if (!opening) {
        opening = new Promise((res, rej) => {
          const rq = indexedDB.open(name, 1);
          rq.onupgradeneeded = () => { for (const s of stores) rq.result.createObjectStore(s); };
          rq.onsuccess = () => {
            const db = rq.result;
            db.onclose = () => { opening = null; };
            db.onversionchange = () => { db.close(); opening = null; }; // the data is being cleared, or a newer build upgrades it
            res(db);
          };
          rq.onerror = () => rej(rq.error);
          rq.onblocked = () => rej(new Error("storage is blocked"));
        });
        opening.catch(() => { opening = null; });
      }
      return opening;
    };
    /** Run fn(objectStore) in one transaction; resolves with the result of the request it returns once the data is stored. */
    async function tx(store, mode, fn) {
      const d = await open();
      return new Promise((res, rej) => {
        const t = d.transaction(store, mode);
        const r = fn(t.objectStore(store));
        if (mode === "readwrite" && t.commit) t.commit(); // without waiting for this page, which may be closing behind the browser's question
        t.oncomplete = () => res(r ? r.result : undefined);
        t.onerror = t.onabort = () => rej(t.error || new Error("the save was stopped"));
      });
    }
    // Safari's private windows cannot store a Blob, only its bytes. Records are { blob, … } or lists of them.
    const hasBlob = (v) => (Array.isArray(v) ? v.some(hasBlob) : Boolean(v) && v.blob instanceof Blob);
    const pack = async (v) => (Array.isArray(v) ? Promise.all(v.map(pack)) : hasBlob(v) ? { ...v, blob: { bytes: await v.blob.arrayBuffer(), type: v.blob.type } } : v);
    const unpack = (v) => (Array.isArray(v) ? v.map(unpack) : v && v.blob && !(v.blob instanceof Blob) && v.blob.bytes ? { ...v, blob: new Blob([v.blob.bytes], { type: v.blob.type }) } : v);
    /** The keys that start with `prefix` (or, for "", the ones `mine` accepts), seen without the prefix. */
    function scope(prefix, mine = () => true) {
      const range = prefix ? IDBKeyRange.bound(prefix, `${prefix}\uffff`) : undefined;
      const kv = {
        get: (k, store = stores[0]) => tx(store, "readonly", (s) => s.get(prefix + k)).then(unpack),
        set: (k, v, store) => kv.write([[k, v]], [], store),
        /** Several puts and deletes that land together or not at all. */
        async write(pairs, dels = [], store = stores[0]) {
          const put = (list) => tx(store, "readwrite", (s) => { for (const [k, v] of list) s.put(v, prefix + k); for (const k of dels) s.delete(prefix + k); });
          try { await put(pairs); } catch (e) {
            if (e.name === "QuotaExceededError" || !pairs.some(([, v]) => hasBlob(v))) throw e;
            await put(await Promise.all(pairs.map(async ([k, v]) => [k, await pack(v)])));
          }
        },
        del: (keys, store = stores[0]) => kv.write([], [].concat(keys), store),
        keys: async (store = stores[0]) => (await tx(store, "readonly", (s) => s.getAllKeys(range))).map((k) => String(k).slice(prefix.length)).filter((k) => prefix || mine(k)),
        async clear() { for (const s of stores) { const ks = await kv.keys(s); if (ks.length) await kv.del(ks, s); } },
      };
      return kv;
    }
    return { scope, tx };
  }

  const remember = (area, key, val) => { try { if (val === undefined) return area().getItem(key); area().setItem(key, val); } catch { /* storage blocked */ } return null; };
  const perTab = () => sessionStorage, perSite = () => localStorage;

  function shelf(editor, db, o = {}) {
    const LAST = `oxi.last.${editor}`;
    const shared = db.scope("");
    const isOld = (k) => !/^(doc|meta):/.test(k) && !(o.shared || []).includes(k);
    const scopeOf = (id) => (id === "0" ? db.scope("", isOld) : db.scope(`doc:${id}:`));
    let cur = null; // { id, kv, meta, release }

    /** One tab per document: resolves with a release function, or null when another tab has it. */
    function lock(id) {
      if (!navigator.locks) return Promise.resolve(() => {});
      return new Promise((res) => {
        navigator.locks.request(`oxi-${editor}-${id}`, { ifAvailable: true }, (got) => (got ? new Promise((done) => res(done)) : res(null))).catch(() => res(() => {}));
      });
    }
    function take(id, meta, release) {
      cur = { id, kv: scopeOf(id), meta, release };
      remember(perTab, LAST, id); remember(perSite, LAST, id);
    }
    const docs = {
      /** Settings every document of this editor shares. */
      shared,
      get id() { return cur ? cur.id : null; },
      get meta() { return cur ? cur.meta : null; },
      /** The open document's storage. Starts a new document when none is open. Take it once per save: it stays with that document. */
      get kv() {
        if (!cur) {
          const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          take(id, { id, name: "", t: Date.now(), dirty: false }, null);
          const mine = cur;
          lock(id).then((release) => { if (cur === mine) mine.release = release; else if (release) release(); });
        }
        return cur.kv;
      },
      /** Record the open document's name, time and whether it has changes that are not in a file. */
      note(patch) {
        void docs.kv;
        Object.assign(cur.meta, patch);
        return shared.set(`meta:${cur.id}`, { ...cur.meta });
      },
      /** Newest first: [{ id, name, t, dirty }]. */
      async list() {
        const out = (await db.tx("kv", "readonly", (s) => s.getAll(IDBKeyRange.bound("meta:", "meta:\uffff")))).filter((m) => m && m.id);
        if (o.legacy && !out.some((m) => m.id === "0")) {
          const old = await o.legacy(scopeOf("0")).catch(() => null);
          if (old) out.push({ id: "0", name: old.name || "", t: old.t || 0, dirty: false });
        }
        return out.sort((a, b) => b.t - a.t);
      },
      /** The document this tab (or, in a new tab, this browser) had open last; null when it was closed or never was one. */
      async last() {
        const id = remember(perTab, LAST) ?? remember(perSite, LAST);
        if (id === "") return null;
        const all = await docs.list().catch(() => []);
        return (id ? all.find((m) => m.id === id) : all[0]) || null;
      },
      /** Make a stored document the open one. False when another tab has it. */
      async open(meta) {
        let release = await lock(meta.id);
        // A reloaded page can ask before the page it replaces has let go; a large document takes longer to go.
        const tries = remember(perTab, LAST) === meta.id ? 25 : 3;
        for (let i = 0; !release && i < tries; i++) { await new Promise((r) => setTimeout(r, 120)); release = await lock(meta.id); }
        if (!release) return false;
        docs.close();
        take(meta.id, { ...meta }, release);
        return true;
      },
      /** No document is open any more. What was stored stays. */
      close() {
        if (cur && cur.release) cur.release();
        cur = null;
        remember(perTab, LAST, ""); remember(perSite, LAST, "");
      },
      /** The editor is going away: let other tabs open the document, and open it again next time. */
      release() { if (cur && cur.release) cur.release(); cur = null; },
      /** Delete a stored document. False when another tab has it open. */
      async remove(id) {
        const release = await lock(id);
        if (!release) return false;
        try { await scopeOf(id).clear(); await shared.del(`meta:${id}`); } finally { release(); }
        return true;
      },
    };
    return docs;
  }

  window.OXI_EDSTORE = { database, shelf };
})();
