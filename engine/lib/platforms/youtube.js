import { evaluate, setFiles, sleep, waitFor, insertText, pressKey, typeLines, focusSelectAll, setValue } from '../cdp.js';
import { checkTitle } from './common.js';
import { wallTime, dateLike, clockLike, pickZone } from '../../../src/when.mjs';
import { YT_SCHEDULE, YT_TIME_INPUT, YT_DONE, ytCheckSchedule, ytList, ytSame } from '../../../src/youtube-studio.mjs';

const BOX = (i) => `[...document.querySelectorAll('#textbox[contenteditable]')][${i}]`;
const TAG_INPUT = `document.querySelector('input[aria-label="标签"], input[aria-label="Tags"]')`;

// 定时和公开都在最后一步「公开范围」里；要先回答「是否面向儿童」才能往后走
async function toVisibility(ctx) {
  const T = ctx.tabId;
  await evaluate(T, `(()=>{const r=document.querySelector('tp-yt-paper-radio-button[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]'); if(r && r.getAttribute('aria-checked')!=='true') r.click(); return 1})()`);
  ctx.note('已选「不，内容不是面向儿童的」（往后走要先回答这一项），如果不对请改');
  await sleep(800);
  await evaluate(T, `document.querySelector('button[test-id=REVIEW]').click()`);
  if (!await waitFor(T, `!!document.querySelector('#second-container-expand-button')`, 10000)) { ctx.fail('没进到「公开范围」这一步'); return false; }
  await sleep(800);
  return true;
}

// 没有定时：选「公开」，右下角的按钮才会变成「发布 / Publish」
async function goPublic(ctx) {
  const T = ctx.tabId, R = `document.querySelector('ytcp-uploads-dialog #privacy-radios [name=PUBLIC]')`;
  if (!await toVisibility(ctx)) return;
  if (!await evaluate(T, `!!${R}`)) await evaluate(T, `(()=>{const b=document.querySelector('#first-container-expand-button'); if(b) b.click(); return 1})()`);
  if (!await waitFor(T, `!!${R}`, 5000)) { ctx.fail('找不到「公开」选项，请在页面上手动选公开范围'); return; }
  await evaluate(T, `(()=>{const r=${R}; if(r.getAttribute('aria-checked')!=='true') r.click(); return 1})()`);
  if (await waitFor(T, `${R}.getAttribute('aria-checked')==='true'`, 3000)) ctx.log('公开范围：公开');
  else ctx.fail('「公开」没选上，请在页面上手动选公开范围');
}

async function schedule(ctx) {
  const T = ctx.tabId;
  if (!await toVisibility(ctx)) return;
  if (!await evaluate(T, `!!document.querySelector('#datepicker-trigger')`)) await evaluate(T, `document.querySelector('#second-container-expand-button').click()`);
  if (!await waitFor(T, `!!document.querySelector('#datepicker-trigger')`, 5000)) { ctx.fail('「安排时间」没有展开'); return; }
  await sleep(600);
  // 换算按页面实际显示的时区来；日期、时间照页面现有的写法填（中文 24 小时制、英文 12 小时制都行）
  const at = ctx.scheduleAt, before = await evaluate(T, YT_SCHEDULE);
  const z = pickZone({ label: before.label, pageZone: before.pageZone, fallback: ctx.timezone, at });
  if (z.error) { ctx.fail(`${z.error}，定时没有填，请手动设置`); return; }
  if (z.zone !== ctx.timezone) ctx.note(`YouTube 页面按 ${z.zone} 显示时间，已按它换算（config.timezone 是 ${ctx.timezone}）`);
  const w = wallTime(at, z.zone), dateText = dateLike(before.date, w), clockText = clockLike(before.clock, w);
  if (!dateText || !clockText) { ctx.fail(`认不出页面上的日期或时间写法（「${before.date} ${before.clock}」），定时没有填，请手动设置`); return; }

  if (before.date !== dateText) {
    await evaluate(T, `document.querySelector('#datepicker-trigger').click()`); await sleep(1000);
    // 日期输入框里一定有四位年份（2026年12月25日 / Dec 25, 2026），靠它和时间输入框区分
    const DI = `[...document.querySelectorAll('ytcp-date-picker input, tp-yt-paper-dialog input')].find(i=>i.getClientRects().length && /\\d{4}/.test(i.value))`;
    if (!await evaluate(T, `(()=>{const i=${DI}; if(!i) return false; i.focus(); i.select(); return true})()`)) { ctx.fail('找不到日期输入框，定时没有填，请手动设置'); return; }
    await insertText(T, dateText); await sleep(300);
    await pressKey(T, 'Enter'); await sleep(600);
    // 回车后日期框会自己关。这时再按 Esc 会把整个上传框关掉（2026-12-23 真实页面），所以还开着才按
    if (await evaluate(T, `!!${DI}`)) { await pressKey(T, 'Escape'); await sleep(400); }
  }
  await evaluate(T, `(()=>{const i=${YT_TIME_INPUT}; i.focus(); i.select(); return 1})()`);
  await insertText(T, clockText); await sleep(300);
  await pressKey(T, 'Enter'); await sleep(600);
  // 读回页面，换成时间点再和计划比
  const r = ytCheckSchedule(await evaluate(T, YT_SCHEDULE), at, ctx.timezone);
  if (r.ok) ctx.log(`定时发布：${r.msg}`); else ctx.fail(r.msg);
  if (r.twice) ctx.note('这个时间落在夏令时拨回的那一小时，一天里会出现两次，请核对 YouTube 取的是哪一个');
}

