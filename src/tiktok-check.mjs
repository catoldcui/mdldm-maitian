// TikTok 发布前查重和提交。作品列表没读到返回 null，不当成没有重复。
import * as drv from './driver.mjs';
import { timezone } from './timezone.mjs';
import { ttList, ttSame, ttCheckSchedule, TT_FORM, TT_CHECKS, TT_SCHEDULE, TT_MODALS, TT_TITLE, TT_BUTTONS, TT_POST_BTN, TT_SCHEDULE_BTN } from './tiktok-studio.mjs';
import { ttNoPasskey } from './tiktok-passkey.mjs';

const passkey = (id, log) => ttNoPasskey((e) => drv.evaluate(id, e), drv.sleep, log);
export const ttRows = (caption, log) => drv.withTab('https://www.tiktok.com/tiktokstudio/content', async (id) => { await passkey(id, log); return ttSame(await ttList((e) => drv.evaluate(id, e), drv.sleep), caption); }, { wait: 5000 });

const flat = (s) => String(s || '').replace(/[\s\u200b\ufeff]+/g, '');
const names = (rows) => rows.map(r => `${r.state} ${r.label}`.trim()).join('；');

// 内容检查没跑完就点，TikTok 会弹「Continue to post?」，里面的按钮是 Post now（2026-12-23 定时时在真实页面遇到）。
// 那个按钮绝不点，所以先等检查跑完。页面自己写大约 10 分钟，最多等 20 分钟。连着两次没在跑才算完
const CHECK_TRIES = 80, CHECK_GAP = 15000;
async function ttWaitChecks(tabId) {
  for (let i = 0, clean = 0, lost = 0; i < CHECK_TRIES; i++) {
    if (i) await drv.sleep(CHECK_GAP);
    const s = await drv.evaluate(tabId, TT_CHECKS).catch(() => null);
    if (!s && ++lost === 4) return '上传页读不到';
    if (s && s.bad.length) return `检查报了问题「${s.bad.join('」「')}」`;
    clean = s && !s.busy ? clean + 1 : 0;
    if (clean === 2) return '';
  }
  return '内容检查等了 20 分钟还没跑完';
}

// 全部核对过才点一次 Post / Schedule，再去作品列表确认。点之前先调 onClick 记下「点过了」，之后不管结果如何都不再点。
// 立即发布在真实页面上走通过：先显示审核中、仅自己可见，一两分钟后变成 Everyone（2026-12-23）
export async function ttSubmit(tabId, caption, scheduleIso, onClick, log) {
  const at = scheduleIso ? Date.parse(scheduleIso) : null, want = at ? 'Schedule' : 'Post', no = (m) => ({ ok: false, reason: `TikTok ${m}，没点` });
  const waited = await ttWaitChecks(tabId);
  if (waited) return no(waited);
  // 查重要另开页面，先做；表单最后读，读完马上点
  const dup = await ttRows(caption, log);
  if (!dup) return no('作品列表没读到，不知道有没有重复');
  if (dup.length) return no(`上已有 ${dup.length} 条同文案的作品（${names(dup)}）`);
  if (await passkey(tabId, log) === false) return no('页面上开着通行密钥弹窗，没能自动关掉');
  const f = await drv.evaluate(tabId, TT_FORM).catch(() => null);
  if (!f || f.caption === null) return no('上传页不见了，或显示上传失败');
  if (!f.done) return no('视频还没传完');
  if (f.checks.busy || f.checks.bad.length) return no('内容检查还在跑，或报了问题');
  if (flat(f.caption) !== flat(caption)) return no('文案和 publish.json 不一致');
  if (f.modals.length) return no(`页面上开着弹窗「${f.modals.join('」「')}」`);
  if (at) { const r = ttCheckSchedule(await drv.evaluate(tabId, TT_SCHEDULE), at, timezone()); if (!r.ok) return no(r.msg); }
  else if (f.picker) return no('页面上开着定时，但这一期没有写定时');
  const [b] = f.buttons;
  if (f.buttons.length !== 1) return no(`提交按钮有 ${f.buttons.length} 个，要恰好 1 个`);
  if (b.off || !(at ? TT_SCHEDULE_BTN : TT_POST_BTN).test(b.text)) return no(`提交按钮是「${b.text}」${b.off ? '（点不了）' : ''}，不是可点的「${want}」`);
  onClick();
  await drv.evaluate(tabId, `(${TT_BUTTONS}[0].click(), 1)`);
  let rows = null, asks = [];
  for (let i = 0; i < 7; i++) {   // 列表刷新可能慢：最多看 3 分钟左右
    await drv.sleep(i ? 30000 : 8000);
    await passkey(tabId, log);
    asks = await drv.evaluate(tabId, `${TT_MODALS}.map(${TT_TITLE})`).catch(() => []);   // 发完页面会跳走，读不到很正常
    rows = await ttRows(caption, log).catch(() => null);
    if (rows && rows.length) break;
  }
  const r = rows && rows.length === 1 ? rows[0] : null, wait = r && r.state === '处理中';
  if (r && (wait || (r.state === '已安排') === !!at) && !(at && r.at && Math.abs(r.at - at) > 60000)) {
    // 审核中的先记成已定时，和取链接时一样，等平台放出来再更新成已发布
    return { ok: true, state: r.state === '已发布' ? 'published' : 'scheduled', detail: [wait ? '审核中' : r.state, r.label, r.privacy && `可见范围 ${r.privacy}`].filter(Boolean).join('，'), url: r.url };
  }
  return { ok: false, reason: `TikTok 点了「${want}」，但作品列表里没确认上（${rows ? names(rows) || '没有这一条' : '列表没读到'}）${asks.length ? `；页面弹出「${asks.join('」「')}」，没有点它` : ''}。请到页面上看一眼，不要再点第二次` };
}
