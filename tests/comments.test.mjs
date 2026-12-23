// 视频公开后发一条带链接的评论：校验、什么时候发、只发一次、对不上就停。走完整的 hub 命令，浏览器是假的（fake-studio.mjs）。不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { validate } from '../engine/lib/bundle.js';
import { commentOf, sameLink, videoKey } from '../src/comment-plan.mjs';
import { EN, SITES, TEXT, setup } from './studio-setup.mjs';

const LINK = 'https://example.com/guide', comment = { link: LINK };
const opened = (f) => f.state().calls.filter(c => c.startsWith('watch')).length, typed = (f) => f.state().calls.filter(c => c.startsWith('type ')).map(c => c.slice(5));
const sent = (f) => f.state().clicks.filter(c => c === '评论').length;
const record = (f) => { const r = f.sql("SELECT value FROM meta WHERE key LIKE 'comment:%'")[0]; return r ? JSON.parse(r.value) : null; };
const live = (S) => ({ links: { [S.id]: { status: '已发布', url: S.url } } });
// 立即发、已经公开、写了整期链接的一期；watch 改视频页上的一处
const now = (t, site, watch = {}, o = {}) => setup(t, site, { timed: false, plan: { comment }, ...o, extra: { watch, ...o.extra } });

// ---------- 怎么写 ----------
test('整期一个链接，单个平台可以覆盖；没写文字只发链接，没给链接就没有评论', () => {
  const C = (comment, platforms = { youtube: {}, tiktok: {} }) => { const pj = { comment, platforms }; return [commentOf(pj, 'youtube'), commentOf(pj, 'tiktok')].map(c => c && c.body); };
  assert.deepEqual(C(undefined), [null, null]);
  assert.deepEqual(C({ link: LINK }), [LINK, LINK]);
  assert.deepEqual(C({ link: LINK, text: ' Full guide: ' }), [`Full guide: ${LINK}`, `Full guide: ${LINK}`]);
  assert.deepEqual(C({ text: 'Full guide:' }), [null, null], '只有文字、没有链接，不发');
  assert.deepEqual(C({ link: LINK, text: 'Hi' }, { youtube: { comment: { link: 'http://example.com/yt' } }, tiktok: { comment: { text: 'Yo' } } }), ['Hi http://example.com/yt', `Yo ${LINK}`], '只写了一项的，另一项用整期的');
  assert.deepEqual(C(undefined, { youtube: { comment: { link: LINK } }, tiktok: {} }), [LINK, null]);
  assert.deepEqual(C({ link: LINK }, { youtube: { skip: '发过了' }, xhs: {} }), [null, null]);
  assert.equal(commentOf({ comment: { link: LINK }, platforms: { xhs: {}, x: {} } }, 'xhs'), null);
  assert.throws(() => C({ link: 'ftp://example.com/a' }), /评论链接/);
});

