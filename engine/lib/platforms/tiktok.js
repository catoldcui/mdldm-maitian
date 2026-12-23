import { evaluate, setFiles, sleep, waitFor, insertText, pressKey, click, send } from '../cdp.js';
import { wallTime } from '../../../src/when.mjs';
import { TT_SCHEDULE, ttZone, ttCheckSchedule, ttList, ttSame } from '../../../src/tiktok-studio.mjs';

// TikTok Studio 网页上传：选视频 → 文案 →（定时）→（内容披露）→ 停下，由你点 Post / Schedule。这里没有任何自动点发布的代码。
// data-e2e 和 class 来自 TikTok 公开的前端脚本（2026-12-22）。
// 真实页面核对过（2026-12-23，英文界面）：上传框、文案框、上传完成状态、定时单选、第一次用定时的说明弹窗。
// 还没核对：替你点 Allow、定时面板里的日期和时间、话题联想列表、内容披露打开后的两个选项。
const BOX = `document.querySelector('[data-e2e=caption_container] [contenteditable=true]')`;
const STATUS = `document.querySelector('[data-e2e=upload_status_container]')`;
const RADIO = `document.querySelector('[data-e2e=schedule_container] input[name=postSchedule][value=schedule]')`;
const PANEL = `!!document.querySelector('.scheduled-picker')`;
// 第一次用定时，TikTok 会问能不能先把视频存到它那边。用户定了由代码同意，只认这一个弹窗：标题整句 → 同意按钮的字。
// 三种语言的原文来自 TikTok 公开的语言包 creator_center/i18n/2.0.0.2735 的 scheduler_confirm_title / _cta1（2026-12-23）
const CONSENT = {
  'Allow your video to be saved for scheduled posting?': 'Allow',
  '允许平台保存你的视频供预约发布之用？': '允许',
  '允許儲存您的影片供排程之用？': '允許',
};
// 只数真正的弹窗：新功能提示气泡的 role 也是 dialog，不算
const MODALS = `[...document.querySelectorAll('.TUXModal[role=dialog], .common-modal[role=dialog]')].filter(e=>e.getClientRects().length)`;
const TITLE = `(e=>e.innerText.trim().split('\\n')[0].trim())`;
// 可见弹窗只有一个、标题整句相等、同意按钮只有一个，三条都满足才给出按钮
const ALLOW = `(()=>{const d=${MODALS}, want=d.length===1&&${JSON.stringify(CONSENT)}[${TITLE}(d[0])], b=want?[...d[0].querySelectorAll('button, [role=button]')].filter(e=>e.getClientRects().length&&e.innerText.trim()===want):[]; return b.length===1?b[0]:null})()`;
const flat = (s) => String(s || '').replace(/[\s\u200b\ufeff]+/g, '');

