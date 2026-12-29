import { useEffect, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { create } from 'zustand';
import { MaterialIcon } from './material-icon';
import type { MaterialIconName } from '../../lib/material-icons.ts';
import { shortcutKey, shortcutLabel } from '../../lib/shortcuts';
import './context-menu.css';

type Popup = {
  x: number; y: number; anchor: HTMLElement | null; dialog: HTMLDialogElement | null; label: string; detail?: string; items: ReactNode;
};
const usePopup = create<{ current: Popup | null }>(() => ({ current: null }));

export function dismissContextMenu() {
  if (usePopup.getState().current) usePopup.setState({ current: null });
}

export function showContextMenu(event: MouseEvent | ReactMouseEvent, label: string, items: ReactNode, detail?: string) {
  event.preventDefault();
  event.stopPropagation();
  const target = event.target as Element;
  const anchor = target.closest<HTMLElement>('button,[tabindex],input,textarea') || document.activeElement as HTMLElement | null;
  const dialog = target.closest<HTMLDialogElement>('dialog[open]');
  const rect = target.getBoundingClientRect();
  // A keyboard invocation can point at a clipped control, especially during a dock resize.
  const keyboard = !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)
    || (!event.clientX && !event.clientY && event.button !== 2);
  const x = Math.max(8, Math.min(window.innerWidth - 8, keyboard ? rect.left + Math.min(rect.width / 2, 24) : event.clientX));
  const y = Math.max(8, Math.min(window.innerHeight - 8, keyboard ? rect.bottom : event.clientY));
  usePopup.setState({ current: { x, y, anchor, dialog, label, detail, items } });
}

export function Action({ icon, label, shortcut, disabled, danger, run }: {
  icon?: MaterialIconName; label: string; shortcut?: string; disabled?: boolean; danger?: boolean; run: () => void;
}) {
  return <Menu.Item className="ui-menu-item" data-danger={danger || undefined} disabled={disabled}
    aria-label={label} aria-keyshortcuts={shortcut?.replace('Ctrl+', 'Control+').replace(/^Del$/, 'Delete')} onSelect={() => run()}>
    {icon && <MaterialIcon name={icon} size={17} />}{label}
    {shortcut && <kbd aria-hidden="true">{shortcutLabel(shortcut)}</kbd>}
  </Menu.Item>;
}
export { DropdownMenuSeparator as Divider } from './dropdown-menu';

export function ContextMenuHost() {
  const popup = usePopup(s => s.current);
  useEffect(() => {
    if (!popup) return;
    const { innerWidth, innerHeight } = window;
    const resize = () => {
      if (window.innerWidth !== innerWidth || window.innerHeight !== innerHeight) dismissContextMenu();
    };
    const outsideWheel = (e: WheelEvent) => {
      if (!(e.target instanceof Element && e.target.closest('.context-menu'))) dismissContextMenu();
    };
    const keydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        dismissContextMenu();
        if (popup.anchor?.isConnected) popup.anchor.focus({ preventScroll: true });
        return;
      }
      if (e.isComposing) return;
      const shortcut = e.key === 'Backspace' ? 'Delete' : shortcutKey(e).replace('Ctrl+', 'Control+');
      if (!shortcut) return;
      const action = document.querySelector<HTMLElement>(`.context-menu [aria-keyshortcuts="${CSS.escape(shortcut)}"]`);
      if (!action) return;
      e.preventDefault(); e.stopPropagation();
      if (!action.hasAttribute('data-disabled')) action.click();
    };
    popup.dialog?.addEventListener('close', dismissContextMenu);
    window.addEventListener('keydown', keydown, true);
    window.addEventListener('blur', dismissContextMenu);
    window.addEventListener('resize', resize);
    document.addEventListener('wheel', outsideWheel, { capture: true, passive: true });
    return () => {
      popup.dialog?.removeEventListener('close', dismissContextMenu);
      window.removeEventListener('keydown', keydown, true);
      window.removeEventListener('blur', dismissContextMenu);
      window.removeEventListener('resize', resize);
      document.removeEventListener('wheel', outsideWheel, true);
    };
  }, [popup]);
  if (!popup) return null;
  return <Menu.Root open modal={false} onOpenChange={open => { if (!open) dismissContextMenu(); }}>
    <Menu.Trigger asChild><span className="context-anchor" aria-hidden="true" tabIndex={-1}
      style={{ left: popup.x, top: popup.y }} /></Menu.Trigger>
    <Menu.Portal container={popup.dialog ?? undefined}>
      <Menu.Content className="ui-menu context-menu" aria-label={popup.label} aria-labelledby={undefined}
        align="start" collisionPadding={8} sideOffset={2} sticky="always" loop
        onCloseAutoFocus={e => e.preventDefault()}>
        <Menu.Label className="context-title"><strong>{popup.label}</strong>{popup.detail && <span>{popup.detail}</span>}</Menu.Label>
        {popup.items}
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>;
}
