'use strict';
const assert=require('node:assert/strict');
const Module=require('node:module');
const model=require('../utils/notice-model-v2');
let page,session=1;
const original=Module._load;
const calls=[];
const action={version:1,kind:'form',interactionId:'a',noticeId:'auto_1',revision:3,deadline:2000000000000,
  spec:{slots:[],fields:[{id:'f',type:'choice',label:'是否参加',required:true,options:['是','否']}]},
  canJoin:true,rights:['manage','stats'],mine:null};
const stub={
 currentSid:()=> '9999000002',
 async rpcCall(path,{p}){
   assert.equal(path,'rpc/notice_v2');calls.push(p);
   if(p.op==='submit')action.mine={answer:p.answer,revision:1,status:'submitted'};
   return {ok:true,data:{ok:true,version:2,notices:[{id:'auto_1',blocks:[],title:'活动'}],actions:[action],
     aliases:[],admin:false,now:1800000000000}};
 }
};
Module._load=(id,...rest)=>id.endsWith('/cloud-core')?stub:id.endsWith('/identity')?{revision:()=>session}:original(id,...rest);
global.Page=p=>{page=Object.assign(p,{setData(d){Object.assign(this.data,d);}});};
global.wx={showToast(){},showModal(o){o.success({confirm:true});}};
require('../pages/ntv2/panel');
Module._load=original;
const tap=(cmd,id)=>page.tap({currentTarget:{dataset:{cmd,id}}});
(async()=>{
  page.onLoad({gid:'1'});await page.reload('auto_1');await tap('view','a');
  assert.equal(page.data.active.rightsMap.manage,true);
  assert.equal(page.data.active.rightsMap.details,undefined);
  page.data.questions[0].value='否';
  await tap('submit');
  assert.equal(calls.find(x=>x.op==='submit').answer.fields.f,'否');
  assert.equal(page.data.active.live,true);
  await tap('configure');
  page.data.draft.actionTitle='更改活动';
  assert.equal(page.payload().spec.fields[0].id,'f');
  assert.equal(model.decorate({...action,spec:{fields:[{type:'future'}]}},1).enabled,false);
  const projected=model.project({version:2,payload:{id:'g',items:[{kind:'text',text:'可读'}]},blocks:[{type:'later',fallbackText:'降级'}]});
  assert.match(projected.body,/降级/);assert.match(projected.body,/可读/);
  assert.equal(model.deadline('2027-01-01 08:00'),Date.UTC(2027,0,1));
  assert.match(model.csv(action,[{name:'=SUM(1)',seat:1,status:'submitted',modified:1,answer:{fields:{}}}]),/"'=SUM/);
  session++;page.onShow();assert.equal(page.data.active,null);assert.equal(page.data.actions.length,0);
  console.log('notice-v2 MP OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
