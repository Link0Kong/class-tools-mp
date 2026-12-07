// tests/_perf_pack.js —— 按 perf-audit 口径统计小程序主包/分包体积（与 _build/_agent_tmp/mp_scan.mjs 一致）
// 用法：node tests/_perf_pack.js [--json]
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const EXCLUDE_DIRS = new Set(['.git', '.github', '.vscode', 'node_modules', 'miniprogram_npm',
  'tests', 'ai', 'agent', 'docs', 'cloudfunctions', '_shots', '_backup']);
const EXCLUDE_FILES = new Set(['README.md', 'CHANGELOG.md', 'sync_repos.py', 'sync-repos.cmd', 'debug.log',
  '1.keystore', 'project.private.config.json']);
const EXCLUDE_FILE_RE = /(^|\/)(_sync_.*\.log|.*\.log)$/;
const allFiles = [];
function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { if (EXCLUDE_DIRS.has(e.name)) continue; walk(abs, r); }
    else if (e.isFile()) {
      if (EXCLUDE_FILES.has(e.name) || EXCLUDE_FILE_RE.test(r)) continue;
      allFiles.push({ path: r, size: fs.statSync(abs).size });
    }
  }
}
walk(root, '');
const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
const subRoots = (app.subPackages || app.subpackages || []).map(s => String(s.root || '').replace(/\/+$/, '')).filter(Boolean);
const total = allFiles.reduce((a, f) => a + f.size, 0);
const subPkg = {};
subRoots.forEach(r => { subPkg[r] = 0; });
let mainBytes = 0;
for (const f of allFiles) {
  const hit = subRoots.find(r => f.path === r || f.path.indexOf(r + '/') === 0);
  if (hit && hit !== 'pages') subPkg[hit] += f.size; else mainBytes += f.size;
}
const kb = n => +(n / 1024).toFixed(1);
const norm = { mainBytes, mainKB: kb(mainBytes), totalBytes: total, totalKB: kb(total), subCount: subRoots.length, subPackages: {} };
subRoots.forEach(r => { norm.subPackages[r] = { bytes: subPkg[r], kb: kb(subPkg[r]) }; });
const utils = fs.readdirSync(path.join(root, 'utils')).map(f => ({ f, n: fs.statSync(path.join(root, 'utils', f)).size })).sort((a, b) => b.n - a.n);
norm.utils = { totalKB: kb(utils.reduce((s, x) => s + x.n, 0)), top: utils.slice(0, 8).map(x => x.f + ' ' + kb(x.n) + 'KB') };
if (process.argv.includes('--json')) console.log(JSON.stringify(norm, null, 2));
else {
  console.log('main:', norm.mainKB, 'KB | total:', norm.totalKB, 'KB | subs:', subRoots.length);
  subRoots.forEach(r => console.log('  sub', r + ':', kb(subPkg[r]), 'KB'));
  console.log('utils:', norm.utils.totalKB, 'KB |', norm.utils.top.join(', '));
}
