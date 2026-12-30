#!/usr/bin/env node
// 发布中控：分批发布、状态落盘、防重、飞书通知、自动取链接
//   hub login [--only a,b]                      打开专用 Chrome 的平台登录页，供你登录（网页「系统 → 平台」按平台打开）
//   hub doctor [--only a,b] [--quiet]           检查平台登录态和上传页结构（不上传、不填写），结果给网页用
//   hub run <工程目录> [--only a,b] [--force] [--no-publish] [--foreground]   发起（或续跑）一期；--no-publish 这一次只填好，不点发布
//                                                默认全程在后台，不抢焦点也不切标签页；--foreground（run、submit 都可用）把页面开到前台看着跑
//   hub status [id] [--logs]                    看状态
//   hub sync <id> [--only a,b]                  取链接、更新状态，写回发布记录
//   hub mark <id> <平台> <状态> [备注] [--url 链接]   人工改状态
//   hub submit <id> <instagram|threads|youtube|x|tiktok>   把已填好、停着没发的发帖页提交一次（先查重）
//   hub comment <id> [--only youtube,tiktok,instagram]    视频已经公开、publish.json 写了评论链接、还没发过的，补发那一条评论（守护进程开着时会自己发）
//   hub adopt <工程目录>                         登记一期已发过的（不上传）
//   hub metrics [id]                            采集流量并发日报
//   hub metrics-login <bilibili[@账号]>         打开指定 B站账号的流量浏览器
//   hub daemon                                  常驻：到点自动取链接、提醒还没点发布的平台
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import crypto from 'node:crypto'; import { execFileSync, spawn } from 'node:child_process';
import { db, NAMES, LOCKED, STATE_CN, upsertEpisode, getTask, getTasks, setTask, log, episodes, getEpisode, recentLogs, getMeta, setMeta, saveMetric, prevMetric, saveSnapshot } from './db.mjs';
import { collectors } from './metrics.mjs';
import { boardSync, syncScheduledSales } from './board.mjs';
import { latestDailyDay, eveningCheckDue, linkCheckDue } from './schedules.mjs';
import { watchSchedule, watchScheduleFile } from './schedule-runtime.mjs';
const board = (o) => boardSync(o).then((r) => { if (r) console.log('看板已同步：' + JSON.stringify(r)); return r; }).catch((e) => { console.error('看板同步出错：' + e.message); });
import { config, notify } from './feishu.mjs';
import { collectFollowers } from './followers.mjs';
import * as drv from './driver.mjs';
import { SITE } from './site.mjs';
import { learnOn, learnUrl, GROUP_URL } from './learn.mjs';
import { validateProject } from './validate.mjs';
import { STORE_URL, pluginInfo, pluginDir, engineLabel } from './plugin.mjs';
import { xExisting, xSubmit, ytRows, ytSubmit, zszCourses, douyinTopics, igExisting, igSubmit, threadsExisting, threadsSubmit } from './checks.mjs';
import { ttRows, ttSubmit } from './tiktok-check.mjs';
import { TT_BOX } from './tiktok-studio.mjs';
import { ytDraft, ytSettled, ytTimed } from './youtube-studio.mjs';
import { COMMENT_SITES, commentOf, videoKey } from './comment-plan.mjs';
import { postComment } from './comments.mjs';
import { retroCommentAll, collectTargets, xcRecord } from './retro-comment.mjs';
import { holdPublishLock } from './publish-lock.mjs';
import { timezone } from './timezone.mjs';
import { toIso, hasOffset, instants, wallTime, wallText } from './when.mjs';
// 出错时附一次交流群和教程入口；每天最多一次，不刷屏（config.learnLinks = false 关掉）
function helpTip() {
  if (!learnOn(config)) return '';
  const day = new Date().toLocaleDateString('sv-SE');
  if (getMeta('learnTipDay') === day) return '';
  setMeta('learnTipDay', day);
  return `\n\n💡 平台改版或卡住了：交流群和踩坑手册 ${GROUP_URL} ；完整教程 ${learnUrl('maitian-error')}`;
}

