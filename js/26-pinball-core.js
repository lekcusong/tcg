/* ===== 🎯 命運彈珠台：規則、獎勵池、每週消費榜、週結算 =====
   這支檔案一開頁就載入（週結算和信箱通知要用）；畫面、動畫、美術在 27-minigame-pinball.js（延後載入）。

   獎勵池：本週全服彈珠台消費總額 × 1%（從系統回收的部分撥出，玩家不用另外多付）＋上週沒發完的結轉。
   消費榜：每週一 00:00（GMT+8）換週；第 1／2／3 名分獎勵池的 50%／30%／20%，沒人的名次與尾數結轉下週。

   資料放哪裡：
   - 玩家存檔 player.pinball.weeks[週] ＝ 本週消費（跟扣金幣同一次寫入，是唯一正本）
   - pinball_spend:{週}:{暱稱}  ＝ 排行榜用的副本（只會往大寫，重寫幾次都不會多算；漏寫下次會補）
   - pinball_state              ＝ 還沒結算的週、結轉金額、結算紀錄（含每一筆獎金發了沒）
   結算＝一次 CAS 把「名次＋獎金＋結轉」整包寫進 pinball_state，之後才發獎；沒發成功的會一直重試，
   玩家存檔的 pinball.paid[週] 保證同一週不會領兩次。 */
const PB_SLOTS = [{ m: 4, t: 4 }, { m: 1.2, t: 3 }, { m: .6, t: 2 }, { m: .5, t: 1 }, { m: .6, t: 2 }, { m: 1.2, t: 3 }, { m: 4, t: 4 }];
const PB_BETS = [1e3, 1e4, 1e5, 1e6, 1e7, 1e8];   // PB_BETS[i]＝第 i 級投注額；彈珠台累計消費達 PB_BETS[i] 就解鎖
const PB_ROWS = 6, PB_MAX_COMBO = 5;
const PB_POOL_RATE = 0.01, PB_SHARES = [50, 30, 20];
const PB_TASKS = [
  { id: "balls", zh: "投出 10 顆球", en: "Drop 10 balls", g: 10, r: 3000 },
  { id: "spent", zh: "累計投注 50,000", en: "Bet 50,000 in total", g: 5e4, r: 8000 },
  { id: "hi", zh: "落入 ×1.2 以上 3 次", en: "Land ×1.2 or better 3 times", g: 3, r: 5000 },
  { id: "lucky", zh: "撞到幸運釘 5 次", en: "Hit lucky pegs 5 times", g: 5, r: 5000 },
  { id: "combo", zh: "達成 3 連擊", en: "Reach a 3 combo", g: 3, r: 10000 },
  { id: "crown", zh: "中皇冠大獎 1 次", en: "Hit the crown jackpot once", g: 1, r: 20000 }
];
const PB_STATE_KEY = "pinball_state", PB_CFG_KEY = "config:pinball";
const PB_GRACE_MS = 3 * 60000;     // 換週後等 3 分鐘才結算，讓週日最後幾局的紀錄寫完
const PB_HISTORY_KEEP = 12;
const PB_DAY = 864e5, PB_TZ = 288e5;

/* ---- 時間：用網站伺服器的時間校正，避免有人手機時間調快就提早結算 ---- */
let pbOffset = 0, pbTimeOk = false, pbTimeAt = 0;
async function pbSyncTime() {
  if (pbTimeOk && Date.now() - pbTimeAt < 6 * 36e5) return true;
  try {
    const t0 = Date.now(), r = await fetch("index.html?_pbt=" + t0, { method: "HEAD", cache: "no-store" });
    const d = Date.parse(r.headers.get("date") || "");
    if (!r.ok || !isFinite(d)) return pbTimeOk;
    const age = Math.max(0, Number(r.headers.get("age")) || 0) * 1000;
    const off = d + age - (t0 + Date.now()) / 2;
    pbOffset = Math.abs(off) < 5000 ? 0 : off;   // Date 標頭只到秒，小誤差不校正
    pbTimeOk = true; pbTimeAt = Date.now();
  } catch (e) { /* 校時失敗：下次再試；沒校到時間之前不做結算 */ }
  return pbTimeOk;
}
function pbNow() { return Date.now() + pbOffset; }
function pbYmd(ms) { return new Date(ms).toISOString().slice(0, 10); }
function pbDayKey(ts) { return pbYmd((ts == null ? pbNow() : ts) + PB_TZ); }
function pbWeekKey(ts) {   // 該週週一的日期（GMT+8）
  const d = new Date((ts == null ? pbNow() : ts) + PB_TZ);
  return pbYmd(d.getTime() - ((d.getUTCDay() + 6) % 7) * PB_DAY);
}
function pbNextWeek(wk) { return pbYmd(Date.parse(wk + "T00:00:00Z") + 7 * PB_DAY); }
function pbWeekEndMs(wk) { return Date.parse(wk + "T00:00:00Z") + 7 * PB_DAY - PB_TZ; }

