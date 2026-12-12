import { createStartBackup } from "./start-backup.mjs";
import { makeStartHandoff } from "./start-handoff.mjs";

// Do not enable this until current enrollment and authoritative count path
// have been verified, including named starts counted by their existing API.
const ENABLE_STAGED_HANDOFF = false;
export function createKakomareStartCapture({ host = globalThis, enabled = ENABLE_STAGED_HANDOFF, legacyOnly = false } = {}) {
  const inactive = { enabled: false, recordStart: () => false, dispose: () => {} };
  if (!enabled || !(host.location?.origin === "https://chameleonjp-lab.github.io" || host.location?.origin === "https://chameleonjp.com")
      || typeof host.crypto?.randomUUID !== "function") return inactive;
  // The storage getter itself can throw. Retain the same start in the
  // IndexedDB fallback (or in memory while both stores are unavailable).
  const storage = {
    get length() { return host.localStorage.length; },
    key: i => host.localStorage.key(i),
    getItem: key => host.localStorage.getItem(key),
    setItem: (key, raw) => host.localStorage.setItem(key, raw),
    removeItem: key => host.localStorage.removeItem(key),
  };
  const client = makeStartHandoff({
    slug: "kakomare", host, storage, enabled, legacyOnly, backup: createStartBackup(host, "kakomare"),
    newId: () => host.crypto.randomUUID(), now: () => Date.now(),
    scheduleRetry: typeof host.setTimeout === 'function' && typeof host.clearTimeout === 'function'
      ? (fn, delay) => { const timer = host.setTimeout(fn, delay); return () => host.clearTimeout(timer); }
      : undefined,
    load(attempt) {
      const path = host.location.origin + "/chameleonjp_lab/play-start.js";
      return import(/* @vite-ignore */ (attempt ? path + "?kakomare-resume=" + attempt : path));
    },
  });
  const incoming = () => { void client.resume(); };
  const visible = () => { if (host.document?.visibilityState === "visible") incoming(); };
  host.addEventListener("online", incoming);
  host.addEventListener("pageshow", incoming);
  host.addEventListener("pagehide", client.persistOnClose);
  host.document?.addEventListener("visibilitychange", visible);
  incoming();
  return {
    enabled: true,
    recordStart() {
      if (!client.recordStart()) host.dispatchEvent(new host.CustomEvent("lab-play-count-warning", { detail: { code: "kakomare_start_save_failed" } }));
    },
    dispose() {
      client.dispose();
      host.removeEventListener("online", incoming);
      host.removeEventListener("pageshow", incoming);
      host.removeEventListener("pagehide", client.persistOnClose);
      host.document?.removeEventListener("visibilitychange", visible);
    },
  };
}

// The current anonymous path already counts through the legacy common receiver.
// Protect that same route without activating or draining a cumulative receipt.
export function createKakomareLegacyAnonymousCapture({ host = globalThis } = {}) {
  return createKakomareStartCapture({ host, enabled: true, legacyOnly: true });
}