const args = process.argv.slice(2), cmd = args[0];
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const ZSZ_LEAD = 30;   // 知识站建课提前量（分钟）：上传 + 转码约 10 分钟
const strip = (s) => String(s || '').replace(/ *\d+%/, '');
const mapState = (s) => s === '待你发布' || s === '已填写' ? 'filled' : s === '异常' || s === '上传超时' ? 'failed' : s === '未登录' ? 'not_logged_in' : s === '已停止' ? 'stopped' : s === '跳过' ? 'skipped' : 'running';
const loadProject = (dir) => {
  const pj = JSON.parse(fs.readFileSync(path.join(dir, 'publish.json'), 'utf8'));
  if (pj.schedule) pj.schedule = toIso(pj.schedule, timezone());   // 没写时区的按 config.timezone 解释
  return pj;
};
// 平台回传的发布时间：数字是毫秒/秒时间戳，字符串是「2026-11-19 09:00」或「2026年11月19日 09:00」
function bjTime(v) {
  if (v === null || v === undefined || v === '') return '';
  const s0 = String(v);
  if (/^(\d{10}|\d{13})$/.test(s0)) {
    const ms = s0.length === 13 ? Number(s0) : Number(s0) * 1000;
    return new Date(ms + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
  }
  if (/T/.test(s0) && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s0)) {
    const ms = Date.parse(s0);
    return Number.isFinite(ms) ? new Date(ms + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ') : '';
  }
  const m = s0.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return '';
  const p2 = (x) => String(x).padStart(2, '0');
  return `${m[1]}-${p2(m[2])}-${p2(m[3])} ${p2(m[4])}:${m[5]}:${m[6] || '00'}`;
}
// 每家平台各自记一份真实发布时间，取链接时顺手写回工程与快照
const projectOf = (ep, pj) => ({ dir: path.relative(config.rootPath, ep.dir), data: pj });
// 停用的平台：config.disabled（系统页里开关）。从登录、体检、保活、发布、采粉丝里都去掉
// 每次现读 config.disabled：网页「系统 → 平台」改的是同一个 config 对象，守护进程不用重启就生效
export const DISABLED = { has: (id) => (config.disabled || []).includes(id) };
const ALL_IDS = ['bilibili', 'xhs', 'douyin', 'channels', 'youtube', 'x', 'instagram', 'threads', 'tiktok', ...(config.batches?.flat().includes('kuaishou') ? ['kuaishou'] : []), ...(config.batches?.flat().includes('zhihu') ? ['zhihu'] : []), ...(config.batches?.flat().includes('wechat') ? ['wechat'] : []), 'zsz'];
// 每次都重算：知识站可能在系统页停用（SITE 热更新），停用的平台由 config.disabled 决定
const canPublish = id => id !== 'zsz' || !SITE?.salesOnly;
const ALL = () => ALL_IDS.filter(id => (id !== 'zsz' || SITE) && !DISABLED.has(id) && canPublish(id));   // 没配自有站点就不管 zsz；停用的不管
const LOGIN_PAGES = { wechat: 'https://mp.weixin.qq.com/', bilibili: 'https://member.bilibili.com/platform/upload/video/frame', xhs: 'https://creator.xiaohongshu.com/publish/publish?source=official&target=video', douyin: 'https://creator.douyin.com/creator-micro/content/upload', channels: 'https://channels.weixin.qq.com/platform/post/create', kuaishou: 'https://cp.kuaishou.com/article/publish/video', zhihu: 'https://www.zhihu.com/upload-video', youtube: 'https://studio.youtube.com/', x: 'https://x.com/home', instagram: 'https://www.instagram.com/', threads: 'https://www.threads.com/', tiktok: 'https://www.tiktok.com/tiktokstudio/upload', get zsz() { return SITE ? SITE.admin : ''; } };

// 上传批次：config.batches 里没写到的平台（比如新接入的 Threads）排在最后单独一批，避免被漏掉
const BATCHES = () => { const b = config.batches || []; const rest = ALL_IDS.filter(id => !b.flat().includes(id)); return rest.length ? [...b, rest] : b; };

function table(eid) {
  return getTasks(eid).map(t => { const c = commentRecord(t); return `${NAMES[t.platform] || t.platform}：${STATE_CN[t.state] || t.state}${t.detail ? `（${t.detail.slice(0, 80)}）` : ''}${t.url ? ` ${t.url}` : ''}${c ? `\n  评论：${COMMENT_CN[c.state]}（${c.detail.slice(0, 160)}）` : ''}`; }).join('\n');
}

// ---------- 视频公开后，在自己视频下发一条带链接的评论（publish.json 写了 comment 才发） ----------
// 每条视频每家只发一条，记在 meta 里，按视频编号记：posted 已发；clicked 点过发送但没看到；stopped 没点就停下了。
// 和视频自己的发布状态分开：评论成不成，都不改 tasks。
// publish:false 和 --no-publish 只管点不点发布，不管评论：视频公开了，不管是谁点的，写了链接就发
const COMMENT_CN = { posted: '已发', clicked: '点过发送，没确认上', stopped: '没发' };
const commentKey = (t) => { const v = t && t.url && COMMENT_SITES.includes(t.platform) ? videoKey(t.platform, t.url) : ''; return v && `comment:${t.platform}:${v}`; };
function commentRecord(t) { const k = commentKey(t), v = k && getMeta(k); return v ? JSON.parse(v) : null; }

// 发一家的评论，返回一句结果。again = 你运行了 hub comment：上次没点就停下的可以再试；点过的只回去看，不再点。
// 这里不往外抛错：评论出问题不能影响视频的状态
async function comment(ep, pj, id, { again = false } = {}) {
  const t = getTask(ep.id, id), key = commentKey(t), old = commentRecord(t);
  const save = (state, detail) => { setMeta(key, JSON.stringify({ state, detail, at: new Date().toISOString() })); log(ep.id, id, 'comment', `${COMMENT_CN[state]} ${detail}`); };
  let r;
  try {
    const c = commentOf(pj, id);
    if (!c) return '没写评论链接，不发评论';
    if (!t || t.state !== 'published') return `视频还没确认公开（${t ? STATE_CN[t.state] || t.state : '没有记录'}），不发评论`;
    if (!key) return t.url ? `视频链接「${t.url}」认不出是哪条视频，不发评论` : '还没拿到视频链接，不发评论';
    if (old && (old.state === 'posted' || !again)) return `${COMMENT_CN[old.state]}（${old.detail}）`;
    const p = pj.platforms[id];
    r = await postComment(id, { url: t.url, title: id === 'youtube' ? p.title : p.caption, ...c }, { clicked: old?.state === 'clicked', onClick: () => save('clicked', '点了发送，还没来得及确认'), log: (m) => log(ep.id, id, 'passkey', m) });
  } catch (e) {
    if (!key) return `没发评论：${e.message}`;
    r = commentRecord(t)?.state === 'clicked' ? { state: 'clicked', detail: `点过发送，之后出错：${e.message}` } : { state: 'stopped', detail: e.message };
  }
  if (r.state === 'later') { log(ep.id, id, 'comment', r.detail); return r.detail; }   // 还没公开不算失败，不记，过后再来
  save(r.state, r.detail);
  await notify(`${r.state === 'posted' ? '💬' : '⚠️'} ${ep.name}\n${NAMES[id]} 评论：${COMMENT_CN[r.state]}（${r.detail}）${r.state === 'stopped' ? `\n视频本身不受影响。处理好后运行 hub comment ${ep.id} 再试` : ''}`).catch(() => {});
  return `${COMMENT_CN[r.state]}（${r.detail}）`;
}

// hub comment <id>：守护进程没开时补发。没人更新过状态，所以先去作品列表取一次
async function commentCommand() {
  const ep = getEpisode(args[1]); if (!ep) throw refuse('没有这一期，先 hub status 看 id');
  const pj = loadProject(ep.dir), only = opt('--only') && opt('--only').split(',');
  const ids = COMMENT_SITES.filter(id => pj.platforms[id] && !pj.platforms[id].skip && !DISABLED.has(id) && (!only || only.includes(id)));
  if (!ids.length) throw refuse('这一期没有 YouTube、TikTok 或 Instagram，自动发评论只有这三家');
  let todo; try { todo = ids.filter(id => commentOf(pj, id)); } catch (e) { throw refuse(e.message); }
  if (!todo.length) { console.log('publish.json 里没写评论链接（comment.link），不发评论'); return; }
  await drv.ensure();
  const held = holdPublishLock(ep.id);
  try {
    const ask = todo.filter(id => commentRecord(getTask(ep.id, id))?.state !== 'posted');
    if (ask.length) await sync(ep, ask, true).catch((e) => console.log(`状态没取到，按上次记的来：${e.message}`));
    for (const id of todo) console.log(`${NAMES[id]} 评论：${await comment(ep, pj, id, { again: true })}`);
  } finally { held.release(); }
}

// hub retro-comment [<id>] [--only youtube,tiktok,instagram] --text "..." [--max <n>] [--dry-run]
//   在已发布视频下补发一条额外评论（不带链接）。同一视频同一段文字只发一次。
//   <id>: 只对这一期补发；省略则对所有已发布视频补发。
//   --only: 只处理指定平台
//   --text: 评论文字（必填）
//   --max: 每个平台本次最多发几条，默认 15
//   --dry-run: 演练模式，只显示目标清单，不发送
//
// Chrome 锁路径：MAITIAN_DB 同目录的 chrome.lock 目录。遇到锁被占则等，每 30 秒检查一次。
// 结果写到 --out 指定的文件（默认 <MAITIAN_DB 目录>/补评论运行记录.md，每次运行覆盖），每处理完一条就更新。
async function retroCommentCommand() {
  const body = opt('--text');
  if (!body) throw refuse('--text 必填，格式：hub retro-comment --text "评论内容"');
  const onlyArg = opt('--only');
  const platforms = (onlyArg ? onlyArg.split(',') : COMMENT_SITES).filter(id => COMMENT_SITES.includes(id));
  if (!platforms.length) throw refuse(`--only 只能填 ${COMMENT_SITES.join(',')} 里的平台`);
  const maxPerPlatform = +(opt('--max') || 15);
  const dryRun = args.includes('--dry-run');
  const outArg = opt('--out');
  const outFile = outArg || (() => {
    const dbPath = process.env.MAITIAN_DB;
    return dbPath ? path.join(path.dirname(dbPath), '补评论运行记录.md') : path.join(process.cwd(), '补评论运行记录.md');
  })();

  // 如果指定了 <id>，只处理这一期
  const idArg = args[1] && !args[1].startsWith('--') ? args[1] : null;
  let targetEps = null;
  if (idArg) {
    const ep = getEpisode(idArg); if (!ep) throw refuse('没有这一期，先 hub status 看 id');
    targetEps = [ep];
  }

  // Chrome 锁
  const dbPath = process.env.MAITIAN_DB;
  const lockPath = dbPath ? path.join(path.dirname(dbPath), 'chrome.lock') : null;
  const acquireLock = async () => {
    if (!lockPath) return;
    for (let i = 0; i < 120; i++) {   // 最多等 60 分钟
      try { fs.mkdirSync(lockPath); return; }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
      if (i === 0) console.log('Chrome 被其他会话占用，等待中（每 30 秒检查一次）...');
      await drv.sleep(30000);
    }
    throw new Error('等待 Chrome 锁超时（60 分钟），请检查后重试');
  };
  const releaseLock = () => { if (lockPath) try { fs.rmdirSync(lockPath); } catch {} };

  // 收集目标：指定一期 or 全部
  const allTargets = targetEps
    ? (() => {
        const r = {};
        for (const id of platforms) {
          r[id] = [];
          for (const ep of targetEps) {
            const { [id]: list } = collectTargets([id]);
            const mine = list.filter(x => x.episodeId === ep.id || x.episodeId === ep.id + '@ig');
            r[id].push(...mine);
          }
        }
        return r;
      })()
    : collectTargets(platforms);

  // 预览目标清单
  const totalNew = {};
  let totalCount = 0;
  for (const id of platforms) {
    const list = allTargets[id] || [];
    const need = list.filter(x => { const r = xcRecord(id, x.vk, body); return !r || r.state !== 'posted'; });
    totalNew[id] = need.length;
    totalCount += need.length;
  }
  console.log(`\n补评论目标（评论：「${body.slice(0, 60)}${body.length > 60 ? '…' : ''}」）`);
  for (const id of platforms) {
    const all2 = (allTargets[id] || []).length, done = all2 - totalNew[id];
    console.log(`  ${(id === 'youtube' ? 'YouTube' : id === 'tiktok' ? 'TikTok' : 'Instagram').padEnd(12)} 共 ${all2} 条，已发 ${done} 条，待发 ${totalNew[id]} 条`);
  }
  console.log(`  本次最多每平台 ${maxPerPlatform} 条${dryRun ? '（演练模式）' : ''}\n`);
  if (totalCount === 0) { console.log('所有已发布视频都已有这条评论，无需补发。'); return; }

  // 写结果文件的辅助
  const lines = [];   // 每处理一条追加
  const header = `# 补评论结果\n\n评论文字：${body}\n运行时间：${new Date().toISOString()}\n\n| 平台 | 链接 | 结果 | 原因 |\n|---|---|---|---|\n`;
  const writeResult = (pending, done = false) => {
    const rows = lines.map(l => `| ${l.platform} | ${l.url} | ${l.state} | ${l.detail} |`).join('\n');
    const tail = pending.length
      ? `\n\n## 待处理（${pending.length} 条）\n\n${pending.map(p => `- ${p.platform} ${p.url}  （${p.detail}）`).join('\n')}`
      : done ? '\n\n所有视频均已处理完毕。' : '\n\n运行中，还没处理完。';
    const note = '\n\n## 是否需要重启守护进程\n\n此次只修改了 hub.db meta 表，新增了 xc: 前缀的评论记录，**不需要重启守护进程**。\n';
    fs.writeFileSync(outFile, header + (rows || '（暂无结果）') + tail + note, 'utf8');
  };
  writeResult([]);

  if (!dryRun) {
    await acquireLock();
    // 被超时或 Ctrl-C 结束时 finally 不会跑，这里放锁
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(sig, () => { releaseLock(); process.exit(1); });
    await drv.ensure();
  }
  const pending = [];   // 还没处理的（达到上限或其他）
  try {
    const results = await retroCommentAll(platforms, body, {
      maxPerPlatform, dryRun,
      onProgress: (item) => {
        const stateLabel = item.state === 'posted' ? (item.skipped ? '已发（跳过）' : '已发') : item.state === 'stopped' ? '失败' : item.state === 'pending' ? '待处理' : item.state === 'clicked' ? '未确认（点过发送）' : item.state;
        console.log(`${item.platform} ${item.state === 'posted' && item.skipped ? '⏭' : item.state === 'posted' ? '✅' : item.state === 'stopped' ? '❌' : '⏳'} ${item.url} → ${stateLabel}${item.detail ? `（${item.detail.slice(0, 80)}）` : ''}`);
        lines.push({ platform: item.platform, url: item.url, state: stateLabel, detail: (item.detail || '').slice(0, 150) });
        writeResult([]);  // 进行中先写，处理完后再更新 pending
      },
    });
    for (const r of results) { if (r.state === 'pending') pending.push(r); }
    writeResult(pending, true);
    // 汇总
    const posted = results.filter(r => r.state === 'posted' && !r.skipped).length;
    const skipped = results.filter(r => r.state === 'posted' && r.skipped).length;
    const stopped = results.filter(r => r.state === 'stopped').length;
    const pend = results.filter(r => r.state === 'pending').length;
    console.log(`\n完成：已发 ${posted} 条，跳过（已有）${skipped} 条，失败 ${stopped} 条，待下次处理 ${pend} 条`);
    console.log(`结果已写入：${outFile}`);
  } finally {
    if (!dryRun) releaseLock();
  }
}


const wantsComment = (ep, pj, id) => { if (!pj.platforms[id] || commentRecord(getTask(ep.id, id))) return false; try { return !!commentOf(pj, id); } catch { return true; } };

// hub submit 之后附的一句：评论发了没有，没发的什么时候发。没写链接就不说
function commentNote(ep, pj, id) {
  const old = commentRecord(getTask(ep.id, id)); if (old) return `评论：${COMMENT_CN[old.state]}（${old.detail}）`;
  return wantsComment(ep, pj, id) ? `评论：等视频公开后再发。守护进程开着会自动发；没开的话，公开后运行 hub comment ${ep.id}` : '';
}

// 守护进程：已经公开、拿到链接的，发一次。停下过的不再试
async function dueComments(ep, due) {
  const open = getTasks(ep.id).filter(t => t.state === 'published' && commentKey(t) && !commentRecord(t) && !DISABLED.has(t.platform)).map(t => t.platform);
  if (!open.length) return;
  const pj = loadProject(ep.dir), ids = open.filter(id => wantsComment(ep, pj, id));
  if (!ids.length || !due(`commentTry:${ep.id}`)) return;
  let held; try { held = holdPublishLock(ep.id); } catch { return; }   // 这一期正在发：下一轮再来
  try { await drv.ensure(); for (const id of ids) await comment(ep, pj, id); } finally { held.release(); }
}

async function runBatch(ep, pj, batch) {
  log(ep.id, batch.join(','), 'start-batch', drv.mode);
  const last = {};
  const onState = (s) => {
    const state = mapState(s.status), tail = (s.logs || []).filter(l => l.kind === 'err').slice(-1)[0];
    const detail = state === 'running' ? strip(s.status) : (state === 'filled' ? '' : (tail ? tail.msg : s.status));
    last[s.id] = { state, tabId: s.tabId, logs: s.logs || [] };
    if (setTask(ep.id, s.id, state, detail, { tabId: s.tabId })) {
      log(ep.id, s.id, 'state', `${s.status} ${detail}`);
      if (state === 'failed' || state === 'not_logged_in') notify(`❌ ${ep.name}\n${NAMES[s.id]}：${STATE_CN[state]}，${detail}${helpTip()}`);
    }
  };
  await drv.runBatch(projectOf(ep, pj), batch, onState, () => notify(`⚠️ ${ep.name}\n浏览器 2 分钟没响应，可能有弹窗卡住了，请看一眼`));
  return last;
}

// 用户说了先不发布：publish.json 整期或单个平台写 publish:false（写成别的值也当不发布），或 hub run --no-publish（只管这一次）
const HOLD = '说了先不发布', NO_PUBLISH = args.includes('--no-publish') ? ' --no-publish' : '';
const saidNo = (pj, id) => !!NO_PUBLISH || [pj, pj.platforms[id]].some(o => o.publish !== undefined && o.publish !== true);
// YouTube、TikTok、Instagram 点发布之前先记一笔。点过又没确认上的，不管重跑还是 hub submit 都不再点；hub mark 之后才重新算
const clickedKey = (ep, id) => `clicked:${ep.id}:${id}`;
const holdClicked = (ep, id) => setTask(ep.id, id, 'awaiting_user', `之前点过一次发布，列表里没确认上，没有再点。先去 ${NAMES[id]} 后台看一眼：确实没有这一条，再运行 hub mark ${ep.id} ${id} planned，然后重跑`);

// 批次跑完后：自动平台回读核对并提交，手动平台和说了不发布的交给你自己点。asked = 你运行了 hub submit，明确要发
async function after(ep, pj, id, res, { asked = false } = {}) {
  if (!canPublish(id)) return;
  const p = pj.platforms[id];
  if (res.state !== 'filled') return;
  // 存档：提交前把填好的页面截一张图
  try { if (id !== 'zsz') { const dir = path.join(ep.dir, '发布档案'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${id}.jpg`), await drv.screenshot(res.tabId)); } } catch (e) { log(ep.id, id, 'screenshot-error', e.message); }
  try {
    if (id === 'douyin') {
      const got = await douyinTopics(res.tabId).catch(() => []);
      if (got.length !== (p.topics || []).length) { setTask(ep.id, id, 'awaiting_user', `话题只识别了 ${got.length}/${p.topics.length} 个，发之前请补`); return; }
    }
    // 没有提交函数的平台（知乎等）没写进 config.manual 也不走自动提交，避免误点发布。
    const no = !asked && saidNo(pj, id);
    if ((id !== 'zsz' && !SUBMIT_PAGES[id]) || no || (!asked && config.manual.includes(id))) { setTask(ep.id, id, 'awaiting_user', `${no ? `${HOLD}：` : ''}${pj.schedule ? '已设定时，核对后点「定时发布」' : '核对后点发布'}`); return; }
    if (id === 'zsz') {
      const cs = await zszCourses(p.title);
      if (cs.length === 1) setTask(ep.id, id, cs[0].vis === 'published' ? 'published' : 'scheduled', cs[0].vis === 'published' ? '已上线' : '转码中，完成后自动上线', { url: SITE.courseUrl(cs[0]) });
      else { setTask(ep.id, id, 'failed', `后台同名课程有 ${cs.length} 节`); await notify(`❌ ${ep.name}\n知识站：同名课程 ${cs.length} 节，请检查`); }
      return;
    }
    if (getMeta(clickedKey(ep, id))) { holdClicked(ep, id); return; }
    const onClick = () => { setMeta(clickedKey(ep, id), Date.now()); log(ep.id, id, 'click-publish', `tab ${res.tabId}`); };
    const r = id === 'x' ? await xSubmit(res.tabId, p.text, pj.schedule) : id === 'instagram' ? await igSubmit(res.tabId, p.caption, pj.schedule, onClick) : id === 'threads' ? await threadsSubmit(res.tabId, p.text, pj.schedule) : id === 'tiktok' ? await ttSubmit(res.tabId, p.caption, pj.schedule, onClick, (m) => log(ep.id, id, 'passkey', m)) : await ytSubmit(res.tabId, p.title, pj.schedule, onClick);
    log(ep.id, id, 'submit', JSON.stringify(r));
    if (r.ok) { setTask(ep.id, id, r.state, r.detail || '', { url: r.url || undefined }); setMeta(clickedKey(ep, id), ''); if (r.state === 'published') await comment(ep, pj, id); }
    else { setTask(ep.id, id, 'awaiting_user', r.reason); await notify(`⚠️ ${ep.name}\n${NAMES[id]} 没能自动提交：${r.reason}`); }
  } catch (e) { setTask(ep.id, id, 'awaiting_user', `自动步骤出错：${e.message}`); await notify(`⚠️ ${ep.name}\n${NAMES[id]} 自动步骤出错：${e.message}`); }
}

// hub submit <id> <平台>：中控卡住时，把专用 Chrome 里已经填好的发帖页单独提交一次（只限下面几家；填完按你说的停下没发的，也用它来发）
// 先查重，页面必须恰好一个，然后走和自动流程一样的 after()：存档截图 → 核对 → 点一次 → 记状态
const SUBMIT_PAGES = {
  instagram: [/instagram\.com/, `!!document.querySelector('[role=dialog] [contenteditable=true]')`],
  threads: [/threads\.(com|net)/, `!![...document.querySelectorAll('div[role=dialog]')].find(d=>d.querySelector('[contenteditable=true]')&&d.querySelector('video'))`],
  youtube: [/studio\.youtube\.com/, `!!document.querySelector('ytcp-uploads-dialog')`],
  x: [/(x|twitter)\.com/, `!!(document.querySelector('[data-testid=tweetTextarea_0]')||document.querySelector('[role=dialog] textarea'))`],
  tiktok: [/tiktok\.com\/tiktokstudio\/upload/, `!!${TT_BOX}`],
};
const refuse = (m) => Object.assign(new Error(m), { quiet: true });   // 拒绝提交是正常保护，不发飞书
// 查重抛错，或 YouTube 列表根本没读到：停在待你点发布，不当成「没有重复」继续上传。
async function holdUnchecked(ep, id, why, verb = '没有上传') {
  const retry = verb === '没有上传' ? `用 hub run --force${NO_PUBLISH} 重跑` : '再跑一次 hub submit';
  const detail = `查重失败，${verb}：${String(why || '没有结果').replace(/\s+/g, ' ').slice(0, 180)}。确认线上没有重复后，${retry}`;
  setTask(ep.id, id, 'awaiting_user', detail);
  console.log(`${NAMES[id] || id} ${detail}`);
  await notify(`⚠️ ${ep.name}\n${NAMES[id] || id} ${detail}`);
}
async function lookupExisting(ep, id, fn, { verb = '没有上传', fail } = {}) {
  try {
    const value = await fn();
    const why = fail && fail(value);
    if (why) { await holdUnchecked(ep, id, why, verb); return { ok: false }; }
    return { ok: true, value };
  } catch (e) {
    await holdUnchecked(ep, id, (e && e.message) || e, verb);
    return { ok: false };
  }
}
async function submitOne() {
  const ep = getEpisode(args[1]), id = args[2];
  if (!ep) throw refuse('没有这一期，先 hub status 看 id');
  if (!SUBMIT_PAGES[id]) throw refuse(`hub submit 只支持 ${Object.keys(SUBMIT_PAGES).join(' / ')}；国内平台由你自己点发布`);
  const pj = loadProject(ep.dir), p = pj.platforms[id];
  if (!p || p.skip) throw refuse(`publish.json 里没有 ${id}，或已设 skip`);
  const t = getTask(ep.id, id);
  if (t && ['scheduled', 'published'].includes(t.state)) throw refuse(`${NAMES[id]} 已经是「${STATE_CN[t.state]}」，不再提交`);
  // 填写时报过错的，提交前的核对查不全（标签、内容披露这些不再读一遍），不代点。上传超时不算填写错误，后来传完了可以提交
  if (['youtube', 'tiktok'].includes(id) && t && t.state === 'failed' && t.detail !== '上传超时') throw refuse(`${NAMES[id]} 填写时有错误「${t.detail}」，没有提交。在页面上改好后请自己点发布`);
  await drv.ensure();
  const held = holdPublishLock(ep.id);
  try {
  if (id === 'instagram') { const r = await lookupExisting(ep, id, () => igExisting(p.caption, pj.schedule), { verb: '没有提交' }); if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`); if (r.value) throw refuse('Instagram 上已经有这一期（定时内容或主页），不再提交'); }
  if (id === 'x') { const r = await lookupExisting(ep, id, () => xExisting(p.text), { verb: '没有提交' }); if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`); if (r.value) throw refuse('X 上已经有这条，不再提交'); }
  if (id === 'threads') { const r = await lookupExisting(ep, id, () => threadsExisting(p.text), { verb: '没有提交' }); if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`); if (r.value) throw refuse('Threads 主页上已经有这条，不再提交'); }
  if (id === 'youtube') {
    const r = await lookupExisting(ep, id, () => ytRows(p.title), { verb: '没有提交', fail: (rows) => rows == null ? 'YouTube Studio 列表没读到' : '' });
    if (!r.ok) throw refuse(`${NAMES[id]} 查重失败，没有提交`);
    if (r.value.length > 1 || r.value.some(row => !ytDraft(row))) throw refuse(`YouTube Studio 里已有：${r.value.join('；')}，不再提交`);
  }
  const [re, ready] = SUBMIT_PAGES[id], cands = [];
  for (const tab of await drv.adoptTabs(re)) if (await drv.evaluate(tab, ready).catch(() => false)) cands.push(tab);
  if (cands.length !== 1) throw refuse(`专用 Chrome 里填好的 ${NAMES[id]} 发帖页有 ${cands.length} 个，要恰好 1 个才提交`);
  log(ep.id, id, 'manual-submit', `tab ${cands[0]}`);
  await after(ep, pj, id, { state: 'filled', tabId: cands[0] }, { asked: true });
  const now = getTask(ep.id, id), done = ['scheduled', 'published'].includes(now.state), note = done ? commentNote(ep, pj, id) : '';
  console.log(`${NAMES[id]}：${STATE_CN[now.state] || now.state}${now.detail ? `（${now.detail}）` : ''}${note && `\n${note}`}`);
  if (done) await notify(`✅ ${ep.name}\n${NAMES[id]}（hub submit）：${STATE_CN[now.state]}${now.detail ? `，${now.detail}` : ''}${note && `\n${note}`}`);
  await board({ site: false }).catch(() => {});
  } finally { held.release(); }
}