async function key(T, k, code, extra = {}) {
  const base = { key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
  await send(T, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...extra });
  await send(T, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

// #话题 要从联想列表里选中，编辑器才当它是话题（2026-12-23 的前端脚本只把选中的写进提交内容，打完按空格不算）。
// 只点完全同名的那一项；选中后编辑器自己补一个空格，用它判断真的选上了
async function pickTag(T, tag) {
  const opt = `[...document.querySelectorAll('[role=option] .hash-tag-topic')].find(e=>e.getClientRects().length&&e.innerText.trim()===${JSON.stringify(tag)})`;
  if (!await waitFor(T, `!!${opt}`, 4000, 300) || !await click(T, opt)) return false;
  return !!await waitFor(T, `${BOX}.innerText.replace(/[\\u200b\\ufeff\\n]+/g,'').replace(/\\u00a0/g,' ').endsWith(${JSON.stringify(`${tag} `)})`, 2000, 200);
}
// 打一行字，返回没选上的话题
async function typeLine(T, line) {
  const plain = []; let picked = false;
  for (const [i, part] of line.split(/((?<!\S)#[\p{L}\p{N}_]+)/u).entries()) {
    const s = picked ? part.replace(/^ /, '') : part;
    if (!s) continue;
    await insertText(T, s);
    picked = i % 2 === 1 && await pickTag(T, s);
    if (i % 2 && !picked) plain.push(s);
  }
  // 以没选上的 #话题 或 @人 结尾时联想列表还开着，这时回车会选中别的联想项：先补一个空格把它收起来
  if (!picked && /[#@]\S*$/.test(line)) await insertText(T, ' ');
  return plain;
}

async function caption(ctx) {
  const { tabId: T, p } = ctx, plain = [];
  // 选完视频，TikTok 会把文件名填进文案框：先清空。编辑器自己管选区，要用真实的全选 + 退格
  for (let i = 0; i < 3 && flat(await evaluate(T, `${BOX}.innerText`)); i++) {
    await evaluate(T, `(${BOX}.focus(), 1)`); await sleep(200);
    await key(T, 'a', 65, { commands: ['selectAll'] }); await sleep(150);
    await key(T, 'Backspace', 8); await sleep(500);
  }
  await evaluate(T, `(${BOX}.focus(), 1)`);
  const lines = p.caption.split('\n');
  for (const [i, l] of lines.entries()) {
    if (l) plain.push(...await typeLine(T, l));
    await sleep(300);
    if (i < lines.length - 1) await pressKey(T, 'Enter');
  }
  await sleep(800);
  if (await captionOk(ctx)) ctx.log(`文案：${p.caption.length} 字`);
  if (plain.length) ctx.note(`TikTok 的联想列表里没选到这些话题，现在是普通文字，发出去可能不算话题：${plain.join(' ')}`);
  if (/@\S/.test(p.caption)) ctx.note('文案里的 @ 是普通文字，要真的提到对方，请在页面上重新输入并从列表里选');
}
async function captionOk(ctx) {
  const got = await evaluate(ctx.tabId, `(${BOX}||{innerText:''}).innerText`);
  if (flat(got) === flat(ctx.p.caption)) return true;
  ctx.fail(`文案和 publish.json 不一致，页面上是「${String(got).trim().slice(0, 60) || '空'}」，请检查`);
  return false;
}

// 点日历：从现在选中的月份翻到目标月份，再点那一天。选错了由后面的回读发现
async function pickDate(T, kind, from, w) {
  const open = kind === 'new' ? `document.querySelectorAll('.scheduled-picker .schedule-picker [role=combobox]')[0]` : `[...document.querySelectorAll('.scheduled-picker input')].find(i=>/\\d{4}-\\d/.test(i.value))`;
  const panel = `[...document.querySelectorAll('${kind === 'new' ? '.schedule-picker-panel' : '.calendar-wrapper'}')].filter(e=>e.getClientRects().length).at(-1)`;
  if (!await click(T, open) || !await waitFor(T, `!!${panel}`, 5000)) return false;
  await sleep(400);
  const months = (w.y - from.y) * 12 + w.m - from.m;
  const arrows = kind === 'new' ? `[...${panel}.querySelectorAll('button:not([data-outside])')]` : `[...${panel}.querySelectorAll('.arrow')]`;
  for (let i = 0; i < Math.abs(months); i++) { if (!await click(T, `${arrows}.at(${months > 0 ? -1 : 0})`)) return false; await sleep(500); }
  const days = kind === 'new' ? `button[data-outside="false"]` : `.days-wrapper .day.valid`;
  const hit = await click(T, `[...${panel}.querySelectorAll('${days}')].find(e=>e.innerText.trim()==='${w.d}')`);
  await sleep(500);
  return hit;
}
async function pickTime(T, kind, w) {
  const open = kind === 'new' ? `document.querySelectorAll('.scheduled-picker .schedule-picker [role=combobox]')[1]` : `[...document.querySelectorAll('.scheduled-picker input')].find(i=>/^\\d{1,2}:\\d{2}/.test(i.value))`;
  if (!await click(T, open)) return false;
  await sleep(700);
  if (kind === 'old') {
    const cell = (side, n) => `[...document.querySelectorAll('.tiktok-timepicker-time-picker-container .tiktok-timepicker-${side}')].find(e=>Number(e.innerText)===${n})`;
    const ok = await click(T, cell('left', w.hh)); await sleep(400);
    return ok && await click(T, cell('right', w.mm));
  }
  // 新版：时、分两列；12 小时制的界面多一列上午 / 下午（第一项是上午）
  const lists = `[...document.querySelectorAll('[role=listbox]')].filter(e=>e.getClientRects().length).slice(-3).filter(e=>e.querySelector('[role=option]'))`;
  const n = await evaluate(T, `${lists}.length`), h12 = n === 3;
  if (n < 2) return false;
  const opt = (i, v) => `[...${lists}[${i}].querySelectorAll('[role=option]')].find(e=>Number((e.innerText.match(/\\d+/)||[NaN])[0])===${v})`;
  let ok = await click(T, opt(0, h12 ? w.hh % 12 || 12 : w.hh)); await sleep(300);
  ok = await click(T, opt(1, w.mm)) && ok; await sleep(300);
  if (h12) ok = await click(T, `${lists}[2].querySelectorAll('[role=option]')[${w.hh >= 12 ? 1 : 0}]`) && ok;
  return ok;
}

async function schedule(ctx) {
  const T = ctx.tabId, at = ctx.scheduleAt, manual = '定时没有设好，请在页面上手动设置';
  if (!await waitFor(T, `!!${RADIO}`, 8000)) { ctx.fail(`找不到定时选项，${manual}`); return; }
  if (await evaluate(T, `${RADIO}.disabled`)) { ctx.fail(`定时选项点不了（可见范围是仅自己可见时不能定时），${manual}`); return; }
  await evaluate(T, `(${RADIO}.click(), 1)`);
  // 面板和弹窗一起等。同意的说明只点一次，点完面板没出来就停下，不再点
  let allowed = '', open = await waitFor(T, `${PANEL}?'panel':${ALLOW}?'ask':''`, 6000, 300);
  if (open === 'ask') {
    allowed = await evaluate(T, `(()=>{const b=${ALLOW}, t=b?b.innerText.trim():''; if(b) b.click(); return t})()`);
    if (allowed) ctx.log(`第一次用定时：已替你点了 ${allowed}，定时的视频会先存到 TikTok`);
    open = allowed && await waitFor(T, PANEL, 10000, 300);
  }
  if (!open) {
    const ask = await evaluate(T, `${MODALS}.map(${TITLE}).filter(Boolean).join('」「')`);
    const why = allowed ? `已点 ${allowed}，但定时面板没打开${ask ? `，页面上还有弹窗「${ask}」` : ''}` : ask ? `TikTok 弹出了要你同意的说明「${ask}」，请自己看完再决定` : '定时面板没有打开';
    ctx.fail(`${why}；${manual}`);
    return;
  }
  await sleep(500);
  const s = await evaluate(T, TT_SCHEDULE), z = ttZone(s, at, ctx.timezone);
  if (!s.kind || z.error) { ctx.fail(`${z.error || '认不出定时面板'}，${manual}`); return; }
  if (z.zone !== ctx.timezone) ctx.note(`TikTok 页面按 ${z.zone} 显示时间，已按它换算（config.timezone 是 ${ctx.timezone}）`);
  const w = wallTime(at, z.zone), cur = ttCheckSchedule(s, at, ctx.timezone);
  if (!cur.ok) {
    const m = s.date.match(/^(\d{4})-(\d{1,2})/), from = m ? { y: +m[1], m: +m[2] } : wallTime(Date.now(), z.zone);
    if (!await pickDate(T, s.kind, from, w)) { ctx.fail(`日历里选不到 ${w.y}-${w.m}-${w.d}（TikTok 一般只能定 10 天以内），${manual}`); return; }
    if (!await pickTime(T, s.kind, w)) { ctx.fail(`时间列表里选不到 ${w.hh}:${String(w.mm).padStart(2, '0')}（只能选 5 分钟的整数倍），${manual}`); return; }
    await sleep(600);
  }
  ctx.scheduled = await scheduleOk(ctx);
}
async function scheduleOk(ctx, quiet = false) {
  const r = ttCheckSchedule(await evaluate(ctx.tabId, TT_SCHEDULE), ctx.scheduleAt, ctx.timezone);
  if (!r.ok) ctx.fail(r.msg);
  else if (!quiet) { ctx.log(`定时发布：${r.msg}`); if (r.twice) ctx.note('这个时间落在夏令时拨回的那一小时，一天里会出现两次，请核对'); }
  return r.ok;
}

async function disclose(ctx) {
  const T = ctx.tabId, want = ctx.p.disclosure || [];
  if (!want.length) { ctx.note('没有设置「内容披露」（推广自己的品牌 / 付费合作）：这条如果在推广产品，请自己在页面上打开'); return; }
  const C = `document.querySelector('[data-e2e=disclose_content_container]')`, SW = `(${C}&&${C}.querySelector('.switch, [role=switch]'))`;
  if (!await evaluate(T, `!!${SW}`)) { await click(T, `document.querySelector('[data-e2e=advanced_settings_container]')`); await sleep(800); }
  const boxes = `[...${C}.querySelectorAll('input[type=checkbox]:not([role=switch])')].slice(-2)`;
  const hand = '请在页面上自己打开「内容披露」';
  if (!await evaluate(T, `!!${SW}`)) { ctx.fail(`找不到「内容披露」开关，${hand}`); return; }
  if (await evaluate(T, `${boxes}.length`) < 2) { await click(T, SW); await waitFor(T, `${boxes}.length===2`, 5000); }
  if (await evaluate(T, `${boxes}.length`) < 2) { ctx.fail(`「内容披露」打开后没看到两个选项，${hand}`); return; }
  for (const [i, k] of ['your_brand', 'branded_content'].entries()) if (want.includes(k) !== await evaluate(T, `${boxes}[${i}].checked`)) { await evaluate(T, `(${boxes}[${i}].click(), 1)`); await sleep(500); }
  const got = await evaluate(T, `${boxes}.map(b=>b.checked)`);
  if (got[0] === want.includes('your_brand') && got[1] === want.includes('branded_content')) ctx.log(`内容披露：${want.map(k => ({ your_brand: '自己的品牌', branded_content: '付费合作' }[k])).join('、')}`);
  else ctx.fail(`「内容披露」没勾对，${hand}`);
}

export default {
  id: 'tiktok',
  name: 'TikTok',
  url: 'https://www.tiktok.com/tiktokstudio/upload',
  ready: `!!document.querySelector('input[type=file][accept*=".mp4"], input[type=file][accept*="video"]')`,

  async fill(ctx) {
    const T = ctx.tabId;
    await setFiles(T, `document.querySelector('input[type=file][accept*=".mp4"], input[type=file][accept*="video"]')`, [ctx.video]);
    ctx.log('视频开始上传');
    if (!await waitFor(T, `!!${BOX}`, 60000)) throw new Error('选了视频之后没有出现文案框');
    await sleep(2500);   // 等 TikTok 把文件名填进文案框，再清空
    await caption(ctx);
    ctx.note('封面用 TikTok 自动截的画面；要换请在页面上点 Edit cover');
    if (ctx.scheduleAt) await schedule(ctx);
    await disclose(ctx);
    ctx.note('可见范围保持页面默认，点发布前请看一眼');
  },

  uploadDone: `(()=>{const s=${STATUS}; if(!s) return false; if(s.querySelector('.info-status.fail')) throw new Error('TikTok 显示上传失败'); return !!s.querySelector('.info-status.success')})()`,
  progress: `(()=>{const m=((${STATUS}||{}).innerText||'').match(/(\\d+(?:\\.\\d+)?)\\s*%/);return m?'上传中 '+Math.round(m[1])+'%':''})()`,
  // 传完再核对一遍：上传过程中页面可能重置过表单
  async afterUpload(ctx) {
    await captionOk(ctx);
    if (ctx.scheduled) await scheduleOk(ctx, true);   // 前面没设成的已经报过原因，不再用「没设」盖掉它
  },

  // 发布后回传链接：TikTok Studio 的作品列表
  links: {
    url: 'https://www.tiktok.com/tiktokstudio/content',
    ready: `document.readyState==='complete' && /tiktokstudio\\/content/.test(location.href)`,
    async collect(T, p) {
      const same = ttSame(await ttList((e) => evaluate(T, e), sleep), p.caption), r = same && same[0];
      if (!r) return null;
      const time = r.at ? new Date(r.at).toISOString() : '', note = [r.privacy && `可见范围 ${r.privacy}`, same.length > 1 && `有 ${same.length} 条同文案的作品，取的是最上面那条`].filter(Boolean).join('；');
      if (r.state === '处理中') return { status: '审核中', url: '', time: '', note: [r.label, note].filter(Boolean).join('；') };
      return { status: r.state === '已安排' ? '定时' : '已发布', url: r.url, time, note };
    },
  },
};
