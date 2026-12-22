/* ===== NPC 商店：依萬物熔爐「當天」每枚分數做買賣（1 分 = 1 金幣） =====
   玩家賣給 NPC：熔爐當天分數 × 收購比例（預設 60%）
   玩家向 NPC 買：熔爐當天分數 × 出售比例（預設 150%）
   收購 < 出售，且差距大於熔爐浮動幅度，所以隔天低買高賣不會套利。 */
const NPC_SHOP_KEYS = AF_DONATE_KEYS.filter(k => "coin" !== k);
let npcShopCfg = { enabled: !0, sellPct: 60, buyPct: 150, dailyBuyCap: 9999, dailySellCap: 0, disabled: [] }, npcShopLoadedAt = 0;
function npcShopSettingsKey(){ return "config:npc_shop_settings"; }
async function npcShopLoadSettings(force){
  if (!force && Date.now() - npcShopLoadedAt < 6e4) return;
  try {
    const r = await a.get(npcShopSettingsKey());
    if (r) { const t = JSON.parse(r.value); npcShopCfg = { ...npcShopCfg, ...t }; }
  } catch (e) {}
  Array.isArray(npcShopCfg.disabled) || (npcShopCfg.disabled = []);
  npcShopLoadedAt = Date.now();
}
async function npcShopSaveSettings(){ await a.set(npcShopSettingsKey(), JSON.stringify(npcShopCfg)); npcShopLoadedAt = Date.now(); }
/* 玩家賣出單價（NPC 收購價） */
function npcSellPrice(key){ return Math.max(1, Math.floor(afEffScore(key) * npcShopCfg.sellPct / 100)); }
/* 玩家買入單價（NPC 出售價） */
function npcBuyPrice(key){ return Math.max(1, Math.ceil(afEffScore(key) * npcShopCfg.buyPct / 100)); }
function npcItemOn(key){ return NPC_SHOP_KEYS.includes(key) && !npcShopCfg.disabled.includes(key); }
function npcDaily(p){
  const d = afTodayDate();
  (!p.npcShop || p.npcShop.date !== d) && (p.npcShop = { date: d, bought: {}, sold: {} });
  p.npcShop.bought || (p.npcShop.bought = {}); p.npcShop.sold || (p.npcShop.sold = {});
  return p.npcShop;
}
function npcAddItem(p, key, delta){
  if ("feather" === key) p.feathers = (p.feathers || 0) + delta;
  else if (["herb", "ore", "lumber"].includes(key)) p.professionMaterials[key] = (p.professionMaterials[key] || 0) + delta;
  else p.professionItems[key] = (p.professionItems[key] || 0) + delta;
}
/* side: "sell"（玩家賣給 NPC）或 "buy"（玩家向 NPC 買） */
async function npcTrade(side, key, qty){
  await afLoadSettings(); await npcShopLoadSettings(!0);
  if (!npcShopCfg.enabled) return { error: "closed" };
  if (!npcItemOn(key)) return { error: "invalid" };
  qty = Math.max(1, Math.floor(qty || 0));
  const nick = zl.nickname; if (!nick) return { error: "login" };
  const unit = "sell" === side ? npcSellPrice(key) : npcBuyPrice(key), total = unit * qty;
  const cap = "sell" === side ? (npcShopCfg.dailySellCap || 0) : (npcShopCfg.dailyBuyCap || 0);
  let err = null;
  const updated = await Wl(nick, p => {
    le(p), kt(p);
    const d = npcDaily(p), book = "sell" === side ? d.sold : d.bought, done = book[key] || 0;
    if (cap > 0 && done + qty > cap) return void (err = "cap:" + Math.max(0, cap - done));
    if ("sell" === side) {
      if (afItemOwned(p, key) < qty) return void (err = "short");
      npcAddItem(p, key, -qty); p.coins = (p.coins || 0) + total;
    } else {
      if ((p.coins || 0) < total) return void (err = "coins");
      p.coins -= total; npcAddItem(p, key, qty);
    }
    book[key] = done + qty;
  });
  if (!updated) return { error: "retry" };
  if (err) return { error: err };
  zl.player = updated;
  return { ok: !0, unit, total };
}
function npcShopNavHtml(){
  return `<div class="tabs" style="margin:0 0 14px;"><div class="tab ${"job"===zl.profView?"active":""}" data-prof-view="job">🛠️ ${dc("職業","Profession")}</div><div class="tab ${"furnace"===zl.profView?"active":""}" data-prof-view="furnace">🔥 ${dc("萬物熔爐","Alchemy Furnace")}</div><div class="tab ${"npcshop"===zl.profView?"active":""}" data-prof-view="npcshop">🏪 ${dc("NPC 商店","NPC Shop")}</div></div>`;
}
afProfNavHtml = npcShopNavHtml;
function npcPctTag(key){
  const b = afScoreTable[key] || 0, e = afEffScore(key);
  if (!afFluctActive() || b <= 0 || e === b) return "";
  const up = e > b;
  return `<span style="color:${up?"#7ec98f":"var(--danger)"};"> ${up?"▲+":"▼"}${Math.round((e-b)/b*100)}%</span>`;
}
async function npcShopHtml(t){
  await afLoadSettings(); await npcShopLoadSettings();
  let html = `<div class="panel profession-banner-group"><div class="profession-banner-section"><h2>🏪 ${dc("NPC 商店","NPC Shop")}</h2>`;
  if (!npcShopCfg.enabled) return html + `<p class="sub">${dc("NPC 商店目前休息中，請稍後再來。","The NPC shop is closed for now. Please come back later.")}</p></div></div>`;
  const d = (t.npcShop && t.npcShop.date === afTodayDate()) ? t.npcShop : { bought: {}, sold: {} };
  html += `<p class="sub">${dc(`價格跟著萬物熔爐「當天」的每枚分數走（1 分 = 1 金幣），每天換日會變動。收購價為熔爐分數的 ${npcShopCfg.sellPct}%，出售價為 ${npcShopCfg.buyPct}%。`,`Prices follow today's Alchemy Furnace per-unit score (1 pt = 1 coin) and change daily. The shop buys at ${npcShopCfg.sellPct}% and sells at ${npcShopCfg.buyPct}% of the furnace score.`)}</p>`;
  const caps = [];
  npcShopCfg.dailyBuyCap > 0 && caps.push(dc(`每樣物品每天最多買 ${npcShopCfg.dailyBuyCap} 個`,`buy up to ${npcShopCfg.dailyBuyCap} of each item per day`));
  npcShopCfg.dailySellCap > 0 && caps.push(dc(`每樣物品每天最多賣 ${npcShopCfg.dailySellCap} 個`,`sell up to ${npcShopCfg.dailySellCap} of each item per day`));
  caps.length && (html += `<p class="sub" style="color:var(--gold-bright);">📌 ${caps.join(dc("，","; "))}</p>`);
  html += `<div class="farm-upgrade-line" style="color:var(--gold-bright);">💰 ${dc("你的金幣","Your coins")} ${(t.coins||0).toLocaleString()}</div></div>`;
  html += `<div class="profession-banner-section"><h2>${dc("今日牌價","Today's Prices")}</h2><div style="display:flex;flex-direction:column;gap:8px;">`;
  NPC_SHOP_KEYS.filter(npcItemOn).forEach(key => {
    const m = AF_ITEM_META[key], owned = afItemOwned(t, key), sp = npcSellPrice(key), bp = npcBuyPrice(key);
    const bLeft = npcShopCfg.dailyBuyCap > 0 ? Math.max(0, npcShopCfg.dailyBuyCap - (d.bought[key] || 0)) : null;
    const sLeft = npcShopCfg.dailySellCap > 0 ? Math.max(0, npcShopCfg.dailySellCap - (d.sold[key] || 0)) : null;
    const canBuy = (t.coins || 0) >= bp && (null === bLeft || bLeft > 0), canSell = owned > 0 && (null === sLeft || sLeft > 0);
    html += `<div class="farm-upgrade-box" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <div style="flex:1;min-width:160px;">${m.icon} ${dc(m.labelZh,m.labelEn)}${npcPctTag(key)}<br><span style="color:var(--muted);font-size:12px;">${dc("庫存","stock")} ${owned.toLocaleString()} · ${dc("收購","Sell")} <b style="color:#7ec98f;">${sp.toLocaleString()}</b> · ${dc("出售","Buy")} <b style="color:var(--gold-bright);">${bp.toLocaleString()}</b>${null!==bLeft?` · ${dc("今日可買","buy left")} ${bLeft}`:""}${null!==sLeft?` · ${dc("今日可賣","sell left")} ${sLeft}`:""}</span></div>
      <input type="number" min="1" value="1" id="npc-qty-${key}" style="width:70px;" />
      <button class="btn small secondary" data-npc-sell="${key}" ${canSell?"":"disabled"}>${dc("賣出","Sell")}</button>
      <button class="btn small" data-npc-buy="${key}" ${canBuy?"":"disabled"}>${dc("買入","Buy")}</button>
    </div>`;
  });
  return html + "</div></div></div>";
}
function wireNpcShop(e){
  const run = async (btn, side, key) => {
    let qty = parseInt((document.getElementById("npc-qty-" + key) || {}).value, 10); (!qty || qty < 1) && (qty = 1);
    const m = AF_ITEM_META[key], name = dc(m.labelZh, m.labelEn), unit = "sell" === side ? npcSellPrice(key) : npcBuyPrice(key), total = unit * qty;
    if (total >= 5e3 && !await ic("sell" === side ? dc(`確定以 ${total.toLocaleString()} 金幣賣出 ${name} ×${qty} 嗎？`,`Sell ${name} ×${qty} for ${total.toLocaleString()} coins?`) : dc(`確定花 ${total.toLocaleString()} 金幣買入 ${name} ×${qty} 嗎？`,`Buy ${name} ×${qty} for ${total.toLocaleString()} coins?`))) return;
    btn.disabled = !0;
    try {
      const res = await npcTrade(side, key, qty);
      if (res.error) {
        const c = String(res.error);
        const msg = c.startsWith("cap:") ? dc(`超過今日上限，還可以${"sell"===side?"賣":"買"} ${c.slice(4)} 個`,`Over today's limit, ${c.slice(4)} left`)
          : ({ closed: dc("NPC 商店目前休息中","The NPC shop is closed"), invalid: dc("這項物品目前不能交易","This item can't be traded now"), login: dc("請先登入","Please log in first"), short: dc("庫存不足","Not enough stock"), coins: dc("金幣不足","Not enough coins"), retry: dc("請稍後再試","Please try again") }[c] || c);
        ac(msg);
      } else ac("sell" === side ? dc(`🏪 賣出 ${name} ×${qty}，獲得 💰${res.total.toLocaleString()}`,`🏪 Sold ${name} ×${qty} for 💰${res.total.toLocaleString()}`) : dc(`🏪 買入 ${name} ×${qty}，花費 💰${res.total.toLocaleString()}`,`🏪 Bought ${name} ×${qty} for 💰${res.total.toLocaleString()}`));
    } catch (err) { ac(dc("交易失敗，請稍後再試","Trade failed, please try again")); }
    zl.player && Bu();
  };
  e.querySelectorAll("[data-npc-sell]").forEach(b => { b.onclick = () => run(b, "sell", b.dataset.npcSell); });
  e.querySelectorAll("[data-npc-buy]").forEach(b => { b.onclick = () => run(b, "buy", b.dataset.npcBuy); });
}
async function npcGmPanelHtml(){
  await npcShopLoadSettings(!0); await afLoadSettings();
  const rows = NPC_SHOP_KEYS.map(k => { const m = AF_ITEM_META[k]; return `<label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;margin:2px 10px 2px 0;"><input type="checkbox" data-npc-item="${k}" ${npcShopCfg.disabled.includes(k)?"":"checked"} /> ${m.icon} ${dc(m.labelZh,m.labelEn)}</label>`; }).join("");
  return `<div class="panel"><h2>🏪 ${dc("NPC 商店控制","NPC Shop Control")}</h2>
    <p class="sub">${dc("價格 = 萬物熔爐當天每枚分數 × 比例。建議「出售比例 − 收購比例」大於熔爐浮動幅度的兩倍，避免隔天低買高賣套利。","Price = today's furnace score × rate. Keep (buy rate − sell rate) above twice the furnace fluctuation range to avoid day-to-day arbitrage.")}</p>
    <label style="display:flex;align-items:center;gap:6px;font-size:13px;margin-bottom:8px;"><input type="checkbox" id="npc-enabled" ${npcShopCfg.enabled?"checked":""} /> ${dc("開放 NPC 商店","Open the NPC shop")}</label>
    <div class="form-row">
      <div><label>${dc("收購比例 %（玩家賣）","Sell rate % (player sells)")}</label><input type="number" id="npc-sell-pct" value="${npcShopCfg.sellPct}" min="1" max="500" style="width:80px;" /></div>
      <div><label>${dc("出售比例 %（玩家買）","Buy rate % (player buys)")}</label><input type="number" id="npc-buy-pct" value="${npcShopCfg.buyPct}" min="1" max="1000" style="width:80px;" /></div>
      <div><label>${dc("每樣每日可買（0=無限）","Daily buy cap per item (0=∞)")}</label><input type="number" id="npc-buy-cap" value="${npcShopCfg.dailyBuyCap}" min="0" style="width:80px;" /></div>
      <div><label>${dc("每樣每日可賣（0=無限）","Daily sell cap per item (0=∞)")}</label><input type="number" id="npc-sell-cap" value="${npcShopCfg.dailySellCap}" min="0" style="width:80px;" /></div>
    </div>
    <div class="who" style="margin:8px 0 4px;">${dc("可交易的物品","Tradable items")}</div><div>${rows}</div>
    <button class="btn small" id="npc-save-btn" style="margin-top:10px;">💾 ${dc("儲存","Save")}</button></div>`;
}
function npcWireGmPanel(){
  const btn = document.getElementById("npc-save-btn"); if (!btn) return;
  btn.onclick = async () => {
    const num = (id, def) => { const v = parseInt((document.getElementById(id) || {}).value, 10); return isNaN(v) ? def : v; };
    npcShopCfg.enabled = !!(document.getElementById("npc-enabled") || {}).checked;
    npcShopCfg.sellPct = Math.max(1, num("npc-sell-pct", 60));
    npcShopCfg.buyPct = Math.max(1, num("npc-buy-pct", 150));
    npcShopCfg.dailyBuyCap = Math.max(0, num("npc-buy-cap", 9999));
    npcShopCfg.dailySellCap = Math.max(0, num("npc-sell-cap", 0));
    npcShopCfg.disabled = [...document.querySelectorAll("[data-npc-item]")].filter(x => !x.checked).map(x => x.dataset.npcItem);
    if (npcShopCfg.sellPct >= npcShopCfg.buyPct && !await ic(dc("收購比例大於或等於出售比例，玩家可以買了馬上賣出賺錢，確定要儲存嗎？","The sell rate is at or above the buy rate, so players can profit by buying and reselling. Save anyway?"))) return;
    btn.disabled = !0;
    try { await npcShopSaveSettings(); ac(dc("✅ NPC 商店設定已儲存","✅ NPC shop settings saved")); } catch (e) { ac(dc("儲存失敗","Save failed")); }
    btn.disabled = !1; Bu();
  };
}
/* 包住原本的職業頁 render，多一個 npcshop 分頁 */
const __npcOrigProfRender = _t;
_t = async function(e){
  if ("npcshop" !== zl.profView) return __npcOrigProfRender(e);
  if (window.__npcRenderBusy) return; window.__npcRenderBusy = !0;
  try {
    const t = zl.player; le(t), kt(t);
    const html = npcShopNavHtml() + await npcShopHtml(t);
    if ("npcshop" !== zl.profView || "profession" !== zl.tab) return;
    const act = document.activeElement;
    if (act && act.id && 0 === act.id.indexOf("npc-qty-")) return;
    if (!(e.__npcLastHtml === html && e.__npcLastNode && e.firstElementChild === e.__npcLastNode)) {
      e.innerHTML = html; e.__npcLastHtml = html; e.__npcLastNode = e.firstElementChild;
      wireProfNav(e); wireNpcShop(e);
    }
  } finally { window.__npcRenderBusy = !1; }
  typeof gmDockSync === "function" && gmDockSync(e, "npc", npcGmPanelHtml, npcWireGmPanel).catch(() => {});
};