async function run() {
  const dir = path.resolve(args[1] || '');
  if (!fs.existsSync(path.join(dir, 'publish.json'))) throw new Error(`${dir} 里没有 publish.json`);
  const selected = opt('--only');
  const only = selected ? selected.split(',') : null;
  // 只读销售站不是发布目标，不需要调用发布助手校验。
  if (only?.every(id => !canPublish(id))) { console.log('没有要跑的平台。'); return; }
  const v = await validateProject(dir);
  if (!v.ok) throw new Error(`校验没通过：\n${v.text.slice(-800)}`);
  const pj = loadProject(dir), ep = { id: pj.id, episode: pj.episode, name: pj.name, dir, schedule: pj.schedule || null };
  upsertEpisode(ep); saveSnapshot(ep.id, pj, true);
  const force = args.includes('--force');
  let todo = Object.keys(pj.platforms).filter(id => canPublish(id) && !pj.platforms[id].skip && (!only || only.includes(id)));
  // 停用的平台：直接标跳过，不参与这一轮
  const off = todo.filter(id => DISABLED.has(id));
  for (const id of off) setTask(ep.id, id, 'skipped', '已在系统里停用');
  if (off.length) { todo = todo.filter(id => !DISABLED.has(id)); console.log(`已停用、跳过：${off.map(i => NAMES[i]).join('、')}`); }
  // 知识站已停用（系统页开关）：不进这一轮
  if (!SITE && todo.includes('zsz')) { setTask(ep.id, 'zsz', 'skipped', '已在系统里停用'); todo = todo.filter(i => i !== 'zsz'); console.log('知识站已停用，跳过'); }
  // 知识站传完就自动上线，X 长文由守护进程到点发，都没有「停在发布前」这一步：说了不发布就不开始
  for (const id of todo.filter(i => saidNo(pj, i) && (i === 'zsz' || pj.platforms[i].mode === 'article+quote'))) {
    todo = todo.filter(i => i !== id);
    if (!['scheduled', 'published'].includes((getTask(ep.id, id) || {}).state)) setTask(ep.id, id, 'awaiting_user', `${HOLD}：这一家填好就等于发出去，所以没有开始。要发就去掉 publish:false，用 hub run --force 重跑`);
  }
  // X 长文模式（长文 + 视频帖引用长文）：不走插件填写，定时前 25 分钟由守护进程调长文脚本
  if (todo.includes('x') && pj.platforms.x.mode === 'article+quote') {
    if (!articleOn()) throw new Error('这期 X 是长文模式，只在作者自己的本地插件环境里可用；把 publish.json 里 X 的 mode 去掉，按普通视频帖发');
    todo = todo.filter(i => i !== 'x');
    if (!LOCKED.includes((getTask(ep.id, 'x') || {}).state)) setTask(ep.id, 'x', 'scheduled', '长文模式：定时前 25 分钟由麦田启动长文脚本（长文 + 视频帖引用长文）');
  }

  // 防重 1：库里已经到位的不再跑
  const locked = todo.filter(id => LOCKED.includes((getTask(ep.id, id) || {}).state));
  if (locked.length && !force) { console.log(`已到位、跳过：${locked.map(i => NAMES[i]).join('、')}（确实要重跑加 --force）`); todo = todo.filter(i => !locked.includes(i)); }
  if (!todo.length) { console.log('没有要跑的平台。\n' + table(ep.id)); return; }

  await drv.ensure();
  if (await drv.busy()) throw new Error('插件里还有一轮在跑，等它结束或先停掉');

  // 防重 2：同一期同一时间只有一个进程能上传（daemon、手工 hub run、网页拉起的 hub run）
  let lockLost = null, loggedOut = [];
  const held = holdPublishLock(ep.id, { onLost(e) { lockLost = e; } });
  try {
  // 防重 3：平台上已经有了的不再跑。查重失败则停住，不当成没有重复。
  if (todo.includes('x')) { const r = await lookupExisting(ep, 'x', () => xExisting(pj.platforms.x.text)); if (!r.ok) todo = todo.filter(i => i !== 'x'); else if (r.value) { setTask(ep.id, 'x', r.value.state, r.value.detail, { url: r.value.url }); todo = todo.filter(i => i !== 'x'); console.log('X 上已经有这条，跳过'); } }
  if (todo.includes('youtube')) { const r = await lookupExisting(ep, 'youtube', () => ytRows(pj.platforms.youtube.title), { fail: (rows) => rows == null ? 'YouTube Studio 列表没读到' : '' }); if (!r.ok) todo = todo.filter(i => i !== 'youtube'); else if (r.value.length) {
    const rows = r.value;
    todo = todo.filter(i => i !== 'youtube');
    const url = (rows[0].match(/https:\S+/) || [])[0];
    if (ytSettled(rows)) setTask(ep.id, 'youtube', ytTimed(rows[0]) ? 'scheduled' : 'published', rows[0].replace(/ https:\S+/, ''), { url });
    else { setTask(ep.id, 'youtube', 'awaiting_user', `Studio 里已有 ${rows.length} 条同标题视频：${rows.join('；')}`); await notify(`⚠️ ${ep.name}\nYouTube Studio 里已有同标题视频（${rows.join('；')}），没有再上传，请先处理`); }
  } }
  if (todo.includes('instagram')) { const r = await lookupExisting(ep, 'instagram', () => igExisting(pj.platforms.instagram.caption, pj.schedule)); if (!r.ok) todo = todo.filter(i => i !== 'instagram'); else if (r.value) { const e = r.value; setTask(ep.id, 'instagram', e.count > 1 ? 'awaiting_user' : e.state, e.detail, { url: e.url }); todo = todo.filter(i => i !== 'instagram'); console.log('Instagram 上已经有这一期，跳过'); if (e.count > 1) await notify(`⚠️ ${ep.name}\nInstagram ${e.detail}，请去定时内容里删掉多余的`); } }
  if (todo.includes('tiktok')) { const r = await lookupExisting(ep, 'tiktok', () => ttRows(pj.platforms.tiktok.caption), { fail: (rows) => rows == null ? 'TikTok Studio 作品列表没读到' : '' }); if (!r.ok) todo = todo.filter(i => i !== 'tiktok'); else if (r.value.length) {
    const [e] = r.value, one = r.value.length === 1 && e.state !== '处理中';
    todo = todo.filter(i => i !== 'tiktok');
    setTask(ep.id, 'tiktok', one ? (e.state === '已安排' ? 'scheduled' : 'published') : 'awaiting_user', one ? `${e.state} ${e.label}` : `TikTok 上已有 ${r.value.length} 条同文案的作品：${r.value.map(x => `${x.state} ${x.label}`).join('；')}`, { url: one ? e.url : undefined });
    console.log('TikTok 上已经有这一期，跳过');
    if (!one) await notify(`⚠️ ${ep.name}\nTikTok 上已有同文案的作品，没有再上传，请先处理`);
  } }
  if (todo.includes('threads')) { const r = await lookupExisting(ep, 'threads', () => threadsExisting(pj.platforms.threads.text)); if (!r.ok) todo = todo.filter(i => i !== 'threads'); else if (r.value) { setTask(ep.id, 'threads', r.value.state, r.value.detail, { url: r.value.url }); todo = todo.filter(i => i !== 'threads'); console.log('Threads 上已经有这条，跳过'); } }
  if (todo.includes('zsz')) { const r = await lookupExisting(ep, 'zsz', () => zszCourses(pj.platforms.zsz.title), { fail: (cs) => Array.isArray(cs) ? '' : '知识站课程列表没读到' }); if (!r.ok) todo = todo.filter(i => i !== 'zsz'); else if (r.value.length) { const cs = r.value; setTask(ep.id, 'zsz', cs[0].vis === 'published' ? 'published' : 'scheduled', '后台已有同名课程', { url: SITE.courseUrl(cs[0]) }); todo = todo.filter(i => i !== 'zsz'); } }
  // 防重 4：点过发布、但列表里还没确认上的，--force 也不再传
  for (const id of todo.filter(i => getMeta(clickedKey(ep, i)))) { holdClicked(ep, id); todo = todo.filter(i => i !== id); console.log(`${NAMES[id]} 之前点过一次发布，没有再上传`); }
  // 知识站没有定时：建课转码完就直接上线、发 VIP 群通知。定时发布的期推迟到定时前 ZSZ_LEAD 分钟由守护进程建课
  //（2026-11-12 第 37 期提前将近一天上线）
  if (todo.includes('zsz') && !args.includes('--now') && pj.schedule && Date.parse(pj.schedule) - Date.now() > (ZSZ_LEAD + 10) * 60000) {
    setTask(ep.id, 'zsz', 'pending', `定时前 ${ZSZ_LEAD} 分钟自动建课（知识站没有定时，转码完即上线）`);
    todo = todo.filter(i => i !== 'zsz');
    console.log(`知识站推迟到定时前 ${ZSZ_LEAD} 分钟由守护进程上传`);
  }
  if (!todo.length) { await notify(`📋 ${ep.name}\n本轮没有需要现在上传的平台\n${table(ep.id)}`); return; }

  for (const id of todo) setTask(ep.id, id, 'pending', '');
  // 开跑前先查登录（2026-11-15 视频号到开跑才发现掉线，扫码耽误十几分钟）：掉线的立刻发飞书，其他平台照跑，扫完码本轮末尾自动补跑
  try {
    await drv.ensure();
    const lr = await drv.checkLogin(todo.filter(i => i !== 'zsz'));
    // 登录着但认不出发布页（网页改版）：记异常、不进这一轮，也不让麦当去扫码
    const changed = todo.filter(i => i !== 'zsz' && lr[i] && !lr[i].ok && lr[i].changed);
    for (const id of changed) setTask(ep.id, id, 'failed', lr[id].reason);
    if (changed.length) { todo = todo.filter(i => !changed.includes(i)); await notify(`❌ ${ep.name}\n${changed.map(i => `${NAMES[i]}：${lr[i].reason}`).join('\n')}\n适配器要更新，这一期先手动发${helpTip()}`); }
    loggedOut = todo.filter(i => i !== 'zsz' && lr[i] && !lr[i].ok);
    if (loggedOut.length) await notify(`🔑 ${ep.name}\n这些平台没登录：${loggedOut.map(i => NAMES[i]).join('、')}\n请现在在专用 Chrome 里扫码，其他平台先跑；扫完 20 分钟内会自动补跑\n${loggedOut.map(i => LOGIN_PAGES[i]).join('\n')}`);
  } catch (e) { console.error('开跑前登录检查出错：' + e.message); }
  // 没登录的平台不进这一轮的批次：不再白等 60 秒上传页，也不拖后面的平台（2026-12-22 第 48 期）
  for (const id of loggedOut) setTask(ep.id, id, 'not_logged_in', '开跑前检查没登录，扫码后自动补跑');
  todo = todo.filter(i => !loggedOut.includes(i));
  await notify(`🚀 开始发布：${ep.name}\n定时：${pj.schedule ? pj.schedule.replace('T', ' ').slice(0, 16) : '立即'}\n本轮：${todo.map(i => NAMES[i]).join('、')}\n顺序：${BATCHES().map(b => b.filter(i => todo.includes(i)).map(i => NAMES[i]).join('+')).filter(Boolean).join(' → ')}`);

  const pending = [];
  for (const b of BATCHES()) {
    const batch = b.filter(i => todo.includes(i));
    if (!batch.length) continue;
    if (lockLost) throw lockLost;
    held.touch();
    let res;
    try { res = await runBatch(ep, pj, batch); }
    catch (e) { for (const id of batch) setTask(ep.id, id, 'failed', e.message); await notify(`❌ ${ep.name}\n${batch.map(i => NAMES[i]).join('、')} 这一批没跑起来：${e.message}${helpTip()}`); continue; }
    for (const id of batch) if (res[id]) pending.push(after(ep, pj, id, res[id]).then(async () => {
      const t = getTask(ep.id, id);
      if (['awaiting_user', 'scheduled', 'published'].includes(t.state)) await notify(`${t.state === 'awaiting_user' ? '👉' : '✅'} ${ep.name}\n${NAMES[id]}：${STATE_CN[t.state]}${t.detail ? `，${t.detail}` : ''}${t.url ? `\n${t.url}` : ''}`);
    }));
  }
  await Promise.all(pending);
  const talk = COMMENT_SITES.filter(id => todo.includes(id) && wantsComment(ep, pj, id));
  await notify(`📋 ${ep.name} 本轮结束\n${table(ep.id)}${talk.length ? `\n💬 ${talk.map(id => NAMES[id]).join('、')} 的评论等视频公开后再发：守护进程开着会自动发；没开的话，公开后运行 hub comment ${ep.id}` : ''}`);
  await board({ site: false });
  } finally { held.release(); }
  // 补跑开跑时没登录的平台：先放开发布锁，别的 hub run / submit 可以照常进来；
  // 每分钟查一次登录，最多 20 分钟，登录上了才重新拿锁补跑（2026-12-22 第 48 期这里占着锁干等了 20 分钟）
  await retryLoggedOut(ep, pj, loggedOut);
}

