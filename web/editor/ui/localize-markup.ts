import { subscribeLocale, tr, type MessageKey } from '../../lib/i18n.ts';
import { prepareButtons } from './dom-button';

// Only the static templates contain these markers. Never parse a translation as HTML.
export function localizeMarkup(root: HTMLElement) {
  // Bind the final text nodes once, before panels and dialogs move into the UI.
  // This leaves inputs, event handlers and dynamically replaced content intact.
  prepareButtons(root);
  const bindings: (() => void)[] = [];
  const text = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    const node = text.currentNode as Text;
    if (node.data.includes('{{')) {
      const template = node.data;
      bindings.push(() => {
        node.data = template.replace(/\{\{([\w.]+)\}\}/g, (_, key: MessageKey) => tr(key));
      });
    }
  }
  for (const attribute of ['aria-label', 'title', 'placeholder']) {
    const marker = 'data-i18n-' + attribute;
    for (const node of root.querySelectorAll('[' + marker + ']')) {
      const key = node.getAttribute(marker) as MessageKey;
      const title = attribute === 'aria-label' && node.matches('button.ui-icon-only:not([data-i18n-title])');
      bindings.push(() => {
        const label = tr(key);
        node.setAttribute(attribute, label);
        if (title) node.setAttribute('title', label);
      });
      node.removeAttribute(marker);
    }
  }
  const refresh = () => { for (const bind of bindings) bind(); };
  refresh();
  return subscribeLocale(refresh);
}
