// 同一小程序进程只保留当前账号、当前互传会话的任务，临时路径不写入缓存。
const api = require('./cloudspace.js');
const identity = require('./identity.js');
let queue;
let serial = 0;

function attach(account, session, notify) {
  if (!queue || queue.account !== account || queue.session !== session) {
    queue = { account, session, jobs: [] };
  }
  queue.notify = notify;
  emit(queue);
  return queue;
}
function current(q) {
  return q === queue && q.account === identity.sid();
}
function emit(q, refresh) {
  if (!current(q)) return;
  if (q.jobs.every(j => j.state === 'done')) q.jobs = [];
  if (q.notify) q.notify(q.jobs.map(j => ({
    id: j.id, name: j.name, state: j.state, stateText: j.message,
    sizeText: api.fmtSize(j.size), pct: j.pct
  })), refresh);
}
function read(path, part) {
  return new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath: path, position: part.start, length: part.size,
    success: result => resolve(result.data),
    fail: () => reject(new Error('文件不可读，请重新选择'))
  }));
}
function pump(q) {
  if (!current(q)) return;
  let active = q.jobs.filter(j => j.state === 'up' || j.state === 'finish').length;
  for (const j of q.jobs) {
    if (active >= 2) break;
    if (j.state === 'wait') {
      active++;
      run(q, j);
    }
  }
  emit(q);
}
async function run(q, j) {
  const live = () => current(q) && q.jobs.includes(j);
  j.state = 'up';
  j.message = '准备上传';
  try {
    if (!j.size || !j.file.path) throw new Error('文件为空或不可读，请重新选择');
    const plan = api.chunkPlan(j.size);
    const init = await api.initUpload(q.session, j.name, j.size, j.file.type, plan.totalChunks);
    if (!live()) return;
    if (!init.ok || !init.uploadId) throw new Error(api.failText(init, '初始化失败'));
    j.uid = init.uploadId;
    for (const part of plan.chunks) {
      j.message = '上传中';
      emit(q);
      const bytes = await read(j.file.path, part);
      if (!live()) return;
      const sent = await api.chunkUpload(j.uid, part.index, bytes);
      if (!live()) return;
      if (!sent.ok) throw new Error(api.failText(sent, '分片上传失败'));
      j.pct = Math.min(99, Math.round(100 * part.end / j.size));
    }
    j.state = 'finish';
    j.message = '正在确认';
    emit(q);
    const r = await api.finishUpload(q.session, j.uid);
    if (!live()) return;
    if (!r.ok) {
      if (r.status >= 400 && r.status < 500 && r.status !== 404) j.state = 'err';
      throw new Error(api.failText(r, '上传失败'));
    }
    done(j);
  } catch (error) {
    if (!live()) return;
    j.state = j.state === 'finish' ? 'check' : 'err';
    j.message = j.state === 'check' ? '结果待确认，请查看最近文件' : error.message;
  } finally {
    if (live()) {
      emit(q, j.state === 'check' || j.state === 'done');
      pump(q);
    }
  }
}
function done(j) {
  Object.assign(j, { state: 'done', pct: 100, message: '已上传', file: null });
}
function reconcile(q, files) {
  if (!q || !current(q)) return;
  for (const j of q.jobs) {
    if (j.state === 'check' && j.uid && files.some(f => f.uploadId === j.uid)) done(j);
  }
  emit(q);
}
function add(q, files) {
  if (!q || !current(q)) return;
  for (const file of files) {
    q.jobs.push({ file, id: 'u' + ++serial, name: api.safeName(file.name), size: file.size,
      state: 'wait', pct: 0, message: '排队中' });
  }
  pump(q);
}
function action(q, id, retry) {
  if (!q || !current(q)) return;
  const j = q.jobs.find(it => it.id === id);
  if (!j || j.state === 'finish' || j.state === 'done') return;
  if (retry) {
    if (!['err', 'check'].includes(j.state)) return;
    Object.assign(j, { state: 'wait', pct: 0, message: '排队中', uid: '' });
  } else q.jobs.splice(q.jobs.indexOf(j), 1);
  pump(q);
}
module.exports = { attach, add, action, reconcile, reset(q) { if (queue === q) queue = null; } };
