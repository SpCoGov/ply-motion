import type { DockviewMessages } from 'dockview-react';
import { tr } from '../lib/i18n.ts';

function location(edge: Parameters<DockviewMessages['movePickEdge']>[0], target: string) {
  switch (edge) {
    case 'left': return tr('dock.left', { target });
    case 'right': return tr('dock.right', { target });
    case 'top': return tr('dock.top', { target });
    case 'bottom': return tr('dock.bottom', { target });
    case 'center': return tr('dock.center', { target });
  }
}

export const dockMessages: DockviewMessages = {
  panelOpened: title => tr('dock.opened', { title }),
  panelClosed: title => tr('dock.closed', { title }),
  groupMaximized: title => tr('dock.maximized', { title }),
  groupRestored: title => tr('dock.restored', { title }),
  groupFloated: title => tr('dock.floated', { title }),
  groupDocked: title => tr('dock.docked', { title }),
  groupPoppedOut: title => tr('dock.newWindow', { title }),
  closeTab: title => tr('dock.closeTab', { title }),
  closeTabPlain: () => tr('common.close'),
  movePickTarget: (source, target, current, total) => tr('dock.target', { source, target, current, total }),
  movePickEdge: (edge, target) => tr('dock.chooseEdge', { location: location(edge, target) }),
  moveCommitted: (source, target, edge) => tr('dock.moved', { source, location: location(edge, target) }),
  moveCancelled: () => tr('dock.cancelled'),
  moveNotAllowed: () => tr('dock.notAllowed'),
  moveFloated: title => tr('dock.floated', { title }),
};
