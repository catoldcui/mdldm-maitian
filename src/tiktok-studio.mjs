// TikTok Studio 页面读法：作品列表和定时面板。引擎的 tiktok 适配器和中控的查重、数据采集共用；这里不碰浏览器。
//
// 选择器优先用 data-tt / data-e2e，和界面语言无关。来源与核对情况（2026-12-22）：
//   真实页面核对过（英文界面）：作品列表的行、标题链接、时间标签、数字列；主页的 Followers；新版定时面板（2026-12-23）。
//   只在 TikTok 公开的前端脚本里读到、没在真实页面见过：定时行、空列表、旧版定时面板。
//   真实页面上的图标都没带 data-tt，所以定时行多半认不到闹钟图标，靠「时间在将来」来认。
import { pickZone, checkWall, instants, wallTime, parseClock, parseDate, parseOffset } from './when.mjs';

const TT = (s) => `[data-tt="components_${s}"]`;
// null = 还没读到。只看得到第一屏的作品（列表是滚动加载的）
export const TT_LIST = `(()=>{
  const txt=(e)=>((e&&e.innerText)||'').replace(/\\s+/g,' ').trim();
  const rows=[...document.querySelectorAll('${TT('RowLayout_FlexRow')}')].filter(r=>r.querySelector('[data-tt^="components_PostInfoCell_"]'));
  if(!rows.length) return document.querySelector('[data-tt^="components_NoVideos_"]')?{rows:[],zone:''}:null;
  return {zone:Intl.DateTimeFormat().resolvedOptions().timeZone||'', rows:rows.map(r=>{const a=r.querySelector('${TT('PostInfoCell_a')}'), n=[...r.querySelectorAll('${TT('ItemRow_TUXText')}')].map(txt);
    return {caption:txt(a), url:a?a.href:'', label:[...r.querySelectorAll('${TT('PublishStageLabel_TUXText')}')].map(txt).filter(Boolean).pop()||'',
      alarm:!!r.querySelector('${TT('PublishStageLabel_IconAlarm')}'), privacy:txt(r.querySelector('${TT('PrivacyCell_TUXButton')}')), views:n[0]||'', likes:n[1]||'', comments:n[2]||''}})};
})()`;

// 列表里的时间标签：「Dec 25, 6:00 PM」「12月25日 18:00」，多半不写年份；定时的可能带 GMT 偏移。读不出返回 null。
// 没写年份的取最近的一次，最多到 31 天以后（TikTok 最远定 30 天）：12 月看到的 Jan 5 是明年的定时，1 月看到的 Dec 29 是去年发的。
// shortcut: 将近一年前发的会当成下个月的定时；只在同一段文案隔了一年还查时才碰得到，到时候再读详情页
export function ttTime(label, zone, now = Date.now()) {
  const c = parseClock(label); if (!c) return null;
  const off = parseOffset(label), at = (d) => !d ? null : off === null ? instants({ ...d, ...c }, zone)[0] ?? null : Date.UTC(d.y, d.m - 1, d.d, c.hh, c.mm) - off * 60000;
  const full = parseDate(label); if (full) return at(full);
  const zh = label.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/), en = label.match(/\b([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2})\b/), y0 = wallTime(now, zone).y;
  return [y0 + 1, y0, y0 - 1].map(y => at(zh ? { y, m: +zh[1], d: +zh[2] } : en ? parseDate(`${en[1]} ${en[2]}, ${y}`) : null)).find(t => t !== null && t <= now + 31 * 86400e3) ?? null;
}

// 文案对得上的作品。列表里显示的是整段文案；只比前 80 个字，空白和零宽字符不算
const norm = (s) => String(s || '').replace(/[\s\u200b\ufeff]+/g, '').slice(0, 80);
export function ttSame(list, caption, now = Date.now()) {
  if (!list) return null;
  return list.rows.filter(r => norm(r.caption) && norm(r.caption) === norm(caption)).map(r => {
    const at = ttTime(r.label, list.zone, now);
    // 有时间且在将来、或带闹钟图标的是定时；有过去时间的是已发布；没有时间的是「审核中」「处理中」这类提示
    const state = r.alarm || (at && at > now) ? '已安排' : at ? '已发布' : '处理中';
    return { ...r, at, state, url: r.url.replace(/\?.*$/, '') };
  });
}

// 列表是虚拟滚动的，只渲染看得见的那几行：定时的一多，早定的就不在第一屏（2026-12-23 真实页面）。往下挪半屏多一点，挪动了返回 true
export const TT_SCROLL = `(()=>{let moved=false; for(const b of [document.scrollingElement, ...document.querySelectorAll('div')]) {
  if(!b || b.scrollHeight<=b.clientHeight+50 || (b!==document.scrollingElement && !/(auto|scroll)/.test(getComputedStyle(b).overflowY))) continue;
  const y=b.scrollTop; b.scrollTop=y+Math.max(200, b.clientHeight*0.6); if(b.scrollTop>y) moved=true; } return moved})()`;