test('校验：链接只收 http/https，写给别的平台报错，文字只能一行', () => {
  const P = { youtube: { title: 'x', covers: [] }, tiktok: { caption: 'x', covers: [] }, xhs: { title: '标题', body: '正文', covers: [] }, x: { text: 'x', covers: [] } };
  const V = (comment, more = {}, base = P) => validate({ version: 1, video: 'a.mp4', ...(comment === undefined ? {} : { comment }), platforms: Object.fromEntries(Object.entries(base).map(([k, p]) => [k, { ...p, ...more[k] }])) });
  assert.deepEqual(V(undefined).errors, []); assert.ok(!V(undefined).warnings.some(w => /评论/.test(w)));
  for (const link of [LINK, 'http://example.com', 'HTTPS://example.com/a?b=c#d']) assert.deepEqual(V({ link }).errors, [], link);
  assert.ok(V({ link: LINK }).warnings.some(w => /点不开/.test(w)), '提醒链接点不开');
  for (const link of ['', null, 5, 'example.com', 'www.example.com', 'ftp://example.com', 'javascript:alert(1)', 'mailto:a@example.com', 'https://', 'https://example.com/a b', ` ${LINK}`]) assert.match(V({ link }).errors.join(), /整期：评论链接/, String(link));
  for (const text of ['a\nb', 5]) assert.match(V({ link: LINK, text }).errors.join(), /评论文字只能写一行/);
  for (const bad of ['https://example.com', [LINK], null]) assert.match(V(bad).errors.join(), /comment 要写成/);
  assert.match(V({ url: LINK }).errors.join(), /不认识 url/);
  assert.match(V(undefined, { tiktok: { comment: { link: 'x' } } }).errors.join(), /^TikTok：评论链接/);
  assert.match(V(undefined, { xhs: { comment } }).errors.join(), /^小红书：不能写评论链接/); assert.match(V(undefined, { x: { comment } }).errors.join(), /^X：不能写评论链接/);
  assert.match(V(undefined, { xhs: { comment, skip: '发过了' } }).errors.join(), /^小红书：不能写评论链接/, '设了 skip 也要说');
  assert.match(V({ text: '只有字' }).warnings.join(), /不会发评论/); assert.match(V({ link: LINK }, {}, { xhs: P.xhs }).warnings.join(), /不会发评论/);
  assert.match(V({ link: LINK, text: 'a'.repeat(150) }).warnings.join(), /TikTok：评论 \d+ 字/); assert.ok(!V({ link: LINK, text: 'a'.repeat(120) }).warnings.some(w => /TikTok：评论/.test(w)));
});

test('校验：TikTok 的评论只有链接时提醒加文字，不拦；别家不提醒', () => {
  const P = { youtube: { title: 'x', covers: [] }, tiktok: { caption: 'x', covers: [] } }, bare = (r) => { assert.deepEqual(r.errors, []); return r.warnings.filter(w => /只有链接、没有文字/.test(w)); };
  const V = (comment, tiktok = {}, base = P) => validate({ version: 1, video: 'a.mp4', comment, platforms: { ...base, ...(base.tiktok ? { tiktok: { ...base.tiktok, ...tiktok } } : {}) } });
  for (const text of [undefined, '', '  ']) assert.match(bare(V({ link: LINK, ...(text === undefined ? {} : { text }) })).join(), /^TikTok：/, JSON.stringify(text));
  assert.equal(bare(V({ link: LINK, text: 'Full guide:' })).length, 0);
  assert.equal(bare(V({ link: LINK }, { comment: { text: 'Full guide:' } })).length, 0, 'TikTok 那一节单独写了文字');
  assert.equal(bare(V({ link: LINK, text: 'Full guide:' }, { comment: { text: '' } })).length, 1, 'TikTok 那一节把文字清空了');
  assert.equal(bare(V({ link: LINK }, {}, { youtube: P.youtube })).length, 0, '只发 YouTube');
});

test('认视频编号，认同一个链接', () => {
  for (const u of ['https://youtu.be/ab-C_1', 'https://www.youtube.com/watch?v=ab-C_1', 'https://www.youtube.com/watch?t=5&v=ab-C_1', 'https://www.youtube.com/shorts/ab-C_1?x=1']) assert.equal(videoKey('youtube', u), 'ab-C_1', u);
  assert.equal(videoKey('tiktok', 'https://www.tiktok.com/@a.b/video/7100?x=1'), '7100');
  for (const [id, u] of [['youtube', 'https://example.com/watch?v=abc'], ['youtube', ''], ['youtube', null], ['tiktok', 'https://www.tiktok.com/@a/photo/7100'], ['tiktok', 'https://example.com/@a/video/7100']]) assert.equal(videoKey(id, u), '');
  assert.ok(sameLink(LINK, `${LINK}/`) && sameLink('https://youtu.be/abc', 'https://www.youtube.com/watch?v=abc'));
  assert.ok(!sameLink(LINK, `${LINK}s`) && !sameLink('', '') && !sameLink('不是链接', '不是链接') && !sameLink('https://youtu.be/abc', 'https://youtu.be/abd'));
});

