import { tr } from './i18n.ts';
import { boardGrid, paintNode, paintTransform } from './board-paint.ts';
import { COMPOSITION } from './creation.ts';
import { fadeAt, levelAt } from './audio-envelope.ts';
import type { createVideoRenderer } from './video.ts';
import type { premiereTimeline } from './premiere.ts';
import type { VideoSettings } from './types.ts';

export type Detail = 'groups' | 'pieces';
type Renderer = Awaited<ReturnType<typeof createVideoRenderer>>;
type Timeline = ReturnType<typeof premiereTimeline>;
type Key = [frame: number, x: number, y: number, scale: number, angle: number, opacity: number];
type Category = 'Board' | 'Pieces' | 'NAG' | 'Effects' | 'Marks' | 'Images' | 'Text' | 'Graphics';
type Bitmap = { file: string; width: number; height: number };
type Clip = Bitmap & { name: string; group: string; identity: string; start: number; end: number; z: number;
  keys: Key[]; text?: { value: string; size: number; color: string; font: string; weight?: number; italic?: boolean; underline?: boolean; stroke?: number; strokeColor?: string;
    align?: string; lineHeight?: number; spacing?: number } };
type Store = (kind: string, data: ArrayBuffer) => Promise<unknown>;
const round = (n: number) => Math.round(n * 10000) / 10000;

// Remove samples on straight segments without changing motion by more than a
// fraction of a pixel. Preserve both sides of a hold, even for long sequences.
export function simplifyMotion(keys: Key[], tolerance = .08) {
  if (keys.length < 2) return keys;
  if (keys.every(k => k.slice(1).every((v, i) => v === keys[0][i + 1]))) return [keys[0]];
  const keep = new Set([0, keys.length - 1]), stack = [[0, keys.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!, left = keys[a], right = keys[b];
    let worst = tolerance, split = -1;
    for (let i = a + 1; i < b; i++) {
      const u = (keys[i][0] - left[0]) / (right[0] - left[0]);
      for (let axis = 1; axis < left.length; axis++) {
        const error = Math.abs(keys[i][axis] - left[axis] - u * (right[axis] - left[axis]));
        if (error > worst) { worst = error; split = i; }
      }
    }
    if (split !== -1) { keep.add(split); stack.push([a, split], [split, b]); }
  }
  return keys.filter((_, i) => keep.has(i));
}

function surface(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h));
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error(tr('video.canvasFailed'));
  return ctx;
}

function append(keys: Key[], point: Key) {
  const last = keys.at(-1);
  if (last) {
    while (point[4] - last[4] > 180) point[4] -= 360;
    while (point[4] - last[4] < -180) point[4] += 360;
    if (keys.length > 1 && point.slice(1).every((v,i) => v === last[i+1] && v === keys.at(-2)![i+1])) keys.pop();
  }
  keys.push(point);
}

const visible = (s: CSSStyleDeclaration) => s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0;
function alpha(s: CSSStyleDeclaration) {
  const filter = /opacity\(([\d.]+)(%?)\)/.exec(s.filter);
  return +s.opacity * (filter ? Number(filter[1]) / (filter[2] ? 100 : 1) : 1);
}

export function premiereAudio(timeline: Timeline, from: number, settings: VideoSettings) {
  const step = settings.speed * 1000 / settings.fps;
  let index = 0;
  return timeline.sequence.audio.map(t => ({ name: t.name, clips: t.clips.map(c => {
    const { cue } = timeline.renders[index++];
    const at = from + c.start * step - cue.at;
    const levels: number[][] = [];
    for (let f = 0; f < c.end - c.start; f++) {
      const ms = Math.max(0, Math.min(cue.durationMs, at + f * step));
      const gain = round(fadeAt(cue, cue.durationMs, ms) * levelAt(cue, ms));
      if (levels.length >= 2 && levels.at(-1)![1] === gain && levels.at(-2)![1] === gain) levels.pop();
      levels.push([f, gain]);
    }
    if (levels.length === 2 && levels[0][1] === levels[1][1]) levels.pop();
    return { ...c, file: 'Media/Audio/' + index + '.wav', levels };
  }) }));
}

