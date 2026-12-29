import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, projectPlans, projectSounds, projectTimeMap, regenerateProject, serializeProject } from '../web/lib/project.ts';
import { applyEdit, editedProject, effectTrack, propertyTrack } from '../web/lib/editing.ts';
import { switchBatch, switchContext, applySwitchBatch } from '../web/lib/effect-batch.ts';
import { effectEnabled, switchIds } from '../web/lib/effect-switches.ts';
import { decodeLibrary, encodeLibrary, libraryKey } from '../web/lib/animation-presets.ts';
import { editor, load, menu, save, seekMs, verifyExportFrame } from './editor-fixture.mjs';

const fixture=(extra={})=>createProject(parsePgn('1. e4! e5? 2. Nf3! Nc6? 3. Bb5! a6 *'),extra);
const effects=[{effect:'nag',style:'spin',particles:'dust'},{effect:'nag-exit',style:'fade',particles:'burst'}];
const choose=(project,keys,changes={})=>switchBatch(switchContext(project),{
  action:'off',scope:'all',selected:new Set(),includeManual:false,keys,...changes,
});
const apply=(project,keys,changes)=>applyEdit(project,e=>applySwitchBatch(e,choose(project,keys,changes)));
const selected=(project,...plies)=>new Set(plies.map(ply=>project.segments[ply-1].id));
const reload=p=>parseProject(serializeProject(p));
const flags=(project,key)=>project.segments.map(s=>effectEnabled(project,s.ply,key));
const event=(project,ply,key)=>projectPlans(project)[ply-1].events.find(e=>e.type===key);

test('new defaults only affect generation, move overrides survive regeneration and restore to the generated setting',()=>{
  const original=fixture();
  const config=applyEdit(original,e=>{e.effectDefaults=['nag','defense']});
  assert.deepEqual(projectPlans(config),projectPlans(original));
  const one=regenerateProject(config,{moveId:original.segments[0].id});
  assert.deepEqual(flags(one,'nag'),[false,true,true,true,true,true]);
  const fresh=fixture({effectDefaults:['nag','defense']});
  assert.ok(flags(fresh,'nag').every(v=>!v));
  const project=apply(fresh,['nag','hit'],{action:'only',selected:selected(fresh,2,4)});
  for(const key of ['nag','hit'])assert.deepEqual(flags(project,key),[false,true,false,true,false,false]);
  const rebuilt=regenerateProject(reload(applyEdit(project,e=>{e.effectDefaults=['hit']})));
  assert.deepEqual(flags(rebuilt,'nag'),flags(project,'nag'));
  assert.deepEqual(flags(rebuilt,'hit'),flags(project,'hit'));
  assert.ok(flags(rebuilt,'defense').every(Boolean));
  assert.deepEqual(flags(apply(rebuilt,['nag','hit'],{action:'restore'}),'nag'),flags(original,'nag'));
  assert.ok(flags(apply(rebuilt,['nag','hit'],{action:'restore'}),'hit').every(v=>!v));
  assert.ok(!choose(project,['nag'],{action:'only'}).count);
  assert.ok(!choose(project,['nag'],{scope:'except'}).count);
});

test('independent attack, defense and impact controls leave all clocks and clip data intact',()=>{
  const p=fixture(), disabled=apply(p,['attack']);
  const paths=(p,kind)=>projectPlans(p).flatMap(plan=>plan.events).filter(e=>e.relation?.kind===kind && ['relation-square','relation-exit'].includes(e.type));
  assert.ok(paths(disabled,'attack').length && paths(disabled,'defense').length);
  assert.ok(paths(disabled,'attack').every(e=>e.hidden));
  assert.ok(paths(disabled,'defense').every(e=>!e.hidden));
  assert.ok(!event(disabled,3,'hit').hidden);
  const inverted=apply(apply(disabled,['defense','hit']),['attack'],{action:'on'});
  assert.ok(paths(inverted,'defense').every(e=>e.hidden));
  assert.ok(paths(inverted,'attack').every(e=>!e.hidden));
  assert.ok(event(inverted,3,'hit').hidden);
  const basic=reload(apply(inverted,switchIds));
  assert.deepEqual(projectTimeMap(basic),projectTimeMap(p));
  assert.deepEqual(projectSounds(basic),projectSounds(p));
  assert.deepEqual(editedProject(basic).clips,editedProject(p).clips);
  assert.ok(projectPlans(basic).every(plan=>plan.events.filter(e=>['move','land','settle'].includes(e.type)).every(e=>!e.hidden)));
  assert.deepEqual(projectPlans(apply(basic,switchIds,{action:'restore'})),projectPlans(p));
});

