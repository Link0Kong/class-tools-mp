// utils/cloud-core.js —— 云端数据层·基座（网络通道/配置/TTL/同步缓冲/通用表操作）
// 2026-11-30 第三轮 mp-18：自 utils/cloud.js 原样迁出（日志/错误语义/请求行为不变）。
// 对外仍由 utils/cloud.js 兼容外壳统一导出；各域模块通过 require('./cloud-core.js') 复用基座。

// utils/cloud.js —— 云端数据层（v12 / 1.3.0：班级身份 token 版）
//
// 身份与鉴权（2026-11-04 云端契约，由云端 RPC 提供）：
//   1) POST {restBase}rpc/class_verify   body {p_sid, p_name}      → {ok,token,sid,name,role,badge,is_admin}
//      —— 仅这一个是「无身份也能发」的请求；
//   2) POST {restBase}rpc/class_members  body {}，带 X-Class-Token → 70 人 [{seat,sid,name,role,badge,is_admin}]
//   3) 其余所有班级数据（marks/homework/notices/fitrecs/userdata/feedback/visits）
//      都必须带 X-Class-Token；没有有效身份时本文件不会发任何数据请求。
//
// 身份存在 utils/identity.js（wx storage 'zq_class_identity'），本文件只读取 token。
//
// 硬约束：
//   * 只用原生 wx.request，不接云开发 SDK、不引第三方库；零真实域名/密钥（全部来自 cloud-config.js）；
//   * 未配置 / 断网时退化为「纯本地」：功能照常、不报错、动作进待补发队列，恢复后自动补发；
//   * 所有 wx.request 统一从这里发出（课表读取也在这里，见 ttFetch：云端 site_assets 优先、旧 tt.json 兜底）。

const store = require('./store.js');
const identity = require('./identity.js');
const CFG_FILE = require('./cloud-config.js');
const cache = require('./cache.js');

const CONFIG = {
  enabled: false,
  restBase: '',
  // 2026-11-30 起只保留 selfhosted（CloudBase 回滚档已移除）
  restProfile: 'selfhosted',
  restProfiles: null,
  publishableKey: '',
  ttUrl: '',
  // legacy 回退默认开启（班级后端主链路失败才回退 tt.json）；cloud-config.js 可显式设 false 关闭。
  ttLegacy: true,
  timeout: 15000,
  // 2026-11-18 网络体验优化：超时分级 + 网络层参数（cloud-config.js 可覆盖）
  timeouts: { default: 15000, login: 12000, poll: 15000, upload: 60000 },
  net: {
    enableHttp2: true,
    maxConcurrent: 8,
    weakMaxConcurrent: 3,
    retryAttempts: 2,
    retryBaseMs: 350,
    coalesce: true
  },
  // 云端 RPC（class_verify 签发身份 token / class_members 下发班级名单）
  rpc: {
    verify: 'rpc/class_verify', members: 'rpc/class_members',
    // 2026-11-17 通知列表轻量化：服务端返回同构行数组，body 内 data URI 已换成 lazy 标记
    noticesMeta: 'rpc/class_notices_meta',
    // 2026-11-11 名单快捷预设（需求 8）：团员名单（契约 web/AGENTS.md §33；返回 {ok,seats:[{seat,name}]}，无学号）
    league: 'rpc/class_league',
    // 2026-11-12 名单页「管理」：设置/清除班委职务（网页同名 RPC class_set_role，仅管理员）
    setRole: 'rpc/class_set_role', rosterSearch: 'rpc/class_roster_search',
    // 2026-11-08 诊断 v2 + 课表登录（契约 _diag_task/CONTRACT.md §1/§4）
    diagAgent: 'rpc/diag_agent_info', ttLoginEnqueue: 'rpc/tt_login_enqueue', ttLoginStatus: 'rpc/tt_login_status'
  },
  tables: {
    homework: 'homework', notices: 'notices', marks: 'marks',
    userdata: 'userdata', feedback: 'feedback', fitrecs: 'fitrecs', visits: 'visits',
    // 2026-11-22 个人任务云同步（与网页 public.taskdata 同表；只本人 RLS）
    taskdata: 'taskdata',
    // 与网站功能同步（v2.0.0）：宿舍电费 / 诊断（字段与 RLS 见 task-12 描述）
    power: 'power', powerHistory: 'power_history', serviceHealth: 'service_health',
    // 2026-11-07 课表去域名化：静态资源快照表（id='tt' 行 body={c,t,meta}）
    siteAssets: 'site_assets',
    // 2026-11-08 诊断 v2（public.client_diag / diag_analysis / repair_tasks，RLS 见 2026-11-08_diag_login.sql）
    clientDiag: 'client_diag', diagAnalysis: 'diag_analysis', repairTasks: 'repair_tasks',
    // 2026-11-09 PPT 演示（契约 web/ppt/CONTRACT.md §3；页面逻辑在 utils/ppt.js）
    pptDecks: 'ppt_decks', pptChunks: 'ppt_upload_chunks',
    // 2026-11-11 水量共享（契约 web/tools/tests/_water_shared_contract.md §1）
    water: 'water', waterRoom: 'water_room'
  }
};

