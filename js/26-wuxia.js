/* ===== 🏯 武林套路 =====
   遊戲本體是獨立的 wuxia/index.html（素材在 wuxia/assets-*.js，合計約 40MB），點分頁才載入，全螢幕 iframe 開啟。
   八派大會：全服看同一屆，每人每屆固定 10,000 籌碼下注（和金幣無關），決賽後依淨贏排行發神秘碎片。
   本檔負責：開啟畫面、提供雲端讀寫給遊戲（window.WXHOST）、發碎片、GM 面板。
   更新遊戲本體時，改下面的 WX_VER 讓玩家抓到新版。 */
const WX_VER = "20261223b";
const WX_CFG_KEY = "config:bpcup", WX_DEFAULTS = { time: "22:00", pay: [5, 3, 2] };

async function wxRead(key) { const r = await a.get(key); return r ? JSON.parse(r.value) : null; }
async function wxConfig() { return Object.assign({}, WX_DEFAULTS, (await wxRead(WX_CFG_KEY)) || {}); }
function wxNow() { return typeof relicSrvNow === "function" ? relicSrvNow() : Date.now(); }

// 發獎：同一屆只發一次（claim 紀錄 + 玩家存檔裡的 bpcupPaid 雙重保護）
async function wxPay(edId, winners) {
  const key = "bpcup:paid:" + edId;
  let claimed = false;
  await Vl(key, cur => {
    claimed = false;
    const st = cur ? JSON.parse(cur) : null;
    if (st && (st.status === "done" || Date.now() - st.at < 12e4)) return cur;
    claimed = true;
    return JSON.stringify({ status: "claiming", at: Date.now() });
  }, "null");
  if (!claimed) return false;
  for (const w of winners || []) {
    const qty = Math.floor(Number(w.qty) || 0);
    if (!w.nick || qty <= 0) continue;
    let gave = false;
    const saved = await Wl(w.nick, pl => {
      gave = false;
      le(pl); pl.bpcupPaid = pl.bpcupPaid || {};
      if (pl.bpcupPaid[edId]) return;
      gave = true;
      pl.materials.mysteryShard = (pl.materials.mysteryShard || 0) + qty;
      pl.bpcupPaid[edId] = qty;
      Object.keys(pl.bpcupPaid).sort().slice(0, -10).forEach(k => { delete pl.bpcupPaid[k]; });
    });
    if (gave) {
      if (saved && zl.nickname && String(w.nick).toLowerCase() === zl.nickname.toLowerCase()) zl.player = saved;
      await shardNotify(w.nick, qty, "bpcup");
    }
  }
  await a.set(key, JSON.stringify({ status: "done", at: Date.now(), winners: winners || [] }));
  return true;
}

