const identity = require('../../utils/identity.js');
const ORIGIN = 'https://tool.furina.fun';
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const SHARE = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_IMAGE_BYTES = 256 * 1024;
function responseError(status, message) {
  const err=new Error(message || ({401:'请重新验证班级身份',403:'没有访问权限',404:'文章已撤回或无权查看'})[status] || '知识服务暂不可用');
  err.status=status;
  return err;
}

function query(fields) {
  return Object.keys(fields).filter(k => fields[k] !== '' && fields[k] != null)
    .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(fields[k])).join('&');
}

function request(path, method = 'GET', data, retry) {
  const token = identity.token();
  const left = retry === undefined ? (method === 'GET' ? 1 : 0) : retry;
  return new Promise((resolve, reject) => {
    const retryLater = (error) => {
      if (left > 0 && identity.token() === token) {
        setTimeout(() => request(path, method, data, left - 1).then(resolve, reject), 260);
        return;
      }
      reject(error);
    };
    wx.request({
      url: ORIGIN + '/knowledge-api/' + path, method, data, timeout: 15000,
      header: Object.assign({ Accept: 'application/json', 'Cache-Control': 'no-store' }, token ? { 'X-Class-Token': token } : {}),
      success(r) {
        if (identity.token() !== token) { reject(new Error('账号已切换，请重试')); return; }
        if (r.statusCode >= 200 && r.statusCode < 300 && r.data && typeof r.data === 'object') {
          resolve(r.data);
          return;
        }
        const error = responseError(r.statusCode, r.data && r.data.error && r.data.error.message);
        if (r.statusCode >= 500 || r.statusCode === 408 || r.statusCode === 429) retryLater(error);
        else reject(error);
      },
      fail() { retryLater(new Error('连接失败，请检查网络后重试')); }
    });
  });
}
function imageRequest(path, register) {
  const token=identity.token();
  return new Promise((resolve,reject)=>{
    const task=wx.request({
      url:ORIGIN+'/knowledge-api/'+path,method:'GET',responseType:'arraybuffer',timeout:15000,enableCache:false,
      header:Object.assign({Accept:'image/png,image/jpeg,image/webp,image/svg+xml','Cache-Control':'no-store'},token?{'X-Class-Token':token}:{}),
      success(res) {
        if(token!==identity.token())return reject(responseError(401,'账号已切换'));
        if(res.statusCode!==200)return reject(responseError(res.statusCode));
        const header=res.header||{};
        const mime=String(header['Content-Type']||header['content-type']||'').split(';')[0].trim();
        const bytes=res.data && res.data.byteLength;
        if(!['image/png','image/jpeg','image/webp','image/svg+xml'].includes(mime) || !bytes || bytes>MAX_IMAGE_BYTES)
          return reject(new Error('图片超出小程序显示范围'));
        resolve({url:'data:'+mime+';base64,'+wx.arrayBufferToBase64(res.data),bytes});
      },
      fail(){reject(new Error('图片暂不可用'));}
    });
    register(task);
    if(task && task.onHeadersReceived)task.onHeadersReceived(({header})=>{
      if(header && Number(header['Content-Length']||header['content-length'])>MAX_IMAGE_BYTES)task.abort();
    });
  });
}

function articlePath(id) {
  if (!ID.test(id)) throw new Error('文章链接无效');
  return 'articles/' + encodeURIComponent(id);
}
function coverId(article,cover) {
  if(!ID.test(article) || typeof cover!=='string')return '';
  const base='/knowledge-api/'+articlePath(article)+'/assets/';
  const key=cover.startsWith(base)?cover.slice(base.length):cover.replace(/^asset:/,'');
  return ID.test(key)?key:'';
}
module.exports = { ORIGIN, ID, SHARE, MAX_IMAGE_BYTES, articlePath, query, request, imageRequest, coverId };