// ---------- 什么时候发 ----------
for (const site of EN) {
  const S = SITES[site];
  test(`${site} · 没给链接：不发，也不打开视频页`, (t) => {
    const f = setup(t, site, { timed: false }); f.run();
    assert.equal(f.task().state, 'published'); assert.match(f.hub('comment', 'ep').out, /没写评论链接/);
    assert.equal(opened(f), 0); assert.deepEqual(f.state().clicks, [S.now]); assert.equal(record(f), null);
  });

  for (const [name, plan, own, body] of [
    ['整期一个链接', { comment }, {}, LINK], ['链接加一句话', { comment: { link: LINK, text: 'Full guide:' } }, {}, `Full guide: ${LINK}`],
    ['单个平台覆盖', { comment: { link: LINK, text: 'Hi' } }, { comment: { link: 'https://example.com/own' } }, 'Hi https://example.com/own'], ['只写在这个平台里', {}, { comment }, LINK],
  ]) test(`${site} · ${name}：公开后发一次，重跑、补发都不再发`, (t) => {
    const f = setup(t, site, { timed: false, plan, platform: own }); const out = f.run();
    assert.deepEqual(f.state().clicks, [S.now, '评论']); assert.deepEqual(typed(f), [body]); assert.equal(record(f).state, 'posted');
    assert.equal(f.task().state, 'published'); assert.equal(f.task().url, S.url); assert.match(out, /评论：已发/);
    const n = opened(f); f.run(); f.run('--force'); assert.match(f.hub('comment', 'ep').out, /评论：已发/);
    assert.equal(sent(f), 1); assert.equal(opened(f), n, '发过的不再打开视频页'); assert.match(f.hub('status', 'ep').out, /评论：已发/);
  });

  test(`${site} · 定时的：公开之前不发，公开之后 hub comment 补发一次`, (t) => {
    const f = setup(t, site, { plan: { comment } }); assert.match(f.run(), /等视频公开后再发.*hub comment ep/);
    f.patch({ links: { [S.id]: { status: '定时', url: S.url } } });
    assert.match(f.hub('comment', 'ep').out, /还没确认公开（已定时）/); assert.equal(opened(f), 0); assert.equal(record(f), null);
    f.patch(live(S)); assert.match(f.hub('comment', 'ep').out, /评论：已发/);
    assert.deepEqual(f.state().clicks, [S.later, '评论']); assert.equal(f.task().state, 'published');
    f.hub('comment', 'ep'); assert.equal(sent(f), 1);
  });

  for (const [name, o, args] of [['整期 publish:false', { plan: { comment, publish: false } }, []], ['单个平台 publish:false', { plan: { comment }, platform: { publish: false } }, []], ['--no-publish', { plan: { comment } }, ['--no-publish']]]) {
    const held = (t) => {   // 填好停着、还没公开：不发，也不打开视频页
      const f = setup(t, site, { timed: false, ...o }); assert.match(f.run(...args), /等视频公开后再发/); assert.equal(f.task().state, 'awaiting_user');
      assert.match(f.hub('comment', 'ep', ...args).out, /还没确认公开（待你点发布）/); assert.equal(opened(f), 0); assert.equal(sent(f), 0); assert.equal(record(f), null); return f;
    };
    test(`${site} · ${name}：没公开不发；用 hub submit 发出去以后照样发评论，只发一次`, (t) => {
      const f = held(t); assert.match(f.hub('submit', 'ep', f.id, ...args).out, /已发布[\s\S]*评论：已发/);
      f.hub('comment', 'ep', ...args); assert.deepEqual(f.state().clicks, [S.now, '评论']); assert.equal(record(f).state, 'posted'); assert.equal(f.task().state, 'published');
    });
    test(`${site} · ${name}：你自己在页面上点了发布，公开后 hub comment 照样发一次`, (t) => {
      const f = held(t); f.patch(live(S)); assert.match(f.hub('comment', 'ep', ...args).out, /评论：已发/);
      f.hub('comment', 'ep', ...args); assert.deepEqual(f.state().clicks, ['评论'], '代码没替你点发布'); assert.equal(f.task().state, 'published');
    });
  }

  test(`${site} · 发布状态没确认上：不发`, (t) => {
    const f = now(t, site, {}, { extra: { listAfterClick: S.drafts } }); f.run();
    assert.equal(f.task().state, 'awaiting_user'); assert.match(f.hub('comment', 'ep').out, /还没确认公开/); assert.equal(opened(f), 0); assert.equal(sent(f), 0);
  });

  test(`${site} · 列表说已发布、视频页上看还没公开：先不发也不记失败，公开了再发`, (t) => {
    const yt = S.id === 'youtube', cases = yt ? [{ flags: { isPrivate: true } }, { micro: { isUnlisted: true } }, { micro: { isUnlisted: null } }, { status: 'LOGIN_REQUIRED' }]
      : [{ flags: { privateItem: true } }, { flags: { secret: true } }, { flags: { forFriend: true } }, { flags: { isReviewing: true } }, { flags: { takeDown: 1 } }, { status: 'x' }];
    const f = now(t, site, cases[0]); f.run();
    // null 代表页面上没有这个字段：读不到的不能当成已公开
    for (const w of [...cases, ...cases.filter(c => c.flags).map(c => ({ flags: Object.fromEntries(Object.keys(c.flags).map(k => [k, null])) }))]) {
      f.patch({ watch: w }); assert.match(f.hub('comment', 'ep').out, /还没公开/, JSON.stringify(w));
      assert.equal(sent(f), 0); assert.equal(record(f), null); assert.deepEqual(typed(f), []);
    }
    f.patch({ watch: {} }); f.hub('comment', 'ep'); assert.equal(sent(f), 1); assert.equal(record(f).state, 'posted');
  });

  // ---------- 对不上就停 ----------
  for (const [name, watch, why, wrote] of [
    ['页面上的视频编号不对', { vid: '999' }, /不是这条视频/], ['页面显示的是另一条', { shown: '999' }, /不是这条视频/], ['地址对、页面数据是另一条', { vid: '999', shown: S.id === 'youtube' ? 'abc' : '7100' }, /不是这条视频/],
    ['登录的是别的账号', { mine: false }, /不是发这条视频的账号/], ['读不到登录的是谁', { mine: null }, /不是发这条视频的账号/],
    ['标题对不上', { title: 'Another video' }, /标题或文案/], ['评论关了', { off: 'Comments are turned off. Learn more' }, S.id === 'youtube' ? /Comments are turned off/ : /没找到评论框/],
    ['开着没见过的弹窗', { fixedDialogs: ['Verify it is you'] }, /弹窗「Verify it is you」/], ['已有的评论没读出来', { count: 5 }, /没读出来/], ['有两个评论框', { boxes: 2 }, /评论框有 2 个/], ['评论框里已经有字', { draft: 'half a sentence' }, /已经有字/],
    ['字没写全', { max: 9 }, /不一致/, true], ['发送按钮有两个', { sends: 2 }, /发送按钮有 2 个/, true], ['没有发送按钮', { sends: 0 }, /发送按钮有 0 个/, true], ['发送按钮点不了', { sendOff: true }, /点不了/, true],
    ['打字时跳到了别的视频', { typed: { vid: '999' } }, /不是这条视频/, true], ['打字时弹出了东西', { typed: { dialogs: ['Hold on'] } }, /弹窗「Hold on」/, true], ['页面打不开', { openError: '断网了' }, /断网了/],
    ...(S.id === 'tiktok' ? [['出现人机验证', { captcha: true }, /人机验证/]] : []),
  ]) test(`${site} · ${name}：没点发送，写明原因，视频状态不变；处理好以后 hub comment 能再试`, (t) => {
    const f = now(t, site, watch); f.run();
    assert.equal(sent(f), 0); assert.equal(typed(f).length, wrote ? 1 : 0); assert.equal(record(f).state, 'stopped'); assert.match(record(f).detail, why);
    assert.equal(f.task().state, 'published'); assert.equal(f.task().url, S.url); assert.doesNotMatch(f.task().detail, /评论/); assert.match(f.hub('status', 'ep').out, /评论：没发/);
    f.patch({ watch: {} }); f.hub('comment', 'ep'); assert.equal(sent(f), 1); assert.equal(record(f).state, 'posted');
  });

  test(`${site} · 自己已经发过带这个链接的：不再发；别人发的、别的链接不算`, (t) => {
    const f = now(t, site, { comments: [{ me: true, text: `See ${LINK}/ now`, link: LINK }] }); f.run();
    assert.equal(sent(f), 0); assert.deepEqual(typed(f), []); assert.equal(record(f).state, 'posted'); assert.match(record(f).detail, /已经发过/);
    const g = now(t, site, { comments: [{ me: false, text: LINK, link: LINK }, { me: true, text: `${LINK}-2`, link: `${LINK}-2` }] }); g.run();
    assert.equal(sent(g), 1); assert.equal(record(g).state, 'posted');
  });

  for (const [name, watch, why] of [['点完页面上没有', { after: 'none' }, /没看到这条评论/], ['点完弹出没见过的框', { after: 'dialog' }, /弹出「Something went wrong」/], ['点的时候页面断了', { after: 'none', sendThrows: true }, /没看到/]]) test(`${site} · ${name}：记下来，不点第二次，后来看到了再改成已发`, (t) => {
    const f = now(t, site, watch); f.run();
    assert.equal(sent(f), 1); assert.equal(record(f).state, 'clicked'); assert.match(record(f).detail, why); assert.equal(f.task().state, 'published');
    f.patch({ watch: {} }); assert.match(f.hub('comment', 'ep').out, /没确认上/); f.run(); assert.equal(sent(f), 1);
    f.patch({ watch: { openError: '断网了' } }); f.hub('comment', 'ep'); assert.equal(record(f).state, 'clicked', '读不到也不能当成没点过');
    f.patch({ watch: { flags: S.id === 'youtube' ? { isPrivate: true } : { privateItem: true } } }); f.hub('comment', 'ep'); assert.equal(record(f).state, 'clicked');
    f.patch({ watch: { comments: [{ me: true, text: LINK, link: LINK }] } }); assert.match(f.hub('comment', 'ep').out, /评论：已发/);
    assert.equal(sent(f), 1); assert.equal(typed(f).length, 1); assert.equal(record(f).state, 'posted');
  });

  test(`${site} · 点完没看到：把页面提示和评论框的样子写进原因`, (t) => {
    const f = now(t, site, { after: 'none', tips: ['Try again later'] }); f.run();
    assert.equal(record(f).state, 'clicked'); assert.match(record(f).detail, /页面提示「Try again later」；点完评论框已经空了/); assert.equal(sent(f), 1);
    const g = now(t, site, { after: 'none', keepText: true }); g.run();
    assert.equal(record(g).state, 'clicked'); assert.match(record(g).detail, /点完评论框里的字还在/); assert.doesNotMatch(record(g).detail, /页面提示/); assert.equal(sent(g), 1);
    const h = now(t, site, { tips: ['Comment posted'] }); h.run(); assert.equal(record(h).detail, '已发，回页面看到了', '看到了就不写这些');
  });

  test(`${site} · 点的那一下报错、其实发出去了：回去看到就算已发`, (t) => {
    const f = now(t, site, { sendThrows: true }); f.run(); assert.equal(sent(f), 1); assert.equal(record(f).state, 'posted');
  });

  test(`${site} · 点完那一刻中控断掉：之前已经记下了，再跑也不点第二次`, (t) => {
    const f = now(t, site, { after: 'none', killed: true }); assert.equal(f.hub('run', 'ep').code, 9); assert.equal(sent(f), 1); assert.equal(record(f).state, 'clicked');
    f.patch({ watch: {} }); f.hub('comment', 'ep'); assert.equal(sent(f), 1); assert.equal(record(f).state, 'clicked');
  });

  test(`${site} · 发之前 publish.json 被改坏：不打开视频页，写明原因`, (t) => {
    const f = setup(t, site, { timed: false, plan: { comment: { link: 'ftp://example.com/a' } } }); f.run();
    assert.equal(opened(f), 0); assert.equal(sent(f), 0); assert.match(record(f).detail, /评论链接/); assert.equal(f.task().state, 'published');
    const r = f.hub('comment', 'ep'); assert.equal(r.code, 1); assert.match(r.out, /评论链接/);
  });
}

