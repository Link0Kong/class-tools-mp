'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { device } = require('./mock_device.js');
const fixture = require('./tt_share_fixture.js');
const renderer = require('../utils/ttshare.js');
const colors = require('../utils/ttcolors.js');
const ID = '0'.repeat(32);
const flush = () => new Promise(resolve => setImmediate(resolve));
const noNetwork = { respond() { throw Error('Unexpected network request'); } };

function timetable(q = {}) {
  const d = device(noNetwork);
  const page = d.page('tt/tt');
  page.onLoad(q);
  page._term = fixture.term;
  page._courses = JSON.parse(JSON.stringify(fixture.courses));
  page._wk = 4;
  page.refresh();
  return { d, page };
}

function drawing() {
  const words = [];
  const operations = [];
  const ctx = new Proxy({
    measureText(text) { return { width: Array.from(text).length * Number(this.font.match(/(\d+)px/)[1]) * 0.78 }; },
    fillText(text, x, y) { words.push({ text, x, y, color: this.fillStyle }); },
    scale(x) { operations.push(x); }
  }, { get: (obj, key) => key in obj ? obj[key] : () => {} });
  return { ctx, words, operations };
}

test('a full week keeps weekend, overlap lanes, merged periods, late class and matching theme', () => {
  const { page } = timetable();
  assert.equal(page.data.head.length, 7);
  const [first, conflict] = page.data.dayCols[0].courses;
  assert.equal(first.height, 2 * page.data.rowH - 6);
  assert.equal(first.lanes, 2);
  assert.notEqual(first.lane, conflict.lane);
  const light = drawing();
  const node = {};
  renderer.draw(light.ctx, node, renderer.model(page.data, '测试时间'), 'full');
  assert.ok(node.width >= 1200 && node.width <= 1500);
  assert.match(light.words.map(w => w.text).join(''), /晚间读书会/);
  assert.ok(light.words.some(w => w.text === '第12节'));
  assert.ok(light.words.some(w => w.text === '周日'));
  const room = light.words.filter(w => w.color === colors.colors(false)[first.ci][1]).map(w => w.text).join('');
  assert.match(room, /实验实践中心西区二层 203 教室/);
  const deep = drawing();
  page.data.themeClass = 'theme-dark';
  renderer.draw(deep.ctx, {}, renderer.model(page.data, ''), 'full');
  assert.ok(deep.words.some(w => w.color === colors.colors(true)[first.ci][1]));
  for (const [mode, ratio] of [['card', 1.25], ['timeline', 1]]) {
    const card = {};
    const cover = drawing();
    renderer.draw(cover.ctx, card, renderer.model(page.data, ''), mode);
    assert.equal(card.width / card.height, ratio);
    assert.deepEqual(cover.words.map(w => w.text).filter(t => /^第\d+节$/.test(t)), ['第1节', '第2节', '第3节', '第4节']);
    assert.ok(cover.words.some(w => w.text === '预览第 1–4 节 · 打开查看完整课表'));
  }
});

test('a week with only evening classes shows the final four periods on the cover', () => {
  const { page } = timetable();
  page._courses = page._courses.filter(c => c.start === 12);
  page.refresh();
  const cover = drawing();
  renderer.draw(cover.ctx, {}, renderer.model(page.data, ''), 'card');
  const text = cover.words.map(w => w.text);
  assert.deepEqual(text.filter(t => /^第\d+节$/.test(t)), ['第9节', '第10节', '第11节', '第12节']);
  assert.match(text.join(''), /晚间读书会/);
});

test('selected day and empty day are frozen, and switching week reuses parity selection', () => {
  const { page } = timetable();
  page.setView({ currentTarget: { dataset: { v: 'day' } } });
  page.pickDay({ currentTarget: { dataset: { td: 4 } } });
  assert.equal(page._ttShare.snapshot.day, 4);
  assert.deepEqual(Array.from(page._ttShare.snapshot.courses, c => c.name), ['文献检索']);
  page._courses = page._courses.filter(c => c.day !== 4);
  page.refresh();
  const model = renderer.model(page.data, '');
  assert.equal(model.dayList.length, 0);
  const out = drawing();
  renderer.draw(out.ctx, {}, model, 'full');
  assert.ok(out.words.some(w => w.text === '当天无课'));
  page.setView({ currentTarget: { dataset: { v: 'week' } } });
  page.nextWeek();
  assert.equal(page._ttShare.snapshot.wk, 5);
  assert.equal(page._ttShare.snapshot.courses.some(c => c.day === 6), false);
});

