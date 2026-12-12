// 用生产教务分包和隔离的班级身份、RPC 验证原生控件的交互。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const automator = require('miniprogram-automator');
const root = path.resolve(__dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const points = [{label:'周一',value:1},{label:'周二',value:1},{label:'周三',value:0}];
const report = {version:1, fetchedAt:'2026-12-11T08:00:00Z',
  agenda:[{sectionId:'exams',when:'2026-12-13 09:00',title:'合成考试',detail:'考试 · A馆'}],
  sections:[
    {id:'timetable',title:'个人课表',state:'partial',note:'仅显示已读取的记录',summary:'',bars:[],total:5,
      items:[{title:'测试甲课',detail:'A教室',term:'秋',weekday:1},{title:'测试乙课',detail:'B教室',term:'秋',weekday:2}],
      views:['','秋'].map(term=>({term,metrics:[{label:'排课条目',value:'2'}],charts:[{title:'按星期统计排课条目',unit:'条',max:1,points}]}))},
    {id:'exams',title:'考试安排',state:'ready',summary:'',note:'',items:[{title:'合成考试',detail:'A馆',fields:[{label:"座位",value:"12"}]}],bars:[]},
    {id:'social',title:'社会考试',state:'empty',summary:'',note:'学校当前没有返回记录',items:[],bars:[]}
  ]};

async function run() {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-jw-mp-'));
  let app, port, step = '启动';
  const cli = (action) => exec('powershell.exe', ['-NoProfile','-Command',action === 'close'
    ? '& $env:CT_JW_CLI close --project $env:CT_JW_PROJECT --lang en; exit $LASTEXITCODE'
    : '& $env:CT_JW_CLI auto --project $env:CT_JW_PROJECT --auto-port $env:CT_JW_PORT --trust-project --lang en; exit $LASTEXITCODE'],
    {env:{...process.env,CT_JW_PROJECT:project,CT_JW_PORT:String(port),
      CT_JW_CLI:process.env.WX_DEVTOOLS_CLI || path.join(process.env['ProgramFiles(x86)'],'Tencent','微信web开发者工具','cli.bat')},
      windowsHide:true,timeout:action==='auto'?120000:30000});
  try {
    const bundle = require('../app.json').subPackages.find(p => p.root === 'pages/jw');
    assert.ok(bundle);
    fs.cpSync(path.join(root,bundle.root),path.join(project,bundle.root),{recursive:true});
    for (const d of ['utils','home']) fs.mkdirSync(path.join(project,d));
    const write = (file, value) => fs.writeFileSync(path.join(project,file),value);
    fs.mkdirSync(path.join(project,'pages','tt'));
    write('app.json', JSON.stringify({pages:['home/home','pages/tt/tt'],subPackages:[bundle]}));
    write('app.js','App({})');
    fs.copyFileSync(path.join(root,'app.wxss'),path.join(project,'app.wxss'));
    write('home/home.js','Page({})'); write('home/home.wxml','<view>合成校方</view>');
    write('pages/tt/tt.js','Page({back(){wx.navigateBack()}})');
    write('pages/tt/tt.wxml','<button class="return" bindtap="back">返回教务</button>');
    for (const pagePath of ['home/home','pages/tt/tt']) {
      write(pagePath+'.json','{}');
      write(pagePath+'.wxss','');
    }
    write('utils/identity.js','module.exports={has:()=>true, revision:()=>1, onSessionChange:()=>()=>{}}');
    write('utils/cloud-core.js',`const report=${JSON.stringify(report)};
      exports.rpcCall=async(path,body)=>{
        if(path==="rpc/jw_query_start_selected" && body.p_sections.join()==="rooms" && body.p_first===1 && body.p_last===2)
          return {ok:true,data:{ok:true,job_id:"rooms"}};
        if(path==="rpc/jw_query_status" && body.p_id==="rooms")
          return {ok:true,data:{ok:true,status:"done",result:{...report,sections:[{id:"rooms",title:"空教室",state:"ready",
            items:[{title:"A101",fields:[{label:"教学楼",value:"一教"}]}]}]}}};
        if(path==="rpc/jw_query_start_selected" && body.p_sections.join()==="exams")return {ok:true,data:{ok:true,job_id:"pick"}};
        if(path==="rpc/jw_query_status" && body.p_id==="pick")return {ok:true,data:{ok:true,status:"done",result:{...report,sections:[report.sections[1]]}}};
        if(path==="rpc/jw_query_start" && body.p_pwd==="synthetic")return {ok:true,data:{ok:true,job_id:"sample"}};
        if(path==="rpc/jw_query_status" && body.p_id==="sample")return {ok:true,data:{ok:true,status:"done",result:report}};
        throw Error("Unexpected test request");
      }`);
    write('project.config.json',JSON.stringify({appid:require('../project.config.json').appid,projectname:'classtools-jw-fixture',
      compileType:'miniprogram',libVersion:'3.17.4',setting:{es6:true,minified:false,urlCheck:true}}));
    const server = net.createServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    port = server.address().port;
    await new Promise(resolve=>server.close(resolve));
    await cli('auto');
    for (let i=0;i<20 && !app;i++) {
      try { app=await automator.connect({wsEndpoint:'ws://127.0.0.1:'+port}); }
      catch (e) { if (i===19) throw e; await pause(250); }
    }
    await app.callWxMethod('getSystemInfo');
    const errors = [];
    app.on('exception',err=>errors.push(String(err.message || err)));
    for (let i=0;i<30;i++) {
      if (await app.evaluate(()=>getCurrentPages().length > 0)) break;
      await pause(200);
    }
    await pause(800);
    let page;
    for (let i=0;i<3;i++) {
      try { page=await app.reLaunch('/pages/jw/jw'); break; }
      catch (e) {
        if (i===2 || !/rawPath|getPageMetaByWebviewId/.test(e.message)) throw e;
        await pause(600);
      }
    }
    await page.waitFor('input');
    console.log('PASS 教务原生分包入口');
    step = '提交合成查询';
    await (await page.$('input')).input('synthetic');
    await (await page.$('button.action')).tap();
    await page.waitFor('.catalog button');
    assert.equal((await page.$$('.catalog button')).length,3);
    assert.equal(await page.data('pwd'),'');
    step = '打开近期安排';
    await (await page.$('.event')).tap();
    await page.waitFor('.record');
    assert.equal(await page.data('title'),'考试安排');
    await (await page.$('.back')).tap();
    await page.waitFor('.catalog button');
    step = '打开课表';
    await (await page.$('.catalog button')).tap();
    await page.waitFor('.band progress');
    assert.equal((await page.$$('.band progress')).length,3);
    assert.equal((await page.data('charts'))[0].points[2].percent,0);
    const pickers = await page.$$('picker');
    assert.equal(pickers.length,2);
    step = '选择学期和星期';
    await app.evaluate(()=>{
      const current = getCurrentPages().slice(-1)[0];
      current.chooseTerm({detail:{value:'1'}});
      current.chooseDay({detail:{value:'2'}});
    });
    await page.waitFor(150);
    assert.equal((await page.data('rows'))[0].title,'测试乙课');
    assert.match(await page.data('count'),/周二 1 条/);
    step = '查看空栏目';
    await (await page.$('.back')).tap();
    await page.waitFor('.catalog button');
    await (await page.$$('.catalog button'))[2].tap();
    await page.waitFor('.back');
    assert.match(await page.data('note'),/没有返回记录/);
    step = '按需查询考试并保留课表';
    await app.callWxMethod('pageScrollTo',{scrollTop:0,duration:0});
    await (await page.$$('.modes button'))[1].tap();
    await page.waitFor('.options button');
    await (await page.$$('.options button'))[1].tap();
    await (await page.$('input')).input('synthetic');
    await (await page.$('button.action')).tap();
    await page.waitFor('.fields');
    assert.equal(await page.data('title'),'考试安排');
    assert.equal((await page.data('rows'))[0].fields[0].value,'12');
    assert.equal((await page.data('cards')).length,3);
    step = '查询空教室并更改时段';
    await (await page.$$('.modes button'))[2].tap();
    await page.waitFor('.links picker');
    await (await page.$('input')).input('synthetic');
    await (await page.$('button.action')).tap();
    await page.waitFor(500);
    assert.equal(await page.data('title'),'空教室');
    assert.equal((await page.data('rows'))[0].title,'A101');
    if (process.env.JW_SHOT) await app.screenshot({path:process.env.JW_SHOT});
    await app.evaluate(()=>{
      getCurrentPages().slice(-1)[0].changeRoom({currentTarget:{dataset:{field:'last'}},detail:{value:0}});
    });
    await page.waitFor(200);
    assert.deepEqual(await page.data('rows'),[]);
    assert.equal((await page.data('cards')).length,3);
    step = '切回查全';
    await (await page.$$('.modes button'))[0].tap();
    await page.waitFor(300);
    step = '打开课表并清理';
    await (await page.$('#jwTimetable')).tap();
    step = '等待跳转课表';
    for (let i=0;i<40 && !(await app.evaluate(()=>getCurrentPages().slice(-1)[0].route==='pages/tt/tt'));i++) await pause(100);
    const timetable = await app.currentPage();
    assert.equal(timetable.path,'pages/tt/tt');
    assert.deepEqual(await app.evaluate(()=>getCurrentPages()[0].data.cards),[]);
    await timetable.waitFor('.return');
    step = '从课表返回';
    await (await timetable.$('.return')).tap();
    for (let i=0;i<40 && !(await app.evaluate(()=>getCurrentPages().slice(-1)[0].route==='pages/jw/jw'));i++) await pause(100);
    const restored = await app.currentPage();
    assert.equal(restored.path,'pages/jw/jw');
    assert.equal(await restored.data('selected'),-1);
    assert.deepEqual(errors,[]);
    console.log('PASS 微信开发者工具 · 本人查询、近期安排、栏目状态、原生图表、学期和星期筛选、离开清理');
  } catch (err) {
    console.error('教务分包验收失败', step, err.message);
    throw err;
  } finally {
    if (app) app.disconnect();
    if (port) await cli('close').catch(()=>{});
    assert.equal(path.dirname(path.resolve(project)),path.resolve(os.tmpdir()));
    assert.match(path.basename(project),/^ct-jw-mp-[A-Za-z0-9]+$/);
    const created = fs.readdirSync(project,{recursive:true}).map(name=>path.join(project,name));
    for (const file of created.reverse()) {
      if (fs.lstatSync(file).isDirectory()) fs.rmdirSync(file);
      else fs.unlinkSync(file);
    }
    for (let i=0;i<40;i++) {
      try { fs.rmdirSync(project); break; }
      catch (e) { if (i===39 || e.code!=='EBUSY') throw e; await pause(250); }
    }
    assert.equal(fs.existsSync(project),false);
  }
}
run().then(()=>process.exit(0),err=>{console.error(err);process.exit(1);});