async function retryLoggedOut(ep, pj, loggedOut) {
  let retry = loggedOut.filter(i => getTask(ep.id, i)?.state === 'not_logged_in');
  for (let k = 0; retry.length && k < 20; k++) {
    await drv.sleep(60000);
    retry = retry.filter(i => getTask(ep.id, i)?.state === 'not_logged_in');   // 别的进程已经补跑过的不再管
    if (!retry.length) break;
    const lr = await drv.checkLogin(retry).catch(() => ({}));
    const ok = retry.filter(i => lr[i] && lr[i].ok);
    if (!ok.length) continue;
    let held; try { held = holdPublishLock(ep.id); } catch { continue; }   // 有别的进程在发这一期：下一分钟再试
    try {
      if (await drv.busy()) continue;
      retry = retry.filter(i => !ok.includes(i));
      let res; try { res = await runBatch(ep, pj, ok); } catch (e) { for (const id of ok) setTask(ep.id, id, 'failed', e.message); continue; }
      await Promise.all(ok.filter(id => res[id]).map(id => after(ep, pj, id, res[id]).then(async () => {
        const t = getTask(ep.id, id);
        if (['awaiting_user', 'scheduled', 'published'].includes(t.state)) await notify(`${t.state === 'awaiting_user' ? '👉' : '✅'} ${ep.name}\n${NAMES[id]}（扫码后补跑）：${STATE_CN[t.state]}${t.detail ? `，${t.detail}` : ''}${t.url ? `\n${t.url}` : ''}`);
      })));
      await board({ site: false });
    } finally { held.release(); }
  }
  if (retry.length) await notify(`⚠️ ${ep.name}\n${retry.map(i => NAMES[i]).join('、')} 20 分钟内还没登录，没补跑；登录后运行 hub run <目录> --only ${retry.join(',')}${NO_PUBLISH}`);
}

