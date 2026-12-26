/* ===== 省流量：大宗資料改成「只抓有變的部分」（搭配 00-egress-saver.js） ===== */

/* ---------- 只下載有變動的列 ---------- */
async function kvPaged(query){
  const size=1000;let all=[],off=0;
  for(;;){
    const r=await fetch(`${e}/rest/v1/kv_store?${query}`,{headers:{...n,Range:`${off}-${off+size-1}`},cache:"no-store"});
    if(!r.ok&&206!==r.status)throw new Error("kvPaged failed: "+r.status);
    const b=await r.json();all=all.concat(b);
    if(b.length<size)return all;
    off+=size;
  }
}
const kvStamps=prefix=>kvPaged(`key=like.${encodeURIComponent(prefix+"*")}&select=key,xmin&order=key.desc`);
async function kvRowsByKeys(keys){
  const out=[];
  for(let k=0;k<keys.length;k+=25){
    const list=keys.slice(k,k+25).map(x=>'"'+x.replace(/\\/g,"\\\\").replace(/"/g,'\\"')+'"').join(",");
    const r=await fetch(`${e}/rest/v1/kv_store?key=in.(${encodeURIComponent(list)})&select=key,value,xmin`,{headers:n,cache:"no-store"});
    if(!r.ok)throw new Error("kvRowsByKeys failed: "+r.status);
    out.push(...await r.json());
  }
  return out;
}
/* 整個前綴的內容：第一次全抓，之後同一頁面只補抓改過的列 */
const KV_DIFF={};
async function kvDiffRows(prefix){
  try{
    let c=KV_DIFF[prefix];
    if(!c){
      c=new Map;(await kvPaged(`key=like.${encodeURIComponent(prefix+"*")}&select=key,value,xmin&order=key.desc`)).forEach(r=>c.set(r.key,r));
      KV_DIFF[prefix]=c;
    }else{
      const st=await kvStamps(prefix),live=new Set(st.map(s=>s.key));
      const changed=st.filter(s=>!c.has(s.key)||String(c.get(s.key).xmin)!==String(s.xmin)).map(s=>s.key);
      (await kvRowsByKeys(changed)).forEach(r=>c.set(r.key,r));
      [...c.keys()].forEach(k=>{live.has(k)||c.delete(k)});
    }
    return[...c.values()].sort((x,y)=>x.key<y.key?1:-1).map(r=>({key:r.key,value:r.value}));
  }catch(err){return listAllValuesPaginated(prefix)}
}

/* ---------- 排行榜：只下載上次計算後有存檔過的玩家 ----------
   config:lb_base 存每位玩家的摘要與存檔版本號；重算時先比版本號，沒變的直接沿用摘要。 */
const LB_BASE_KEY="config:lb_base",LB_FIELDS=["nickname","coins","expeditionStreak","lbWeekKey","weeklyEpicCards","weeklySlotSpend","weeklyHarvests","weeklyAuctionVolume","weeklyAuctionTrades"];
const lbBestDie=function(e){if(!e||!e.dice)return null;let t=null,n=-1;return Object.values(e.dice).forEach(e=>{Array.isArray(e.faces)&&(e.faces=e.faces.map(e=>({...e,effect:Fo(e.effect)})));const{total:a}=function(e){if(!e||!Array.isArray(e.faces))return{total:0,breakdown:{}};const t=e.faces,i=$o[e.quality]||$o.common,o=(e.level||1)*wo,s=t.reduce((e,t)=>e+function(e){return e.effect&&bo[e.effect.tier]||0}(t),0),r=("legend"===e.quality?lg:"epic"===e.quality?co:lo)[0],l=Math.max(0,(e.baseAttack||0)-r)*ko,hpBaseMin=(hpLo[e.quality]||hpLo.common)[0],hpScore=Math.max(0,(e.baseHp||0)-hpBaseMin)*.2,gemScore=diceGemScore(e),c=t.filter(e=>e.effect).length,sameMax=diceSameNumberMax(t),u=t.some(e=>e.effect&&("rare"===e.effect.tier||"epic"===e.effect.tier));let m=0;return 6===c&&(m+=50),m+=SAME_NUMBER_BONUS[sameMax]||0,t.filter(e=>e.effect&&("rare"===e.effect.tier||"epic"===e.effect.tier)).length>=2?m+=150:u&&(m+=40),{total:Math.round(i+o+s+l+hpScore+gemScore+m),breakdown:{qualityScore:i,levelScore:o,facesScore:Math.round(s),baseAtkScore:Math.round(l),hpScore:Math.round(hpScore),gemScore:Math.round(gemScore),perfectBonus:m,effectFaceCount:c,sameNumberCount:sameMax}}}(e);a>n&&(n=a,t=e)}),t?{dice:t,score:n}:null};
async function lbPlayers(){
  try{
    const sig=JSON.stringify([1,lo,co,lg]);let base=null;
    try{const r=await a.get(LB_BASE_KEY);base=r&&JSON.parse(r.value)}catch(err){}
    if(!base||base.sig!==sig||!base.rows)base={sig,rows:{},best:{}};
    const st=await kvStamps("player:");
    if(!st.length)return Fd();
    const rows={},best=base.best||{},changed=[];
    st.forEach(s=>{const old=base.rows[s.key];old&&String(old[0])===String(s.xmin)?rows[s.key]=old:changed.push(s.key)});
    const take=r=>{
      let p;try{p=JSON.parse(r.value)}catch(err){return}
      if(!p||!p.nickname)return;
      const b=lbBestDie(p);
      rows[r.key]=[r.xmin,b?b.score:null,...LB_FIELDS.map(f=>null==p[f]?0:p[f])];
      b?best[r.key]=b.dice:delete best[r.key];
    };
    (changed.length>st.length*.6?await kvPaged(`key=like.${encodeURIComponent("player:*")}&select=key,value,xmin&order=key.desc`):await kvRowsByKeys(changed)).forEach(take);
    // 骰子榜只需要前幾名的骰子內容；手上沒有的才補抓
    const topKeys=()=>Object.keys(rows).filter(k=>null!=rows[k][1]).sort((x,y)=>rows[y][1]-rows[x][1]).slice(0,8);
    const miss=topKeys().filter(k=>!best[k]);
    miss.length&&(await kvRowsByKeys(miss)).forEach(take);
    const keep={};topKeys().forEach(k=>{best[k]&&(keep[k]=best[k])});
    changed.length&&a.set(LB_BASE_KEY,JSON.stringify({sig,rows,best:keep})).catch(()=>{});
    return st.map(s=>s.key).filter(k=>rows[k]).map(k=>{
      const r=rows[k],p={_best:null!=r[1]&&keep[k]?{score:r[1],dice:keep[k]}:null};
      LB_FIELDS.forEach((f,x)=>{p[f]=r[x+2]});
      return p;
    });
  }catch(err){console.warn("[lbPlayers] fallback",err);return Fd()}
}

/* ---------- 好友：只抓跟自己有關的好友關係（以前是全服整包） ---------- */
async function friendRowsOf(nick){
  const me=String(nick||"").trim().toLowerCase();
  if(!me||me.includes("\\"))return Gd();
  const [x,y]=await Promise.all([a.listValues("friendship:"+me+"_"),kvPaged(`key=like.${encodeURIComponent("friendship:*_"+me)}&select=key,value&order=key.desc`)]);
  const seen=new Set,out=[];
  x.concat(y).forEach(r=>{
    if(seen.has(r.key))return;seen.add(r.key);
    try{const v=JSON.parse(r.value);if(v&&v.a&&v.b&&(v.a.toLowerCase()===me||v.b.toLowerCase()===me))out.push({...v,_key:r.key})}catch(err){}
  });
  return out;
}

/* ---------- 聊天：chat:tail 只放最後 20 則，有新訊息時不必重抓 300 則 ---------- */
const CHAT_TAIL="chat:tail";let chatLocal=null;
async function chatSaveTail(list){try{await a.set(CHAT_TAIL,JSON.stringify(list.slice(-20)))}catch(err){}}
async function chatReadTail(){try{const r=await a.get(CHAT_TAIL),v=r&&JSON.parse(r.value);return Array.isArray(v)&&v.length?v:null}catch(err){return null}}
/* 算未讀紅點用：最後 20 則就夠（紅點最多顯示 9+）；尾巴不是最新的就退回整份 */
async function chatTail(meta){const t=await chatReadTail();return t&&(!meta||t[t.length-1].id===meta.lastId)?t:Ld()}
/* 聊天頁更新：手上的清單＋新訊息；筆數或最後一則對不上（刪除、裁切、漏太多則）就整份重抓 */
async function chatLoadNew(meta){
  if(meta&&chatLocal&&chatLocal.length){
    const t=await chatReadTail(),last=chatLocal[chatLocal.length-1].id,at=t?t.findIndex(m=>m.id===last):-1;
    if(at>=0){
      const merged=chatLocal.concat(t.slice(at+1));
      if(merged.length===meta.count&&merged[merged.length-1].id===meta.lastId){chatLocal=merged;return merged.slice()}
    }
  }
  return Ld();
}
