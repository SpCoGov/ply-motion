import { tr } from './i18n.ts';

// Original Google Material Symbols SVGs, stored locally. See assets/material/README.md.
export type MaterialIconName =
  | 'add' | 'analytics' | 'check' | 'chevron_right' | 'close' | 'content_copy' | 'dashboard' | 'delete'
  | 'description' | 'diamond' | 'drag_handle' | 'expand_more' | 'file_download' | 'file_upload'
  | 'first_page' | 'folder_open' | 'image' | 'info' | 'last_page' | 'list' | 'lock' | 'lock_open'
  | 'format_bold' | 'format_italic' | 'format_underlined' | 'format_clear' | 'rotate_right'
  | 'memory' | 'open_in_new' | 'pause' | 'play_arrow' | 'redo' | 'refresh' | 'replay' | 'restart_alt'
  | 'save' | 'save_as' | 'settings' | 'skip_next' | 'skip_previous' | 'swap_horiz' | 'timeline' | 'tune'
  | 'undo' | 'video_file' | 'view_quilt' | 'visibility' | 'visibility_off' | 'volume_off' | 'volume_up';

// Bundle the masks with the UI so controls are complete on the first paint.
const icons = import.meta.glob<string>('../assets/material/*.svg', { eager: true, query: '?inline', import: 'default' });

export function materialIconMask(name: MaterialIconName) {
  const url = icons[`../assets/material/${name}.svg`];
  if (!url) throw new Error(tr('app.missingIcon', { name }));
  return `url("${url}")`;
}