test('work area, inverse selection, inherited and V locks, hand edits, and preserved custom keys',()=>{
  const base=fixture({animationDefaults:effects});
  const badges=base.clips.filter(c=>c.effect==='nag');
  const map=projectTimeMap(base);
  const p=applyEdit(base,e=>{
    e.workArea={inMs:map.ranges[1].start,outMs:map.ranges[4].start};
    e.visualLayers=[{band:'badge',locked:true,keys:[badges[0].moveId+'/nag']}];
    e.trackStates={ [propertyTrack(badges[1].objectId,'scale')]:{locked:true},[effectTrack(badges[2].objectId,'nag')]:{locked:true} };
    const m=e.clips[badges[3].id].motions['badge:c6'];
    m.tracks={rotation:[{time:0,value:18,easing:'linear'},{time:1,value:0,easing:'linear'}]};
  });
  const plan=choose(p,['nag']);
  assert.deepEqual([plan.locked,plan.manual,plan.count],[3,1,2]);
  const q=apply(p,['nag'],{scope:'range',includeManual:true});
  assert.deepEqual(flags(q,'nag'),[true,true,true,false,true,true]);
  const r=reload(apply(q,['nagEnter','particles'],{scope:'except',selected:selected(p,5),includeManual:true}));
  assert.deepEqual(flags(r,'nagEnter'),[true,true,true,false,true,false]);
  assert.deepEqual(r.edits.clips,p.edits.clips);
  assert.deepEqual(apply(r,switchIds,{action:'restore',includeManual:true}).edits,p.edits);
  assert.throws(()=>applyEdit(p,e=>{ e.effectSwitches={[badges[0].moveId]:{overrides:{nag:false}}} }));
});

test('switch files and project parsing reject unsupported keys, bad values and unknown move ids',()=>{
  const lib={presets:[],defaults:[],effectDefaults:['nagEnter','particles']};
  assert.deepEqual(decodeLibrary(encodeLibrary(lib)),lib);
  for(const bad of [['nag','nag'],['unrelated'],false])assert.throws(()=>encodeLibrary({...lib,effectDefaults:bad}));
  const p=fixture();
  for(const o of [{unknown:{overrides:{nag:false}}},{[p.segments[0].id]:{generated:['foo']}},{[p.segments[0].id]:{overrides:{nag:0}}}]){
    assert.throws(()=>parseProject(JSON.stringify({...p,edits:{...p.edits,effectSwitches:o}})));
  }
});

function ui(page) {
  const dialog=page.locator('dialog.animation-presets');
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  const button=name=>dialog.getByRole('button',{name,exact:true});
  const option=name=>dialog.getByRole('combobox',{name,exact:true});
  const row=key=>dialog.locator('tr[data-effect="'+key+'"] input');
  const move=ply=>page.locator('#moves [data-ply="'+ply+'"]');
  const block=ply=>page.locator('.timeline-segment').nth(ply-1);
  return {dialog,item,button,option,row,move,block};
}

test('Ctrl / Shift move selection across list and timeline, only selected, one undo, and right click outside selection',async t=>{
  const page=await editor(t), p=fixture();
  await load(page,p);
  const {move,block,item,row,option,button}=ui(page);
  await move(1).click();
  await block(3).click({modifiers:['Control']});
  await move(4).click({modifiers:['Control','Shift']});
  assert.equal(await page.locator('.timeline-segment[aria-pressed=true]').count(),3);
  await block(3).click({button:'right'});
  await item('动画开关…').click();
  await row('nag').check();
  await option('操作').selectOption('only');
  await button('应用').click();
  const q=await save(page);
  assert.deepEqual(flags(q,'nag'),[true,false,true,true,false,false]);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits,p.edits);
  await block(2).click();await block(4).click({modifiers:['Shift']});
  await move(4).click({button:'right'});
  await item('仅保留基础走子').click();
  const basic=await save(page);
  for(const key of switchIds)assert.deepEqual(flags(basic,key),[true,false,false,false,true,true]);
  await move(6).click({button:'right'});await item('动画开关…').click();
  assert.equal(await page.locator('.switch-grid thead input:checked').count(),1);
  await button('取消').click();
  await menu(page,'时间线','仅保留基础走子');
  assert.ok(flags(await save(page),'move').every(v=>!v));
});

test('NAG icon, entrance, exit and particles render independently and survive reanalysis',async t=>{
  const page=await editor(t), p=fixture({animationDefaults:effects});
  const board=page.locator('#board');
  const parts=()=>board.evaluate(b=>{
    const badge=b.querySelector('.nag-badge');
    return [!!badge,!!b.querySelector('.nag-ring'),badge?.getAnimations().length||0,!!b.querySelector('.nag-particle')];
  });
  for (const [key,expected] of [
    ['nagEnter',[true,false,1,true]],['nagExit',[true,true,1,true]],
    ['particles',[true,true,2,false]],['nag',[false,false,0,false]],
  ]){
    await load(page,apply(p,[key]),key+'.plymotion');
    await seekMs(page,300);
    assert.deepEqual(await parts(),expected,key);
  }
  await menu(page,'面板','棋局');
  await page.locator('#depth').selectOption('8');
  await page.locator('#analyze').click();
  await page.waitForFunction(()=>document.querySelector('#nagSource').textContent.includes('引擎标记'),null,{timeout:30000});
  const reviewed=await save(page);
  assert.ok(reviewed.analysis);
  assert.ok(flags(reviewed,'nag').every(v=>!v));
  await seekMs(page,300);
  assert.equal(await board.locator('.nag-badge').count(),0);
});

