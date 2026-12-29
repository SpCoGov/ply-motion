import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, projectPlans, projectSounds, regenerateProject, serializeProject } from '../web/lib/project.ts';
import { applyEdit, editedProject, effectTrack, propertyTrack } from '../web/lib/editing.ts';
import { animationBatch, applyBatch } from '../web/lib/animation-batch.ts';
import { captureRule, decodeLibrary, encodeLibrary, libraryKey, styleChoices } from '../web/lib/animation-presets.ts';
import { nagParticleId, nagPresetId } from '../web/lib/nag-presets.ts';
import { motionPreset } from '../web/lib/move-presets.ts';
import { timeMap } from '../web/lib/playback.ts';
import { editor, load, menu, save } from './editor-fixture.mjs';

const fixture = defaults => createProject(parsePgn('1. e4! e5? 2. Nf3! Nc6? 3. Bb5! a6 *'), { animationDefaults: defaults });
const clips = (p, effect) => editedProject(p).clips.filter(c => c.effect === effect && c.durationMs && !c.hidden);
const badge = (p, i, phase = 'nag') => {
  const segment = p.segments[i], target = segment.snapshot.pieces[0].to;
  const c = editedProject(p).clips.find(c => c.moveId === segment.id && c.effect === phase);
  return [nagPresetId(phase, c.motions?.['badge:' + target]), nagParticleId(c.motions || {})];
};
const batch = (p,rule,opts={}) => applyEdit(p,e => applyBatch(e,animationBatch(p,rule,{ scope:'all',...opts })));

test('defaults stay dormant until generation, target rating and phase, survive files and yield to manual overrides', () => {
  const rules = [
    { effect:'nag', style:'spin', particles:'dust' },
    { effect:'nag', nag:'great', style:'impact' },
    { effect:'nag-exit', nag:'great', style:'fade', particles:'orbit' },
  ];
  const orig = fixture();
  const configured = applyEdit(orig,e => { e.animationDefaults = rules; });
  assert.deepEqual(editedProject(configured).clips, editedProject(orig).clips);
  const partial = regenerateProject(parseProject(serializeProject(configured)), {moveId:orig.segments[0].id});
  assert.deepEqual(badge(partial,0),['impact','dust']);
  assert.deepEqual(badge(partial,1),['default','none']);
  const full = regenerateProject(partial);
  assert.deepEqual(badge(full,1),['spin','dust']);
  assert.deepEqual(badge(full,0,'nag-exit'),['fade','orbit']);
  assert.deepEqual(badge(full,1,'nag-exit'),['default','none']);
  assert.deepEqual(badge(fixture(rules),0),['impact','dust']);
  const first = clips(full,'nag')[0];
  const hand = applyEdit(full, e => { e.clips[first.id].durationMs = 540; });
  assert.equal(hand.edits.clips[first.id].animationSource,undefined);
  const other = applyEdit(hand,e=>{e.animationDefaults=[{effect:'nag',style:'rise'}]});
  const rebuilt = regenerateProject(parseProject(serializeProject(other)));
  assert.deepEqual(badge(rebuilt,0),['impact','dust']);
  assert.deepEqual(badge(rebuilt,1),['rise','none']);
  assert.equal(rebuilt.edits.clips[first.id].durationMs,540);
  assert.deepEqual(badge(full,0),['impact','dust']);
});

test('adding, changing and clearing a manual rating uses current defaults and leaves other moves intact', () => {
  const p=fixture([{effect:'nag',nag:'great',style:'rise'},{effect:'nag-exit',nag:'blunder',style:'shrink'}]);
  const id=p.segments.at(-1).id;
  const manual=(p,nag)=>applyEdit(p,e=>{e.annotations={[id]:{nag}}});
  const added=manual(p,'great');
  assert.deepEqual(badge(added,5),['rise','none']);
  const next=manual(added,'blunder');
  assert.deepEqual(badge(next,5),['default','none']);
  assert.deepEqual(badge(next,5,'nag-exit'),['shrink','none']);
  assert.deepEqual(manual(next,null).edits.clips,p.edits.clips);
  assert.deepEqual(badge(next,0),['rise','none']);
});

test('batch honors inherited, phase, property and V row locks, skips hand edits and preserves copies by default', () => {
  const p=fixture(), rows=clips(p,'nag');
  const locked=applyEdit(p,e=>{
    e.trackStates={ [effectTrack(rows[0].objectId,'nag')]:{locked:true},
      [propertyTrack(rows[1].objectId,'opacity')]:{locked:true}, [rows[2].objectId]:{locked:true} };
    e.visualLayers=[{band:'badge',keys:[rows[3].moveId+'/nag'],locked:true}];
    e.clips[rows[4].id]={durationMs:431};
    e.copies.push({id:'copy:one',sourceId:rows[4].id,startMs:10,durationMs:170});
  });
  const rule={effect:'nag',style:'pop',particles:'burst'};
  const counts=animationBatch(locked,rule,{scope:'all'});
  assert.deepEqual([counts.changes.size,counts.locked,counts.manual],[0,4,2]);
  const changed=batch(locked,rule,{includeManual:true});
  for(const c of rows.slice(0,4)) assert.equal(changed.edits.clips[c.id],undefined);
  assert.equal(changed.edits.clips[rows[4].id].durationMs,431);
  assert.deepEqual(badge(changed,4),['pop','burst']);
  assert.equal(nagParticleId(changed.edits.clips['copy:one'].motions),'burst');
  assert.deepEqual(parseProject(serializeProject(changed)).edits,changed.edits);
});

