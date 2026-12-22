'use strict';
/* 更新通告 —— 秘境集卡（做法跟雷克斯農場的 announce.js 一樣）。
   每次更新只要改下面這一份 ANNOUNCE：v 換成新的版本代號（一個新字串就會讓大家再看到一次），
   「新增／調整／修正」三塊內容各寫幾行，沒有的那塊就整個刪掉或留空陣列。
   玩家每個版本只會自動看到一次（按「知道了」後記在自己的瀏覽器），新通告會直接蓋掉舊的，不保留歷史。
   不想彈窗時：把 v 設成 ''。
   內文可以用 <b>粗體</b>；標題會自動跳脫。
   英文版是選填：沒寫 en 的話，英文介面也顯示中文。
   這個是「每個版本一次」的更新說明；原本 GM 面板的「📜 公告 / GM 留言」另外照舊，兩者互不影響。 */
const ANNOUNCE = {
  v: '2026-12-22',
  title: '🏪 NPC 商店說明與玩法調整',
  add: [
    '新增 <b>🏪 NPC 商店</b>：到「職業和熔爐」頁，點上方的 <b>NPC 商店</b> 分頁，就能直接跟 NPC 買賣，不用等其他玩家',
    '<b>可交易物品</b>：藥草、礦石、木料、藥水、飾品、武器、家具、羽毛',
    '<b>怎麼用</b>：在物品旁填數量，按「賣出」換金幣，或按「買入」用金幣購買；單筆 5,000 金幣以上會先跳出確認',
    '<b>價格</b>：以萬物熔爐當天的每個分數計算（1 分 = 1 金幣）。你賣給 NPC 拿 <b>60%</b>，向 NPC 買要付 <b>150%</b>。例如分數 100 的物品，賣出得 60、買入要 150',
    '<b>每日上限</b>：每樣物品每天最多買 9,999 個，賣出不限。熔爐開啟價格浮動時，牌價每天會變（▲ 漲、▼ 跌），交易前先看「今日牌價」'
  ],
  chg: [
    '玩家拍賣行已關閉，只保留 <b>古董拍賣</b>',
    '為了讓伺服器更穩定，下列玩法已下架：<b>命運彈珠台</b>、<b>月影塔羅舖</b>、<b>江湖倖存者</b>、<b>全服數字炸彈</b>',
    '大幅減少背景連線：畫面閒置 5 分鐘後會暫停自動更新，一動就恢復',
    '世界Boss、賽馬場、聊天室的更新頻率調整，畫面會稍微慢幾秒更新，屬正常現象'
  ],
  fix: [],
  en: {
    title: '🏪 NPC Shop guide & game changes',
    add: [
      'New <b>🏪 NPC Shop</b>: open the Profession & Furnace tab, then the <b>NPC Shop</b> sub-tab, to trade directly with an NPC',
      '<b>Items</b>: herbs, ore, lumber, potions, accessories, weapons, furniture and Feathers',
      '<b>How to</b>: enter a quantity, then press Sell for coins or Buy to spend them. Trades of 5,000 coins or more ask for confirmation',
      '<b>Prices</b>: based on the item’s Alchemy Furnace score today (1 pt = 1 coin). You get <b>60%</b> when selling and pay <b>150%</b> when buying, e.g. a 100-pt item sells for 60 and costs 150',
      '<b>Daily limit</b>: buy up to 9,999 of each item per day; selling is unlimited. When furnace price fluctuation is on, prices change daily (▲ up, ▼ down)'
    ],
    chg: [
      'The player auction house is closed; only the <b>Antique Auction</b> remains',
      'To keep the server stable, these games have been retired: <b>Fate Pinball</b>, <b>Moonshadow Tarot Shop</b>, <b>Jianghu Survivors</b>, <b>Bomb Map</b>',
      'Far fewer background requests: auto-refresh pauses after 5 minutes idle and resumes as soon as you interact',
      'World Boss, Star Race and chat refresh a few seconds less often — this is expected'
    ],
    fix: []
  }
};
const ANN_KEY = 'tcg_annc_seen';
let anEl = null, anOpen = false, anDone = false, anTimer = null;   // anDone：這次開啟頁面已經看過（就算瀏覽器存不了紀錄也不會重複彈）
const anSeen = () => { try { return localStorage.getItem(ANN_KEY) || ''; } catch (e) { return ''; } };
const anEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const anIsEn = () => { try { return localStorage.getItem('app-lang') === 'en'; } catch (e) { return false; } };
function anInjectCss() {
  if (document.getElementById('annc-css')) return;
  const s = document.createElement('style'); s.id = 'annc-css';
  s.textContent = '.an-card{max-width:420px;text-align:left;outline:none}' +
    '.an-card .an-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}' +
    '.an-card .an-h h2{margin:0;font-family:Cinzel,"Noto Sans TC",serif;font-size:18px;color:var(--gold-bright)}' +
    '.an-card .an-chip{font-family:"Space Mono",monospace;font-size:10px;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:2px 8px;white-space:nowrap}' +
    '.an-card .an-ver{margin:4px 0 10px;font-size:13px;line-height:1.5;color:var(--muted)}' +
    '.an-card .an-sec{margin:10px 0 0}' +
    '.an-card .an-t{display:block;font-size:13px;margin-bottom:4px}' +
    '.an-card .an-t.new{color:#6fcf8a}.an-card .an-t.chg{color:#8fd3ff}.an-card .an-t.fix{color:#ff9a7a}' +
    '.an-card ul{margin:0;padding-left:18px}' +
    '.an-card li{font-size:12.5px;line-height:1.6;margin:0 0 5px}' +
    '.an-card li b{color:var(--gold-bright)}';
  document.head.appendChild(s);
}
function anClose() {
  if (anEl) { anEl.remove(); anEl = null; }
  anOpen = false; anDone = true;
  document.removeEventListener('keydown', anKey);
  try { localStorage.setItem(ANN_KEY, ANNOUNCE.v); } catch (e) { /* 略過：下次登入會再看到一次 */ }
}
function anKey(ev) { if (ev.key === 'Escape') anClose(); }
function anShow() {
  anInjectCss();
  const en = anIsEn() && ANNOUNCE.en ? ANNOUNCE.en : null;
  const pick = k => (en && en[k] != null) ? en[k] : ANNOUNCE[k];
  const L = en
    ? { head: '📢 Update Notes', add: '✨ New', chg: '🔧 Changed', fix: '🐛 Fixed', ok: 'Got it' }
    : { head: '📢 更新通告', add: '✨ 新增', chg: '🔧 調整', fix: '🐛 修正', ok: '知道了' };
  const sec = (cls, name, arr) => arr && arr.length ? '<div class="an-sec"><b class="an-t ' + cls + '">' + name + '</b><ul>' + arr.map(t => '<li>' + t + '</li>').join('') + '</ul></div>' : '';
  anEl = document.createElement('div'); anEl.className = 'card-modal-overlay'; anEl.id = 'annc';
  const title = pick('title');
  anEl.innerHTML = '<div class="card-modal-box an-card" tabindex="-1"><div class="an-h"><h2>' + L.head + '</h2><span class="an-chip">' + anEsc(ANNOUNCE.v) + '</span></div>' +
    (title ? '<p class="an-ver">' + anEsc(title) + '</p>' : '') +
    sec('new', L.add, pick('add')) + sec('chg', L.chg, pick('chg')) + sec('fix', L.fix, pick('fix')) +
    '<button type="button" class="btn full" data-a="ok" style="margin-top:12px">' + L.ok + '</button></div>';
  document.body.appendChild(anEl);
  anOpen = true;
  document.addEventListener('keydown', anKey);
  anEl.addEventListener('click', e => { if (e.target === anEl || e.target.closest('button[data-a="ok"]')) anClose(); });
  const b = anEl.querySelector('button[data-a="ok"]'); if (b) b.focus();
}
// 其他彈窗（每日彈窗、GM 公告、卡片放大、成就、檔案）開著時先等，等它們關掉再顯示
const AN_OTHERS = ['daily-popup-modal', 'announce-modal', 'card-modal', 'achievement-modal', 'profile-modal'];
const anBusy = () => AN_OTHERS.some(id => { const el = document.getElementById(id); return !!(el && el.style.display && el.style.display !== 'none'); });
function anTick() {
  if (anOpen || anDone || !ANNOUNCE.v) return;
  if (anSeen() === ANNOUNCE.v) { clearInterval(anTimer); anTimer = null; return; }   // 這個版本看過了，不用再檢查
  let logged = false;
  try { logged = !!(typeof zl !== 'undefined' && zl && zl.player); } catch (e) { logged = false; }
  if (!logged || document.hidden || anBusy()) return;   // 要登入進遊戲、頁面在前景、沒有其他彈窗
  anShow();
}
anTimer = setInterval(anTick, 1500);