// 取链接、更新状态；写 NAS 的 发布记录.json，回填发布素材 md 头部的「已发布」行
async function sync(ep, ids, quiet = false) {
  const pj = loadProject(ep.dir);
  ids = (ids || Object.keys(pj.platforms)).filter(i => canPublish(i) && pj.platforms[i] && !pj.platforms[i].skip);
  if (!ids.length) return false;
  await drv.ensure();
  const before = table(ep.id);
  const r = await drv.links(projectOf(ep, pj), ids);
  let touchedPlat = false;
  for (const [id, v] of Object.entries(r)) {
    const state = /定时|审核|转码/.test(v.status || '') ? 'scheduled' : v.url || /已发布|已上线/.test(v.status || '') ? 'published' : null;
    const bjt = bjTime(v.time);
    if (bjt && pj.platforms[id] && /已发布|已上线|定时|审核/.test(v.status || '')) {
      pj.platforms[id].published_at = bjt;
      pj.platforms[id].published_title = pj.platforms[id].published_title || pj.platforms[id].title || pj.platforms[id].shortTitle || '';
      touchedPlat = true;
    }
    log(ep.id, id, 'links', JSON.stringify(v));
    if (state) setTask(ep.id, id, state, [v.status, v.note].filter(Boolean).join('，'), { url: v.url || undefined, publishedAt: bjt || undefined, publishedTitle: pj.platforms[id] && pj.platforms[id].published_title });
    if (state && getMeta(clickedKey(ep, id))) setMeta(clickedKey(ep, id), '');   // 点完当时没确认上，现在列表里有了
    // 平台实际记录的定时和计划不一致就报警（视频号第 36 期 15:00、第 37 期 22:00、第 4 期 20:00 都被改过）
    if (state === 'scheduled' && pj.schedule && v.time) {
      let t = typeof v.time === 'number' ? v.time : NaN;
      // 带偏移的是完整时间点，直接用；没带的是国内平台页面上的北京时间
      const m = typeof v.time === 'string' && !hasOffset(v.time) && v.time.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2}):(\d{2})/);
      if (typeof v.time === 'string' && hasOffset(v.time)) t = Date.parse(v.time);
      if (m) t = instants({ y: +m[1], m: +m[2], d: +m[3], hh: +m[4], mm: +m[5] }, 'Asia/Shanghai')[0];
      if (t && Math.abs(t - Date.parse(pj.schedule)) > 60000 && Date.now() - (+getMeta(`timewarn:${ep.id}:${id}`) || 0) > 60 * 60000 && (setMeta(`timewarn:${ep.id}:${id}`, Date.now()), true)) {
        await notify(`⚠️ ${ep.name}\n${NAMES[id]}平台上记录的定时是 ${wallText(wallTime(t, timezone()))}，计划是 ${wallText(wallTime(Date.parse(pj.schedule), timezone()))}（${timezone()}），请去作品管理改`);
      }
    }
  }
  if (touchedPlat) {
    try { fs.writeFileSync(path.join(ep.dir, 'publish.json'), JSON.stringify(pj, null, 2) + '\n'); } catch (e) { console.error('发布时间没写回工程：' + e.message); }
    saveSnapshot(ep.id, pj, true);
  }
  const tasks = getTasks(ep.id);
  try { fs.writeFileSync(path.join(ep.dir, '发布记录.json'), JSON.stringify({ updatedAt: new Date().toISOString(), platforms: Object.fromEntries(tasks.map(t => [t.platform, { name: NAMES[t.platform], state: STATE_CN[t.state] || t.state, url: t.url || '', detail: t.detail || '' }])) }, null, 2) + '\n'); } catch (e) { console.error('发布记录没写进 NAS：' + e.message); }
  try {
    const md = pj.source && path.join(os.homedir(), 'doc', pj.source);
    if (md && fs.existsSync(md)) {
      const line = '> 已发布：' + tasks.map(t => `${NAMES[t.platform]} ${STATE_CN[t.state] || t.state}${t.url ? ` ${t.url}` : ''}`).join('；') + `（发布中控 ${new Date().toLocaleString('zh-CN', { hour12: false })} 更新）  `;
      const s = fs.readFileSync(md, 'utf8');
      if (/^> 已发布：.*$/m.test(s)) fs.writeFileSync(md, s.replace(/^> 已发布：.*$/m, line));
    }
  } catch (e) { console.error('发布素材 md 没回填：' + e.message); }
  const now = table(ep.id);
  if (!quiet || now !== before) await notify(`🔗 ${ep.name} 链接和状态\n${now}`);
  if (now !== before) await board({ site: false });
  return now !== before;
}

