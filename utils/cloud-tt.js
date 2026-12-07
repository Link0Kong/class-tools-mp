// utils/cloud-tt.js —— 云端数据层·课表（site_assets 优先 + legacy tt.json 兜底）/ 教务登录
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出；对外统一由 utils/cloud.js 兼容外壳导出。

const core = require('./cloud-core.js');
const store = require('./store.js');
const identity = require('./identity.js');
const CONFIG = core.CONFIG;
const TTL = core.TTL;
const syncFresh = core.syncFresh;
const touchSync = core.touchSync;
const isEnabled = core.isEnabled;
const headers = core.headers;
const request = core.request;
const udOff = core.udOff;
const rpcCall = core.rpcCall;

// 课表登录（契约 §4）：enqueue 密码只在本机内存 → 云端只落 PGP 密文；客户端不保存密码。
function ttLoginEnqueue(pwd) {
  const p = String(pwd == null ? '' : pwd);
  if (!p) return Promise.resolve({ ok: false, reason: 'pwd' });
  return rpcCall(CONFIG.rpc.ttLoginEnqueue, { p_pwd: p, p_platform: 'mp' }).then(function (r) {
    const d = (r && r.data) || {};
    if (!r || !r.ok) return { ok: false, reason: (d && d.reason) || 'network' };
    if (d && d.ok === false) return { ok: false, reason: d.reason || 'failed' };
    return { ok: true, job_id: String((d && d.job_id) || ''), reused: !!(d && d.reused) };
  });
}
function ttLoginStatus(jobId) {
  const id = String(jobId || '');
  if (!id) return Promise.resolve({ ok: false, reason: 'p_id' });
  return rpcCall(CONFIG.rpc.ttLoginStatus, { p_id: id }).then(function (r) {
    const d = (r && r.data) || {};
    if (!r || !r.ok) return { ok: false, reason: 'network' };
    if (d && d.ok === false) return { ok: false, reason: d.reason || 'failed' };
    return {
      ok: true,
      status: String((d && d.status) || ''),
      finished: Number(d && d.finished) || 0,
      error: String((d && d.error) || ''),
      result: (d && d.result) || null
    };
  });
}
// ---------------------------------------------------------------- 课表（2026-11-07 起：云端快照优先 + 旧 tt.json legacy 兜底）
// 数据源顺序（见 web/tools/tests/dns_pause_tt_health_spec.md §4「mp 特有」）：
//   1) 云端 public.site_assets（id='tt'，2026-11-07 新增）：GET ?select=body,meta&id=eq.tt，
//      走统一 request 通道（Authorization: Bearer <publishableKey> + X-Class-Token）；
//      body 可能是 JSON 字符串，需 parse；必须是 {c:[...]}（与旧 tt.json 同构，可带 t/meta）；
//   2) 上一步失败（网络 / 404 / 空行 / 格式错 / 旧配置没有 tables.siteAssets）→ 回退 legacy CONFIG.ttUrl：
//      wx.request GET，**不带身份头**（避免把班级 token 发到非云端域名）；
//   3) 两者都失败 → reject（调用方 catch 后保留本机缓存，不阻塞页面）。
// 身份守卫 / 云开关 / cloudOff / 6h TTL 缓存命中（TTL 内 0 请求）语义保持不变。
// 旧工具页/测试仍只认 {c,t,meta}，云快照 body 直接返回、结构同构。
function ttCloudFetch() {
  const table = CONFIG.tables && CONFIG.tables.siteAssets;
  if (!table) return Promise.reject(new Error('tt-cloud-no-table'));
  const q = 'select=body,meta&id=eq.tt';
  return request('GET', CONFIG.restBase + table + '?' + q, undefined, headers(false))
    .then(function (list) {
      const row = Array.isArray(list) ? (list[0] || null) : null;
      if (!row) throw new Error('tt-cloud-missing');
      let body = row.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = null; } }
      if (!body || !Array.isArray(body.c)) throw new Error('tt-cloud-bad-body');
      return body;
    });
}
// legacy：站点静态 tt.json，只读公开文件，不携带身份 token；仍然要求本机有身份才允许请求（见 ttFetch 顶部守卫）。
function ttLegacyFetch() {
  const url = CONFIG.ttUrl;
  if (CONFIG.ttLegacy === false) return Promise.reject(new Error('tt-legacy-off'));
  if (!url) return Promise.reject(new Error('tt-disabled'));
  return new Promise(function (resolve, reject) {
    wx.request({
      url: url,
      method: 'GET',
      timeout: CONFIG.timeout,
      success: function (res) {
        if (res && res.statusCode === 200) resolve(res.data);
        else reject(new Error('http' + ((res && res.statusCode) || 0)));
      },
      fail: function (err) { reject(err || new Error('network')); }
    });
  });
}
function ttFetch(force) {
  const revision = identity.revision();
  if (!identity.has()) return Promise.reject(new Error('identity-required'));
  if (!isEnabled()) return Promise.reject(new Error('cloud-disabled'));
  if (udOff()) return Promise.reject(new Error('cloud-off'));
  // 6h TTL：课表每 30s/每次进页都重拉没有意义；命中时用本机 ttCache 快照（与上次返回同构）
  if (!force && syncFresh('tt', TTL.tt)) {
    const c = store.get().ttCache;
    if (c && Array.isArray(c.c)) return Promise.resolve({ c: c.c, t: c.t || '', meta: c.meta || null });
  }
  return ttCloudFetch().then(function (body) {
    touchSync('tt');
    return body;
  }).catch(function () {
    if (revision !== identity.revision()) throw new Error('session-changed');
    return ttLegacyFetch().then(function (data) {
      if (revision !== identity.revision()) throw new Error('session-changed');
      touchSync('tt');
      return data;
    });
  });
}
module.exports = {
  ttFetch: ttFetch,
  ttLoginEnqueue: ttLoginEnqueue,
  ttLoginStatus: ttLoginStatus
};
