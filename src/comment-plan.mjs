// 视频公开后在自己视频下发的那一条带链接的评论：publish.json 里怎么写、写得对不对、拼出来是什么字。
// 校验（engine/lib/bundle.js）、make-publish 和中控共用；这里不碰浏览器。
//   "comment": { "link": "https://…", "text": "可选的一句话" }
// 写在最外层管整期；写在 platforms.youtube / platforms.tiktok / platforms.instagram 里只管那一家，只写了一项的，另一项用整期的。
export const COMMENT_SITES = ['youtube', 'tiktok', 'instagram'];
// 2026-12-23 从 TikTok 网页脚本里读到：评论框默认上限 150 字，另有一处写 2200，分不清用的是哪个，所以只提醒
const TIKTOK_MAX = 150;

const goodLink = (s) => { try { return typeof s === 'string' && /^https?:\/\/[^\s<>"]+$/i.test(s) && !!new URL(s).hostname; } catch { return false; } };

// 一处 comment 写错了什么；没写或没错返回空数组
function wrong(c) {
  if (c === undefined) return [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['comment 要写成 {"link": "https://…", "text": "可选的一句话"}'];
  const out = [], extra = Object.keys(c).filter(k => !['link', 'text'].includes(k));
  if (extra.length) out.push(`comment 里只能写 link 和 text，不认识 ${extra.join('、')}`);
  if ('link' in c && !goodLink(c.link)) out.push(`评论链接「${c.link}」不能用，要写 http:// 或 https:// 开头的完整链接`);
  if ('text' in c && (typeof c.text !== 'string' || /[\r\n]/.test(c.text))) out.push('评论文字只能写一行');   // TikTok 的评论框里回车就是发送
  return out;
}

// 这一家要发的评论 { link, body }；没给链接返回 null；写错了抛错（中控发之前再查一遍，publish.json 可能改过）
export function commentOf(pj, id) {
  const p = (pj.platforms || {})[id];
  if (!COMMENT_SITES.includes(id) || !p || p.skip) return null;
  const bad = [...wrong(pj.comment), ...wrong(p.comment)];
  if (bad.length) throw new Error(bad.join('；'));
  const { link, text = '' } = { ...pj.comment, ...p.comment };
  return link ? { link, body: `${text.trim()} ${link}`.trim() } : null;
}

export function checkComment(pj, nameOf = (id) => id) {
  const platforms = Object.entries(pj.platforms || {}).filter(([, p]) => p), written = platforms.filter(([, p]) => p.comment !== undefined);
  const errors = wrong(pj.comment).map(m => `整期：${m}`), warnings = [];
  for (const [id, p] of written) {
    if (COMMENT_SITES.includes(id)) errors.push(...wrong(p.comment).map(m => `${nameOf(id)}：${m}`));
    else errors.push(`${nameOf(id)}：不能写评论链接。自动发评论只有 YouTube、TikTok 和 Instagram，请把这个平台里的 comment 删掉`);
  }
  if (errors.length || (pj.comment === undefined && !written.length)) return { errors, warnings };
  const got = COMMENT_SITES.map(id => [id, commentOf(pj, id)]).filter(([, c]) => c);
  if (!got.length) warnings.push('评论：写了 comment，但没有链接，或这一期没有 YouTube、TikTok 和 Instagram，不会发评论');
  else warnings.push('评论：YouTube Shorts 评论里的链接点不开，TikTok、Instagram 评论里的一般也只是文字，看的人要自己复制');
  for (const [id, c] of got) if (id === 'tiktok' && [...c.body].length > TIKTOK_MAX) warnings.push(`TikTok：评论 ${[...c.body].length} 字，网页评论框一般最多 ${TIKTOK_MAX} 字。写不全的话不会发`);
  // 2026-12-23 真实页面上：只有链接的评论发完看不到，评论接口标着「有被折叠的」；文字加链接的都在。这是从两条视频推断的，不是平台公布的规则，所以只提醒，不拦
  for (const [id, c] of got) if (id === 'tiktok' && c.body === c.link) warnings.push('TikTok：评论只有链接、没有文字，多半会被平台折叠，别人看不到。建议加一句评论文字');
  return { errors, warnings };
}

// 视频编号：同一条视频的 youtu.be、watch?v=、shorts 地址算同一条，Instagram 的 reel、p 地址也是。认不出返回 ''
const VIDEO = {
  youtube: /^https:\/\/(?:youtu\.be\/|(?:www\.)?youtube\.com\/(?:shorts\/|watch\?(?:[^#]*&)?v=))([\w-]+)/,
  tiktok: /^https:\/\/www\.tiktok\.com\/@[^/?#]+\/video\/(\d+)/,
  instagram: /^https:\/\/www\.instagram\.com\/(?:[\w.]+\/)?(?:reels?|p)\/([\w-]+)/,
};
export const videoKey = (id, url) => (String(url || '').match(VIDEO[id]) || [])[1] || '';

// 两个链接是不是同一个：末尾的斜杠不算；都指向同一条 YouTube 视频的也算（页面会把 youtu.be 改写成 watch?v=）
export function sameLink(a, b) {
  const norm = (s) => { try { return new URL(s).href.replace(/\/$/, ''); } catch { return ''; } };
  const v = videoKey('youtube', a);
  return (!!norm(a) && norm(a) === norm(b)) || (!!v && v === videoKey('youtube', b));
}
