// 发布前查重、填写后回读、自动提交。每个函数都失败即停，不硬来。
import { evaluate, withTab, sleep, click } from './driver.mjs';
import { SITE } from './site.mjs';
import { timezone } from './timezone.mjs';
import { parseDate, PAGE_ZONE, pageWall } from './when.mjs';
import { igFind, igHead, igUrl, IG_USER, IG_SHARE, IG_SCHEDULE, IG_DONE, IG_FAIL } from './instagram-web.mjs';
import { ytList, ytSame, ytCheckSchedule, ytDraft, ytSettled, ytTimed, YT_SCHEDULE, YT_FORM, YT_BUTTONS, YT_MODALS, YT_SCHEDULE_BTN, YT_PUBLISH_BTN } from './youtube-studio.mjs';

const firstLine = (t) => t.split('\n')[0].trim();

// X 选择器：旧版页面有 data-testid；2026-12 改版后没有 data-testid，发帖框是弹窗里的 textarea（第 48 期）
const X_ME = `((document.querySelector('a[data-testid=AppTabBar_Profile_Link]')||document.querySelector('nav a[aria-label=Profile]')||{}).href||'')`;
const X_POST = (first) => `(()=>{const k=${JSON.stringify(first)};const a=[...document.querySelectorAll('article')].find(a=>((a.querySelector('[data-testid=tweetText]')||a.querySelector('[lang]')||{}).innerText||'').trim().startsWith(k));if(!a)return null;const t=a.querySelector('time');if(t&&t.parentElement.href)return t.parentElement.href;const l=[...a.querySelectorAll('a[href*="/status/"]')].find(l=>/\\/status\\/\\d+$/.test(l.getAttribute('href')));return l?l.href:null})()`;
const X_BOX = `(document.querySelector('[data-testid=tweetTextarea_0]')||document.querySelector('[role=dialog] textarea'))`;
const X_BTN = `(document.querySelector('[data-testid=tweetButton]')||[...document.querySelectorAll('[role=dialog] button')].filter(b=>!b.getAttribute('aria-label')&&/^(Post|Schedule)(\\s|$)/.test(b.innerText.trim())).pop())`;

// X：定时列表和个人主页里有没有这条
export async function xExisting(text) {
  const first = firstLine(text);
  const scheduled = await withTab('https://x.com/compose/post/unsent/scheduled', async (id) => {
    let t = '';
    for (let i = 0; i < 10 && !t; i++) { await sleep(3000); t = await evaluate(id, `(document.querySelector('[role=dialog]')||{innerText:''}).innerText`); }
    return { has: t.includes(first), when: (t.match(/Will send on[^\n]*/) || [''])[0] };
  }, { wait: 2000 });
  if (scheduled.has) return { state: 'scheduled', detail: scheduled.when };
  const posted = await withTab('https://x.com/home', async (id) => {
    const me = await evaluate(id, X_ME);
    if (!me) return null;
    await evaluate(id, `(location.href=${JSON.stringify(me)},1)`); await sleep(8000);
    return evaluate(id, X_POST(first));
  });
  return posted ? { state: 'published', detail: posted, url: posted } : null;
}