test('generation defaults, new-project defaults and switching back to styles stay separate',async t=>{
  const page=await editor(t), p=fixture();
  await load(page,p);
  const {dialog,option,button}=ui(page);
  await menu(page,'设置','动画预设…');
  await button('动画开关').click();
  await dialog.getByRole('switch',{name:'防守路径'}).uncheck();
  await button('保存默认值').click();
  await option('应用范围').selectOption('future');
  await dialog.getByRole('switch',{name:'NAG 退场'}).uncheck();
  await button('保存默认值').click();
  await button('动效预设').click();
  await option('动画类型').waitFor();
  await button('取消').click();
  const q=await save(page);
  assert.deepEqual(q.edits.effectDefaults,['defense']);
  assert.equal(q.edits.effectSwitches,undefined);
  await page.reload();
  await page.locator('.editor-shell').waitFor();
  assert.ok(flags(await save(page),'nagExit').every(v=>!v));
});

test('import and export of switches uses the chosen scope and keeps local preferences intact',async t=>{
  const page=await editor(t), p=fixture();
  await load(page,p);
  const {dialog,button}=ui(page);
  const future={presets:[],defaults:[],effectDefaults:['defense']};
  await page.evaluate(([key,content])=>localStorage.setItem(key,content),[libraryKey,encodeLibrary(future)]);
  await menu(page,'设置','动画预设…');
  await button('动画开关').click();
  const incoming={presets:[{name:'Move style',rule:{effect:'move',style:'hop'}}],defaults:[],effectDefaults:['attack','nagExit']};
  await dialog.locator('input[type=file]').setInputFiles({name:'settings.json',mimeType:'application/json',buffer:Buffer.from(encodeLibrary(incoming))});
  const confirm=dialog.locator('.preset-confirm');
  await confirm.getByRole('checkbox').check();
  await confirm.getByRole('button',{name:'导入'}).click();
  assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)).effectDefaults,libraryKey),['defense']);
  assert.equal(await dialog.getByRole('switch',{name:'攻击路径'}).isChecked(),false);
  const [download]=await Promise.all([page.waitForEvent('download'),button('导出预设').click()]);
  const file=await (await import('node:fs/promises')).readFile(await download.path(),'utf8');
  assert.deepEqual(decodeLibrary(file),incoming);
  await button('取消').click();
  assert.deepEqual((await save(page)).edits.effectDefaults,incoming.effectDefaults);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await save(page)).edits,p.edits);
});

test('basic motion keeps captures, promotions and checkmate positions correct',async t=>{
  const page=await editor(t);
  const examples=[
    ['1. e4 d5 2. exd5 *','d5','wP'],
    ['[SetUp "1"]\n[FEN "7k/1P6/8/8/8/8/8/5K2 w - - 0 1"]\n\n1. b8=Q+ *','b8','wQ'],
    ['1. f3 e5 2. g4 Qh4# 0-1','h4','bQ'],
    ['1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O *','g1','wK'],
  ];
  for(const [pgn,square,piece] of examples){
    const p=createProject(parsePgn(pgn),{effectDefaults:[...switchIds]});
    await load(page,p,square+'.plymotion');
    await seekMs(page,projectTimeMap(p).duration-1);
    const board=page.locator('#board');
    const cell=board.locator('[data-sq="'+square+'"] .pc:visible');
    assert.ok((await cell.getAttribute('src')).includes(piece+'.svg'),square);
    assert.equal(await board.locator('.badge, .move-highlight, .relation-flash, .motion-victim:visible').count(),0);
  }
});

test('carried badges follow their own switches and exported PNG matches preview with the extra effects off',async t=>{
  const page=await editor(t);
  const base=createProject(parsePgn('1. e4! e5 *'),{animationDefaults:effects});
  Object.assign(base.output,{width:384,height:384,fps:30,showNames:false,showMove:false,sound:false});
  const p=applyEdit(base,e=>{e.annotations={[base.segments[0].id]:{nagSpan:{mode:'time',durationMs:1520}}}});
  const q=apply(p,['particles','nagExit'],{scope:'picked',selected:selected(p,1),includeManual:true});
  await load(page,q);
  await seekMs(page,1200);
  assert.equal(await page.locator('#board .nag-badge[data-source-ply="1"]').count(),1);
  assert.equal(await page.locator('#board .nag-particle').count(),0);
  const basic=apply(q,switchIds,{includeManual:true});
  await load(page,basic,'basic.plymotion');
  await seekMs(page,1200);
  assert.equal(await page.locator('#board .nag-badge, #board .move-highlight, #board .relation-flash').count(),0);
  await seekMs(page,300);await menu(page,'面板','镜头预览');
  const canvas=page.locator('.camera-preview-frame canvas');
  await page.waitForFunction(()=>Number(document.querySelector('.camera-preview-frame canvas')?.dataset.timeMs)===300);
  await verifyExportFrame(page,9,await canvas.evaluate(el=>el.toDataURL()));
});
