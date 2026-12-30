// 视频公开后，用自己的账号在自己的视频下发一条带链接的评论（YouTube、TikTok、Instagram）。
//
// 真实页面核对情况（2026-12-23，英文界面）：
//   已核对：自己视频页上的账号、视频编号、是否公开；评论框和发送按钮的位置；已有评论的作者、文字和链接；YouTube 关了评论的样子。
//          YouTube、TikTok 要点开占位框 / 评论面板才有按钮，空着时是灰的，打了字变亮；Instagram 空着时没有「Post」按钮，打了字才出现。
//   真的发过：YouTube 一条（只有链接）、TikTok 一条（文字加链接）、Instagram 一条（文字加链接），回页面都看到了。
//          TikTok 只有链接的那条点了发送，页面上看不到，也没弹窗，多半是被平台折叠了：评论接口返回 has_fold_comment。
//   未核对：被平台拦下时弹什么；Instagram 关了评论的样子。对不上就停下写明原因。
import * as drv from './driver.mjs';
import { sameLink, videoKey } from './comment-plan.mjs';
import { IG_POST, IG_USER } from './instagram-web.mjs';
import { ttNoPasskey } from './tiktok-passkey.mjs';

const SEEN = `(e=>!!e&&e.getClientRects().length>0)`, TXT = `(e=>((e&&e.innerText)||'').replace(/[\\u200b\\ufeff]/g,'').replace(/\\s+/g,' ').trim())`;
const all = (sel) => `[...document.querySelectorAll('${sel}')].filter(${SEEN})`;
const OFF = `(b=>!!b.disabled||b.hasAttribute('disabled')||b.getAttribute('aria-disabled')==='true')`;

const YT_BOX = all('ytd-comments ytd-comment-simplebox-renderer #contenteditable-root'), YT_SEND = all('ytd-comments ytd-comment-simplebox-renderer #submit-button button');
const YT_ENTRY = all('ytd-comments ytd-comment-simplebox-renderer #simplebox-placeholder');
const TT_CBOX = all('[data-e2e="comment-input"] [contenteditable=true]'), TT_SEND = all('[data-e2e="comment-post"]');
const IG_BOX = all('form textarea'), IG_SEND = `${all('form [role=button], form button')}.filter(b=>b.closest('form').querySelector('textarea')&&/^(Post|发布)$/.test(b.innerText.trim()))`;
// TikTok 播放器自己的字幕设置框（标题 Captions）：没人点它，也会时有时无地出现在页面里，role 同样是 dialog。只放过它，别的弹窗一律算
const TT_DIALOGS = `${all('[role=dialog]')}.filter(d=>!d.querySelector('[data-e2e="desktop-playback-caption-modal"]'))`;
// 点完发送后一闪而过的提示。只用来写进原因，不拿来判断发没发成；三家提示条的真实结构都没见过
const NOTICES = `${all('[role=alert], [role=status], [class*=oast]')}.map(${TXT}).filter(Boolean)`;

