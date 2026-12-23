import { evaluate, setFiles, sleep, waitFor, typeLines, click, send } from '../cdp.js';
import { PAGE_ZONE, dateLike, pageWall } from '../../../src/when.mjs';
import { igFind, igUrl, IG_AMPM, IG_CREATE, IG_CREATE_MENU, IG_DATE_BTN, IG_TIME } from '../../../src/instagram-web.mjs';

// Instagram 网页版：创建 → 帖子（新版没有这一步）→ 选视频 → 比例「原版」→ 封面 → 配文 → （定时）→ 你点「分享」。
// 网页上传的视频一律按 Reels 发；前端上限 20 分钟、1GB（PolarisCreationConstants）。
// 界面中英文都认：L(中文, English)
const L = (...t) => t;
const DLG = `[...document.querySelectorAll('[role=dialog]')]`;
const dlgText = `${DLG}.map(d=>d.innerText).join('\\n')`;
// 文字等于其中之一的最后一个可见元素；xmax 限定横坐标（「帖子」在侧栏菜单和主页统计里都有）
const anyText = (texts, xmax = 1e5) => `(()=>{const want=${JSON.stringify(texts)};const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let n;const h=[];
  while((n=w.nextNode())) if(want.includes(n.nodeValue.trim())){const e=n.parentElement,r=e.getBoundingClientRect();if(r.width&&r.x<${xmax})h.push(e)}return h.at(-1)||null})()`;
const svg = (...labels) => `(${JSON.stringify(labels)}.map(l=>[...document.querySelectorAll('svg[aria-label="'+l+'"]')].filter(e=>e.getClientRects().length).at(-1)).find(Boolean)||null)`;
const CROP = svg('选择“裁剪”', 'Select crop', 'Select Crop');
const CAPTION = `document.querySelector('[role=dialog] [contenteditable=true]')`;

async function realClick(T, expr, what) {
  if (!await click(T, expr)) throw new Error(`找不到「${what}」`);
  await sleep(700);
}

// IG 网页 bug（2026-11-15 发现）：长视频上传前先查续传位置，PolarisInstajax 已把返回解析成对象，
// 上传代码又 JSON.parse(String(e)).offset → "[object Object]" 解析失败，界面只说「无法分享帖子」。
// 只在代码里确实还有这句时打补丁：把这个接口的返回转回 JSON 字符串。补丁随页面存在，刷新就没了。
const PATCH = `(async()=>{
  let m; try { m = require('PolarisInstajax'); } catch { return 'no-module'; }
  if (m.__maitianPatched) return 'already';
  const urls = performance.getEntriesByType('resource').map(e => e.name).filter(u => /\\.js(\\?|$)/.test(u));
  let buggy = false;
  for (const u of urls) { try { const t = await (await fetch(u, { cache: 'force-cache' })).text(); if (t.includes('rupload_igvideo/') && /JSON\\.parse\\(String\\(\\w\\)\\)\\.offset/.test(t)) { buggy = true; break; } } catch {} }
  if (!buggy) return 'fixed';
  const get = m.get_UNTYPED;
  m.get_UNTYPED = function (url) { const p = get.apply(this, arguments); return String(url).includes('rupload_igvideo') ? p.then(r => (r && typeof r === 'object') ? JSON.stringify(r) : r) : p; };
  m.__maitianPatched = true;
  return 'patched';
})()`;

// 定时：「定时发布内容 / Schedule content」开关 → 日期（月历，按浏览器时区）→ 时、分两个输入框（浏览器是英文时 12 小时制，多一格 AM PM）。
// 打开开关后右上角「分享」会变成「预设发布时间 / Schedule」，仍由你来点。英文界面照网页自己的代码写的，没在真实页面试过（2026-12-23）
const SCHED_LABEL = anyText(L('定时发布内容', 'Schedule content', 'Schedule this post', 'Schedule post'));
const SWITCH = `(()=>{let c=${SCHED_LABEL};for(let i=0;i<4&&c;i++){c=c.parentElement;const b=c&&c.querySelector('input[role=switch],input[type=checkbox]');if(b)return b}return null})()`;
const HOURS = `document.querySelector('[role=dialog] input[aria-label=Hours]')`;
const MINUTES = `document.querySelector('[role=dialog] input[aria-label=Minutes]')`;
const CAL = `[...document.querySelectorAll('[role=dialog]')].find(d=>d.querySelector('[role=grid]'))`;