// 云端连通状态：hw = 作业表通、nt = 通知表通、ud = 个人数据表通
const NET = { hw: false, nt: false, ud: false, tested: false, lastOk: 0, lastFail: 0, failStreak: 0, retryAt: 0, ntCached: false };
// 网络失败退避（2026-11-17）：离线/弱网时 30s 轮询曾每轮重试所有过期表，放大错误率与耗电。
// 连续失败后指数退避（最长 60s）只影响后台轮询；页面 onShow/下拉刷新等 force 调用不受影响。
function noteNetOk() {
  NET.lastOk = Date.now();
  NET.failStreak = 0;
  NET.retryAt = 0;
}
function noteNetFail() {
  NET.lastFail = Date.now();
  NET.failStreak = Math.min(6, (NET.failStreak || 0) + 1);
  const wait = Math.min(60000, 1500 * Math.pow(2, NET.failStreak - 1));
  NET.retryAt = Date.now() + wait;
}

// ---------------------------------------------------------------- 缓存与 TTL（1.4.4 性能优化）
// 手机端每 30 秒整表重拉的通知表约 2MB（其中 98% 是图片/附件 data URI），是卡顿与耗流的主要来源。
// 策略：
//   * 只有 notices 的 auto groups（~2MB，不落在 zq_tools_v2 里）真正需要分块持久缓存（utils/cache.js）；
//   * 其余表本来就在 zq_tools_v2 持久化，这里只记「上次成功同步时间」做 TTL 门控，不重复占配额；
//   * TTL 未到 → 直接 resolve 本机 store 数据，0 请求；过期 → 通知表先做 ~2KB 签名校验，
//     变了才整表拉；force（下拉刷新 / 手动同步）只跳过 TTL 等待，不跳过签名校验。
const TTL = {
  notices: 10 * 60 * 1000,        // 通知（auto groups + 普通通知）
  homework: 10 * 60 * 1000,
  fit: 5 * 60 * 1000,
  marks: 2 * 60 * 1000,
  members: 6 * 60 * 60 * 1000,
  tt: 6 * 60 * 60 * 1000,
  ud: 60 * 1000,                  // 用户数据 userdata（v6）：60s 内不重复拉（契约 §3.4）
  power: 2 * 60 * 1000,           // 宿舍电费当前电量（网站 TTL.power 同为 2 分钟；ClassPowerSync 约每小时同步）
  powerHist: 2 * 60 * 1000,       // 近 24h 采样（与 power 同 TTL）
  league: 6 * 60 * 60 * 1000,     // 团员名单（class_league，需求 8）：6h TTL，与本机 classLeagueAt 双重门控
  water: 60 * 1000                // 水量共享（需求 6）：进入水量页/切宿舍 60s 内不重复 GET 云端
};
const SYNC_KEY = 'lastSync';
var _notifyT = null;

