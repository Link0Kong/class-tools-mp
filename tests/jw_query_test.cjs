const test = require('node:test');
const assert = require('node:assert/strict');
const { create, cards, view } = require('../pages/jw/model');

test('按学期、课程和地点筛选；图例保留零值；分页保留总数', () => {
  const section = { items: [{title:'合成课甲',detail:'第一学期'}, {title:'合成课乙',detail:'第一学期 教室乙'}],
    bars:[{label:'周一', count:0}, {label:'周二', count:2}] };
  const result = view(section, ' 第一学期 ', 1);
  assert.equal(result.matched, 2);
  assert.equal(result.more, true);
  assert.deepEqual(result.rows, [section.items[0]]);
  assert.deepEqual(result.bars.map(s => s.percent), [0,100]);
  assert.equal(view(section, '教室乙', 2).rows[0].title, '合成课乙');
});

test('切换班级身份或关闭页面后忽略迟到的任务结果', async () => {
  let resolveStart, owner = 'first';
  const seen = [], calls = [];
  const task = create((name, body) => {
    calls.push(name);
    assert.deepEqual(Object.keys(body), ['p_pwd']);
    return new Promise(resolve => { resolveStart = resolve; });
  }, () => owner, (...args) => seen.push(args));
  const pending = task.start('synthetic');
  owner = 'next';
  task.stop();
  resolveStart({ ok:true, job_id:'test-job' });
  await pending;
  assert.deepEqual(calls, ['jw_query_start']);
  assert.equal(seen.length, 1);
});

test('学校返回失败与接口空记录分开处理', async () => {
  const samples = [
    [{ok:false,reason:'rate'}, /每小时/],
    [{ok:true,status:'failed',reason:'verification'}, /人工验证/],
    [{ok:true,status:'done',result:{version:1,sections:[{id:'grades',state:'empty',items:[]}]}}, /查询完成/]
  ];
  for (const [status, message] of samples) {
    let ended;
    const task = create(async name => name==='jw_query_start' ? {ok:true,job_id:'demo'} : status,
      () => 'synthetic-owner', (busy, text, data) => { if (!busy) ended = {text,data}; });
    await task.start('synthetic');
    assert.match(ended.text, message);
    assert.equal(Boolean(ended.data), status.status==='done');
  }
});

test('学期和星期交叉筛选使用同一组记录，图表保留校方刻度', () => {
  const section = { id:'timetable', title:'课表', state:'partial', total:8, bars:[],
    items:[{title:'甲课',detail:'A',weekday:1,term:'秋'}, {title:'乙课',detail:'B',weekday:2,term:'秋'},
      {title:'丙课',detail:'C',weekday:1,term:'春'}],
    views:[{term:'秋',metrics:[{label:'学分加权均分',value:'70.5'}],
      charts:[{title:'学期均分',unit:'分',max:100,points:[{label:'甲',value:70.5},{label:'乙',value:0}]}]}] };
  const result = view(section, '', 25, '秋', 1);
  assert.equal(result.matched, 1);
  assert.equal(result.rows[0].title, '甲课');
  assert.equal(result.count, '本学期 2 条 · 周一 1 条');
  assert.deepEqual(result.charts[0].points.map(p => p.percent), [70.5,0]);
  assert.equal(cards({sections:[section]})[0].status, '部分已读 · 3 条');
});