// 时、分（12 小时制还有上下午）是 role=spinbutton：值在 aria-valuenow，不认 insertText，要逐个按键
async function typeKeys(T, expr, keys) {
  await realClick(T, expr, '时间');
  for (const k of keys) {
    const vk = k.toUpperCase().charCodeAt(0), base = { key: k, code: (/\d/.test(k) ? 'Digit' : 'Key') + k.toUpperCase(), windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await send(T, 'Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: k });
    await send(T, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(120);
  }
  await sleep(300);
}

async function schedule(ctx) {
  const T = ctx.tabId, s = pageWall(ctx.scheduleAt, await evaluate(ctx.tabId, PAGE_ZONE), ctx.timezone);
  const on = await evaluate(T, `(()=>{const b=${SWITCH};return b?b.checked:null})()`);
  if (on === null) { ctx.fail('找不到「定时发布内容」开关，请手动设置定时'); return; }
  if (!on) await realClick(T, SWITCH, '定时发布内容');
  if (!await waitFor(T, `!!${HOURS}`, 8000)) { ctx.fail('打开定时后没出现时间输入框，请手动设置'); return; }

  // 日期：打开月历，翻到目标月份，点那一天（月历里前后会带上个月、下个月的几天，从本月 1 号开始找）
  await realClick(T, IG_DATE_BTN, '日期');
  if (!await waitFor(T, `!!${CAL}`, 5000)) { ctx.fail('日历没打开，请手动选日期'); return; }
  const want = [`${s.y}年${s.m}月`, dateLike('January 1, 2026', { ...s, d: 1 }).replace(' 1,', '')];   // 「December 2026」
  for (let i = 0; i < 13; i++) {
    const head = await evaluate(T, `(${CAL}.innerText.match(/\\d{4}年\\d{1,2}月|[A-Z][a-z]+ \\d{4}/)||[''])[0]`);
    if (want.includes(head)) break;
    await realClick(T, `document.querySelector('button[aria-label="Next month"], button[aria-label="下个月"]')`, '下个月');
  }
  const DAY = `(()=>{const c=[...${CAL}.querySelectorAll('[role=gridcell]')];const s=c.findIndex(e=>e.innerText.trim()==='1');return c.slice(s).find(e=>e.innerText.trim()==='${s.d}'&&e.getAttribute('aria-disabled')!=='true')||null})()`;
  if (!await click(T, DAY)) { ctx.fail(`日历里点不了 ${s.m} 月 ${s.d} 日（可能超出可定时范围）`); return; }
  await sleep(800);

  const p2 = (n) => String(n).padStart(2, '0');
  // 12 小时制：小时不补 0（页面会把「01」接在原来的 1 后面当成 11），再在「AM PM」那格按 a 或 p
  const half = await evaluate(T, `!!${IG_AMPM}`);
  await typeKeys(T, HOURS, half ? String(s.hh % 12 || 12) : p2(s.hh));
  await typeKeys(T, MINUTES, p2(s.mm));
  if (half) await typeKeys(T, IG_AMPM, s.hh < 12 ? 'a' : 'p');
  await click(T, SCHED_LABEL);   // 让输入框失焦
  await sleep(600);

  const got = await evaluate(T, IG_TIME);
  if (got === `${s.y}-${s.m}-${s.d} ${s.hh}:${s.mm}`) ctx.log(`定时发布：${s.text}（右上角按钮已变成「预设发布时间 / Schedule」）`);
  else ctx.fail(`定时没设对：页面上是 ${got}，应为 ${s.text}`);
}

export default {
  id: 'instagram',
  name: 'Instagram',
  url: 'https://www.instagram.com/',
  ready: `!!${IG_CREATE}`,

  async fill(ctx) {
    const { tabId: T, p } = ctx;
    const menu = await evaluate(T, `!!${IG_CREATE_MENU}`);   // 新版图标叫「Post」，点了直接开窗口，没有菜单
    // 新版首页打开几秒后会弹「Turn on Notifications」盖住整页，鼠标点不到侧栏。开不开通知由你自己定，这里不替你选：换到不弹它的探索页再点（2026-12-23）
    if (!menu) {
      await evaluate(T, `(location.href='/explore/',1)`); await sleep(2000);
      if (!await waitFor(T, `location.pathname==='/explore/'&&!!${IG_CREATE}`, 30000)) throw new Error('探索页没打开，没法打开创建窗口');
      await sleep(1500);
    }
    await realClick(T, IG_CREATE, '创建');
    if (menu) {
      // 菜单有弹出动画：等「帖子」出现再停一下，否则坐标会落到下面的「广告」上（2026-11-15 误进了广告工具页）
      if (!await waitFor(T, `!!${anyText(L('帖子', 'Post'), 400)}`, 10000)) throw new Error('「新帖子」菜单没弹出来');
      await sleep(900);
      await realClick(T, anyText(L('帖子', 'Post'), 400), '帖子');
    }
    if (!await waitFor(T, `!!document.querySelector('[role=dialog] input[type=file][accept*=video]')`, 20000)) throw new Error('「创建新帖子」窗口没打开');
    await setFiles(T, `document.querySelector('[role=dialog] input[type=file][accept*=video]')`, [ctx.video]);
    if (!await waitFor(T, `!!${CROP}`, 120000, 1000)) {
      const msg = await evaluate(T, dlgText);
      throw new Error(`视频没进到裁剪页：${(msg || '').replace(/\n/g, ' / ').slice(0, 120)}`);
    }
    ctx.log('视频已选（网页上传的视频按 Reels 发）');
    await sleep(1500);
    // 第一次发视频会弹「视频帖现在会以 Reels 的形式分享」
    if (await evaluate(T, `/Reels 的形式分享|shared as reels|posts are now reels/i.test(${dlgText})`)) await realClick(T, anyText(L('确定', 'OK')), '确定');

    // 比例：原版（默认 1:1 会把横屏裁成方形）
    await realClick(T, CROP, '裁剪');
    await realClick(T, anyText(L('原版', 'Original')), '原版');
    await realClick(T, CROP, '裁剪');
    ctx.log('比例：原版（不裁）');

    await realClick(T, anyText(L('继续', 'Next')), '继续');
    if (!await waitFor(T, `/封面照片|Cover photo/i.test(${dlgText})`, 30000)) throw new Error('没进到编辑页（封面、修剪）');
    const cover = ctx.cover('ig') || ctx.cover('16x9') || ctx.cover('4x3');   // ig：中间放完整竖版封面的 16:9 图，主页网格裁成竖版也完整
    if (cover) {
      await setFiles(T, `document.querySelector('[role=dialog] input[type=file][accept="image/jpeg,image/png"]')`, [cover]);
      await sleep(3000);
      ctx.log(`封面：${cover.split('/').pop()}`);
    } else ctx.note('没有 16:9 封面，用的是视频里自动截的一帧');
    const sound = await evaluate(T, `(document.querySelector('[role=dialog] input[type=checkbox]')||{}).checked`);
    if (sound === false) ctx.fail('「打开声音」是关着的，发出去会没声音');

    await realClick(T, anyText(L('继续', 'Next')), '继续');
    if (!await waitFor(T, `!!${CAPTION}`, 30000)) throw new Error('没进到写配文这一步');
    await realClick(T, CAPTION, '配文框');
    await typeLines(T, p.caption);
    await sleep(800);
    // 结尾的 #话题 会弹联想框，点一下标题栏收起（按 Esc 会关掉整个窗口）
    await click(T, anyText(L('新 Reels', 'New reel', '创建新帖子', 'Create new post')));
    const got = await evaluate(T, `${CAPTION}.innerText`);
    const want = p.caption.replace(/\n+/g, '\n').trim(), have = (got || '').replace(/\n+/g, '\n').trim();
    if (have !== want) ctx.fail(`配文和素材不一致（页面 ${[...have].length} 字，应为 ${[...want].length} 字），请检查`);
    else ctx.log(`配文：${[...want].length} 字`);

    const patch = await evaluate(T, PATCH);
    if (patch === 'patched' || patch === 'already') ctx.log('已绕过 IG 网页长视频上传的 bug（不点就会「无法分享」）');
    else if (patch !== 'fixed') ctx.note(`没能检查 IG 上传 bug（${patch}），如果分享失败请告诉麦田`);

    if (ctx.schedule) await schedule(ctx);
    ctx.note(`点右上角「${ctx.schedule ? '预设发布时间' : '分享'}」后视频才开始上传，十几分钟的视频要传几分钟到二十多分钟，传完前别关这个页面`);
  },

  // 发布后回传链接：左侧栏头像 → 自己主页的 Reels 列表，逐条打开最近几条，配文第一行对上的就是这一期。
  // 定时中的 Reels 不在主页列表里，会返回「未找到」；列表没读到会报错，不当成没有
  links: {
    url: 'https://www.instagram.com/',
    ready: `!!${IG_CREATE}`,
    async collect(T, p) {
      const code = await igFind((e) => evaluate(T, e), sleep, p.caption);
      return code ? { status: '已发布', url: igUrl(code) } : null;
    },
  },
};
