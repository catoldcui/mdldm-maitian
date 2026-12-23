// 时间换算。期望值都是手写的字面量（查日历得出），不用被测函数算。
import test from 'node:test';
import assert from 'node:assert/strict';
import { wallTime, offsetMin, instants, toIso, isoIn, parseDate, parseClock, dateLike, clockLike, parseOffset, pickZone, checkWall, hasOffset, validZone } from '../src/when.mjs';

const LA = 'America/Los_Angeles', BJ = 'Asia/Shanghai';
// 同一个时间点在两地墙上的时间
const CASES = [
  ['冬令时', '2026-12-26T02:00:00Z', [2026, 12, 25, 18, 0], [2026, 12, 26, 10, 0]],
  ['夏令时', '2026-07-05T01:30:00Z', [2026, 7, 4, 18, 30], [2026, 7, 5, 9, 30]],
  ['跨年', '2027-01-01T05:05:00Z', [2026, 12, 31, 21, 5], [2027, 1, 1, 13, 5]],
  ['夏令时开始前一分钟', '2027-03-14T09:59:00Z', [2027, 3, 14, 1, 59], [2027, 3, 14, 17, 59]],
  ['夏令时开始那一刻', '2027-03-14T10:00:00Z', [2027, 3, 14, 3, 0], [2027, 3, 14, 18, 0]],
  ['午夜', '2026-12-26T08:00:00Z', [2026, 12, 26, 0, 0], [2026, 12, 26, 16, 0]],
  ['正午', '2026-12-25T20:00:00Z', [2026, 12, 25, 12, 0], [2026, 12, 26, 4, 0]],
];
const w = ([y, m, d, hh, mm]) => ({ y, m, d, hh, mm });

for (const [name, utc, la, bj] of CASES) test(`时间点 ↔ 墙上时间：${name}`, () => {
  const at = Date.parse(utc);
  assert.deepEqual(wallTime(at, LA), w(la)); assert.deepEqual(wallTime(at, BJ), w(bj));
  assert.deepEqual(instants(w(la), LA), [at]); assert.deepEqual(instants(w(bj), BJ), [at]);
});

test('洛杉矶冬天 -8 小时、夏天 -7 小时，北京一直 +8', () => {
  assert.equal(offsetMin(Date.parse('2026-12-25T00:00:00Z'), LA), -480);
  assert.equal(offsetMin(Date.parse('2026-07-04T00:00:00Z'), LA), -420);
  assert.equal(offsetMin(Date.parse('2026-07-04T00:00:00Z'), BJ), 480);
});

test('夏令时跳过的一小时不存在，拨回的一小时有两个时间点', () => {
  assert.deepEqual(instants(w([2027, 3, 14, 2, 30]), LA), []);
  assert.deepEqual(instants(w([2026, 11, 1, 1, 30]), LA), [Date.parse('2026-11-01T08:30:00Z'), Date.parse('2026-11-01T09:30:00Z')]);
  assert.deepEqual(instants(w([2026, 2, 30, 9, 0]), LA), []);
});

test('发布素材里的定时：没写时区按 timezone 补当天的偏移，写了的原样留着', () => {
  assert.equal(toIso('2026-12-25 18:00', LA), '2026-12-25T18:00:00-08:00');
  assert.equal(toIso('2026-07-04 18:00', LA), '2026-07-04T18:00:00-07:00');
  assert.equal(toIso('2026-12-25 18:00', BJ), '2026-12-25T18:00:00+08:00');
  assert.equal(toIso('2026-12-25T18:00:00', LA), '2026-12-25T18:00:00-08:00');
  for (const s of ['2026-12-25T18:00:00+08:00', '2026-12-26T02:00:00Z', '2026-12-25T18:00-08:00']) assert.equal(toIso(s, LA), s);
  assert.throws(() => toIso('2027-03-14 02:30', LA), /不存在/);
  assert.throws(() => toIso('2026-11-01 01:30', LA), /出现两次.*-07:00.*-08:00/);
  assert.equal(toIso('明天下午六点', LA), '明天下午六点');
  assert.equal(isoIn(Date.parse('2026-12-26T02:00:00Z'), BJ), '2026-12-26T10:00:00+08:00');
  assert.ok(!hasOffset('2026-12-25 18:00') && !hasOffset('2026-12-25T18:00:00') && hasOffset('2026-12-25T18:00:00Z'));
});

test('日期写法：中文、英文缩写和全称、日在前、纯数字', () => {
  const D = { y: 2026, m: 12, d: 5 };
  for (const s of ['2026年12月5日', '2026-12-05', '2026/12/5', 'Dec 5, 2026', 'December 5, 2026', '5 Dec 2026', 'Dec 5, 2026\nScheduled']) assert.deepEqual(parseDate(s), D, s);
  const names = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
  names.forEach((n, i) => { assert.deepEqual(parseDate(`${n} 9, 2026`), { y: 2026, m: i + 1, d: 9 }); assert.equal(dateLike('Jan 1, 2027', { y: 2026, m: i + 1, d: 9 }), `${n} 9, 2026`); });
  assert.deepEqual(parseDate('Sept 9, 2026'), { y: 2026, m: 9, d: 9 });
  for (const s of ['12/05/2026', 'Dec 5', '', null]) assert.equal(parseDate(s), null, String(s));
});

