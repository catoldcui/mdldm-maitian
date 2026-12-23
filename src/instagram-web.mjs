// Instagram 网页读法：侧栏、自己主页的 Reels 列表、单条作品页。引擎的 instagram 适配器和中控的查重、评论共用；这里不碰浏览器。
//
// 真实页面核对过（2026-12-23，英文界面，只读）：侧栏图标、空主页、公开账号的 Reels 列表、单条作品页和它的评论。
// 同一天真发过一条：上传、原版比例、换封面、写配文、点 Share、发评论都走通；成功窗口写的是「Your reel has been shared.」。失败时的提示没见过。
// 单条作品一律用 /p/<短码>/ 打开：/reel/<短码>/ 现在会跳成连着往下刷的 Reels，别人的视频和配文也在同一个页面里。

// 侧栏「创建」：旧版叫「新帖子 / New post」，点了出菜单；新版英文界面叫「Post」，点了直接开创建窗口
const icon = (labels, more = '') => `[...document.querySelectorAll('${labels.map(l => `svg[aria-label="${l}"]`).join(',')}')].filter(e=>e.getClientRects().length${more}).at(-1)`;
export const IG_CREATE_MENU = icon(['新帖子', 'New post']);
export const IG_CREATE = `(${IG_CREATE_MENU}||${icon(['Post'], '&&e.getBoundingClientRect().x<150')}||null)`;

// 左侧栏头像 → 用户名
export const IG_USER = `(()=>{const i=[...document.querySelectorAll('a[href] img[alt]')].find(i=>/的头像|profile picture/i.test(i.alt)&&i.getBoundingClientRect().x<150);return i?i.closest('a').getAttribute('href').replace(/\\//g,''):null})()`;

// 主页：帖子数（读不出是 null）、网格里的 Reels 和其他帖子的短码
export const IG_LIST = `(()=>{const m=document.querySelector('main'); if(!m) return null;
  const n=m.innerText.match(/([\\d,.]+)\\s*(?:posts?\\b|篇?\\s*帖子)|帖子\\s*([\\d,.]+)/i), codes=(k)=>[...new Set([...document.querySelectorAll('a[href*="/'+k+'/"]')].map(a=>(a.getAttribute('href').split('/'+k+'/')[1]||'').split(/[/?#]/)[0]).filter(Boolean))];
  return {path:location.pathname, posts:n?+(n[1]||n[2]).replace(/[,.]/g,''):null, reels:codes('reel'), others:codes('p')}})()`;

// 单条作品页：地址里的短码、页面自带数据里的那一条（和界面语言无关）。数据没读到时 code 是空的
export const IG_POST = `(()=>{const at=(location.pathname.match(/^\\/(?:[\\w.]+\\/)?(?:p|reels?)\\/([\\w-]+)/)||[])[1]||''; let v=null;
  const walk=(o,d)=>{if(v||!o||typeof o!=='object'||d>40) return; if(o.code===at&&o.user&&typeof o.user.is_private==='boolean'){v=o; return} for(const k in o) walk(o[k],d+1)};
  if(at) for(const s of document.querySelectorAll('script[type="application/json"]')) if(!v&&s.textContent.includes(at)) try{walk(JSON.parse(s.textContent),0)}catch(e){}
  return {at, code:v?v.code:'', user:v?v.user.username||'':'', priv:v?v.user.is_private:null, caption:v&&v.caption?v.caption.text||'':'', count:v&&typeof v.comment_count==='number'?v.comment_count:null, closed:!!v&&(v.comments_disabled===true||v.commenting_disabled_for_viewer===true)}})()`;

// 配文第一行的前 30 个字，用来认是不是同一期
export const igHead = (caption) => [...caption.split('\n')[0].trim()].slice(0, 30).join('');
export const igUrl = (code) => `https://www.instagram.com/reel/${code}/`;

// 连着读几次页面，读不出来时说清是哪一种：读取调用自己出错（页面断开、超时），还是调用正常、页面上没有要找的。
// 单次调用的超时是 3 分钟（chrome-shim），不记下来就只看得到「没读到」
export function igReads(run) {
  let all = 0, bad = 0, last = '';
  return {
    read: (expr, none = null) => { all++; return run(expr).catch((e) => { bad++; last = String((e && e.message) || e).split('\n')[0].slice(0, 60); return none; }); },
    why: () => bad ? `读取调用出错或超时（${all} 次里 ${bad} 次，最后一次：${last}）` : '没读到页面（调用正常，页面没加载出来、没登录或改版了）',
  };
}

