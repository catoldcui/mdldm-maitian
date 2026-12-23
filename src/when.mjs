// 时间换算：时间点（毫秒）↔ 某个时区墙上的年月日时分。不碰 chrome.*，中控和测试也直接用。
// 时区一律用 IANA 名（America/Los_Angeles），夏令时交给 Intl 算；只有 GMT 偏移时算不了夏令时，所以偏移只用来核对。

const p2 = (n) => String(n).padStart(2, '0');
const DAY = 86400e3;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthNo = (s) => MONTHS.findIndex(m => m.toLowerCase() === s.slice(0, 3).toLowerCase()) + 1;

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function validZone(zone) { try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return !!zone; } catch { return false; } }

// 时间点 → 该时区墙上的时间
export function wallTime(at, zone) {
  const f = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(at))) f[type] = Number(value);
  return { y: f.year, m: f.month, d: f.day, hh: f.hour, mm: f.minute };
}

// 该时区在这个时间点比 UTC 快多少分钟（洛杉矶冬天是 -480，夏天是 -420）
export function offsetMin(at, zone) {
  const w = wallTime(at, zone);
  return Math.round((Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm) - Math.floor(at / 60000) * 60000) / 60000);
}

// 墙上时间 → 时间点。返回数组：平时 1 个；秋天拨回那一小时有 2 个；春天跳过的那一小时、或日期本身不存在时是 0 个
export function instants(w, zone) {
  const base = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm), c = new Date(base);
  if (c.getUTCMonth() + 1 !== w.m || c.getUTCDate() !== w.d || c.getUTCHours() !== w.hh || c.getUTCMinutes() !== w.mm) return [];
  return [...new Set([offsetMin(base - DAY, zone), offsetMin(base + DAY, zone)])]
    .map(o => ({ o, t: base - o * 60000 })).filter(({ o, t }) => offsetMin(t, zone) === o).map(({ t }) => t).sort((a, b) => a - b);
}

export const wallText = (w) => `${w.y}-${p2(w.m)}-${p2(w.d)} ${p2(w.hh)}:${p2(w.mm)}`;

