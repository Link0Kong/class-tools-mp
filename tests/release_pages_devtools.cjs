// Exercise the registered routes in DevTools with in-memory identity, storage and network.
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const automator = require('miniprogram-automator');
const {allPages} = require('./_app_pages');

const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-release-pages-'));
const manifest = require('../app.json');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sdk = process.argv[2] || '3.17.4';
const shots = process.argv[3];

async function until(read, expected, label) {
  for (let i=0; i<40; i++) {
    const value=await read();
    if (expected(value)) return value;
    await pause(100);
  }
  throw Error('Timed out: '+label);
}

function copyRuntime(relative) {
  if (relative === 'utils/cloud-config.js') return;
  const source = path.join(root, relative), target = path.join(temp, relative);
  if (fs.statSync(source).isDirectory()) {
    fs.mkdirSync(target, {recursive:true});
    for (const child of fs.readdirSync(source)) copyRuntime(relative + '/' + child);
    return;
  }
  if (!relative.endsWith('.js')) { fs.copyFileSync(source, target); return; }
  let code = fs.readFileSync(source, 'utf8');
  if (relative === 'app.js') code = code.replace('App({',
    'App({ signInFixture: require("./fixture.js").signIn, signalUpdateFixture: require("./fixture.js").signalUpdate, updateStatsFixture: require("./fixture.js").counts, toastFixture: require("./fixture.js").toast,');
  if (/\bwx\b/.test(code)) {
    let fixture = path.relative(path.dirname(target), path.join(temp, 'fixture.js')).replaceAll('\\','/');
    if (!fixture.startsWith('.')) fixture = './' + fixture;
    code = 'var wx = require(' + JSON.stringify(fixture) + ').api;\n' + code;
  }
  fs.writeFileSync(target, code);
}

function makeProject() {
  for (const item of ['components','pages','images','styles','utils','i18n','app.js','app.json',
    'app.wxss','theme.json','sitemap.json']) copyRuntime(item);
  fs.writeFileSync(path.join(temp,'utils/cloud-config.js'), 'module.exports={enabled:false};');
  fs.copyFileSync(path.join(__dirname,'release_pages_fixture.cjs'),path.join(temp,'fixture.js'));
  const config = require('../project.config.json');
  fs.writeFileSync(path.join(temp, 'project.config.json'), JSON.stringify({
    appid:config.appid, projectname:'classtools-isolated-release-pages', compileType:'miniprogram',
    libVersion:sdk, setting:{urlCheck:true,es6:true,minified:false}, condition:{}
  }));
}

async function cli(action, port) {
  const script = {
    auto:'& $env:CT_QA_CLI auto --project $env:CT_QA_PROJECT --auto-port $env:CT_QA_PORT --trust-project --lang en',
    close:'& $env:CT_QA_CLI close --project $env:CT_QA_PROJECT --lang en'
  };
  await promisify(execFile)('powershell.exe',['-NoProfile','-Command',script[action]+'; exit $LASTEXITCODE'],{
    timeout:60000,windowsHide:true,env:{...process.env,CT_QA_PROJECT:temp,CT_QA_PORT:String(port),
      CT_QA_CLI:process.env.WX_DEVTOOLS_CLI || path.join(process.env['ProgramFiles(x86)'],'Tencent','微信web开发者工具','cli.bat')}
  });
}

async function exerciseEditor(app,page) {
  await page.waitFor('#homeworkAdd');
  const segmented=await page.$('#homeworkTabs');
  const items=await segmented.$$('.seg__it');
  const done=items[1];
  await done.tap();
  await until(()=>page.data('tab'),value=>value==='done','selected homework tab');
  assert.match(await done.attribute('aria-label'),/已选中/);
  await (await page.$('#homeworkAdd')).tap();
  await page.waitFor(150);
  const subject=await page.$('#homeworkSubject');
  await subject.input('模拟器验收');
  await until(()=>page.data('form.subject'),value=>value==='模拟器验收','typed homework subject');
  const before=await app.evaluate(()=>getApp().updateStatsFixture());
  await app.evaluate(()=>getApp().signalUpdateFixture());
  assert.deepEqual(await app.evaluate(()=>getApp().updateStatsFixture()),before);
  assert.equal(await page.data('form.subject'),'模拟器验收');
  if (shots) await app.screenshot({path:path.join(shots,'wechat-homework-editor.png')});
  const sheet=await page.$('#homeworkEditor');
  await (await sheet.$('.bs__close')).tap();
  await page.waitFor(150);
  assert.equal(await page.data('sheet'),false);
  const me=await app.switchTab('/pages/me/me');
  await me.waitFor(300);
  const button=await me.$('#readyUpdate');
  assert.ok(button,'Update button');
  await app.callWxMethod('pageScrollTo',{selector:'#readyUpdate',duration:0});
  await me.waitFor(250);
  await button.tap();
  const after=await until(()=>app.evaluate(()=>getApp().updateStatsFixture()),
    value=>value.modalCount>before.modalCount,'update confirmation');
  assert.equal(after.modalCount,before.modalCount+1);
  assert.equal(after.restartCount,0);
  console.log('PASS selected state, draft retained on update, sheet close and deferred restart');
}