test('full-image failures never send a cover and native cancellation causes no fallback', async () => {
  const { d, page } = timetable();
  const requests = [];
  d.wx.showShareImageMenu = opts => requests.push(opts);
  d.wx.getAppBaseInfo = () => ({ SDKVersion: '3.17.4' });
  const pending = [];
  const canvas = d.util('canvas');
  canvas.exportDrawing = (_page, selector) => new Promise(resolve => pending.push({ selector, resolve }));
  d.util('cloud').ttShareCreate = async () => ({ data: { error: 'unavailable' } });
  page.openShare();
  await flush();
  assert.equal(pending[0].selector, '#shareCanvas');
  page.openShare();
  pending.shift().resolve('wxfile://cover');
  await flush();
  assert.equal(page.data.shareImg, 'wxfile://cover');
  assert.equal(pending[0].selector, '#card');
  pending.shift().resolve(null);
  await flush();
  assert.equal(page.data.sharePosterPending, false);
  assert.equal(page.data.shareRouteState, 'error');
  page.shareImage();
  assert.equal(requests.length, 0);
  // Timeline cover finishes first in the shared queue, then the retry.
  pending.shift().resolve('wxfile://square');
  await flush();
  pending.shift().resolve('wxfile://full');
  await flush();
  page.shareImage();
  assert.equal(requests[0].path, 'wxfile://full');
  assert.equal(requests[0].needShowEntrance, false);
  let previews = 0;
  d.wx.previewImage = () => { previews++; };
  requests[0].fail({ errMsg: 'cancel' });
  assert.equal(previews, 0);
  requests[0].fail({ errMsg: 'not supported' });
  assert.equal(previews, 1);
  let permission = 0;
  d.wx.saveImageToPhotosAlbum = o => o.fail({ errMsg: 'auth deny' });
  d.wx.showModal = () => { permission++; };
  page.saveShare();
  assert.equal(permission, 1);
});

test('quick week and theme changes reject stale images and reuse the current cache after closing', async () => {
  const { d, page } = timetable();
  const jobs = [];
  d.util('canvas').exportDrawing = () => new Promise(resolve => jobs.push(resolve));
  d.util('cloud').ttShareCreate = async () => ({ data: { ok: true, id: ID, expiresAt: '2099-01-01' } });
  page.openShare();
  await flush();
  page.nextWeek();
  page.data.themeClass = 'theme-dark';
  page.onAppearanceChange();
  page.openShare();
  jobs.shift()('wxfile://old-full');
  await flush();
  assert.notEqual(page.data.sharePoster, 'wxfile://old-full');
  let i = 0;
  while (jobs.length) {
    jobs.shift()('wxfile://result-' + (++i));
    await flush();
  }
  assert.match(page.data.sharePoster, /^wxfile:\/\/result-/);
  const art = page.data.sharePoster;
  const message = page.onShareAppMessage({ from: 'button' });
  assert.match(message.path, /\?ts=[0-9a-f]{32}$/);
  assert.equal(message.imageUrl, page.data.shareImg);
  page.closeShare();
  page.openShare();
  await flush();
  assert.equal(page.data.sharePoster, art);
  assert.equal(jobs.length, 0);
});

test('recipient reads the immutable route even with a personal timetable and restores it after verification', async () => {
  const sender = timetable().page;
  const snap = sender._ttShare.snapshot;
  const { d, page } = timetable({ ts: ID });
  d.util('store').get().ttLocal = { c: [{ name: '我的其他课' }] };
  d.util('cloud').ttShareGet = async id => {
    assert.equal(id, ID);
    return { data: { ok: true, snapshot: snap, expiresAt: '2099-01-01' } };
  };
  page.onShow();
  await flush();
  assert.match(page.data.srcText, /分享的课表/);
  assert.equal(page.data.dayCols[0].courses[0].name, fixture.courses[0].name);
  page.nextWeek();
  assert.equal(page.data.wk, 4);
  for (const [error, message] of [['missing', '不存在'], ['expired', '已过期'], ['forbidden', '当前身份无法']]) {
    const other = d.page('tt/tt');
    other.onLoad({ ts: ID });
    d.util('cloud').ttShareGet = async () => ({ data: { error } });
    other.onShow();
    await flush();
    assert.match(other.data.errorText, new RegExp(message));
    assert.equal(other.data.state, 'error');
  }
  const entry = d.page('tt/tt');
  entry.onLoad({ ts: ID });
  let redirect;
  d.wx.reLaunch = opts => { redirect = opts.url; };
  d.identity.clear();
  entry.onShow();
  assert.equal(redirect, '/pages/identity/identity?ttShare=' + ID);
  const gate = d.page('identity/identity');
  gate.onLoad({ ttShare: ID });
  assert.equal(gate._ttShare, ID);
});



