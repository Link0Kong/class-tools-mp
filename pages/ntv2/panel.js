const core = require('../../utils/cloud-core');
const identity = require('../../utils/identity');
const M = require('../../utils/notice-model-v2');
const options = map => Object.keys(map).map(key => ({ key, label: map[key] }));
const message = title => wx.showToast({title, icon:'none'});
const confirm = content => new Promise(resolve => wx.showModal({title:'通知与活动',content,success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
const keys = Object.keys(M.rightNames);
const url = id => 'https://tool.furina.fun/?ntv2=' + encodeURIComponent(id);
Page({
 data:{
   screen:'list', selected:'', notices:[], actions:[], draft:{}, admin:false, busy:false, error:'',
   types:options(M.types), kinds:options(Object.assign({'':'仅发布正文'},M.labels)),
   modes:options(M.modes), rights:options(M.rightNames), fields:options(M.fields)
 },
 onLoad(q){
   this.owner=identity.revision();
   this.entry=q.gid?'auto_'+decodeURIComponent(q.gid):'';
 },
 onShow(){
   if(!this.valid())return;
   if(this.data.screen!=='edit')this.perform(()=>this.reload(this.entry));
 },
 onHide(){
   if(this.data.screen==='results')this.setData({rows:[],counts:'',screen:'action'});
 },
 valid(){
   if(this.owner===identity.revision()&&core.currentSid())return true;
   this.setData({notices:[],actions:[],rows:[],draft:{},active:null,card:null,screen:'list',error:'登录已变化，请返回重试'});
   this.all=null;return false;
 },
 async perform(fn){
   if(this.data.busy||!this.valid())return;
   this.setData({busy:true,error:''});
   try{await fn();}catch(e){this.setData({error:e.message||'请检查网络后重试'});}
   finally{this.setData({busy:false});}
 },
 async rpc(op,a,p){
   if(!this.valid())throw Error('登录已变化');
   const r=await core.rpcCall('rpc/notice_v2',{p:M.command(op,a,p)},{timeout:20000});
   if(!this.valid())throw Error('登录已变化');
   if(!r.ok||!r.data||!r.data.ok)throw Error((r.data||{}).reason||'服务暂不可用，请刷新重试');
   return r.data;
 },
 async reload(id){
   const d=await this.rpc('list');
   this.entry='';
   this.all=d.actions.map(a=>M.decorate(a,d.now));
   this.aliases=d.aliases;
   this.setData({admin:d.admin,notices:d.notices.reverse().map(n=>({
     id:n.id,title:n.title,summary:(n.payload||{}).summary||n.body,hidden:n.hidden,audience:n.audience,
     revision:n.revision,blocks:n.blocks,manual:n.id.indexOf('auto_v2_')===0
   }))});
   const current=id||this.data.selected;
   const action=this.all.find(a=>a.interactionId===current);
   this.selectCard(action?action.noticeId:current);
   if(action)this.view(action);
 },
 selectCard(id){
   const actions=(this.all||[]).filter(a=>!id||a.noticeId===id||this.aliases.some(x=>x.old===id&&x.id===a.interactionId));
   const card=this.data.notices.find(n=>n.id===id)||null;
   this.setData({screen:'list',actions,selected:id||'',card,active:null,rows:[],draft:{}});
 },
 view(a){
   const mine=(a.mine||{}).answer||{}, spec=a.spec||{};
   const questions=a.unsupported?[]:spec.fields.map(f=>Object.assign({},f,{value:(mine.fields||{})[f.id]||''}));
   const slots=a.unsupported?[]:spec.slots.map(s=>Object.assign({},s,{remaining:s.limit-(a.counts||{})[s.id]}));
   this.setData({screen:'action',active:a,questions,slots,slot:mine.slot||'',web:url(a.interactionId),rows:[],draft:{}});
 },
 input(e){
   const d=e.currentTarget.dataset;
   const v=d.options?this.data[d.options][Number(e.detail.value)].key:e.detail.value;
   this.setData({[d.path]:v});
 },
 copy(e){const s=e.currentTarget.dataset.url;if(/^https:\/\//.test(s))wx.setClipboardData({data:s});},
 edit(op){
   const n=this.data.card||{},a=this.data.active||{},s=op==='configure'?a.spec:{};
   if(op==='editNotice'&&n.blocks.some(b=>b.version!==1||!M.types[b.type]))throw Error('请在新版网页编辑，其他内容已保留');
   const draft={title:n.title||'',summary:n.summary||'',audience:n.audience||'all',blocks:op==='editNotice'?n.blocks:[],
     occurrence:s.occurrence||'',kind:op==='configure'?a.kind:op==='attach'?'receipt':'',actionTitle:a.title||'',deadline:a.deadline?M.formatDate(a.deadline):'',
     opens:s.opens?M.formatDate(s.opens):'',url:s.url||'',slots:s.slots||[],
     fields:(s.fields||[]).map(f=>Object.assign({},f,{choices:(f.options||[]).join('|')})),
     grants:(a.grants||[]).map(g=>({seat:g.seat,rights:keys.map(k=>g.rights.includes(k))})),
     mode:(a.ai||{}).mode||'auto',target:(a.ai||{}).target||''};
   this.setData({screen:'edit',op,draft});
 },
 row(e){
   const {key,i}=e.currentTarget.dataset,list=this.data.draft[key].slice(),id=M.uuid();
   if(i!=null)list.splice(Number(i),1);
   else list.push({fields:{id,label:'',type:'text',required:false,choices:''},slots:{id,label:'',limit:1},
     grants:{seat:'',rights:[false,false,false,false]},blocks:{id,version:1,type:'text',text:'',url:''}}[key]);
   this.setData({['draft.'+key]:list});
 },
 payload(){
   const {op,draft:d,card:n,active:a}=this.data,p={};
   if(op==='publish'||op==='editNotice'){
     Object.assign(p,{title:d.title,audience:d.audience,summary:d.summary,blocks:d.blocks});
     if(op==='editNotice')Object.assign(p,{noticeId:n.id,revision:n.revision});
   }
   if(op==='attach'){p.noticeId=n.id;if(!d.kind)throw Error('请选择交互类型');}
   if(op==='grant')p.grants=d.grants.map(g=>({seat:g.seat,rights:keys.filter((_,i)=>g.rights[i])}));
   if(op==='correct')p.requirement={mode:d.mode,target:d.target};
   if(op==='relink')p.target=d.target;
   if(d.kind)Object.assign(p,{kind:d.kind,deadline:M.deadline(d.deadline),actionTitle:d.actionTitle,
     spec:Object.assign({},op==='configure'?a.spec:{occurrence:d.occurrence},{opens:d.opens?M.deadline(d.opens):0,url:d.url,
       slots:d.kind==='signup'?d.slots.map(x=>Object.assign({},x,{limit:Number(x.limit)})):[],
       fields:['signup','form','receipt'].includes(d.kind)?d.fields.map(x=>{
         const f=Object.assign({},x,{options:x.type==='choice'?x.choices.split('|').filter(Boolean):[]});
         delete f.choices;return f;
       }):[]})});
   return p;
 },
 tap(e){
   const {cmd,id}=e.currentTarget.dataset;
   return this.perform(async()=>{
     const {active:a,screen,card,op}=this.data;
     if(cmd==='back'){
       if(screen==='edit'||screen==='results')return a?this.view(a):this.selectCard(this.data.selected);
       return this.selectCard(screen==='list'?'':this.data.selected);
     }
     if(cmd==='refresh')return this.reload(a&&a.interactionId);
     if(cmd==='notice')return this.selectCard(id);
     if(cmd==='view')return this.view(this.all.find(x=>x.interactionId===id));
     if(['publish','attach','editNotice','configure','grant','correct','relink'].includes(cmd))return this.edit(cmd);
     if(['export','stats','details'].includes(cmd)){
       const r=await this.rpc(cmd,a);
       if(cmd==='export')return this.exportResults(M.csv(a,r.rows));
       const rows=(r.rows||[]).map(x=>Object.assign({},x,{state:M.states[x.status],when:M.formatDate(x.modified),
         response:[(a.spec.slots.find(s=>s.id===x.answer.slot)||{}).label].concat(a.spec.fields.map(f=>f.label+'　'+((x.answer.fields||{})[f.id]||''))).filter(Boolean).join('\n')}));
       return this.setData({screen:'results',rows,counts:Object.keys(r.counts).map(k=>M.states[k]+' '+r.counts[k]).join('　')||'暂无提交'});
     }
     if(['verify','withdraw','hide','pause','save'].includes(cmd)&&!await confirm('确认保存这次变更？'))return;
     let p={};
     if(cmd==='save')p=this.payload();
     if(cmd==='submit'){
       const fields={};this.data.questions.forEach(q=>{fields[q.id]=q.value;});
       p={answer:{slot:this.data.slot,fields}};
     }
     if(cmd==='verify')p={submissionId:id,mineRevision:this.data.rows.find(r=>r.id===id).revision};
     if(cmd==='hide')p={noticeId:card.id,hidden:!card.hidden};
     if(cmd==='pause')p={paused:!a.paused};
     const r=await this.rpc(cmd==='save'?op:cmd,a,p);
     await this.reload(r.interactionId||(a&&a.interactionId)||r.noticeId);
     message('已保存');
   });
 },
 exportResults(csv){
   const fs=wx.getFileSystemManager(),filePath=wx.env.USER_DATA_PATH+'/通知结果-'+Date.now()+'.csv';
   const clear=()=>fs.unlink({filePath,fail:()=>{}});
   if(!wx.shareFileMessage)throw Error('当前微信暂不支持文件导出，请使用新版网页');
   fs.writeFile({filePath,data:csv,encoding:'utf8',fail:()=>message('无法写入文件'),success:()=>{
     if(!this.valid())return clear();
     wx.shareFileMessage({filePath,complete:clear,fail:()=>message('未导出文件')});
   }});
 }
});
