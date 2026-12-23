// YouTube 适配器在假上传页上走一遍完整填写：假页面只认自己语言的日期和时间写法，填错写法就不生效。不联网、不开浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// 适配器里的等待不用真等：定时器立刻触发，时钟往前拨同样的时长
const realTimeout = globalThis.setTimeout, realNow = Date.now; let skew = 0;
globalThis.setTimeout = (fn, ms = 0, ...a) => { skew += ms; return realTimeout(fn, 0, ...a); };
Date.now = () => realNow() + skew;
let page = null;
globalThis.chrome = { runtime: { id: 'test' }, debugger: { onDetach: { addListener() {} }, async attach() {}, async detach() {},
  async sendCommand(_t, method, p) {
    if (method === 'Runtime.evaluate') { const v = vm.runInContext(p.expression, page.ctx); return p.returnByValue ? { result: { value: v === undefined ? undefined : JSON.parse(JSON.stringify(v)) } } : { result: v ? { objectId: v } : {} }; }
    if (method === 'DOM.setFileInputFiles') { p.objectId.files = p.files; page.uploaded(p.objectId); return {}; }
    if (method === 'Input.insertText') { page.type(p.text); return {}; }
    if (method === 'Input.dispatchKeyEvent') { if (p.type === 'keyUp') page.key(p.key); return {}; }
    return {};
  } } };
const { default: youtube } = await import('../engine/lib/platforms/youtube.js');

