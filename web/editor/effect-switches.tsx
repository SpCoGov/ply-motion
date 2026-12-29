import { useMemo, useState, type MouseEvent } from 'react';
import { tr } from '../lib/i18n.ts';
import { effectNames } from '../lib/chess-labels.ts';
import { enabled, switchIds, type SwitchId } from '../lib/effect-switches.ts';
import { switchBatch, switchContext, type SwitchAction, type SwitchScope } from '../lib/effect-batch.ts';
import type { Project } from '../lib/types.ts';
import { useEditor } from './store';
import { Button } from './ui/button';
import { MaterialIcon } from './ui/material-icon';

export function switchLabel(key: SwitchId) {
  switch (key) {
    case 'attack': return tr('motion.attack');
    case 'defense': return tr('motion.defense');
    case 'highlight': return tr('motion.highlight');
    case 'hit': return tr('motion.hit');
    case 'result': return tr('motion.result');
    case 'winner': return tr('motion.winner');
    case 'gift': return tr('motion.gift');
    case 'nag': return tr('motion.nagIcon');
    case 'nagEnter': return tr('nag.entrance');
    case 'nagExit': return tr('nag.departure');
    case 'particles': return tr('motion.particlesSwitch');
    case 'move': return tr('motion.moveStyle');
    default: return effectNames[key];
  }
}

function BasicButton({ run, disabled }: { run: () => void; disabled?: boolean }) {
  return <Button icon="visibility_off" variant="ghost" title={tr('motion.basicHint')} disabled={disabled}
    onClick={run}>{tr('motion.basic')}</Button>;
}

export function SwitchDefaults({ defaults, future, setFuture, save, close }: {
  defaults: SwitchId[]; future: boolean; setFuture: (value: boolean) => void;
  save: (disabled: SwitchId[]) => void; close: () => void;
}) {
  const [off,setOff] = useState(() => new Set(defaults));
  const parentHidden = (key: SwitchId) => off.has('nag') && isNagPhase(key);
  const changed = switchIds.some(key => off.has(key) !== defaults.includes(key));
  const commit = (keys: SwitchId[]) => { setOff(new Set(keys)); save(keys); };
  return <>
    <div className="switch-tools">
      <label>{tr('motion.scope')}<select value={future ? 'future' : 'project'} onChange={e => setFuture(e.target.value === 'future')}>
        <option value="project">{tr('motion.project')}</option><option value="future">{tr('motion.future')}</option>
      </select></label>
      <Button icon="restart_alt" size="sm" variant="ghost" disabled={!off.size} onClick={() => setOff(new Set())}>{tr('common.restoreDefaults')}</Button>
    </div>
    <div className="switch-defaults">
      {switchIds.map(key => <label key={key} data-suppressed={parentHidden(key)}
        title={parentHidden(key) ? tr('motion.hiddenByIcon') : undefined}>{switchLabel(key)}
        <input type="checkbox" role="switch" checked={!off.has(key)} onChange={() => {
          const next = new Set(off);
          if (!next.delete(key)) next.add(key);
          setOff(next);
        }}/>
      </label>)}
    </div>
    <section className="preset-info"><strong>{tr('motion.disabledCount',{count:off.size})}</strong>
      <span>{future ? tr('motion.futureHint') : tr('motion.projectHint')}</span>
    </section>
    <footer>
      <BasicButton run={() => commit([...switchIds])} />
      <Button variant="ghost" icon="close" onClick={close}>{tr('common.cancel')}</Button>
      <Button variant="accent" icon="save" disabled={!changed} onClick={() => commit(switchIds.filter(k => off.has(k)))}>{tr('motion.saveDefaults')}</Button>
    </footer>
  </>;
}