window.WXHOST = {
  nick: () => zl.nickname,
  now: wxNow,
  get: wxRead,
  put: async (k, v) => { await a.set(k, JSON.stringify(v)); return v; },
  // 只在不存在時寫入（多人同時開場／開打時，以第一個寫入的為準），回傳實際存著的值
  add: async (k, v) => {
    const r = await fetch(`${e}/rest/v1/kv_store`, { method: "POST", headers: { ...n, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" }, body: JSON.stringify({ key: k, value: JSON.stringify(v), updated_at: (new Date).toISOString() }) });
    if (!r.ok && r.status !== 409) throw new Error("storage add failed: " + r.status);
    const stored = await wxRead(k);
    if (!stored) throw new Error("storage add missing: " + k);
    return stored;
  },
  list: async prefix => i(await a.listValues(prefix)),
  config: wxConfig,
  pay: wxPay
};

async function wxOpen(toCup) {
  if (document.getElementById("wx-overlay")) return;
  wxAlertClear(true);
  if (!(await mgFresh("wulin"))) { ac(dc(mgName("wulin") + " 目前由 GM 暫時關閉", mgName("wulin") + " is temporarily closed by the GM")); return; }
  if (document.getElementById("wx-overlay")) return;
  const bgm = document.getElementById("bgm-audio"), resume = !!bgm && !bgm.paused;
  if (resume) bgm.pause(); // 避免兩邊背景音樂疊在一起
  const box = document.createElement("div"); box.id = "wx-overlay";
  box.style.cssText = "position:fixed;inset:0;z-index:99000;display:flex;flex-direction:column;background:#0c0b22;";
  box.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:calc(env(safe-area-inset-top,0px) + 6px) 12px 6px;color:#ffe5aa;font-size:14px;">
      <span>🏯 ${dc("武林套路", "Wulin Forms")}</span><button class="btn small secondary" id="wx-close">✕ ${dc("返回", "Back")}</button></div>
    <iframe src="wuxia/index.html?v=${WX_VER}${toCup === true ? "&cup=1" : ""}" title="武林套路" allow="autoplay" style="flex:1;min-height:0;width:100%;border:0;"></iframe>`;
  const overflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";
  document.body.appendChild(box);
  const frame = box.querySelector("iframe");
  frame.onload = () => { try { frame.contentWindow.focus(); } catch (err) {} };
  box.querySelector("#wx-close").onclick = () => {
    box.remove(); document.body.style.overflow = overflow;
    if (resume) bgm.play().catch(() => {});
    Bu(); // 可能剛領到碎片，重畫讓數字更新
  };
}
document.addEventListener("click", ev => { if (ev.target.closest && ev.target.closest("[data-wx-open]")) wxOpen(); });

/* ---------- 開場通知（做法跟古董拍賣一樣）：開場前 5 分鐘起右下角出現浮動按鈕，開場時彈通知窗 ---------- */
const WX_AL = { cfg: null, cfgAt: 0, test: null, testAt: 0, night: null, recs: [], edAt: 0, busy: false, seen: {} };
const WX_EARLY = 3e5, WX_MAX = 26 * 6e4;   // 提前 5 分鐘；一屆最長約 26 分鐘
const wxDay = ts => new Date(ts + 288e5).toISOString().slice(0, 10);
function wxStartOfDay(ts) {
  const [h, m] = String((WX_AL.cfg || WX_DEFAULTS).time || "22:00").split(":").map(Number), d = new Date(ts + 288e5);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h || 0, m || 0) - 288e5;
}
// 雲端資料盡量少讀：設定 10 分鐘一次、GM 開的場 2 分鐘一次，開場時段內才每 30 秒看賽程
async function wxAlertFetch() {
  if (WX_AL.busy || !__pollOK()) return;
  WX_AL.busy = true;
  try {
    const now = wxNow(), local = Date.now();
    await mgLoad();
    if (local - WX_AL.cfgAt > 6e5) { WX_AL.cfg = await wxConfig(); WX_AL.cfgAt = local; }
    if (local - WX_AL.testAt > 12e4) { WX_AL.test = await wxRead("bpcup:test"); WX_AL.testAt = local; }
    const s = wxStartOfDay(now), live = [WX_AL.test && WX_AL.test.startAt, s].some(t => t && now > t - WX_EARLY && now < t + WX_MAX);
    if (live && local - WX_AL.edAt > 3e4) {
      WX_AL.edAt = local;
      WX_AL.night = await wxRead("bpcup:ed:" + wxDay(now));
      const ed = wxAlertEdition(now);
      WX_AL.recs = ed && ed.id ? i(await a.listValues("bpcup:s:" + ed.id + ":")) : []; WX_AL.recsId = ed && ed.id;
    }
  } catch (err) {} finally { WX_AL.busy = false; }
}
// 目前該通知的那一屆（沒有就回傳 null）。快速測試場只通知 GM
function wxAlertEdition(now) {
  const t = WX_AL.test;
  if (t && now > t.startAt - WX_EARLY && now < t.startAt + WX_MAX && (!t.fast || ku())) return t;
  const n = WX_AL.night;
  if (n && wxDay(n.startAt) === wxDay(now)) return n;
  return { id: "", startAt: wxStartOfDay(now), planned: true };
}
function wxAlertState() {
  const now = wxNow(), ed = wxAlertEdition(now);
  if (!ed || now < ed.startAt - WX_EARLY) return null;
  let end = ed.startAt + (ed.planned ? 15 * 6e4 : WX_MAX);
  if (!ed.planned && WX_AL.recs.length >= 7 && String(WX_AL.recsId || ed.id) === ed.id) {
    const sp = ed.fast ? { crown: 2e4, bet: 12e3, gap: 6e3 } : { crown: 6e4, bet: 4e4, gap: 15e3 };
    end = ed.startAt + sp.crown + 7 * sp.bet + 6 * sp.gap + WX_AL.recs.reduce((t, r) => t + (r.dur || 0), 0);
  }
  return now < end ? { ed, started: now >= ed.startAt, key: ed.id && ed.test ? ed.id : wxDay(ed.startAt) } : null;
}
function wxAlertStyle() {
  if (document.getElementById("wx-alert-css")) return;
  const st = document.createElement("style"); st.id = "wx-alert-css";
  st.textContent = ".wx-fab{position:fixed;right:12px;bottom:18px;z-index:800;border:1px solid var(--gold);background:linear-gradient(180deg,#5a2417,#2c100c);color:var(--gold-bright);border-radius:999px;padding:10px 16px;font-family:Cinzel,'Noto Sans TC',serif;font-size:14px;box-shadow:0 4px 18px rgba(0,0,0,.5);cursor:pointer}.wx-pop{position:fixed;left:0;right:0;top:0;bottom:0;z-index:2000;display:flex;align-items:center;justify-content:center;background:rgba(8,4,20,.72);padding:16px}.wx-pop-box{max-width:360px;width:100%;border:1px solid var(--gold);border-radius:16px;background:linear-gradient(180deg,#4a1d14,#1d0c0a);padding:20px 18px;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.6)}.wx-pop-box h3{margin:0 0 6px;font-family:Cinzel,'Noto Sans TC',serif;color:var(--gold-bright);font-size:20px}.wx-pop-box p{margin:6px 0 14px;font-size:13px;color:#d7bd94;line-height:1.6}.wx-pop-ic{font-size:44px;line-height:1.1}.wx-pop-btns{display:flex;gap:8px;justify-content:center}";
  document.head.appendChild(st);
}
function wxAlertClear(popToo) {
  const f = document.getElementById("wx-fab"); if (f) f.remove();
  const p = popToo && document.getElementById("wx-pop"); if (p) p.remove();
}
function wxAlertPopup(st) {
  if (WX_AL.seen[st.key] || document.getElementById("wx-pop") || document.getElementById("rh-pop") || document.getElementById("relic-hall")) return;
  const lk = "wx-cup-pop:" + zl.nickname + ":" + st.key;
  try { if (localStorage.getItem(lk)) { WX_AL.seen[st.key] = 1; return; } } catch (err) {}
  WX_AL.seen[st.key] = 1; try { localStorage.setItem(lk, "1"); } catch (err) {}
  wxAlertStyle();
  const el = document.createElement("div"); el.id = "wx-pop"; el.className = "wx-pop";
  el.innerHTML = `<div class="wx-pop-box"><div class="wx-pop-ic">🏯</div><h3>${dc("八派大會開始了！", "The Eight Sects Cup has begun!")}</h3><p>${dc("八派抽籤，七場決勝。你有 10,000 籌碼可以押冠軍和每一場（不扣金幣），淨贏排行前幾名拿神秘碎片。", "Eight sects, seven duels. Bet your 10,000 free chips (no coins spent) on the champion and each match; top net winners get Mystery Shards.")}</p><div class="wx-pop-btns"><button class="btn" id="wx-pop-go">${dc("進入大會", "Join")}</button><button class="btn secondary" id="wx-pop-x">${dc("稍後", "Later")}</button></div></div>`;
  document.body.appendChild(el);
  el.querySelector("#wx-pop-go").onclick = () => { el.remove(); wxOpen(true); };
  el.querySelector("#wx-pop-x").onclick = () => el.remove();
  el.onclick = ev => { if (ev.target === el) el.remove(); };
}
function wxAlertTick() {
  try {
    if (!zl.nickname || !zl.player || document.getElementById("wx-overlay") || !(mgOn("wulin") || ku())) return wxAlertClear(true);
    wxAlertFetch();
    const st = wxAlertState();
    if (!st) return wxAlertClear(true);
    wxAlertStyle();
    let f = document.getElementById("wx-fab");
    if (!f) { f = document.createElement("button"); f.id = "wx-fab"; f.className = "wx-fab"; f.onclick = () => wxOpen(true); document.body.appendChild(f); }
    const txt = st.started ? dc("🏯 八派大會進行中", "🏯 Eight Sects Cup live") : dc("🏯 八派大會即將開始", "🏯 Eight Sects Cup soon");
    if (f.textContent !== txt) f.textContent = txt;
    f.style.bottom = document.getElementById("relic-hall-fab") ? "70px" : "18px"; // 跟拍賣的浮動按鈕錯開
    if (st.started) wxAlertPopup(st);
  } catch (err) {}
}
setInterval(wxAlertTick, 5000);

/* ---------- GM 面板 ---------- */
function wxGmPanelHtml() {
  setTimeout(wxGmPaint, 400);
  return gmCollapsibleWrap(`<div class="panel">
    <h2>🏯 ${dc("八派大會設定（GM）", "Eight Sects Cup (GM)")}</h2>
    <p class="sub">${dc("每晚到了開場時間，第一個打開八派大會的玩家會自動開出當天那一屆。每人每屆固定 10,000 籌碼。決賽後依淨贏排行發神秘碎片（淨贏要大於 0 才有）。", "The first player to open the cup after the start time creates that day's edition. Everyone gets 10,000 chips per edition. Top net winners get Mystery Shards.")}</p>
    <div class="form-row"><label class="sub">${dc("每晚開場（大馬時間）", "Daily start (GMT+8)")}</label><input type="time" id="wx-time" value="22:00"></div>
    <div class="form-row"><label class="sub">${dc("第1／2／3名碎片", "Shards for 1st / 2nd / 3rd")}</label><input type="number" min="0" id="wx-pay-0" style="width:70px"><input type="number" min="0" id="wx-pay-1" style="width:70px"><input type="number" min="0" id="wx-pay-2" style="width:70px"></div>
    <div class="form-row"><button class="btn small" onclick="wxGmSave()">${dc("儲存設定", "Save")}</button></div>
    <p class="sub">${dc("立即開一屆：10 秒後開場，不必等到晚上。快速測試場的倒數較短、不發獎。新開的場次會取代正在進行的那一屆。改碎片數只影響之後新開的場次。", "Start now: opens in 10 seconds. The quick test has short countdowns and no rewards. A new edition replaces the one in progress.")}</p>
    <div class="form-row"><button class="btn small secondary" onclick="wxGmStart(true)">${dc("開快速測試場（不發獎）", "Quick test (no rewards)")}</button><button class="btn small" onclick="wxGmStart(false)">${dc("立即開正式場（發獎）", "Start real edition now")}</button></div>
  </div>`, true);
}
async function wxGmPaint() {
  try {
    const c = await wxConfig(), t = document.getElementById("wx-time");
    if (!t) return;
    t.value = c.time;
    [0, 1, 2].forEach(k => { const el = document.getElementById("wx-pay-" + k); if (el) el.value = c.pay[k] || 0; });
  } catch (err) {}
}
function wxGmForm() {
  return { time: document.getElementById("wx-time").value || "22:00", pay: [0, 1, 2].map(k => Math.max(0, Math.floor(Number(document.getElementById("wx-pay-" + k).value) || 0))) };
}
async function wxGmSave() {
  if (!ku()) return;
  try { await a.set(WX_CFG_KEY, JSON.stringify(wxGmForm())); ac(dc("已儲存 ✦", "Saved ✦")); } catch (err) { ac(dc("儲存失敗", "Save failed")); }
}
async function wxGmStart(test) {
  if (!ku()) return;
  if (!confirm(test ? dc("要開一場快速測試嗎？", "Start a quick test?") : dc("要現在開一屆正式場嗎？決賽後會發神秘碎片。", "Start a real edition now? Shards are paid after the final."))) return;
  const id = "t" + Date.now();
  try {
    await a.set("bpcup:test", JSON.stringify({ id, seed: crypto.getRandomValues(new Uint32Array(1))[0], startAt: wxNow() + 1e4, test: true, fast: !!test, pay: test ? [] : wxGmForm().pay }));
    WX_AL.testAt = 0; WX_AL.edAt = 0;
    ac(dc("已開場，通知稍後會跳出來", "Started. The notice will pop up shortly"));
  } catch (err) { ac(dc("開場失敗", "Failed to start")); }
}