// 从任意一个登录着的页面出发，到自己主页的 Reels 里找这一期（最近 4 条，置顶的最多 3 条，都看得到）。
// 找到返回短码；确实没有返回 null；没读到抛错，不当成没有。
// 「没有」要有凭据：主页写着 0 条帖子，或跳回主页后网格里只有别的帖子。一条都没有的账号打开 /reels/ 会跳回主页。
export async function igFind(run, sleep, caption) {
  const head = igHead(caption), me = igReads(run), list = igReads(run); let u = null, l = null;
  for (let i = 0; i < 10 && !u; i++) { u = await me.read(IG_USER); if (!u) await sleep(2000); }
  if (!u) throw new Error(`Instagram 首页认不出登录的账号：${me.why()}`);
  await run(`(location.href='/${u}/reels/',1)`);
  for (let i = 0, none = 0; i < 12; i++) {
    await sleep(2500); l = await list.read(IG_LIST);
    if (l && l.reels.length) break;
    none = l && (l.posts === 0 || (l.path === `/${u}/` && l.others.length)) ? none + 1 : 0;
    if (none >= 2) return null;
  }
  if (!l || !l.reels.length) throw new Error(`Instagram 主页的 Reels 没读到，不知道有没有这一期：${list.why()}`);
  for (const code of l.reels.slice(0, 4)) {
    await run(`(location.href='/p/${code}/',1)`);
    const post = igReads(run); let p = null;
    for (let i = 0; i < 8 && !p; i++) { await sleep(2000); p = await post.read(IG_POST); if (!p || p.code !== code) p = null; }
    if (!p) throw new Error(`Instagram 主页里的 ${code} 没打开，不知道是不是这一期：${post.why()}`);
    if (p.caption.includes(head)) return code;
  }
  return null;
}

// ---------- 创建窗口：文字来自网页自带的语言包（2026-12-23），中文是原来就有的 ----------
// 定时面板。英文的写法来自网页自己的代码，没在真实页面见过：日期按钮是「Fri, Dec 25, 2026」，时间是 12 小时制，多一格「AM PM」（0 上午、1 下午）
export const IG_DATE_BTN = `[...document.querySelectorAll('[role=dialog] *')].filter(e=>e.childElementCount===0&&/^\\d{4}年\\d{1,2}月\\d{1,2}日|^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)[a-z]*, [A-Z]/.test(e.textContent.trim())).at(-1)`;
export const IG_AMPM = `document.querySelector('[role=dialog] input[aria-label="AM PM"]')`;
// 面板上现在设的时间，统一成「2026-12-25 18:0」；读不出的部分是空的
export const IG_TIME = `(()=>{const e=${IG_DATE_BTN}, t=e?e.textContent.trim():'', z=t.match(/(\\d{4})年(\\d{1,2})月(\\d{1,2})日/), n=t.match(/([A-Z][a-z]{2})[a-z]* (\\d{1,2}), (\\d{4})/), v=(i)=>i?+i.getAttribute('aria-valuenow'):'';
  const h=v(document.querySelector('[role=dialog] input[aria-label=Hours]')), m=v(document.querySelector('[role=dialog] input[aria-label=Minutes]')), ap=v(${IG_AMPM});
  return (z?[+z[1],+z[2],+z[3]].join('-'):n?[+n[3],'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(n[1])/3+1,+n[2]].join('-'):'')+' '+(h===''||ap===''?h:h%12+12*ap)+':'+m})()`;
export const IG_SHARE = ['分享', 'Share'], IG_SCHEDULE = ['预设发布时间', 'Schedule'];
export const IG_DONE = /已分享|已预设|已安排|预设好|has been (shared|scheduled)|(post|reel) (shared|scheduled)|(shared|scheduled) reel/i;
export const IG_FAIL = /无法分享|出错了|无法发布|couldn.t be (shared|posted)|couldn.t upload|did not upload|went wrong|nothing to retry|until you confirm/i;
