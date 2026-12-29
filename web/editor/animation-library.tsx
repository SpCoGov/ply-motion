import { useRef, useState } from 'react';
import { tr } from '../lib/i18n.ts';
import { decodeLibrary, encodeLibrary, maxPresetBytes, saveLibrary, setRule, ruleKey,
  type AnimationLibrary, type AnimationRule } from '../lib/animation-presets.ts';
import type { SwitchId } from '../lib/effect-switches';
import { same } from '../lib/value.ts';
import { Button } from './ui/button';

export function appendPreset(library: AnimationLibrary, name: string, rule: AnimationRule) {
  const presets = [...library.presets];
  let unique = name.trim();
  for (let n = 2; presets.some(p => p.name === unique); n++) unique = name.trim().slice(0,57) + ' (' + n + ')';
  presets.push({ name: unique, rule: structuredClone(rule) });
  return { ...library, presets };
}

export async function exportLibrary(library: AnimationLibrary) {
  const content = encodeLibrary(library);
  if ('__TAURI_INTERNALS__' in window) {
    await window.__TAURI__.core.invoke<boolean>('export_animation_presets', { content });
    return;
  }
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const link = document.createElement('a');
  link.download = 'PlyMotion-animations.json';
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type Props = {
  library: AnimationLibrary; defaults: AnimationRule[]; effectDefaults?: SwitchId[]; project: boolean;
  update: (next: AnimationLibrary) => void;
  applyDefaults: (rules: AnimationRule[], effects?: SwitchId[]) => void;
  error: (reason: string) => void;
};
export function LibraryActions({ library, defaults, effectDefaults, project, update, applyDefaults, error }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [incoming,setIncoming] = useState<AnimationLibrary>();
  const [busy,setBusy] = useState(false);
  const [include,setInclude] = useState(false);
  const fail = (e: unknown) => error(e instanceof Error ? e.message : String(e));
  async function read(file: File) {
    setBusy(true); error('');
    try {
      if (file.size > maxPresetBytes) throw new Error(tr('motion.invalid'));
      const data = decodeLibrary(await file.text());
      if (!data.defaults.length && !data.presets.length && !data.effectDefaults) throw new Error(tr('motion.invalid'));
      setInclude(!data.presets.length);
      setIncoming(data);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  function merge() {
    if (!incoming) return;
    try {
      let next = library;
      for (const { name,rule } of incoming.presets) {
        if (!next.presets.some(p => p.name === name && same(p.rule,rule))) next = appendPreset(next,name,rule);
      }
      let rules = defaults;
      if (include) {
        for (const item of incoming.defaults) rules = setRule(rules,ruleKey(item),item);
        if (!project) next = { ...next, defaults:rules, effectDefaults:incoming.effectDefaults ?? next.effectDefaults };
      }
      if (next !== library) saveLibrary(next);
      try {
        if (include && project) applyDefaults(rules,incoming.effectDefaults);
      } catch (e) {
        if (next !== library) saveLibrary(library);
        throw e;
      }
      setIncoming(undefined);
      update(next);
    } catch (e) { setIncoming(undefined); fail(e); }
  }
  return <>
    <input ref={input} type="file" hidden accept=".json,application/json" aria-label={tr('motion.chooseFile')}
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void read(file); }} />
    <Button icon="file_upload" size="sm" variant="ghost" disabled={busy} onClick={() => input.current?.click()}>{tr('common.import')}</Button>
    <Button icon="file_download" size="sm" variant="ghost" disabled={busy || !library.presets.length && !defaults.length && !effectDefaults}
      onClick={() => { setBusy(true); void exportLibrary({ ...library, defaults, effectDefaults }).catch(fail).finally(() => setBusy(false)); }}>
      {tr('motion.export')}
    </Button>
    {incoming && <ImportConfirmation data={incoming} project={project} include={include} toggle={setInclude}
      confirm={merge} cancel={() => setIncoming(undefined)} />}
  </>;
}

function ImportConfirmation({ data,project,include,toggle,confirm,cancel }: {
  data: AnimationLibrary; project: boolean; include: boolean; toggle: (value: boolean) => void; confirm: () => void; cancel: () => void;
}) {
  return <dialog className="preset-confirm" ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }}
    aria-label={tr('motion.import')} onCancel={cancel}>
    <h3>{tr('motion.import')}</h3>
    <p>{tr('motion.contents',{ count:data.presets.length, rules:data.defaults.length })}</p>
    {data.effectDefaults && <p>{tr('motion.withSwitches')}</p>}
    {(!!data.defaults.length || !!data.effectDefaults) && <label className="preset-check">
      <input type="checkbox" checked={include} disabled={!data.presets.length} onChange={e => toggle(e.target.checked)} />
      {project ? tr('motion.importProject') : tr('motion.importFuture')}
    </label>}
    <div className="dialog-actions">
      <Button icon="close" variant="ghost" onClick={cancel}>{tr('common.cancel')}</Button>
      <Button icon="file_upload" variant="accent" onClick={confirm}>{tr('common.import')}</Button>
    </div>
  </dialog>;
}