// 真实页面上见到的字幕设置框：没人点它也会出现，和真弹窗同一套结构，只有里面的标记不同
const CAPTIONS = { e2e: 'desktop-playback-caption-modal', text: 'Captions Show captions (unavailable)' };
test('TikTok 播放器的字幕设置框不算弹窗：照常发一次，回看也不受影响', (t) => {
  const f = now(t, 'TikTok 英文', { fixedDialogs: [CAPTIONS] }); f.run(); assert.equal(sent(f), 1); assert.equal(record(f).state, 'posted');
  const g = now(t, 'TikTok 英文', { after: 'none', fixedDialogs: [CAPTIONS] }); g.run(); assert.equal(record(g).state, 'clicked'); assert.doesNotMatch(record(g).detail, /弹/);
  g.patch({ watch: { fixedDialogs: [CAPTIONS], comments: [{ me: true, text: LINK, link: LINK }] } }); g.hub('comment', 'ep'); assert.equal(record(g).state, 'posted'); assert.equal(sent(g), 1);
});
test('TikTok 字幕设置框以外的弹窗照样停下，和它同时开着也一样', (t) => {
  for (const fixedDialogs of [[CAPTIONS, 'Verify it is you'], [{ e2e: 'some-other-modal', text: 'Verify it is you' }]]) {
    const f = now(t, 'TikTok 英文', { fixedDialogs }); f.run(); assert.equal(sent(f), 0); assert.deepEqual(typed(f), []); assert.equal(record(f).state, 'stopped'); assert.match(record(f).detail, /弹窗「Verify it is you」/);
  }
});