/* ---- 玩家存檔裡的彈珠台資料 ---- */
function pbData(p) {
  const isObj = x => x && "object" == typeof x && !Array.isArray(x);
  isObj(p.pinball) || (p.pinball = {});
  const d = p.pinball;
  d.spent > 0 || (d.spent = 0);
  d.plays > 0 || (d.plays = 0);
  isObj(d.weeks) || (d.weeks = {});
  isObj(d.paid) || (d.paid = {});
  isObj(d.tasks) || (d.tasks = { day: "", p: {}, c: {} });
  return d;
}
function pbPrune(map, keep) { const ks = Object.keys(map).sort(); while (ks.length > keep) delete map[ks.shift()]; }
function pbRollDay(d) {
  const day = pbDayKey();
  if (d.tasks.day !== day) d.tasks = { day, p: {}, c: {} };
  d.tasks.p || (d.tasks.p = {}); d.tasks.c || (d.tasks.c = {});
  return d.tasks;
}
function pbLevel(spent) { let l = 0; PB_BETS.forEach((b, i) => { if (i && spent >= b) l = i; }); return l; }

/* ---- 開一局（純運算）：先把落點、幸運釘、每顆球的獎金全部算好，再一次寫入存檔 ---- */
function pbRoll(bet, n, comboStart, rnd) {
  rnd = rnd || Math.random;
  const lucky = [];
  while (lucky.length < 2) {
    const i = 1 + Math.floor(rnd() * 4), k = i + "," + Math.floor(rnd() * (i + 1));
    lucky.includes(k) || lucky.push(k);
  }
  let combo = comboStart || 0, total = 0;
  const balls = [];
  for (let b = 0; b < n; b++) {
    const bits = [], hits = [];
    let j = 0;
    for (let i = 0; i < PB_ROWS; i++) {
      if (lucky.includes(i + "," + j)) hits.push(i + "," + j);
      const bit = rnd() < .5 ? 0 : 1;
      bits.push(bit); j += bit;
    }
    const s = PB_SLOTS[j], amt = Math.round(bet * s.m * (1 + combo * .1)), bonus = Math.round(bet * .1);
    combo = s.t >= 3 ? Math.min(combo + 1, PB_MAX_COMBO) : 0;
    total += amt + bonus * hits.length;
    balls.push({ bits, slot: j, amt, bonus, hits, combo });
  }
  return { bet, n, cost: bet * n, lucky, balls, total, combo };
}
function pbTaskProgress(d, round) {
  const t = pbRollDay(d);
  const add = (id, v, isMax) => {
    const g = PB_TASKS.find(x => x.id === id).g, cur = t.p[id] || 0;
    v > 0 && (t.p[id] = Math.min(g, isMax ? Math.max(cur, v) : cur + v));
  };
  round.balls.forEach(b => {
    const s = PB_SLOTS[b.slot];
    add("balls", 1); add("spent", round.bet); add("hi", s.m >= 1.2 ? 1 : 0);
    add("lucky", b.hits.length); add("combo", b.combo, !0); add("crown", 4 === s.t ? 1 : 0);
  });
}

/* ---- 結算狀態 ---- */
function pbParseState(raw) {
  let s = null;
  try { s = raw ? JSON.parse(raw) : null; } catch (e) { throw new Error("pinball_state 內容損壞"); }
  if (!s || !s.cursor) s = { v: 1, cursor: pbWeekKey(), carry: 0, history: [] };
  Array.isArray(s.history) || (s.history = []);
  s.carry > 0 || (s.carry = 0);
  return s;
}
async function pbReadState() {
  const r = await a.get(PB_STATE_KEY);
  if (r) return pbParseState(r.value);
  await pbSyncTime();
  return pbParseState(await Vl(PB_STATE_KEY, raw => JSON.stringify(pbParseState(raw)), ""));
}
async function pbUpdateState(fn) {
  return pbParseState(await Vl(PB_STATE_KEY, raw => { const s = pbParseState(raw); fn(s); return JSON.stringify(s); }, ""));
}

