import { tr, localizedTable } from '../lib/i18n.ts';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ColorField, previewColor } from './ui/color-field';
import { previewBoardColors } from '../lib/color-preview.ts';
import { refreshPreview } from '../app/transport.ts';
import { editProject } from '../app/edits.ts';
import { PIECE_KEYS, pieceName, configuredAsset, assignPieceAsset, assignBoardStyle, boardSquareStyle, importMedia, AUDIO_ACCEPT, IMAGE_ACCEPT } from '../lib/assets.ts';
import { pieceSource, renderBoard } from '../lib/board.ts';
import { pieceAssetLocked, trackState } from '../lib/editing.ts';
import { soundBuffers, scheduleSound } from '../lib/audio.ts';
import type { PieceKey, PieceAssetField, SoundKind, Asset, BoardTone } from '../lib/types.ts';
import { useEditor } from './store';
import { MediaBin } from './media-bin';
import { Button } from './ui/button';

const labels = localizedTable(() => ({ icon: tr('piece.icon'), move: tr('audio.moveSound'), capture: tr('audio.captureSound') }));
export function Assets() {
  const project = useEditor(s => s.project)!, chesscom = useEditor(s => s.chesscom), fileBusy = useEditor(s => s.fileBusy);
  const [selected, setSelected] = useState<PieceKey | 'board' | null>(null), [pending, setPending] = useState(false), [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null);
  const boardPreview = useRef<HTMLDivElement>(null), boardLocked = trackState(project, 'board').locked;
  const choice = useRef<{ keys: PieceKey[] | BoardTone; field: PieceAssetField; epoch: number; assets: typeof project.assets } | null>(null);
  const epoch = useRef(0), audition = useRef(0), audio = useRef<AudioContext | null>(null), source = useRef<AudioScheduledSourceNode | null>(null);
  const stopAudio = () => {
    ++audition.current;
    try { source.current?.stop(); } catch { /* Already ended. */ }
    source.current = null;
    if (audio.current) void audio.current.close().catch(() => {});
    audio.current = null;
  };
  const close = () => { ++epoch.current; choice.current = null; setPending(false); stopAudio(); dialog.current?.close(); setSelected(null); };
  useEffect(() => {
    if (selected) dialog.current?.showModal();
    if (selected === 'board' && boardPreview.current) renderBoard(boardPreview.current, '8/8/8/8/8/8/8/8 w - - 0 1', { project });
    return stopAudio;
  }, [selected, project, chesscom]);
  useEffect(() => {
    const board = boardPreview.current;
    if (selected !== 'board' || !board) return;
    return previewColor.subscribe((next, prev) => previewBoardColors(board, project, next.draft, prev.draft));
  }, [selected, project]);
  useEffect(() => () => { ++epoch.current; stopAudio(); }, []);
  const choose = (keys: PieceKey[] | BoardTone, field: PieceAssetField, drop?: DragEvent) => {
    if (pending || fileBusy) return;
    if (drop && drop.dataTransfer.files.length !== 1) { setError(tr('media.dropOne')); return; }
    refreshPreview(); stopAudio(); setError('');
    choice.current = { keys, field, epoch: ++epoch.current, assets: project.assets };
    if (drop) { void load(drop.dataTransfer.files[0]); return; }
    input.current!.accept = field === 'icon' ? IMAGE_ACCEPT : AUDIO_ACCEPT;
    input.current!.value = ''; input.current!.click();
  };
  const apply = (keys: PieceKey[] | BoardTone, field: PieceAssetField, asset: Asset | null) => {
    stopAudio(); setError(editProject(edits => typeof keys === 'string' ? assignBoardStyle(edits, keys, { texture: asset }) : assignPieceAsset(edits, keys, field, asset)) || '');
  };
  const load = async (file: File | undefined) => {
    const request = choice.current; if (!file || !request) return;
    setPending(true);
    try {
      const asset = await importMedia(file, request.field === 'icon' ? 'image' : 'audio');
      if (request.epoch !== epoch.current) return;
      if (useEditor.getState().project!.assets !== request.assets || useEditor.getState().fileBusy) throw new Error(tr('media.projectSwitched'));
      apply(request.keys, request.field, asset);
    } catch (caught) { if (request.epoch === epoch.current) setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { if (request.epoch === epoch.current) { setPending(false); choice.current = null; } }
  };
  const listen = async (kind: SoundKind) => {
    stopAudio(); setError('');
    const token = audition.current, ctx = new AudioContext(); audio.current = ctx;
    try {
      const [, buffers] = await Promise.all([ctx.resume(), soundBuffers(project)]);
      if (token !== audition.current) return;
      const asset = configuredAsset(project, selected === 'board' ? null : selected, kind), buffer = buffers[asset?.id || kind];
      if (!buffer) throw new Error(tr('audio.unreadable'));
      source.current = scheduleSound(ctx, buffer, ctx.currentTime);
    } catch (caught) { if (token === audition.current) { stopAudio(); setError(caught instanceof Error ? caught.message : String(caught)); } }
  };
  return <div className="panel-body assets-panel">
    <MediaBin />
    <strong className="media-piece-heading">{tr('board.piecesAndBoard')}</strong>
    {(['w', 'b'] as const).map(color => <div className="piece-library" key={color}>{PIECE_KEYS.filter(key => key[0] === color).map(key =>
      <Button variant="plain" key={key} icon={<img src={pieceSource(key[1], color, chesscom, project)} alt="" draggable={false} />}
        disabled={fileBusy || pending} aria-label={tr('piece.configure', { piece: pieceName(key) })} title={pieceName(key)}
        onClick={() => { refreshPreview(); setError(''); ++epoch.current; setSelected(key); }} />)}</div>)}
    <Button icon="tune" className="board-asset-button" disabled={fileBusy || pending} onClick={() => { refreshPreview(); setError(''); ++epoch.current; setSelected('board'); }}>{tr('board.configure')}</Button>
    <input ref={input} type="file" hidden aria-label={tr('piece.import')} onChange={e => void load(e.target.files?.[0])} />
    <dialog className="piece-settings-dialog" ref={dialog} aria-labelledby="piece-settings-title" onCancel={e => { e.preventDefault(); close(); }} onClose={() => { if (selected) close(); }}>
      <div className="dialog-heading"><h2 id="piece-settings-title">{selected === 'board' ? tr('board.settings') : selected && tr('piece.settings', { piece: pieceName(selected) })}</h2><Button icon="close" variant="ghost" aria-label={selected === 'board' ? tr('board.closeSettings') : tr('piece.closeSettings')} onClick={close} /></div>
      {selected === 'board' ? <><div className="board-settings-preview" role="img" aria-label={tr('board.preview')} ref={boardPreview} />
        <div className="piece-settings-fields">{(['light', 'dark'] as const).map(tone => {
          const label = tone === 'light' ? tr('board.lightSquares') : tr('board.darkSquares'), style = boardSquareStyle(project, tone);
          const asset = project.edits.assets?.find(a => a.id === project.edits.boardStyle?.[tone]?.texture);
          return <section key={tone} onDrop={e => boardLocked ? setError(tr('board.locked')) : choose(tone, 'icon', e)}><div className="asset-field-heading"><strong>{label}</strong><span title={asset?.source.kind === 'embedded' ? asset.source.name : ''}>{asset?.source.kind === 'embedded' ? asset.source.name : tr('paint.solid')}</span></div>
            <div className="asset-field-actions"><label className="board-color-picker">{tr('paint.color')}<ColorField label={tr('paint.colorFor', { label })} value={style.color}
              disabled={pending || fileBusy || boardLocked} preview={color => ({ kind: 'square', tone, color })}
              change={color => setError(editProject(edits => assignBoardStyle(edits, tone, { color })) || '')} /></label>
              <Button icon="image" disabled={pending || fileBusy || boardLocked} aria-label={tr('paint.chooseTextureFor', { label })} onClick={() => choose(tone, 'icon')}>{tr('paint.chooseTexture')}</Button>
              <Button icon="close" disabled={!style.texture || pending || fileBusy || boardLocked} aria-label={tr('paint.removeTextureFor', { label })} onClick={() => apply(tone, 'icon', null)}>{tr('paint.removeTexture')}</Button>
              <Button icon="restart_alt" disabled={!project.edits.boardStyle?.[tone] || pending || fileBusy || boardLocked} aria-label={tr('common.resetFor', { label })} onClick={() => setError(editProject(edits => assignBoardStyle(edits, tone, null)) || '')}>{tr('common.restoreDefaults')}</Button>
            </div></section>;
        })}</div></> : selected && <><img className="piece-settings-preview" src={pieceSource(selected[1], selected[0], chesscom, project)} alt={pieceName(selected)} />
        <div className="piece-settings-fields">{(['icon', 'move', 'capture'] as const).map(field => {
          const locked = pieceAssetLocked(project, selected, field);
          const asset = configuredAsset(project, selected, field), name = asset?.source.kind === 'embedded' ? asset.source.name : field === 'icon' ? chesscom ? 'NEO' : 'CBURNETT' : tr('piece.chesscomDefault');
          return <section key={field} onDrop={e => locked ? setError(tr('track.locked')) : choose([selected], field, e)}><div className="asset-field-heading"><strong>{labels[field]}{locked ? tr('track.lockedNote') : ''}</strong><span title={name}>{name}</span></div>
            <div className="asset-field-actions"><Button icon="file_upload" disabled={pending || fileBusy || locked} aria-label={tr('piece.chooseAsset', { piece: pieceName(selected), field: labels[field] })} onClick={() => choose([selected], field)}>{tr('common.chooseFile')}</Button>
              {field !== 'icon' && <Button icon="play_arrow" disabled={pending} aria-label={tr('audio.previewField', { field: labels[field] })} onClick={() => void listen(field)}>{tr('audio.preview')}</Button>}
              <Button icon="restart_alt" disabled={!asset || pending || fileBusy || locked} aria-label={tr('piece.restoreAsset', { piece: pieceName(selected), field: labels[field] })} onClick={() => apply([selected], field, null)}>{tr('common.restoreDefaults')}</Button>
              {field !== 'icon' && <Button icon="swap_horiz" disabled={pending || fileBusy || locked} aria-label={tr('piece.applyToAll', { field: labels[field] })} onClick={() => apply(PIECE_KEYS, field, asset || null)}>{tr('piece.applyAll')}</Button>}
            </div></section>;
        })}</div></>}
      <div className="asset-feedback" role="status">{pending ? tr('media.importing') : error}</div>
      <div className="dialog-actions"><Button icon="check" variant="accent" onClick={close}>{tr('common.finish')}</Button></div>
    </dialog>
  </div>;
}