// 「上次成功同步时间」manifest（随 cache 一起按学号 sid 命名空间隔离，退出身份即清）
function syncMap() {
  const m = cache.get(SYNC_KEY);
  return (m && typeof m === 'object') ? m : {};
}
function syncAt(name) { return Number(syncMap()[name]) || 0; }
function syncFresh(name, ttl) {
  const at = syncAt(name);
  return at > 0 && (Date.now() - at) < ttl;
}
function touchSync(name, at) {
  const m = syncMap();
  m[name] = at || Date.now();
  cache.set(SYNC_KEY, m, 0);      // manifest 不过期；各表新鲜度由上面的 TTL 判断
}
function dropSync(name) {
  const m = syncMap();
  if (!(name in m)) return;
  delete m[name];
  cache.set(SYNC_KEY, m, 0);
}
// 后台刷新完成 → 让当前页面自己重绘（页面实现 onCloudSync 即可）。
// unit 测试里没有 getApp 时静默跳过，不抛错。
// 2026-11-30 第三轮 mp-18（utils/cloud.js 拆分）：各域模块在自己加载时通过 onSessionReset()
// 注册本域内存状态清理，避免基座反向依赖域模块。
const _resetHooks = [];
function onSessionReset(fn) { if (typeof fn === 'function') _resetHooks.push(fn); }
// 「清除云端我的数据」后需要整表重拉：由 utils/cloud.js 外壳注入（域模块不反向 require 外壳）。
var _cloudPullRef = null;
function setCloudPull(fn) { _cloudPullRef = fn; }
function getCloudPull() { return _cloudPullRef; }
function sessionChanged() {
  if (_notifyT) clearTimeout(_notifyT);
  _notifyT = null;
  for (let i = 0; i < _resetHooks.length; i++) {
    try { _resetHooks[i](); } catch (e) { /* 单域清理失败不影响身份切换 */ }
  }
  Object.assign(NET, { hw:false, nt:false, ud:false, tested:false, lastOk:0, lastFail:0, failStreak:0, retryAt:0, ntCached:false });
}
// 云同步开关：只读本机 store（原在 UD 段，拆分后放基座供各域与外壳共享，语义不变）。
function udOff() { return !!store.get().cloudOff; }
function notifyPagesSoon() {
  if (_notifyT) return;
  _notifyT = setTimeout(function () {
    _notifyT = null;
    try {
      const app = (typeof getApp === 'function') ? getApp() : null;
      if (app && typeof app.notifyPages === 'function') app.notifyPages();
    } catch (e) { /* 忽略 */ }
  }, 50);
}

// ---------------------------------------------------------------- 配置
function configure(o) {
  o = o || {};
  Object.keys(o).forEach(function (k) {
    if (k === 'tables') CONFIG.tables = Object.assign({}, CONFIG.tables, o.tables || {});
    else if (k === 'rpc') CONFIG.rpc = Object.assign({}, CONFIG.rpc, o.rpc || {});
    else if (k in CONFIG) CONFIG[k] = o[k];
  });
  if (!CONFIG.restBase) CONFIG.restBase = '';
  if (CONFIG.restBase && CONFIG.restBase.charAt(CONFIG.restBase.length - 1) !== '/') CONFIG.restBase += '/';
  return CONFIG;
}
configure(CFG_FILE);

function isEnabled() {
  return !!(CONFIG.enabled && CONFIG.restBase);
}
// 当前后端档位（诊断/测试用，不含 token）：{ profile, base, staging }
function restInfo() {
  return {
    profile: CONFIG.restProfile || 'custom',
    base: CONFIG.restBase,
    staging: /^http:\/\//i.test(CONFIG.restBase),
    secure: /^https:\/\//i.test(CONFIG.restBase)
  };
}
// 当前是否允许发起同步（云已配置且用户没有关闭「云同步」开关）
function isReadyForSync() { return isEnabled() && !udOff(); }
function currentSid() { return identity.sid(); }
function currentName() { return identity.name(); }
function isAdmin() { return identity.isAdmin(); }

// ---------------------------------------------------------------- HTTP 基座
// 统一请求头：publishableKey + 身份 token（有身份才加，绝不发空 token）。
// opts.noIdentity = true 时用于「获取身份」的 class_verify（此时还没有 token）。
function headerOf(extra, opts) {
  opts = opts || {};
  const h = { 'Content-Type': 'application/json' };
  if (CONFIG.publishableKey) h.Authorization = 'Bearer ' + CONFIG.publishableKey;
  if (!opts.noIdentity) {
    const t = identity.token();
    if (t) h['X-Class-Token'] = t;
  }
  if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
  return h;
}
function headers(write, opts) {
  const h = headerOf(null, opts);
  if (write) h.Prefer = 'return=representation';
  return h;
}

