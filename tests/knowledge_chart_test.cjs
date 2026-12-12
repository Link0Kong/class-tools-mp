const test = require('node:test');
const assert = require('node:assert/strict');
const {chartModel} = require('../pages/knowledge/chart-model');
const reader = require('../pages/knowledge/model');

const fallback = '作者提供的静态说明';
const spec = (kind, ...rows) => ({kind, labels:['重复','重复'], series:rows.map(values => ({name:'同名', values}))});
const chart = (kind, ...rows) => chartModel(spec(kind, ...rows), fallback);
const points = model => model.series[0].points;
const close = (actual, expected) => assert.ok(Math.abs(actual-expected) < 1e-11, actual+' vs '+expected);

test('two series share one signed scale and the same zero', () => {
  const m = chart('bar',[10,0,-5],[100,0,-50]);
  close(m.zero,100/3);
  for (const i of [0,2]) close(m.series[1].points[i].width / points(m)[i].width,10);
  for (const s of m.series) {
    close(s.points[0].left, m.zero);
    close(s.points[2].left + s.points[2].width, m.zero);
    assert.equal(s.points[1].width,0);
    assert.equal(s.points[1].draw,false);
  }
});
test('one-sided domains and all zero versus all missing', () => {
  const positive=chart('bar',[1,2]), negative=chart('bar',[-1,-2]);
  assert.equal(positive.zero,0);
  assert.equal(negative.zero,100);
  assert.deepEqual(points(negative).map(p=>[p.left,p.width]),[[50,50],[0,100]]);
  const zeros=chart('bar',[0,-0]), empty=chart('bar',[null,undefined,' ']);
  assert.equal(zeros.hasAxis,true);
  assert.equal(empty.hasAxis,false);
  assert.notEqual(zeros.notice,empty.notice);
  assert.ok(points(zeros).every(p=>p.state==='zero' && !p.draw));
});
test('decimal compatibility and explicit missing and invalid states', () => {
  const rows=points(chart('bar',[null,undefined,'','  ',false,true,{},[2],NaN,Infinity,'abc','0xff','0b10','-3.50',' .5e1 ','-0']));
  assert.ok(rows.slice(0,4).every(p=>p.state==='missing' && !p.draw));
  assert.ok(rows.slice(4,13).every(p=>p.state==='invalid' && !p.draw));
  assert.deepEqual(rows.slice(13).map(p=>p.state),['value','value','zero']);
  assert.equal(points(chart('bar',['1e-999']))[0].state,'invalid');
  assert.equal(rows[13].value,'-3.50');
  close(rows[13].width/rows[14].width,0.7);
});
test('finite extremes, subnormal ranges and tiny bars have finite geometry', () => {
  for (const values of [
    [-Number.MAX_VALUE,Number.MAX_VALUE,0],[-Number.MIN_VALUE,Number.MIN_VALUE],
    [Number.MIN_VALUE,1e-7,Number.MAX_VALUE],[-0.3,0.1,0.2],
  ]) {
    for (const p of points(chart('bar',values))) {
      for (const n of [p.width,p.left]) assert.ok(Number.isFinite(n) && n>=0 && !Object.is(n,-0));
      assert.ok(p.left+p.width<=100+1e-11);
    }
  }
  assert.deepEqual(points(chart('bar',[-Number.MAX_VALUE,Number.MAX_VALUE])).map(p=>p.width),[50,50]);
  assert.equal(points(chart('bar',[Number.MIN_VALUE]))[0].width,100);
  const tiny=points(chart('bar',[1e-20,1]))[0];
  assert.equal(tiny.value,'1e-20');
  assert.ok(tiny.width>0 && tiny.width<1e-15);
});
test('point 51 sets the domain even while its series is collapsed', () => {
  const values=Array(50).fill(1).concat(200,2);
  const p=spec('bar',[10],values), before=chartModel(p,fallback);
  before.series[1].open=false;
  const after=chartModel(p,fallback,before);
  assert.equal(after.series[1].open,false);
  assert.equal(after.series[1].omitted,2);
  assert.equal(after.series[1].points.length,50);
  assert.equal(points(before)[0].width,5);
  assert.deepEqual(points(before),points(after));
});
test('duplicate series and category text have distinct positional keys', () => {
  const m=chart('bar',[1,2],[-1,-2]);
  assert.deepEqual(m.series.map(s=>s.index),[0,1]);
  assert.deepEqual(points(m).map(p=>p.index),[0,1]);
});
test('every registered v1 chart kind selects its own presentation', () => {
  const modes={bar:'bar',metric:'metric',line:'preview',area:'preview',radar:'preview',pie:'preview',scatter:'preview',
    heatmap:'preview',boxplot:'preview',histogram:'preview',graph:'preview',sankey:'preview'};
  for (const [kind,mode] of Object.entries(modes)) {
    const m=chart(kind,[1,2,3]);
    assert.equal(m.mode,mode);
    if (kind!=='bar') assert.ok(m.series.every(s=>s.points.every(p=>!p.draw)));
  }
  assert.match(chart('histogram',[2,2,15]).notice,/样本/);
  const pie=chart('pie',[-3,0,3]);
  assert.equal(points(pie)[0].state,'invalid');
  assert.equal(points(pie)[0].value,'-3');
  assert.equal(pie.fallback,fallback);
  assert.equal(points(chart('metric',[null,0]))[0].state,'missing');
});
test('coordinate tuples, heat grids and five-number summaries retain their dimensions', () => {
  assert.equal(points(chart('scatter',[[4,-2]]))[0].value,'[4, -2]');
  assert.equal(points(chart('scatter',[[null,2]]))[0].state,'invalid');
  assert.equal(points(chart('scatter',[[2,-4,8]]))[0].value,'[2, -4, 8]');
  const heat=chart('heatmap',[[1,0,-7]],[100,0]);
  assert.equal(points(heat)[0].value,'[1, 0, -7]');
  assert.equal(heat.series[1].points[1].value,'0');
  const box=points(chart('boxplot',[[-4,0,2,5,8],[5,4,3,2,1],[1,2]]));
  assert.deepEqual(box.map(p=>p.state),['tuple','invalid','invalid']);
  assert.match(box[1].value,/顺序/);
});
test('directed edges preserve endpoints, isolated nodes and absent versus zero weight', () => {
  for (const kind of ['graph','sankey']) {
    const p={kind,series:[],labels:['甲','乙','孤点'],links:[
      {source:'乙',target:'甲',value:0},{source:'甲',target:'乙'},{source:'甲',target:'乙',value:null},
    ]};
    const [nodes,links]=chartModel(p,fallback).series;
    assert.equal(nodes.points[2].value,'孤点');
    assert.equal(links.points[0].label,'乙 → 甲');
    assert.deepEqual(links.points.map(p=>p.value),['权重 0','未指定权重','权重 缺失']);
    assert.equal(links.points[2].state,'invalid');
    assert.equal(chartModel({...p,nodes:[{name:'节点'}]},fallback).series[0].points[0].value,'节点');
  }
});