// 采集一期的流量（只采已发布的平台），返回日报文字
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
let SKIP_METRICS = [];   // hub metrics --skip xhs：这次不采的平台
async function collectMetrics(ep) {
  const pj = loadProject(ep.dir), day = today(), lines = []; let total = 0, totalDelta = 0, any = false;
  const tasks = getTasks(ep.id).filter(t => canPublish(t.platform) && collectors[t.platform] && pj.platforms[t.platform] && t.state === 'published' && !SKIP_METRICS.includes(t.platform));
  if (!tasks.length) return null;
  await drv.ensure();
  for (const t of tasks) {
    const fn = collectors[t.platform], p = pj.platforms[t.platform];
    let m = null; try { m = await fn({ url: t.url, p, detail: t.detail }); } catch (e) { log(ep.id, t.platform, 'metrics-error', e.message); }
    if (!m) { lines.push(`${NAMES[t.platform]}：没读到`); continue; }
    saveMetric(day, ep.id, t.platform, m); any = true;
    const prev = prevMetric(ep.id, t.platform, day), d = prev && m.views != null && prev.views != null ? m.views - prev.views : null;
    total += m.views || 0; totalDelta += d || 0;
    const f = (k, v) => v == null ? '' : `｜${k} ${v}`;
    lines.push(`${NAMES[t.platform]}：播放 ${m.views ?? '-'}${d != null ? `（${d >= 0 ? '+' : ''}${d}）` : ''}${f('赞', m.likes)}${f('评', m.comments)}${f('藏', m.favorites)}${f('转', m.shares)}${Object.entries(m.extra || {}).filter(([, v]) => v).map(([k, v]) => f(k, v)).join('')}`);
    await drv.sleep(3000);   // 一个一个来，放慢
  }
  if (!lines.length) return null;
  return `【${ep.episode ? ep.episode + ' 期 ' : ''}${ep.name.split(/[｜|]/)[0]}】${any ? `全平台播放 ${total}${totalDelta ? `（较上次 +${totalDelta}）` : ''}` : ''}\n${lines.join('\n')}`;
}
async function accountMetricsReport() {
  try {
    const { collectTraffic } = await import('./account-collect.mjs');
    const results = await collectTraffic(SKIP_METRICS);
    for (const r of results) console.log(`${r.name}：${r.error ? '采集失败：' + r.error : '已采集 ' + r.count + ' 个作品'}`);
    if (!results.length) console.log('没有启用的可采集账号');
    if (results.some(r => r.error)) throw new Error('部分账号采集失败，请查看流量页');
  } catch (e) { throw Object.assign(e, { quiet: true }); }
}
async function metricsReport(list, { accounts = true } = {}) {
  // 账号作品的每日采集需单独启用；失败不能阻断旧工程日报。
  if (accounts && config.accountTrafficAuto === true) {
    try { await accountMetricsReport(); }
    catch (e) { console.error('账号作品采集失败：' + e.message); }
  }
  const parts = [];
  for (const ep of list) { const r = await collectMetrics(ep).catch((e) => `【${ep.name}】采集出错：${e.message}`); if (r) parts.push(r); }
  // 粉丝：每天一次，和流量一起采
  const fl = await collectFollowers(null, SKIP_METRICS).catch((e) => ({ 出错: e.message }));   // --skip 的平台粉丝也不采
  const flLine = Object.entries(fl).map(([p, r]) => `${NAMES[p] || p} ${r && r.total != null ? r.total.toLocaleString('en-US') : r}`).join('｜');
  await board({ cachedSales: true });
  if (parts.length) await notify(`📊 流量日报 ${today()}\n\n粉丝：${flLine}\n\n${parts.join('\n\n')}${config.board ? `\n\n看板：${config.board.url}` : ''}`);
  else console.log('没有已发布的平台可采集');
}

async function doctor(publishPlatforms) {
  pluginDir();   // 引擎目录配错了，在开浏览器之前就报清楚
  console.log(engineLabel());
  await drv.ensure();
  const only = opt('--only') ? opt('--only').split(',').filter(id => LOGIN_PAGES[id]) : null;
  const ids = (publishPlatforms || only || ALL()).filter(canPublish);
  const r = await drv.checkLogin(ids);
  const lines = ids.map(id => `${NAMES[id]}：${r[id] && r[id].ok ? '✅ 已登录，上传页正常' : `❌ ${r[id] ? r[id].reason : '没有结果'}`}`);
  const bad = ids.filter(id => !(r[id] && r[id].ok));
  // 状态落盘，给网页「系统 → 平台」和顶栏的灯用（不再只看 keepAlive 那一家）
  const day = new Date().toLocaleDateString('zh-CN');
  for (const id of ids) {
    const ok = !!(r[id] && r[id].ok);
    setMeta(`login:${id}`, ok ? 'ok' : 'out');
    setMeta(`loginReason:${id}`, ok ? '' : (r[id] ? r[id].reason : '没有结果'));
    setMeta(`loginDay:${id}`, day);
  }
  console.log(lines.join('\n'));
  if (!args.includes('--quiet') && (args.includes('--notify') || bad.length)) await notify(`🩺 发布中控体检（${drv.mode === 'plugin' ? '插件方式' : '专用 Chrome'}）\n${lines.join('\n')}${bad.length ? helpTip() : ''}`);
  return bad;
}

// NAS 没挂上就试着挂一次（用钥匙串里存的密码），返回是否可读
async function ensureNas() {
  const ok = () => { try { fs.accessSync(config.rootPath); return true; } catch { return false; } };
  if (ok()) return true;
  // 2026-11-14：NAS 掉线重连后，macOS 有时把它挂到「…-1」，原路径就读不到了（封面全挂、NAS 灯变红）。
  // 发现同一个共享挂在带后缀的路径上，先卸掉再按原路径挂回来
  try {
    const vol = config.rootPath.split('/').slice(0, 3).join('/');   // /Volumes/<共享名>
    for (const alt of fs.readdirSync('/Volumes').filter(n => n.startsWith(path.basename(vol) + '-')).map(n => '/Volumes/' + n)) {
      if (fs.existsSync(path.join(alt, path.relative(vol, config.rootPath)))) { console.log(`NAS 挂到了 ${alt}，卸掉重挂`); execFileSync('diskutil', ['unmount', alt], { stdio: 'pipe', timeout: 20000 }); }
    }
  } catch (e) { console.error('处理 NAS 挂载点出错：' + e.message); }
  if (config.nasUrl) { try { execFileSync('osascript', ['-e', `with timeout of 20 seconds\nmount volume "${config.nasUrl}"\nend timeout`], { stdio: 'pipe', timeout: 25000 }); } catch {} }
  return ok();
}