const FORMATS = {
  en: { date: /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/, clock: /^\d{1,2}:\d{2} (AM|PM)$/, date0: 'Dec 23, 2026', clock0: '12:00 AM', tags: 'Tags' },
  zh: { date: /^\d{4}年\d{1,2}月\d{1,2}日$/, clock: /^\d{2}:\d{2}$/, date0: '2026年12月23日', clock0: '00:00', tags: '标签' },
};
// 真实页面（2026-12-23）：日期框里按回车会自己关；日期框没开着时按 Esc，整个上传框就关了。keepPicker = 回车后日期框还开着
// pub = 「公开」单选：open 进到这一步就看得到；folded 要先展开第一栏；gone 没有；dead 点了没反应
function fakePage(lang, zone, { label = '', stuck = false, keepPicker = false, pub = 'open' } = {}) {
  let folded = pub === 'folded' || pub === 'gone'; const F = FORMATS[lang]; let active = null, step = 'details', opened = false, picking = false, closed = false;
  class El { constructor(o = {}) { Object.assign(this, { innerText: '', attrs: {}, ...o }); } focus() { active = this; } select() {} click() { this.onclick && this.onclick(); } getClientRects() { return [1]; } getAttribute(k) { return this.attrs[k] ?? null; } dispatchEvent() {} }
  class Input extends El { get value() { return this._v || ''; } set value(v) { this._v = v; } }
  const file = new Input(), image = new Input({ accept: 'image/jpeg,image/png' }), boxes = [new El({ innerText: 'file name' }), new El()];
  const tagInput = new Input(), tags = [], kids = new El({ attrs: { 'aria-checked': 'false' }, onclick() { this.attrs['aria-checked'] = 'true'; } });
  const trigger = new El({ innerText: F.date0, onclick() { picking = true; dateIn.value = trigger.innerText; } }), dateIn = new Input(), clock = new Input(); clock.value = F.clock0; clock.shown = F.clock0;
  const everyone = new El({ attrs: { 'aria-checked': 'false' }, onclick() { if (pub !== 'dead') this.attrs['aria-checked'] = 'true'; } }), unfold = new El({ onclick() { if (pub !== 'gone') folded = false; } });
  const review = new El({ onclick() { step = 'review'; } }), expand = new El({ onclick() { opened = true; } });
  const all = (sel) => {
    if (closed) return [];
    if (sel.startsWith('#textbox')) return file.files ? boxes : [];
    if (sel === 'input[type=file]') return [file, image];
    if (sel.startsWith('ytcp-date-picker')) return picking ? [dateIn] : [];
    if (sel === 'ytcp-visibility-scheduler *') return label ? [{ childElementCount: 0, textContent: label }] : [];
    throw new Error(`假页面不认识 ${sel}`);
  };
  const one = (sel) => closed ? null : ({ 'input[type=file][name=Filedata]': file, '#toggle-button': new El(), 'button[test-id=REVIEW]': review, 'tp-yt-paper-radio-button[name=VIDEO_MADE_FOR_KIDS_NOT_MFK]': kids,
    'ytcp-uploads-dialog #privacy-radios [name=PUBLIC]': step === 'review' && !folded ? everyone : null, '#first-container-expand-button': step === 'review' ? unfold : null,
    '#second-container-expand-button': step === 'review' ? expand : null, '#datepicker-trigger': opened ? trigger : null }[sel] ?? (sel.includes(`aria-label="${F.tags}"`) ? tagInput : sel.includes('ytcp-datetime-picker input') && opened ? clock : null));
  const Zoned = function () { return { resolvedOptions: () => ({ timeZone: zone }) }; };
  const ctx = vm.createContext({ document: { querySelector: one, querySelectorAll: all }, getSelection: () => ({ selectAllChildren() {}, collapseToEnd() {} }), Event: class {}, Intl: { DateTimeFormat: Zoned } });
  return { ctx, boxes, tags, kids, everyone, trigger, clock, image, file, state: () => ({ picking, closed }),
    uploaded() {}, type(t) { if (active === tagInput) active.value = t; else if (active instanceof Input) active.value = t; else active.innerText = t; },
    key(k) {
      if (k === 'Escape') { if (picking) picking = false; else closed = true; }
      if (k !== 'Enter' || stuck) { if (stuck && active === clock) clock.value = clock.shown; return; }
      if (active === tagInput) { tags.push(tagInput.value); tagInput.value = ''; }
      if (active === dateIn && F.date.test(dateIn.value)) { trigger.innerText = dateIn.value; if (!keepPicker) picking = false; }
      if (active === clock) { if (F.clock.test(clock.value)) clock.shown = clock.value; clock.value = clock.shown; }
    } };
}
async function fill(p, schedule, { covers = {}, timezone = 'America/Los_Angeles' } = {}) {
  const out = { log: [], note: [], fail: [] };
  await youtube.fill({ tabId: 1, p, video: '/v/short.mp4', cover: (k) => covers[k] || null, timezone, schedule: schedule ? {} : null, scheduleAt: schedule ? Date.parse(schedule) : null,
    log: (m) => out.log.push(m), note: (m) => out.note.push(m), fail: (m) => out.fail.push(m) });
  return out;
}
const COPY = { title: 'Three knots every beginner should know', desc: 'Line one\nLine two\n\n#shorts', tags: ['knots', 'how to'] };
const LA = 'America/Los_Angeles', BJ = 'Asia/Shanghai';

// 期望的页面文字是手写的字面量
for (const [name, lang, zone, label, iso, date, clock] of [
  ['英文 · 太平洋 · 冬令时', 'en', LA, 'GMT-0800', '2026-12-25T18:00:00-08:00', 'Dec 25, 2026', '6:00 PM'],
  ['英文 · 太平洋 · 夏令时', 'en', LA, '', '2027-07-04T18:30:00-07:00', 'Jul 4, 2027', '6:30 PM'],
  ['英文 · 北京', 'en', BJ, 'GMT+0800', '2026-12-25T18:00:00-08:00', 'Dec 26, 2026', '10:00 AM'],
  ['中文 · 太平洋 · 冬令时', 'zh', LA, 'GMT-0800', '2026-12-26T10:00:00+08:00', '2026年12月25日', '18:00'],
  ['中文 · 太平洋 · 夏令时', 'zh', LA, '', '2027-07-05T09:30:00+08:00', '2027年7月4日', '18:30'],
  ['中文 · 北京（原有行为）', 'zh', BJ, 'GMT+0800', '2026-12-26T10:00:00+08:00', '2026年12月26日', '10:00'],
  ['日期不用改，只改时间', 'en', LA, '', '2026-12-23T23:45:00-08:00', 'Dec 23, 2026', '11:45 PM'],
  ['午夜', 'en', LA, '', '2026-12-26T00:00:00-08:00', 'Dec 26, 2026', '12:00 AM'],
]) test(`定时：${name}`, async () => {
  page = fakePage(lang, zone, { label });
  const r = await fill(COPY, iso);
  assert.deepEqual(r.fail, []);
  assert.deepEqual([page.trigger.innerText, page.clock.value], [date, clock]);
  assert.equal(page.boxes[0].innerText, COPY.title); assert.equal(page.boxes[1].innerText, COPY.desc); assert.deepEqual(page.tags, COPY.tags);
  assert.equal(page.kids.attrs['aria-checked'], 'true');
  assert.equal(r.note.some(n => n.includes('config.timezone')), zone !== LA);
});