// 时间点 → 带偏移的 ISO 串（2026-12-25T18:00:00-08:00）
export function isoIn(at, zone) {
  const w = wallTime(at, zone), o = offsetMin(at, zone), a = Math.abs(o);
  return `${wallText(w).replace(' ', 'T')}:00${o < 0 ? '-' : '+'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}

export const hasOffset = (s) => /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(String(s).trim());

// 发布素材 / publish.json 里的定时：带偏移的原样留着；没带的按 zone 解释，补上当天真实的偏移
export function toIso(s, zone) {
  const t = String(s).trim();
  if (hasOffset(t)) return t;
  const m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[T ]+(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return t;   // 看不懂的原样交给校验去报
  const [y, mo, d, hh, mm] = m.slice(1).map(Number), ts = instants({ y, m: mo, d, hh, mm }, zone);
  if (!ts.length) throw new Error(`定时「${t}」在 ${zone} 不存在（日期不对，或正好落在夏令时跳过的那一小时），请换一个时间`);
  if (ts.length > 1) throw new Error(`定时「${t}」在 ${zone} 会出现两次（夏令时拨回那一小时），请写明偏移，比如 ${isoIn(ts[0], zone)} 或 ${isoIn(ts[1], zone)}`);
  return isoIn(ts[0], zone);
}

// ---------- 页面文字 ----------
// 各种日期写法：认得出，也写得回去。纯数字的 12/01/2026 分不清月和日，不认。
const DATES = [
  { re: /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/, get: (m) => [m[1], m[2], m[3]], put: (w) => `${w.y}年${w.m}月${w.d}日` },
  { re: /(\d{4})-(\d{1,2})-(\d{1,2})/, get: (m) => [m[1], m[2], m[3]], put: (w) => `${w.y}-${p2(w.m)}-${p2(w.d)}` },
  { re: /(\d{4})\/(\d{1,2})\/(\d{1,2})/, get: (m) => [m[1], m[2], m[3]], put: (w) => `${w.y}/${p2(w.m)}/${p2(w.d)}` },
  { re: /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.?\s+(\d{1,2}),?\s+(\d{4})/i, get: (m) => [m[3], monthNo(m[1]), m[2]], put: (w) => `${MONTHS[w.m - 1]} ${w.d}, ${w.y}` },
  { re: /\b(January|February|March|April|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})/i, get: (m) => [m[3], monthNo(m[1]), m[2]], put: (w) => `${LONG[w.m - 1]} ${w.d}, ${w.y}` },
  { re: /\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)[a-z]*\.?,?\s+(\d{4})/i, get: (m) => [m[3], monthNo(m[2]), m[1]], put: (w) => `${w.d} ${MONTHS[w.m - 1]} ${w.y}` },
];
export function parseDate(s) {
  for (const f of DATES) { const m = String(s || '').match(f.re); if (m) { const [y, mo, d] = f.get(m).map(Number); return { y, m: mo, d }; } }
  return null;
}
// 照着页面现有的写法写日期；认不出页面写法时返回 null，不猜
export function dateLike(sample, w) { const f = DATES.find(f => f.re.test(String(sample || ''))); return f ? f.put(w) : null; }

// 12 小时制（6:00 PM / 下午6:00）和 24 小时制都认
export function parseClock(s) {
  const t = String(s || ''), m = t.match(/(\d{1,2}):(\d{2})/); if (!m) return null;
  const pm = /p\.?\s?m\b|下午|晚上|傍晚/i.test(t), am = /a\.?\s?m\b|上午|凌晨|早上/i.test(t);
  let hh = Number(m[1]); const mm = Number(m[2]);
  if (pm || am) { if (hh < 1 || hh > 12) return null; hh = hh % 12 + (pm ? 12 : 0); }
  return hh > 23 || mm > 59 ? null : { hh, mm };
}
export function clockLike(sample, w) {
  const s = String(sample || ''), h12 = w.hh % 12 || 12, pm = w.hh >= 12;
  if (!parseClock(s)) return null;
  if (/上午|下午|凌晨|早上|晚上|傍晚/.test(s)) return `${pm ? '下午' : '上午'}${h12}:${p2(w.mm)}`;
  if (/[ap]\.?\s?m\b/i.test(s)) return `${h12}:${p2(w.mm)} ${pm ? 'PM' : 'AM'}`;
  return `${p2(w.hh)}:${p2(w.mm)}`;
}

// 页面上的「GMT-0800」「(GMT-08:00) …」「UTC-8」→ 分钟；没有偏移返回 null
export function parseOffset(s) {
  const m = String(s || '').match(/(?:GMT|UTC)(?:\s*([+\-−–])\s*(\d{1,2}):?(\d{2})?)?/i); if (!m) return null;
  if (!m[1]) return 0;
  return (m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] || 0));
}

// 页面按哪个时区显示：
//   没有标偏移 → 页面自己的时区（浏览器用它渲染），读不到再用配置的；
//   标了偏移 → 从「页面自己的、配置的、北京」里挑偏移对得上的（对定时那天或今天都算，夏令时前后标签可能还是今天的）；
//   都对不上 → 返回 error，交给人看，不猜。
export function pickZone({ label, pageZone, fallback, at, now = Date.now() }) {
  const own = [pageZone, fallback].filter(validZone), zones = [...new Set([...own, 'Asia/Shanghai'])], off = parseOffset(label);
  if (off === null) return own.length ? { zone: own[0] } : { error: '页面时区和 config.timezone 都读不到' };
  const zone = zones.find(z => offsetMin(at, z) === off) || zones.find(z => offsetMin(now, z) === off);
  return zone ? { zone } : { error: `页面标的时区是「${String(label).trim()}」，和浏览器时区 ${pageZone || '（读不到）'}、config.timezone ${fallback || '（没配）'} 都对不上` };
}

// 页面上没标时区的平台（X、Instagram）：按浏览器自己的时区显示
export const PAGE_ZONE = `Intl.DateTimeFormat().resolvedOptions().timeZone||''`;
export function pageWall(at, pageZone, fallback) {
  const zone = [pageZone, fallback].find(validZone) || 'Asia/Shanghai', w = wallTime(at, zone);
  return { ...w, zone, text: `${wallText(w)}（${zone}）` };
}

// 核对：把页面上读回来的日期、时间按时区换回时间点，再和计划的时间点比（不是拿字符串比字符串）
export function checkWall(dateText, clockText, zone, at) {
  const d = parseDate(dateText), c = parseClock(clockText), shown = `${String(dateText || '').trim()} ${String(clockText || '').trim()}`.trim() || '没设';
  const want = `${wallText(wallTime(at, zone))}（${zone}）`;
  if (!d || !c) return { ok: false, msg: `定时读不懂：页面上是「${shown}」，应该是 ${want}` };
  const ts = instants({ ...d, ...c }, zone), plan = Math.floor(at / 60000) * 60000;
  if (!ts.includes(plan)) {
    const h = ts.length ? Math.round((ts[0] - plan) / 36e5 * 10) / 10 : null;
    return { ok: false, msg: `定时没设对：页面上是「${shown}」，应该是 ${want}${h === null ? '' : `，差 ${Math.abs(h)} 小时`}` };
  }
  return { ok: true, msg: `${shown}（${zone}）`, twice: ts.length > 1 };
}
