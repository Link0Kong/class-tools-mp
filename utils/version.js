// utils/version.js —— 小程序版本号（唯一来源）
//
// app.js 从这里读取版本并写入 globalData.version，
// 「我的」页底部与 README / CHANGELOG 顶部展示同一版本号。以后发版只改这里（连同文档），
// 页面里不要再硬编码版本字符串。
const VERSION = '2.2.0';
const RELEASED_AT = '2026-12-03';

function text() { return '班级工具 · v' + VERSION; }

let manager = null;
let ready = false;
const listeners = new Set();

function setReady(value) {
  ready = value;
  listeners.forEach(listener => listener(value));
}

function watchUpdates() {
  if (manager || typeof wx.getUpdateManager !== 'function') return;
  try {
    const updates = wx.getUpdateManager();
    updates.onUpdateReady(() => setReady(true));
    updates.onUpdateFailed(() => setReady(false));
    manager = updates;
  } catch (e) { /* 旧基础库继续用微信原有的冷启动更新。 */ }
}

function onReadyChange(listener) {
  listeners.add(listener);
  listener(ready);
  return () => listeners.delete(listener);
}

function applyReadyUpdate() {
  if (!ready || !manager) return false;
  manager.applyUpdate();
  return true;
}

module.exports = { VERSION, RELEASED_AT, text, watchUpdates, onReadyChange, applyReadyUpdate };
