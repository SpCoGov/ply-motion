import { SwitchDefaults, SwitchBatch } from './effect-switches';
import type { SwitchId } from '../lib/effect-switches';
import { applySwitchBatch, type switchBatch } from '../lib/effect-batch';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { message } from '../app/dom.ts';
import { getCurrentProject } from '../app/state.ts';
import { stopPlaying } from '../app/transport.ts';
import { editProject } from '../app/edits.ts';
import { tr } from '../lib/i18n.ts';
import { effectNames } from '../lib/chess-labels.ts';
import { editedProject } from '../lib/editing.ts';
import { displayNag, MOVE_NAGS, nagInfo } from '../lib/nags.ts';
import { nagImage } from '../lib/glyphs.ts';
import { NAG_PARTICLES } from '../lib/nag-presets.ts';
import { same } from '../lib/value.ts';
import type { Clip, NagId, Project } from '../lib/types.ts';
import { captureRule, presetEffects, badgeEffect, supportsPreset, readLibrary, saveLibrary, setRule, ruleKey, styleChoices,
  type AnimationRule, type AnimationLibrary, type PresetEffect } from '../lib/animation-presets.ts';
import { animationBatch, applyBatch, type AnimationScope } from '../lib/animation-batch.ts';
import type { AnimationRequest } from './animation-actions';
import { AnimationPreview } from './animation-preview';
import { LibraryActions, appendPreset, exportLibrary } from './animation-library';
import { useEditor } from './store';
import { Button } from './ui/button';
import './animation-dialog.css';

type DialogData = { request: AnimationRequest; project: Project; library: AnimationLibrary; source?: Clip; selected: string[]; selectedMoves: ReadonlySet<string> };
export function AnimationPresetHost() {
  const [data,setData] = useState<DialogData>();
  useEffect(() => {
    const open = (e: Event) => {
      const { fileBusy,editing,selectedClipIds,selectedClipId,project } = useEditor.getState();
      if (fileBusy || editing) return;
      stopPlaying();
      const request = (e as CustomEvent<AnimationRequest>).detail;
      const source = project.clips.find(c => c.id === (request.clipId ?? selectedClipId));
      try {
        setData({ request,project:getCurrentProject(),library:readLibrary(),selected:[...selectedClipIds], selectedMoves:useEditor.getState().selectedMoves,
          source:source && supportsPreset(source.effect) && source.durationMs ? source : undefined });
      } catch (e) { message(e instanceof Error ? e.message : String(e)); }
    };
    window.addEventListener('plymotion-animations',open);
    return () => window.removeEventListener('plymotion-animations',open);
  },[]);
  return data ? <PresetDialog {...data} close={() => setData(undefined)} /> : null;
}

