// 给已发布的视频补发一条额外评论（不带链接，用于活动推广等）。
// 防重靠 meta 表里的 xc:{bodyKey}:{platform}:{videoKey}，不占用原评论的 comment: 键；
// 同一条视频、同一段评论文字只发一次。
// 每条之间隔 60-120 秒，每个平台一次最多 maxPerPlatform 条；
// 避开洛杉矶时间 10:00、17:00、20:00 前后 15 分钟（等到窗口过去再发）。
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
  const { maxPerPlatform = 15, delayMs = [60000, 120000], onProgress, dryRun = false } = opts;
  const targets = collectTargets(platforms);
  const results = [];
  const counts = {}; // 本次已新发的条数（跳过的不算）
  for (const id of platforms) counts[id] = 0;

  for (const platform of platforms) {
    const list = targets[platform];
    for (const item of list) {
      // 已达本次上限
      if (counts[platform] >= maxPerPlatform) {
        const r = { platform, url: item.url, episodeId: item.episodeId, state: 'pending', detail: `等下次运行（已达本次上限 ${maxPerPlatform} 条）` };
        results.push(r);
        onProgress?.(r);
        continue;
      }
      // 已发过（不占名额）
      const old = xcRecord(platform, item.vk, body);
      if (old && old.state === 'posted') {
        const r = { platform, url: item.url, episodeId: item.episodeId, state: 'posted', detail: old.detail, skipped: true };
        results.push(r);
        onProgress?.(r);
        continue;
      }
      // 演练模式
      if (dryRun) {
        const r = { platform, url: item.url, episodeId: item.episodeId, state: 'pending', detail: '演练模式，不发' };
        results.push(r);
        onProgress?.(r);
        counts[platform]++;
        continue;
      }
      // 检查时间窗口：在限制时间窗口内就等（每次最多等 20 分钟）
      for (let w = 0; w < 24 && inBlockedWindow(); w++) {
        console.log('在限制时间窗口内（10:00/17:00/20:00 ±15 分钟），等 5 分钟...');
        await drv.sleep(300000);
      }
      if (inBlockedWindow()) {
        const r = { platform, url: item.url, episodeId: item.episodeId, state: 'stopped', detail: '仍在限制时间窗口内，本次跳过' };
        results.push(r);
        onProgress?.(r);
        continue;
      }
      // 实际发送
      let r;
      if (item.title === null) {
        r = { platform, url: item.url, episodeId: item.episodeId, state: 'stopped', detail: '读不到 publish.json 里的标题，跳过（安全起见不发）' };
        dbLog(item.episodeId, platform, 'retro-comment', r.detail);
      } else {
        const result = await retroCommentOne(platform, item.url, item.title, body,
          { log: (m) => dbLog(item.episodeId, platform, 'retro-comment', m) });
        r = { platform, url: item.url, episodeId: item.episodeId, ...result };
      }
      results.push(r);
      onProgress?.(r);
      if (!r.skipped && r.state === 'posted') counts[platform]++;
      // 发完等 60-120 秒（无论成功失败，避免过于频繁）
      if (!r.skipped) {
        const delay = delayMs[0] + Math.floor(Math.random() * (delayMs[1] - delayMs[0]));
        await drv.sleep(delay);
      }
    }
  }
  return results;
}