async function tap(page,selector) {
  await page.waitFor(selector);
  await (await page.$(selector)).tap();
}

async function exerciseGroups(page,drawSeats) {
  await until(()=>page.data('prevN'),n=>n===drawSeats.length,'previous draw available');
  await (await page.$('.stepper__input')).input('4');
  await tap(page,'#groupRun');
  const groups=await until(()=>page.data('groups'),list=>list.length===4,'four groups');
  const seats=groups.flatMap(group=>group.members.map(member=>member.n));
  assert.deepEqual(seats.slice().sort((a,b)=>a-b),drawSeats.slice().sort((a,b)=>a-b));
  assert.deepEqual(groups.map(group=>group.size).sort(),[2,2,3,3]);
  console.log('PASS draw -> grouping: 10 unique seats, 4 groups of 3/3/2/2');
}

async function exerciseRoll(app,page) {
  await tap(page,'#rollUseDraw');
  await until(()=>page.data('sum'),sum=>sum.un===10,'ten unmarked attendees');
  await tap(page,'.rbtn-in');
  await until(()=>page.data('sum'),sum=>sum.inN===1,'mark present');
  await tap(page,'.rbtn-ab');
  await until(()=>page.data('sum'),sum=>sum.abN===1,'mark excused');
  const returning=await app.reLaunch('/pages/roll/roll');
  const counts=await until(()=>returning.data('sum'),sum=>sum && sum.inN===1 && sum.abN===1,'reopened attendance');
  assert.deepEqual(counts,{inN:1,abN:1,un:8});
  await tap(returning,'.rbtn-in.on');
  await until(()=>returning.data('sum'),sum=>sum.inN===0 && sum.abN===1 && sum.un===9,'undo present');
  console.log('PASS attendance: 10 seats -> 1 present / 1 excused / 8 unmarked, reopened and unmarked');
}

async function exerciseTasks(app,page) {
  const title='离线验收任务';
  await page.waitFor('.tk-quick-in');
  await (await page.$('.tk-quick-in')).input(title);
  await until(()=>page.data('quickTitle'),value=>value===title,'typed task');
  await tap(page,'.tk-quick-plus');
  const saved=await until(()=>page.data('tasks'),rows=>rows.some(item=>item.title===title),'offline local task');
  const id=saved.find(item=>item.title===title).id;
  await tap(page,'.tk-check');
  await until(()=>page.data('doneTasks'),rows=>rows.some(item=>item.id===id && item.done),'mark task complete');
  const returning=await app.reLaunch('/pages/task/task');
  await until(()=>returning.data('doneTasks'),rows=>rows && rows.some(item=>item.id===id && item.done),'reopened completed task');
  if (!await returning.data('doneOpen')) await tap(returning,'.tk-done-hd');
  await tap(returning,'.tk-check');
  await until(()=>returning.data('tasks'),rows=>rows.some(item=>item.id===id && !item.done),'reopened task marked incomplete');
  console.log('PASS task: offline add, complete, page re-open with same ID, restore to pending');
}

async function exerciseFitness(app,page) {
  await page.waitFor('.ft-input');
  async function setField(index,value) {
    const inputs=await page.$$('.ft-input');
    await inputs[index].input(value);
  }
  await setField(0,'170');
  await until(()=>page.data('form.h'),value=>value==='170','height captured');
  await setField(1,'65');
  await until(()=>page.data('res'),res=>res && res.total===15 && res.rows[0].s===100,'normal BMI contribution');
  await tap(page,'#fitnessSave');
  await until(()=>page.data('hist'),rows=>rows.length===1 && rows[0].total===15,'fitness history');
  await setField(1,'90');
  await until(()=>page.data('res'),res=>res && res.total===9 && res.rows[0].s===60,'recalculated BMI');
  const returning=await app.reLaunch('/pages/ft/ft');
  await until(()=>returning.data('form.w'),value=>value==='90','reopened fitness draft');
  await tap(returning,'.ft-hist-act');
  await until(()=>returning.data('res'),res=>res && res.total===15,'restored fitness record');
  assert.equal(await returning.data('form.w'),'65');
  console.log('PASS fitness: BMI weighted 15 -> 9, reopened draft and restored saved 15');
}

async function exerciseFeedback(app,page) {
  const toast=()=>app.evaluate(()=>getApp().toastFixture());
  await tap(page,'#feedbackSubmit');
  await until(toast,msg=>msg==='写点反馈内容','empty feedback prompt');
  const message='离线验收反馈';
  await (await page.$('textarea')).input(message);
  await until(()=>page.data('text'),text=>text===message,'feedback body');
  await tap(page,'#feedbackSubmit');
  await until(toast,msg=>msg==='暂时无法连接云端，请稍后重试','offline feedback prompt');
  assert.equal(await page.data('text'),message);
  assert.deepEqual(await page.data('list'),[]);
  console.log('PASS feedback: empty validation, offline retry feedback, typed text retained');
}

