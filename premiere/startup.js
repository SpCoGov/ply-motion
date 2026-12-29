// Launching Premiere on its own never opens the panel. The visible panel
// alone handles project requests, settings, acknowledgments and progress.
(function () {
  'use strict';
  const {cep,dir,exists,read,current}=window.PlyMotionBridge;
  const ticket=dir+'/open.json', ready=dir+'/ready.json';
  let consumed='', lastAttempt=0;
  function poll() {
    try {
      if(!exists(ticket)) return;
      const q=read(ticket);
      if(!current(q,120000) || !/^\d+-\d+$/.test(q.id) || consumed===q.id) return;
      if(exists(ready) && current(read(ready),5000)){consumed=q.id;return;}
      if(Date.now()-lastAttempt<6000) return;
      lastAttempt=Date.now();
      cep.requestOpenExtension('studio.plymotion.bridge.panel','');
    } catch (_) {
      // On startup the host may still be initializing, or replacing a file.
    }
  }
  poll();setInterval(poll,900);
})();