// ---------------------------------------------------------------- 网络体验优化（2026-11-18）
// 目标（数据见 mp-class-tools-tests/net_bench.js 前后对比）：
//   1) 超时分级：登录/身份验证用更宽的超时（弱网冷启动首次 TLS 最慢），普通轮询沿用默认；
//   2) 重试增强：幂等只读请求最多 2 次尝试（指数退避 + 抖动），额外吸收 502/503/504 网关瞬时错误；
//   3) 并发控制：全局并发上限（默认 8；当前网络连续失败时降为 3，避免把拥堵链路打爆）；
//   4) 在途合并：相同 GET 请求同时只发一个（多页面/定时器重复拉同一张表）。
// 现仅 selfhosted 一档；成功路径请求数/顺序不变，仅在失败/重复场景下变化。

// 超时分级：opts.timeout（显式） > opts.timeoutKey（login/poll/upload）> CONFIG.timeout
function timeoutOf(opts) {
  opts = opts || {};
  if (opts.timeout) return opts.timeout;
  const t = (CONFIG.timeouts && typeof CONFIG.timeouts === 'object') ? CONFIG.timeouts : {};
  const key = opts.timeoutKey && t[opts.timeoutKey];
  if (key) return key;
  return t.default || CONFIG.timeout || 15000;
}
function netOpt() {
  const n = (CONFIG.net && typeof CONFIG.net === 'object') ? CONFIG.net : {};
  return {
    enableHttp2: n.enableHttp2 !== false,
    maxConcurrent: Math.max(1, Number(n.maxConcurrent) || 8),
    weakMaxConcurrent: Math.max(1, Number(n.weakMaxConcurrent) || 3),
    retryAttempts: Math.max(1, Math.min(3, Number(n.retryAttempts) || 2)),
    retryBaseMs: Math.max(0, Number(n.retryBaseMs) || 350),
    coalesce: n.coalesce !== false
  };
}

// 轻量网络统计（只做计数，不含 URL/token；供 tests/net_bench.js 与诊断取指标）
const NET_STATS = { requests: 0, retries: 0, coalesced: 0, queued: 0, peakInflight: 0, lastAt: 0 };
function netStats() {
  return {
    requests: NET_STATS.requests, retries: NET_STATS.retries, coalesced: NET_STATS.coalesced,
    queued: NET_STATS.queued, peakInflight: NET_STATS.peakInflight, lastAt: NET_STATS.lastAt,
    inflight: RUN.active, waiting: RUN.queue.length, failStreak: NET.failStreak
  };
}
function netReset() {
  NET_STATS.requests = NET_STATS.retries = NET_STATS.coalesced = NET_STATS.queued = 0;
  NET_STATS.peakInflight = 0; NET_STATS.lastAt = 0;
}

// 并发闸门：超过上限排队；弱网（连续失败 ≥2 次）自动降档
const RUN = { active: 0, queue: [] };
function maxConcurrent() {
  const n = netOpt();
  return (NET.failStreak >= 2) ? n.weakMaxConcurrent : n.maxConcurrent;
}
function drainRun() {
  while (RUN.queue.length && RUN.active < maxConcurrent()) {
    const fn = RUN.queue.shift();
    fn();
  }
}
function scheduleRun(task) {
  return new Promise(function (resolve, reject) {
    const run = function () {
      RUN.active += 1;
      if (RUN.active > NET_STATS.peakInflight) NET_STATS.peakInflight = RUN.active;
      task().then(function (v) { RUN.active -= 1; drainRun(); resolve(v); },
        function (e) { RUN.active -= 1; drainRun(); reject(e); });
    };
    if (RUN.active < maxConcurrent() && !RUN.queue.length) run();
    else { NET_STATS.queued += 1; RUN.queue.push(run); }
  });
}