/* ---- 排行榜 ---- */
const pbSpendPrefix = wk => `pinball_spend:${wk}:`;
function pbIsGmNick(nick) { return String(nick || "").toLowerCase() === wu.toLowerCase(); }
async function pbStandings(wk) {
  const prefix = pbSpendPrefix(wk), rows = await listAllValuesPaginated(prefix), by = new Map();
  (rows || []).forEach(row => {
    if (0 !== String(row.key).indexOf(prefix)) return;
    let d = null; try { d = JSON.parse(row.value); } catch (e) { return; }
    const id = row.key.slice(prefix.length);
    if (d && d.spent > 0 && !pbIsGmNick(id)) by.set(id, { nick: d.nick || id, spent: d.spent, at: d.at || 0 });
  });
  return [...by.values()].sort((x, y) => y.spent - x.spent || x.at - y.at || (x.nick < y.nick ? -1 : 1));
}
function pbPoolOf(list, carry) { return Math.floor(list.reduce((s, x) => s + x.spent, 0) * PB_POOL_RATE) + (carry || 0); }
function pbPrizes(pool) { return PB_SHARES.map(p => Math.floor(pool * p / 100)); }

// 把玩家存檔裡的本週消費抄到排行榜（只會往大寫）。GM 帳號不進榜、不計入獎勵池。
async function pbMirrorSpend(nick, wk, spent) {
  if (pbIsGmNick(nick) || !(spent > 0)) return true;
  for (let i = 0; i < 3; i++) {
    try {
      await Vl(pbSpendPrefix(wk) + String(nick).toLowerCase(), raw => {
        let cur = null; try { cur = raw ? JSON.parse(raw) : null; } catch (e) { cur = null; }
        return cur && cur.spent >= spent ? JSON.stringify(cur) : JSON.stringify({ nick, spent, at: pbNow() });
      }, "");
      return true;
    } catch (e) { await new Promise(r => setTimeout(r, 400 * (i + 1))); }
  }
  return false;
}

