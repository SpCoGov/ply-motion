import { tr } from '../../lib/i18n.ts';
import { Button } from './button';

export function SaveDialogActions({ onClose, closeLabel = tr('common.cancel'), saveLabel, busy, saveDisabled }: {
  onClose: () => void; closeLabel?: string; saveLabel?: string; busy?: boolean; saveDisabled?: boolean;
}) {
  return <div className="dialog-actions">
    <Button icon="close" variant="ghost" disabled={busy} onClick={onClose}>{closeLabel}</Button>
    {saveLabel && <Button icon="save" type="submit" variant="accent" disabled={busy || saveDisabled}>{saveLabel}</Button>}
  </div>;
}
