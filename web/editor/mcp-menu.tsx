import { tr } from '../lib/i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { message } from '../app/dom.ts';
import { executeMcpTool } from '../app/mcp-tools.ts';
import {
  allPermissions, clientConfig, completedActions, loadMcpSettings, mcpSettingsKey, permissionKeys, permissionLabels,
  readOnly, validPort, type McpPermissions, type McpSettings,
} from '../lib/mcp.ts';
import { Button } from './ui/button';
import { DropdownMenuItem } from './ui/dropdown-menu';
import { MaterialIcon } from './ui/material-icon';
import './mcp-menu.css';

type BridgeStatus = { port: number | null; clients: number; pending: number };
type Request = { deadline: number; request: { name: string; arguments: unknown } };
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function useMcpBridge() {
  const [settings, setSettings] = useState(loadMcpSettings);
  const [enabled, setEnabled] = useState(false), [busy, setBusy] = useState(false);
  // Every authorization change gets a new identity. Revoked requests cannot
  // commit an asynchronous media edit even if the user grants access again.
  const session = useRef<McpPermissions | null>(null);
  const invoke = window.__TAURI__.core.invoke;
  useEffect(() => {
    const handle = async (event: Event) => {
      const id: unknown = (event as CustomEvent).detail;
      const started = session.current;
      if (!started || !Number.isSafeInteger(id)) return;
      try {
        const item = await invoke<Request | null>('take_mcp_request', { id });
        if (!item) return;
        let response;
        try {
          const isActive = () => session.current === started && Date.now() < item.deadline;
          const { name, arguments: args } = item.request;
          response = { result: await executeMcpTool(name, args, started, isActive) };
          message(tr('mcp.completed', { action: completedActions[name] }));
        } catch (error) {
          response = { error: errorText(error) };
          if (session.current === started) message(tr('mcp.error', { error: response.error }));
        }
        await invoke('complete_mcp_request', { id, response });
      } catch (error) { message(tr('mcp.connectionError', { error: errorText(error) })); }
    };
    const stop = () => {
      session.current = null;
      void invoke('set_mcp_enabled', { enabled: false }).catch(() => {});
    };
    window.addEventListener('plymotion-mcp', handle);
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('plymotion-mcp', handle);
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [invoke]);

  const save = (next: McpSettings) => {
    setSettings(next);
    try { localStorage.setItem(mcpSettingsKey, JSON.stringify(next)); }
    catch { message(tr('mcp.saveFailed')); }
  };
  const authorize = (permissions: McpPermissions) => {
    if (enabled) session.current = { ...permissions };
    save({ ...settings, permissions });
  };
  const configure = async (next: boolean, port: number) => {
    if (busy || !validPort(port)) return;
    setBusy(true);
    session.current = null;
    try {
      if (enabled || next) await invoke('set_mcp_enabled', { enabled: next, port });
      session.current = next ? { ...settings.permissions } : null;
      setEnabled(next);
      if (port !== settings.port) {
        message(tr('mcp.portChanged', { port }));
        save({ ...settings, port });
      } else message(next ? tr('mcp.listening', { port }) : tr('mcp.closed'));
    } catch (error) {
      session.current = enabled ? { ...settings.permissions } : null;
      message(tr('mcp.error', { error: errorText(error) }));
    } finally { setBusy(false); }
  };
  return { enabled, busy, settings, authorize, configure };
}

function ConnectionStatus({ port }: { port: number | null }) {
  const [status, setStatus] = useState<BridgeStatus>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!port) return;
    let disposed = false, timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const result = await window.__TAURI__.core.invoke<BridgeStatus>('mcp_status');
        if (!disposed) { setStatus(result); setFailed(result.port !== port); }
      } catch { if (!disposed) setFailed(true); }
      if (!disposed) timer = setTimeout(check, 1000);
    };
    void check();
    return () => { disposed = true; clearTimeout(timer); };
  }, [port]);
  const text = !port ? tr('common.off') : failed ? tr('mcp.unknownStatus') : !status ? tr('common.checking')
    : status.pending ? tr('mcp.processing', { count: status.pending })
    : status.clients ? tr('mcp.connected', { count: status.clients }) : tr('mcp.waiting');
  return <span role="status" className="mcp-status" data-state={!port ? 'off' : failed ? 'error' : status?.clients || status?.pending ? 'online' : 'waiting'}>{text}</span>;
}

