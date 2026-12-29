// Shared by the invisible startup extension and the visible panel. The channel
// is per Premiere installation, even when different versions are open together.
(function () {
  'use strict';
  const cep=window.__adobe_cep__, fs=window.cep.fs;
  const slash=s=>s.replace(/\\/g,'/').replace(/\/$/,'');
  function systemPath(key) {
    const raw=cep.getSystemPath(key);
    if (!raw) return '';
    const path=slash(raw).replace(/^file:\/\/\//i,'').replace(/^\/([A-Za-z]:)/,'$1');
    try {return decodeURIComponent(path);} catch (_) {return path;}
  }
  const target=systemPath('hostApplication').replace(/\/[^/]+\.exe$/i,'').toLowerCase();
  const data=systemPath('userData');
  let hash=0;
  for (let i=0;i<target.length;i++) hash=(Math.imul(31,hash)+target.charCodeAt(i))>>>0;
  const dir=data+'/PlyMotion/PremiereBridge/pr-'+('00000000'+hash.toString(16)).slice(-8);
  const exists=path=>fs.stat(path).err===0;
  const read=path=>{const r=fs.readFile(path);if(r.err)throw Error('Cannot read '+path);return JSON.parse(r.data);};
  const write=(path,s)=>{if(fs.writeFile(path,s).err)throw Error('Cannot write '+path);};
  function current(q,ttl) {
    return !!target && q && q.version===2 && q.target===target && Number.isFinite(q.time) && Math.abs(Date.now()-q.time)<ttl;
  }
  function init(){
    for (const path of [data+'/PlyMotion',data+'/PlyMotion/PremiereBridge',dir]) if (!exists(path)) fs.makedir(path);
  }
  window.PlyMotionBridge={cep,fs,slash,target,dir,exists,read,write,current,init};
})();
