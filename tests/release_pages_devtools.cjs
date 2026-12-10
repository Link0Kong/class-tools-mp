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
    'App({ signInFixture: require("./fixture.js").signIn, signalUpdateFixture: require("./fixture.js").signalUpdate, updateStatsFixture: require("./fixture.js").counts,');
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
    const routes=new Set(['pages/hw/hw','pages/draw/draw',...allPages(manifest).slice(1)]);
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
        assert.ok((await page.data('rows')).length,'Draw result');
      }
      if (route==='pages/hw/hw') await exerciseEditor(app,page);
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