// Capture the same evaluated scene used by the movie encoder. Keep sprites in
// local space so the camera and the individual object's Motion stay independent.
export function layerRecorder(renderer: Renderer, settings: VideoSettings, detail: Detail, store: Store) {
  const { board, images, project, game } = renderer;
  const { width, height } = settings, comp = project.edits.composition ?? COMPOSITION;
  const base = Math.min(width, height) * .84, size = base * comp.scale;
  const side = Math.max(256, Math.round(Math.min(3840, Math.max(base, size)) / 2) * 2);
  const bar = Math.max(20, size * .045), gap = size * .02;
  const x = (width - size + (settings.showEvaluation ? gap + bar : 0)) / 2 + comp.x * width / 1000;
  const y = (height - size) / 2 + comp.y * height / 1000;
  const unit = side / board.clientWidth;
  const objects = new Map(project.objects.map(o => [o.id, o]));
  const clips: Clip[] = [], live = new Map<string, Clip>(), camera: Key[] = [];
  const cache = new Map<string, Bitmap>(), pending: { kind: string; canvas: HTMLCanvasElement }[] = [];
  const matrix = surface(1, 1);
  const asset = (folder: Category, key: string, make: () => CanvasRenderingContext2D) => {
    const saved = cache.get(folder + ':' + key);
    if (saved) return saved;
    const { canvas } = make(), id = cache.size + 1;
    const result = { file: 'Media/' + folder + '/' + id + '.png', width: canvas.width, height: canvas.height };
    pending.push({ kind: 'png/' + folder + '/' + id, canvas });
    cache.set(folder + ':' + key, result);
    return result;
  };
  let frame = 0;
  function add(bitmap: Bitmap, group: string, identity: string, name: string, z: number, cx: number, cy: number,
    scale = 1, angle = 0, opacity = 1, text?: Clip['text']) {
    const id = group + '/' + identity;
    let clip = live.get(id);
    if (!clip || clip.file !== bitmap.file || clip.end !== frame || clip.z !== z) {
      clip = { ...bitmap, group, name, identity, start: frame, end: frame, z, keys: [], ...(text && { text }) };
      live.set(id, clip); clips.push(clip);
    }
    append(clip.keys, [frame - clip.start, round(cx), round(cy), round(scale * 100), round(angle), round(opacity * 100)]);
    clip.end = frame + 1;
  }
  function pose(s: CSSStyleDeclaration, left: number, top: number, w: number, h: number, parent?: DOMMatrix) {
    if (parent) matrix.setTransform(parent); else matrix.resetTransform();
    matrix.translate(left, top); paintTransform(matrix, s, w, h);
    const m = matrix.getTransform(), center = m.transformPoint({ x: w/2, y: h/2 });
    return { x: center.x * unit, y: center.y * unit, scale: Math.hypot(m.a, m.b),
      angle: Math.atan2(m.b, m.a) * 180 / Math.PI, matrix: m };
  }
  function node(el: HTMLElement, left: number, top: number, ordinal: number, parent?: DOMMatrix, parentAlpha = 1, depth?: number) {
    const s = getComputedStyle(el);
    if (!visible(s)) return;
    const w = parseFloat(s.width), h = parseFloat(s.height);
    if (!(w > 0 && h > 0)) return;
    const z = depth ?? (Number(s.zIndex) || 0), a = alpha(s) * parentAlpha;
    const p = pose(s, left + el.offsetLeft, top + el.offsetTop, w, h, parent);
    const index = el.dataset.motionId || el.dataset.partId || el.dataset.layerKey || el.dataset.trackId || String(ordinal);
    if (el.matches('.badge')) {
      for (const [i, child] of [...el.children].entries()) if (child.matches('.nag-halo,.nag-ring,.nag-particle'))
        node(child as HTMLElement, 0, 0, ordinal * 1000 + i, p.matrix, a, z - .1);
      if (el.matches('.nag-particle-anchor')) return;
    }
    const piece = el.matches('.pc,.motion-piece'), nag = el.matches('.badge');
    const fx = el.matches('.nag-halo,.nag-ring,.nag-particle');
    const category = piece ? 'Pieces' : nag ? 'NAG' : fx ? 'Effects' : 'Marks';
    const item = objects.get(el.dataset.objectId ?? '');
    const group = piece ? (item?.color === 'b' ? 'Black' : 'White') : category;
    const identity = piece ? el.dataset.objectId || index : (el.dataset.sourcePly || '') + ':' + el.classList[0] + ':' + (el.closest<HTMLElement>('.sq')?.dataset.sq ?? '') + ':' + index;
    const label = piece && item ? item.initialType?.toUpperCase() + ' ' + item.initialSquare : nag ? 'NAG' : el.classList[0];
    const src = el instanceof HTMLImageElement ? el.src : el.querySelector('img')?.src;
    const content = el instanceof HTMLCanvasElement ? el.toDataURL() : el.querySelector('canvas')?.toDataURL();
    const key = [src, content, el.className, w,h, s.backgroundColor, s.color, s.borderTopColor, s.filter.replace(/opacity\([^)]+\)/g, '')].join('|');
    const ratio = Math.min(3840 / Math.max(w,h), Math.max(unit, Math.min(3, 256 / Math.max(w,h))));
    const pad = fx || piece ? 8 : 0;
    const bitmap = asset(category, key, () => {
      const ctx = surface((w+2*pad)*ratio,(h+2*pad)*ratio);
      ctx.translate(ctx.canvas.width/2,ctx.canvas.height/2); ctx.scale(ratio,ratio);
      paintNode(images,ctx,el,-w/2,-h/2,true);
      return ctx;
    });
    add(bitmap,group,identity,label,z,p.x,p.y,p.scale * unit / ratio,p.angle,a);
  }
  function title(identity: string, value: string, left: number, baseline: number, fontSize: number, color: string, max: number) {
    if (!value) return;
    const bitmap = asset('Text', JSON.stringify([identity,value]), () => {
      const font = '600 ' + fontSize + 'px ' + getComputedStyle(document.body).fontFamily;
      matrix.font = font;
      const ctx=surface(Math.min(max,matrix.measureText(value).width + 2),fontSize*1.6);
      ctx.font=font; ctx.fillStyle=color; ctx.textBaseline='middle';
      ctx.fillText(value,0,ctx.canvas.height/2,max); return ctx;
    });
    add(bitmap,'Text',identity,value,1e9,left + bitmap.width/2,baseline,1,0,1,{ value,size:fontSize,color,font:'',weight:600 });
  }

  async function capture(at: number) {
    frame = at;
    if (!at) {
      const bg = asset('Graphics','background', () => {
        const ctx = surface(width,height); ctx.fillStyle = comp.background; ctx.fillRect(0,0,width,height); return ctx;
      });
      add(bg,'Background','base','Background',-1e7,width/2,height/2);
      const baseImage = asset('Board','board',() => {
        const ctx = surface(side,side); ctx.scale(unit,unit);
        boardGrid(board,ctx,images).flush(); return ctx;
      });
      add(baseImage,'Board','grid','Board',0,side/2,side/2);
      const coords = asset('Board','coordinates',() => {
        const ctx = surface(side,side); ctx.scale(unit,unit);
        board.querySelectorAll<HTMLElement>('.coord').forEach(el => {
          const sq=el.parentElement!;paintNode(images,ctx,el,sq.offsetLeft+el.offsetLeft,sq.offsetTop+el.offsetTop);
        });
        return ctx;
      });
      add(coords,'Coordinates','coords','Coordinates',.1,side/2,side/2);
    }
    const root = getComputedStyle(board), cp = pose(root,0,0,board.clientWidth,board.clientHeight);
    append(camera,[at,round(cp.x),round(cp.y),round(cp.scale*100),round(cp.angle),round(alpha(root)*100)]);
    let index = 0;
    for (const child of [...board.children] as HTMLElement[]) {
      if (child.matches('.board-overlay')) continue;
      if (!child.matches('.sq')) { node(child,0,0,index++); continue; }
      if (child.matches('.hl')) {
        const s=getComputedStyle(child,'::after');
        if (visible(s)) {
          const bitmap=asset('Marks',s.backgroundColor,() => {
            const ctx=surface(128,128);ctx.fillStyle=s.backgroundColor;ctx.fillRect(0,0,128,128);return ctx;
          });
          add(bitmap,'Marks','hl'+child.dataset.sq,'Highlight',.2,unit*(child.offsetLeft+child.offsetWidth/2),
            unit*(child.offsetTop+child.offsetHeight/2),side/1024,0,+s.opacity);
        }
      }
      for (const el of [...child.children] as HTMLElement[]) if (!el.matches('.coord')) node(el,child.offsetLeft,child.offsetTop,index++);
    }
    const { screen,move,evaluation } = renderer.current();
    for (const {o,alpha:opacity,z} of screen?.items ?? []) {
      const box=renderer.measure(o), k=o.scale ?? 1, angle=o.rotation*Math.PI/180;
      const dx=box.left+box.width/2,dy=box.top+box.height/2;
      const text=o.kind==='text' ? {value:o.text, size:o.fontSize*width/1000, color:o.color,font:o.fontFamily||'',
        weight:o.fontWeight,italic:o.italic,underline:o.underline,stroke:(o.strokeWidth??0)*width/1000,strokeColor:o.strokeColor,
        align:o.align,lineHeight:o.lineHeight,spacing:(o.letterSpacing??0)*width/1000} : undefined;
      const bitmap=asset(text?'Text':'Images',o.id,()=>{
        const w=Math.max(1,box.width/k+4),h=Math.max(1,box.height/k+4);
        const ratio=Math.min(1,4096/Math.max(w,h));
        const ctx=surface(w*ratio,h*ratio);
        ctx.translate(ctx.canvas.width/2,ctx.canvas.height/2);ctx.scale(ratio/k,ratio/k);
        ctx.translate(-dx,-dy);ctx.rotate(-angle);ctx.translate(-box.x,-box.y);box.paint(1,ctx);return ctx;
      });
      add(bitmap,text?'Text':'Images',o.id,text?.value || 'Image',z,box.x+dx*Math.cos(angle)-dy*Math.sin(angle),
        box.y+dy*Math.cos(angle)+dx*Math.sin(angle),k/Math.min(1,4096/Math.max(box.width/k+4,box.height/k+4)),o.rotation,opacity,text);
    }
    const font=Math.max(12,Math.round(Math.min(width,height)*.02)),offset=Math.min(font*1.7,(height-base)/4);
    if(settings.showNames){
      title('upper', game.headers[project.output.flip?'White':'Black'],x,y-offset,font,'#e9efeb',size);
      title('lower', game.headers[project.output.flip?'Black':'White'],x,y+size+offset,font,'#e9efeb',settings.showMove?size*.55:size);
    }
    if(settings.showMove && move) {
      const label=move.moveNo+(move.color==='w'?'. ':'... ')+move.san;
      matrix.font='600 '+font+'px '+getComputedStyle(document.body).fontFamily;
      title('move',label,x+size-Math.min(size*.4,matrix.measureText(label).width),y+size+offset,font,'#b9e583',size*.4);
    }
    if(settings.showEvaluation) {
      const barX=x-gap-bar, f=project.output.flip, white=evaluation?.white ?? .5, label=evaluation?.label ?? '—';
      const score=asset('Graphics','score'+Math.round(size*white)+'/'+label,()=>{
        const c=surface(bar,size); c.fillStyle='#3a3835';c.fillRect(0,0,bar,size);
        c.fillStyle='#f8f8f8';c.fillRect(0,f?0:size*(1-white),bar,size*white);
        const n=Math.max(8,Math.round(bar*.38)); c.font='700 '+n+'px '+getComputedStyle(document.body).fontFamily; c.textBaseline='middle';c.textAlign='center';
        c.fillStyle=white>=.5?'#262522':'#f8f8f8'; c.fillText(label,bar/2,(white>=.5?f:!f)?n:size-n,bar-2);return c;
      });
      add(score,'Graphics','evaluation','Evaluation',1e9 - 1,barX+bar/2,y+size/2);
    }
    for (const {canvas,kind} of pending) {
      const png = await new Promise<Blob>((ok,fail)=>canvas.toBlob(b=>b?ok(b):fail(new Error(tr('video.frameFailed')))));
      await store(kind,await png.arrayBuffer());
    }
    pending.length=0;
  }
  return { capture, finish(frames: number) {
    for (const c of clips) {
      if (['Background','Board','Coordinates'].includes(c.group)) c.end=frames;
      c.keys=simplifyMotion(c.keys);
    }
    return {version:1,detail,width,height,fps:settings.fps,frames,side,
      placement:[0,round(x+size/2),round(y+size/2),round(100*size/side),comp.rotation,100],
      camera:simplifyMotion(camera),clips};
  }};
}