// 边滚边读，把整个列表拼起来。到底了再看几次（下一页是滚到底才去取的）。
// 相邻两屏会重叠：同一个链接按单屏里出现过的最多次数算，不重复累加，也不把同屏的两条并掉
async function ttRest(run, sleep, first) {
  const key = (r) => r.url.replace(/\?.*$/, '') || `${r.caption}|${r.label}`, seen = new Map();
  const add = (rows) => {
    let grew = false;
    for (const [k, same] of Map.groupBy(rows, key)) if (same.length > (seen.get(k)?.length || 0)) { seen.set(k, same); grew = true; }
    return grew;
  };
  add(first.rows);
  for (let i = 0, still = 0; i < 200 && still < 12; i++) {
    const moved = await run(TT_SCROLL).catch(() => false) === true;
    await sleep(900);
    still = add((await run(TT_LIST).catch(() => null))?.rows || []) ? 0 : still + (moved ? 1 : 4);
  }
  return { ...first, rows: [...seen.values()].flat() };
}

// 打开着的作品列表页 → 列表；一直没读到返回 null。「没有作品」连续看到两次才算真的空
export async function ttList(run, sleep, { tries = 20, gap = 2500 } = {}) {
  for (let i = 0, empties = 0; i < tries; i++) {
    const s = await run(TT_LIST).catch(() => null);
    if (s && s.rows.length) return ttRest(run, sleep, s);
    if (s && ++empties >= 2) return s;
    if (!s) empties = 0;
    await sleep(gap);
  }
  return null;
}

// ---------- 定时面板：新版是两个下拉（日期、时间）加时区；旧版是两个只读输入框（时间、日期），按浏览器时区 ----------
export const TT_SCHEDULE = `(()=>{const b=document.querySelector('.scheduled-picker'), pageZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'';
  if(!b) return {kind:'',date:'',clock:'',label:'',pageZone};
  const txt=(e)=>((e&&(e.value||e.innerText))||'').replace(/\\s+/g,' ').trim(), n=[...b.querySelectorAll('.schedule-picker')], v=[...b.querySelectorAll('input')].map(txt);
  if(n.length>=2) return {kind:'new',date:txt(n[0]),clock:txt(n[1]),label:txt(b.querySelector('.timezone-select input'))||txt(b.querySelector('.timezone-select')),pageZone};
  return {kind:v.length>=2?'old':'',date:v.find(x=>/\\d{4}-\\d/.test(x))||'',clock:v.find(x=>/^\\d{1,2}:\\d{2}/.test(x))||'',label:'',pageZone};})()`;

export const ttZone = (s, at, timezone, now) => pickZone({ label: s.label, pageZone: s.pageZone, fallback: timezone, at, now });
export function ttCheckSchedule(s, at, timezone, now) {
  const z = ttZone(s, at, timezone, now);
  return z.error ? { ok: false, msg: z.error } : { ...checkWall(s.date, s.clock, z.zone, at), zone: z.zone };
}

// ---------- 上传页：适配器填写和中控提交共用 ----------
export const TT_BOX = `document.querySelector('[data-e2e=caption_container] [contenteditable=true]')`;
export const TT_STATUS = `document.querySelector('[data-e2e=upload_status_container]')`;
export const TT_DONE = `(()=>{const s=${TT_STATUS}; if(!s) return false; if(s.querySelector('.info-status.fail')) throw new Error('TikTok 显示上传失败'); return !!s.querySelector('.info-status.success')})()`;
// 只数真正的弹窗：新功能提示气泡的 role 也是 dialog，不算
export const TT_MODALS = `[...document.querySelectorAll('.TUXModal[role=dialog], .common-modal[role=dialog]')].filter(e=>e.getClientRects().length)`;
export const TT_TITLE = `(e=>e.innerText.trim().split('\\n')[0].trim())`;
// 提交按钮：data-e2e 和几个「点不了」的标记在真实页面上读过（2026-12-23）；三种语言的字来自 TikTok 公开语言包的 Post / post_schedule_button
export const TT_BUTTONS = `[...document.querySelectorAll('[data-e2e=post_video_button]')].filter(e=>e.getClientRects().length)`;
export const TT_POST_BTN = /^(Post|发布|發佈)$/, TT_SCHEDULE_BTN = /^(Schedule|预约发布|排程)$/;
// 版权、内容检查的状态。按 class 认，和界面语言无关（2026-12-23 真实页面）：每项一组 .status-result，只有当前状态那个看得见
export const TT_CHECKS = `(()=>{const r=[...document.querySelectorAll('.status-result')].filter(e=>e.getClientRects().length), is=(e,k)=>new RegExp('status-('+k+')\\\\b').test(e.className);
  return {busy:r.some(e=>is(e,'checking')), bad:r.filter(e=>is(e,'warn|error')).map(e=>e.innerText.replace(/\\\\s+/g,' ').trim().slice(0,120))}})()`;
export const TT_FORM = `(()=>{const b=${TT_BOX}; return {caption:b?b.innerText:null, done:${TT_DONE}, checks:${TT_CHECKS}, picker:!!document.querySelector('.scheduled-picker'), modals:${TT_MODALS}.map(${TT_TITLE}),
  buttons:${TT_BUTTONS}.map(e=>({text:e.innerText.trim(), off:!!e.disabled||['aria-disabled','data-disabled','data-loading'].some(a=>e.getAttribute(a)==='true')}))}})()`;

// 内容披露：发布素材里怎么写 → 要勾哪几项
export const TT_DISCLOSE = { your_brand: /自己|自有|your[\s_-]?brand/i, branded_content: /付费|合作|赞助|branded[\s_-]?content/i };
export const ttDisclosure = (s) => Object.keys(TT_DISCLOSE).filter(k => TT_DISCLOSE[k].test(String(s || '')));
