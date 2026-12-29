import { tr, initializeLocale } from '../lib/i18n.ts';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { setButtonContent } from './ui/dom-button';
import '../style.css';
import '../animation.css';
import '../video.css';
import 'dockview-react/dist/styles/dockview.css';
import './editor.css';

// Suppress WebView2's menu in both the editor and detached preview.
window.addEventListener('contextmenu', event => event.preventDefault(), true);

const container = document.getElementById('root')!;
const desktop = window.__TAURI__?.core;
let starting = true;

function startupFailed(error: unknown) {
  if (!starting) { reportError(error); return; }
  starting = false;
  console.error(error);
  const message = document.createElement('p'), retry = document.createElement('button');
  message.setAttribute('role', 'alert');
  message.textContent = tr('app.workspaceFailed', { error: error instanceof Error ? error.message : String(error) });
  setButtonContent(retry, 'refresh', tr('app.reload'));
  retry.onclick = () => location.reload();
  container.replaceChildren(message, retry);
  void desktop.invoke('project_ready', { failed: true }).catch(console.error);
}

async function showEditor() {
  const images = Array.from(container.querySelectorAll('img')).filter(img => img.getClientRects().length);
  await Promise.allSettled(images.map(img => img.decode()));
  // React has committed the panels. Allow a paint when the webview is already drawing.
  if (!document.hidden) await new Promise<void>(resolve => {
    const fallback = setTimeout(resolve, 250);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(fallback); resolve(); }));
  });
  if (starting) await desktop.invoke('project_ready', { failed: false });
  starting = false;
}

async function startEditor() {
  const { prepareLegacy, legacyPanels } = await import('./legacy');
  const { initializeApp } = await import('../app.ts');
  const { App } = await import('./workspace');
  prepareLegacy();
  await initializeApp([...legacyPanels.values()]);
  const root = createRoot(container, { onUncaughtError: startupFailed });
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('timeline-probe')) {
    const { TimelineProbe } = await import('./timeline-probe');
    flushSync(() => root.render(<TimelineProbe />));
    await showEditor();
  } else root.render(<App onReady={() => void showEditor().catch(startupFailed)} />);
}

await initializeLocale();
const previewSession = new URLSearchParams(location.search).get('preview');
if (typeof desktop?.invoke !== 'function') {
  container.textContent = tr('app.desktopOnly');
} else if (previewSession && /^[a-f0-9-]{36}$/.test(previewSession)) {
  const { ContextMenuHost } = await import('./ui/context-menu');
  const menu = document.createElement('div');
  document.body.append(menu);
  createRoot(menu).render(<ContextMenuHost />);
  await (await import('./detached-preview')).startDetachedPreview(previewSession);
} else {
  await startEditor().catch(startupFailed);
}
