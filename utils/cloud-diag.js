// utils/cloud-diag.js —— 云端数据层·诊断 v2（service_health / diag_analysis / repair_tasks / client_diag）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const identity = require('./identity.js');
const CONFIG = core.CONFIG;
const isEnabled = core.isEnabled;
const currentSid = core.currentSid;
const headers = core.headers;
const request = core.request;
const rpcCall = core.rpcCall;

// 本机 agent 在线状态（契约 §1：{ok,online,seen_at,host,version}；全班可读）
function diagAgentInfo() {
  return rpcCall(CONFIG.rpc.diagAgent, {}).then(function (r) {
    const d = (r && r.data) || {};
    return {
      ok: !!(r && r.ok && d && d.ok !== false), online: !!(d && d.online),
      seen_at: Number(d && d.seen_at) || 0, host: String((d && d.host) || ''), version: String((d && d.version) || ''),
      error: (r && r.error) || ''
    };
  });
}
// AI 分析结论（历史已忽略项由服务控制台保留）。
// 失败返回 null（页面保留上次数据，10s 轮询的瞬时失败不把 AI 行闪没）
function diagAnalyses() {
  if (!identity.has() || !isEnabled()) return Promise.resolve([]);
  const q = 'select=*&status=neq.ignored&order=ts.desc&limit=20';
  return request('GET', CONFIG.restBase + CONFIG.tables.diagAnalysis + '?' + q, undefined, headers(false))
    .then(function (list) { return Array.isArray(list) ? list : []; })
    .catch(function () { return null; });
}
// 本机自动修复任务/记录（契约 §2：GET repair_tasks?select=*&order=created_at.desc&limit=20）
// 失败返回 null（页面保留上次数据）
function diagRepairs() {
  if (!identity.has() || !isEnabled()) return Promise.resolve([]);
  const q = 'select=*&order=created_at.desc&limit=20';
  return request('GET', CONFIG.restBase + CONFIG.tables.repairTasks + '?' + q, undefined, headers(false))
    .then(function (list) { return Array.isArray(list) ? list : []; })
    .catch(function () { return null; });
}
// 设备诊断上报（契约 §2）：POST client_diag 数组（行内字段由 utils/diag.js buildReportRows 生成）。
// 说明：cloud 迁移 cd_insert 策略要求行内 sid = auth_sid()，因此这里补 sid = 当前身份学号
// （不是新增隐私字段：服务端本来就由 token 得到同一 sid，且 RLS 强制相等）。
function diagReport(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(function (r) { return r && r.id; }).slice(0, 3);
  if (!identity.has()) return Promise.resolve({ ok: false, count: 0, error: 'identity-required' });
  if (!isEnabled()) return Promise.resolve({ ok: false, count: 0, error: 'cloud-disabled' });
  if (!list.length) return Promise.resolve({ ok: true, count: 0, error: '' });
  const sid = currentSid();
  const body = list.map(function (r) { return Object.assign({}, r, { sid: sid }); });
  return request('POST', CONFIG.restBase + CONFIG.tables.clientDiag, body, headers(false))
    .then(function () { return { ok: true, count: body.length, error: '' }; })
    .catch(function (e) { return { ok: false, count: 0, error: String((e && (e.message || e.errMsg)) || e || 'network') }; });
}
// 云端网关延迟 + site_assets 可用性 + 服务端时间（设备诊断卡用）：一次轻量 GET。
// 2026-11-09 诊断 v2.1：额外从响应头 Date 取服务端时间 → 页面算 clockSkewMs（§B 白名单字段）。
// 这里用 wx.request 原始通道（request() 只回 data 拿不到响应头）；失败静默，由页面判为网关异常。
function diagPing() {
  if (!identity.has() || !isEnabled()) {
    return Promise.resolve({ ok: false, latency: 0, siteAssets: false, serverTime: 0, error: 'identity-required' });
  }
  const t0 = Date.now();
  const q = 'select=id&id=eq.tt';
  return new Promise(function (resolve) {
    let done = false;
    const fin = function (v) { if (done) return; done = true; resolve(v); };
    const parseServerTime = function (res) {
      try {
        const h = (res && res.header) || {};
        const dv = h.Date || h.date;
        if (dv) { const t = Date.parse(dv); if (isFinite(t)) return t; }
      } catch (e) { /* 忽略响应头解析失败 */ }
      return 0;
    };
    try {
      wx.request({
        url: CONFIG.restBase + CONFIG.tables.siteAssets + '?' + q,
        method: 'GET',
        header: headers(false),
        timeout: CONFIG.timeout,
        success: function (res) {
          const sc = (res && res.statusCode) || 0;
          const serverTime = parseServerTime(res);
          if (sc >= 200 && sc < 300) {
            fin({ ok: true, latency: Date.now() - t0, siteAssets: Array.isArray(res.data) && res.data.length > 0, serverTime: serverTime, error: '' });
          } else {
            fin({ ok: false, latency: Date.now() - t0, siteAssets: false, serverTime: serverTime, error: 'http' + sc });
          }
        },
        fail: function (err) {
          fin({ ok: false, latency: Date.now() - t0, siteAssets: false, serverTime: 0, error: String((err && (err.errMsg || err.message)) || err || 'network') });
        }
      });
    } catch (e) {
      fin({ ok: false, latency: 0, siteAssets: false, serverTime: 0, error: String((e && e.message) || e) });
    }
  });
}
module.exports = {
  diagAgentInfo: diagAgentInfo,
  diagAnalyses: diagAnalyses,
  diagRepairs: diagRepairs,
  diagReport: diagReport,
  diagPing: diagPing
};
