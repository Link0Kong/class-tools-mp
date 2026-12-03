// Build only the knowledge subpackage. Runtime and lockfile are shared with the web renderer.
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const web = path.resolve(__dirname, '../../web');
const deps = createRequire(path.join(web, 'knowledge-build/package.json'));
const vendor = path.resolve(__dirname, '../pages/knowledge/vendor');
fs.mkdirSync(vendor, {recursive:true});

async function build() {
  const result = await deps('esbuild').build({
    entryPoints: [path.join(__dirname, 'knowledge_runtime_entry.mjs')], outfile:path.join(vendor, 'runtime.js'),
    bundle:true, minify:true, legalComments:'eof', format:'cjs', target:'es2018', metafile:true,
    plugins:[{name:'shared-core', setup(build) {
      build.onResolve({filter:/^shared-expression$/}, () => ({path:path.join(web,'tools/knowledge/core/expression.js')}));
      build.onResolve({filter:/^\.\/vendor\/text\.js$/}, () => ({path:'jsep-only',namespace:'knowledge'}));
      build.onLoad({filter:/^jsep-only$/,namespace:'knowledge'}, () => ({
        contents:'export {default as jsep} from '+JSON.stringify(deps.resolve('jsep'))+';',
        resolveDir:web,loader:'js'
      }));
      build.onLoad({filter:/core[/\\]expression\.js$/}, ({path:source}) => ({
        contents:fs.readFileSync(source,'utf8').replaceAll('Object.hasOwn(', 'Object.prototype.hasOwnProperty.call('),
        resolveDir:path.dirname(source), loader:'js'
      }));
      build.onResolve({filter:/^(markdown-it|katex)$/}, args => ({path:deps.resolve(args.path)}));
    }}]
  });
  const licenses = new Map();
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!input.includes('node_modules')) continue;
    let dir = path.dirname(path.resolve(input));
    let pkg;
    while (!pkg || !pkg.name) {
      if (fs.existsSync(path.join(dir,'package.json'))) pkg=JSON.parse(fs.readFileSync(path.join(dir,'package.json')));
      if (!pkg || !pkg.name) {
        if (dir===path.dirname(dir)) throw Error('Package missing for '+input);
        dir=path.dirname(dir);
      }
    }
    if (!pkg.name || licenses.has(pkg.name)) continue;
    const file = fs.readdirSync(dir).find(x => /^(LICENSE|COPYING)([-.].*)?$/i.test(x));
    if (!file) throw Error('No license for '+pkg.name);
    licenses.set(pkg.name, pkg.name+' '+pkg.version+'\n'+fs.readFileSync(path.join(dir,file),'utf8'));
  }
  fs.writeFileSync(path.join(vendor,'NOTICES.txt'),Array.from(licenses.values()).join('\n\n'));
}
build().catch(err => {console.error(err);process.exitCode=1;});
