// Windows DevTools transport probe. The synthetic client sends only to a loopback listener.
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const automator = require('miniprogram-automator');

const root = path.resolve(__dirname, '..');
const projectConfig = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
const sdk = '3.17.4';
if (!/^\d+\.\d+\.\d+$/.test(sdk)) throw Error('Expected an SDK version such as 3.17.4');
const cli = process.env.WX_DEVTOOLS_CLI || path.join(process.env['ProgramFiles(x86)'],
  'Tencent', '微信web开发者工具', 'cli.bat');

function bounded(promise, timeout, label) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(Error(label + ' timed out')), timeout); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function cliCommand(project, port, action) {
  const commands = {
    open: '& $env:WX_QA_CLI open --project $env:WX_QA_PROJECT --lang en',
    auto: '& $env:WX_QA_CLI auto --project $env:WX_QA_PROJECT --auto-port $env:WX_QA_PORT --trust-project --lang en',
    close: '& $env:WX_QA_CLI close --project $env:WX_QA_PROJECT --lang en'
  };
  try {
    const run = await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', commands[action]], {
      windowsHide: true, timeout: action === 'auto' ? 60000 : 15000, env: { ...process.env, WX_QA_CLI: cli,
        WX_QA_PROJECT: project, WX_QA_PORT: String(port) }
    });
    if (/\[error\]/i.test(run.stderr + run.stdout)) throw Error('project rejected');
  } catch (error) { throw Error('DevTools ' + action + ' failed for ' + project + ' (' + (error.code || 'timeout or rejection') + ')'); }
}

