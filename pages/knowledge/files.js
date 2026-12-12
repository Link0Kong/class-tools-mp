const api=require('./api');
const identity=require('../../utils/identity');

// Only hand the temporary file to a system viewer or share sheet after the
// response length, article generation and active account all still match.
function deliver(path,name) {
  const image=/\.png$/i.test(name), pdf=/\.pdf$/i.test(name);
  const itemList=['分享文件'];
  if(image)itemList.push('预览图片','保存到相册');
  if(pdf)itemList.push('打开 PDF');
  const fail=e=>{if(!/cancel/.test(e.errMsg||''))wx.showToast({title:'当前微信版本或权限不支持此操作',icon:'none'});};
  wx.showActionSheet({itemList,success({tapIndex}){
    if(tapIndex===0){
      if(!wx.shareFileMessage)return fail({});
      wx.shareFileMessage({filePath:path,fileName:name,fail});
    }else if(pdf)wx.openDocument({filePath:path,fileType:'pdf',showMenu:true,fail});
    else if(tapIndex===1)wx.previewImage({urls:[path],fail});
    else wx.saveImageToPhotosAlbum({filePath:path,fail});
  }});
}
function stop(page) {
  const job=page.download;
  if(!job)return;
  page.download=null;
  clearTimeout(job.timer);
  if(job.task)job.task.abort();
  if(job.path&&job.token===identity.token())api.request(job.path,'DELETE').catch(()=>{});
  page.setData({exporting:false});
}
async function start(page,format,block='') {
  if(page.download||!page.visible||!page.data.fileExports)return;
  const job={token:identity.token(),until:Date.now()+120000};
  const current=()=>page.visible&&page.download===job&&job.token===identity.token();
  const base=page.articlePath('/exports');
  page.download=job;
  page.setData({exporting:true});
  const fail=e=>{
    if(!current())return;
    stop(page);
    wx.showToast({title:e.message||'导出失败，请重试',icon:'none'});
  };
  async function poll(){
    if(!current())return;
    try {
      if(Date.now()>job.until)throw Error('生成超时，请重试');
      const status=await api.request(job.path);
      if(!current())return;
      if(status.state==='working'){job.timer=setTimeout(poll,850);return;}
      if(status.state!=='ready'||!status.size)throw Error(status.message||'生成失败');
      job.task=wx.downloadFile({
        url:api.ORIGIN+'/knowledge-api/'+job.file,timeout:90000,
        header:job.token?{'X-Class-Token':job.token}:{},
        success(res){
          if(!current())return;
          try{
            if(res.statusCode!==200||!res.tempFilePath||
              wx.getFileSystemManager().statSync(res.tempFilePath).size!==status.size)
              throw Error('文件不完整或权限已变化');
            job.task=null;stop(page);deliver(res.tempFilePath,status.name);
          }catch(e){fail(e);}
        },fail
      });
    }catch(e){fail(e);}
  }
  try{
    const lab=!block && ['html','png','pages','pdf','qr','card'].includes(format) && page.labCode?.();
    const result=await api.request(base,'POST',{format,block,version:page.version,...(lab?{lab}:{})});
    if(!api.ID.test(result.id))throw Error('无效的任务编号');
    const suffix='/exports/'+result.id;
    const path=base.replace('/exports',suffix);
    if(!current()){
      if(job.token===identity.token())api.request(path,'DELETE').catch(()=>{});
      return;
    }
    job.path=path;job.file=page.articlePath(suffix+'/file');
    if(lab && result.labAccepted!==true)throw Error('当前服务暂不支持带参数导出，请选择课程原例');
    await poll();
  }catch(e){fail(e);}
}
module.exports={start,stop};
