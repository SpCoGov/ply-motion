(function () {
  'use strict';
  const {cep,fs,slash,target,dir,exists,read,write,current,init}=window.PlyMotionBridge;
  const $=id=>document.getElementById(id);
  const cn=/^zh/i.test(JSON.parse(cep.getHostEnvironment()).appUILocale || navigator.language);
  const t=(zh,en)=>cn?zh:en;
  const status=$('status'), progress=document.querySelector('progress');
  $('autoText').textContent=t('接收本机 PlyMotion 的导出任务','Accept local PlyMotion exports');
  $('open').lastChild.textContent=t('打开工程包','Open package');
  const mode=$('mode');
  $('modeLabel').textContent=t('文字编辑方式','Edit titles in');
  mode.options[0].textContent=t('PlyMotion 面板（保留外观）','PlyMotion panel · keep appearance');
  mode.options[1].textContent=t('PR 原生字幕轨','Premiere caption tracks');
  mode.options[2].textContent=t('动态图形模板（MOGRT）','Motion graphics template (MOGRT)');
  mode.value=localStorage.getItem('textMode') || 'panel';
  $('edit').lastChild.textContent=t('编辑所选文字','Edit selected title');
  $('apply').lastChild.textContent=t('应用文字','Apply title');
  for (const [field,name] of Object.entries({content:t('文字','Text'),font:t('字体','Font'),size:t('字号','Font size'),color:t('颜色','Color')})) {
    $(field).setAttribute('aria-label',name);$(field).title=name;
  }
  $('font').placeholder=t('系统字体','System font');
  const choose=(title,ext)=>{const r=fs.showOpenDialog(false,false,title,'',[ext]);return !r.err && r.data.length?slash(r.data[0]):'';};
  let busy=false, template=localStorage.getItem('title') || '';
  function note(s,error=false){status.textContent=s;status.className=error?'error':'';}
  const ready=()=>note($('auto').checked?t('已连接 · 等待导出','Ready for local export'):t('自动接收已关闭','Automatic import off'));
  function label(){
    $('template').hidden=mode.value!=='mogrt';
    $('templateName').hidden=mode.value==='panel';
    $('template').lastChild.textContent=template?t('重置模板','Reset template'):t('文字模板','Title template');
    $('templateName').textContent=mode.value==='captions'?t('字幕轨使用 PR 的排版','Caption tracks use Premiere styling'):
      (template.split('/').pop() || t('请选择带源文本控件的 AE 模板','Choose an AE template with source text'));
  }
  mode.onchange=()=>{localStorage.setItem('textMode',mode.value);label();};
  label();
  $('template').onclick=()=>{
    const selected=template?'':choose(t('选择可编辑文字模板','Select title MOGRT'),'mogrt');
    if (selected && !/\.mogrt$/i.test(selected)) return;
    template=selected;localStorage.setItem('title',template);label();
  };
  function send(method,value){
    // Only serialize data. Never load scripts from the export directory.
    const json=JSON.stringify(value).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
    return new Promise((resolve,reject)=>cep.evalScript('PlyMotionHost.run("'+method+'",'+json+')',
      result=>typeof result==='string' && result.indexOf('ok:')===0?resolve(result.slice(3)):
        reject(Error(String(result).replace(/^error:/,'')))));
  }
  let editing;
  function lock(active) {
    busy=active;
    for(const id of ['auto','open','template','mode','edit','apply']) $(id).disabled=busy;
  }
  $('edit').onclick=async()=>{
    lock(true); $('editor').hidden=true;
    try{
      const source=slash(await send('selected',{}));
      const match=/^(.*)\/Media\/Text\/(\d+)(-\d+)?\.png$/i.exec(source);
      if(!match) throw Error('Invalid text source');
      const stem=match[1]+'/Media/Text/'+match[2];
      const text=match[3]?read(stem+match[3]+'.json'):
        read(match[1]+'/PlyMotion.json').clips.find(c=>c.file==='Media/Text/'+match[2]+'.png')?.text;
      if (!text || typeof text.value!=='string') throw Error('Missing title data');
      editing={source,stem,text};
      $('content').value=text.value;$('font').value=text.font || '';
      $('size').value=String(Math.round(text.size*100)/100);$('color').value=text.color;
      $('editor').hidden=false;$('content').focus();
      note(t('修改会更新此文字素材的所有引用','Edits affect all uses of this title asset'));
    }catch(e){note(e.message,true);}finally{lock(false);}
  };
  function bitmap(text){
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    const size=text.size, font=(text.italic?'italic ':'')+(text.weight || 400)+' '+size+'px '+(text.font?JSON.stringify(text.font)+',':'')+'sans-serif';
    const lines=text.value.split(/\r?\n/), spacing=Number(text.spacing)||0, stroke=Number(text.stroke)||0;
    const pad=Math.ceil(size*.17+stroke), step=size*(text.lineHeight || 1.25);
    ctx.font=font;
    const widths=lines.map(line=>spacing?[...line].reduce((w,c,i)=>w+ctx.measureText(c).width+(i?spacing:0),0):ctx.measureText(line).width);
    const w=Math.ceil(Math.max(...widths)+pad*2),h=Math.ceil(size*1.3+(lines.length-1)*step+pad*2);
    if (!(w>0 && h>0 && w<=8192 && h<=8192 && w*h<=24e6)) throw Error(t('文字过大，请减小字号或分行','Text exceeds bitmap size. Reduce font size or wrap lines.'));
    canvas.width=w;canvas.height=h;ctx.font=font;ctx.textBaseline='middle';ctx.fillStyle=text.color;
    ctx.strokeStyle=text.strokeColor||'#000';ctx.lineWidth=stroke;ctx.lineJoin='round';
    lines.forEach((line,i)=>{
      let x=text.align==='left'?pad:text.align==='right'?w-pad-widths[i]:(w-widths[i])/2;
      const y=h/2+(i-(lines.length-1)/2)*step;
      if(text.underline)ctx.fillRect(x,y+size*.54,widths[i],Math.max(1,size*.05));
      for (const piece of spacing?[...line]:[line]) {
        if(stroke>0)ctx.strokeText(piece,x,y);
        ctx.fillText(piece,x,y);x+=ctx.measureText(piece).width+spacing;
      }
    });
    return canvas.toDataURL('image/png').split(',')[1];
  }
  $('apply').onclick=async()=>{
    if (!editing) return;
    lock(true);
    try{
      const {source,stem}=editing;
      if(slash(await send('selected',{}))!==source)throw Error(t('所选片段已变更，请重新读取','Select the title again'));
      const text={...editing.text,value:$('content').value,font:$('font').value.trim(),size:+$('size').value,color:$('color').value};
      if (!text.value.trim() || text.size<1 || text.size>2048) throw Error(t('检查文字内容和字号','Check text and font size'));
      const base=stem+'-'+Date.now(), next=base+'.png';
      if (exists(next) || exists(base+'.json')) throw Error('File already exists');
      const png=bitmap(text);
      if (!png || fs.writeFile(next,png,window.cep.encoding.Base64).err)throw Error('Cannot save title image');
      write(base+'.json',JSON.stringify(text));
      await send('replace',{source,next,name:text.value.split('\n')[0]});
      editing={source:next,stem,text};
      note(t('已更新文字，请保存 PR 工程','Title updated. Save your Premiere project.'));
    }catch(e){note(e.message,true);}finally{lock(false);}
  };
  function heartbeat(){
    write(dir+'/ready.json',JSON.stringify({time:Date.now(),busy,paused:!$('auto').checked,version:2,target}));
  }
  async function run(path,id){
    if (busy) return;
    lock(true);$('editor').hidden=true;
    progress.hidden=false; progress.value=0;
    let reply;
    try {
      const folder=slash(path).split('/').slice(0,-1).join('/');
      const target=folder+'/PlyMotion.prproj';
      if (!/\/PlyMotion\.json$/i.test(slash(path))) throw Error(t('请选择 PlyMotion.json','Select PlyMotion.json'));
      if (exists(target)) throw Error(t('同名工程已存在，未覆盖。','Project already exists. Nothing overwritten.'));
      if (mode.value==='mogrt' && (!template || !exists(template))) throw Error(t('请选择 AE 文字模板','Select an AE title template'));
      const p=read(path), {xml,main,actions,assets}=window.PlyMotion.build(p,folder);
      for (const asset of assets) if (!exists(folder+'/'+asset)) throw Error('Missing '+asset);
      const layout=folder+'/Timeline.xml';
      if (exists(layout) && fs.readFile(layout).data!==xml) throw Error(t('已有其他 Timeline.xml，请保留后移走该文件。','Different Timeline.xml already exists.'));
      if (!exists(layout)) write(layout,xml);
      note(t('正在创建工程…','Creating project…'));
      await send('begin',{folder,main,fps:p.fps,template,textMode:mode.value});
      progress.max=actions.length;
      for(let i=0;i<actions.length;){
        let end=i,weight=0;
        do {weight+=actions[end++].keys.length;} while(end<actions.length && end-i<18 && weight<300);
        note(t('正在写入关键帧 ','Writing keyframes ')+end+' / '+actions.length);
        await send('apply',actions.slice(i,end));
        progress.value=end;i=end;
      }
      const detail=await send('finish',{main});
      if (!exists(target)) throw Error('Missing .prproj');
      note(t('已保存工程','Project saved')+'\n'+target+(detail?'\n'+detail:''));
      reply={ok:true,detail};
    } catch(e) {
      note(e.message,true);reply={ok:false,detail:e.message};
    } finally {
      if (id) fs.writeFile(dir+'/'+id+'.reply',JSON.stringify(reply));
      lock(false);progress.hidden=true;
    }
  }
  let consumed='';
  function poll(){
    try {
      heartbeat();
      if (!$('auto').checked || busy || !exists(dir+'/request.json')) return;
      const q=read(dir+'/request.json');
      if (!/^\d+-\d+$/.test(q.id) || consumed===q.id || !current(q,12000) || typeof q.path!=='string') return;
      consumed=q.id;
      write(dir+'/'+q.id+'.ack','1');
      void run(q.path,q.id);
    } catch(e){note(e.message,true);}
  }
  $('auto').checked=localStorage.getItem('receive')!=='off';
  $('auto').onchange=()=>{
    localStorage.setItem('receive',$('auto').checked?'on':'off');
    ready();poll();
  };
  $('open').onclick=()=>{const p=choose(t('打开 PlyMotion.json','Open PlyMotion.json'),'json');if(p)void run(p);};
  init();
  window.addEventListener('unload',()=>fs.deleteFile(dir+'/ready.json'));
  ready();poll();setInterval(poll,800);
})();
