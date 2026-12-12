// Runs the production subpackage in a disposable DevTools project against a real loopback fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const automator = require('miniprogram-automator');
const mp = path.resolve(__dirname,'..'), web = path.resolve(mp,'../web');
const port = 18854, origin = 'http://127.0.0.1:'+port;
const wait = ms => new Promise(ok=>setTimeout(ok,ms));
const project = fs.mkdtempSync(path.join(os.tmpdir(),'ct-knowledge-mp-'));
const output = process.argv[2] || project;
const entries = fs.readdirSync(path.join(web,'docs/knowledge-studio/lessons')).filter(f=>f.endsWith('.json'))
  .map(f=>JSON.parse(fs.readFileSync(path.join(web,'docs/knowledge-studio/lessons',f),'utf8')));

function makeProject() {
  const copy = file => {fs.mkdirSync(path.dirname(path.join(project,file)),{recursive:true});fs.cpSync(path.join(mp,file),path.join(project,file),{recursive:true});};
  ['pages/knowledge','utils/share.js','utils/appearance.js','images/share/default.png','app.wxss'].forEach(copy);
  // Keep the real download, session checks and file stat. Intercept the final OS
  // handoff only in the disposable copy so acceptance can never share a file.
  const files=path.join(project,'pages/knowledge/files.js');
  const source=fs.readFileSync(files,'utf8');
  assert.ok(source.includes('deliver(res.tempFilePath,status.name)'));
  fs.writeFileSync(files,source.replace('deliver(res.tempFilePath,status.name)',
    'page.setData({qaDelivered:{name:status.name,size:status.size,signature:wx.arrayBufferToBase64(wx.getFileSystemManager().readFileSync(res.tempFilePath,undefined,0,12))}})'));
  const api = path.join(project,'pages/knowledge/api.js');
  fs.writeFileSync(api,fs.readFileSync(api,'utf8').replace('https://tool.furina.fun',origin));
  fs.writeFileSync(path.join(project,'app.js'),"App({appearance:require('./utils/appearance'),globalData:{qaToken:'test-reader'}});");
  fs.writeFileSync(path.join(project,'app.json'),JSON.stringify({pages:['pages/knowledge/plaza','pages/knowledge/read']}));
  fs.writeFileSync(path.join(project,'utils/identity.js'),"const listeners=new Set();module.exports={token:()=>getApp().globalData.qaToken,ensure:()=>true,onSessionChange:fn=>{listeners.add(fn);getApp().globalData.notify=()=>listeners.forEach(cb=>cb());return ()=>listeners.delete(fn);}};");
  const baseConfig=JSON.parse(fs.readFileSync(path.join(mp,'project.config.json'),'utf8').replace(/^\uFEFF/,''));
  fs.writeFileSync(path.join(project,'project.config.json'),JSON.stringify({
    appid:baseConfig.appid,projectname:'knowledge-studio-local-qa',compileType:'miniprogram',
    libVersion:baseConfig.libVersion,setting:{urlCheck:false,es6:true,minified:false},
    description:'Local fictional Knowledge Studio QA',packOptions:{ignore:[],include:[]},condition:{}
  }));
}
async function api(route,method='GET',body) {
  const res=await fetch(origin+'/knowledge-api/'+route,{method,headers:{'Content-Type':'application/json','X-Class-Token':'test-admin','X-Knowledge-Console':'qa-loopback-console'},body:body&&JSON.stringify(body)});
  const result=await res.json();assert.equal(res.ok,true,JSON.stringify(result));return result;
}
async function dataOf(app) {
  return app.evaluate(() => {
    const page=getCurrentPages().slice(-1)[0];
    return page ? JSON.parse(JSON.stringify(page.data)) : {};
  });
}
async function waitData(app,predicate) {
  let data={};
  for(let i=0;i<60;i++) {data=await dataOf(app);if(predicate(data))return data;await wait(200);}
  throw Error('页面没有载入：'+JSON.stringify({title:data.title,error:data.error,loading:data.loading}));
}
async function action(app,method,event) {
  await app.evaluate((name,payload)=>{getCurrentPages().slice(-1)[0][name](payload);}, method,event||null);
}
async function mediaTests(app) {
  const doc=structuredClone(entries[0]);
  doc.id='media-reader';doc.title='班级文章插图验收';doc.summary='图片和文章共用发布范围。';
  delete doc.exchangeAssets;doc.assets=[];doc.cover='';
  doc.blocks=[doc.blocks.find(block=>block.type==='markdown')];doc.blocks[0].assets=[];doc.blocks[0].props.source='图形上传中';
  const path='articles/'+doc.id;
  let draft=await api(path+'/draft','PUT',{document:doc,baseRevision:0});
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 64"><rect x="2" y="2" width="156" height="60" fill="#186449"/><circle cx="80" cy="32" r="17" fill="#ffffff"/></svg>';
  const image=await api(path+'/assets','POST',{name:'geometry.svg',mime:'image/svg+xml',data:Buffer.from(svg).toString('base64')});
  doc.assets=[image];doc.blocks[0].props.source='段落插图\n\n![绿色矩形中的圆](asset:'+image.id+')\n\n插图结束';
  draft=await api(path+'/draft','PUT',{document:doc,baseRevision:draft.revision});
  let release=await api(path+'/publish','POST',{baseRevision:draft.revision,scope:'class'});
  const open=async(share='')=>app.callWxMethod('redirectTo',{url:'/pages/knowledge/read?id='+doc.id+(share?'&share='+share:'')});
  const shown=()=>waitData(app,x=>Object.values(x.media||{}).some(src=>src.startsWith('data:image/svg+xml;base64,')));
  const denied=async()=>{const x=await waitData(app,d=>!d.loading && !!d.error);assert.deepEqual(x.media,{});assert.deepEqual(x.blocks,[]);};
  const account=token=>app.evaluate(t=>{const g=getApp().globalData;g.qaToken=t;if(g.notify)g.notify();},token);
  await open();let data=await shown();assert.ok(data.blocks[0].parts.some(p=>p.html.includes('绿色矩形中的圆')));
  await app.screenshot({path:require('node:path').join(output,'wechat-authorized-asset.png')});
  await action(app,'onNetwork',{isConnected:false});data=await waitData(app,x=>x.title===doc.title && !Object.keys(x.media).length);
  assert.ok(data.blocks[0].parts.some(p=>p.html.includes('绿色矩形中的圆')));
  await action(app,'onNetwork',{isConnected:true});await shown();
  await account('test-outsider');await denied();await open();await denied();
  assert.equal((await fetch(origin+'/knowledge-api/'+path+'/assets/'+image.id,{headers:{'X-Class-Token':'test-outsider'}})).status,404);
  release=await api(path+'/publish','POST',{baseRevision:release.revision,scope:'public'});
  await account('');await open('invalid-share');await denied();await open(release.share);await shown();
  await action(app,'onHide');await waitData(app,x=>!Object.keys(x.media).length && x.blocks.length===0);
  await action(app,'onShow');await shown();
  await api(path+'/withdraw','POST',{baseRevision:release.revision});
  await app.evaluate(()=>{getCurrentPages().slice(-1)[0].mediaSession.verify();});
  await denied();
  assert.equal((await fetch(origin+'/knowledge-api/'+path+'/assets/'+image.id+'?share='+release.share)).status,404);
  console.log('PASS native private Markdown image, offline alt, account switch, authenticated/anonymous ACL, hide/resume and withdrawn image');
}
async function chartTests(app) {
  const doc = structuredClone(entries[0]);
  doc.id = 'numeric-chart';
  const props = {kind:'bar', labels:['重复','重复','较长的类别标题'.repeat(8)], series:[
    {name:'重复',values:[10,0,-5]}, {name:'重复',values:[100,0,-50]},
  ]};
  doc.blocks = [
    {id:'bars',type:'chart',version:1,props},
    {id:'lab',type:'interactive',version:1,props:{controls:[
      {key:'a',label:'系数',kind:'range',value:10,min:1,max:20,step:1},
    ],chart:{...props,series:[{name:'实验',values:['a',0,-5]}]}}},
  ];
  const route = 'articles/' + doc.id;
  const saved = await api(route+'/draft','PUT',{document:doc,baseRevision:0});
  await api(route+'/publish','POST',{baseRevision:saved.revision,scope:'class'});
  const page = await app.navigateTo('/pages/knowledge/read?id='+doc.id);
  await waitData(app, data => data.blocks.length === 2);
  const widths = [], backgrounds = [];
  for (const [theme, viewport] of [['light',390],['dark',320]]) {
    await app.evaluate((mode, width) => {
      const appearance = getApp().appearance;
      appearance.setMode(mode);
      getCurrentPages().slice(-1)[0].setData({themeClass:appearance.themeClass(),
        themeStyle:appearance.pageStyle()+';width:'+width+'px;max-width:100%'});
    },theme,viewport);
    const root = '#knowledge-block-0 ';
    const tracks = await page.$$(root+'.chart-track');
    const zeros = await page.$$(root+'.chart-zero');
    const bars = await page.$$(root+'.chart-bar');
    assert.equal(tracks.length,6);
    assert.equal(zeros.length,6);
    assert.equal(bars.length,4);
    const rect = async el => ({...await el.offset(), ...await el.size()});
    const frames = await Promise.all(tracks.map(rect));
    const drawn = await Promise.all(bars.map(rect));
    const baselines = await Promise.all(zeros.map(rect));
    const close = (a,b) => assert.ok(Math.abs(a-b)<=1.1,'pixel mismatch '+a+' / '+b);
    for (const frame of frames) {
      close(frame.left,frames[0].left);
      close(frame.width,frames[0].width);
    }
    const baseline = frames[0].left + frames[0].width / 3;
    baselines.forEach(line => close(line.left,baseline));
    [10,-5,100,-50].forEach((value,i) => {
      close(drawn[i].width,frames[0].width*Math.abs(value)/150);
      close(drawn[i].left+(value<0 ? drawn[i].width : 0),baseline);
    });
    const rows = await page.$$(root+'.chart-point');
    for (const i of [1,4]) assert.equal(await rows[i].$('.chart-bar'),null);
    widths.push(frames[0].width);
    backgrounds.push(await tracks[0].style('background-color'));
    console.log('PASS DevTools chart',theme,'track px',frames[0].width,'baseline px',baseline,'bar widths',drawn.map(r=>r.width));
  }
  assert.ok(widths[1]<widths[0]);
  assert.notEqual(backgrounds[0],backgrounds[1]);
  const header = await page.$('#knowledge-block-1 .chart-series-head');
  await header.tap();
  await waitData(app,d => d.blocks[1].chart.series[0].open === false);
  await action(app,'change',{currentTarget:{dataset:{i:1,c:0}},detail:{value:20}});
  await waitData(app,d => d.blocks[1].chart.zero===20 && !d.blocks[1].chart.series[0].open);
  await action(app,'reset',{currentTarget:{dataset:{i:1}}});
  await waitData(app,d => d.blocks[1].values.a===10 && !d.blocks[1].chart.series[0].open);
  console.log('PASS DevTools embedded chart fold, change and reset');
  await app.callWxMethod('navigateBack',{delta:1});
}
async function learningTests(app) {
  const registry=require(path.join(web,'tools/knowledge/core/registry.json'));
  const doc={...entries[0],id:'learning-native',assets:[],cover:'',title:'学习组件验收',
    blocks:Object.values(registry).filter(s=>s.editor==='learning')
      .map(s=>({id:s.type,type:s.type,version:1,props:s.defaults}))};
  delete doc.exchangeAssets;
  const route='articles/'+doc.id;
  const draft=await api(route+'/draft','PUT',{baseRevision:0,document:doc});
  await api(route+'/publish','POST',{baseRevision:draft.revision,scope:'class'});
  await app.callWxMethod('navigateTo',{url:'/pages/knowledge/read?id='+doc.id});
  let data=await waitData(app,d=>d.title===doc.title && d.blocks.length>0);
  while(data.more){await action(app,'nextBlocks');data=await dataOf(app);}
  assert.equal(data.blocks.filter(b=>b.kind==='learning').length,9);
  const idx=type=>data.blocks.findIndex(b=>b.type===type);
  await action(app,'learningAction',{currentTarget:{dataset:{i:idx('flashcards'),key:'flip'}},detail:{}});
  await waitData(app,d=>d.blocks[idx('flashcards')].learning.lines.some(t=>t.includes('m/s')));
  const i=idx('lab-notebook');
  await waitData(app,d=>d.blocks[i].noteReady);
  await action(app,'noteInput',{currentTarget:{dataset:{i}},detail:{value:'仅本人的测量记录'}});
  await action(app,'noteSave',{currentTarget:{dataset:{i}}});
  await waitData(app,d=>d.blocks[i].noteRevision===1);
  await app.callWxMethod('navigateBack',{delta:1});
  await action(app,'choose',{currentTarget:{dataset:{key:'notes'}}});
  await waitData(app,d=>d.view==='notes' && d.items.some(n=>n.text==='仅本人的测量记录'));
  console.log('PASS nine native learning blocks, flashcard interaction and private cloud notebook');
}
async function main() {
  makeProject(); fs.mkdirSync(output,{recursive:true});
  const fixture=spawn('python',['-X','utf8',path.join(web,'deploy/tests/knowledge_fixture.py'),'--port',String(port)],{env:{...process.env,TEMP:output,TMP:output,TMPDIR:output},windowsHide:true,stdio:['ignore','pipe','pipe']});
  let app;
  try {
    await new Promise((resolve,reject)=>{fixture.stdout.once('data',resolve);fixture.once('exit',c=>reject(Error('fixture exit '+c)));fixture.stderr.on('data',chunk=>process.stderr.write(chunk));});
    for (const doc of entries) {
      const key='articles/'+encodeURIComponent(doc.id);
      const data=await api(key+'/draft','PUT',{baseRevision:0,document:doc});
      await api(key+'/publish','POST',{baseRevision:data.revision,scope:'class'});
    }
    if(process.platform==='win32') {
      // Node 22+ cannot spawn a BAT executable directly. Invoke the installed official CLI through PowerShell.
      const cli=path.join(process.env['ProgramFiles(x86)'],'Tencent','微信web开发者工具','cli.bat');
      const proc=spawn('powershell.exe',['-NoProfile','-Command',
        '& $env:CT_KNOWLEDGE_WXCLI auto --project $env:CT_KNOWLEDGE_PROJECT --auto-port 9458 --trust-project; exit $LASTEXITCODE'],
        {env:{...process.env,CT_KNOWLEDGE_WXCLI:cli,CT_KNOWLEDGE_PROJECT:project},windowsHide:true,stdio:['ignore','pipe','pipe']});
      let log='';proc.stdout.on('data',b=>{log+=String(b);});proc.stderr.on('data',b=>{log+=String(b);});
      for(let i=0;i<50 && !app;i++) {
        try { app=await automator.connect({wsEndpoint:'ws://127.0.0.1:9458'}); }
        catch {if(proc.exitCode && proc.exitCode!==0)break;await wait(1000);}
      }
      if(!app)throw Error('微信开发者工具自动化未连接。'+log.slice(0,1800));
    } else app=await automator.launch({projectPath:project,port:9458,timeout:45000,trustProject:true});
    app.on('exception',err=>console.error('知识工坊脚本错误',String(err.message||err).slice(0,350)));
    let home;
    for(let i=0;i<45&&!home;i++) {
      try {home=await app.currentPage();} catch {}
      if(!home)await wait(500);
    }
    if(!home){
      await app.screenshot({path:path.join(output,'wechat-startup.png')}).catch(()=>{});
      home=await app.reLaunch('/pages/knowledge/plaza');
    }
    if(!home)throw Error('微信开发者工具没有载入首屏');
    if(home.path!=='pages/knowledge/plaza')home=await app.reLaunch('/pages/knowledge/plaza');
    const gallery=await waitData(app,x=>x.items?.length===entries.length && Object.values(x.covers||{}).some(Boolean));
    assert.ok(gallery.items.every(item=>item.cover));
    for (const [index,card] of gallery.items.entries()) {
      await app.callWxMethod('pageScrollTo',{selector:'#knowledge-story-'+index,duration:0});
      await waitData(app,x=>x.covers['img_'+card.id]?.startsWith('data:image/svg+xml;base64,'));
    }
    await app.callWxMethod('pageScrollTo',{scrollTop:0,duration:0});
    await waitData(app,x=>x.covers['img_'+gallery.items[0].id]);
    await app.screenshot({path:path.join(output,'wechat-plaza.png')});
    console.log('PASS all six published covers entered the native gallery viewport and loaded with the reader session');
    for(const doc of entries) {
      console.log('OPEN',doc.id);
      await app.callWxMethod('navigateTo',{url:'/pages/knowledge/read?id='+encodeURIComponent(doc.id)});
      let data=await waitData(app,x=>x.title===doc.title && x.blocks.length>0);
      while(data.more){await action(app,'nextBlocks');data=await dataOf(app);}
      assert.ok(data.blocks.length>=doc.blocks.length);assert.ok(!data.error);
      await action(app,'bookmark');await waitData(app,x=>x.bookmarked);
      if(doc.blocks.some(b=>b.type==='function')) {
        const i=data.blocks.findIndex(b=>b.kind==='lab');
        const start=data.blocks[i].outputs.join();
        await action(app,'change',{currentTarget:{dataset:{i,c:0}},detail:{value:-2}});
        const after=await dataOf(app);assert.notEqual(after.blocks[i].outputs.join(),start);
        await app.screenshot({path:path.join(output,'wechat-quadratic.png')});
        const q=doc.blocks.find(b=>b.type==='quiz').props.questions[0], qi=data.blocks.findIndex(b=>b.kind==='quiz');
        await action(app,'answer',{currentTarget:{dataset:{i:qi,q:0}},detail:{value:q.answer}});
        await action(app,'grade',{currentTarget:{dataset:{i:qi,q:0}}});
        assert.equal((await dataOf(app)).blocks[qi].questions[0].feedback,'回答正确');
        await action(app,'reset',{currentTarget:{dataset:{i}}});
        assert.equal((await dataOf(app)).blocks[i].outputs.join(),start);
      }
      if(doc.id==='sorting'){
        assert.equal(data.fileExports,true);
        for(const [format,signature] of [['HTML','<!doctype'],['PDF','%pdf-'],['PNG 长图','\x89png']]){
          const index=data.formats.indexOf(format);
          assert.ok(index>=0);
          await action(app,'exportArticle',{detail:{value:index}});
          let file;
          for(let n=0;n<160&&!file;n++){
            await wait(300);
            const d=await dataOf(app);
            if(d.qaDelivered&&!d.exporting)file=d.qaDelivered;
          }
          assert.ok(file?.size>100,format);
          assert.ok(Buffer.from(file.signature,'base64').toString('latin1').toLowerCase().startsWith(signature),format);
          console.log('PASS verified WeChat download',format,file.size);
          await app.evaluate(()=>{getCurrentPages().slice(-1)[0].setData({qaDelivered:null});});
        }
      }
      console.log('READ',doc.title,data.blocks.length);
      await app.callWxMethod('navigateBack',{delta:1}); await waitData(app,x=>x.items?.length===entries.length);
    }
    await action(app,'choose',{currentTarget:{dataset:{key:'bookmarks'}}});
    await waitData(app,x=>!x.loading && x.view==='bookmarks' && x.items.length===entries.length);
    await chartTests(app);
    const lesson=entries.find(d=>d.id==='quadratic'), key='articles/'+lesson.id;
    const draft=await api(key+'/draft');
    await api(key+'/withdraw','POST',{baseRevision:draft.revision});
    await app.callWxMethod('navigateTo',{url:'/pages/knowledge/read?id='+encodeURIComponent(lesson.id)});
    const withdrawn=await waitData(app,x=>!!x.error && !x.loading);
    assert.equal(withdrawn.title,'');assert.deepEqual(withdrawn.blocks,[]);
    console.log('PASS bookmarks, quiz, reset, stale shared link and cleared content');
    await app.reLaunch("/pages/knowledge/plaza");
    await learningTests(app);
    await mediaTests(app);
  } finally {
    if(app)await app.close().catch(()=>{});fixture.kill();
    const resolved=path.resolve(project);
    if(path.resolve(output)!==resolved && path.dirname(resolved)===path.resolve(os.tmpdir()) &&
        /^ct-knowledge-mp-[A-Za-z0-9]+$/.test(path.basename(resolved))) {
      fs.rmSync(resolved,{recursive:true,force:true,maxRetries:3});
    }
  }
}
// DevTools may retain automation sockets after closing the disposable project.
main().then(() => process.exit(0), error => {console.error(error); process.exit(1);});
