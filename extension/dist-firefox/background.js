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
  function nowISO() {
    return (/* @__PURE__ */ new Date()).toISOString();
  }
  async function getConfig() {
    const { nasOrigin = "", gatewayBase = "", auth = null, cursor = 0, lastSync = "" } = await chrome.storage.local.get(["nasOrigin", "gatewayBase", "auth", "cursor", "lastSync"]);
    return { nasOrigin, gatewayBase, auth, cursor, lastSync };
  }
  async function req2(path, opts = {}, retried = false) {
    const { nasOrigin, auth } = await getConfig();
    if (!nasOrigin || !auth || !auth.token) throw new Error("\u672A\u8FDE\u63A5 NAS\uFF08\u8BF7\u5B8C\u6210\u8D26\u53F7\u6388\u6743\u6216\u914D\u5BF9\uFF09");
    const headers = { ...opts.headers || {} };
    headers.Authorization = "Bearer " + auth.token;
    if (opts.body) headers["Content-Type"] = "application/json";
    const res = await fetch(nasOrigin.replace(/\/+$/, "") + path, { ...opts, headers });
    if (res.status === 401 && !retried) throw new Error("\u8BBE\u5907\u4EE4\u724C\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u6388\u6743\u6216\u914D\u5BF9");
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!res.ok) {
      let msg = data && data.error || `HTTP ${res.status}`;
      if (!data && /^\s*</.test(text)) msg = "\u8FD4\u56DE\u4E86\u7F51\u9875\u800C\u4E0D\u662F\u63A5\u53E3\u6570\u636E\uFF08\u5730\u5740\u53EF\u80FD\u914D\u6210\u4E86\u7F51\u5173\u5165\u53E3\uFF09\uFF0C\u8BF7\u68C0\u67E5\u8BBE\u5907\u76F4\u8FDE\u5730\u5740";
      const err = new Error(msg);
      err.code = !data ? "BAD_RESPONSE" : "HTTP_ERROR";
      err.status = res.status;
      throw err;
    }
    if (data === null) {
      const err = new Error("NAS \u8FD4\u56DE\u4E86\u65E0\u6CD5\u89E3\u6790\u7684\u54CD\u5E94");
      err.code = "BAD_RESPONSE";
      throw err;
    }
    return data;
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