function pageFor(block) {
  let definition;
  global.Page = value => { definition=value; };
  delete require.cache[require.resolve('../pages/knowledge/read')];
  require('../pages/knowledge/read');
  delete global.Page;
  const page = Object.create(definition);
  page.pages=[block];
  page.timers=new Map();
  page.playObservers=new Map();
  page.visible=true;
  page.data={blocks:[reader.model(block)]};
  page.setData = function(patch) {
    for (const [path,value] of Object.entries(patch)) {
      const keys = path.match(/\w+/g);
      let parent = this.data;
      for (const key of keys.slice(0,-1)) parent=parent[key];
      parent[keys.at(-1)]=value;
    }
  };
  return page;
}
test('reader events recompute derived values and axis after change/reset while retaining fold', () => {
  const block={id:'lab',type:'interactive',version:1,fallback,props:{
    controls:[{key:'a',kind:'range',value:2}],derived:{b:'a * 2'}, outputs:[{label:'b',expr:'b'}],
    chart:spec('bar',['a < 0 ? unknown : b',-4],[8,0]),
  }};
  const original=structuredClone(block), page=pageFor(block), view=()=>page.data.blocks[0];
  const event={currentTarget:{dataset:{i:0,s:1,c:0}},detail:{value:8}};
  page.toggleChartSeries(event);
  page.change(event);
  assert.equal(view().chart.zero,20);
  assert.equal(points(view().chart)[0].value,'16');
  assert.equal(view().outputs[0],'b：16');
  assert.equal(view().chart.series[1].open,false);
  page.change({...event,detail:{value:''}});
  assert.equal(view().values.a,8);
  page.change({...event,detail:{value:-2}});
  assert.equal(view().chart.mode,'fallback');
  assert.deepEqual(view().chart.series,[]);
  page.reset(event);
  close(view().chart.zero,100/3);
  assert.equal(view().values.a,2);
  assert.equal(view().chart.series[1].open,false);
  assert.deepEqual(block,original);
});
test('joined aggregates recompute, future versions and uncomputable charts use author fallback without stale rows', () => {
  const p={...spec('bar',[999]),aggregate:{operation:'count',groupColumn:0}};
  const model=reader.model({version:1,type:'interactive',fallback,props:{
    table:{columns:['a'],rows:[[1]],join:{columns:['b'],rows:[[1]],leftColumn:0,rightColumn:0}},chart:p,
  }});
  assert.equal(model.kind,'lab');
  assert.deepEqual(model.table.rows,[[1,1]]);
  assert.equal(model.chart.mode,'bar');
  assert.equal(points(model.chart)[0].value,'1');
  assert.equal(reader.model({version:1,type:'interactive',fallback,props:{chart:p}}).chart.mode,'fallback');
  const lab=reader.model({version:1,type:'interactive',fallback,props:{chart:spec('bar',['('])}});
  assert.equal(lab.kind,'lab');
  assert.equal(lab.chart.fallback,fallback);
  assert.equal(chart('future',[1]).mode,'fallback');
  assert.equal(reader.model({version:2,type:'chart',props:p,fallback}).kind,'fallback');
});
test('ordinary rendering leaves the entire source document untouched', () => {
  const block={type:'chart',version:1,props:spec('bar',['.50',null],[-4,2])};
  const original=structuredClone(block);
  const m=reader.model(block);
  m.chart.series[0].open=false;
  assert.deepEqual(block,original);
});

test('leaving a playing experiment pauses it and resets distinguish time from defaults',t=>{
  const doc=require('../../web/docs/knowledge-studio/lessons/electric-work.json');
  const page=pageFor(doc.blocks.find(b=>b.type==='interactive'));
  const view=()=>page.data.blocks[0];
  let observe,detached=false;
  const before=global.wx;
  t.after(()=>{global.wx=before;page.stop(0);});
  global.wx={createIntersectionObserver:()=>({
    relativeToViewport(){return this;},observe(_,callback){observe=callback;},disconnect(){detached=true;},
  })};
  const event=action=>({currentTarget:{dataset:{i:0,c:1,action}},detail:{value:-1}});
  page.change(event());
  page.clockAction(event('play'));
  assert.equal(view().playing,true);
  assert.equal(view().percent,0);
  observe({intersectionRatio:0});
  assert.ok(detached);
  assert.equal(view().playing,false);
  page.clockAction(event('1'));
  assert.equal(view().percent,2);
  page.clockAction(event('start'));
  assert.equal(view().percent,0);
  assert.equal(view().values.q,-1);
  page.reset(event());
  assert.equal(view().percent,100);
  assert.equal(view().values.q,1);
});
