/* ===== 線下（離線）模式 =====
 * 開啟時，遊戲不會連到 Supabase：所有對 *.supabase.co 的請求都在這裡被攔下，
 * 改成讀寫這台裝置瀏覽器裡的本機資料庫（localStorage，鍵名前綴 offkv:）。
 * 其他程式碼完全不用改；要切回線上版，把下面 TCG_OFFLINE 改成 false 即可。
 *
 * 注意：
 *  - 每個玩家的存檔只存在自己這台裝置、這個瀏覽器裡；換裝置或清除瀏覽器資料就會不見。
 *  - 拍賣、聊天、排行榜、世界Boss 等多人內容只看得到本機自己的資料。
 *  - 新帳號不需要邀請碼。
 */
window.TCG_OFFLINE = true;

(function () {
  if (!window.TCG_OFFLINE) return;
  const HOST = "supabase.co";
  const PFX = "offkv:";
  const realFetch = window.fetch.bind(window);

  const nowIso = () => new Date().toISOString();
  const lsKeys = () => {
    const out = [];
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); k && k.startsWith(PFX) && out.push(k.slice(PFX.length)); } } catch (e) {}
    return out;
  };
  const getRow = k => { try { const r = localStorage.getItem(PFX + k); return r ? JSON.parse(r) : null; } catch (e) { return null; } };
  const putRow = (k, value, updated_at) => {
    try { localStorage.setItem(PFX + k, JSON.stringify({ value, updated_at })); return true; }
    catch (e) { console.warn("[offline] 本機儲存空間已滿，寫入失敗：", k); return false; }
  };
  const delRow = k => { try { localStorage.removeItem(PFX + k); } catch (e) {} };

  // 解析 PostgREST 風格的查詢參數
  function parseQuery(search) {
    const filters = [], meta = {};
    new URLSearchParams(search).forEach((v, k) => {
      if (k === "select" || k === "order" || k === "limit" || k === "offset") meta[k] = v;
      else filters.push([k, v]);
    });
    return { filters, meta };
  }
  const likeRe = pat => new RegExp("^" + pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/%/g, ".*") + "$");
  function matches(key, row, filters) {
    for (const [col, expr] of filters) {
      const dot = expr.indexOf("."), op = expr.slice(0, dot), arg = expr.slice(dot + 1);
      const val = col === "key" ? key : row ? row[col] : undefined;
      if (op === "eq" && String(val) !== arg) return false;
      if (op === "neq" && String(val) === arg) return false;
      if (op === "is" && arg === "null" && val != null) return false;
      if (op === "like" && !likeRe(arg).test(String(val))) return false;
      if (op === "lt" && !(val != null && String(val) < arg)) return false;
      if (op === "gt" && !(val != null && String(val) > arg)) return false;
      if (op === "in") { const set = arg.replace(/^\(|\)$/g, "").split(",").map(s => s.replace(/^"|"$/g, "")); if (!set.includes(String(val))) return false; }
    }
    return true;
  }
  function project(key, row, select) {
    const full = { key, value: row.value, updated_at: row.updated_at };
    if (!select || select === "*") return full;
    const o = {};
    select.split(",").forEach(c => { c = c.trim(); if (c in full) o[c] = full[c]; });
    return o;
  }
  const json = (body, status, extra) => new Response(body == null ? null : JSON.stringify(body), { status: status || 200, headers: Object.assign({ "Content-Type": "application/json" }, extra || {}) });

  async function handleKv(method, url, init) {
    const { filters, meta } = parseQuery(url.search);
    const headers = new Headers((init && init.headers) || {});
    const prefer = headers.get("Prefer") || "";
    const wantRows = prefer.includes("return=representation");

    if (method === "GET" || method === "HEAD") {
      let keys = lsKeys().filter(k => matches(k, getRow(k), filters));
      keys.sort(); if (!meta.order || /desc/.test(meta.order)) keys.reverse();
      const range = headers.get("Range");
      if (range) { const m = range.match(/(\d+)-(\d+)/); if (m) keys = keys.slice(+m[1], +m[2] + 1); }
      return json(keys.map(k => project(k, getRow(k), meta.select)));
    }
    if (method === "POST") {
      let body = []; try { body = JSON.parse(init.body); } catch (e) {}
      if (!Array.isArray(body)) body = [body];
      const out = [];
      for (const it of body) {
        if (!it || it.key == null) continue;
        if (getRow(it.key) && prefer.includes("ignore-duplicates")) continue;
        const row = { value: it.value, updated_at: nowIso() };
        if (!putRow(it.key, row.value, row.updated_at)) return json({ message: "local storage full" }, 507);
        out.push(project(it.key, row, meta.select));
      }
      return wantRows ? json(out, 201) : new Response(null, { status: 201 });
    }
    if (method === "PATCH") {
      let body = {}; try { body = JSON.parse(init.body); } catch (e) {}
      const out = [];
      for (const k of lsKeys()) {
        const row = getRow(k);
        if (!matches(k, row, filters)) continue;
        const next = { value: "value" in body ? body.value : row.value, updated_at: nowIso() };
        if (!putRow(k, next.value, next.updated_at)) return json({ message: "local storage full" }, 507);
        out.push(project(k, next, meta.select));
      }
      return wantRows ? json(out) : new Response(null, { status: 204 });
    }
    if (method === "DELETE") {
      lsKeys().forEach(k => { if (matches(k, getRow(k), filters)) delRow(k); });
      return new Response(null, { status: 204 });
    }
    return json({ message: "unsupported" }, 405);
  }

  window.fetch = async function (input, init) {
    const urlStr = typeof input === "string" ? input : (input && input.url) || "";
    if (!urlStr.includes(HOST)) return realFetch(input, init);
    const url = new URL(urlStr);
    const method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
    if (url.pathname.endsWith("/rest/v1/kv_store")) return handleKv(method, url, init || {});
    // 其他資料表、RPC、Edge Function：線下模式不支援，回傳空結果
    if (url.pathname.includes("/rest/v1/rpc/")) return json(null);
    if (url.pathname.includes("/functions/v1/")) return json({ error: "offline" }, 503);
    return method === "GET" ? json([]) : new Response(null, { status: 204 });
  };

  // 存檔備份：把這台裝置上的全部本機資料匯出成檔案，或從檔案匯入（換裝置、清瀏覽器前先備份）
  window.offlineExport = function () {
    const data = {};
    lsKeys().forEach(k => { data[k] = getRow(k); });
    const blob = new Blob([JSON.stringify({ app: "tcg-offline", at: nowIso(), data })], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "tcg-save-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };
  window.offlineImport = function () {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".json,application/json";
    inp.onchange = () => {
      const file = inp.files && inp.files[0]; if (!file) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const j = JSON.parse(rd.result);
          if (!j || j.app !== "tcg-offline" || !j.data) throw new Error("bad file");
          if (!confirm("匯入會覆蓋這台裝置上相同的資料，確定要匯入嗎？")) return;
          Object.keys(j.data).forEach(k => { const r = j.data[k]; r && putRow(k, r.value, r.updated_at || nowIso()); });
          alert("匯入完成，頁面將重新整理");
          location.reload();
        } catch (e) { alert("這不是有效的存檔檔案"); }
      };
      rd.readAsText(file);
    };
    inp.click();
  };

  // 畫面角落的「線下版」標示（點一下可以備份／還原存檔）
  const mark = () => {
    if (document.getElementById("offline-badge")) return;
    const b = document.createElement("div");
    b.id = "offline-badge";
    b.textContent = "📴 線下版・點我備份存檔";
    b.title = "存檔只存在這台裝置的瀏覽器裡";
    b.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:1500;background:rgba(37,21,64,.92);border:1px solid #e8c468;color:#e8c468;font:600 11px/1.4 'Noto Sans TC',sans-serif;padding:4px 8px;border-radius:10px;cursor:pointer;";
    b.onclick = () => {
      const c = prompt("📴 線下版：存檔只存在這台裝置的瀏覽器裡，換裝置或清除瀏覽器資料就會不見。\n\n輸入 1 ＝ 匯出存檔（下載備份檔）\n輸入 2 ＝ 匯入存檔（從備份檔還原）", "1");
      if (c === "1") window.offlineExport();
      else if (c === "2") window.offlineImport();
    };
    document.body.appendChild(b);
  };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", mark) : mark();
})();