test('regeneration preserves previous automatic animation on a locked badge row when the rule changes or is cleared', () => {
  const base = fixture([{effect:'nag',style:'spin',particles:'dust'}]);
  const locked = applyEdit(base, edits => {
    edits.visualLayers = [{band:'badge',keys:[base.segments[0].id+'/nag'],locked:true}];
    edits.animationDefaults = [{effect:'nag',style:'pop'}];
  });
  const rebuilt = regenerateProject(locked);
  assert.deepEqual(badge(rebuilt,0),['spin','dust']);
  assert.deepEqual(badge(rebuilt,1),['pop','none']);
  const cleared = regenerateProject(applyEdit(rebuilt, edits => {delete edits.animationDefaults;}));
  assert.deepEqual(badge(cleared,0),['spin','dust']);
  assert.deepEqual(badge(cleared,1),['default','none']);
});

test('selection and half-open In/Out are based on absolute starts, independent of the audio or project speed', () => {
  const p=fixture(), rows=clips(p,'move'), map=timeMap(editedProject(p).segments);
  const start=i=>map.ranges[i].start+rows[i].startMs;
  const marked=applyEdit(p,e=>{e.workArea={inMs:start(1),outMs:start(4)}});
  const rule={effect:'move',style:'hop'};
  const inRange=batch(marked,rule,{scope:'range'});
  assert.deepEqual(Object.keys(inRange.edits.clips),rows.slice(1,4).map(c=>c.id));
  const selected=batch(inRange,{...rule,style:'spin'},{scope:'selected',selected:[rows[1].id,rows[5].id]});
  for(const i of [1,2,3,5]){
    const c=clips(selected,'move')[i];
    assert.equal(motionPreset(c.motions['motion-piece:'+c.objectId],c.params.piece),[1,5].includes(i)?'spin':'hop');
  }
  assert.deepEqual(marked.edits.workArea,selected.edits.workArea);
});

test('portable keyframes follow the new destination, preserve local timing, and can leave existing axis keys intact', () => {
  const p=fixture(), rows=clips(p,'move');
  const src=batch(p,{effect:'move',style:'hop',durationMs:650},{scope:'selected',selected:[rows[0].id]});
  assert.equal(projectSounds(src)[0].at,750);
  const hand=applyEdit(src,e=>{
    e.clips[rows[0].id].motions['motion-piece:'+rows[0].objectId].tracks={rotation:[{time:.3,value:35,easing:'linear'}]};
  });
  const rule=captureRule(clips(hand,'move')[0],hand.segments[0]);
  const lib={presets:[{name:'Jump',rule}],defaults:[]};
  const file=encodeLibrary(lib);
  assert.ok(!file.includes('piece:w:'));
  const target=decodeLibrary(file).presets[0].rule;
  const changed=batch(hand,target,{sourceId:rows[0].id});
  const knight=clips(changed,'move')[2];
  const m=knight.motions['motion-piece:'+knight.objectId];
  assert.deepEqual([m.frames.at(-1).x,m.frames.at(-1).y],[-1,-2]);
  assert.equal(m.tracks.rotation[0].value,35);
  assert.equal(knight.durationMs,650);
  const result=batch(changed,{effect:'move',style:'glide',keepKeys:true},{includeManual:true});
  assert.equal(result.edits.clips[knight.id].motions['motion-piece:'+knight.objectId].tracks.rotation[0].value,35);
  assert.equal(result.edits.clips[knight.id].durationMs,650);
  assert.deepEqual(parseProject(serializeProject(result)).edits,result.edits);
});

test('invalid preset files cannot inject arbitrary properties, unsupported styles or malformed keyframes', () => {
  const lib={presets:[],defaults:[{effect:'nag',nag:'great',style:'spin'}]};
  const input=JSON.parse(encodeLibrary(lib));
  for(const patch of [{style:'constructor'},{effect:'sound'},{nag:'wrong'},{durationMs:-1},{durationMs:60001},{easing:[2,0,0,1]},
    {style:'custom',motions:{'badge:target':{frames:[],easing:'linear'}}},{style:'custom',motions:{other:{}}},{extra:true}])
    assert.throws(()=>decodeLibrary(JSON.stringify({...input,defaults:[{...lib.defaults[0],...patch}]})));
  assert.throws(()=>decodeLibrary(JSON.stringify({...input,version:5})));
  assert.throws(()=>decodeLibrary(JSON.stringify({...input,defaults:[...lib.defaults,...lib.defaults]})));
  assert.deepEqual(decodeLibrary(encodeLibrary(lib)),lib);
});

