// Pure timeline builder, shared by CEP and the headless interoperability tests.
(function (root) {
  'use strict';
  const names = ['Background','Board','Coordinates','White','Black','Marks','NAG','Effects','Images','Text','Graphics'];
  const screen = ['Background','Images','Text','Graphics'];
  const esc = s => String(s).replace(/[\x00-\x1f\ufffe\uffff]/g,' ').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const escName = s=>String(s).replace(/[\x00-\x1f\ufffe\uffff]/g,' ').trim().slice(0,100);
  const url = path => {
    const p=path.replace(/\\/g,'/');
    const prefix=p.startsWith('//')?'file://':'file://localhost/';
    return prefix+p.replace(/^\/+/,'').split('/').map((s,i)=>!i && /^[a-z]:$/i.test(s)?s:encodeURIComponent(s)).join('/');
  };
  function check(value) { if (!value) throw Error('Invalid PlyMotion timeline'); }
  function validate(p) {
    const n = v => Number.isInteger(v) && v>0 && v<=8192;
    const span = c => Number.isInteger(c.start) && Number.isInteger(c.end) && c.start>=0 && c.start<c.end && c.end<=p.frames;
    const keys = (list, length, count) => {
      check(Array.isArray(list) && list.length && list[0][0]===0);
      list.forEach((k,i)=>check(Array.isArray(k) && k.length===count && k.every(Number.isFinite) && Number.isInteger(k[0])
        && k[0]<length && (!i || k[0]>list[i-1][0])));
    };
    check(p.version===1 && ['groups','pieces'].includes(p.detail) && n(p.width) && n(p.height) && n(p.side)
      && [24,25,30,50,60].includes(p.fps) && Number.isInteger(p.frames) && p.frames>0 && p.frames<=p.fps*600+1);
    keys(p.camera,p.frames,6); keys([p.placement],p.frames,6);
    for (const c of p.clips) {
      check(span(c) && names.includes(c.group) && n(c.width) && n(c.height) && Number.isFinite(c.z)
        && typeof c.name==='string' && typeof c.identity==='string' && typeof c.file==='string'
        && /^Media\/(Board|Pieces|NAG|Effects|Marks|Images|Text|Graphics)\/[1-9]\d*\.png$/.test(c.file));
      if (c.text) check(c.group==='Text' && c.file.startsWith('Media/Text/') && typeof c.text.value==='string' && Number.isFinite(c.text.size));
      keys(c.keys,c.end-c.start,6);
    }
    for (const t of p.audio) for (const c of t.clips) {
      check(span(c) && typeof c.file==='string' && /^Media\/Audio\/[1-9]\d*\.wav$/.test(c.file));
      keys(c.levels,c.end-c.start,2);
    }
    for (const b of p.moves.concat(p.beats)) check(Number.isInteger(b.start) && b.start>=0 && b.start<p.frames);
  }

  // Reuse a lane only when its previous clip has finished. Keep one stable
  // lane per physical piece, including the resting and moving sprite.
  const family = group => group==='Effects'?'NAG':group;
  function lanes(list) {
    const tracks=[];
    for (const c of list.slice().sort((a,b)=>a.z-b.z || a.start-b.start)) {
      const piece=c.group==='White' || c.group==='Black';
      const key=piece || c.group==='Text'?c.group+' '+c.identity:c.group;
      // NAG/particle z-indices grow with ply number. Reuse their tracks
      // between moves without crossing live clips or a different layer.
      let track=piece || c.group==='Text'?tracks.find(t=>t.key===key && t.end<=c.start && t.z===c.z):undefined;
      if (!piece && c.group!=='Text') for (let i=tracks.length-1;i>=0;i--) {
        const t=tracks[i];
        if (family(t.group)!==family(c.group) || (t.z!==c.z && t.end>c.start)) break;
        if (t.key===key && t.end<=c.start) track=t;
      }
      if (!track) {
        track={key,group:c.group,z:c.z,end:0,name:piece?c.group+' '+c.name:c.group,clips:[]};
        tracks.push(track);
      }
      track.clips.push(c);track.end=c.end;track.z=c.z;
    }
    return tracks;
  }

  function graph(p) {
    validate(p);
    const seqs=[], side=p.side;
    function sequence(label, tracks, main=false) {
      const seq={id:'seq-'+(seqs.length+1),name:'PM '+(seqs.length+1)+' '+label, tracks, width:main?p.width:side, height:main?p.height:side,
        audio:main?p.audio:[], markers:main?p.moves.concat(p.beats).sort((a,b)=>a.start-b.start):[]};
      seqs.push(seq); return seq;
    }
    function nest(group, seq, z, keys) {
      return {name:seq.name,group,identity:seq.name,start:0,end:p.frames,z,seq,
        keys:keys || [[0,side/2,side/2,100,0,100]]};
    }
    const overlays=p.clips.filter(c=>screen.includes(c.group));
    const splits=[...new Set(overlays.map(c=>c.z))].sort((a,b)=>a-b);
    const boards=new Map();
    for (const c of p.clips.filter(c=>!screen.includes(c.group)).sort((a,b)=>a.z-b.z)) {
      const band=splits.filter(z=>z<c.z).length;
      if (!boards.has(band)) boards.set(band,[]);
      boards.get(band).push(c);
    }
    for (const list of boards.values()) {
      let items=list;
      if (p.detail==='groups') {
        // Group only consecutive planes, preserving manual layer reordering.
        items=[];
        for(let i=0;i<list.length;) {
          const c=list[i];let j=i+1;
          while(j<list.length && family(list[j].group)===family(c.group)) j++;
          const run=list.slice(i,j);
          if (['White','Black','NAG','Marks','Effects'].includes(c.group) && run.length>1)
            items.push(nest(family(c.group),sequence(family(c.group),lanes(run)),c.z));
          else items.push(...run);
          i=j;
        }
      }
      const board=sequence('Board',lanes(items));
      const shot=sequence('Camera',lanes([nest('Camera',board,0,p.camera)]));
      overlays.push(nest('Scene',shot,list[0].z,[p.placement]));
    }
    const main=sequence(escName(p.name || 'PlyMotion'),lanes(overlays),true);
    const assets=[...new Set(p.clips.map(c=>c.file).concat(...p.audio.map(t=>t.clips.map(c=>c.file))))];
    return {main,seqs,assets};
  }

  function build(p, folder) {
    const {main,seqs,assets}=graph(p);
    const rate='<rate><timebase>'+p.fps+'</timebase><ntsc>FALSE</ntsc></rate>';
    const tc='<timecode>'+rate+'<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>';
    const picture=(w,h)=>'<samplecharacteristics>'+rate+'<width>'+w+'</width><height>'+h+'</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>';
    const pcm='<samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics>';
    const seen=new Map();
    let uid=0;
    function file(c,audio) {
      if (seen.has(c.file)) return '<file id="'+seen.get(c.file)+'"/>';
      const id='file-'+(seen.size+1);
      seen.set(c.file,id);
      const body=audio?'<audio>'+pcm+'<channelcount>2</channelcount></audio>':'<video>'+picture(c.width,c.height)+'<stillframe>TRUE</stillframe></video>';
      return '<file id="'+id+'"><name>'+esc(c.file.split('/').slice(-2).join('-'))+'</name><pathurl>'+esc(url(folder+'/'+c.file))+'</pathurl>'+rate+
        '<duration>'+(audio?c.end-c.start:p.frames)+'</duration>'+tc+'<media>'+body+'</media></file>';
    }
    const info=c=>'<name>'+esc(c.name)+'</name><enabled>TRUE</enabled><duration>'+(c.end-c.start)+'</duration>'+rate+
      '<start>'+c.start+'</start><end>'+c.end+'</end><in>0</in><out>'+(c.end-c.start)+'</out>';
    function sequence(seq) {
      const id=seq.id;
      let xml='<sequence id="'+id+'"><name>'+esc(seq.name)+'</name><duration>'+p.frames+'</duration>'+rate+tc+
        '<media><video><format>'+picture(seq.width,seq.height)+'</format>';
      for(const track of seq.tracks) {
        xml+='<track><name>'+esc(track.name)+'</name>';
        for (const c of track.clips) {
          xml+='<clipitem id="clip-'+(++uid)+'">'+info(c)+(c.seq?'<sequence id="'+c.seq.id+'"/>':'<stillframe>TRUE</stillframe>'+file(c,false))+'</clipitem>';
        }
        xml+='<enabled>TRUE</enabled><locked>FALSE</locked></track>';
      }
      xml+='</video><audio><numOutputChannels>2</numOutputChannels><format>'+pcm+'</format>';
      seq.audio.forEach((t,i)=>{
        for(let ch=0;ch<2;ch++) {
          xml+='<track currentExplodedTrackIndex="'+ch+'" totalExplodedTrackCount="2" premiereTrackType="Stereo"><name>'+esc(t.name)+'</name>';
          t.clips.forEach((c,k)=>{
            const prefix='audio-'+i+'-'+k+'-';
            xml+='<clipitem id="'+prefix+ch+'" premiereChannelType="stereo">'+info(c)+file(c,true)+
              '<sourcetrack><mediatype>audio</mediatype><trackindex>'+(ch+1)+'</trackindex></sourcetrack>';
            for(let l=0;l<2;l++) xml+='<link><linkclipref>'+prefix+l+'</linkclipref><mediatype>audio</mediatype><trackindex>'+
              (i*2+l+1)+'</trackindex><clipindex>'+(k+1)+'</clipindex><groupindex>1</groupindex></link>';
            xml+='</clipitem>';
          });
          xml+='<outputchannelindex>'+(ch+1)+'</outputchannelindex></track>';
        }
      });
      xml+='</audio></media>';
      for (const b of seq.markers) xml+='<marker><name>'+esc(b.name)+'</name><in>'+b.start+'</in><out>-1</out></marker>';
      return xml+'</sequence>';
    }
    const xml='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5"><project><name>PlyMotion</name><children>'+seqs.map(sequence).join('')+'</children></project></xmeml>';
    const actions=[];
    for (const seq of seqs) {
      [seq.tracks,seq.audio].forEach((tracks,audio)=>tracks.forEach((t,track)=>t.clips.forEach((c,clip)=>{
        actions.push({seq:seq.name,audioCount:seq.audio.length,width:seq.width,height:seq.height,track,clip,audio,trackName:t.name,
          start:c.start,end:c.end,name:c.name,nest:c.seq && c.seq.name,file:c.file,keys:audio?c.levels:c.keys,text:c.text,bitmapHeight:c.height});
      })));
    }
    return {xml,main:main.name,actions,assets};
  }
  root.PlyMotion={build,graph};
})(typeof window==='undefined'?globalThis:window);
