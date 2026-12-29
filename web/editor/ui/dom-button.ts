import { tr } from '../../lib/i18n.ts';
import { materialIconMask, type MaterialIconName } from '../../lib/material-icons.ts';

// Legacy panels and the detached window retain their DOM nodes and event handlers.
export function setButtonContent(button: HTMLButtonElement, name: MaterialIconName, label = '') {
  const icon = document.createElement('span');
  icon.className = 'material-icon';
  icon.dataset.icon = name;
  icon.setAttribute('aria-hidden', 'true');
  icon.style.maskImage = materialIconMask(name);
  button.classList.add('ui-button');
  button.classList.toggle('ui-icon-only', !label);
  button.replaceChildren(icon, label);
}

export function prepareButtons(root: ParentNode) {
  for (const button of root.querySelectorAll<HTMLButtonElement>('button[data-icon]')) {
    setButtonContent(button, button.dataset.icon as MaterialIconName, button.textContent.trim());
    button.removeAttribute('data-icon');
  }
}

export function playAction(playing: boolean, context = '') {
  return { icon: playing ? 'pause' : 'play_arrow', label: context ? tr(playing ? 'playback.pauseContext' : 'playback.playContext', { context }) : tr(playing ? 'playback.pause' : 'playback.play') } as const;
}

export function analysisAction(running: boolean, reviewed: boolean) {
  if (running) return { icon: 'close', label: tr('review.cancel') } as const;
  if (reviewed) return { icon: 'refresh', label: tr('review.again') } as const;
  return { icon: 'analytics', label: tr('review.start') } as const;
}

export function setPlayButton(button: HTMLButtonElement, playing: boolean, context = '') {
  const { icon, label } = playAction(playing, context);
  if (button.ariaPressed === String(playing) && button.ariaLabel === label) return;
  setButtonContent(button, icon, button.textContent ? label : '');
  button.title = button.ariaLabel = label;
  button.ariaPressed = String(playing);
}
