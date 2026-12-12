const assert = require('node:assert/strict');
const test = require('node:test');
const registry = require('../../web/tools/knowledge/core/registry.json');
const reader = require('../pages/knowledge/model');
const runtime = require('../pages/knowledge/vendor/runtime');

test('32 KMD types, nested tabs, a distant target and sorted data stay native',()=>{
  assert.equal(Object.keys(registry).length,32);
  for(const [type, spec] of Object.entries(registry)){
    const row=reader.model({id:type,type,props:spec.defaults,version:1});
    assert.notEqual(row.kind,'fallback',type);
  }
  const target={id:'q',type:'code',version:1,props:{language:'js',source:'console.log(14*3)'}};
  const items=blocks=>[{title:'甲',blocks:[]},{title:'乙',blocks}];
  const rows=runtime.outline([
    ...Array.from({length:509},(_,id)=>({id:'p'+id,type:'markdown',version:1,props:{source:'段落'}})),
    {id:'a',type:'tabs',version:1,props:{items:items([
      {id:'b',type:'collapse',version:1,props:{items:items([target])}},
    ])}}
  ]);
  const groups=Object.create(null);
  assert.equal(rows.length,512);
  assert.equal(runtime.visible(rows[511],groups),false);
  runtime.reveal(rows[511],groups);
  assert.equal(runtime.visible(rows[511],groups),true);
  assert.equal(runtime.runExample(rows[511].block.props.source),'42');
  assert.match(runtime.runExample('while(true){}'),/^运行错误/);
  const table=reader.model({id:'t',type:'data-table',version:1,props:{
    columns:['值'],rows:Array.from({length:85},(_,n)=>[n]),
  }},false,null,{page:3,column:0,direction:-1}).table;
  assert.deepEqual(table.rows.map(r=>r[0]),[9,8,7,6,5,4,3,2,1,0]);
});

test('download binds session, length and share link before handoff',async t=>{
  const files=require('../pages/knowledge/files');
  const api=require('../pages/knowledge/api');
  const identity=require('../utils/identity');
  let token='test-reader',transfer,share,request;
  t.mock.method(identity,'token',()=>token);
  t.mock.method(api,'request',async (path,method,data)=>{
    if(method==='POST'){request=data;return {id:'batch'};}
    return {state:'ready',size:42,name:'离线.html'};
  });
  const old=global.wx;
  t.after(()=>{global.wx=old;});
  global.wx={
    downloadFile(options){transfer=options;return {abort(){}};},
    getFileSystemManager(){return {statSync:()=>({size:42})};},
    showActionSheet(o){o.success({tapIndex:0});},
    shareFileMessage(o){share=o;},
  };
  const page={visible:true,version:9,data:{fileExports:true},setData(){},
    articlePath:s=>'articles/lesson'+s+'?share=qa'};
  await files.start(page,'html');
  assert.equal(request.version,9);
  assert.equal(request.format,'html');
  assert.equal(transfer.header['X-Class-Token'],'test-reader');
  assert.match(transfer.url,/\/exports\/batch\/file\?share=qa$/);
  transfer.success({statusCode:200,tempFilePath:'tmp.html'});
  assert.equal(share.fileName,'离线.html');
  share=null;
  await files.start(page,'pdf');
  token='other-reader';
  transfer.success({statusCode:200,tempFilePath:'tmp.pdf'});
  assert.equal(share,null);
  files.stop(page);
});

test('shared lab readings, time steps and course reset use the same model',()=>{
  const lesson=require('../../web/docs/knowledge-studio/lessons/electric-work.json');
  const b=lesson.blocks.find(b=>b.type==='interactive');
  const token=runtime.encodeLab('sample',1,b,{q:-1,d:4,t:.5});
  const restored=runtime.restoreLab(token,'sample',[b]);
  const lab=reader.model(b,false,null,{},restored.values);
  assert.equal(lab.percent,50);
  assert.match(lab.outputs.join(' '),/-4/);
  assert.equal(runtime.tick(lab.clock,lab.values.t),.52);
  assert.equal(runtime.tick(lab.clock,0,-1),0);
  assert.equal(runtime.tick(lab.clock,.99),1);
  assert.match(reader.model(b,true,null,{},{...restored.values,t:1}).outputs.join(' '),/-8/);
  assert.match(reader.model(b).outputs.join(' '),/6/);
  assert.ok(runtime.restoreLab(token,'sample',[{...b,props:{...b.props,clock:null}}]).error);
});