for (const keepPicker of [false, true]) test(`填完日期后上传框还开着（回车后日期框${keepPicker ? '没关' : '自己关了'}）`, async () => {
  page = fakePage('en', LA, { keepPicker, label: 'Default set to local time zone (GMT-0800)' });
  const r = await fill(COPY, '2026-12-29T18:00:00-08:00');
  assert.deepEqual(r.fail, []);
  assert.deepEqual([page.trigger.innerText, page.clock.value, page.state()], ['Dec 29, 2026', '6:00 PM', { picking: false, closed: false }]);
});

test('页面没吃进去时报错，不当成设好了', async () => {
  page = fakePage('en', LA, { stuck: true });
  assert.match((await fill(COPY, '2026-12-25T18:00:00-08:00')).fail.join(), /定时没设对/);
});

test('页面时区标签对不上：不填、报错', async () => {
  page = fakePage('en', LA, { label: 'GMT+0300' });
  const r = await fill(COPY, '2026-12-25T18:00:00-08:00');
  assert.match(r.fail.join(), /对不上.*定时没有填/); assert.equal(page.clock.value, '12:00 AM');
});

test('竖版短片：没有封面、没有定时、没有标签和说明也能填', async () => {
  page = fakePage('en', LA);
  const r = await fill({ title: 'Quick tip' }, null);
  assert.deepEqual(r.fail, []); assert.equal(page.image.files, undefined); assert.equal(page.file.files[0], '/v/short.mp4');
  assert.ok(r.note.some(n => n.includes('没有 16:9 封面')));
});

test('没有定时：选「公开」；第一栏收着就先展开；选不上就停下写明', async () => {
  for (const lang of ['en', 'zh']) for (const pub of ['open', 'folded']) {
    page = fakePage(lang, LA, { pub }); const r = await fill({ title: 'Quick tip' }, null);
    assert.deepEqual(r.fail, [], `${lang} ${pub}`); assert.equal(page.everyone.attrs['aria-checked'], 'true', `${lang} ${pub}`); assert.equal(page.kids.attrs['aria-checked'], 'true');
  }
  page = fakePage('en', LA, { pub: 'gone' }); assert.match((await fill({ title: 'Quick tip' }, null)).fail.join(), /找不到「公开」选项/);
  page = fakePage('en', LA, { pub: 'dead' }); assert.match((await fill({ title: 'Quick tip' }, null)).fail.join(), /「公开」没选上/);
  page = fakePage('en', LA); assert.deepEqual((await fill(COPY, '2026-12-25T18:00:00-08:00')).fail, []); assert.equal(page.everyone.attrs['aria-checked'], 'false', '有定时就不选公开');
});

test('有封面照旧上传缩略图', async () => {
  page = fakePage('zh', BJ);
  await fill(COPY, null, { covers: { '16x9': '/v/封面/cover-16x9.jpg' } });
  assert.deepEqual(page.image.files, ['/v/封面/cover-16x9.jpg']);
});