export default {
  id: 'youtube',
  name: 'YouTube',
  url: 'https://www.youtube.com/upload',
  ready: `!!document.querySelector('input[type=file][name=Filedata]')`,

  async fill(ctx) {
    const { tabId: T, p } = ctx;
    await setFiles(T, `document.querySelector('input[type=file][name=Filedata]')`, [ctx.video]);
    ctx.log('视频开始上传（默认私享）');
    if (!await waitFor(T, `document.querySelectorAll('#textbox[contenteditable]').length>=2`, 30000)) throw new Error('上传后没有出现详细信息表单');
    await sleep(2000);

    await focusSelectAll(T, BOX(0));
    await insertText(T, p.title);
    await sleep(500);
    await checkTitle(ctx, `${BOX(0)}.innerText`, p.title);

    // 说明框在后台标签页里不认回车键：直接插入带换行符的整段文字，再回读核对行数
    if (p.desc) {
      await focusSelectAll(T, BOX(1));
      await insertText(T, p.desc);
      await sleep(500);
      const lines = await evaluate(T, `${BOX(1)}.innerText.split('\\n').length`);
      if (lines < p.desc.split('\n').length) ctx.fail(`说明的换行没保留（页面 ${lines} 行，应为 ${p.desc.split('\n').length} 行）`);
      else ctx.log(`说明：${p.desc.length} 字`);
    }

    const thumb = ctx.cover('16x9');
    if (thumb) {
      await setFiles(T, `[...document.querySelectorAll('input[type=file]')].find(i=>/image/.test(i.accept))`, [thumb]);
      await sleep(3000);
      ctx.log('缩略图：16:9');
    } else ctx.note('没有 16:9 封面，用 YouTube 自动截的画面');

    if (p.tags && p.tags.length) {
      await evaluate(T, `(()=>{const b=document.querySelector('#toggle-button'); if(b && !${TAG_INPUT}) b.click(); return 1})()`);
      if (!await waitFor(T, `!!${TAG_INPUT}`, 8000)) ctx.fail('找不到标签输入框，标签没有填');
      else {
        await setValue(T, TAG_INPUT, '');
        await evaluate(T, `${TAG_INPUT}.focus()`);
        for (const t of p.tags) { await insertText(T, t); await sleep(200); await pressKey(T, 'Enter'); await sleep(300); }
        ctx.log(`标签：${p.tags.join('、')}`);
      }
    }
    if (ctx.schedule) await schedule(ctx);
    else await goPublic(ctx);
  },

  uploadDone: YT_DONE,

  // 发布后回传链接：Studio 内容列表（Videos 和 Shorts 两个标签页），同名的跳过草稿
  links: {
    url: 'https://studio.youtube.com/',
    ready: `document.readyState === 'complete' && /\\/channel\\//.test(location.href)`,
    async collect(T, p) {
      const rows = await ytList((e) => evaluate(T, e), sleep, { tries: 12 });
      if (!rows) return null;
      const same = ytSame(rows, p.title).filter(r => r.state !== '草稿' && r.url), r = same[0];
      if (!r) return null;
      const note = same.length > 1 ? `有 ${same.length} 条同名视频，取的是最上面那条，请核对` : '';
      if (r.state === '已安排') return { status: '定时', url: r.url, time: r.date, note };
      if (r.state === '公开') return { status: '已发布', url: r.url, time: r.date, note };
      // 私享、不公开、待处理、认不出的状态：不算发布，不带链接回去，免得中控记成「已发布」
      return { status: r.state, url: '', time: '', note: ['还没有公开', note].filter(Boolean).join('；') };
    },
  },
};
