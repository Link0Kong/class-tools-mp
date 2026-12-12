const archive = require('./core')
const identity = require('../../utils/identity')
const cloud = require('../../utils/cloud-core')
const blank = () => ({ blocks:[], busy:false, status:'', field:'' })
Page({
  data:blank(),
  onLoad(){
    this.unsubscribe=identity.onSessionChange(()=>this.clear())
  },
  onShow(){
    this.removeCopy()
    if(!identity.has())return this.setData({status:'请先验证班级身份'})
    if(this.app)return
    const owner=identity.revision()
    const current=()=>this.app===app&&identity.has()&&identity.revision()===owner
    const rpc=async(name,data)=>{
      if(!current())return null
      const reply=await cloud.rpcCall('rpc/'+name,data)
      return current()&&reply.ok?reply.data:null
    }
    const app=archive.create({
      rpc:q=>rpc('chsi_store',{p_request:q}),official:()=>rpc('chsi_official',{}),
      render:view=>{
        if(!current())return
        const images=[]
        const blocks=view.blocks.map((b,i)=>{
          if(b.image)images.push([i,b.image])
          return {...b,key:b.title+'-'+i,lines:b.lines.map((l,j)=>({...l,key:j})),image:''}
        })
        if(blocks[0].title!==this.data.blocks[0]?.title)wx.pageScrollTo({scrollTop:0,duration:0})
        this.setData({...view,blocks,field:''})
        for(const [i,url] of images)this.setData({['blocks['+i+'].image']:url})
      },
      save:value=>{if(current())this.savePDF(value)}
    })
    this.app=app;app.render()
  },
  removeCopy(){
    if(this.copyPath){
      try{wx.getFileSystemManager().unlinkSync(this.copyPath)}catch{}
      this.copyPath=''
    }
  },
  clear(){
    this.app?.close();this.app=null;this.secret=''
    this.removeCopy();this.setData(blank())
  },
  onHide(){if(!this.picking)this.clear()},
  onUnload(){this.unsubscribe?.();this.clear()},
  typed(e){this.secret=e.detail.value},
  click(e){
    const app=this.app,id=e.currentTarget.dataset.id
    if(!app||this.data.busy||this.picking)return
    if(id.startsWith('link')){
      wx.setClipboardData({data:archive.routes[Number(id.slice(-1))],success:()=>wx.showToast({title:'已复制官网地址，请用浏览器打开',icon:'none'})})
      return
    }
    if(id==='file'||id==='scan'){
      this.picking=true
      const complete=()=>{this.picking=false}
      const fail=()=>{if(app===this.app)app.run('error','已取消或无法读取，请重试')}
      if(id==='scan')return wx.scanCode({scanType:['qrCode'],success:r=>app.run('scanned',r.result),fail,complete})
      return wx.chooseMessageFile({count:1,type:'file',extension:['pdf','PDF'],success:r=>{
        if(app!==this.app)return
        const f=r.tempFiles[0]
        if(!f||f.size>4194304)return app.run('error','请选择 4 MB 以内的中文报告')
        wx.getFileSystemManager().readFile({filePath:f.path,encoding:'base64',success:file=>{
          if(this.app===app)app.run('pdf',file.data)
        },fail})
      },fail,complete})
    }
    const input=this.secret||''
    this.secret=''
    app.run(id,input)
  },
  savePDF(value){
    this.removeCopy()
    const filePath=wx.env.USER_DATA_PATH+'/chsi-view-'+Date.now()+'.pdf'
    const app=this.app
    const fail=()=>{this.picking=false;this.removeCopy();if(app===this.app)app.run('error','原件暂时无法打开')}
    try{
      this.copyPath=filePath
      wx.getFileSystemManager().writeFileSync(filePath,value,'base64')
      this.picking=true
      wx.openDocument({filePath,fileType:'pdf',showMenu:true,fail,complete:()=>{this.picking=false}})
    }catch{fail()}
  }
})
