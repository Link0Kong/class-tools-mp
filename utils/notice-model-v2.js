/* 班级通知协议 V2 · 网页和小程序共用，变更时同步 utils/notice-model-v2.js。 */
(function (root) {
  'use strict';
  const labels={signup:'活动报名',receipt:'确认回执',form:'填写表单',external:'外部办理'};
  const states={submitted:'已提交',withdrawn:'已撤回',verified:'管理员已核实',self:'本人已完成'};
  const modes={auto:'交给 AI 判断',unknown:'待确认',optional:'自愿参加',required:'全员必办',targeted:'指定成员必办'};
  const rightNames={manage:'管理活动',stats:'查看统计',details:'查看明细',export:'导出'};
  const types={text:'正文',table:'表格',image:'图片',file:'附件',location:'地点',time:'时间',contact:'联系人',link:'链接',task:'任务'};
  const fields={text:'短文',choice:'单选',number:'数字',date:'日期'};
  function uuid(){
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{
      const n=Math.floor(Math.random()*16);
      return (c==='x'?n:(n&3)|8).toString(16);
    });
  }
  function project(r){
    if(r.version!==2) throw Error('通知版本不受支持');
    const g=r.payload;
    if(!g)return r;
    const items=(g.items||[]).slice();
    for(const b of r.blocks||[]){
      if(b.version!==1||!Object.prototype.hasOwnProperty.call(types,b.type)){
        items.push({kind:'text',text:String(b.fallbackText||b.text||'请使用新版网页查看')});
      }
    }
    return Object.assign({},r,{body:'[[CLASS_NOTICE_V1]]'+JSON.stringify(Object.assign({},g,{items:items,
      interactionIds:r.activityIds||[],blocks:r.blocks||[]}))});
  }
  function unsupported(a){
    return a.version!==1||!Object.prototype.hasOwnProperty.call(labels,a.kind)||
      !a.spec||!Array.isArray(a.spec.fields)||a.spec.fields.some(f=>!Object.prototype.hasOwnProperty.call(fields,f.type)||Number(f.version||1)>1);
  }
  function decorate(a,now){
    const s=a.mine||{},closed=now>=a.deadline,live=!!s.status&&s.status!=='withdrawn';
    const unsupportedType=unsupported(a);
    return Object.assign({},a,{unsupported:unsupportedType,
      status:states[s.status]||'未办理',label:labels[a.kind]||'网页办理',
      when:formatDate(a.deadline),mode:a.required?'本人必办':a.requirement==='targeted'?'无需办理':modes[a.requirement]||modes.unknown,
      live:live,closed:closed,enabled:a.canJoin&&!closed&&!a.paused&&now>=Number((a.spec||{}).opens||0)&&!unsupportedType,
      canWithdraw:a.canJoin&&live&&!closed&&!unsupportedType,
      rightsMap:(a.rights||[]).reduce((map,key)=>{map[key]=true;return map;},{})});
  }
  function formatDate(ms){return new Date(Number(ms)+28800000).toISOString().slice(0,16).replace('T',' ');}
  function deadline(s){
    const n=Date.parse(String(s).trim().replace(' ','T')+':00+08:00');
    if(!Number.isFinite(n))throw Error('请填写北京时间，如 2027-01-01 18:00');
    return n;
  }
  function command(op,a,params){
    return Object.assign({op:op,requestId:uuid()},a?{interactionId:a.interactionId,revision:a.revision,
      mineRevision:(a.mine||{}).revision||0}:{},params||{});
  }
  function csv(a,rows){
    const cell=v=>{let s=String(v==null?'':v);
      if(/^\s*[=+@\-＝＋＠－]/.test(s))s="'"+s;
      return '"'+s.replace(/"/g,'""')+'"';};
    const cols=a.spec.fields;
    let matrix=[['座号','姓名','状态','时间','场次'].concat(cols.map(f=>f.label))];
    rows.forEach(r=>{
      const slot=a.spec.slots.find(s=>s.id===r.answer.slot);
      matrix.push([r.seat,r.name,states[r.status],formatDate(r.modified),slot?slot.label:''].concat(cols.map(f=>(r.answer.fields||{})[f.id])));
    });
    return '\ufeff'+matrix.map(row=>row.map(cell).join(',')).join('\r\n');
  }
  const api={labels,states,modes,rightNames,types,fields,uuid,project,unsupported,decorate,formatDate,deadline,command,csv};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.NoticeModel=api;
})(typeof window!=='undefined'?window:null);
