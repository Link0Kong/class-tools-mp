// utils/notice-time.js —— 通知/分享卡的绝对时间格式化（轻量独立模块）
//
// 背景（2026-11-30 性能审计 mp-03）：utils/sharecard.js 只用 notice.js 的 fmt()，
// 却因此把 53.2 KB 的 notice.js（长期安排/期次/触发统计等重逻辑）传递引入到
// 10 个分享页面的首屏 require 闭包。这里把 fmt 抽成独立小模块，sharecard 改用它，
// 分享链不再依赖 notice.js；notice.js 自身仍导出同口径 fmt（契约不变）。
//
// 输出口径（与 notice.js fmt 完全一致）：MM-DD HH:MM，月/日/时/分两位补零，月不补零。
function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fmt(ts) {
  const d = new Date(ts);
  return (d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
// 解析 ISO / 数字时间戳；无法解析返回 null
function parseTs(v) {
  if (!v) return null;
  const t = Date.parse(v);
  return isNaN(t) ? null : t;
}

module.exports = { pad: pad, fmt: fmt, parseTs: parseTs };
