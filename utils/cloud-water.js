// utils/cloud-water.js —— 云端数据层·水量共享（water / water_room 表）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const identity = require('./identity.js');
const waterUtil = require('./water.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const isEnabled = core.isEnabled;
const isReadyForSync = core.isReadyForSync;
const headerOf = core.headerOf;
const headers = core.headers;
const request = core.request;
const cbGet = core.cbGet;
const udOff = core.udOff;


// ---------------------------------------------------------------- 水量共享（2026-11-11，需求 6）
// 唯一契约 web/tools/tests/_water_shared_contract.md §2：全部复用统一 request 通道
// （Authorization: Bearer <publishableKey> + X-Class-Token；不新增外部请求来源、不打印 token）。
// 返回统一 { ok, ... }：失败不 throw（页面保留本机缓存 + 离线待补发，恢复后重试）。
//   GET    water?select=roomverify,month,reading,persons&roomverify=eq.<rv>&order=month.asc
//   POST   water?on_conflict=roomverify,month  Prefer: resolution=merge-duplicates,return=minimal
//   DELETE water?roomverify=eq.<rv>&month=eq.<YYYY-MM>
//   GET    water_room?select=roomverify,persons&roomverify=eq.<rv>
//   POST   water_room?on_conflict=roomverify  {roomverify,persons}
const _waterAt = {};
function waterCacheKey(rv) { return identity.revision() + '|' + identity.sid() + '|' + rv; }
function _waterUrl(table, query) { return CONFIG.restBase + table + (query ? '?' + query : ''); }
async function waterList(rv, force) {
  const key = String(rv || '').trim(), token = identity.token(), revision = identity.revision();
  if (!key || !token || !isReadyForSync()) return { ok: false, reason: 'offline' };
  const cacheKey = waterCacheKey(key);
  if (!force && _waterAt[cacheKey] && Date.now() - _waterAt[cacheKey] < TTL.water) return { ok: true, cached: true };
  const all = [], months = new Set();
  try {
    for (;;) {
      if (token !== identity.token() || revision !== identity.revision()) return { ok: false, reason: 'stale' };
      const query = 'select=roomverify,month,reading,persons&roomverify=eq.' + encodeURIComponent(key) +
        '&order=month.asc&limit=200&offset=' + all.length;
      const res = await request('GET', _waterUrl(CONFIG.tables.water, query), undefined,
        headerOf({ Prefer: 'count=exact' }), false, { fullResponse: true, revision, coalesce: false });
      if (!Array.isArray(res.data)) return { ok: false, reason: 'invalid' };
      const hdr = res.header || {};
      const range = String(hdr['Content-Range'] || hdr['content-range'] || '');
      const span = /^(?:(\d+)-(\d+)|\*)\/(\d+|\*)$/.exec(range);
      if (range && !span) return { ok: false, reason: 'incomplete' };
      if (span && res.data.length && (Number(span[1]) !== all.length ||
          Number(span[2]) !== all.length + res.data.length - 1)) return { ok: false, reason: 'incomplete' };
      for (const row of res.data) {
        if (!waterUtil.validSharedRow(row, key) || months.has(row.month)) return { ok: false, reason: 'invalid' };
        months.add(row.month); all.push(row);
      }
      if (span && span[3] !== '*' && Number(span[3]) < all.length) return { ok: false, reason: 'incomplete' };
      if (span && span[3] !== '*' && Number(span[3]) === all.length) break;
      if (!res.data.length) {
        if (span && span[3] !== '*' && Number(span[3]) !== all.length) return { ok: false, reason: 'incomplete' };
        break;
      }
    }
    _waterAt[cacheKey] = Date.now();
    return { ok: true, rows: all };
  } catch (e) { return { ok: false, reason: String(e.message || e.errMsg || e) }; }
}
async function waterIdentity(sid) {
  const data = await request('POST', CONFIG.restBase + 'rpc/class_whoami', {}, headers(false), false, { revision: identity.revision() });
  if (!data || typeof data.ok !== 'boolean') throw new Error('invalid-whoami');
  return data.ok && data.sid === sid;
}
async function waterPrivateHistory(sid, key) {
  const rows = await cbGet(CONFIG.tables.userdata, 'select=id,blob&id=eq.' + encodeURIComponent(sid));
  if (!Array.isArray(rows) || rows.length > 1 || (rows.length && rows[0].id !== sid)) throw new Error('invalid-userdata');
  if (!rows.length && !await waterIdentity(sid)) throw new Error('http403');
  const doc = rows.length ? require('./cloud-ud.js').udParse(rows[0].blob) : null;
  if (rows.length && !doc) throw new Error('invalid-userdata');
  return waterUtil.roomOf(doc && doc.water, key);
}
function waterUpsert(rv, month, reading, persons) {
  const key = String(rv == null ? '' : rv).trim();
  const p = String(month == null ? '' : month).trim();
  const r = Number(reading);
  if (!key || !waterUtil.validSharedRow({ roomverify: key, month: p, reading, persons }, key)) return Promise.resolve({ ok: false, reason: 'bad-args' });
  if (!identity.has() || !isEnabled() || udOff()) return Promise.resolve({ ok: false, reason: 'offline' });
  const row = { roomverify: key, month: p, reading: waterUtil.round2(r), persons: waterUtil.normPersons(persons) };
  const cacheKey = waterCacheKey(key);
  return request('POST', _waterUrl(CONFIG.tables.water, 'on_conflict=roomverify,month'), row,
    headerOf({ Prefer: 'resolution=merge-duplicates,return=minimal' }))
    .then(function () { delete _waterAt[cacheKey]; return { ok: true }; })
    .catch(function (e) { return { ok: false, reason: String((e && e.message) || e || 'network') }; });
}
function waterDelete(rv, month) {
  const key = String(rv == null ? '' : rv).trim();
  const cacheKey = waterCacheKey(key);
  const p = String(month == null ? '' : month).trim();
  if (!key || !p) return Promise.resolve({ ok: false, reason: 'bad-args' });
  if (!identity.has() || !isEnabled() || udOff()) return Promise.resolve({ ok: false, reason: 'offline' });
  return request('DELETE', _waterUrl(CONFIG.tables.water,
    'roomverify=eq.' + encodeURIComponent(key) + '&month=eq.' + encodeURIComponent(p)),
  undefined, headerOf({ Prefer: 'return=minimal' }))
    .then(function () { delete _waterAt[cacheKey]; return { ok: true }; })
    .catch(function (e) { return { ok: false, reason: String((e && e.message) || e || 'network') }; });
}
async function waterRoomGet(rv) {
  if (!rv || !identity.has() || !isReadyForSync()) return { ok: false, reason: 'offline' };
  try {
    const rows = await request('GET', _waterUrl(CONFIG.tables.waterRoom,
      'select=roomverify,persons&roomverify=eq.' + encodeURIComponent(rv)),
      undefined, headers(false), false, { revision: identity.revision(), coalesce: false });
    if (!Array.isArray(rows) || rows.length > 1) return { ok: false, reason: 'invalid' };
    if (!rows.length) return { ok: true, persons: null };
    const p = waterUtil.roomPersonsOf(rows[0]);
    return rows[0] && rows[0].roomverify === rv && p !== null ? { ok: true, persons: p } : { ok: false, reason: 'invalid' };
  } catch (e) { return { ok: false, reason: String(e.message || e.errMsg || e) }; }
}
function waterRoomUpsert(rv, persons) {
  const key = String(rv == null ? '' : rv).trim();
  if (!key || waterUtil.roomPersonsOf({ persons }) === null) return Promise.resolve({ ok: false, reason: 'bad-args' });
  if (!identity.has() || !isEnabled() || udOff()) return Promise.resolve({ ok: false, reason: 'offline' });
  const row = { roomverify: key, persons: waterUtil.fixedPersons(key, persons) };
  return request('POST', _waterUrl(CONFIG.tables.waterRoom, 'on_conflict=roomverify'), row,
    headerOf({ Prefer: 'resolution=merge-duplicates,return=minimal' }))
    .then(function () { return { ok: true }; })
    .catch(function (e) { return { ok: false, reason: String((e && e.message) || e || 'network') }; });
}
function waterForceFresh(rv) { return Date.now() - (_waterAt[waterCacheKey(rv)] || 0) < TTL.water; }
module.exports = {
  waterList: waterList,
  waterUpsert: waterUpsert,
  waterDelete: waterDelete,
  waterRoomGet: waterRoomGet,
  waterRoomUpsert: waterRoomUpsert,
  waterForceFresh: waterForceFresh,
  waterIdentity: waterIdentity,
  waterPrivateHistory: waterPrivateHistory
};
