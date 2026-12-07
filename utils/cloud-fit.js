// utils/cloud-fit.js —— 云端数据层·体测记录（fitrecs 表）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const store = require('./store.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const syncFresh = core.syncFresh;
const touchSync = core.touchSync;
const isEnabled = core.isEnabled;
const currentSid = core.currentSid;
const headerOf = core.headerOf;
const headers = core.headers;
const request = core.request;
const cbPatch = core.cbPatch;
const udOff = core.udOff;

function fitPush(rec) {
  const sid = currentSid();
  if (!sid || !isEnabled() || !rec) return Promise.resolve(false);
  const row = {
    id: rec.id, acc: sid,
    data: JSON.stringify({ id: rec.id, ts: rec.ts, n: rec.name || '', sex: rec.sex, gr: rec.gr, fields: rec.fields, total: rec.total, grade: rec.grade }),
    arch: false, ts: rec.ts || Date.now()
  };
  const extra = { Prefer: 'return=representation,resolution=merge-duplicates' };
  return request('POST', CONFIG.restBase + CONFIG.tables.fitrecs, [row], headerOf(extra, {}))
    .then(function () { rec._sync = false; store.save(); return true; })
    .catch(function () { rec._sync = true; store.save(); return false; });
}
function fitPull(force) {
  const sid = currentSid();
  if (!sid || !isEnabled()) return Promise.resolve([]);
  if (udOff()) return Promise.resolve((store.get().fitRecs || []).slice());   // 仅本机：只读本机缓存
  if (!force && syncFresh('fit', TTL.fit)) return Promise.resolve((store.get().fitRecs || []).slice());
  return request('GET', CONFIG.restBase + CONFIG.tables.fitrecs + '?select=*&acc=eq.' + encodeURIComponent(sid) + '&arch=eq.false&order=ts.desc', undefined, headers(false))
    .then(function (list) {
      const dd = store.get();
      const unsync = (dd.fitRecs || []).filter(function (x) { return x._sync; });
      const seen = {};
      const cloud = [];
      (list || []).forEach(function (x) {
        let d = null; try { d = JSON.parse(x.data); } catch (e) { d = null; }
        if (!d || !d.id || seen[d.id]) return; seen[d.id] = 1;
        if (!d.ts) d.ts = Number(x.ts) || 0;
        if (d.n) d.name = d.n;
        d._sync = false; cloud.push(d);
      });
      dd.fitRecs = unsync.concat(cloud).slice(0, 2);
      const dropped = unsync.concat(cloud).slice(2);
      store.save();
      dropped.forEach(function (r) { if (r.id && !r._sync) fitDelete(r.id); });
      unsync.forEach(function (r) { fitPush(r); });
      touchSync('fit');
      return dd.fitRecs;
    }).catch(function () { return []; });
}
function fitDelete(id) {
  if (!currentSid() || !isEnabled() || !id) return Promise.resolve(false);
  return cbPatch(CONFIG.tables.fitrecs, id, { arch: true }).then(function () { return true; }).catch(function () { return false; });
}

module.exports = {
  fitPush: fitPush,
  fitPull: fitPull,
  fitDelete: fitDelete
};