async function availablePort() {
  const socket = net.createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

function makeProject(dir) {
  for (const folder of ['utils', 'components', 'pages/tt', 'images']) {
    fs.cpSync(path.join(root, folder), path.join(dir, folder), { recursive: true });
  }
  const write = (name, value) => fs.writeFileSync(path.join(dir, name),
    typeof value === 'string' ? value : JSON.stringify(value));
  fs.copyFileSync(path.join(root, 'app.wxss'), path.join(dir, 'app.wxss'));
  fs.copyFileSync(path.join(root, 'theme.json'), path.join(dir, 'theme.json'));
  fs.copyFileSync(path.join(root, 'tests', 'tt_share_fixture.js'), path.join(dir, 'fixture.js'));
  write('project.config.json', { appid: projectConfig.appid, projectname: 'local-timetable-share',
    compileType: 'miniprogram', miniprogramRoot: './', libVersion: sdk,
    setting: { ...projectConfig.setting, urlCheck: false, es6: false, enhance: false } });
  fs.mkdirSync(path.join(dir, 'pages', 'probe'), { recursive: true });
  write('pages/probe/probe.js', 'Page({});');
  write('pages/probe/probe.wxml', '<view>Local timetable check</view>');
  write('app.json', { pages: ['pages/probe/probe', 'pages/tt/tt'], style: 'v2', darkmode: true, themeLocation: 'theme.json' });
  write('app.js', 'App({});');
  const pageFile = path.join(dir, 'pages', 'tt', 'tt.js');
  const pageCode = fs.readFileSync(pageFile, 'utf8');
  const fixtureCode = `
    onLoad() {},
    onShow() {},
    onReady() {},
    onHide() {},
    onUnload() {},
    useFixture(dark, mode, day) {
      const fixture = require('../../fixture.js');
      const appearance = require('../../utils/appearance.js');
      this._ttShare = null;
      this.setData({ exportError: '', exportPath: '' });
      this._courses = fixture.courses;
      this._term = fixture.term;
      this._wk = 4;
      this._day = day;
      this._dayUser = true;
      const palette = dark ? appearance.DARK : appearance.LIGHT;
      this.setData({ view: mode, themeClass: dark ? 'theme-dark' : '',
        themeStyle: Object.keys(palette).map(k => '--' + k + ':' + palette[k]).join(';') });
      this.onAppearanceChange();
      this.refresh();
    },
    exportFixture(format) {
      const model = this._ttShare.model;
      const self = this;
      canvas.exportDrawing(this, '#card', (g, node) => ttshare.draw(g, node, model, format))
        .then(file => self.setData({ exportPath: file }), e => self.setData({ exportError: String(e.errMsg || e) }));
    }
  `;
  const tail = pageCode.lastIndexOf('}));');
  fs.writeFileSync(pageFile, pageCode.slice(0, tail) + ',\n' + fixtureCode + pageCode.slice(tail));

}
async function connect(port) {
  const deadline = Date.now() + 45000;
  let last;
  while (Date.now() < deadline) {
    try {
      return await bounded(automator.connect({ wsEndpoint: 'ws://127.0.0.1:' + port }), 4500, 'automator connect');
    } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  throw last;
}


async function run() {
  const output = path.resolve(process.argv[2]);
  fs.mkdirSync(output, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'classtools-tt-share-'));
  const project = path.join(temp, 'project');
  makeProject(project);
  const port = await availablePort();
  let mini;
  try {
    await cliCommand(project, port, 'open');
    await cliCommand(project, port, 'auto');
    mini = await connect(port);
    const sys = await bounded(mini.callWxMethod('getSystemInfo'), 15000, 'getSystemInfo');
    console.log('DevTools SDK', sys.SDKVersion);
    mini.on('exception', error => console.error('Mini program exception', error));
    await new Promise(resolve => setTimeout(resolve, 1500));
    await mini.navigateTo('/pages/tt/tt');
    const variants = process.argv.includes('--covers') ? [
      ['friend-cover', false, 'week', 0, 8, 'card'], ['timeline-cover', true, 'week', 0, 8, 'timeline']
    ] : [
      ['week-light', false, 'week', 0, 8, 'full'], ['week-dark', true, 'week', 0, 8, 'full'],
      ['day', false, 'day', 0, 2, 'full']
    ];
    for (const [name, dark, mode, day, count, format] of variants) {
      console.log('Fixture', name);
      const page = await mini.currentPage();
      if (!page) throw Error('No timetable page after DevTools boot');
      console.log('Page', page.path);
      await mini.evaluate((dark, mode, day) => getCurrentPages().slice(-1)[0].useFixture(dark, mode, day), dark, mode, day);
      console.log('Fixture applied');
      const data = await page.data();
      const actual = mode === 'week' ? data.dayCols.flatMap(c => c.courses).length : data.dayList.length;
      if (actual !== count) throw Error('Unexpected course count for ' + name + ': ' + actual);
      await mini.callWxMethod('pageScrollTo', { scrollTop: 0, duration: 0 });
      await page.waitFor(300);
      await mini.screenshot({ path: path.join(output, name + '-page.png') });
      if (mode === 'week') {
        await mini.callWxMethod('pageScrollTo', { scrollTop: 550, duration: 0 });
        await page.waitFor(400);
        await mini.screenshot({ path: path.join(output, name + '-page-late.png') });
      }
      await mini.evaluate(format => getCurrentPages().slice(-1)[0].exportFixture(format), format);
      const deadline = Date.now() + 8000;
      let result;
      do {
        result = await page.data();
        if (result.exportError) throw Error(result.exportError);
        if (!result.exportPath) await page.waitFor(150);
      } while (!result.exportPath && Date.now() < deadline);
      if (!result.exportPath) throw Error('No PNG for ' + name);
      const bytes = await mini.evaluate(file => wx.getFileSystemManager().readFileSync(file, 'base64'), result.exportPath);
      fs.writeFileSync(path.join(output, name + '-export.png'), Buffer.from(bytes, 'base64'));
      console.log(name, actual, result.exportPath);
    }
  } finally {
    if (mini) mini.disconnect();
    await cliCommand(project, port, 'close').catch(() => {});
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
