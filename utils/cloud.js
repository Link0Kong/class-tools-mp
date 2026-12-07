// utils/cloud.js —— 云端数据层（对外兼容外壳）
//
// 2026-11-30 第三轮 mp-18（性能审计）：原单文件约 133 KB、被 30 个文件 require，首屏解析量大。
// 现按域拆为小模块，本文件保留原有 module.exports（函数名/参数/返回/错误语义完全不变），
// 并对域模块做「按需 require」：首屏只解析 cloud-core（配置/网络通道/TTL/通用表操作），
// 页面第一次调用某域 API 时才解析对应域模块；页面与测试的 require 路径/用法无需改动。
//
//   cloud-core.js   基座：网络通道（重试/退避/并发/合并在途）、配置、TTL、同步缓冲、通用表操作
//   cloud-roster.js 班级身份/名单/团员/职务      cloud-marks.js  marks 勾选 + 待补发
//   cloud-hw.js     作业                         cloud-nt.js     通知
//   cloud-fit.js    体测                         cloud-ud.js     用户数据 v6 双向同步
//   cloud-fb.js     反馈                         cloud-visit.js  访问记录/统计
//   cloud-power.js  宿舍电费                     cloud-diag.js   诊断 v2
//   cloud-tt.js     课表/教务登录                cloud-water.js  水量共享
//
// 依赖方向：域模块只 require cloud-core（个别跨域调用在用到时才 require 目标域）；
// 反向钩子（会话重置/整表重拉）由基座注册表与 setCloudPull 注入，避免循环依赖。

const identity = require('./identity.js');
const core = require('./cloud-core.js');
const CONFIG = core.CONFIG;
const NET = core.NET;
const isEnabled = core.isEnabled;
const udOff = core.udOff;
const request = core.request;
const headers = core.headers;
var _loaded = {};
function rosterMod() { _loaded.roster = 1; return require('./cloud-roster.js'); }
function marksMod() { _loaded.marks = 1; return require('./cloud-marks.js'); }
function hwMod() { _loaded.hw = 1; return require('./cloud-hw.js'); }
function ntMod() { _loaded.nt = 1; return require('./cloud-nt.js'); }
function fitMod() { _loaded.fit = 1; return require('./cloud-fit.js'); }
function udMod() { _loaded.ud = 1; return require('./cloud-ud.js'); }
function fbMod() { _loaded.fb = 1; return require('./cloud-fb.js'); }
function visitMod() { _loaded.visit = 1; return require('./cloud-visit.js'); }
function powerMod() { _loaded.power = 1; return require('./cloud-power.js'); }
function diagMod() { _loaded.diag = 1; return require('./cloud-diag.js'); }
function ttMod() { _loaded.tt = 1; return require('./cloud-tt.js'); }
function waterMod() { _loaded.water = 1; return require('./cloud-water.js'); }
// 域模块薄壳：每个导出都是函数，测试/页面仍可对 cloud.xxx 赋值覆盖（与原对象行为一致）。
var api = {};
function expose(accessor, names) {
  for (var i = 0; i < names.length; i++) {
    (function (n) {
      api[n] = function () { return accessor()[n].apply(null, arguments); };
    })(names[i]);
  }
}
expose(rosterMod, ['classVerify', 'classMembersPull', 'members', 'memberCount', 'committee', 'memberName', 'league', 'leaguePull', 'classSetRole', 'searchRosterSeats', 'clearClassData', 'ensureMembers']);
expose(marksMod, ['marksPull', 'marksFresh', 'setMark', 'pendCount', 'flushPending', 'canDelete']);
expose(hwMod, ['hwPull', 'hwPublish', 'hwArchive', 'pruneHomework']);
expose(ntMod, ['ntPull', 'ntAutoPull', 'ntGroupFull', 'ntPublish', 'ntArchive', 'ntAdminEdit', 'ntAdminHide', 'ntAdminRowId', 'ntParseOverride', 'ntVisible', 'ntSigOf']);
expose(fitMod, ['fitPush', 'fitPull', 'fitDelete']);
expose(udMod, ['udBlob', 'udApply', 'udPush', 'pushPrefs', 'udSync', 'resolveUseCloud', 'resolveUseLocal', 'mergeUd', 'udSections', 'udPull', 'udPushSoon', 'udTouch', 'udPendingCount', 'udStatus', 'setCloudOff', 'udHold', 'udHoldUntil', 'udClearCloud', 'udFlush']);
expose(fbMod, ['fbSend', 'fbPull', 'fbDone']);
expose(visitMod, ['visitLog', 'statsPull']);
expose(powerMod, ['powerRoom', 'powerCached', 'powerHistory', 'powerPull', 'powerHistCached', 'powerHistFresh']);
expose(diagMod, ['diagAgentInfo', 'diagAnalyses', 'diagRepairs', 'diagReport', 'diagPing']);
expose(ttMod, ['ttFetch', 'ttLoginEnqueue', 'ttLoginStatus']);
expose(waterMod, ['waterList', 'waterUpsert', 'waterDelete', 'waterRoomGet', 'waterRoomUpsert', 'waterForceFresh', 'waterIdentity', 'waterPrivateHistory']);
// 测试/身份切换的清理入口：purge 阶段不能触发域模块 lazy require（否则旧模块会逃过 require.cache 清理），
// 因此 ud 域未加载过时 udStop 直接 no-op（没有待清理的防抖 timer）。
function udStop() {
  if (!_loaded.ud) return undefined;
  return udMod().udStop();
}

