/* ===== 省流量層：沒變就不下載 =====
 * 每次讀 kv_store 的單一鍵時，帶上手上那份的「版本號」(Postgres 內建的 xmin，每次寫入都會變)：
 *   伺服器上的還是同一版 → 只回 []（2 個字元），直接用手上那份
 *   有人改過             → 照常回傳最新內容
 * 每次都還是有問伺服器，所以不會讀到舊資料；其他程式碼完全不用改。
 * 伺服器不支援時會自動退回原本的讀法。要整個關掉：把 ON 改成 false。
 * 查流量：在瀏覽器主控台輸入 tcgTraffic()，會列出這個頁面開啟後各類資料的下載量。 */
(function () {
  let ON = true;
  const MIN = 500;            // 小於這個長度的資料不值得快取
  const MAX_AGE = 10 * 6e4;   // 最多沿用 10 分鐘就完整重抓一次（保險：處理整筆被刪除的情況）
  const SHORT = /^(roulette_|star_race)/;  // GM 重置場次會整筆刪除，這些最多沿用 15 秒
  const PERSIST = { "chat:log": 1 };  // 重新整理頁面後仍沿用的鍵
  const LS = "kvsv:", real = window.fetch.bind(window), cache = new Map(), stat = {};
  const TBL = "/rest/v1/kv_store", COLS = "value,updated_at,xmin";
  const tally = (key, len, saved) => {
    const k = String(key).replace(/^(player|notif|session|friendship|pendingreward|flow|relic_owner):.*/, "$1:*").replace(/\d{4}-\d+-\d+.*/, "*");
    const s = stat[k] || (stat[k] = { 次數: 0, 下載KB: 0, 省下KB: 0 });
    s.次數++; s.下載KB += len / 1024; s.省下KB += (saved || 0) / 1024;
  };
  window.tcgTraffic = () => { const r = Object.entries(stat).sort((x, y) => y[1].下載KB - x[1].下載KB).map(([k, v]) => ({ 資料: k, 次數: v.次數, 下載KB: +v.下載KB.toFixed(1), 省下KB: +v.省下KB.toFixed(1) })); console.table(r); return r; };

  function put(key, value, updated_at, xmin) {
    if (typeof value !== "string" || value.length < MIN || !xmin) { cache.delete(key); return; }
    cache.delete(key); cache.set(key, { value, updated_at, xmin: String(xmin), at: Date.now() });
    while (cache.size > 300) cache.delete(cache.keys().next().value);
    if (PERSIST[key]) try { localStorage.setItem(LS + key, JSON.stringify(cache.get(key))); } catch (e) {}
  }
  function look(key) {
    let c = cache.get(key);
    if (!c && PERSIST[key]) try { c = JSON.parse(localStorage.getItem(LS + key) || "null"); if (c) { c.at = Date.now(); cache.set(key, c); } } catch (e) { c = null; }
    return c && c.xmin && Date.now() - c.at < (SHORT.test(key) ? 15e3 : MAX_AGE) ? c : null;
  }
  const reply = (rows, status) => new Response(JSON.stringify(rows), { status: status || 200, headers: { "Content-Type": "application/json" } });

  async function readOne(url, init, base, encKey) {
    const key = decodeURIComponent(encKey), c = look(key);
    const r = await real(`${base}?key=eq.${encKey}${c ? "&xmin=neq." + c.xmin : ""}&select=${COLS}`, init);
    if (!r.ok) { if (r.status === 400) { ON = false; cache.clear(); return real(url, init); } return r; }
    const rows = await r.json();
    if (!rows.length) { tally(key, 2, c ? c.value.length : 0); return reply(c ? [{ value: c.value, updated_at: c.updated_at }] : []); }
    const x = rows[0]; tally(key, (x.value || "").length); put(key, x.value, x.updated_at, x.xmin);
    return reply([{ value: x.value, updated_at: x.updated_at }]);
  }

  window.fetch = async function (input, init) {
    if (typeof input !== "string" || !input.includes(TBL)) return real(input, init);
    const method = ((init && init.method) || "GET").toUpperCase();
    if (ON) {
      let m;
      if (method === "GET" && (m = input.match(/^(.*\/rest\/v1\/kv_store)\?key=eq\.([^&]+)&select=value(?:,updated_at)?$/))) return readOne(input, init, m[1], m[2]);
      // 自己寫入成功後，手上那份就是最新版：順便拿回版本號，下次讀就不用再下載
      let body = null;
      if (method === "PATCH" || method === "POST") try { body = JSON.parse(init.body); } catch (e) {}
      const big = body && typeof body.value === "string" && body.value.length >= MIN;
      if (big && method === "PATCH" && (m = input.match(/[?&]key=eq\.([^&]+)&.*select=key$/))) {
        const r = await real(input + ",updated_at,xmin", init);
        if (r.status === 400) { ON = false; cache.clear(); return real(input, init); }
        if (!r.ok) return r;
        const rows = await r.json(), key = decodeURIComponent(m[1]);
        rows.length ? put(key, body.value, rows[0].updated_at, rows[0].xmin) : cache.delete(key);
        return reply(rows);
      }
      if (big && method === "POST" && input.endsWith(TBL) && String(init.headers && init.headers.Prefer) === "resolution=merge-duplicates,return=minimal") {
        const r = await real(input + "?select=updated_at,xmin", { ...init, headers: { ...init.headers, Prefer: "resolution=merge-duplicates,return=representation" } });
        if (r.status === 400) { ON = false; cache.clear(); return real(input, init); }
        if (!r.ok) return r;
        const rows = await r.json();
        rows.length ? put(body.key, body.value, rows[0].updated_at, rows[0].xmin) : cache.delete(body.key);
        return new Response(null, { status: 201 });
      }
    }
    const r = await real(input, init);
    if (method === "DELETE") { const m = input.match(/[?&]key=eq\.([^&]+)/); m ? cache.delete(decodeURIComponent(m[1])) : cache.clear(); }
    if (method === "GET" && r.ok) {
      const p = (input.match(/[?&]key=[a-z]+\.([^&]+)/) || [])[1] || "?";
      r.clone().text().then(t => tally(decodeURIComponent(p).slice(0, 40), t.length)).catch(() => {});
    }
    return r;
  };
})();