async function exerciseTimetable(page) {
  await until(()=>page.data('mine'),value=>value===true,'personal timetable');
  if (await page.data('view')!=='week') await tap(page,'.seg');
  await tap(page,'.crs');
  const detail=await until(()=>page.data('detail'),value=>value && value.name==='模拟课程','timetable detail');
  assert.equal(await page.data('showDetail'),true);
  assert.equal(detail.room,'01104');
  assert.equal(detail.teacher,'测试教师');
  assert.match(detail.time,/周一 第1-2节/);
  console.log('PASS offline timetable: personal course -> detail, room, teacher and period');
}

async function exerciseMap(page) {
  await page.waitFor('.msearch');
  async function select(query) {
    await (await page.$('.msearch')).input(query);
    await until(()=>page.data('results'),rows=>rows.some(row=>row.title.includes(query)),'map result '+query);
    await tap(page,'.suggestion');
  }
  await select('图书馆');
  await until(()=>page.data('sel'),value=>value && value.name==='图书馆','selected library');
  assert.match(await page.data('routeMeta'),/米/);
  await select('01104');
  await until(()=>page.data('floorOpen'),value=>value===true,'selected indoor room');
  assert.equal(await page.data('sel.name'),'自强楼');
  assert.equal(await page.data('floor'),1);
  assert.match(await page.data('roomInfo'),/01104/);
  console.log('PASS map: library walking route, room 01104 -> teaching building floor 1');
}

async function run() {
  let app, port;
  try {
    makeProject();
    if (shots) fs.mkdirSync(shots,{recursive:true});
    const socket = net.createServer();
    await new Promise(resolve => socket.listen(0,'127.0.0.1',resolve));
    port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    await cli('auto',port);
    for (let i=0; i<30 && !app; i++) {
      try { app=await automator.connect({wsEndpoint:'ws://127.0.0.1:'+port}); }
      catch { await pause(500); }
    }
    assert.ok(app,'DevTools connection');
    const errors=[];
    app.on('exception',error=>errors.push(String(error.message || error)));
    let info, startupError;
    for (let attempt=0; attempt<3 && !info; attempt++) {
      try {info=await app.callWxMethod('getSystemInfo');}
      catch(error){startupError=error; await pause(1000);}
    }
    if(!info) throw startupError;
    console.log('DevTools actual SDK',info.SDKVersion);
    const first=await app.currentPage();
    assert.equal(first.path,manifest.pages[0]);
    assert.ok(await first.$('input'),'Identity form');
    console.log('PASS',first.path,'identity form');
    await app.evaluate(()=>{getApp().signInFixture();});
    const routes=new Set(['pages/hw/hw','pages/draw/draw','pages/group/group','pages/roll/roll','pages/task/task',
      'pages/ft/ft','pages/fb/fb',...allPages(manifest).slice(1)]);
    let drawSeats;
    for (const route of routes) {
      const page=await app.reLaunch('/'+route);
      await page.waitFor(200);
      assert.equal((await app.currentPage()).path,route);
      const rootView=await page.$('view');
      assert.ok(rootView,'Missing rendered view '+route);
      if (route==='pages/draw/draw') {
        await page.waitFor('#drawRun');
        await (await page.$('#drawRun')).tap();
        await page.waitFor(500);
        drawSeats=(await page.data('rows')).map(row=>row.n);
        assert.equal(drawSeats.length,10);
        assert.equal(new Set(drawSeats).size,10);
      }
      if (route==='pages/hw/hw') await exerciseEditor(app,page);
      if (route==='pages/group/group') await exerciseGroups(page,drawSeats);
      if (route==='pages/roll/roll') await exerciseRoll(app,page);
      if (route==='pages/task/task') await exerciseTasks(app,page);
      if (route==='pages/ft/ft') await exerciseFitness(app,page);
      if (route==='pages/fb/fb') await exerciseFeedback(app,page);
      if (route==='pages/tt/tt') await exerciseTimetable(page);
      if (route==='pages/map/map') await exerciseMap(page);
      console.log('PASS',route);
    }
    assert.deepEqual(errors,[]);
  } finally {
    if (app) app.disconnect();
    if (port) await cli('close',port).catch(()=>{});
    const location=path.resolve(temp);
    assert.equal(path.dirname(location),path.resolve(os.tmpdir()));
    assert.match(path.basename(location),/^ct-release-pages-[a-zA-Z0-9]+$/);
    fs.rmSync(location,{recursive:true,force:true,maxRetries:5,retryDelay:300});
    assert.equal(fs.existsSync(location),false);
  }
}
run().then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