export function useMcpMenu() {
  const { enabled, busy, settings: { port, permissions }, authorize, configure } = useMcpBridge();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(String(port));
  const [format, setFormat] = useState<'json' | 'toml'>('json');
  const [manualCopy, setManualCopy] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  const valid = /^\d{1,5}$/.test(draft) && validPort(Number(draft));
  const changed = !valid || Number(draft) !== port;
  const onlyRead = permissionKeys.every(key => permissions[key] === readOnly[key]);
  const copy = async () => {
    try {
      const script = await window.__TAURI__.core.invoke<string>('mcp_client_script');
      const config = clientConfig(script, port, format);
      try {
        await navigator.clipboard.writeText(config);
        setManualCopy('');
        message(tr('mcp.copied', { format: format.toUpperCase() }));
      } catch {
        setManualCopy(config);
        message(tr('mcp.clipboardFailed'));
      }
    } catch (error) { message(tr('mcp.configFailed', { error: errorText(error) })); }
  };
  const show = (event: Event) => {
    const rect = (event.target as Element).closest('[role=menu]')!.getBoundingClientRect();
    const popup = panel.current!;
    popup.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 352))}px`;
    popup.style.top = `${rect.top}px`;
    setDraft(String(port)); setManualCopy('');
    popup.showPopover();
    popup.focus({ preventScroll: true });
  };
  return {
    menu: <DropdownMenuItem icon={enabled ? 'lock_open' : 'lock'} onSelect={show} aria-haspopup="dialog">
      {tr('mcp.settingsDialog')}<kbd aria-hidden="true" data-enabled={enabled}>{enabled ? tr('common.on') : tr('common.off')}</kbd>
    </DropdownMenuItem>,
    dialog: <div ref={panel} id="mcp-settings" role="dialog" aria-label={tr('mcp.settings')} tabIndex={-1} popover="auto" className="ui-menu mcp-menu"
      onToggle={event => setOpen(event.newState === 'open')}>
      <div className="mcp-heading">
        <div><strong>{tr('mcp.settings')}</strong>
          {open && <ConnectionStatus key={enabled ? port : 'off'} port={enabled ? port : null} />}</div>
        <label className="mcp-switch">{tr('mcp.enable')}
          <input type="checkbox" role="switch" checked={enabled} disabled={busy || (!enabled && !valid)}
            onChange={e => void configure(e.target.checked, enabled ? port : Number(draft))} />
        </label>
      </div>
      <form className="mcp-endpoint" onSubmit={e => {
        e.preventDefault();
        if (valid && changed) void configure(enabled, Number(draft));
      }}>
        <label htmlFor="mcp-port">{tr('mcp.port')}</label>
        <span>127.0.0.1</span>
        <input id="mcp-port" type="text" inputMode="numeric" value={draft} aria-invalid={!valid}
          disabled={busy} onChange={e => { setDraft(e.target.value); setManualCopy(''); }} />
        <Button type="submit" icon="check" size="sm" disabled={busy || !valid || !changed}>{tr('common.apply')}</Button>
      </form>
      {!valid && <div role="alert">{tr('mcp.portHint')}</div>}
      {valid && changed && <p>{tr('mcp.applyPort', { port })}</p>}
      <div className="mcp-divider">
        <div className="mcp-row">
          <strong>{tr('mcp.access')}</strong>
          <Button size="sm" icon={onlyRead ? 'lock_open' : 'visibility'} variant="ghost" disabled={busy}
            onClick={() => authorize(onlyRead ? allPermissions : readOnly)}>{onlyRead ? tr('mcp.allowAll') : tr('mcp.readOnly')}</Button>
        </div>
        <div className="mcp-permissions">
          {permissionKeys.map(key => <label key={key}>
            <input type="checkbox" checked={permissions[key]} disabled={busy || (key === 'includeAssetData' && !permissions.get_project)}
              onChange={e => {
                const next = { ...permissions, [key]: e.target.checked };
                if (!next.get_project) next.includeAssetData = false;
                authorize(next);
              }} />
            {permissionLabels[key]}
          </label>)}
        </div>
        <p>{tr('mcp.accessInfo')}</p>
      </div>
      <div className="mcp-divider">
        <div className="mcp-row"><strong>{tr('mcp.clientConfig')}</strong><span className="mcp-runtime"><MaterialIcon name="info" size={14} />{tr('mcp.runtime')}</span></div>
        <div className="mcp-config">
          <select aria-label={tr('mcp.configFormat')} value={format} onChange={e => { setFormat(e.target.value === 'toml' ? 'toml' : 'json'); setManualCopy(''); }}>
            <option value="json">{tr('mcp.json')}</option><option value="toml">{tr('mcp.toml')}</option>
          </select>
          <Button icon="content_copy" disabled={busy || changed} onClick={() => void copy()}>{tr('mcp.copyConfig')}</Button>
        </div>
        {manualCopy && <textarea readOnly aria-label={tr('mcp.configText')} value={manualCopy} onFocus={e => e.target.select()} />}
      </div>
    </div>,
  };
}