test('preset families map to real scene elements and generated plans survive serialization', () => {
  const sample=createProject(parsePgn('1. f3 e5 2. g4 Qh4# 0-1'));
  for(const [project,effect] of [[sample,'king-fall'],[sample,'hit'],[sample,'check'],[sample,'relation-square'],[sample,'relation-exit'],
    [sample,'result'],[sample,'winner'],[createProject(parsePgn('1. e4 d5 2. exd5 *')),'capture'],
    [createProject(parsePgn('[SetUp "1"]\n[FEN "7k/1P6/8/8/8/8/8/5K2 w - - 0 1"]\n\n1. b8=Q+ *')),'promotion']]){
    for(const style of Object.keys(styleChoices(effect))){
      const out=parseProject(serializeProject(batch(project,{effect,style})));
      assert.ok(projectPlans(out).some(p=>p.events.some(e=>e.type===effect&&Object.keys(e.motions||{}).length)),effect);
    }
  }
});

const controls = page => {
  const dialog=page.locator('dialog.animation-presets');
  const button=name=>dialog.getByRole('button',{name,exact:true});
  const option=name=>dialog.getByRole('combobox',{name,exact:true});
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  const close=async()=>{await button('关闭').click();await dialog.waitFor({state:'detached'})};
  return {dialog,button,option,item,close};
};

test('NAG right-click saves a custom preset, applies to similar clips, undoes once, exports and reimports',async t=>{
  const page=await editor(t), p=fixture();
  await load(page,p);
  const {dialog,button,option,item,close}=controls(page);
  const bar=page.locator('[data-annotation-key$="/nag"]').first();
  await bar.click({button:'right'});await item('保存为动画预设…').click();
  await option('动效预设').selectOption('impact');
  await option('粒子特效').selectOption('orbit');
  await dialog.getByLabel('预设名称').fill('Impact');
  await button('保存动画预设').click();
  await bar.click({button:'right'});await item('应用到同类片段…').click();
  await option('动效预设').selectOption({label:'Impact'});
  await dialog.getByLabel('时长（秒）').fill('.65');
  assert.match(await dialog.locator('.preset-info').innerText(),/将修改 2 个片段/);
  await button('应用').click();
  const saved=await save(page);
  assert.deepEqual(badge(saved,2),['impact','orbit']);
  assert.deepEqual(badge(saved,0),['default','none']);
  assert.equal(saved.edits.clips[clips(saved,'nag')[2].id].durationMs,650);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits.clips,{});
  await menu(page,'设置','动画预设…');
  const [download]=await Promise.all([page.waitForEvent('download'),button('导出预设').click()]);
  const buffer=await readFile(await download.path());
  assert.equal(decodeLibrary(buffer.toString()).presets[0].name,'Impact');
  await close();
  await page.evaluate(k=>localStorage.removeItem(k),libraryKey);
  await menu(page,'时间线','批量修改动画…');
  const file=dialog.locator('input[type=file]');
  await file.setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from('{}')});
  await dialog.getByRole('alert').waitFor();
  assert.equal(await page.evaluate(k=>localStorage.getItem(k),libraryKey),null);
  await file.setInputFiles({name:'set.json',mimeType:'application/json',buffer});
  await dialog.locator('.preset-confirm').getByRole('button',{name:'导入'}).click();
  await option('动效预设').selectOption({label:'Impact'});
  assert.equal(await option('粒子特效').inputValue(),'orbit');
});

test('project and computer defaults are separate and all previews can play without editing the open file',async t=>{
  const page=await editor(t), p=fixture();
  await load(page,p);
  const {dialog,button,option,close}=controls(page);
  await menu(page,'设置','动画预设…');
  await option('着法评价').selectOption('great');
  await option('动效预设').selectOption('rise');
  await button('保存默认值').click();
  await option('应用范围').selectOption('future');
  await option('动效预设').selectOption('spin');
  await button('保存默认值').click();
  await button('预览动画').click();
  for (const value of await option('动画类型').locator('option').evaluateAll(opts=>opts.map(o=>o.value))){
    await option('动画类型').selectOption(value);
    await dialog.locator('.export-board .pc').first().waitFor();
    assert.equal(await dialog.getByRole('alert').count(),0,value);
  }
  await close();
  const saved=await save(page);
  assert.equal(saved.edits.animationDefaults[0].style,'rise');
  assert.deepEqual(saved.edits.clips,{});
  assert.equal((await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),libraryKey)).defaults[0].style,'spin');
  await page.reload();
  await page.locator('.editor-shell').waitFor();
  await menu(page,'设置','动画预设…');
  await option('着法评价').selectOption('great');
  assert.equal(await option('动效预设').inputValue(),'spin');
});