test('点过发送的，之后 publish.json 写坏了再跑：还是记着点过', (t) => {
  const f = now(t, 'YouTube 英文', { after: 'none' }); f.run(); assert.equal(record(f).state, 'clicked');
  f.project({ comment: { link: 'ftp://example.com/a' } }); f.hub('mark', 'ep', 'youtube', 'planned'); f.patch({ list: [] }); f.run();
  assert.equal(f.state().clicks.filter(c => c === 'Publish').length, 2); assert.equal(sent(f), 1); assert.equal(record(f).state, 'clicked'); assert.match(record(f).detail, /评论链接/);
});

test('YouTube 把链接显示成截短的字：看它真正指向的地址', (t) => {
  const f = now(t, 'YouTube 英文', { comments: [{ me: true, text: 'x', shown: 'https://example.com/gu...', link: LINK }] }); f.run();
  assert.equal(sent(f), 0); assert.equal(record(f).state, 'posted');
});

test('评论数写着「Comments」没有数字、一条也没有：当成没有评论，照常发', (t) => {
  const f = now(t, 'YouTube 英文', { count: null }); f.run(); assert.equal(sent(f), 1); assert.equal(record(f).state, 'posted');
});

test('hub comment：--only 只管一家；没有这三家、没有这一期都说清楚', (t) => {
  const platforms = { youtube: { title: TEXT }, tiktok: { caption: TEXT } }, f = setup(t, 'TikTok 英文', { plan: { comment }, platforms }); f.run('--only', 'tiktok');
  f.patch({ links: { ...live(SITES['YouTube 英文']).links, ...live(SITES['TikTok 英文']).links } });
  const r = f.hub('comment', 'ep', '--only', 'tiktok'); assert.match(r.out, /TikTok 评论：已发/); assert.doesNotMatch(r.out, /YouTube 评论/); assert.equal(sent(f), 1);
  assert.match(f.hub('comment', 'ep', '--only', 'xhs').out, /只有这三家/); assert.match(f.hub('comment', 'nope').out, /没有这一期/);
  f.patch({ watch: {} }); assert.match(f.hub('comment', 'ep').out, /YouTube 评论：已发[\s\S]*TikTok 评论：已发/); assert.equal(sent(f), 2, '两家各发一条');
});