test('照页面现有写法写日期和时间', () => {
  const v = w([2026, 12, 5, 18, 5]);
  assert.equal(dateLike('2026年12月23日', v), '2026年12月5日');
  assert.equal(dateLike('Dec 23, 2026', v), 'Dec 5, 2026');
  assert.equal(dateLike('December 23, 2026', v), 'December 5, 2026');
  assert.equal(dateLike('23 Dec 2026', v), '5 Dec 2026');
  assert.equal(dateLike('12/23/2026', v), null);
  assert.equal(clockLike('00:00', v), '18:05');
  assert.equal(clockLike('12:00 AM', v), '6:05 PM');
  assert.equal(clockLike('上午12:00', v), '下午6:05');
  assert.equal(clockLike('12:00 AM', { ...v, hh: 0 }), '12:05 AM');
  assert.equal(clockLike('12:00 AM', { ...v, hh: 12 }), '12:05 PM');
  assert.equal(clockLike('', v), null);
});

test('12 / 24 小时制', () => {
  for (const [s, hh, mm] of [['18:00', 18, 0], ['6:00 PM', 18, 0], ['6:00\u202fPM', 18, 0], ['6:00 p.m.', 18, 0], ['下午6:00', 18, 0], ['12:00 AM', 0, 0], ['12:30 PM', 12, 30], ['上午12:05', 0, 5], ['0:15', 0, 15]]) assert.deepEqual(parseClock(s), { hh, mm }, s);
  for (const s of ['', '6 PM', '24:10', '13:00 PM']) assert.equal(parseClock(s), null, s);
});

test('时区标签', () => {
  for (const [s, v] of [['GMT-0800', -480], ['(GMT-08:00) Los Angeles', -480], ['UTC-8', -480], ['GMT−07:00', -420], ['GMT+0800', 480], ['UTC+5:30', 330], ['GMT', 0], ['Pacific', null], ['', null]]) assert.equal(parseOffset(s), v, s);
});

test('选时区：标签对得上才用，对不上就停', () => {
  const winter = Date.parse('2026-12-26T02:00:00Z'), summer = Date.parse('2027-07-05T01:00:00Z'), now = Date.parse('2026-12-23T00:00:00Z');
  assert.equal(pickZone({ label: '', pageZone: LA, fallback: BJ, at: winter, now }).zone, LA);
  assert.equal(pickZone({ label: '', pageZone: '', fallback: LA, at: winter, now }).zone, LA);
  assert.equal(pickZone({ label: 'GMT-0800', pageZone: LA, fallback: BJ, at: winter, now }).zone, LA);
  assert.equal(pickZone({ label: 'GMT-0800', pageZone: LA, fallback: BJ, at: summer, now }).zone, LA, '标签还是今天的偏移，定时在夏令时');
  assert.equal(pickZone({ label: 'GMT-0800', pageZone: BJ, fallback: LA, at: winter, now }).zone, LA);
  assert.equal(pickZone({ label: 'GMT+0800', pageZone: LA, fallback: LA, at: winter, now }).zone, BJ);
  assert.match(pickZone({ label: 'GMT+0100', pageZone: LA, fallback: BJ, at: winter, now }).error, /对不上/);
  assert.match(pickZone({ label: '', pageZone: '', fallback: '', at: winter, now }).error, /读不到/);
  assert.ok(validZone(LA) && !validZone('Mars/Base') && !validZone(undefined));
});

test('核对：中英文页面、两个时区、冬夏令时读回来都等于原来的时间点', () => {
  const winter = Date.parse('2026-12-26T02:00:00Z'), summer = Date.parse('2026-07-05T01:30:00Z');
  for (const [d, c, z, at] of [
    ['Dec 25, 2026', '6:00 PM', LA, winter], ['2026年12月25日', '18:00', LA, winter],
    ['Dec 26, 2026', '10:00 AM', BJ, winter], ['2026年12月26日', '10:00', BJ, winter],
    ['Jul 4, 2026', '6:30 PM', LA, summer], ['2026年7月4日', '18:30', LA, summer],
    ['Jul 5, 2026', '9:30 AM', BJ, summer], ['2026年7月5日', '09:30', BJ, summer],
  ]) assert.equal(checkWall(d, c, z, at).ok, true, `${d} ${c} ${z}`);
});

test('核对：填错必须报错', () => {
  const at = Date.parse('2026-12-26T02:00:00Z');
  const bad = checkWall('Dec 26, 2026', '10:00 AM', LA, at);   // 把北京时间填进了太平洋时区的页面
  assert.equal(bad.ok, false); assert.match(bad.msg, /差 16 小时/);
  for (const [d, c] of [['Dec 25, 2026', '6:00 AM'], ['Dec 24, 2026', '6:00 PM'], ['Dec 25, 2027', '6:00 PM'], ['Dec 25, 2026', '6:15 PM'], ['', ''], ['Dec 25, 2026', ''], ['12/25/2026', '6:00 PM']]) assert.equal(checkWall(d, c, LA, at).ok, false, `${d} ${c}`);
  assert.match(checkWall('', '', LA, at).msg, /没设/);
});
