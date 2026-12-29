// Elements of the static panels and the short status message.
import { tr } from '../lib/i18n.ts';

type AppElements = {
  eventName: HTMLElement;
  board: HTMLElement;
  flip: HTMLButtonElement;
  first: HTMLButtonElement;
  prev: HTMLButtonElement;
  framePrev: HTMLButtonElement;
  play: HTMLButtonElement;
  frameNext: HTMLButtonElement;
  next: HTMLButtonElement;
  last: HTMLButtonElement;
  replayMove: HTMLButtonElement;
  gameResult: HTMLElement;
  topPlayer: HTMLElement;
  topSide: HTMLElement;
  topAccuracy: HTMLElement;
  bottomPlayer: HTMLElement;
  bottomSide: HTMLElement;
  bottomAccuracy: HTMLElement;
  evalFill: HTMLElement;
  evalText: HTMLElement;
  positionCount: HTMLElement;
  reviewStats: HTMLElement;
  reviewStatsBody: HTMLElement;
  depth: HTMLSelectElement;
  analyze: HTMLButtonElement;
  engineStatus: HTMLElement;
  progressText: HTMLElement;
  progress: HTMLProgressElement;
  moves: HTMLElement;
  opening: HTMLElement;
  nagSource: HTMLElement;
  message: HTMLElement;
  importDialog: HTMLDialogElement;
  importForm: HTMLFormElement;
  closeImport: HTMLButtonElement;
  pgn: HTMLTextAreaElement;
  importError: HTMLElement;
  fileButton: HTMLButtonElement;
  sampleButton: HTMLButtonElement;
  pgnFile: HTMLInputElement;
  unsavedDialog: HTMLDialogElement;
  archiveDialog: HTMLDialogElement;
  videoDialog: HTMLDialogElement;
  videoForm: HTMLFormElement;
  closeVideo: HTMLButtonElement;
  videoFields: HTMLFieldSetElement;
  videoRange: HTMLSelectElement;
  videoPreview: HTMLElement;
  videoPreset: HTMLSelectElement;
  videoWidth: HTMLInputElement;
  videoHeight: HTMLInputElement;
  videoFps: HTMLSelectElement;
  videoPlaybackRate: HTMLSelectElement;
  videoCrf: HTMLInputElement;
  videoBitrate: HTMLInputElement;
  videoSound: HTMLInputElement;
  nativeDetail: HTMLSelectElement;
  sendPremiere: HTMLButtonElement;
  stopPremiere: HTMLButtonElement;
  copyNativePath: HTMLButtonElement;
  videoShowNames: HTMLInputElement;
  videoShowMove: HTMLInputElement;
  videoShowEvaluation: HTMLInputElement;
  videoEstimate: HTMLElement;
  videoProgress: HTMLProgressElement;
  videoMetrics: HTMLElement;
  videoSpeed: HTMLElement;
  videoEta: HTMLElement;
  videoStatus: HTMLElement;
  cancelVideo: HTMLButtonElement;
  startVideo: HTMLButtonElement;
};

let detachedRoots: HTMLElement[] = [];
// Panels that are not open are kept outside the document and stay reachable by id.
export function attachRoots(roots: HTMLElement[]) { detachedRoots = roots; }
export function $<K extends keyof AppElements>(id: K): AppElements[K];
export function $<T extends HTMLElement = HTMLElement>(id: string): T;

export function $(id: string): HTMLElement {
  const element = document.getElementById(id) || detachedRoots.map(root => root.querySelector<HTMLElement>(`[id="${id}"]`)).find(Boolean);
  if (!element) throw new Error(tr('app.missingElement', { id }));
  return element;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function message(text: string) {
  const toast = $('message');
  toast.textContent = text.replace(/(?<!\.)[。.]$/, '');
  toast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.hidden = true, 5000);
}