test('hub submit 之后说清楚评论的情况；视频链接没拿到或认不出，不发', (t) => {
  const manual = ['youtube'], submit = (o) => { const f = setup(t, 'YouTube 英文', { manual, ...o }); f.run(); return [f, f.hub('submit', 'ep', 'youtube').out]; };
  assert.match(submit({ plan: { comment } })[1], /已定时[\s\S]*评论：等视频公开后再发.*hub comment ep/); assert.match(submit({ timed: false, plan: { comment } })[1], /已发布[\s\S]*评论：已发/);
  const [f, out] = submit({ timed: false }); assert.doesNotMatch(out, /评论/);
  f.project({ comment }); f.sql('UPDATE tasks SET url = NULL'); assert.match(f.hub('comment', 'ep').out, /还没拿到视频链接/);
  f.sql("UPDATE tasks SET url = 'https://example.com/x'"); assert.match(f.hub('comment', 'ep').out, /认不出是哪条视频/); assert.equal(opened(f), 0);
});

// ---------- 守护进程 ----------
async function daemon(t, f, until) {
  // 巡检的下次时间和各种「多久一次」都存在库里：清掉，每次启动都真的巡检一轮
  f.sql("DELETE FROM meta WHERE key LIKE 'schedule:%' OR key = 'daemonCheckAttempt' OR key LIKE 'doctor%' OR key LIKE 'commentTry:%' OR key LIKE 'remind:%'");
  const p = spawn(process.execPath, ['src/hub.mjs', 'daemon'], { cwd: f.dir, env: { ...f.env, FAKE_SLOW: '1' }, stdio: 'ignore' }), end = new Promise(r => p.once('exit', r)); t.after(() => p.kill('SIGKILL'));
  for (let i = 0; i < 400 && !until(); i++) await new Promise(r => setTimeout(r, 25));
  p.kill('SIGKILL'); await end; assert.ok(until(), '守护进程没做到该做的那一步');
}
const swept = (f) => () => f.sql("SELECT value FROM meta WHERE key = 'doctorDay'").length > 0;   // 巡检走到最后一步了

