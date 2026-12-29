import { tr } from '../lib/i18n.ts';
import { message } from '../app/dom.ts';
import { Action, Divider, showContextMenu } from './ui/context-menu';

export function showTextMenu(event: MouseEvent) {
  const field = event.target;
  if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement && field.type === 'text')
      || field.matches(':disabled')) return;
  const { value, readOnly } = field;
  const start = field.selectionStart ?? 0, end = field.selectionEnd ?? start;
  const selection = value.slice(start, end);
  const restore = () => {
    if (!field.isConnected || field.value !== value || field.matches(':disabled')) return false;
    field.focus({ preventScroll: true });
    field.setSelectionRange(start, end);
    return document.activeElement === field;
  };
  const replace = (text: string) => {
    if (document.activeElement !== field || field.value !== value || field.readOnly
        || field.selectionStart !== start || field.selectionEnd !== end) return;
    // Use the WebView's edit history so Ctrl+Z still works inside a text field.
    document.execCommand(text ? 'insertText' : 'delete', false, text);
  };
  const clipboard = async (action: 'cut' | 'copy' | 'paste') => {
    if (!restore()) return;
    try {
      if (action === 'paste') {
        const text = await navigator.clipboard.readText();
        if (text) replace(text);
      } else {
        await navigator.clipboard.writeText(selection);
        if (action === 'cut') replace('');
      }
    } catch {
      const shortcut = { cut: 'Ctrl+X', copy: 'Ctrl+C', paste: 'Ctrl+V' }[action];
      const hint = tr('text.clipboardFailed', { shortcut });
      if (field.id === 'pgn') document.getElementById('importError')!.textContent = hint;
      else message(hint);
    }
  };
  showContextMenu(event, field.id === 'pgn' ? tr('pgn.label') : tr('text.edit'), <>
    <Action label={tr('common.cut')} shortcut="Ctrl+X" disabled={readOnly || !selection} run={() => void clipboard('cut')} />
    <Action label={tr('common.copy')} shortcut="Ctrl+C" disabled={!selection} run={() => void clipboard('copy')} />
    <Action label={tr('common.paste')} shortcut="Ctrl+V" disabled={readOnly} run={() => void clipboard('paste')} />
    <Divider />
    <Action label={tr('common.selectAll')} shortcut="Ctrl+A" disabled={!value} run={() => { if (restore()) field.select(); }} />
  </>);
}