type Mode = 'defaults' | 'batch';
function initialRule(effect: PresetEffect, nag: NagId | undefined, defaults: AnimationRule[], mode: Mode) {
  const key = ruleKey({effect,nag});
  const existing = defaults.find(r => ruleKey(r) === key);
  if (existing) return structuredClone(existing);
  return { effect, ...(nag ? { nag } : {}), style: mode === 'batch' ? Object.keys(styleChoices(effect))[0] : 'default' };
}
function sourceRule(clip: Clip, project: Project): AnimationRule {
  const segment = project.segments.find(s => s.id === clip.moveId)!;
  const nag = badgeEffect(clip.effect) && displayNag(segment.snapshot.cls);
  return { ...captureRule(clip,segment), ...(nag ? { nag } : {}) };
}
function PresetDialog({ request,project: original,library: initial,source,selected,selectedMoves,close }: DialogData & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [project,setProject] = useState(original);
  const [library,setLibrary] = useState(initial);
  const [mode,setMode] = useState<Mode>(request.mode === 'defaults' ? 'defaults' : 'batch');
  const [switches,setSwitches] = useState(request.mode === 'switches');
  const batch = mode === 'batch';
  const [scope,setScope] = useState<AnimationScope>(selected.length > 1 && (!source || selected.includes(source.id)) ? 'selected' : 'all');
  const [future,setFuture] = useState(false);
  const defaults = !batch && future ? library.defaults : project.edits.animationDefaults || [];
  const effectDefaults = !batch && future ? library.effectDefaults : project.edits.effectDefaults;
  const [manual,setManual] = useState(false);
  const [error,setError] = useState('');
  const [status,setStatus] = useState('');
  const [naming,setNaming] = useState(request.mode === 'save');
  const [name,setName] = useState('');
  const [picked,setPicked] = useState('');
  const [rule,setRuleState] = useState<AnimationRule>(() => {
    if (request.clipId && source) return sourceRule(source,editedProject(project));
    return initialRule(source && supportsPreset(source.effect) ? source.effect : 'nag',undefined,defaults,mode);
  });
  const { effect,nag } = rule;
  const isNag = badgeEffect(effect);
  const existing = defaults.find(d => ruleKey(d) === ruleKey(rule));
  const activeSource = useMemo(() => {
    if (!request.clipId || !source) return;
    if (source.effect === effect) return source;
    if (badgeEffect(source.effect) && isNag && !source.copied)
      return editedProject(project).clips.find(c => !c.copied && c.effect === effect && c.moveId === source.moveId && !c.hidden && c.durationMs);
  },[effect,isNag,source,request,project]);
  const [duration,setDuration] = useState(rule.durationMs === undefined ? '' : String(rule.durationMs / 1000));
  const validTime = duration === '' || Number(duration) >= .001 && Number(duration) <= 60;
  const valid = validTime && !!(rule.style || rule.particles || rule.durationMs || rule.easing);
  const plan = useMemo(() => {
    if (switches || !batch || !valid) return;
    return animationBatch(project,rule,{ scope, selected, includeManual:manual, sourceId:activeSource?.id });
  },[switches,project,batch,rule,scope,selected,manual,activeSource,valid]);
  useLayoutEffect(() => {
    const el = dialog.current!;
    if (!el.open) el.showModal();
    if (request.mode === 'save') el.querySelector<HTMLInputElement>('.preset-name input')?.focus();
  },[request]);
  function resetMessage() { setError(''); setStatus(''); }
  function load(rule: AnimationRule, label = '') {
    setRuleState(rule); setPicked(label); resetMessage();
    setDuration(rule.durationMs === undefined ? '' : String(rule.durationMs/1000));
  }
  function update(change: Partial<AnimationRule>) {
    const next = { ...rule,...change };
    if (next.style !== 'custom') delete next.travel;
    if (!next.style) delete next.keepKeys;
    if (next.style !== 'custom' && next.particles !== 'custom') delete next.motions;
    else if (next.motions) next.motions = Object.fromEntries(Object.entries(next.motions).filter(([key]) =>
      key.startsWith('nag-particle:') ? next.particles === 'custom' : next.style === 'custom'));
    for (const key of Object.keys(next) as (keyof AnimationRule)[]) if (next[key] === undefined) delete next[key];
    setRuleState(next); resetMessage();
  }
  function chooseType(kind: PresetEffect) {
    const paired = activeSource && isNag && badgeEffect(kind) && editedProject(project).clips.find(c =>
      c.moveId === activeSource.moveId && c.effect === kind && !c.copied && !c.hidden && c.durationMs);
    if (paired && request.clipId) load(sourceRule(paired,editedProject(project)));
    else if (request.clipId && source && source.effect === kind) load(sourceRule(source,editedProject(project)));
    else load(initialRule(kind,undefined,defaults,mode));
  }
  function switchMode(next: Mode) {
    if (mode === next) return;
    setMode(next); setManual(false); resetMessage();
    if (next === 'defaults' && !request.clipId) load(initialRule(effect,nag,future ? library.defaults : project.edits.animationDefaults || [],next));
  }
  function guardProject() {
    if (getCurrentProject() !== project || useEditor.getState().fileBusy || useEditor.getState().editing)
      throw new Error(tr('motion.changed'));
  }
  function saveProjectDefaults(rules: AnimationRule[], effects?: SwitchId[]) {
    guardProject();
    const reason = editProject(edits => {
      if (rules.length) edits.animationDefaults = structuredClone(rules);
      else delete edits.animationDefaults;
      if (effects) {
        if (effects.length) edits.effectDefaults = [...effects];
        else delete edits.effectDefaults;
      }
    });
    if (reason) throw new Error(reason);
    setProject(getCurrentProject());
  }
  function saveSwitches(keys: SwitchId[]) {
    try {
      if (future) {
        const next = { ...library,effectDefaults:keys };
        saveLibrary(next); setLibrary(next);
      } else saveProjectDefaults(defaults,keys);
      setError(''); setStatus(tr('motion.savedDefaults'));
    } catch(e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function submitSwitches(plan: ReturnType<typeof switchBatch>) {
    try {
      if (!plan.count) return setStatus(tr('motion.switchIdle'));
      guardProject();
      const reason = editProject(edits => applySwitchBatch(edits,plan));
      if (reason) throw new Error(reason);
      close(); message(tr('motion.switchDone',{count:plan.changes.size}));
    } catch(e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function saveDefaults(remove = false) {
    try {
      const rules = setRule(defaults,ruleKey(rule),remove ? undefined : rule);
      if (future) {
        const next = { ...library, defaults: rules };
        saveLibrary(next); setLibrary(next);
      } else saveProjectDefaults(rules);
      if (remove) load(initialRule(effect,nag,rules,'defaults'));
      setError(''); setStatus(remove ? tr('motion.cleared') : tr('motion.savedDefaults'));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function submit() {
    resetMessage();
    if (!valid) return;
    try {
      if (naming) {
        if (!name.trim()) return;
        const next = appendPreset(library,name,rule);
        saveLibrary(next); setLibrary(next); setName(''); setNaming(false);
        setPicked(next.presets.at(-1)!.name);
        if (request.mode === 'save') { close(); message(tr('motion.saved')); }
        else setStatus(tr('motion.saved'));
        return;
      }
      if (!batch) return saveDefaults();
      if (!plan?.changes.size) return;
      guardProject();
      const error = editProject(edits => applyBatch(edits,plan));
      if (error) return setError(error);
      close(); message(tr('motion.updated',{ count:plan.changes.size }));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  const choosePreset = (key: string) => {
    if (key === 'source' && activeSource) return load(sourceRule(activeSource,editedProject(project)));
    if (key.startsWith('saved:')) {
      const named = library.presets[Number(key.slice(6))];
      load({ ...named.rule,...(isNag && !named.rule.nag && nag ? { nag } : {}) },named.name);
    } else {
      setPicked('');
      update({ style:key || undefined });
    }
  };
  const savedIndex = library.presets.findIndex(p => p.name === picked && p.rule.effect === effect);
  const styleValue = savedIndex >= 0 ? 'saved:' + savedIndex : rule.style === 'custom' && activeSource ? 'source' : rule.style || '';
  const canSubmit = valid && (naming ? !!name.trim() : batch ? !!plan?.changes.size : !same(existing,rule));
  return <dialog ref={dialog} className="animation-presets" aria-label={tr('motion.title')} onClose={close}
    onKeyDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <form onSubmit={e => { e.preventDefault(); if (!switches) submit(); }}>
      <header>
        <h2>{request.mode === 'save' ? tr('motion.save') : tr('motion.title')}</h2>
        {request.mode !== 'save' && <LibraryActions library={library} effectDefaults={effectDefaults} defaults={defaults} project={batch || !future}
          error={setError} applyDefaults={saveProjectDefaults} update={next => {
            setLibrary(next);
            const rules = !batch && future ? next.defaults : getCurrentProject().edits.animationDefaults || [];
            if (!batch) load(initialRule(effect,nag,rules,mode));
            setError(''); setStatus(tr('motion.imported'));
          }} />}
        <Button icon="close" size="sm" variant="ghost" aria-label={tr('common.close')} onClick={close} />
      </header>
      {request.mode !== 'save' && <div className="preset-tabs" role="group" aria-label={tr('motion.title')}>
        <Button variant="ghost" icon="settings" aria-pressed={!batch} onClick={() => switchMode('defaults')}>{tr('motion.defaults')}</Button>
        <Button variant="ghost" icon="view_quilt" aria-pressed={batch} onClick={() => switchMode('batch')}>{tr('motion.batch')}</Button>
        <Button variant="ghost" className="preset-switch-link" icon={switches ? 'diamond' : 'tune'}
          onClick={() => {setSwitches(!switches);setNaming(false);resetMessage();}}>
          {switches ? tr('motion.style') : tr('motion.switches')}
        </Button>
      </div>}
      {switches ? <>
        {error ? <p role="alert">{error}</p> : status && <p role="status">{status}</p>}
        {batch ? <SwitchBatch project={project} selection={selectedMoves} fromMenu={request.mode === 'switches'}
          submit={submitSwitches} close={close} /> :
          <SwitchDefaults key={String(future)+JSON.stringify(effectDefaults)} defaults={effectDefaults || []} future={future}
            setFuture={value=>{setFuture(value);resetMessage()}} save={saveSwitches} close={close} />}
      </> : <>
      <div className="preset-main">
        <AnimationPreview rule={rule} />
        <div className="preset-fields">
          <label>{tr('motion.type')}<select aria-label={tr('motion.type')} value={effect} onChange={e => chooseType(e.target.value as PresetEffect)}>
            {presetEffects.filter(id => request.mode !== 'save' || id === source?.effect || (source && !source.copied &&
              badgeEffect(source.effect) && badgeEffect(id) && editedProject(project).clips.some(c => c.moveId === source.moveId && c.effect === id && !c.copied && !c.hidden && c.durationMs)))
              .map(id => <option key={id} value={id}>{effectNames[id]}</option>)}
          </select></label>
          {isNag && <label>{tr('review.moveRating')}<span className="preset-rating">
            {nag && <img alt="" src={nagImage(nag)} />}
            <select aria-label={tr('review.moveRating')} value={nag || ''} onChange={e => {
              const value = e.target.value as NagId || undefined;
              if (batch || request.clipId) update({ nag:value });
              else load(initialRule(effect,value,defaults,mode));
            }}>
              <option value="">{tr('motion.anyNag')}</option>
              {MOVE_NAGS.map(id => <option value={id} key={id}>{nagInfo(id).label}</option>)}
            </select>
          </span></label>}
          <div className="preset-choice"><label htmlFor="animation-choice">{tr('motion.style')}</label>
          <span><select id="animation-choice" value={styleValue} onChange={e => choosePreset(e.target.value)}>
            <option value="">{tr('motion.keep')}</option>
            <option value="default">{tr('easing.original')}</option>
            {activeSource && <option value="source">{tr('motion.fromSource')}</option>}
            {rule.style === 'custom' && !activeSource && <option value="custom" disabled>{tr('common.custom')}</option>}
            {Object.entries(styleChoices(effect)).map(([id,label]) => <option value={id} key={id}>{label}</option>)}
            {library.presets.some(p => p.rule.effect === effect) && <optgroup label={tr('motion.mine')}>
              {library.presets.map((p,i) => p.rule.effect === effect && <option key={p.name} value={'saved:' + i}>{p.name}</option>)}
            </optgroup>}
          </select>
          {savedIndex >= 0 && <Button icon="file_download" variant="ghost" size="sm" aria-label={tr('motion.exportOne')}
            onClick={() => void exportLibrary({ presets:[library.presets[savedIndex]], defaults:[] }).catch(e => setError(String(e)))} />}
          </span></div>
          {isNag && <label>{tr('motion.particles')}<select aria-label={tr('motion.particles')} value={rule.particles || ''} onChange={e =>
            update({ particles:(e.target.value || undefined) as AnimationRule['particles'] })}>
            <option value="">{tr('motion.keep')}</option>
            <option value="none">{tr('nag.noParticles')}</option>
            {rule.particles === 'custom' && <option value="custom">{tr('motion.fromPreset')}</option>}
            {Object.entries(NAG_PARTICLES).map(([id,label]) => <option value={id} key={id}>{label}</option>)}
          </select></label>}
          <label>{tr('motion.seconds')}<input type="number" min=".001" max="60" step="any" value={duration} placeholder={tr('motion.keep')}
            onChange={e => { const value=e.target.value; setDuration(value); update({ durationMs:value && Number(value) >= .001 && Number(value) <= 60 ? Number(value)*1000 : undefined }); }} />
          </label>
          <label>{tr('clip.easing')}<select aria-label={tr('clip.easing')} value={Array.isArray(rule.easing) ? same(rule.easing,[.42,0,.58,1]) ? 'smooth' : 'curve' : rule.easing || ''} onChange={e =>
            update({ easing:e.target.value === 'smooth' ? [.42,0,.58,1] : (e.target.value || undefined) as AnimationRule['easing'] })}>
            <option value="">{tr('motion.keep')}</option>
            <option value="original">{tr('easing.original')}</option>
            <option value="linear">{tr('easing.linear')}</option>
            <option value="smooth">{tr('easing.smooth')}</option>
            <option value="hold">{tr('easing.hold')}</option>
            {Array.isArray(rule.easing) && !same(rule.easing,[.42,0,.58,1]) && <option value="curve" disabled>{tr('easing.bezier')}</option>}
          </select></label>
          {request.mode !== 'save' && (batch ?
            <label>{tr('motion.scope')}<select aria-label={tr('motion.scope')} value={scope} onChange={e => setScope(e.target.value as AnimationScope)}>
              <option value="all">{tr('motion.all')}</option>
              <option value="selected">{tr('motion.selected')}</option>
              <option value="range">{tr('motion.range')}</option>
            </select></label> :
            <label>{tr('motion.scope')}<select aria-label={tr('motion.scope')} value={future ? 'future' : 'project'} onChange={e => {
              const newProject = e.target.value === 'future';
              setFuture(newProject);
              const target = (newProject ? library.defaults : project.edits.animationDefaults || []).find(r => ruleKey(r) === ruleKey(rule));
              if (target) load(target); else resetMessage();
            }}>
              <option value="project">{tr('motion.project')}</option><option value="future">{tr('motion.future')}</option>
            </select></label>)}
          {batch && request.mode !== 'save' && <label className="preset-check">
            <input type="checkbox" checked={manual} onChange={e => setManual(e.target.checked)} />{tr('motion.overwrite')}
          </label>}
          {batch && request.mode !== 'save' && rule.style && <label className="preset-check">
            <input type="checkbox" checked={!!rule.keepKeys} onChange={e => update({ keepKeys:e.target.checked || undefined })} />{tr('motion.keepKeys')}
          </label>}
        </div>
      </div>
      {naming ? <label className="preset-name">{tr('motion.name')}
        <input maxLength={64} value={name} onChange={e => setName(e.target.value)} placeholder={effectNames[effect]} />
      </label> : <section className="preset-info" aria-live="polite">
        {batch && plan ? <>
          <strong>{tr('motion.count',{ count:plan.changes.size })}</strong>
          <span>{tr('motion.skipped',{ manual:plan.manual, locked:plan.locked })}</span>
          {!!plan.matched && <span>{tr('motion.matched',{ count:plan.matched })}</span>}
          {!!plan.controlled && <span>{tr('motion.controlled',{ count:plan.controlled })}</span>}
        </> : !batch && <>
          {defaults.length > 0 && <select aria-label={tr('motion.rules')} value={existing ? ruleKey(existing) : ''}
            onChange={e => { const saved = defaults.find(r => ruleKey(r) === e.target.value); if (saved) load(saved); }}>
            <option value="" disabled>{tr('motion.rules')} · {defaults.length}</option>
            {defaults.map(r => <option key={ruleKey(r)} value={ruleKey(r)}>
              {effectNames[r.effect]}{badgeEffect(r.effect) && ' · ' + (r.nag ? nagInfo(r.nag).label : tr('motion.anyNag'))}
            </option>)}
          </select>}
          <span>{future ? tr('motion.futureHint') : tr('motion.projectHint')}</span>
          {existing && <Button variant="ghost" size="sm" icon="restart_alt" onClick={() => saveDefaults(true)}>{tr('motion.clear')}</Button>}
        </>}
      </section>}
      {error ? <p role="alert">{error}</p> : status && <p role="status">{status}</p>}
      <footer>
        {!naming && <Button icon="save_as" variant="ghost" disabled={!valid} onClick={() => {
          setNaming(true); resetMessage(); requestAnimationFrame(() => dialog.current?.querySelector<HTMLInputElement>('.preset-name input')?.focus());
        }}>{tr('motion.saveAs')}</Button>}
        <Button icon="close" variant="ghost" onClick={() => { if (naming && request.mode !== 'save') setNaming(false); else close(); }}>{tr('common.cancel')}</Button>
        <Button icon={naming || !batch ? 'save' : 'check'} type="submit" variant="accent" disabled={!canSubmit}>
          {naming ? tr('motion.save') : batch ? tr('common.apply') : tr('motion.saveDefaults')}
        </Button>
      </footer>
      </>}
    </form>
  </dialog>;
}