for (const site of EN) test(`${site} · 守护进程：确认公开以后自己发一次`, async (t) => {
  const S = SITES[site], f = setup(t, site, { plan: { comment } }); f.run(); f.patch(live(S));
  f.sql("UPDATE episodes SET schedule = ?", new Date(Date.now() - 3600e3).toISOString());
  await daemon(t, f, () => record(f)?.state === 'posted');
  assert.equal(f.task().state, 'published'); assert.equal(sent(f), 1); assert.equal(record(f).state, 'posted');
  await daemon(t, f, swept(f)); assert.equal(sent(f), 1, '再巡检一轮也不重发');
});

for (const site of EN) test(`${site} · 守护进程：publish:false 的，你自己点了发布、公开以后也发一次；没公开不发`, async (t) => {
  const f = now(t, site, {}, { plan: { comment, publish: false } }); f.run(); await daemon(t, f, swept(f));
  assert.equal(f.task().state, 'awaiting_user'); assert.equal(opened(f), 0);
  f.patch(live(SITES[site])); await daemon(t, f, () => record(f)?.state === 'posted');
  assert.equal(f.task().state, 'published'); assert.deepEqual(f.state().clicks, ['评论']); assert.equal(record(f).state, 'posted');
});

test('守护进程：停下过的、点过的都不再试', async (t) => {
  for (const watch of [{ mine: false }, { after: 'none' }]) {
    const f = now(t, 'TikTok 英文', watch); f.run();
    const before = [opened(f), sent(f)]; f.patch({ watch: {} });
    await daemon(t, f, swept(f)); assert.deepEqual([opened(f), sent(f)], before);
  }
});
