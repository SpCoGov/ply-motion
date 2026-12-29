import { tr } from '../lib/i18n.ts';
import { setButtonContent } from './ui/dom-button';

type Host = {
  name: string; path: string; version: string; compatible: boolean;
  running: boolean; online: boolean; busy: boolean; paused: boolean; restart: boolean;
};
type Status = { installed: boolean; current: boolean; upgrade: boolean; hosts: Host[] };
type Start = 'launching' | 'waiting' | 'ready' | 'restart' | 'paused' | 'busy';
export type Launch = { target: Host; result: Promise<Start | Error> };
const preference = 'plymotion.premiere.target';
const offline = 'package';
const inspect = (refresh = false) => window.__TAURI__.core.invoke<Status>('premiere_panel_status', { refresh });

export function premierePicker(root: HTMLElement, submit: HTMLButtonElement, message: (s: string) => void) {
  const picker = root.querySelector<HTMLSelectElement>('#premiereTarget')!;
  const refresh = root.querySelector<HTMLButtonElement>('#refreshPremiere')!;
  const path = root.querySelector<HTMLElement>('#premierePath')!;
  const state = root.querySelector<HTMLElement>('#panelState')!;
  const install = root.querySelector<HTMLButtonElement>('#installPanel')!;
  let info: Status | undefined, timer = 0, generation = 0, pending = false;
  let chosen = '';
  const host = () => info?.hosts.find(h => h.path === picker.value && h.compatible);

  function render() {
    if (!info) return;
    const selected = host();
    const active = selected?.online && !selected.paused && !selected.busy;
    const automatic = !!selected && !info.current && (!info.installed || info.upgrade);
    install.hidden = info.current || (info.installed && !info.upgrade);
    if (!install.hidden) setButtonContent(install, 'file_download', info.upgrade ? tr('premiere.upgrade') : tr('premiere.install'));
    state.dataset.online = String(!!active);
    path.hidden = !selected;
    path.title = path.textContent = selected?.path ?? '';
    submit.disabled = !picker.value;
    state.textContent = !picker.value ? tr('premiere.select') :
      !selected ? info.hosts.some(h => h.compatible) ? tr('premiere.localOnly') : tr('premiere.offline') :
      selected.paused ? tr('premiere.paused') : selected.busy ? tr('premiere.busy') :
      active ? tr('premiere.connected') : automatic ? tr('premiere.autoSetup') :
      !info.current || selected.restart ? tr('premiere.openPanel') :
      selected.running ? tr('premiere.autoPanel') : tr('premiere.autoStart');
  }

  function updateOptions(status: Status, preferred: string) {
    const available = status.hosts.filter(h => h.compatible);
    const next = preferred === offline || available.some(h => h.path === preferred) ? preferred :
      available.length === 1 ? available[0].path : available.length ? '' : offline;
    // Never silently switch to a different executable if the user's choice disappeared.
    const missing = !!preferred && preferred !== offline && preferred !== next;
    const options: HTMLOptionElement[] = [];
    if (available.length > 1 || missing) {
      const prompt = new Option(tr('premiere.select'), '');
      prompt.disabled = true; options.push(prompt);
    }
    for (const h of status.hosts) {
      const running = !h.compatible ? tr('premiere.incompatible') : h.running ? tr('premiere.running') : tr('premiere.stopped');
      const duplicate = status.hosts.some(o => o !== h && o.name === h.name && o.version === h.version);
      const label = [h.name, h.version, running, ...(duplicate ? [h.path] : [])].join(' · ');
      const option = new Option(label, h.path);
      option.disabled = !h.compatible; option.title = h.path; options.push(option);
    }
    options.push(new Option(tr('premiere.packageOnly'), offline));
    picker.replaceChildren(...options);
    picker.value = missing && available.length ? '' : next;
  }
  async function scan(force: boolean) {
    if (pending || root.hidden) return;
    const request = generation;
    pending = true;
    if (force) {
      picker.disabled = refresh.disabled = submit.disabled = true;
      state.textContent = tr('premiere.detecting');
    }
    try {
      const status = await inspect(force);
      if (request !== generation) return;
      const preferred = chosen || localStorage.getItem(preference) || '';
      if (force || JSON.stringify(status.hosts) !== JSON.stringify(info?.hosts)) updateOptions(status, preferred);
      info = status;
      render();
    } catch (error) {
      if (request !== generation) return;
      if (!info) {
        picker.replaceChildren(new Option(tr('premiere.packageOnly'), offline));
        install.hidden = true;
      }
      submit.disabled = !picker.value;
      state.textContent = String(error);
    } finally {
      if (request === generation) pending = picker.disabled = refresh.disabled = false;
    }
  }

  const close = () => {
    window.clearInterval(timer);
    generation++; pending = false;
  };
  picker.onchange = () => {
    chosen = picker.value;
    if (chosen !== offline) localStorage.setItem(preference, chosen);
    render();
  };
  refresh.onclick = () => void scan(true);
  install.onclick = async () => {
    install.disabled = true;
    try {
      await window.__TAURI__.core.invoke('install_premiere_panel');
      await scan(true);
    } catch (error) { message(String(error)); }
    finally { install.disabled = false; }
  };
  return {
    open() {
      close(); info = undefined; chosen = ''; path.hidden = install.hidden = true;
      picker.replaceChildren(); state.dataset.online = 'false';
      void scan(true);
      timer = window.setInterval(() => void scan(false), 2000);
    },
    close, host,
  };
}

// Start only after the destination picker succeeds. While Premiere initializes,
// the normal exporter can render the package. A failed launch keeps that package.
export function launchPremiere(target: Host): Launch {
  return { target, result: window.__TAURI__.core.invoke<Start>('start_premiere', { target: target.path })
    .catch(error => error instanceof Error ? error : new Error(String(error))) };
}

export async function waitForPremiere(launch: Launch, signal: AbortSignal, status: (label: () => string) => void) {
  const initial = await launch.result;
  signal.throwIfAborted();
  if (initial instanceof Error) throw initial;
  const name = launch.target.name;
  const deadline = Date.now() + 120000;
  for (;;) {
    const panel = await inspect();
    signal.throwIfAborted();
    const h = panel.hosts.find(o => o.path === launch.target.path && o.version === launch.target.version && o.compatible);
    if (!h) throw Error(tr('premiere.unavailable'));
    if (h.paused) throw Error(tr('premiere.paused'));
    if (h.busy) throw Error(tr('premiere.busy'));
    if (h.online) return;
    if (Date.now() >= deadline) throw Error(tr('premiere.timeout'));
    status(() => initial === 'restart' ? tr('premiere.restart', { name }) :
      h.running ? tr('premiere.connecting', { name }) : tr('premiere.launching', { name }));
    await new Promise(resolve => window.setTimeout(resolve, 800));
    signal.throwIfAborted();
  }
}