test('group and draw snapshots retain every result and the verifier without exposing the poster internals', async () => {
  const d = device(noNetwork);
  const results = d.util('resultshare');
  const payload = results.from({
    title: '虚构结果', proofId: 'proof-fixture', view: {},
    posterOpt: {
      title: '虚构结果', config: [['规则', '不重复']],
      blocks: [{ label: '分组结果', groups: [[{ n: 0, nm: '测试甲' }], [{ n: 2, nm: '测试乙' }]] },
        { label: '抽签结果', chips: [{ n: 0 }, { n: 42, nm: '测试丙' }] }],
      qr: 'local fixture'
    }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(payload.blocks.map(b => b.lines))),
    [['0 测试甲'], ['2 测试乙'], ['0', '42 测试丙']]);
  assert.equal(payload.proof, 'proof-fixture');
  assert.equal(Object.hasOwn(payload, 'qr'), false);
  let stored;
  const cloud = d.util('cloud');
  cloud.resultShareCreate = async data => {
    stored = data;
    return { data: { ok: true, id: ID, expiresAt: '2099-01-01' } };
  };
  cloud.resultShareGet = async id => ({ data: { ok: id === ID, snapshot: stored, expiresAt: '2099-01-01' } });
  const sender = { data: {}, setData(value) { Object.assign(this.data, value); } };
  const entry = { snapshot: payload, opts: { title: '虚构结果' }, data: { shareImg: 'wxfile://cover' } };
  sender._shareEntry = entry;
  results.prepare(sender, entry);
  await flush();
  assert.equal(sender.data.shareRouteState, 'ready');
  assert.equal(results.message(entry).path, '/pages/shared-result/shared-result?rs=' + ID);
  const reader = d.page('shared-result/shared-result');
  reader.onLoad({ rs: ID });
  reader.onShow();
  await flush();
  assert.equal(reader.data.result.proof, 'proof-fixture');
  assert.equal(reader.data.result.blocks[2].lines.length, 2);
});


test('single shared task can be copied once as a fresh personal task', async () => {
  const d = device(noNetwork);
  d.util('cloud').resultShareGet = async () => ({ data: { ok: true, expiresAt: '2099-01-01',
    snapshot: { title: '虚构任务', taskSteps: ['复习', '整理'] } } });
  const page = d.page('shared-result/shared-result');
  page.onLoad({ rs: ID });
  page.onShow();
  await flush();
  page.copyTask();
  page.copyTask();
  const copied = d.task.items().filter(x => x.title === '虚构任务');
  assert.equal(copied.length, 1);
  assert.equal(copied[0].done, false);
  assert.equal(copied[0].steps.length, 2);
});


test('tool menu and panel reuse one result version and switch routes when the result changes', async () => {
  const d = device(noNetwork);
  const group = d.page('group/group');
  d.util('sharecard').render = async () => 'wxfile://cover';
  d.util('canvas').exportCard = async () => 'wxfile://full';
  let created = 0;
  d.util('cloud').resultShareCreate = async () => ({ data: { ok: true,
    id: String(++created).padStart(32, '0'), expiresAt: '2099-01-01' } });
  group.setData({ groups: [{ members: [{ n: 1, nm: '测试甲' }] }] });
  group.openShare();
  await flush();
  const panel = group.onShareAppMessage({ from: 'button' });
  assert.equal(panel.imageUrl, 'wxfile://cover');
  group.closeShare();
  const menu = group.onShareAppMessage({ from: 'menu' });
  assert.equal(menu.path, panel.path);
  assert.equal(menu.imageUrl, panel.imageUrl);
  assert.equal(created, 1);
  group.setData({ groups: [{ members: [{ n: 2, nm: '测试乙' }] }] });
  assert.equal(group.onShareAppMessage({ from: 'menu' }), undefined);
  assert.equal(created, 1);
  group.openShare();
  await flush();
  const next = group.onShareAppMessage({ from: 'button' });
  assert.notEqual(next.path, panel.path);
  assert.equal(created, 2);
});

test('a failed cover keeps the exact result shareable, and a failed link leaves the image and retry', async () => {
  const d = device(noNetwork);
  const group = d.page('group/group');
  d.wx.getAppBaseInfo = () => ({ SDKVersion: '3.17.4' });
  d.util('sharecard').render = async () => null;
  d.util('canvas').exportCard = async () => 'wxfile://full';
  let count = 0;
  d.util('cloud').resultShareCreate = async () => {
    if (++count === 1) throw Error('network');
    return { data: { ok: true, id: ID, expiresAt: '2099-01-01' } };
  };
  group.setData({ groups: [{ members: [{ n: 2, nm: '测试乙' }] }] });
  group.openShare();
  await flush();
  assert.equal(group.data.shareRouteState, 'error');
  assert.equal(group.data.sharePoster, 'wxfile://full');
  assert.equal(group.onShareAppMessage({ from: 'button' }), undefined);
  assert.equal(group.onShareTimeline(), undefined);
  let image;
  d.wx.showShareImageMenu = opts => { image = opts; };
  group.shareImage();
  assert.equal(image.path, 'wxfile://full');
  assert.equal(image.needShowEntrance, false);
  group.retryShare();
  await flush();
  assert.equal(group.data.shareRouteState, 'ready');
  assert.equal(group.data.shareCardPending, false);
  assert.equal(group.onShareAppMessage({ from: 'button' }).imageUrl, '/images/share/group.png');
  assert.match(group.onShareAppMessage({ from: 'menu' }).path, /shared-result\?rs=/);
  assert.equal(group.onShareTimeline().imageUrl, '/images/share/timeline/group.png');
  group._shareEntry.route.expires = Date.now() - 1;
  group.refreshShareMenu();
  assert.equal(group.data.shareRouteState, 'error');
  assert.equal(group.onShareAppMessage({ from: 'menu' }), undefined);
});
