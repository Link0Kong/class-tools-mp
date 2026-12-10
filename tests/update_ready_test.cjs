const assert = require('node:assert/strict');
const test = require('node:test');

test('download is passive; restart requires an explicit confirmation from the visible page', () => {
  let notifyReady, notifyFailed, modal, restarts=0, registers=0, me;
  global.wx={
    getUpdateManager:()=>{registers++;return {
      onUpdateReady:fn=>{notifyReady=fn;},onUpdateFailed:fn=>{notifyFailed=fn;},applyUpdate:()=>{restarts++;}
    };},
    showModal:options=>{modal=options;},
    getStorageSync:()=>''
  };
  global.Page=page=>{me=page;};
  require('../pages/me/me');
  const version=require('../utils/version');
  version.watchUpdates();
  version.watchUpdates();
  assert.equal(registers,1);
  const off=version.onReadyChange(ready=>{me.data.updateReady=ready;});
  let top=me;
  global.getCurrentPages=()=>[top];
  assert.equal(version.applyReadyUpdate(),false);
  notifyReady();
  assert.equal(modal,undefined);
  assert.equal(restarts,0);
  me.confirmUpdate();
  const prompt=modal;
  me.confirmUpdate();
  assert.equal(modal,prompt);
  modal.success({confirm:false}); modal.complete();
  assert.equal(restarts,0);
  me.confirmUpdate();
  top={};
  modal.success({confirm:true}); modal.complete();
  assert.equal(restarts,0);
  top=me;
  me.confirmUpdate();
  modal.success({confirm:true}); modal.complete();
  assert.equal(restarts,1);
  notifyFailed();
  assert.equal(me.data.updateReady,false);
  off();
  notifyReady();
  assert.equal(me.data.updateReady,false);
});
