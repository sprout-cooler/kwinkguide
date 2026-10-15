(() => {
  // src/shared/db.js
  var DB_NAME = "kwinkguide";
  var STORE = "items";
  function open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "id" });
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  function req(store, method, ...args) {
    return new Promise((resolve, reject) => {
      const rq = store[method](...args);
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
  }
  async function getItem(id) {
    const db = await open();
    return req(txr(db), "get", id);
  }
  async function putItem(it) {
    const db = await open();
    return req(txw(db), "put", it);
  }
  async function allRows() {
    const db = await open();
    return req(txr(db), "getAll");
  }
  async function dirtyRows() {
    return (await allRows()).filter((i) => i.dirty);
  }
  async function clearDirty(id, newRev) {
    const it = await getItem(id);
    if (!it) return;
    it.dirty = 0;
    if (newRev != null) it.rev = newRev;
    await putItem(it);
  }
  function txr(db) {
    return db.transaction(STORE, "readonly").objectStore(STORE);
  }
  function txw(db) {
    return db.transaction(STORE, "readwrite").objectStore(STORE);
  }

  // src/shared/sync.js
  var GATEWAY_PREFIX = "/app/kwinkguide";
  function nowISO() {
    return (/* @__PURE__ */ new Date()).toISOString();
  }
  async function getConfig() {
    const { nasOrigin = "", auth = null, cursor = 0, lastSync = "" } = await chrome.storage.local.get(["nasOrigin", "auth", "cursor", "lastSync"]);
    return { nasOrigin, auth, cursor, lastSync };
  }
  function apiBase(origin) {
    return origin.replace(/\/+$/, "") + GATEWAY_PREFIX;
  }
  async function req2(path, opts = {}, retried = false) {
    const { nasOrigin, auth } = await getConfig();
    if (!nasOrigin || !auth || !auth.token) throw new Error("\u672A\u914D\u7F6E NAS \u5730\u5740\u6216\u5C1A\u672A\u914D\u5BF9");
    const headers = { ...opts.headers || {} };
    headers.Authorization = "Bearer " + auth.token;
    if (opts.body) headers["Content-Type"] = "application/json";
    const res = await fetch(apiBase(nasOrigin) + path, { ...opts, headers });
    if (res.status === 401 && !retried) throw new Error("\u4EE4\u724C\u5DF2\u5931\u6548\uFF0C\u8BF7\u5728\u8BBE\u7F6E\u9875\u91CD\u65B0\u914D\u5BF9");
    if (!res.ok) {
      let msg = "HTTP " + res.status;
      try {
        const j = await res.json();
        if (j.error) msg = j.error;
      } catch {
      }
      throw new Error(msg);
    }
    return res.json();
  }
  async function pullNow() {
    const { auth } = await getConfig();
    if (!auth) return { skipped: "unpaired" };
    let { cursor } = await getConfig();
    let applied = 0;
    for (let i = 0; i < 50; i++) {
      const d = await req2(`/api/changes?cursor=${cursor}&limit=200`);
      for (const c of d.changes || []) {
        const local = await getItem(c.id);
        if (local && local.dirty) continue;
        if (c.op === "upsert" && c.Item) {
          const it = c.Item;
          await putItem({
            id: it.ID,
            type: it.Type || "link",
            title: it.Title || "",
            url: it.URL || "",
            lan_url: it.LanURL || "",
            wan_url: it.WanURL || "",
            icon: it.Icon || "",
            group_id: it.GroupID || "",
            pos: it.Pos || 0,
            container_id: it.ContainerID || "",
            rev: it.Rev || 0,
            updated_at: it.UpdatedAt || "",
            deleted: 0,
            dirty: 0
          });
        } else if (c.op === "delete") {
          await putItem({ id: c.id, deleted: 1, rev: c.Rev || 0, dirty: 0 });
        }
        applied++;
      }
      cursor = d.nextCursor;
      await chrome.storage.local.set({ cursor });
      if (!d.hasMore) break;
    }
    return { applied };
  }
  async function pushDirty() {
    const { auth } = await getConfig();
    if (!auth) return { skipped: "unpaired" };
    const rows = await dirtyRows();
    if (!rows.length) return { pushed: 0 };
    const changes = rows.map((it) => {
      const rev = (it.rev || 0) + 1;
      if (it.deleted) {
        return { id: it.id, op: "delete", rev, updated_at: it.updated_at || nowISO(), origin: "ext" };
      }
      return {
        id: it.id,
        op: "upsert",
        rev,
        updated_at: nowISO(),
        origin: "ext",
        item: {
          ID: it.id,
          Type: it.type || "link",
          Title: it.title || "",
          URL: it.url || "",
          LanURL: it.lan_url || "",
          WanURL: it.wan_url || "",
          Icon: it.icon || "",
          GroupID: it.group_id || "",
          Pos: it.pos || 0,
          ContainerID: it.container_id || "",
          Payload: "{}"
        }
      };
    });
    const { results } = await req2("/api/changes", { method: "POST", body: JSON.stringify({ changes }) });
    let pushed = 0;
    (results || []).forEach((r, i) => {
      const row = rows[i];
      if (r.status === "applied" || r.status === "ignored") {
        clearDirty(row.id, (row.rev || 0) + 1);
        pushed++;
      } else if (r.status === "conflict") {
        clearDirty(row.id);
      }
    });
    return { pushed, conflicts: (results || []).filter((r) => r.status === "conflict").length };
  }
  async function syncNow() {
    let push;
    try {
      push = await pushDirty();
    } catch (e) {
      push = { error: String(e && e.message || e) };
    }
    let pull;
    try {
      pull = await pullNow();
    } catch (e) {
      pull = { error: String(e && e.message || e) };
    }
    const lastSync = nowISO();
    await chrome.storage.local.set({ lastSync });
    return { push, pull, lastSync };
  }

  // background-ff.js
  var ALARM = "kwinkguide-sync";
  chrome.runtime.onInstalled.addListener(() => {
    chrome.alarms.create(ALARM, { periodInMinutes: 5 });
  });
  chrome.runtime.onStartup.addListener(() => {
    chrome.alarms.create(ALARM, { periodInMinutes: 5 });
  });
  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) syncNow().catch(() => {
    });
  });
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "sync") {
      syncNow().then((r) => sendResponse({ ok: true, result: r })).catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
      return true;
    }
    return false;
  });
})();
