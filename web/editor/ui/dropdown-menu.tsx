import { tr } from '../../lib/i18n.ts';
// Adapted from shadcn/ui (MIT). Radix handles navigation within each command list.
import * as React from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { MaterialIconName } from '../../lib/material-icons.ts';
import { MaterialIcon } from './material-icon';
import { cn } from './utils';

const BarContext = React.createContext<{
  active: string;
  setActive: React.Dispatch<React.SetStateAction<string>>;
  tabStop: string;
  setTabStop: (mnemonic: string) => void;
} | null>(null);

export function MenuBar({ children, first }: { children: React.ReactNode; first: string }) {
  const bar = React.useRef<HTMLDivElement>(null);
  const previousFocus = React.useRef<HTMLElement | null>(null);
  const [active, setActive] = React.useState('');
  const [tabStop, setTabStop] = React.useState(first);
  const triggers = () => Array.from(bar.current!.querySelectorAll<HTMLButtonElement>(':scope > [role="menuitem"]:enabled'));
  React.useEffect(() => {
    const dismiss = () => setActive('');
    const activate = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey) return;
      const focusBar = event.key === 'F10' && !event.altKey;
      if (!focusBar && !event.altKey) return;
      const item = focusBar ? triggers()[0] : triggers().find(el => el.dataset.mnemonic === event.key.toUpperCase());
      if (!item || document.querySelector('dialog:modal,[role="dialog"]:popover-open,[role="menu"]:not(.menu-bar-popup)')) return;
      event.preventDefault();
      if (document.activeElement instanceof HTMLElement && !bar.current?.contains(document.activeElement)
        && !document.activeElement.closest('.menu-bar-popup')) previousFocus.current = document.activeElement;
      if (focusBar) {
        dismiss();
        item.focus();
      } else setActive(item.dataset.mnemonic!);
    };
    window.addEventListener('keydown', activate);
    window.addEventListener('blur', dismiss);
    return () => { window.removeEventListener('keydown', activate); window.removeEventListener('blur', dismiss); };
  }, []);
  const navigate = (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || target.closest('dialog,input,select,textarea,[contenteditable]')) return;
    const items = triggers();
    const start = items.findIndex(item => active ? item.dataset.mnemonic === active : item === target);
    if (start < 0) return;
    // F10 followed by a menu mnemonic takes priority over an editing shortcut.
    if (!active && !event.shiftKey && event.key.length === 1) {
      const choice = items.find(item => item.dataset.mnemonic === event.key.toUpperCase());
      if (choice) { event.preventDefault(); setActive(choice.dataset.mnemonic!); }
      return;
    }
    let next: number;
    switch (event.key) {
      case 'Escape':
        if (!active) {
          event.preventDefault();
          target.blur();
          previousFocus.current?.focus({ preventScroll: true });
          previousFocus.current = null;
        }
        return;
      case 'ArrowRight': next = (start + 1) % items.length; break;
      case 'ArrowLeft': next = (start + items.length - 1) % items.length; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    if (active) setActive(items[next].dataset.mnemonic!);
    else items[next].focus();
  };
  return <BarContext.Provider value={{ active, setActive, tabStop, setTabStop }}>
    <div ref={bar} role="menubar" aria-label={tr('menu.main')} className="editor-topbar" onKeyDown={navigate}>{children}</div>
  </BarContext.Provider>;
}

function useMenuBarItem(mnemonic: string) {
  const { active, setActive, tabStop, setTabStop } = React.useContext(BarContext)!;
  const open = active === mnemonic;
  const onOpenChange = (next: boolean) => setActive(current => next ? mnemonic : current === mnemonic ? '' : current);
  const trigger = {
    role: 'menuitem', tabIndex: tabStop === mnemonic ? 0 : -1,
    onFocus: () => setTabStop(mnemonic),
    onPointerEnter: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (active && !open && !event.currentTarget.disabled && event.pointerType === 'mouse') setActive(mnemonic);
    },
  };
  return { open, onOpenChange, trigger };
}

export function DropdownMenu({ label, mnemonic, disabled, children, align = 'start' }: {
  label: string; mnemonic: string; disabled?: boolean; children: React.ReactNode; align?: 'start' | 'end';
}) {
  const { open, onOpenChange, trigger } = useMenuBarItem(mnemonic);
  return <Menu.Root modal={false} open={open} onOpenChange={onOpenChange}>
    <Menu.Trigger {...trigger} disabled={disabled} data-mnemonic={mnemonic} aria-keyshortcuts={`Alt+${mnemonic}`}>
      {label}<span aria-hidden="true">({mnemonic})</span>
    </Menu.Trigger>
    <Menu.Portal><Menu.Content align={align} collisionPadding={4} loop className="ui-menu menu-bar-popup"
      onCloseAutoFocus={event => {
        // A menu being replaced must not pull focus out of its successor.
        if (document.querySelector('[role=menubar] > [aria-expanded=true],dialog:modal,[role=dialog]:popover-open')) event.preventDefault();
      }}>{children}</Menu.Content></Menu.Portal>
  </Menu.Root>;
}
export function DropdownSubmenu({ icon, label, children }: {
  icon: MaterialIconName | React.ReactElement; label: string; children: React.ReactNode;
}) {
  return <Menu.Sub>
    <Menu.SubTrigger className="ui-menu-item">{typeof icon === 'string' ? <MaterialIcon name={icon} /> : icon}{label}<MaterialIcon name="chevron_right" /></Menu.SubTrigger>
    <Menu.Portal><Menu.SubContent collisionPadding={4} loop className="ui-menu menu-bar-popup">{children}</Menu.SubContent></Menu.Portal>
  </Menu.Sub>;
}
export const DropdownRadioGroup = Menu.RadioGroup;
export function DropdownRadioItem({ children, ...props }: React.ComponentProps<typeof Menu.RadioItem>) {
  return <Menu.RadioItem className="ui-menu-item" {...props}>
    <Menu.ItemIndicator forceMount><MaterialIcon name="check" /></Menu.ItemIndicator>{children}
  </Menu.RadioItem>;
}
export function DropdownMenuItem({ icon, className, children, ...props }: React.ComponentProps<typeof Menu.Item> & { icon: MaterialIconName }) {
  return <Menu.Item className={cn('ui-menu-item', className)} {...props}><MaterialIcon name={icon} />{children}</Menu.Item>;
}
export function DropdownMenuLabel(props: React.ComponentProps<typeof Menu.Label>) { return <Menu.Label className="ui-menu-label" {...props} />; }
export function DropdownMenuSeparator() { return <Menu.Separator className="ui-menu-separator" />; }
