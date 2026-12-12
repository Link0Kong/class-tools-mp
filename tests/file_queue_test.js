'use strict';
const assert = require('node:assert/strict');
const api = require('../utils/cloudspace.js');
const identity = require('../utils/identity.js');
const queue = require('../utils/file-queue.js');

async function exercise() {
  let owner = '3260799999';
  identity.sid = () => owner;
  global.wx = { getFileSystemManager: () => ({ readFile: opts => opts.success({ data: new ArrayBuffer(3) }) }) };
  const finishing = [];
  let attempts = 0, rows = [], resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  api.initUpload = async () => ({ ok: true, uploadId: 'u' + ++attempts });
  api.chunkUpload = async uid => {
    await gate;
    return { ok: uid !== 'u2', reason: '断线' };
  };
  api.finishUpload = async (_, uid) => {
    finishing.push(uid);
    return { ok: uid !== 'u1' };
  };
  const watch = list => { rows = list; };
  const q = queue.attach(owner, 'room', watch);
  const file = { name: 'same.pptx', size: 3, path: 'fixture' };
  queue.add(q, [file, file, file, file]);
  await tick();
  assert.deepEqual(rows.map(r => r.state), ['up', 'up', 'wait', 'wait']);
  queue.action(q, rows[3].id, false);
  q.notify = null;
  resume();
  await tick();
  assert.equal(queue.attach(owner, 'room', watch), q);
  assert.deepEqual(rows.map(r => r.state), ['check', 'err', 'done']);
  queue.reconcile(q, [{ uploadId: 'u3' }]);
  assert.equal(rows[0].state, 'check');
  queue.reconcile(q, [{ uploadId: 'u1' }]);
  assert.equal(rows[0].state, 'done');
  queue.action(q, rows[1].id, true);
  await tick();
  assert.deepEqual(rows, []);
  assert.deepEqual(finishing, ['u1', 'u3', 'u4']);
  queue.add(q, [file]);
  queue.action(q, rows[0].id, false);
  await tick();
  assert.deepEqual(rows, []);
  queue.add(q, [file]);
  owner = '99990002';
  queue.attach(owner, 'different', watch);
  await tick();
  assert.deepEqual(rows, []);
  assert.equal(finishing.length, 3);
  console.log('PASS queue, cancellation, navigation, retry, reconciliation, account isolation');
}
exercise().catch(error => { console.error(error); process.exitCode = 1; });
