// utils/cloud-marks.js —— 云端数据层·marks 已处理/已完成同步 + 待补发队列
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const store = require('./store.js');
const identity = require('./identity.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const syncFresh = core.syncFresh;
const touchSync = core.touchSync;
const notifyPagesSoon = core.notifyPagesSoon;
const isEnabled = core.isEnabled;
const currentSid = core.currentSid;
const isAdmin = core.isAdmin;
const headers = core.headers;
const request = core.request;
const cbPost = core.cbPost;
const cbUpsert = core.cbUpsert;
const udOff = core.udOff;

function applyMarkLocally(kind, ref, val) {
  if (!ref) return;
  const d = store.get();
  if (kind === 'hw') { d.hwDone = d.hwDone || {}; d.hwDone[ref] = !!val; }
  else if (kind === 'ntdone') { d.ntDone = d.ntDone || {}; d.ntDone[ref] = !!val; }
  else { d.ntPin = d.ntPin || {}; d.ntPin[ref] = !!val; }
  store.save();
}

// 需求 16：marks 是「通知已处理 / 作业已完成」的跨端唯一真源。
//   * force=true（回到前台 / 页面 onShow / 下拉刷新 / onCloudSync）绕过 2 分钟 TTL 强制拉一次；
//   * 拉取结果与本机不同 → notifyPagesSoon()，让工作台计数与 hw/nt 列表立即重渲染；
//   * 待补发（markPend）里的本机改动最后覆盖云端旧值，避免用户刚点的状态被回滚。
var _marksPulling = null;
var _marksAt = 0;                 // 最近一次 marks 拉取结束时间（ms）——首屏提速：避免页面 onShow 与 app 预热重复强拉
function marksFresh(ms) { return _marksAt > 0 && (Date.now() - _marksAt) < (Number(ms) || 5000); }
function marksPull(force) {
  const revision = identity.revision();
  const seat = currentSid();
  if (!seat || !isEnabled() || udOff()) return Promise.resolve(null);
  // 2 分钟 TTL：勾选状态变化不频繁，30s 轮询里大部分轮次 0 请求
  if (!force && syncFresh('marks', TTL.marks)) return Promise.resolve([]);
  if (_marksPulling) return _marksPulling;      // 单飞：多页面同时 onShow 只发一次
  const p = request('GET', CONFIG.restBase + CONFIG.tables.marks + '?select=*&seat=eq.' + encodeURIComponent(seat), undefined, headers(false))
    .then(function (list) {
      if (revision !== identity.revision()) return null;
      const dd = store.get();
      let changed = false;
      (list || []).forEach(function (x) {
        if (!x || !x.ref) return;
        if (x.kind === 'hw') {
          dd.hwDone = dd.hwDone || {};
          if (!!dd.hwDone[x.ref] !== !!x.val) changed = true;
          dd.hwDone[x.ref] = !!x.val;
        } else if (x.kind === 'nt') {
          dd.ntPin = dd.ntPin || {};
          if (!!dd.ntPin[x.ref] !== !!x.val) changed = true;
          dd.ntPin[x.ref] = !!x.val;
        } else if (x.kind === 'ntdone') {
          dd.ntDone = dd.ntDone || {};
          if (!!dd.ntDone[x.ref] !== !!x.val) changed = true;
          dd.ntDone[x.ref] = !!x.val;
        }
      });
      // 待补发的本机改动优先，别被云端旧值覆盖
      (dd.markPend || []).forEach(function (p) {
        if (!p || !p.ref) return;
        if (p.kind === 'hw') { dd.hwDone = dd.hwDone || {}; dd.hwDone[p.ref] = !!p.val; }
        else if (p.kind === 'nt') { dd.ntPin = dd.ntPin || {}; dd.ntPin[p.ref] = !!p.val; }
        else { dd.ntDone = dd.ntDone || {}; dd.ntDone[p.ref] = !!p.val; }
      });
      store.save();
      touchSync('marks');
      _marksAt = Date.now();
      if (changed) notifyPagesSoon();          // marks 变了 → 页面 onCloudSync 重绘计数/列表
      return list || [];
    })
    .catch(function () { return null; })
    .then(function (r) { if (_marksPulling === p) _marksPulling = null; return r; });
  _marksPulling = p;
  return p;
}

function markId(seat, kind, ref) { return seat + '|' + kind + '|' + ref; }
function setMark(kind, ref, value) {
  const revision = identity.revision();
  const seat = currentSid();
  applyMarkLocally(kind, ref, value);
  if (!seat || !ref) return Promise.resolve(false);
  // 云同步关闭 / 未配置 / 未登录：只落本机并进待补发队列，恢复后由 flushPending 补发（契约 §3.4）
  if (!isEnabled() || udOff()) { pushPending({ seat: seat, kind: kind, ref: ref, val: value }); return Promise.resolve(false); }
  pushPending({ seat, kind, ref, val: value });
  const row = { id: markId(seat, kind, ref), seat: seat, kind: kind, ref: ref, val: !!value, ts: Date.now() };
  return cbUpsert(CONFIG.tables.marks, row).then(function () {
    if (revision !== identity.revision()) return false;
    dropPending(seat, kind, ref, value);
    return true;
  }).catch(function () {
    return false;
  });
}

function pushPending(p) {
  const d = store.get();
  d.markPend = d.markPend || [];
  d.markPend = d.markPend.filter(function (x) { return !(x.seat === p.seat && x.kind === p.kind && x.ref === p.ref); });
  d.markPend.push(p);
  store.save();
}
function dropPending(seat, kind, ref, value) {
  const d = store.get();
  d.markPend = (d.markPend || []).filter(function (p) { return !(p.seat === seat && p.kind === kind && p.ref === ref && !!p.val === !!value); });
  store.save();
}
function pendCount() {
  const d = store.get();
  let n = (d.markPend || []).length;
  n += (d.homework || []).filter(function (x) { return x._pending; }).length;
  n += (d.notices || []).filter(function (x) { return x._pending; }).length;
  n += (d.fitRecs || []).filter(function (x) { return x._sync; }).length;
  return n;
}
// 网络恢复后自动补发（有身份时由 cloudPull 顺带调用）；云同步关闭时不补发，留到恢复后
function flushPending() {
  if (udOff() || !isEnabled()) return Promise.resolve([]);
  const d = store.get();
  const jobs = [];
  (d.markPend || []).slice().forEach(function (p) {
    if (!isEnabled() || p.seat !== currentSid()) return;
    jobs.push(cbUpsert(CONFIG.tables.marks, { id: markId(p.seat, p.kind, p.ref), seat: p.seat, kind: p.kind, ref: p.ref, val: !!p.val, ts: Date.now() })
      .then(function () { dropPending(p.seat, p.kind, p.ref, p.val); })
      .catch(function () { /* 留队列下次再试 */ }));
  });
  (d.homework || []).filter(function (x) { return x._pending; }).forEach(function (x) {
    if (!isEnabled()) return;
    const row = require('./cloud-hw.js').hwRow(x);
    x.id = row.id; x.ts = row.ts; x.owner = row.owner; x.attachments = row.attachments; x.time = row.time; store.save();
    jobs.push(cbPost(CONFIG.tables.homework, row).then(function () { x._pending = false; store.save(); }).catch(function () { }));
  });
  (d.notices || []).filter(function (x) { return x._pending; }).forEach(function (x) {
    if (!isEnabled()) return;
    const row = require('./cloud-nt.js').ntRow(x);
    x.id = row.id; x.ts = row.ts; x.owner = row.owner; x.attachments = row.attachments; x.time = row.time; store.save();
    jobs.push(cbPost(CONFIG.tables.notices, row).then(function () { x._pending = false; store.save(); }).catch(function () { }));
  });
  return Promise.all(jobs);
}

// 发布者归属：云端列 owner = 学号；管理员或发布者可以「为所有人删除」，其他人删除仅隐藏自己的视图。
function canDelete(it) {
  if (!it) return false;
  const sid = currentSid();
  if (isAdmin()) return true;
  if (!sid) return !it.id;                 // 无身份时只能删除从未上云的本地行
  if (it.owner) return it.owner === sid;
  if (it.author) return it.author === sid; // 兼容旧行（无 owner 字段）
  return !it.id;
}

// ---------------------------------------------------------------- 作业
core.onSessionReset(function () { _marksPulling = null; _marksAt = 0; });
module.exports = {
  marksPull: marksPull,
  marksFresh: marksFresh,
  setMark: setMark,
  pendCount: pendCount,
  flushPending: flushPending,
  canDelete: canDelete
};
