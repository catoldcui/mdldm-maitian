// TikTok 的通行密钥推广弹窗：只点取消类按钮或关闭叉，别的一概不碰。页面表达式在假 DOM 里真的执行，不联网、不开浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { ttNoPasskey } from '../src/tiktok-passkey.mjs';
import { EN, SITES, TEXT, setup } from './studio-setup.mjs';

const TITLE = 'Create a passkey for an easier login';
// 按钮写成字，或 { text, aria }。点了记进 pressed；stays = 点了也不关
function page(dialogs) {
  const pressed = [], open = new Set(dialogs);
  const el = (o) => ({ innerText: '', getClientRects: () => (o.hidden ? [] : [1]), getAttribute: () => null, contains: () => false, ...o });
  const boxes = dialogs.map((d) => { const box = el({ hidden: d.hidden, innerText: [d.title ?? TITLE, d.body ?? 'Use your fingerprint or face.', ...(d.buttons || []).map(b => b.text ?? b)].join('\n'),
    querySelectorAll: () => (d.buttons || []).map((b) => el({ innerText: b.text ?? b, getAttribute: (a) => (a === 'aria-label' ? b.aria ?? null : null), click() { pressed.push(b.aria || b); if (!d.stays) open.delete(d); } })) }); return [d, box]; });
  const outside = el({ innerText: 'Cancel', click: () => pressed.push('弹窗外面的') });
  const ctx = vm.createContext({ document: { querySelectorAll: (s) => (s.startsWith('[role=dialog]') ? boxes.filter(([d]) => open.has(d)).map(([, b]) => b) : [outside]) } });
  return { pressed, run: async (e) => vm.runInContext(e, ctx) };
}
async function close(dialogs) {
  const p = page(dialogs), logs = [], result = await ttNoPasskey(p.run, async () => {}, (m) => logs.push(m));
  return { result, pressed: p.pressed, logs };
}
const CREATE = ['Use passkey', 'Create', 'Create passkey', 'Continue', 'Turn on'];

for (const word of ['Cancel', 'Not now', 'Maybe later', 'Skip', '取消', '以后再说', '暂不']) test(`只点「${word}」，旁边的创建类按钮不点`, async () => {
  const r = await close([{ buttons: [...CREATE, word] }]);
  assert.equal(r.result, true); assert.deepEqual(r.pressed, [word]);
  assert.deepEqual(r.logs, [`TikTok 弹出通行密钥的推广窗口，已点「${word}」关掉`]);
});

test('中文标题、正文里才提到 passkey，都认', async () => {
  for (const d of [{ title: '创建通行密钥，登录更方便', body: '' }, { title: 'Log in faster next time', body: 'Set up a passkey.' }]) assert.deepEqual((await close([{ ...d, buttons: ['Create', 'Not now'] }])).pressed, ['Not now']);
});

test('没有取消类的字：点关闭叉；有取消类的字就先点字', async () => {
  const x = { text: '', aria: 'Close' };
  let r = await close([{ buttons: ['Create', x] }]); assert.equal(r.result, true); assert.deepEqual(r.pressed, ['Close']); assert.match(r.logs[0], /已点「关闭叉」/);
  r = await close([{ buttons: [x, 'Create', 'Skip'] }]); assert.deepEqual(r.pressed, ['Skip']);
});

test('没有能点的：什么都不点，返回 false', async () => {
  for (const buttons of [CREATE, ['Create', 'Cancel subscription', 'Not now, create one', 'cancel'], ['Create', { text: 'Create passkey', aria: 'Close' }], []]) {
    const r = await close([{ buttons }]); assert.equal(r.result, false, String(buttons)); assert.deepEqual(r.pressed, []);
  }
});

test('不是通行密钥的弹窗、身份验证、看不见的弹窗、没有弹窗：都不碰', async () => {
  for (const d of [{ title: 'Updated Terms of Service', body: 'Please review.' }, { title: 'Switch to a Business Account', body: '' }, { title: "Verify it's you", body: 'Use your passkey.' }, { title: '身份验证', body: '用通行密钥验证' }, { hidden: true }]) {
    const r = await close([{ ...d, buttons: ['Cancel', { text: '', aria: 'Close' }] }]); assert.equal(r.result, null, d.title); assert.deepEqual(r.pressed, []);
  }
  assert.equal((await close([])).result, null);
});

test('和条款弹窗同时开着：只关通行密钥那个', async () => {
  const r = await close([{ title: 'Updated Terms of Service', body: '', buttons: ['Cancel', 'Agree'] }, { buttons: ['Create', 'Maybe later'] }]);
  assert.deepEqual(r.pressed, ['Maybe later']);
});

test('点了没关掉：返回 false，记下来，只点这一次', async () => {
  const r = await close([{ buttons: ['Cancel'], stays: true }]);
  assert.equal(r.result, false); assert.deepEqual(r.pressed, ['Cancel']); assert.deepEqual(r.logs, ['TikTok 的通行密钥弹窗点了「Cancel」还开着']);
});

test('页面读不了：当作没有', async () => {
  assert.equal(await ttNoPasskey(async () => { throw new Error('页面已关'); }, async () => {}), null);
});

// ---------- 走完整的 hub run ----------
const logged = (f) => f.sql("SELECT result FROM logs WHERE action = 'passkey'").map(r => r.result);
for (const site of EN.filter(s => SITES[s].id === 'tiktok')) {
  const S = SITES[site];
  test(`${site} · 提交前弹出通行密钥窗口：点取消，接着发`, (t) => {
    const f = setup(t, site, { form: { passkey: ['Create passkey', 'Cancel'] } }); f.run();
    assert.deepEqual(f.state().clicks, ['Cancel', S.later], f.task().detail); assert.equal(f.task().state, 'scheduled');
    assert.deepEqual(logged(f), ['TikTok 弹出通行密钥的推广窗口，已点「Cancel」关掉']);
  });
  test(`${site} · 通行密钥窗口没有取消按钮：一个都不点，停下写明`, (t) => {
    const f = setup(t, site, { form: { passkey: ['Create passkey'] } }); f.run();
    assert.deepEqual(f.state().clicks, []); assert.equal(f.task().state, 'awaiting_user'); assert.match(f.task().detail, /通行密钥弹窗，没能自动关掉，没点/);
  });
  const link = 'https://example.com/guide', popup = (...buttons) => [{ text: `${TITLE} Use your face. ${buttons.join(' ')}`, buttons }];
  const commented = (t, buttons) => setup(t, site, { timed: false, plan: { comment: { link } }, extra: { watch: { fixedDialogs: popup(...buttons) } } });
  test(`${site} · 视频页弹出通行密钥窗口：点掉，评论照发一次`, (t) => {
    const f = commented(t, ['Create passkey', 'Not now']); const out = f.run();
    assert.deepEqual(f.state().clicks, [S.now, 'Not now', '评论', 'Not now'], out);   // 回页面确认时又开了一页，弹窗又出来一次
    assert.match(out, /评论：已发/); assert.equal(logged(f).length, 2);
  });
  test(`${site} · 视频页的通行密钥窗口没有取消按钮：不点，评论停下`, (t) => {
    const f = commented(t, ['Create passkey']); const out = f.run();
    assert.deepEqual(f.state().clicks, [S.now]); assert.match(out, /页面上开着弹窗「Create a passkey/); assert.deepEqual(logged(f), []);
  });
}
