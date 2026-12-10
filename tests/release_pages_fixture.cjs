// This module is copied into the disposable DevTools project only.
const storage = new Map();
const identity = {name:'测试账号',sid:'3260799999',token:'fixture-member',is_admin:true};
let updateReady;
let modalCount = 0, restartCount = 0;
let lastToast = '';
function signalUpdate() { updateReady(); }
function counts() { return {modalCount,restartCount}; }
function signIn() {
  storage.set('zq_class_identity',JSON.stringify({...identity,ts:Date.now()}));
  const members = Array.from({length:10}, (_,i)=>({seat:i+1,name:'验收成员'+(i+1)}));
  const monday = new Date();
  monday.setDate(monday.getDate()-(monday.getDay()+6)%7);
  const term = [monday.getFullYear(),String(monday.getMonth()+1).padStart(2,'0'),String(monday.getDate()).padStart(2,'0')].join('-');
  storage.set('zq_tools_v2_'+identity.sid,JSON.stringify({
    classMembers:members,classMembersAt:Date.now(),selVer:1,
    rosterSel:members.map(member=>member.seat),roster:members.map(member=>member.seat+' '+member.name).join('\n'),
    ttLocal:{t:term,c:[{name:'模拟课程',room:'01104',teacher:'测试教师',day:0,start:1,end:2,weeks:'1-6',parity:'all'}]}
  }));
}
function offline(options) {
  setTimeout(()=>{
    const result={errMsg:'request:fail offline fixture'};
    if (options.fail) options.fail(result);
    if (options.complete) options.complete(result);
  },0);
  return {abort(){},onProgressUpdate(){},offProgressUpdate(){},onHeadersReceived(){}};
}
const overrides = {
  getUpdateManager:()=>({onUpdateReady:cb=>{updateReady=cb;},onUpdateFailed(){},applyUpdate:()=>{restartCount++;}}),
  showToast(options) { lastToast=options.title; return wx.showToast(options); },
  showModal(options) {
    modalCount++;
    const result={confirm:false,cancel:true};
    if (options.success) options.success(result);
    if (options.complete) options.complete(result);
  },
  getStorageSync:key=>storage.get(key) || '', setStorageSync:(key,value)=>storage.set(key,value),
  removeStorageSync:key=>storage.delete(key), clearStorageSync:()=>storage.clear(),
  getStorageInfoSync:()=>({keys:[...storage.keys()],currentSize:0,limitSize:10240}),
  request:offline,uploadFile:offline,downloadFile:offline,connectSocket:offline,
  requestSubscribeMessage:offline,login:offline,cloud:null
};
const api=new Proxy({}, {get(_,key) {
  if (Object.prototype.hasOwnProperty.call(overrides,key)) return overrides[key];
  return wx[key];
}});
module.exports={api,signIn,signalUpdate,counts,toast:()=>lastToast};