// X：视频处理完后核对文案和定时，点一次 Schedule，再去定时列表确认
export async function xSubmit(tabId, text, scheduleIso) {
  const BOX = X_BOX, BTN = X_BTN;
  for (let i = 0; i < 180; i++) {   // 最多等 30 分钟（视频处理）
    const s = await evaluate(tabId, `(()=>{const b=${BTN};return {box:!!${BOX},dlg:/compose\\/post/.test(location.href),ok:!!b&&b.getAttribute('aria-disabled')!=='true'&&!b.disabled}})()`).catch(() => null);
    if (s && (!s.box || !s.dlg)) return { ok: false, reason: 'X 发帖框不见了（页面被关或跳走），要重建' };
    if (s && s.ok) break;
    if (i === 179) return { ok: false, reason: 'X 视频处理超过 30 分钟，按钮一直不可点' };
    await sleep(10000);
  }
  const got = await evaluate(tabId, `(()=>{const b=${BOX};return b.value!=null?b.value:b.innerText})()`);
  if (got.replace(/\s+/g, '') !== text.replace(/\s+/g, '')) return { ok: false, reason: 'X 发帖框里的文案和 publish.json 不一致' };
  if (scheduleIso) {
    const d = new Date(scheduleIso), tz = { timeZone: pageWall(+d, await evaluate(tabId, PAGE_ZONE), timezone()).zone };   // X 按浏览器时区显示
    const day = new Intl.DateTimeFormat('en-US', { ...tz, month: 'short', day: 'numeric', year: 'numeric' }).format(d);
    const hm = new Intl.DateTimeFormat('en-US', { ...tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
    const sched = await evaluate(tabId, `(document.body.innerText.match(/Will send on[^\\n]*/)||[''])[0]`);
    if (!sched.includes(day) || !sched.includes(hm)) return { ok: false, reason: `X 定时不对：页面是「${sched || '没设'}」，应该是 ${day} ${hm}` };
    const label = await evaluate(tabId, `${BTN}.innerText.trim()`);
    if (!/(^|\s)Schedule$/.test(label)) return { ok: false, reason: `X 按钮是「${label}」不是 Schedule，没点` };
  }
  await evaluate(tabId, `${BTN}.click()`);
  await sleep(6000);
  const after = await xExisting(text);
  if (after) return { ok: true, ...after };
  return { ok: false, reason: 'X 点了提交，但定时列表和主页里都没找到这条，请人工看一眼（不要再点第二次）' };
}

// YouTube：Studio 列表里同标题的行（Videos 和 Shorts 都看），写成「已安排 Dec 25, 2026 https://youtu.be/…」。
// 状态统一成中文词，不管界面是中文还是英文；列表没读到返回 null
export async function ytRows(title) {
  return withTab('https://studio.youtube.com/', async (id) => {
    const rows = await ytList((e) => evaluate(id, e), sleep);
    return rows && ytSame(rows, title).map(r => [r.state, ((parseDate(r.date) || {}).y ? r.date : ''), r.url].filter(Boolean).join(' '));
  }, { wait: 5000 });
}

// YouTube：标题、上传完成、定时、查重都对得上时，点一次「预定」或「发布」。点之前先调 onClick 记下「点过了」，之后不管结果如何都不再点
export async function ytSubmit(tabId, title, scheduleIso, onClick) {
  const want = scheduleIso ? '预定 / Schedule' : '发布 / Publish', no = (m) => ({ ok: false, reason: `YouTube ${m}，没点` });
  const hit = (row, note) => ({ ok: true, state: ytTimed(row) ? 'scheduled' : 'published', detail: `${row.replace(/ https:\S+/, '')}${note}`, url: (row.match(/https:\S+/) || [])[0] });
  // 查重要另开页面，先做；表单最后读，读完马上点
  const rows = await ytRows(title).catch(() => null), listed = rows ? rows.join(' / ') || '没有这一条' : '没读到';
  const f = await evaluate(tabId, YT_FORM).catch(() => null);
  if (!f) {
    // 第 4 期（2026-11-13）：对话框关了但定时已经保存成「已排定时间」，先看 Studio 列表再下结论
    if (ytSettled(rows) && ytTimed(rows[0])) return hit(rows[0], '（上传对话框已关，Studio 列表核对）');
    return no(`上传对话框已经关了，Studio 里是「${listed}」；是草稿的话要点「编辑草稿」重新设定时`);
  }
  const [b = { text: '', off: true }] = f.buttons;
  if (f.buttons.length !== 1 || b.off || !(scheduleIso ? YT_SCHEDULE_BTN : YT_PUBLISH_BTN).test(b.text)) {
    // 第 48 期：按钮是「保存」但视频其实已经公开了。Studio 列表里确实已公开 / 已定时就记下来，不算失败
    if (ytSettled(rows)) return hit(rows[0], `（提交按钮是「${b.text}」，Studio 列表核对）`);
    return no(`提交按钮有 ${f.buttons.length} 个，是「${b.text}」${b.off ? '（点不了）' : ''}，不是唯一可点的「${want}」；Studio 里是「${listed}」`);
  }
  if (!rows) return no('Studio 列表没读到，不知道有没有重复');
  if (rows.length > 1 || rows.some(r => !ytDraft(r))) return no(`Studio 里已有：${listed}`);
  if (!f.done) return no('视频还没传完');
  if (!f.titles.some(t => t.replace(/\s+/g, '') === title.replace(/\s+/g, ''))) return no(`页面上的标题是「${f.titles[0] || '没读到'}」，和 publish.json 不一致`);
  if (f.modals.length) return no(`页面上开着弹窗「${f.modals.join('」「')}」`);
  if (scheduleIso) {
    const r = ytCheckSchedule(await evaluate(tabId, YT_SCHEDULE), Date.parse(scheduleIso), timezone());
    if (!r.ok) return no(r.msg);
  }
  onClick();
  await evaluate(tabId, `(${YT_BUTTONS}[0].click(), 1)`);
  await sleep(8000);
  const link = ((await evaluate(tabId, `document.body.innerText`).catch(() => '')).match(/https:\/\/youtu\.be\/[\w-]+/) || [''])[0];
  // Studio 列表刷新慢：点完常常还显示「待处理」（2026-11-15 麦田开源这期），每 30 秒查一次，最多 3 分钟
  let now = null;
  for (let i = 0; i < 7; i++) {
    if (i) await sleep(30000);
    now = await ytRows(title).catch(() => null);
    if (ytSettled(now) && ytTimed(now[0]) === !!scheduleIso) { const r = hit(now[0], ''); return { ...r, url: link || r.url }; }
    if (now && now.length > 1) break;   // 多了一条，别再等，交给人看
  }
  const asks = await evaluate(tabId, YT_MODALS).catch(() => []);
  return { ok: false, reason: `YouTube 点了「${want}」，但 Studio 里的状态没确认上（${now ? now.length + ' 条：' + now.join(' / ') : '列表没读到'}）${asks.length ? `；页面弹出「${asks.join('」「')}」，没有点它` : ''}。请到页面上看一眼，不要再点第二次` };
}

// 知识站：同标题课程数量和状态
export async function zszCourses(title) {
  if (!SITE || SITE.salesOnly) return [];
  return withTab(SITE.admin, (id) => evaluate(id, `fetch(${JSON.stringify(SITE.coursesApi)},{credentials:'include'}).then(r=>r.json()).then(d=>(d.courses||[]).filter(c=>c.title===${JSON.stringify(title)}).map(c=>({id:c._id,vis:c.visibilityStatus,seriesId:c.seriesId})))`));
}

// 抖音：真正识别成话题的个数
// 编辑器类名会变，整页找 data-mention 节点并去重（2026-11-12 第 37 期旧选择器读成 0/5，实际 5/5）
export const douyinTopics = (tabId) => evaluate(tabId, `[...new Set([...document.querySelectorAll('[data-mention]')].map(e=>e.innerText.trim()).filter(Boolean))]`);

// Instagram：定时内容页（/scheduled_content/，按周显示）里有没有这一期。从本周往后翻到定时所在那周
// 定时中的 Reels 不在主页列表里（2026-11-15 麦田开源这期发现），查重必须先看这里
// 有的账号没有网页定时，这一页写着「Sorry, this page isn't available.」（2026-12-23 见到）：登录着、连着两次都这么写，就是没有定时内容。
// 英文的周视图没在真实页面见过，「Weekly」「Next week」来自网页自带的语言包
export async function igScheduled(caption, scheduleIso) {
  const head = igHead(caption);
  const weeks = scheduleIso ? Math.max(0, Math.ceil((Date.parse(scheduleIso) - Date.now()) / (7 * 86400e3))) + 1 : 2;
  return withTab('https://www.instagram.com/scheduled_content/', async (id) => {
    let n = -1;
    for (let w = 0; w <= Math.min(weeks, 12); w++) {
      if (w) { if (!await click(id, `[...document.querySelectorAll('main [role=button],main button')].find(b=>(b.getAttribute('aria-label')||b.innerText).trim()==='下周'||/next week/i.test(b.getAttribute('aria-label')||''))`)) break; }
      for (let i = 0, gone = 0; i < 6; i++) {
        await sleep(2500);
        n = await evaluate(id, `(()=>{const m=document.querySelector('main');if(m&&/Sorry, this page isn.t available/.test(m.innerText)&&${IG_USER})return -2;if(!m||!/周视图|Week/.test(m.innerText))return -1;return m.innerText.split(${JSON.stringify(head)}).length-1})()`).catch(() => -1);
        if (n >= 0) break;
        gone = n === -2 ? gone + 1 : 0;
        if (gone >= 2) { if (scheduleIso) throw new Error('Instagram 这个账号打不开定时内容页，网页上定不了时'); return null; }
      }
      if (n < 0) throw new Error('Instagram 定时内容页没打开（没登录或页面改版）');
      if (n > 0) return { state: 'scheduled', detail: n > 1 ? `定时内容里有 ${n} 条同标题，可能发重了` : '定时内容里已有这一期', count: n };
    }
    return null;
  }, { wait: 6000 });
}

// Instagram：先看定时内容，再看自己主页 Reels 列表（逐条打开最近几条，配文第一行对得上就算）。没读到抛错，不当成没有
export async function igExisting(caption, scheduleIso) {
  const sch = await igScheduled(caption, scheduleIso);
  if (sch) return sch;
  const code = await withTab('https://www.instagram.com/', (id) => igFind((e) => evaluate(id, e), sleep, caption), { wait: 6000 });
  return code ? { state: 'published', detail: 'Instagram 上已有这一期', url: igUrl(code) } : null;
}

// Instagram：核对配文和定时，点一次「分享 / 预设发布时间」，等上传完。视频是点了之后才开始传的，十几分钟的要传十来分钟。
// 点之前先调 onClick 记下「点过了」，之后不管结果如何都不再点（IG 只会说「无法分享」，重试有发重的风险）。
// 不管窗口上写成了还是没成，都再去主页看一眼：在了就是发出去了
export async function igSubmit(tabId, caption, scheduleIso, onClick) {
  const DLG = `[...document.querySelectorAll('[role=dialog]')].map(d=>d.innerText).join('\\n')`;
  const BOX = `document.querySelector('[role=dialog] [contenteditable=true]')`;
  if (!await evaluate(tabId, `!!${BOX}`).catch(() => false)) return { ok: false, reason: 'Instagram 发帖窗口不见了（页面被关或刷新），要重新填' };
  const norm = (t) => String(t || '').replace(/\s+/g, '');
  if (norm(await evaluate(tabId, `${BOX}.innerText`)) !== norm(caption)) return { ok: false, reason: 'Instagram 配文和 publish.json 不一致' };
  const labels = scheduleIso ? IG_SCHEDULE : IG_SHARE, want = labels[0];
  if (scheduleIso) {
    const w = pageWall(Date.parse(scheduleIso), await evaluate(tabId, PAGE_ZONE), timezone()), exp = `${w.y}-${w.m}-${w.d} ${w.hh}:${w.mm}`;
    const got = await evaluate(tabId, `(()=>{const t=${DLG};const m=t.match(/(\\d{4})年(\\d{1,2})月(\\d{1,2})日/);const h=document.querySelector('[role=dialog] input[aria-label=Hours]'),mi=document.querySelector('[role=dialog] input[aria-label=Minutes]');return (m?[+m[1],+m[2],+m[3]].join('-'):'')+' '+(h?+h.getAttribute('aria-valuenow'):'')+':'+(mi?+mi.getAttribute('aria-valuenow'):'')})()`);
    if (got !== exp) return { ok: false, reason: `Instagram 定时不对：页面是 ${got}，应该是 ${exp}` };
  }
  const BTNS = `[...document.querySelectorAll('[role=dialog] div, [role=dialog] button')].filter(e=>e.childElementCount===0&&e.getClientRects().length&&${JSON.stringify(labels)}.includes(e.innerText.trim()))`, BTN = `${BTNS}.at(-1)`;
  if (!await evaluate(tabId, `!!(${BTN})`)) return { ok: false, reason: `Instagram 找不到「${want}」按钮，没点` };
  // 英文的「Share」太常见，要恰好一个；中文一直是取最后一个，不改
  const n = await evaluate(tabId, `${BTNS}.filter(e=>e.innerText.trim()===${JSON.stringify(labels[1])}).length`);
  if (n > 1) return { ok: false, reason: `Instagram 页面上有 ${n} 个「${labels[1]}」，分不清哪个是提交，没点` };
  onClick();
  await click(tabId, BTN);
  let said = '', done = false;
  for (let i = 0, blank = 0; i < 240 && !done && !said; i++) {   // 最多等 40 分钟
    await sleep(10000);
    const t = await evaluate(tabId, `(()=>{const b=${BOX},t=${DLG};return b?t.replace(b.innerText,''):t})()`).catch(() => '');   // 去掉配文，免得配文里的字被当成提示
    if (IG_FAIL.test(t)) said = `上传失败：${t.replace(/\n/g, ' ').slice(0, 120)}`;
    else if (IG_DONE.test(t)) done = true;
    else if (t.trim()) blank = 0;
    else if (++blank >= 3) said = '点了之后窗口不见了';
  }
  if (done && scheduleIso) return { ok: true, state: 'scheduled', detail: `已预设 ${scheduleIso.slice(0, 16).replace('T', ' ')}` };
  let e = null;   // 主页列表刷新可能慢：最多看 4 次
  for (let i = 0; i < 4 && !e; i++) { if (i) await sleep(20000); e = await igExisting(caption, scheduleIso).catch(() => null); }
  if (e) return { ok: true, state: e.state, detail: done ? '已分享' : `已在 Instagram 上看到（窗口上${said || '40 分钟没变化'}）`, url: e.url };
  if (done) return { ok: true, state: 'published', detail: '已分享，主页列表里还没看到' };
  return { ok: false, reason: `Instagram ${said || '点了之后 40 分钟还没传完'}，主页里也没看到这一期（没有重试，避免发重；请人工看一眼，不要再点第二次）` };
}

// Threads：左侧栏「个人主页」→ /@用户名，找第一行对得上的串文
const TH_PROFILE = `(()=>{const a=[...document.querySelectorAll('a[href^="/@"]')].find(a=>/个人主页|Profile/.test((a.getAttribute('aria-label')||'')+a.innerText)||a.getBoundingClientRect().x<120);return a?a.getAttribute('href').split('/').slice(0,2).join('/'):null})()`;
const thHead = (text) => [...firstLine(text)].slice(0, 30).join('');
const thFind = (head) => `(()=>{const head=${JSON.stringify(head)}.replace(/\\s+/g,'');
  for(const a of document.querySelectorAll('a[href*="/post/"]')){ if(!a.querySelector('time')) continue;
    let c=a; for(let i=0;i<10&&c;i++){ c=c.parentElement; if(c&&c.innerText&&c.innerText.replace(/\\s+/g,'').includes(head)) return a.getAttribute('href').split('?')[0]; if(c&&c.querySelectorAll('a[href*="/post/"] time').length>1) break; } }
  return null})()`;

export async function threadsExisting(text) {
  const head = thHead(text);
  return withTab('https://www.threads.com/', async (id) => {
    let me = null;
    for (let i = 0; i < 10 && !me; i++) { me = await evaluate(id, TH_PROFILE).catch(() => null); if (!me) await sleep(2000); }
    if (!me) throw new Error('Threads 没登录或页面没打开');
    await evaluate(id, `(location.href=${JSON.stringify(me)},1)`);
    for (let i = 0; i < 8; i++) {
      await sleep(2500);
      const h = await evaluate(id, thFind(head)).catch(() => null);
      if (h) return { state: 'published', detail: 'Threads 上已有这一条', url: `https://www.threads.com${h}` };
    }
    return null;
  }, { wait: 6000 });
}

// Threads：核对正文和视频，点一次「发布」，等发出来再去主页拿链接。有定时的不点（网页定时麦田不自动设）
export async function threadsSubmit(tabId, text, scheduleIso) {
  if (scheduleIso) return { ok: false, reason: 'Threads 这期有定时：请在发帖窗口「…」里手动设定时，再点发布' };
  const DLG = `[...document.querySelectorAll('div[role=dialog]')].filter(d=>d.querySelector('[contenteditable=true]')).at(-1)`;
  if (!await evaluate(tabId, `!!(${DLG})`).catch(() => false)) return { ok: false, reason: 'Threads 发帖窗口不见了（页面被关或刷新），要重新填' };
  const norm = (t) => String(t || '').replace(/\s+/g, '');
  if (norm(await evaluate(tabId, `(${DLG}).querySelector('[contenteditable=true]').innerText`)) !== norm(text)) return { ok: false, reason: 'Threads 正文和 publish.json 不一致' };
  if (!await evaluate(tabId, `!!(${DLG}).querySelector('video')`)) return { ok: false, reason: 'Threads 发帖窗口里没有视频' };
  const BTN = `[...(${DLG}).querySelectorAll('div[role=button],button')].filter(e=>e.getClientRects().length&&/^(发布|Post)$/.test(e.innerText.trim())).at(-1)`;
  if (!await evaluate(tabId, `!!(${BTN})&&(${BTN}).getAttribute('aria-disabled')!=='true'`)) return { ok: false, reason: 'Threads 找不到可点的「发布」按钮，没点' };
  await click(tabId, BTN);
  // 视频是点了之后才开始传：每 30 秒去主页找一次，最多 15 分钟。失败也不重试，避免发重
  for (let i = 0; i < 30; i++) {
    await sleep(30000);
    const err = await evaluate(tabId, `/无法发布|发布失败|出错了|couldn.t post|went wrong/i.test(document.body.innerText)`).catch(() => false);
    if (err) return { ok: false, reason: 'Threads 页面提示发布失败（没有重试，避免发重；请人工看一眼）' };
    const e = await threadsExisting(text).catch(() => null);
    if (e) return { ok: true, state: 'published', detail: '已发布', url: e.url };
  }
  return { ok: false, reason: 'Threads 点了发布 15 分钟还没在主页看到，请人工看一眼（不要再点第二次）' };
}