// ---------------------------------------------------------------- 诊断门面：服务健康 / 通用 RPC 通道
// （drawproof 等复用同一通道；serviceHealth → rpcCall 的定义顺序与原 cloud.js 保持一致）
function serviceHealth() {
  if (!identity.has() || !isEnabled()) {
    return Promise.resolve({ ok: false, latency: 0, list: [], error: identity.has() ? 'cloud-disabled' : 'forbidden' });
  }
  const t0 = Date.now();
  const q = 'select=id,name,kind,status,detail,meta,checked_at&order=id';
  return request('GET', CONFIG.restBase + CONFIG.tables.serviceHealth + '?' + q, undefined, headers(false))
    .then(function (list) {
      return { ok: true, latency: Date.now() - t0, list: Array.isArray(list) ? list : [], error: '' };
    })
    .catch(function (e) {
      return { ok: false, latency: Date.now() - t0, list: [], error: String((e && (e.message || e.errMsg)) || e || 'network') };
    });
}

function rpcCall(pathName, body, options) {
  return core.rpcCall(pathName, body, options);
}

// ---------------------------------------------------------------- 一次性拉取（聚合各域，首次调用按需加载全部相关域）
function cloudPull(force) {
  const revision = identity.revision();
  if (!isEnabled()) return Promise.resolve({ off: true });
  if (!identity.has()) return Promise.resolve({ off: false, identity: false });
  if (udOff()) return Promise.resolve({ off: true, cloudOff: true });
  // 背景轮询退避：刚连续失败过就不在 30s 定时器里反复打同一批请求；
  // force（下拉刷新/手动同步/页面 onShow）始终放行，保证用户主动操作能立即重试。
  if (!force && NET.retryAt && Date.now() < NET.retryAt) {
    return Promise.resolve({ skipped: true, retryAt: NET.retryAt });
  }
  return Promise.all([
    api.marksPull(force), api.fitPull(force), api.hwPull(force), api.ntPull(force), api.ensureMembers(!!force), api.udSync(!!force)
  ]).then(function (r) {
    if (revision !== identity.revision()) return { stale:true };
    api.flushPending();
    return { marks: r[0], fit: r[1], homework: r[2], notices: r[3], members: r[4], ud: r[5] };
  });
}

function syncText() {
  const id = identity.get();
  const t = new Date();
  const hh = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2);
  if (udOff()) return (id ? id.name + ' · ' : '') + '仅本机 · ' + hh;
  const cloud = (NET.hw && NET.nt) ? '云端已同步' : ((NET.hw || NET.nt || NET.ud) ? '云端部分连通' : '离线 · 本地缓存');
  let s = (id ? id.name + ' · ' : '未验证身份 · ') + (id ? cloud : '本地');
  s += ' · ' + hh;
  const p = api.pendCount();
  if (p) s += ' · 待补发 ' + p;
  return s;
}

function netState() {
  const id = identity.get();
  return {
    enabled: isEnabled(), verified: !!id, sid: id ? id.sid : '', name: id ? id.name : '',
    admin: !!(id && id.is_admin), members: api.memberCount(),
    hw: NET.hw, nt: NET.nt, ud: NET.ud, pending: api.pendCount(),
    // 2026-11-18：页面据此显示「缓存 / 离线」，不再在断网时误报「云端已同步」
    cached: !!NET.ntCached,
    offline: !!(NET.lastFail && NET.lastFail > NET.lastOk),
    lastOk: NET.lastOk, lastFail: NET.lastFail
  };
}

var out = Object.assign({}, core, api, {
  rpcCall: rpcCall,
  serviceHealth: serviceHealth,
  resultShareCreate: function (snapshot) { return rpcCall('rpc/result_share_create', { p_snapshot: snapshot }); },
  resultShareGet: function (id) { return rpcCall('rpc/result_share_get', { p_id: id }, { keepAuth: true }); },
  ttShareCreate: function (snapshot) { return rpcCall('rpc/tt_share_create', { p_snapshot: snapshot }); },
  ttShareGet: function (id) { return rpcCall('rpc/tt_share_get', { p_id: id }, { keepAuth: true }); },
  cloudPull: cloudPull,
  udStop: udStop,
  syncText: syncText,
  netState: netState
});
// 「清除云端我的数据」后整表重拉：注入外壳实现（UD 域经 core.getCloudPull() 取用，不反向依赖外壳）
core.setCloudPull(cloudPull);
module.exports = out;