function rawRequest(method, url, data, header, opts) {
  opts = opts || {};
  if (!isEnabled()) return Promise.reject(new Error('cloud-disabled'));
  // 无身份时绝不发数据请求；只有 class_verify（public）允许匿名发出
  if (!opts.public && !identity.has()) return Promise.reject(new Error('identity-required'));
  const stale = () => !opts.public && opts.revision !== identity.revision();
  return scheduleRun(function () {
    if (stale()) return Promise.reject(new Error('session-changed'));
    return new Promise(function (resolve, reject) {
      NET_STATS.requests += 1; NET_STATS.lastAt = Date.now();
      const o = {
        url: url,
        method: method,
        data: data,
        header: header,
        timeout: timeoutOf(opts),
        success: function (res) {
          if (stale()) { reject(new Error('session-changed')); return; }
          const sc = (res && res.statusCode) || 0;
          if (sc >= 200 && sc < 300) { noteNetOk(); resolve(opts.fullResponse ? res : res.data); }
          else {
            NET.lastFail = Date.now();
            // 401 = 班级 token 过期/失效：清本机身份并回身份页，停止继续用失效 token 打请求。
            // （403 是 RLS 权限拒绝，可能只是单表权限，不跳身份页。）
            if (sc === 401 && !opts.public && !opts.keepAuth && header['X-Class-Token'] === identity.token() &&
                (opts.revision === undefined || opts.revision === identity.revision())) {
              try { require('./identity.js').onAuthExpired(); } catch (e2) { /* ignore */ }
            }
            if (sc >= 500) noteNetFail();
            reject(new Error('http' + sc));
          }
        },
        fail: function (err) { if (stale()) { reject(new Error('session-changed')); return; } noteNetFail(); reject(err || new Error('network')); }
      };
      // HTTP/2：仅 https（微信基础库 2.10.4+ 支持；旧基础库/明文 http 忽略此选项）
      if (netOpt().enableHttp2 && /^https:\/\//i.test(url)) o.enableHttp2 = true;
      wx.request(o);
    });
  });
}

// GET 失败自动重试（默认 2 次尝试）；幂等只读 RPC 用 opts.retry=true 同样享受重试。
// 写请求不重试，避免重复写入。瞬时 5xx（502/503/504）按可重试处理（幂等请求才可能走到这里）。
function request(method, url, data, header, retried, opts) {
  opts = Object.assign({ revision: identity.revision() }, opts);
  const canRetry = method === 'GET' || !!opts.retry;
  const maxAttempts = canRetry ? (retried ? 1 : netOpt().retryAttempts) : 1;
  const shareKey = (canRetry && netOpt().coalesce && opts.coalesce !== false) ? (method + ' ' + (currentSid() || '') + ' ' + identity.revision() + ' ' + url) : '';
  if (shareKey && INFLIGHT[shareKey]) { NET_STATS.coalesced += 1; return INFLIGHT[shareKey]; }
  const run = function (attempt) {
    return rawRequest(method, url, data, header, opts).catch(function (e) {
      const msg = String((e && e.message) || '');
      const isHttp = msg.indexOf('http') === 0;
      const transient = /^http(502|503|504)$/.test(msg);
      if ((!opts.public && opts.revision !== identity.revision()) || !canRetry || attempt + 1 >= maxAttempts || (isHttp && !transient)) throw e;
      NET_STATS.retries += 1;
      const base = netOpt().retryBaseMs;
      const wait = base * Math.pow(2, attempt) + Math.floor(Math.random() * 120);
      return new Promise(function (r) { setTimeout(r, wait); }).then(function () { return run(attempt + 1); });
    });
  };
  const p = run(retried ? 1 : 0);
  if (shareKey) {
    INFLIGHT[shareKey] = p;
    const clear = function () { if (INFLIGHT[shareKey] === p) delete INFLIGHT[shareKey]; };
    p.then(clear, clear);
  }
  return p;
}
const INFLIGHT = Object.create(null);

// 微信小程序部分基础库不支持 wx.request 的 PATCH：统一走「读整行 + 幂等 upsert」。
function patchByUpsert(table, id, obj) {
  return cbById(table, id).then(function (row) {
    if (!row) throw new Error('http404');
    const merged = Object.assign({}, row, obj || {});
    return request('POST', CONFIG.restBase + table, [merged],
      headerOf({ Prefer: 'return=representation,resolution=merge-duplicates' }));
  });
}

// ---------------------------------------------------------------- PostgREST 基座
function cbGet(table, query) {
  const q = query || 'select=*&order=ts.asc&archived=eq.false';
  return request('GET', CONFIG.restBase + table + '?' + q, undefined, headers(false));
}
function cbPost(table, row, extra, opts) {
  return request('POST', CONFIG.restBase + table, [row], headerOf(extra, {}), false, opts);
}
function cbPatch(table, id, obj) { return patchByUpsert(table, id, obj); }
// A conditional task update must never go through patchByUpsert's unconditional POST.
function taskRows(sid) {
  return request('GET', CONFIG.restBase + CONFIG.tables.taskdata + '?select=id,blob,ts&id=eq.' +
    encodeURIComponent(sid), undefined, headers(false), false, { revision: identity.revision() });
}
function taskWrite(row, previous) {
  const first = previous === null;
  const query = first ? '' : '?id=eq.' + encodeURIComponent(row.id) + '&ts=eq.' + previous;
  const prefer = first ? 'resolution=ignore-duplicates,return=representation' : 'return=representation';
  return request(first ? 'POST' : 'PATCH', CONFIG.restBase + CONFIG.tables.taskdata + query, row,
    headerOf({ Prefer: prefer }), false, { revision: identity.revision() });
}
function cbById(table, id, extra) {
  return request('GET', CONFIG.restBase + table + '?select=*&id=eq.' + encodeURIComponent(id), undefined, headerOf(extra, {}))
    .then(function (a) { return (a && a[0]) || null; });
}
function cbUpsert(table, row) {
  return request('POST', CONFIG.restBase + table, [row], headerOf({ Prefer: 'return=representation,resolution=merge-duplicates' }));
}
// 批量 upsert（marks 全部置 false 用；PostgREST 支持 POST 数组 + merge-duplicates）
function cbUpsertMany(table, rows) {
  return request('POST', CONFIG.restBase + table, rows || [], headerOf({ Prefer: 'return=representation,resolution=merge-duplicates' }));
}
// 通用 DELETE（PostgREST；2026-11-09 PPT 上传分片清理用：本人 owner_sid 可删自己的分片）
// query 例：'deck_id=eq.<id>'；返回 data（Prefer return=minimal 时为空）。
function cbDelete(table, query) {
  return request('DELETE', CONFIG.restBase + table + '?' + (query || ''), undefined, headerOf({ Prefer: 'return=minimal' }));
}
function cbId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

// ---------------------------------------------------------------- 身份验证（class_verify）
// 返回值统一为 { ok:true, identity:{token,sid,name,role,badge,is_admin,ts} } 或 { ok:false, reason }。
// 失败原因直接使用云端 reason（如「姓名或学号不在班级名单中」）。
// RPC 调用基座：PostgREST POST {restBase}rpc/<name>（带 publishableKey + X-Class-Token；body 是命名参数对象）。
// 返回 { ok, data, latency, error }；jsonb 函数可能回对象，也可能回单元素数组 → 统一取对象。
function rpcCall(pathName, body, options) {
  if (!identity.has() || !isEnabled()) {
    return Promise.resolve({ ok: false, latency: 0, data: null, error: identity.has() ? 'cloud-disabled' : 'forbidden' });
  }
  const t0 = Date.now();
  return request('POST', CONFIG.restBase + pathName, body || {}, headers(false), false, options)
    .then(function (d) {
      let r = d;
      if (Array.isArray(r)) r = r[0] || null;
      return { ok: true, latency: Date.now() - t0, data: r, error: '' };
    })
    .catch(function (e) {
      return { ok: false, latency: Date.now() - t0, data: null, error: String((e && (e.message || e.errMsg)) || e || 'network') };
    });
}
module.exports = {
  CONFIG: CONFIG,
  configure: configure,
  isEnabled: isEnabled,
  isReadyForSync: isReadyForSync,
  restInfo: restInfo,
  netStats: netStats,
  netReset: netReset,
  timeoutOf: timeoutOf,
  TTL: TTL,
  NET: NET,
  cache: cache,
  currentSid: currentSid,
  currentName: currentName,
  isAdmin: isAdmin,
  sessionChanged: sessionChanged,
  cbGet: cbGet,
  cbPost: cbPost,
  cbPatch: cbPatch,
  cbById: cbById,
  cbUpsert: cbUpsert,
  cbId: cbId,
  taskRows: taskRows,
  taskWrite: taskWrite,
  cbDelete: cbDelete,
  cbUpsertMany: cbUpsertMany,
  udOff: udOff,
  onSessionReset: onSessionReset,
  setCloudPull: setCloudPull,
  getCloudPull: getCloudPull,
  syncMap: syncMap,
  syncAt: syncAt,
  syncFresh: syncFresh,
  touchSync: touchSync,
  dropSync: dropSync,
  notifyPagesSoon: notifyPagesSoon,
  headerOf: headerOf,
  headers: headers,
  netOpt: netOpt,
  rawRequest: rawRequest,
  request: request,
  patchByUpsert: patchByUpsert,
  noteNetOk: noteNetOk,
  noteNetFail: noteNetFail,
  rpcCall: rpcCall
};
