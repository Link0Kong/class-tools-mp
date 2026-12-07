// utils/cloud-power.js —— 云端数据层·宿舍电费（power / power_history）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const identity = require('./identity.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const touchSync = core.touchSync;
const isEnabled = core.isEnabled;
const headers = core.headers;
const request = core.request;

// ---------------------------------------------------------------- 宿舍电费（public.power / public.power_history，RLS auth_ok）
// 与网站 POWER v3.1 同契约：
//   power        按 id=eq.<roomverify> 单行 { id,label,building,room,quantity,unit,low,updated_at }
//   power_history 按趋势区间（24h/7d/30d）拉 { ts,quantity }：
//                select=ts,quantity&roomverify=eq.<rv>&ts=gte.<now-range.ms>&order=ts.asc&limit=2000
// 每区间 5 分钟缓存（切换区间时缓存未过期则不请求）；只有「已关注宿舍」才请求，未选择时页面 0 请求。
// 2026-11-11 增量 43：14d/70d 仅用于「电费比较」自然周期同期取数（隐藏窗口，不出现在区间按钮）
var POWER_RANGE_MS = { '24h': 24 * 3600e3, '7d': 7 * 24 * 3600e3, '30d': 30 * 24 * 3600e3, '14d': 14 * 24 * 3600e3, '70d': 70 * 24 * 3600e3 };
const POWER_HIST_TTL = 5 * 60 * 1000;
// 2026-11-29 规格 §2.2：单请求 limit=2000，30 分钟采样 70 天 = 3360 行，整段一次取只会回「最早 2000 行」
// （30 天档「本月」整段丢失）。窗口 >30 天时按 30 天切片分别请求（每片 ≤1440 行），拼接后去重。
const POWER_HIST_CHUNK_MS = 30 * 24 * 3600e3;
var _powerCache = null;            // { rv, row, at }（当前电量 2 分钟 TTL，与网站 TTL.power 一致）
var _powerHistCache = {};          // rv -> { range: { list, at } }
// 北京时间半小时刻度（与网页 POWER.normHist 同规则；历史 ts 均带 +08:00）。
// :45 四舍五入到 :00 下一整点（base+60min），:15 落到 :30，因此只改刻度键、不改真实采样时间。
function powerHistSlot(t) {
  const cn = new Date(t + 8 * 3600e3);
  const ms30 = Math.round(cn.getUTCMinutes() / 30) * 30;
  const base = Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate(), cn.getUTCHours(), 0, 0, 0);
  return base + ms30 * 60e3 - 8 * 3600e3;
}
// 分片结果拼接后按半小时刻度去重：同一刻度只保留离刻度最近的真实采样（例如 12:00 优先于 12:01），
// 不插值、不改电量值；返回原契约的行对象（{ts,quantity}），页面仍用 utils/power.js normalizeHistory 归一。
function powerHistMerge(lists) {
  const map = {};
  (lists || []).forEach(function (list) {
    (Array.isArray(list) ? list : []).forEach(function (r) {
      const t = Date.parse(r && r.ts);
      if (!r || r.quantity == null || String(r.quantity).trim() === '') return;
      const q = Number(r.quantity);
      if (!isFinite(t) || !isFinite(q)) return;              // 页面归一同样会丢弃非法行
      const slot = powerHistSlot(t), dist = Math.abs(t - slot), old = map[slot];
      if (!old || dist < old.dist) map[slot] = { row: r, t: t, dist: dist };
    });
  });
  return Object.keys(map).map(function (k) { return map[k]; })
    .sort(function (a, b) { return a.t - b.t; })
    .map(function (p) { return p.row; });
}
function powerHistCached(rv, range) {
  rv = String(rv == null ? '' : rv);
  range = POWER_RANGE_MS[range] ? range : '24h';
  const bucket = _powerHistCache[rv];
  const c = bucket && bucket[range];
  if (!c || Date.now() - c.at >= POWER_HIST_TTL) return null;
  return c.list;
}
function powerHistFresh(rv, range) { return !!powerHistCached(rv, range); }
// 工作台卡片用：读取当前电量 2 分钟缓存（同 rv 且未过期），不发请求
function powerCached(rv) {
  rv = String(rv == null ? '' : rv);
  if (!rv || !_powerCache || _powerCache.rv !== rv) return null;
  if (Date.now() - _powerCache.at >= TTL.power) return null;
  return _powerCache.row;
}
function powerRoom(rv, force) {
  rv = String(rv == null ? '' : rv);
  if (!rv || !identity.has() || !isEnabled()) return Promise.resolve(null);
  if (!force && _powerCache && _powerCache.rv === rv && Date.now() - _powerCache.at < TTL.power) return Promise.resolve(_powerCache.row);  const q = 'select=id,label,building,room,quantity,unit,low,updated_at&id=eq.' + encodeURIComponent(rv);
  return request('GET', CONFIG.restBase + CONFIG.tables.power + '?' + q, undefined, headers(false))
    .then(function (list) {
      const row = Array.isArray(list) ? (list[0] || null) : null;
      _powerCache = { rv: rv, row: row, at: Date.now() };
      touchSync('power');
      return row;
    })
    .catch(function () { return null; });
}
// range = '24h' | '7d' | '30d'；force=true 跳过 5 分钟缓存
// 2026-11-06 修复（用户反馈：进入电费页趋势卡偶发「数据积累中」/空态，手动刷新才出图）：
//   网络失败被 `.catch(() => [])` 静默吞掉、HTTP 200 空数组也被统一当作 []，旧实现把 **空数组** 写进
//   `_powerHistCache` 并保留 5 分钟 → 之后 5 分钟内每次进页 / 切区间都命中空缓存（0 请求、趋势一直空），
//   只有手动刷新（force=true 绕过缓存）才恢复。现在只有**非空**结果写缓存：空结果/失败不缓存，
//   下次进入或页面自动静默重试时能重新请求（不再毒化；force 语义不变，请求契约不变）。
// 2026-11-29（规格 §2.2）：窗口 >30 天（70d）按 30 天切片分别请求 gte/lt，拼接后按半小时刻度去重；
//   14d/30d 仍单请求（URL 契约保持 gte+order+limit，不多带 lt）；合并结果写回原 5 分钟缓存（键/结构不变）。
function powerHistory(rv, range, force) {
  rv = String(rv == null ? '' : rv);
  range = POWER_RANGE_MS[range] ? range : '24h';
  if (!rv || !identity.has() || !isEnabled()) return Promise.resolve([]);
  const cached = powerHistCached(rv, range);
  if (!force && cached) return Promise.resolve(cached);
  const now = Date.now();
  const fetchChunk = function (a, b) {
    let q = 'select=ts,quantity&roomverify=eq.' + encodeURIComponent(rv) +
      '&ts=gte.' + encodeURIComponent(new Date(a).toISOString());
    if (b != null) q += '&ts=lt.' + encodeURIComponent(new Date(b).toISOString());
    q += '&order=ts.asc&limit=2000';
    return request('GET', CONFIG.restBase + CONFIG.tables.powerHistory + '?' + q, undefined, headers(false))
      .then(function (list) { return Array.isArray(list) ? list : []; });
  };
  const ms = POWER_RANGE_MS[range];
  let p;
  if (ms > POWER_HIST_CHUNK_MS) {
    const starts = [];
    for (let st = now - ms; st < now; st += POWER_HIST_CHUNK_MS) starts.push(st);
    if (!starts.length) starts.push(now - ms);
    p = Promise.all(starts.map(function (a) {
      return fetchChunk(a, Math.min(a + POWER_HIST_CHUNK_MS, now));
    })).then(function (lists) { return powerHistMerge(lists); });
  } else {
    p = fetchChunk(now - ms, null);
  }
  return p.then(function (arr) {
    if (arr.length) {                       // 空数组不写 5 分钟缓存（避免毒化后续进入/自动重试）
      _powerHistCache[rv] = _powerHistCache[rv] || {};
      _powerHistCache[rv][range] = { list: arr, at: Date.now() };
      touchSync('powerHist');
    }
    return arr;
  }).catch(function () { return []; });       // 失败静默（页面据此判断是否自动重试一次），同样不写缓存
}
// 并行拉当前行 + 24h + 7d + 当前所选档（30d）：估算需要 24h+7d 两档历史；各档 5 分钟缓存
// 返回 { ok,row,hist,hist24,hist7,rv,range }（hist = 当前档；24h/7d 档时即同一份）
function powerPull(rv, range, force) {
  rv = String(rv == null ? '' : rv);
  range = POWER_RANGE_MS[range] ? range : '24h';
  if (!rv || !identity.has() || !isEnabled()) {
    return Promise.resolve({ ok: false, reason: identity.has() ? '未连接云端' : '请先完成身份验证', row: null, hist: [], hist24: [], hist7: [], rv: rv, range: range });
  }
  const p24 = powerHistory(rv, '24h', !!force);
  const p7 = powerHistory(rv, '7d', !!force);
  const pActive = range === '24h' ? p24 : (range === '7d' ? p7 : powerHistory(rv, range, !!force));
  return Promise.all([powerRoom(rv, !!force), p24, p7, pActive]).then(function (r) {
    return { ok: !!r[0], row: r[0], hist24: r[1], hist7: r[2], hist: r[3], rv: rv, range: range };
  });
}
core.onSessionReset(function () { _powerCache = null; _powerHistCache = {}; });
module.exports = {
  powerRoom: powerRoom,
  powerCached: powerCached,
  powerHistory: powerHistory,
  powerPull: powerPull,
  powerHistCached: powerHistCached,
  powerHistFresh: powerHistFresh
};