/* ---- 週結算 ---- */
async function pbSettleDue() {
  let s = await pbReadState();
  if (!await pbSyncTime()) return s;
  for (let guard = 0; guard < 60 && s.cursor < pbWeekKey() && pbNow() >= pbWeekEndMs(s.cursor) + PB_GRACE_MS; guard++) {
    const wk = s.cursor, list = await pbStandings(wk);   // 讀榜失敗會直接丟錯：這時什麼都還沒寫，下次重來
    s = await pbUpdateState(st => {
      if (st.cursor !== wk) return;                      // 別人已經結算過這一週
      const total = list.reduce((x, y) => x + y.spent, 0), carryIn = st.carry, pool = pbPoolOf(list, carryIn), prizes = pbPrizes(pool);
      const awards = list.slice(0, PB_SHARES.length).map((p, i) => ({ rank: i + 1, nick: p.nick, spent: p.spent, amount: prizes[i], paid: 0 }));
      st.carry = pool - awards.reduce((x, y) => x + y.amount, 0);
      st.history.unshift({ week: wk, total, players: list.length, carryIn, pool, carryOut: st.carry, awards, settledAt: pbNow() });
      st.history = st.history.filter((h, i) => i < PB_HISTORY_KEEP || h.awards.some(w => !w.paid && w.amount > 0));
      st.cursor = pbNextWeek(wk);
    });
  }
  return s;
}
function pbMailText(e) {
  const amt = fmtCoin(e.amount || 0);
  return dc(`🎯 命運彈珠台週消費榜第 ${e.rank} 名！（${e.week} 起的一週）獎勵池分得 ✦${amt} 金幣，已放入你的帳戶`,
    `🎯 Pinball weekly spending board: rank #${e.rank} (week of ${e.week}). ✦${amt} coins from the prize pool were added to your account`);
}
async function pbPayAward(week, w) {
  let justPaid = !1;
  const updated = await Wl(w.nick, p => {
    justPaid = !1;
    const d = pbData(p);
    if (d.paid[week]) return;
    d.paid[week] = pbNow(); pbPrune(d.paid, 20);
    p.coins = Math.max(0, (p.coins || 0) + w.amount); justPaid = !0;
  });
  if (!updated) return !1;   // 找不到這個玩家：保留未發狀態，GM 面板看得到
  await pbUpdateState(st => {
    const h = st.history.find(x => x.week === week), x = h && h.awards.find(y => y.rank === w.rank);
    x && !x.paid && (x.paid = pbNow());
  });
  const mine = String(w.nick).toLowerCase() === String(zl.nickname || "").toLowerCase();
  if (justPaid) {
    try { await wd(w.nick, "system", "pinball_week", { week, rank: w.rank, amount: w.amount }); } catch (e) { console.warn("[pinball] 信箱通知失敗", e); }
    if (mine) ac(pbMailText({ week, rank: w.rank, amount: w.amount }));
  }
  if (mine) { zl.player = updated; try { Au(); } catch (e) {} }
  return !0;
}
let pbSweepBusy = null;
function pbSweep() {
  if (pbSweepBusy) return pbSweepBusy;
  return (pbSweepBusy = (async () => {
    try {
      const s = await pbSettleDue();
      let paidAny = !1;
      for (const h of s.history.slice().reverse()) {
        for (const w of h.awards) {
          if (w.paid || !(w.amount > 0)) continue;
          try { paidAny = await pbPayAward(h.week, w) || paidAny; } catch (e) { console.error("[pinball] 發獎失敗，下次重試", h.week, w, e); }
        }
      }
      return paidAny ? await pbReadState() : s;
    } finally { pbSweepBusy = null; }
  })());
}
// 沒人打開彈珠台也要能結算：登入後約半分鐘跑一次，之後每 10 分鐘一次
(function () {
  let last = 0;
  setInterval(() => {
    if (!zl.nickname || !zl.player || "visible" !== document.visibilityState || Date.now() - last < 10 * 60000) return;
    last = Date.now();
    pbSweep().catch(e => console.warn("[pinball] sweep", e));
  }, 30000);
})();

/* ---- 下注與每日任務（寫存檔） ---- */
async function pbCommitRound(nick, round) {
  const state = await pbReadState();
  await pbSyncTime();
  let fail = "", weekKey = "", weekSpent = 0, lvBefore = 0, lvAfter = 0;
  const abort = r => { fail = r; throw new Error("pb-abort"); };
  let fresh = null;
  try {
    fresh = await Wl(nick, p => {
      const d = pbData(p);
      lvBefore = pbLevel(d.spent);
      PB_BETS.indexOf(round.bet) > lvBefore && abort("locked");
      (p.coins || 0) < round.cost && abort("coins");
      p.coins = p.coins - round.cost + round.total;
      d.spent += round.cost; d.plays += round.n; d.bet = round.bet; d.balls = round.n;
      const now = pbWeekKey();
      weekKey = now < state.cursor ? state.cursor : now;   // 已經結算掉的週不能再記帳
      weekSpent = d.weeks[weekKey] = (d.weeks[weekKey] || 0) + round.cost;
      pbPrune(d.weeks, 3);
      pbTaskProgress(d, round);
      lvAfter = pbLevel(d.spent);
    });
  } catch (e) {
    if (fail) return { ok: !1, reason: fail };
    throw e;
  }
  if (!fresh) return { ok: !1, reason: "player" };
  return { ok: !0, player: fresh, weekKey, weekSpent, lvBefore, lvAfter };
}
async function pbLoadCfg() {
  try { const r = await a.get(PB_CFG_KEY); const c = r ? JSON.parse(r.value) : {}; return { tasks: !(!c || !c.tasks) }; }
  catch (e) { return { tasks: !1 }; }
}
async function pbClaimTask(nick, id) {
  const task = PB_TASKS.find(x => x.id === id);
  if (!task || !(await pbLoadCfg()).tasks) return null;
  await pbSyncTime();
  let ok = !1;
  const fresh = await Wl(nick, p => {
    ok = !1;
    const t = pbRollDay(pbData(p));
    if (t.c[id] || (t.p[id] || 0) < task.g) return;
    t.c[id] = 1; p.coins = (p.coins || 0) + task.r; ok = !0;
  });
  return fresh ? { player: fresh, ok, reward: task.r } : null;
}
