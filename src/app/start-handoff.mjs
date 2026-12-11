// Staged only. Do not wire this to a published game until its current reader
// and ownership are confirmed. Holds new receipts across module failures.
const origins = ['https://chameleonjp-lab.github.io', 'https://chameleonjp.com'];
const validSlug = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function makeStartHandoff({slug, host, storage, newId, now, load, backup, enabled = false, batchMode, scheduleRetry, legacyOnly = false}) {
  if (!validSlug.test(slug)) throw new TypeError('invalid game');
  if (batchMode !== undefined && (typeof batchMode !== 'string' || !validSlug.test(batchMode))) throw new TypeError('invalid batch mode');
  const prefix = 'chameleonjp-lab:pre-client-start:v1:' + slug + ':';
  const staged = 'chameleonjp-lab:pre-client-start:v2:' + slug + ':';
  const owned = key => typeof key === 'string' && (key.startsWith(prefix) || key.startsWith(staged));
  function parse(key, raw) {
    let row;
    try { row = JSON.parse(raw); } catch { return; }
    if (!row || typeof row.id !== 'string' || !uuid.test(row.id) || row.slug !== slug ||
        !Number.isSafeInteger(row.startedAt) || row.startedAt < 0) return;
    if (key === prefix + row.id) return {key, raw, row, batch:false};
    if (key === staged + row.id && typeof row.mode === 'string' && validSlug.test(row.mode))
      return {key, raw, row, batch:true};
  }
  let busy, cached, attempt = 0, dirty = false;
  const retryDelays = [15_000, 30_000, 60_000];
  let cancelRetry, retryIndex = 0, disposed = false;
  function deferAfterLoadFailure() {
    if (disposed || cancelRetry || typeof scheduleRetry !== 'function' || retryIndex >= retryDelays.length) return;
    cancelRetry = scheduleRetry(() => {
      cancelRetry = undefined;
      void resume();
    }, retryDelays[retryIndex++]);
  }
  let cancelReadRetry, readRetryIndex = 0;
  function deferAfterReadFailure() {
    if (disposed || cancelReadRetry || typeof scheduleRetry !== 'function' || readRetryIndex >= retryDelays.length) return;
    cancelReadRetry = scheduleRetry(() => {
      cancelReadRetry = undefined;
      void resume();
    }, retryDelays[readRetryIndex++]);
  }
  // A failed first write must not discard the UUID/time in the live tab.
  const awaitingStorage = new Map();
  const backupWrites = new Map();
  function persistWaiting({closing = false} = {}) {
    for (const [key, raw] of awaitingStorage) {
      try {
        if (closing) {
          const item = parse(key, raw);
          if (!item || storage.getItem((item.batch ? prefix : staged) + item.row.id) !== null) continue;
        }
        const existing = storage.getItem(key);
        if (existing === null) storage.setItem(key, raw);
        if (storage.getItem(key) === raw) awaitingStorage.delete(key);
      } catch { /* Keep the exact row until storage is writable again. */ }
      if (!closing && backup && awaitingStorage.has(key) && !backupWrites.has(key)) {
        // Backup writes may complete after this call. Keep the memory copy
        // until a durable transaction completes, and never mint a new ID.
        const write = Promise.resolve().then(() => backup.put(key, raw)).then(() => {
          if (awaitingStorage.get(key) === raw) awaitingStorage.delete(key);
        }).catch(() => {}).finally(() => backupWrites.delete(key));
        backupWrites.set(key, write);
      }
    }
  }
  const permitted = enabled && origins.includes(host.location?.origin);
  function pending() {
    try {
      return Array.from({length: storage.length}, (_, i) => storage.key(i)).filter(owned).flatMap(key => {
        const row = parse(key, storage.getItem(key));
        return row ? [row] : [];
      });
    } catch { return []; }
  }
  function resume() {
    if (!permitted || disposed) return Promise.resolve();
    persistWaiting();
    if (cancelRetry || cancelReadRetry) return Promise.resolve();
    if (host.navigator?.onLine === false) return Promise.resolve();
    if (busy) { dirty = true; return busy; }
    if (!backup && !pending().length) return Promise.resolve();
    let readFailed = false;
    busy = Promise.resolve().then(async () => {
      async function durablePending() {
        await Promise.all([...backupWrites.values()]);
        const local = pending();
        if (!backup) {
          const keys = new Set(local.map(x => x.key));
          return local.filter(x => !keys.has((x.batch ? prefix : staged) + x.row.id));
        }
        const stores = await Promise.allSettled([prefix, staged].map(key => Promise.resolve().then(() => backup.list(key))));
        // A partial read can hide the same ID in the other route. Retry without acknowledging either copy.
        if (stores.some(result => result.status !== 'fulfilled')) { readFailed = true; return []; }
        const unique = new Map(local.map(x => [x.key, x]));
        const conflicts = new Set();
        for (const {key, raw} of stores.flatMap(result => result.status === 'fulfilled' ? result.value : [])) {
          const item = parse(key, raw);
          if (!item || conflicts.has(key)) continue;
          if (!unique.has(key)) unique.set(key, item);
          else if (unique.get(key).raw !== raw) { conflicts.add(key); unique.delete(key); }
        }
        return [...unique.values()].filter(x => {
          const other = (x.batch ? prefix : staged) + x.row.id;
          return !unique.has(other) && !conflicts.has(other);
        });
      }
      do {
        dirty = false;
        const queued = (await durablePending()).filter(item => !legacyOnly || !item.batch);
        if (!queued.length) continue;
        // A fresh URL can recover from a failed import cached by the browser.
        let mod = cached;
        if (!mod) {
          try { mod = await load(attempt); }
          catch { attempt += 1; deferAfterLoadFailure(); return; }
        }
        if (disposed) return;
        if (mod.recordPlayStart?.batchOnlyProtocol !== 1) {
          // Leave old receivers alone; hand off only with the same stable ID/time.
          cached = undefined;
          attempt += 1;
          deferAfterLoadFailure();
          return;
        }
        cached = mod;
        retryIndex = 0;
        for (const {key, raw, row, batch} of queued) {
          const other = (batch ? prefix : staged) + row.id;
          const handoff = async () => {
            if (disposed) return;
            // The first scan precedes the module import. Another tab can
            // acknowledge a receipt during that wait, or a different route
            // can become visible. Probe the two exact keys under one ID lock.
            let backed = [];
            try {
              backed = backup ? (await Promise.all([key, other].map(k => backup.list(k)))).flat() : [];
            } catch {
              readFailed = true;
              return;
            }
            if (backed.some(entry => entry.key === other ||
                (entry.key === key && entry.raw !== raw))) return;
            let local, otherLocal;
            try {
              local = storage.getItem(key);
              otherLocal = storage.getItem(other);
            } catch {
              // A denied LocalStorage must not prevent a verified backup from transferring.
            }
            if ((local != null && local !== raw) || otherLocal != null) return;
            const inBackup = backed.some(entry => entry.key === key && entry.raw === raw);
            if (local !== raw && !inBackup) return;
            // Remain legacy-owned until an approved cutover. Use the same ID and timestamp.
            const request = batch
              ? {id: row.id, startedAt: row.startedAt, mode:row.mode, requireBatch:true}
              : {id: row.id, startedAt: row.startedAt, legacyOwned:true};
            const receiver = mod.recordPlayStart;
            if (batch && typeof receiver.durable !== 'function') return;
            const acknowledged = typeof receiver.durable === "function"
              ? await receiver.durable(slug, request)
              : receiver(slug, request);
            if (acknowledged !== true) return;
            if (backup && inBackup) {
              try { await backup.removeIfEqual(key, raw); } catch { /* Retry the same ID. */ }
            }
            try { if (storage.getItem(key) === raw) storage.removeItem(key); } catch { /* Keep processing other IDs. */ }
          };
          try {
            if (typeof host.navigator?.locks?.request === 'function')
              await host.navigator.locks.request(prefix + row.id, {ifAvailable:true}, lock => lock ? handoff() : undefined);
            else await handoff();
          } catch { /* Keep this receipt and allow independent starts to proceed. */ }
        }
      } while (dirty);
    }).catch(() => { cached = undefined; attempt += 1; }).finally(() => {
      busy = undefined;
      if (readFailed) deferAfterReadFailure();
      else readRetryIndex = 0;
    });
    return busy;
  }
  function recordStart() {
    if (!permitted || disposed) return null;
    try {
      const id = newId(), startedAt = now();
      if (!uuid.test(id) || !Number.isSafeInteger(startedAt) || startedAt < 0) return null;
      const key = (batchMode === undefined ? prefix : staged) + id;
      const other = (batchMode === undefined ? staged : prefix) + id;
      if (awaitingStorage.has(key) || awaitingStorage.has(other) || backupWrites.has(key) || backupWrites.has(other)) return null;
      try {
        if (storage.getItem(key) !== null || storage.getItem(other) !== null) return null;
      } catch { /* Backup may still be writable; resume will check both routes before handoff. */ }
      const raw = JSON.stringify(batchMode === undefined ? {id, slug, startedAt} : {id, slug, startedAt, mode:batchMode});
      awaitingStorage.set(key, raw);
      void resume();
      return awaitingStorage.has(key) ? null : id;
    } catch { return null; }
  }
  function dispose() {
    disposed = true;
    cancelRetry?.();
    cancelRetry = undefined;
    cancelReadRetry?.();
    cancelReadRetry = undefined;
  }
  function persistOnClose() {
    if (permitted && !disposed) persistWaiting({closing: true});
  }
  return {recordStart, resume, persistOnClose, dispose};
}

