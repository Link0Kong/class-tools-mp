// tests/_perf_closure.js —— 顶层 require 闭包体积（首屏解析量近似）：只沿文件顶层（模块求值期）的
// require 递归，函数体内的按需 require 不计入（mp-18 拆分后域模块即属于此类）。
// 用法：
//   node tests/_perf_closure.js pages/index/index.js pages/nt/nt.js ...
//   node tests/_perf_closure.js --before       # 用重构前的 utils/cloud.js 快照对比（快照路径见下）
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
// 重构前 cloud.js 快照（本轮 mp-18 迁移前备份，位于系统临时目录；不存在时 --before 不可用）
const BEFORE_CLOUD = process.env.CLOUD_BEFORE || path.join(process.env.TEMP || '', 'cloud.js.mp-w3-backup');

// 只统计“模块求值期执行”的 require：扫描字符并跟踪 {} 深度，require 出现在顶层（depth 0）才算。
function topLevelRequires(code) {
  const out = [];
  let depth = 0;
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === '/' && code[i + 1] === '/') { while (i < n && code[i] !== '\n') i++; continue; }
    if (c === '/' && code[i + 1] === '*') { i += 2; while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++; i += 2; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      const q = c; i++;
      while (i < n) { if (code[i] === '\\') { i += 2; continue; } if (code[i] === q) { i++; break; } i++; }
      continue;
    }
    if (c === '{') { depth++; i++; continue; }
    if (c === '}') { if (depth > 0) depth--; i++; continue; }
    if (c === 'r' && depth === 0 && code.startsWith('require', i)) {
      let j = i + 'require'.length;
      while (j < n && /\s/.test(code[j])) j++;
      if (code[j] === '(') {
        j++;
        while (j < n && /\s/.test(code[j])) j++;
        const q = code[j];
        if (q === '\'' || q === '"') {
          let k = j + 1, s = '';
          while (k < n && code[k] !== q) { if (code[k] === '\\') { s += code[k + 1] || ''; k += 2; continue; } s += code[k]; k++; }
          if (s.charAt(0) === '.') out.push(s);
        }
      }
    }
    i++;
  }
  return out;
}

function resolveFile(fromFile, req) {
  const base = path.resolve(path.dirname(fromFile), req);
  const tryList = [base, base + '.js', path.join(base, 'index.js')];
  for (const p of tryList) {
    try { if (fs.statSync(p).isFile()) return p; } catch (e) { /* continue */ }
  }
  return null;
}

function loadCode(abs) {
  if (process.argv.includes('--before') && abs === path.join(ROOT, 'utils', 'cloud.js')) {
    return fs.readFileSync(BEFORE_CLOUD, 'utf8');
  }
  return fs.readFileSync(abs, 'utf8');
}

function closure(entryRel) {
  const entry = path.resolve(ROOT, entryRel);
  const seen = new Map();
  const out = [];
  (function walk(abs) {
    if (seen.has(abs)) return;
    seen.set(abs, true);
    const code = loadCode(abs);
    out.push({ abs, bytes: Buffer.byteLength(code) });
    topLevelRequires(code).forEach((req) => {
      const next = resolveFile(abs, req);
      if (next) walk(next);
    });
  })(entry);
  const bytes = out.reduce((a, f) => a + f.bytes, 0);
  return { entry: entryRel, files: out.length, bytes, kb: +(bytes / 1024).toFixed(1), detail: out };
}

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const pages = args.length ? args : ['pages/index/index.js', 'pages/nt/nt.js', 'pages/tt/tt.js', 'pages/hw/hw.js', 'app.js'];
const rows = pages.map((p) => {
  const r = closure(p);
  return { entry: r.entry, files: r.files, bytes: r.bytes, kb: r.kb, utilsFiles: r.detail.filter((f) => f.abs.indexOf(path.join(ROOT, 'utils') + path.sep) === 0).map((f) => path.basename(f.abs) + ':' + (f.bytes / 1024).toFixed(1)) };
});
console.log(JSON.stringify({ root: ROOT, before: process.argv.includes('--before'), rows }, null, 1));
