const assert=require('node:assert/strict');
const api=require('../pages/knowledge/api');
const ReaderMedia=require('../pages/knowledge/media');
const PlazaCovers=require('../pages/knowledge/covers');
const identity=require('../utils/identity');
const pending=[], tick=()=>new Promise(resolve=>setImmediate(resolve));
let token='fixture-reader';
identity.token=()=>token;
global.wx={
  arrayBufferToBase64:bytes=>Buffer.from(bytes).toString('base64'),
  request(options) {
    const entry={options,abort(){this.aborted=true;options.fail();},onHeadersReceived(fn){this.headers=fn;}};
    pending.push(entry);
    return entry;
  }
};
async function main() {
  const patches=[];
  let intersect;
  const page={
    visible:true, articlePath:suffix=>'articles/local'+suffix,
    setData:patch=>patches.push(patch),
    createIntersectionObserver:()=>({
      relativeToViewport(){return this;},observe(selector,fn){intersect=fn;},disconnect(){}
    })
  };
  const media=new ReaderMedia(page,{assets:['first','second','oversize','wrong',{id:'skip',size:api.MAX_IMAGE_BYTES+1}]},1);
  page.mediaSession=media;
  media.observe(0,[{refs:['undeclared','skip','first','first','oversize','wrong','second'].map(id=>({id}))}]);
  intersect({intersectionRatio:0});assert.equal(pending.length,0);
  intersect({intersectionRatio:1});assert.equal(pending.length,1);
  const one=pending.shift();
  assert.equal(one.options.url,api.ORIGIN+'/knowledge-api/articles/local/assets/first');
  assert.equal(one.options.header['X-Class-Token'],token);
  one.options.success({statusCode:200,data:Uint8Array.of(1,2).buffer,header:{'content-type':'image/png'}});
  await tick();assert.equal(patches[0]['media.img_first'],'data:image/png;base64,AQI=');
  const large=pending.shift();large.headers({header:{'Content-Length':String(api.MAX_IMAGE_BYTES+1)}});
  assert.ok(large.aborted);
  await tick();const wrong=pending.shift();
  wrong.options.success({statusCode:200,data:Uint8Array.of(2).buffer,header:{'content-type':'text/html'}});
  await tick();const late=pending.shift();
  assert.equal(late.options.url,api.ORIGIN+'/knowledge-api/articles/local/assets/second');
  token='fixture-next';page.mediaSession=null;media.close();
  late.options.success({statusCode:200,data:Uint8Array.of(3).buffer,header:{'content-type':'image/png'}});
  await tick();
  assert.deepEqual(pending,[]);assert.equal(patches.length,1);
  assert.equal(api.coverId('lesson','/knowledge-api/articles/lesson/assets/a'),'a');
  assert.equal(api.coverId('lesson','/knowledge-api/articles/other/assets/a'),'');
  assert.equal(api.coverId('lesson','https://example.invalid/image.png'),'');
  const list=new PlazaCovers(page);page.coverSession=list;
  list.observe({id:'lesson',cover:'asset:a'},0);
  intersect({intersectionRatio:0});assert.deepEqual(pending,[]);
  intersect({intersectionRatio:0.5});const img=pending.shift();
  assert.equal(img.options.header['X-Class-Token'],'fixture-next');
  assert.equal(img.options.url,api.ORIGIN+'/knowledge-api/articles/lesson/assets/a');
  img.options.success({statusCode:200,data:Uint8Array.of(4).buffer,header:{'content-type':'image/png'}});
  await tick();assert.equal(patches[1]['covers.img_lesson'],'data:image/png;base64,BA==');
  intersect({intersectionRatio:0});assert.equal(patches[2]['covers.img_lesson'],'');assert.equal(list.bytes,0);
  page.coverSession=null;list.close();
  console.log('PASS viewport, article manifest, duplicate reuse, byte limit, MIME allowlist, discarded in-flight image');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