const pageSize = 6;
const isNagPhase = (key: SwitchId) => key === 'nagEnter' || key === 'nagExit' || key === 'particles';
export function SwitchBatch({ project, selection, fromMenu, submit, close }: {
  project: Project; selection: ReadonlySet<string>; fromMenu: boolean;
  submit: (plan:ReturnType<typeof switchBatch>) => void; close: () => void;
}) {
  const moves = useEditor(s => s.moves);
  const rows = useMemo(() => switchContext(project),[project]);
  const first = rows.findIndex(row => selection.has(row.id));
  const [page,setPage] = useState(Math.max(0,Math.floor(first / pageSize)));
  const [anchor,setAnchor] = useState(Math.max(0,first));
  const [keys,setKeys] = useState<SwitchId[]>([]);
  const [action,setAction] = useState<SwitchAction>('off');
  const [scope,setScope] = useState<SwitchScope>(fromMenu || selection.size > 1 ? 'picked' : 'all');
  const [selected,setSelected] = useState(() => new Set(selection));
  const [includeManual,setInclude] = useState(false);
  const visible = rows.slice(page*pageSize,(page+1)*pageSize);
  const only = action === 'only';
  const options = { keys,action,scope,selected,includeManual };
  const plan = switchBatch(rows,options);
  const pick = (index:number, event:MouseEvent) => {
    const next = new Set(selected);
    const id = rows[index].id;
    if (event.shiftKey) {
      for (let i=Math.min(anchor,index); i<=Math.max(anchor,index); i++) next.add(rows[i].id);
    } else {
      if (!next.delete(id)) next.add(id);
      setAnchor(index);
    }
    setSelected(next);
    if (scope !== 'except') setScope('picked');
  };
  const basic = () => submit(switchBatch(rows,{...options, action:'off', scope:only ? 'picked' : scope, keys:[...switchIds]}));
  return <>
    <div className="switch-tools">
      <label>{tr('motion.action')}<select value={action} onChange={e => setAction(e.target.value as SwitchAction)}>
        <option value="off">{tr('motion.off')}</option><option value="on">{tr('motion.on')}</option>
        <option value="only">{tr('motion.only')}</option><option value="restore">{tr('motion.restore')}</option>
      </select></label>
      <label>{tr('motion.scope')}<select disabled={only} value={only ? 'picked' : scope} onChange={e => setScope(e.target.value as SwitchScope)}>
        <option value="all">{tr('motion.whole')}</option><option value="picked">{tr('motion.picked')}</option>
        <option value="except">{tr('motion.except')}</option><option value="range">{tr('motion.range')}</option>
      </select></label>
      <span>{tr('motion.pickedCount',{count:selected.size})}</span>
    </div>
    <div className="switch-scroll">
      <table className="switch-grid">
        <thead><tr>
          <th scope="col"><label><input type="checkbox" checked={keys.length===switchIds.length}
            ref={el => {if (el) el.indeterminate=!!keys.length && keys.length!==switchIds.length}}
            onChange={e => setKeys(e.target.checked ? [...switchIds] : [])}/>{tr('motion.everything')}</label></th>
          {visible.map(row => {
            const move = moves[row.index], name = move.moveNo+(move.color==='w'?'. ':'... ')+move.san;
            return <th scope="col" key={row.id} data-range={scope==='range' && !only && row.inRange}>
              <label title={tr('motion.toggleInfo')}><input type="checkbox" checked={selected.has(row.id)} aria-label={name}
                onClick={e => pick(row.index,e)} onChange={() => {}}/>{name}</label>
            </th>;
          })}
        </tr></thead>
        <tbody>{switchIds.map(key => <tr key={key} data-effect={key}>
          <th scope="row"><label><input type="checkbox" checked={keys.includes(key)} onChange={e =>
            setKeys(e.target.checked ? [...keys,key] : keys.filter(k => k!==key))}/>{switchLabel(key)}</label></th>
          {visible.map(row => {
            const next = plan.changes.get(row.id) || row.state;
            const guard = row.guards.get(key);
            const locked = guard==='locked', hand = guard==='manual' && !includeManual;
            const on = enabled(next,key), changed = row.state?.overrides?.[key] !== next?.overrides?.[key];
            const has = row.present.has(key);
            const hidden = isNagPhase(key) && !enabled(next,'nag');
            const status = [switchLabel(key), on ? tr('motion.on') : tr('motion.off'), !has && tr('motion.noClip'),
              hidden && tr('motion.hiddenByIcon'), changed && tr('motion.change'), locked && tr('motion.locked'), hand && tr('motion.manual')].filter(Boolean).join(' · ');
            return <td key={row.id} title={status} aria-label={status}>
              <span data-on={on} data-change={changed} data-empty={!has && !changed} data-guard={locked || hand} data-suppressed={hidden}>
                <MaterialIcon size={14} name={locked?'lock':hand?'tune':!on?'visibility_off':!has && !changed?'drag_handle':'visibility'} />
              </span>
            </td>;
          })}
        </tr>)}</tbody>
      </table>
    </div>
    <div className="switch-legend">
      <span><MaterialIcon name="visibility" size={14}/>{tr('motion.on')}</span>
      <span><MaterialIcon name="visibility_off" size={14}/>{tr('motion.off')}</span>
      <span><i/>{tr('motion.change')}</span>
      <span><MaterialIcon name="tune" size={14}/>{tr('motion.manual')}</span>
      <span><MaterialIcon name="lock" size={14}/>{tr('motion.locked')}</span>
      <span><MaterialIcon name="drag_handle" size={14}/>{tr('motion.noClip')}</span>
      {rows.length>pageSize && <div>
        <Button size="sm" variant="ghost" icon="skip_previous" aria-label={tr('motion.prevMoves')} disabled={!page} onClick={()=>setPage(page-1)}/>
        {page+1} / {Math.ceil(rows.length/pageSize)}
        <Button size="sm" variant="ghost" icon="skip_next" aria-label={tr('motion.nextMoves')} disabled={(page+1)*pageSize>=rows.length} onClick={()=>setPage(page+1)}/>
      </div>}
    </div>
    <section className="preset-info" aria-live="polite">
      <div><strong>{tr('motion.switchCount',{moves:plan.changes.size,count:plan.count})}</strong>
        <div>{tr('motion.skipped',{manual:plan.manual,locked:plan.locked})}</div></div>
      <label className="preset-check"><input type="checkbox" checked={includeManual} onChange={e=>setInclude(e.target.checked)}/>{tr('motion.include')}</label>
    </section>
    <footer>
      <BasicButton run={basic} disabled={!plan.moves}/>
      <Button variant="ghost" icon="close" onClick={close}>{tr('common.cancel')}</Button>
      <Button icon="check" variant="accent" disabled={!plan.count} onClick={()=>submit(plan)}>{tr('common.apply')}</Button>
    </footer>
  </>;
}