// X 长文模式（作者自用）：需要 config.plugin = 'local' 且本地插件目录里有 tools/x-article-quote.mjs
const articleOn = () => config.plugin === 'local' && !!config.pluginDir && fs.existsSync(path.join(config.pluginDir, 'tools/x-article-quote.mjs'));
// 到点前启动插件仓库里的 tools/x-article-quote.mjs（走日常 Chrome 里插件的开发桥）
const extId = () => config.extensionId || [...crypto.createHash('sha256').update(path.resolve(config.pluginDir)).digest('hex').slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
function startArticleJob(ep, pj) {
  const x = pj.platforms.x, dir = ep.dir, logf = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data', `x-article-${ep.id}.log`);
  const textf = path.join(path.dirname(logf), `x-article-${ep.id}.txt`); fs.writeFileSync(textf, x.text || '');
  try { execFileSync('lsof', ['-iTCP:8765', '-sTCP:LISTEN'], { stdio: 'pipe' }); }
  catch { spawn(process.execPath, ['tools/bridge-server.mjs'], { cwd: config.pluginDir, detached: true, stdio: 'ignore' }).unref(); }
  try { execFileSync('open', ['-g', '-a', 'Google Chrome', `chrome-extension://${extId()}/sidepanel.html`], { stdio: 'pipe' }); } catch {}
  const out = fs.openSync(logf, 'a');
  spawn('caffeinate', ['-dims', process.execPath, path.join(config.pluginDir, 'tools/x-article-quote.mjs'), '--draft', x.article, '--video', path.join(dir, pj.video || '成片.mp4'),
    '--text', textf, '--at', pj.schedule, '--prep', '20', '--hub-id', ep.id], { cwd: config.pluginDir, detached: true, stdio: ['ignore', out, out], env: { ...process.env, PUBLISH_HUB: path.resolve(path.dirname(logf), '..') } }).unref();
  log(ep.id, 'x', 'article-job', `启动长文脚本，日志 ${logf}`);
}

// 分发计划：登记一期但不跑，平台状态都是「计划中」。hub run 时照常开跑
function planDir(dir) {
  const pj = loadProject(dir);
  if (getEpisode(pj.id)) return null;
  upsertEpisode({ id: pj.id, episode: pj.episode, name: pj.name, dir, schedule: pj.schedule || null }); saveSnapshot(pj.id, pj);
  for (const id of Object.keys(pj.platforms).filter(canPublish)) {
    const off = DISABLED.has(id);
    setTask(pj.id, id, pj.platforms[id].skip || off ? 'skipped' : 'planned', pj.platforms[id].skip ? String(pj.platforms[id].skip).slice(0, 80) : off ? '已在系统里停用' : '');
  }
  log(pj.id, '', 'plan', dir); return pj.name;
}
// 扫 rootPath 下三层以内的 publish.json：定时在未来、还没登记的，自动进计划
function scanPlans() {
  const out = [], walk = (d, depth) => {
    let ents = []; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    if (ents.some(e => e.name === 'publish.json')) {
      try { const pj = loadProject(d); if (pj.schedule && Date.parse(pj.schedule) > Date.now() && !getEpisode(pj.id)) { const n = planDir(d); if (n) out.push(n); } } catch {}
      return;
    }
    if (depth < 3) for (const e of ents) if (e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_')) walk(path.join(d, e.name), depth + 1);
  };
  walk(config.rootPath, 0); return out;
}

// 销售同步和例行巡检各自计时；定时发布保留独立检查。
async function daemon() {
  watchScheduleFile();
  if (!process.env.HUB_NO_WEB && config.web) { const { startWeb } = await import('./web.mjs'); startWeb(); }
  console.log(`发布中控守护进程启动（${drv.mode}）`);
  // 开机后 NAS 往往比守护进程晚挂上：等一等，自己挂一次（密码在钥匙串里），5 分钟还不行再报警
  { let ok = false; for (let i = 0; i < 10 && !(ok = await ensureNas()); i++) await drv.sleep(30000);
    if (ok) console.log('NAS 可读'); else await notify('⚠️ 麦田守护进程启动 5 分钟后仍读不到 NAS（已尝试自动挂载），取链接和封面会失败，请检查 NAS 是否开机'); }
  const MIN = 60000, every = (key, ms) => { const last = +getMeta(key) || 0; if (Date.now() - last < ms) return false; setMeta(key, Date.now()); return true; };
  // Only deferred course uploads and X articles have short publication windows.
  const timedTasks = db.prepare(`SELECT e.*, t.platform FROM tasks t JOIN episodes e ON e.id = t.episode_id
    WHERE e.schedule IS NOT NULL AND ((t.platform = 'zsz' AND t.state = 'pending') OR (t.platform = 'x' AND t.state = 'scheduled')) ORDER BY e.schedule`);
  let courseWorker = null;
  async function watchPublications() {
    for (;;) {
      let next = Date.now() + 5 * MIN;
      try {
        for (const ep of timedTasks.all()) {
          const sched = Date.parse(ep.schedule), now = Date.now();
          if (!Number.isFinite(sched) || DISABLED.has(ep.platform) || !canPublish(ep.platform)) continue;
          if (ep.platform === 'zsz') {
            if (!SITE || now - Date.parse(ep.created_at) > 14 * 86400e3 || now >= sched + 6 * 60 * MIN) continue;
            const due = sched - ZSZ_LEAD * MIN;
            if (now < due) { next = Math.min(next, due); continue; }
            if (courseWorker || !every(`zszrun:${ep.id}`, 20 * MIN)) continue;
            log(ep.id, 'zsz', 'deferred-run', '定时前自动建课');
            courseWorker = spawn(process.execPath, [process.argv[1], 'run', ep.dir, '--only', 'zsz'], { stdio: 'inherit', timeout: 40 * MIN });
            courseWorker.once('error', e => console.error('知识站建课出错：' + e.message));
            courseWorker.once('close', () => { courseWorker = null; });
          } else {
            if (now > sched + 20 * MIN || getMeta(`xart:${ep.id}`) || !articleOn()) continue;
            const due = sched - 25 * MIN;
            if (now < due) { next = Math.min(next, due); continue; }
            let pj; try { pj = loadProject(ep.dir); } catch { continue; }
            if (pj.platforms.x?.mode !== 'article+quote' || saidNo(pj, 'x')) continue;
            setMeta(`xart:${ep.id}`, now); startArticleJob(ep, pj);
            await notify(`🕕 ${ep.name}\nX：启动长文脚本，${new Date(sched).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5)} 发长文，再发引用长文的视频帖`);
          }
        }
      } catch (e) { console.error('定时发布检查出错：' + e.message); }
      await drv.sleep(Math.max(0, next - Date.now()));
    }
  }
  // 国内平台填好、等麦当点发布的 2 小时内，每 5 分钟去作品管理取一次状态，点完很快就能在看板上看到。
  // 不更频繁：小红书只能低频读页面（2026-12-22 第 48 期点完要等整轮结束甚至一小时才同步）
  async function watchAwaiting() {
    for (;;) {
      await drv.sleep(5 * MIN);
      try {
        for (const ep of episodes()) {
          const ids = getTasks(ep.id).filter(t => t.state === 'awaiting_user' && (config.manual.includes(t.platform) || (t.detail || '').startsWith(HOLD)) && canPublish(t.platform)
            &&Date.now() - Date.parse(t.updated_at) < 2 * 60 * MIN).map(t => t.platform);
          if (!ids.length) continue;
          let held; try { held = holdPublishLock(ep.id); } catch { continue; }   // 这一期正在发：不去抢页面
          try {
            await sync(ep, ids, true);
            const done = getTasks(ep.id).filter(t => ids.includes(t.platform) && t.state !== 'awaiting_user');
            if (done.length) { await notify(`✅ ${ep.name}\n${done.map(t => `${NAMES[t.platform]}：${STATE_CN[t.state]}`).join('、')}`); await board({ site: false }); }
          } catch (e) { console.error('等你点发布的同步出错：' + e.message); }
          finally { held.release(); }
        }
      } catch (e) { console.error('等你点发布的同步出错：' + e.message); }
    }
  }
  // Publication preflight must not depend on the configurable routine cadence.
  async function watchEveningPreflight() {
    for (;;) {
      try {
        if (every('scanPlans', 30 * MIN)) {
          const n = scanPlans();
          if (n.length) await notify(`🗓 分发计划新增 ${n.length} 期\n${n.join('\n')}`);
        }
          // 发布前一晚 20 点后：第二天要发、还没开跑的期，先查一遍登录，掉线的今晚就扫码
          for (const ep of episodes()) {
            const sched = ep.schedule ? Date.parse(ep.schedule) : 0;
            if (!sched || !eveningCheckDue(sched, Date.now(), Date.now() + 5 * MIN)) continue;
            if (getMeta(`eve:${ep.id}`)) continue;
            const planned = getTasks(ep.id).filter(t => t.state === 'planned').map(t => t.platform);
            const targets = ALL().filter(id => planned.includes(id));
            if (!targets.length) continue;
            setMeta(`eve:${ep.id}`, Date.now());
            const bad = await doctor(targets).catch(() => null);
            if (bad && !bad.length) await notify(`🌙 ${ep.name}\n定于 ${ep.schedule.replace('T', ' ').slice(0, 16)} 发布，${targets.length} 个平台登录都正常`);
            else if (bad) await notify(`🌙 ${ep.name}\n定于 ${ep.schedule.replace('T', ' ').slice(0, 16)} 发布，请提前登录这些平台：${bad.map(i => NAMES[i]).join('、')}`);
          }
      } catch (e) { console.error('发布前检查出错：' + e.message); }
      await drv.sleep(5 * MIN);
    }
  }
  async function checkDaemon() {
    if (!(await ensureNas()) && every('nasAlert', 60 * MIN)) await notify('⚠️ 麦田读不到 NAS，已尝试自动挂载但没成功');
    for (const ep of episodes()) {
      const sched = ep.schedule ? Date.parse(ep.schedule) : 0;
      if (Date.now() - Math.max(Date.parse(ep.created_at), sched || 0) > 14 * 86400e3) continue;   // 定在两周以后的，到时候也要查
      const tasks = getTasks(ep.id).filter(t => canPublish(t.platform)); if (!tasks.length) continue;
      // 已建的课复查是否真正上线
      const zt = tasks.find(t => t.platform === 'zsz');
      if (SITE && zt && zt.state === 'scheduled' && every(`zszcheck:${ep.id}`, 10 * MIN)) {
        const pj0 = loadProject(ep.dir); const cs = await zszCourses(pj0.platforms.zsz.title).catch(() => []);
        if (cs.length === 1 && cs[0].vis === 'published') { setTask(ep.id, 'zsz', 'published', '已上线', { url: SITE.courseUrl(cs[0]) }); await notify(`✅ ${ep.name}\n知识站：已上线`); }
      }
      const waiting = tasks.filter(t => t.state === 'awaiting_user');
      const unsettled = tasks.filter(t => t.state === 'scheduled' || (t.state === 'published' && !t.url && t.platform !== 'channels'));
      if (waiting.length && every(`remind:${ep.id}`, 20 * MIN)) {
        const changed = await sync(ep, waiting.map(t => t.platform), true).catch(() => false);
        const still = getTasks(ep.id).filter(t => canPublish(t.platform) && t.state === 'awaiting_user' && !(t.detail || '').startsWith(HOLD));   // 你说了先不发布的不催
        if (still.length && !changed) await notify(`⏰ ${ep.name}\n还在等你点发布：${still.map(t => `${NAMES[t.platform]}${t.detail && t.detail.startsWith('查重失败') ? `（${t.detail.slice(0, 80)}）` : ''}`).join('、')}${sched ? `\n定时时间 ${ep.schedule.replace('T', ' ').slice(0, 16)}` : ''}`);
      }
      if (unsettled.length && linkCheckDue(sched, Date.parse(ep.created_at), Number(getMeta(`sync:${ep.id}`)), Date.now()) && every(`sync:${ep.id}`, 30 * MIN)) {
        await sync(ep, unsettled.map(t => t.platform), true).catch((e) => console.error('sync 出错：' + e.message));
        const left = getTasks(ep.id).filter(t => canPublish(t.platform) && t.state === 'scheduled');
        if (!left.length && !getMeta(`done:${ep.id}`)) { setMeta(`done:${ep.id}`, 1); await notify(`🎉 ${ep.name}\n全部平台已发布\n${table(ep.id)}`); }
      }
      await dueComments(ep, (k) => every(k, 30 * MIN)).catch((e) => console.error('发评论出错：' + e.message));
    }
    // 新发的一期头三天加密采样（每 6 小时一次），之后回到每天一次
    for (const ep of episodes()) {
      const pub = Date.parse(ep.schedule || ep.created_at); if (!(Date.now() > pub + 30 * MIN && Date.now() < pub + 72 * 3600e3)) continue;
      if (!getTasks(ep.id).some(t => t.state === 'published') || !every(`sample:${ep.id}`, (config.sampleHours || 6) * 60 * MIN)) continue;
      await collectMetrics(ep).catch((e) => console.error('加密采样出错：' + e.message));
    }
    // 登录保活：定期打开一下后台首页（视频号的扫码登录过期快），掉线就提醒，并记下每次保持了多久
    for (const id of config.keepAlive || []) {
      if (DISABLED.has(id) || !canPublish(id)) continue;
      if (!every(`keep:${id}`, (config.keepAliveMinutes || 60) * MIN)) continue;
      const ok = await drv.withTab(LOGIN_PAGES[id], async (t) => !/login|passport|signin/i.test((await chrome.tabs.get(t)).url) && !(await drv.evaluate(t, `/扫码登录/.test(document.body.innerText) && /验证码登录|密码登录/.test(document.body.innerText)`).catch(() => false)), { wait: 12000 }).catch(() => null);
      if (ok === null) continue;
      const was = getMeta(`login:${id}`);
      if (ok && was !== 'ok') { setMeta(`login:${id}`, 'ok'); setMeta(`loginReason:${id}`, ''); setMeta(`loginSince:${id}`, Date.now()); }
      if (!ok && was !== 'out') {
        const since = +getMeta(`loginSince:${id}`) || 0; setMeta(`login:${id}`, 'out');
        // 原因直接挂到平台状态上（系统页那一行动显示），不只留在「最近动态」里
        setMeta(`loginReason:${id}`, since ? `登录过期，这次保持了 ${((Date.now() - since) / 3600e3).toFixed(1)} 小时` : '登录过期，请重新扫码');
        log('', id, 'login-expired', since ? `保持了 ${((Date.now() - since) / 3600e3).toFixed(1)} 小时` : '');
        await notify(`🔑 ${NAMES[id]}登录过期了${since ? `（这次保持了 ${((Date.now() - since) / 3600e3).toFixed(1)} 小时）` : ''}\n发布前请在专用 Chrome 里重新扫码：${LOGIN_PAGES[id]}`);
      }
    }
    // 每天上午 10 点后采一次流量（最近 30 天的期数）
    const metricsDay = latestDailyDay(10);
    if ((getMeta('metricsCutoffDay') || getMeta('metricsDay')) !== metricsDay) {
      setMeta('metricsCutoffDay', metricsDay); setMeta('metricsDay', latestDailyDay(0));
      await metricsReport(episodes().filter(e => Date.now() - Date.parse(e.created_at) < 30 * 86400e3)).catch((e) => console.error('流量采集出错：' + e.message));
      // 采完流量：到第 1/3/7 天的期出复盘卡片，周一出周报（每条只发一次）
      try { const R = await import('./review.mjs'); for (const t of R.due((k) => { if (getMeta(k)) return false; setMeta(k, Date.now()); return true; })) await notify(t); }
      catch (e) { console.error('复盘出错：' + e.message); }
    }
    // 每天上午体检一次，有平台掉线才通知
    const day = latestDailyDay(9);
    if ((getMeta('doctorCutoffDay') || getMeta('doctorDay')) !== day) {
      setMeta('doctorCutoffDay', day); setMeta('doctorDay', latestDailyDay(0));
      await doctor().catch((e) => console.error('体检出错：' + e.message));
    }
  }
  await Promise.all([
    watchSchedule('sales', () => SITE?.salesOnly, syncScheduledSales, e => console.error('小鹅通销售同步出错：' + e.message)),
    watchSchedule('daemon', () => true, checkDaemon, e => console.error('守护检查出错：' + e.message)),
    watchPublications(),
    watchEveningPreflight(),
    watchAwaiting(),
  ]);
}

let code = 0;
try {
  if (cmd === 'run') await run();
  else if (cmd === 'submit') await submitOne();
  else if (cmd === 'comment') await commentCommand();
  else if (cmd === 'retro-comment') await retroCommentCommand();
  else if (cmd === 'sync') { const ep = getEpisode(args[1]); if (!ep) throw new Error('没有这一期，先 hub status 看 id'); await sync(ep, opt('--only') ? opt('--only').split(',') : null); }
  else if (cmd === 'doctor') await doctor();
  else if (cmd === 'board') { await drv.ensure(); const r = await boardSync(); console.log(JSON.stringify(r)); }
  else if (cmd === 'review') {   // hub review <id> [天数]：看某一期发布 N 天的复盘（加 --notify 发飞书）
    const R = await import('./review.mjs'); const ep = getEpisode(args[1]); if (!ep) throw new Error('没有这一期，先 hub status 看 id');
    const t = R.reviewText(R.review(ep, +(args[2] && !args[2].startsWith('--') ? args[2] : 1))); console.log(t); if (args.includes('--notify')) await notify(t);
  }
  else if (cmd === 'weekly') { const R = await import('./review.mjs'); const w = R.weekly(); console.log(w.text); if (args.includes('--notify')) await notify(w.text); }
  else if (cmd === 'metrics') { if (opt('--skip')) SKIP_METRICS = opt('--skip').split(','); const id = args[1] && !args[1].startsWith('--') ? args[1] : null; const list = id ? [getEpisode(id)].filter(Boolean) : episodes().filter(e => Date.now() - Date.parse(e.created_at) < 30 * 86400e3); await metricsReport(list, { accounts: !id }); }
  else if (cmd === 'plan') {   // 只登记、不上传：大屏「分发计划」里先看到这一期
    if (args[1] && !args[1].startsWith('--')) { const r = planDir(path.resolve(args[1])); console.log(r ? `已登记计划：${r}` : '这一期已经登记过了'); }
    else { const n = scanPlans(); console.log(`扫描完成，新登记 ${n.length} 期${n.length ? '：' + n.join('、') : ''}`); }
  }
  else if (cmd === 'adopt') {   // 把已经发过的一期登记进来（不上传），按标题去各平台取链接
    const dir = path.resolve(args[1] || ''), pj = loadProject(dir), ep = { id: pj.id, episode: pj.episode, name: pj.name, dir, schedule: pj.schedule || null };
    upsertEpisode(ep); saveSnapshot(ep.id, pj); for (const id of Object.keys(pj.platforms).filter(canPublish)) if (!getTask(ep.id, id)) setTask(ep.id, id, DISABLED.has(id) ? 'skipped' : 'pending', DISABLED.has(id) ? '已在系统里停用' : '登记的往期');
    await sync(getEpisode(ep.id)); console.log(table(ep.id));
  }
  else if (cmd === 'login') {
    // --only bilibili,channels：只开这几家（系统页按平台登录用）；不带就全开
    const only = opt('--only') ? opt('--only').split(',') : null;
    const loginIds = SITE?.salesOnly && !DISABLED.has('zsz') ? [...ALL(), 'zsz'] : ALL();
    const ids = only ? loginIds.filter(id => only.includes(id)) : loginIds;
    if (!ids.length) throw new Error('没有可打开的平台（都被停用了？）');
    // 默认用自带引擎，不用装插件；只有自己把 config.plugin 设成 store、又还没装时才顺带打开商店页
    const needStore = config.plugin === 'store' && ids.some(canPublish) && pluginInfo().source === 'bundled';
    await drv.openForLogin([...(needStore ? [STORE_URL] : []), ...ids.map(i => LOGIN_PAGES[i])]);
    if (needStore) console.log('config.plugin 是 store，但专用 Chrome 里还没装麦田发布助手：在打开的商店页点「添加至 Chrome」；没装之前先用自带的填写引擎');
    console.log(`专用 Chrome 已打开 ${ids.length} 个平台页面，登录完运行 hub doctor 检查`);
  }
  else if (cmd === 'metrics-accounts') { SKIP_METRICS = (opt('--skip') || '').split(','); await accountMetricsReport(); }
  else if (cmd === 'metrics-login') {
    const { currentAccountTargets } = await import('./account-collect.mjs');
    const target = currentAccountTargets().find(t => t.id === args[1] && t.platform === 'bilibili');
    if (!target) throw Object.assign(new Error('请选择已启用的 B站账号'), { quiet: true });
    try { await drv.openTrafficLogin(target); }
    catch (e) { throw Object.assign(e, { quiet: true }); }
    console.log(`${target.name}：请在专用 Chrome 登录，随后运行 hub metrics`);
  }
  else if (cmd === 'followers') { await drv.ensure(); console.log(JSON.stringify(await collectFollowers(opt('--only') ? opt('--only').split(',') : null, opt('--skip') ? opt('--skip').split(',') : []), null, 1)); }
  else if (cmd === 'daemon') await daemon();
  else if (cmd === 'web') { const { startWeb } = await import('./web.mjs'); startWeb(); await new Promise(() => {}); }
  else if (cmd === 'status') {
    const list = args[1] && !args[1].startsWith('--') ? [getEpisode(args[1])].filter(Boolean) : episodes().slice(0, 5);
    if (!list.length) console.log('还没有记录');
    for (const e of list) { console.log(`\n【${e.id}】${e.name}  定时 ${e.schedule || '立即'}\n${table(e.id)}`); if (args.includes('--logs')) console.log(recentLogs(e.id).map(l => `  ${l.ts.slice(11, 19)} ${l.platform} ${l.action} ${l.result}`).join('\n')); }
  } else if (cmd === 'mark') { setTask(args[1], args[2], args[3], (args[4] && !args[4].startsWith('--') ? args[4] : '人工标记'), { url: opt('--url') || undefined }); setMeta(clickedKey({ id: args[1] }, args[2]), ''); log(args[1], args[2], 'mark', args[3]); console.log(table(args[1])); }
  else if (cmd === 'notify-test') await notify('发布中控已接通 ✅');
  else console.log('用法：hub login [--only a,b] | doctor [--only a,b] [--quiet] | run <工程目录> [--only a,b] [--force] [--no-publish] [--foreground] | status [id] [--logs] | sync <id> | followers [--skip xhs] | metrics [id] [--skip xhs] | metrics-accounts [--skip a,b] | metrics-login <bilibili[@账号]> | mark <id> <平台> <状态> | submit <id> <instagram|threads|youtube|x|tiktok> [--foreground] | comment <id> [--only youtube,tiktok] | retro-comment [<id>] --text "评论文字" [--only youtube,tiktok,instagram] [--max 15] [--dry-run] | daemon');
} catch (e) { console.error('出错：' + e.message); if (!e.quiet) await notify(`❌ 发布中控出错：${e.message.slice(0, 300)}${helpTip()}`); code = 1; }
await drv.close(); db.close(); process.exit(code);