// 每家的页面读法。SNAP 一次读全，几家读出来是同一个形状：
//   ids 页面上的视频编号（两处，都要对）、owner 登录的就是作者、open 公开、title 标题或文案、blocked 关了评论的提示、
//   entry 评论框（含占位框）几个、boxes 编辑框里的字、send 发送按钮、dialogs 开着的弹窗、total 评论数（读不到是 null）、items 已读出几条、mine 自己发的
const SITES = {
  youtube: {
    page: (vid) => `https://www.youtube.com/watch?v=${vid}`,   // 竖版短片用这个地址打开，也是普通观看页，评论就在下面
    reach: (i) => `(document.querySelectorAll('video').forEach(v=>{v.muted=true;v.pause()}),window.scrollTo(0,${500 + 300 * (i % 5)}),1)`,   // 滚下去评论才加载
    open: `(()=>{const e=${YT_ENTRY}; if(e.length!==1) return false; e[0].click(); return true})()`,
    box: `${YT_BOX}[0]`, send: `${YT_SEND}[0]`,
    snap: `(()=>{const seen=${SEEN}, txt=${TXT}, off=${OFF}, r=window.ytInitialPlayerResponse||{}, v=r.videoDetails||{}, m=(r.microformat||{}).playerMicroformatRenderer||{};
      const me=[...document.querySelectorAll('ytd-video-owner-renderer a[href]')].map(a=>a.getAttribute('href')), n=txt(document.querySelector('ytd-comments ytd-comments-header-renderer #count')).match(/\\d+/);
      const threads=[...document.querySelectorAll('ytd-comments ytd-comment-thread-renderer')], entry=${YT_ENTRY}.length+${YT_BOX}.length;
      const real=(a)=>{try{const u=new URL(a.href); return u.pathname==='/redirect'?u.searchParams.get('q')||'':a.href}catch(e){return ''}};
      return {ids:[v.videoId||'',(document.querySelector('ytd-watch-flexy')||{getAttribute:()=>''}).getAttribute('video-id')||''], owner:v.isOwnerViewing===true, title:v.title||'',
        open:(r.playabilityStatus||{}).status==='OK'&&v.isPrivate===false&&m.isUnlisted===false,
        blocked:entry?'':${all('ytd-comments ytd-message-renderer')}.map(txt).filter(Boolean)[0]||'', entry, boxes:${YT_BOX}.map(txt), send:${YT_SEND}.map(b=>({off:off(b)})),
        dialogs:${all('tp-yt-paper-dialog, ytd-popup-container [role=dialog]')}.map(txt).filter(Boolean), total:n?+n[0]:null, items:threads.length,
        mine:threads.filter(t=>t.querySelector('ytd-author-comment-badge-renderer[creator]')||me.includes((t.querySelector('a#author-text')||{getAttribute:()=>null}).getAttribute('href'))).map(t=>({text:txt(t.querySelector('#content-text')),links:[...t.querySelectorAll('#content-text a')].map(real)}))}})()`,
    same: (a, b) => flat(a) === flat(b),
  },
  tiktok: {
    page: (_, url) => url.replace(/[?#].*$/, ''),
    // 评论面板平时收着，点一下评论图标才有；已经开着就不点，免得又关上
    reach: (i) => `(document.querySelectorAll('video').forEach(v=>{v.muted=true;v.pause()}),${i % 3 ? '1' : `(()=>{const e=${all('[data-e2e="comment-icon"]')}; if(${TT_CBOX}.length||e.length!==1) return; (e[0].closest('button')||e[0]).click()})()`},1)`,
    open: '', box: `${TT_CBOX}[0]`, send: `${TT_SEND}[0]`,
    snap: `(()=>{const txt=${TXT}, off=${OFF}; let u={}; try{u=JSON.parse(document.querySelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__').textContent).__DEFAULT_SCOPE__||{}}catch(e){}
      const d=u['webapp.video-detail']||{}, v=(d.itemInfo||{}).itemStruct||{}, me=((u['webapp.app-context']||{}).user||{}).uniqueId||'', n=(v.stats||{}).commentCount;
      const items=[...document.querySelectorAll('[data-e2e="comment-level-1"]')], who=(c)=>((c.parentElement.querySelector('[data-e2e="comment-username-1"] a')||{getAttribute:()=>''}).getAttribute('href')||'').replace(/[?#].*$/,'');
      return {ids:[v.id||'',(location.pathname.match(/\\/video\\/(\\d+)/)||[])[1]||''], owner:!!me&&(v.author||{}).uniqueId===me, title:v.desc||'',
        open:d.statusCode===0&&v.takeDown===0&&['privateItem','secret','forFriend','isReviewing'].every(k=>v[k]===false),
        blocked:'', entry:${TT_CBOX}.length, boxes:${TT_CBOX}.map(txt), send:${TT_SEND}.map(b=>({off:off(b)})),
        dialogs:[...${TT_DIALOGS}.map(txt).filter(Boolean),...(${all('[id*=captcha],[class*=captcha]')}.length?['人机验证']:[])], total:typeof n==='number'?n:null, items:items.length,
        mine:items.filter(c=>who(c)==='/@'+me).map(c=>({text:txt(c),links:[]}))}})()`,
    same: (a, b) => flat(a).slice(0, 80) === flat(b).slice(0, 80),   // 和作品列表查重一样，只比前 80 个字
  },
  instagram: {
    page: (vid) => `https://www.instagram.com/p/${vid}/`,   // 用 /reel/ 打开会跳成连着往下刷的 Reels，页面里混着别人的视频
    reach: () => `(document.querySelectorAll('video').forEach(v=>{v.muted=true;v.pause()}),1)`,
    open: '', box: `${IG_BOX}[0]`, send: `${IG_SEND}[0]`,
    // 每条评论都有一个带时间的固定链接 /p/<短码>/c/<编号>/，从它往上找到作者主页的链接，再往上一层就带着文字
    snap: `(()=>{const txt=${TXT}, off=${OFF}, p=${IG_POST}, me=${IG_USER}||'';
      const row=(a)=>{let e=a, who=''; for(let i=0;i<8&&e&&!who;i++){e=e.parentElement; if(e) who=([...e.querySelectorAll('a[href]')].map(x=>x.getAttribute('href')).find(h=>/^\\/[\\w.]+\\/$/.test(h))||'').slice(1,-1)} const t=txt(e); for(let i=0;i<4&&e&&txt(e)===t;i++) e=e.parentElement; return {who, text:txt(e)}};
      const items=[...document.querySelectorAll('a[href*="/c/"]')].filter(a=>a.querySelector('time')).map(row);
      return {ids:[p.code,p.at], owner:!!me&&p.user===me, title:p.caption, open:p.priv===false, blocked:p.closed?'这条作品关了评论':'',
        entry:${IG_BOX}.length, boxes:${IG_BOX}.map(b=>b.value.trim()), send:${IG_SEND}.map(b=>({off:off(b)})),
        dialogs:${all('[role=dialog]')}.map(txt).filter(Boolean), total:p.count, items:items.length, mine:items.filter(c=>c.who===me).map(c=>({text:c.text,links:[]}))}})()`,
    same: (a, b) => flat(a) === flat(b),
  },
};
const flat = (s) => String(s || '').replace(/[\s\u200b\ufeff]+/g, '');
const stop = (m) => ({ state: 'stopped', detail: `${m}，没发评论` });
const quote = (l) => `「${l.map(x => x.slice(0, 40)).join('」「')}」`;

// 自己发的评论里有没有这个链接。YouTube 看链接真正指向的地址（显示的字可能被截短），TikTok 的链接只是文字
export const hasLink = (mine, link) => mine.some(m => m.links.some(l => sameLink(l, link)) || m.text.split(' ').some(w => sameLink(w, link)));
// 自己发的评论里有没有这段文字（忽略空白）。Instagram 读出来的是整行，带用户名和时间，所以只要求包含
export const hasText = (mine, body) => mine.some(m => flat(m.text).includes(flat(body)));

// 页面是不是这条视频、是不是自己、是不是公开。没问题返回 null。字段读不到一律不当成没问题
export function commentGate(id, s, { vid, title }) {
  if (s.ids.some(x => x !== vid)) return stop('打开的页面不是这条视频');
  if (!s.owner) return stop('页面上登录的不是发这条视频的账号');
  if (!s.open) return { state: 'later', detail: '视频页上看还没公开，等公开了再发评论' };
  if (!SITES[id].same(s.title, title)) return stop('页面上的标题或文案和 publish.json 不一致');
  if (s.dialogs.length) return stop(`页面上开着弹窗${quote(s.dialogs)}`);
  if (s.blocked) return stop(`这条视频不能评论，页面写着「${s.blocked.slice(0, 60)}」`);
  return null;
}

// 读一次页面。TikTok 上开着弹窗时先看是不是通行密钥那个，是就关掉再读；别的弹窗原样留在结果里
async function read(T, id, log) {
  const snap = () => drv.evaluate(T, SITES[id].snap), s = await snap();
  return id === 'tiktok' && s?.dialogs.length && await ttNoPasskey((e) => drv.evaluate(T, e), drv.sleep, log) ? snap() : s;
}

// 等页面和已有的评论都读出来：{ s } 或 { out }（不能继续的原因）
async function settle(T, id, want, log) {
  let s = null;
  for (let i = 0, calm = 0; i < 14; i++) {
    await drv.evaluate(T, SITES[id].reach(i)).catch(() => {});
    await drv.sleep(2500);
    s = await read(T, id, log).catch(() => null);
    if (!s || s.ids.some(x => !x)) continue;
    const out = commentGate(id, s, want); if (out) return { out };
    // 一条评论都没有的，连看三次才算数，免得抓到加载中途
    if (s.entry && (s.items || (!s.total && ++calm >= 3))) return { s };
  }
  return { out: stop(!s || s.ids.some(x => !x) ? '视频页没读到' : !s.entry ? '没找到评论框，可能关了评论，也可能页面改版了' : '已有的评论没读出来，不知道有没有发过') };
}
// 再开一页看自己的评论在不在。checkFn 由调用方传入，默认用 hasLink 查链接；不带链接的评论传 hasText。
// shortcut: 发之前查重和发完确认都只看第一屏的二十条左右，刚公开的视频够用。评论很多时，发完看不见自己的会停在「没确认上」；
// 发之前看不见你更早手动发的那条，会再发一条（麦田自己发过的记在 hub.db 里，不受影响）。真碰到了再往下翻页读
export const lookAgain = (id, url, want, log, checkFn) => drv.withTab(url, async (T) => { const { s, out } = await settle(T, id, want, log); const found = !!s && (checkFn ? checkFn(s.mine) : hasLink(s.mine, want.link)); return { s, found, why: out ? out.detail : '' }; }, { wait: 5000 });

// 发一条。返回 { state, detail }：
//   posted  页面上有这一条了（刚发的，或者本来就有）
//   later   视频还没公开，过后再来
//   stopped 没点发送，原因在 detail
//   clicked 点过发送，但没在页面上看到。不管怎样都不再点
// clicked = 以前点过发送：只回来看，不再点。onClick 在点之前调用，用来记下「点过了」
export async function postComment(id, { url, title, link, body }, { clicked = false, onClick, log }) {
  const S = SITES[id], vid = videoKey(id, url), want = { vid, title, link, body };
  // 有链接：看评论里有没有这个链接；没链接：看有没有完全一样的文字
  const checkFound = link ? (mine) => hasLink(mine, link) : (mine) => hasText(mine, body);
  let sent = false, seen = [];
  if (!vid) return stop(`视频链接「${url}」认不出是哪条视频`);
  const page = S.page(vid, url), lost = (m) => ({ state: 'clicked', detail: `点了发送，但页面上没看到这条评论${m ? `（${m}）` : ''}。请到视频下面看一眼；确实没有就自己发，这里不会再点第二次` });
  try {
    const early = await drv.withTab(page, async (T) => {
      const { s, out } = await settle(T, id, want, log);
      if (out) return clicked ? lost(out.detail) : out;
      if (checkFound(s.mine)) return { state: 'posted', detail: clicked ? '回来看到已经发出去了' : (link ? '自己已经发过带这个链接的评论，没有再发' : '自己已经发过这条评论，没有再发') };
      if (clicked) return lost('');
      if (!s.boxes.length && S.open) { await drv.evaluate(T, S.open); await drv.sleep(1500); }
      const b = await read(T, id, log);   // 弹窗开着会抢走打字的焦点
      if (b.boxes.length !== 1) return stop(`评论框有 ${b.boxes.length} 个，要恰好 1 个`);
      if (b.boxes[0]) return stop('评论框里已经有字');
      if (!await drv.typeInto(T, S.box, body)) return stop('评论框不见了');
      // 全部再读一遍，读完马上点
      let f = null;
      for (let i = 0; i < 5 && !(f && f.send.length === 1 && !f.send[0].off); i++) { await drv.sleep(800); f = await read(T, id, log); }
      const bad = commentGate(id, f, want); if (bad) return bad;
      if (f.boxes.length !== 1 || flat(f.boxes[0]) !== flat(body)) return stop(`评论框里的字和要发的不一致（${f.boxes.length === 1 ? `写进去 ${flat(f.boxes[0]).length} 字，要 ${flat(body).length} 字` : `有 ${f.boxes.length} 个框`}）`);
      if (f.send.length !== 1) return stop(`发送按钮有 ${f.send.length} 个，要恰好 1 个`);
      if (f.send[0].off) return stop('发送按钮点不了');
      onClick(); sent = true;   // 先记上再点；没记成就不点
      await drv.evaluate(T, `(${S.send}.click(), 1)`);
      const tips = new Set();
      for (let i = 0; i < 6; i++) { await drv.sleep(1000); for (const x of await drv.evaluate(T, NOTICES).catch(() => null) || []) tips.add(x); }
      const a = await drv.evaluate(T, S.snap).catch(() => null);
      if (a) seen = [a.dialogs.length && `页面弹出${quote(a.dialogs)}，没有点它`, tips.size && `页面提示${quote([...tips])}`, a.boxes.length === 1 && (a.boxes[0] ? '点完评论框里的字还在' : '点完评论框已经空了')];
      return null;
    }, { wait: 5000 });
    if (early) return early;
  } catch (e) { if (!sent) return clicked ? lost(e.message) : stop(`页面出错：${e.message}`); }   // 以前点过的，不能因为这次没读到就改成「没点过」
  let why = '';
  for (let i = 0; i < 3; i++) {   // 另开一页看，不信发完那一刻页面上先画出来的样子
    if (i) await drv.sleep(20000);
    const r = await lookAgain(id, page, want, log, checkFound).catch((e) => ({ why: e.message }));
    if (r.found) return { state: 'posted', detail: '已发，回页面看到了' };
    why = r.why;
  }
  return lost([...seen, why].filter(Boolean).join('；'));
}
