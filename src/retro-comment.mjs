// 给已发布的视频补发一条额外评论（不带链接，用于活动推广等）。
// 防重靠 meta 表里的 xc:{bodyKey}:{platform}:{videoKey}，不占用原评论的 comment: 键；
// 同一条视频、同一段评论文字只发一次。
// 每条之间隔 60-120 秒，每个平台一次最多 maxPerPlatform 条；
// 某个平台有一条没发成或没确认上，这个平台本次就停。
// 到了洛杉矶时间 10:00、17:00、20:00 前后 15 分钟就整个结束（不占着 Chrome 干等），过后重跑。
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as drv from './driver.mjs';
import { getMeta, setMeta, log as dbLog, episodes, getTasks } from './db.mjs';
import { COMMENT_SITES, videoKey } from './comment-plan.mjs';
import { postComment } from './comments.mjs';
import { timezone } from './timezone.mjs';

// 额外评论的 meta 键：xc:{bodyKey}:{platform}:{videoKey}
// bodyKey = 前 8 位 sha256，区分不同评论活动
const bodyKey = (body) => createHash('sha256').update(body).digest('hex').slice(0, 8);
export const xcKey = (platform, vk, body) => `xc:${bodyKey(body)}:${platform}:${vk}`;
export const xcRecord = (platform, vk, body) => { const v = getMeta(xcKey(platform, vk, body)); return v ? JSON.parse(v) : null; };
const xcSave = (platform, vk, body, state, detail) => {
  setMeta(xcKey(platform, vk, body), JSON.stringify({ state, detail, at: new Date().toISOString() }));
};

// 洛杉矶时间 10:00/17:00/20:00 ±15 分钟内不发；返回当前是否在限制窗口
export function inBlockedWindow() {
  const tz = timezone() || 'America/Los_Angeles', now = new Date();
  const hm = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(now);
  const [h, m] = hm.split(':').map(Number);
  const totalMin = h * 60 + m;
  return [600, 1020, 1200].some(b => Math.abs(totalMin - b) <= 15);
}

// 读取 publish.json，获取指定平台的 title（youtube 是 title，其余是 caption）；读不到返回 null
function loadTitle(ep, platform) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(ep.dir, 'publish.json'), 'utf8'));
    const p = (pj.platforms || {})[platform];
    if (!p) return null;
    return platform === 'youtube' ? (p.title || '') : (p.caption || '');
  } catch {
    return null;
  }
}

// 收集发布记录里所有已公开的视频，按平台分组，dedup by videoKey
// 返回 { youtube: [...], tiktok: [...], instagram: [...] }
// 每个元素 { url, title, episodeId, vk }
export function collectTargets(platforms) {
  const result = {};
  const seen = {};
  for (const id of platforms) { result[id] = []; seen[id] = new Set(); }
  for (const ep of episodes()) {
    for (const t of getTasks(ep.id)) {
      if (!platforms.includes(t.platform) || t.state !== 'published' || !t.url) continue;
      const vk = videoKey(t.platform, t.url);
      if (!vk || seen[t.platform].has(vk)) continue;
      seen[t.platform].add(vk);
      const title = loadTitle(ep, t.platform);
      result[t.platform].push({ url: t.url, title, episodeId: ep.id, vk });
    }
  }
  return result;
}

// 单个视频发一条评论。返回 { state, detail, skipped }
// skipped = true 表示已有记录，直接跳过（不占用本次配额）
export async function retroCommentOne(platform, url, title, body, { log: logFn } = {}) {
  const vk = videoKey(platform, url);
  if (!vk) return { state: 'stopped', detail: `视频链接「${url}」认不出编号` };
  const old = xcRecord(platform, vk, body);
  if (old && old.state === 'posted') return { state: 'posted', detail: old.detail, skipped: true };
  const wasClicked = old?.state === 'clicked';
  let r;
  try {
    r = await postComment(platform, { url, title: title || '', body },
      { clicked: wasClicked, onClick: () => xcSave(platform, vk, body, 'clicked', '点了发送，还没确认'), log: logFn || (() => {}) });
  } catch (e) {
    r = wasClicked
      ? { state: 'clicked', detail: `之前点过发送，这次出错：${e.message}` }
      : { state: 'stopped', detail: `出错：${e.message}` };
  }
  if (r.state !== 'later') xcSave(platform, vk, body, r.state, r.detail);
  return r;
}

// 对多个平台的所有已发布视频发额外评论。
// opts:
//   maxPerPlatform = 15   每个平台本次最多发几条（已发过的不占名额）
//   delayMs = [60000, 120000]  每条之间的随机等待区间（毫秒）
//   onProgress(item)   每处理一条就回调一次，item = { platform, url, episodeId, state, detail, skipped }
//   dryRun = false   演练模式：只收集不发送
// 返回 results 数组，每个元素 { platform, url, episodeId, state, detail, skipped }
export async function retroCommentAll(platforms, body, opts = {}) {
  const { maxPerPlatform = 15, delayMs = [60000, 120000], onProgress, dryRun = false, post = retroCommentOne, blocked = inBlockedWindow } = opts;
  const targets = collectTargets(platforms);
  const results = [];
  const counts = {}; // 本次每个平台试过的条数，不管成没成（跳过、只回看的不算）
  for (const id of platforms) counts[id] = 0;
  const halted = {}; // 平台 -> 停下的原因
  let windowHit = false;
  const push = (r) => { results.push(r); onProgress?.(r); };

  for (const platform of platforms) {
    const list = targets[platform];
    for (const item of list) {
      const base = { platform, url: item.url, episodeId: item.episodeId };
      const old = xcRecord(platform, item.vk, body);
      // 已发过（不占名额）
      if (old && old.state === 'posted') { push({ ...base, state: 'posted', detail: old.detail, skipped: true }); continue; }
      // 点过发送的只回去看，不会再点：不占名额，也不让平台停下
      const recheck = old?.state === 'clicked';
      if (windowHit) { push({ ...base, state: 'pending', detail: '到了 10:00/17:00/20:00 前后 15 分钟，过后重跑' }); continue; }
      if (!recheck && halted[platform]) { push({ ...base, state: 'pending', detail: halted[platform] }); continue; }
      if (!recheck && counts[platform] >= maxPerPlatform) { push({ ...base, state: 'pending', detail: `等下次运行（已达本次上限 ${maxPerPlatform} 条）` }); continue; }
      // 演练模式
      if (dryRun) { push({ ...base, state: 'pending', detail: '演练模式，不发' }); counts[platform]++; continue; }
      if (blocked()) { windowHit = true; push({ ...base, state: 'pending', detail: '到了 10:00/17:00/20:00 前后 15 分钟，过后重跑' }); continue; }
      if (item.title === null) {
        const detail = '读不到 publish.json 里的标题，跳过（安全起见不发）';
        dbLog(item.episodeId, platform, 'retro-comment', detail);
        push({ ...base, state: 'stopped', detail });
        continue;
      }
      const r = { ...base, ...await post(platform, item.url, item.title, body, { log: (m) => dbLog(item.episodeId, platform, 'retro-comment', m) }) };
      push(r);
      if (r.skipped || recheck) continue;
      if (r.state !== 'later') counts[platform]++;
      if (r.state !== 'posted' && r.state !== 'later') halted[platform] = `本平台有一条${r.state === 'clicked' ? '点了发送没确认上' : '没发成'}，本次停下`;
      // 发完等 60-120 秒
      await drv.sleep(delayMs[0] + Math.floor(Math.random() * (delayMs[1] - delayMs[0])));
    }
  }
  return results;
}
