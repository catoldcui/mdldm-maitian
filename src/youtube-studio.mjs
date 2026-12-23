// YouTube Studio 页面读法：作品列表、状态词、定时面板。中文和英文界面都认。
// 引擎的 youtube 适配器和中控的查重、核对、数据采集共用；这里不碰浏览器，页面表达式交给调用方去执行。
//
// 真实页面核对情况（2026-12-23，英文界面，太平洋时区）：
//   已核对：两个列表标签页的地址、ytcp-video-row 及各格的 class、空列表的 .no-content、「Public」「Published」「Draft」三个词；
//          草稿行没有视频链接、日期格是空的；定时面板（日期、时间、时区标签「… (GMT-0800)」）和提交按钮「Schedule」。
//   未核对：Scheduled / Private / Unlisted 行的实际文字（要真的提交过才有）。
import { pickZone, checkWall } from './when.mjs';

// 竖版短片在单独的 Shorts 标签页，不在 Videos 里：两个都要看
export const YT_TABS = ['upload', 'short'];

// 状态词只看「公开范围」和「日期」两格，不看整行：英文标题里出现 Public、Draft 不能算数。
// 顺序有讲究：「不公开」里含「公开」，草稿和处理中要先于其他状态。
const STATES = [
  ['草稿', /草稿|\bdraft\b/i],
  ['待处理', /待处理|处理中|正在上传|\b(pending|processing|uploading)\b/i],
  ['已安排', /已安排|已排定|安排时间|预定|定时|首播|\b(scheduled|premieres?)\b/i],
  ['不公开', /不公开|\bunlisted\b/i],
  ['私享', /私享|私人|\bprivate\b/i],
  ['公开', /公开|\bpublic\b/i],
];
// 认不出的一律「状态未知」，由调用方停下来给人看
export function ytState({ vis = '', date = '' } = {}) {
  const hit = (t) => (STATES.find(([, re]) => re.test(t)) || [])[0];
  const v = hit(vis);
  // 「私享 + 日期格写着已安排」是定时发布；其他情况以公开范围那格为准
  return (v === '私享' || !v) && hit(date) === '已安排' ? '已安排' : v || '状态未知';
}

const VISIBLE = `(e=>!!e&&e.getClientRects().length>0)`;
// 列表现在的样子：null = 还没读到；where 是当前标签页（页面会改写地址时用来发现没有这个标签页）
export const YT_LIST = `(()=>{
  if(window.__mtOld) return null;
  const rows=[...document.querySelectorAll('ytcp-video-row')], empty=[...document.querySelectorAll('.no-content')].some(${VISIBLE});
  if(!rows.length&&!empty) return null;
  const cell=(r,c)=>((r.querySelector('.tablecell-'+c)||{}).innerText||'').replace(/\\s+/g,' ').trim();
  return {where:(location.pathname.match(/\\/videos\\/(\\w+)/)||[])[1]||'', rows:rows.map(r=>({
    title:((r.querySelector('#video-title')||{}).innerText||'').replace(/\\s+/g,' ').trim(),
    id:(((r.querySelector('a[href*="/video/"]')||{}).href||'').match(/\\/video\\/([^/?]+)/)||[])[1]||'',
    vis:cell(r,'visibility'), date:cell(r,'date'), views:cell(r,'views'), comments:cell(r,'comments'), likes:cell(r,'likes')}))};
})()`;

// 读两个标签页的全部行。任何一页没读到就返回 null：没读到不等于没有重复。
// run(expr) 在页面里执行表达式，sleep(ms) 等待；页面要已经在 studio.youtube.com 上
export async function ytList(run, sleep, { tries = 24, gap = 2500 } = {}) {
  let base = null;
  for (let i = 0; i < tries && !base; i++) { base = await run(`(location.href.match(/^https:\\/\\/studio\\.youtube\\.com\\/channel\\/[^/?#]+/)||[])[0]||''`).catch(() => ''); if (!base) await sleep(gap); }
  if (!base) return null;
  const out = [];
  for (const tab of YT_TABS) {
    // 先在旧页面上做个记号，跳转后记号消失，才不会把上一个标签页的行当成这一页的
    await run(`(window.__mtOld=1, location.href=${JSON.stringify(`${base}/videos/${tab}`)}, 1)`);
    let got = null, empties = 0;
    for (let i = 0; i < tries && !got; i++) {
      await sleep(gap);
      const s = await run(YT_LIST).catch(() => null);
      if (!s) { empties = 0; continue; }
      if (s.rows.length) got = s;
      else if (++empties >= 2) got = s;   // 「没有内容」连续看到两次才算真的空，避免抓到加载中途
    }
    if (!got) return null;
    if (got.where && got.where !== tab) continue;   // 频道没有这个标签页，被带回了别的标签页
    out.push(...got.rows);
  }
  return out;
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
export const ytSame = (rows, title) => rows.filter(r => norm(r.title) === norm(title)).map(r => ({ ...r, state: ytState(r), url: r.id ? `https://youtu.be/${r.id}` : '' }));

// ---------- 定时面板 ----------
const TIME_INPUT = `document.querySelector('ytcp-visibility-scheduler input, ytcp-datetime-picker input')`;
export const YT_TIME_INPUT = TIME_INPUT;
export const YT_SCHEDULE = `(()=>{const a=document.querySelector('#datepicker-trigger'),i=${TIME_INPUT};
  const tz=[...document.querySelectorAll('ytcp-visibility-scheduler *')].filter(e=>e.childElementCount===0&&/GMT|UTC/.test(e.textContent)).map(e=>e.textContent.trim())[0]||'';
  return {date:a?a.innerText.trim():'', clock:i?i.value:'', label:tz, pageZone:Intl.DateTimeFormat().resolvedOptions().timeZone||''}})()`;

// 页面读回来的定时和计划是不是同一个时间点。s 是 YT_SCHEDULE 的结果
export function ytCheckSchedule(s, at, timezone, now) {
  const z = pickZone({ label: s.label, pageZone: s.pageZone, fallback: timezone, at, now });
  if (z.error) return { ok: false, msg: z.error };
  return { ...checkWall(s.date, s.clock, z.zone, at), zone: z.zone };
}

// 最后一步的提交按钮
export const YT_SCHEDULE_BTN = /^(预定|安排时间|schedule)$/i;
export const YT_PUBLISH_BTN = /^(发布|publish)$/i;
