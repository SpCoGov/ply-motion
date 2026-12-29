import { tr } from './i18n.ts';
import { retimeBeats, sliceMix } from './audio-envelope.ts';
import type { Asset, Edits, PieceKey, PieceAssetField, Project, Clip, BoardTone, Music } from './types.ts';
import { allowsLongAudio, customBuffers } from './audio.ts';
import { compressMusic } from './music-encoding.ts';

export const PIECE_KEYS: PieceKey[] = ['wk', 'wq', 'wr', 'wb', 'wn', 'wp', 'bk', 'bq', 'br', 'bb', 'bn', 'bp'];
export { pieceName } from './chess-labels.ts';
export const MAX_MEDIA_BYTES = 16 * 1024 * 1024;
export const MAX_EMBEDDED_DATA = 48 * 1024 * 1024;
const MAX_MUSIC_INPUT = 128 * 1024 * 1024;
const imageTypes = new Map(Object.entries({ png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', svg: 'svg+xml', bmp: 'bmp', avif: 'avif' }));
const audioTypes = new Map(Object.entries({ wav: 'wav', mp3: 'mpeg', m4a: 'mp4', aac: 'aac', ogg: 'ogg', opus: 'ogg', flac: 'flac', webm: 'webm' }));
export const IMAGE_ACCEPT = [...imageTypes.keys()].map(ext => '.' + ext).join(',');
export const AUDIO_ACCEPT = [...audioTypes.keys()].map(ext => '.' + ext).join(',');
const extension = (file: File) => /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() || '';
export function mediaKind(file: File) {
  const ext = extension(file);
  return imageTypes.has(ext) ? 'image' : audioTypes.has(ext) ? 'audio' : undefined;
}

// structuredClone copies multi-megabyte data URLs. Only the containers need
// copying: all fields in an Asset source are immutable primitive values.
export function cloneEdits(edits: Edits): Edits {
  const { assets, ...rest } = edits;
  const copy: Edits = structuredClone(rest);
  if (assets) copy.assets = assets.map(asset => ({ ...asset, source: { ...asset.source } }));
  return copy;
}

export const BOARD_COLORS = { light: '#ebecd0', dark: '#779556' };
export function boardSquareStyle(project: Project | undefined, tone: BoardTone) {
  const setting = project?.edits.boardStyle?.[tone];
  const asset = project?.edits.assets?.find(a => a.id === setting?.texture);
  return { color: setting?.color || BOARD_COLORS[tone], texture: asset?.source.kind === 'embedded' ? asset.source.data : null };
}

export function configuredAsset(project: Project | undefined, key: PieceKey | null, field: PieceAssetField): Asset | undefined {
  const id = key && project?.edits.pieceAssets?.[key]?.[field];
  return id ? project?.edits.assets?.find(asset => asset.id === id) : undefined;
}
export function audioPieceKey(project: Project, clip: Pick<Clip, 'id' | 'sourceId'>): PieceKey | null {
  const match = /^sound:(\d+)$/.exec(clip.sourceId || clip.id);
  const segment = match && project.segments[Number(match[1]) - 1];
  const piece = segment?.snapshot.pieces.find(p => segment.before[p.from] === segment.objectId);
  return piece ? `${piece.color}${piece.type}` : null;
}

export function validateEmbeddedAsset(asset: Asset) {
  const fail = () => { throw new Error(tr('project.invalidAsset')); };
  const source = asset?.source;
  if (!asset || Object.keys(asset).some(key => !['id', 'kind', 'source'].includes(key)) ||
    typeof asset.id !== 'string' || !/^custom:[\w-]{1,80}$/.test(asset.id) || !['image', 'audio'].includes(asset.kind) ||
    source?.kind !== 'embedded' || typeof source.name !== 'string' || !source.name.length || source.name.length > 256 || /[\x00-\x1f]/.test(source.name) ||
    typeof source.data !== 'string' || source.data.length > Math.ceil(MAX_MEDIA_BYTES * 4 / 3) + 256 ||
    Object.keys(source).some(key => !(asset.kind === 'audio' ? ['kind', 'name', 'data', 'durationMs'] : ['kind', 'name', 'data']).includes(key))) fail();
  if (!source || source.kind !== 'embedded') return;
  const match = /^data:(image\/png|audio\/(?:wav|x-wav|mpeg|mp4|aac|ogg|flac|webm));base64,([A-Za-z0-9+/]+={0,2})$/.exec(source.data);
  if (!match || match[2].length % 4 !== 0 ||
    (asset.kind === 'image' ? match[1] !== 'image/png' || !match[2].startsWith('iVBORw0KGgo')
      : !match[1].startsWith('audio/') || !Number.isFinite(source.durationMs) || source.durationMs! < 1 || source.durationMs! > 600000)) fail();
}

// Decoding is asynchronous. Check incoming files, external edits and saves against
// the same rules, reusing previously verified data when the media role is unchanged.
export async function checkProjectMedia(project: Project, previous?: Project | null) {
  const changed = (project.edits.assets || []).filter(asset => {
    const prior = previous?.edits.assets?.find(a => a.id === asset.id);
    return !prior || prior.kind !== asset.kind || prior.source.kind !== 'embedded' || asset.source.kind !== 'embedded'
      || prior.source.data !== asset.source.data || prior.source.durationMs !== asset.source.durationMs
      || !previous || allowsLongAudio(previous.edits, asset.id) !== allowsLongAudio(project.edits, asset.id);
  });
  await Promise.all(changed.filter(a => a.kind === 'image').map(async asset => {
    if (asset.source.kind !== 'embedded') throw new Error(tr('media.invalidImageSource'));
    const image = new Image(); image.src = asset.source.data;
    await image.decode().catch(() => { throw new Error(tr('media.readImage', { name: asset.source.kind === 'embedded' ? asset.source.name : asset.id })); });
    if (image.naturalWidth > 1024 || image.naturalHeight > 1024) throw new Error(tr('media.imageTooLarge'));
  }));
  const audio = changed.filter(a => a.kind === 'audio');
  if (audio.length) await customBuffers(project, undefined, new Set(audio.map(a => a.id)));
}

export function storeAsset(edits: Edits, asset: Asset, kind: 'image' | 'audio') {
  validateEmbeddedAsset(asset);
  if (asset.kind !== kind) throw new Error(tr('media.typeMismatch'));
  const existing = asset && edits.assets?.find(a => a.kind === asset.kind && a.source.kind === 'embedded' && asset.source.kind === 'embedded' && a.source.data === asset.source.data);
  if (!existing) (edits.assets ||= []).push(asset);
  return (existing || asset).id;
}
export function usedMediaIds(edits: Edits) {
  const used = new Set([...Object.values(edits.pieceAssets || {}).flatMap(setting => Object.values(setting || {})),
    ...Object.values(edits.boardStyle || {}).map(setting => setting?.texture), edits.music?.assetId,
    ...edits.audioClips?.map(c => c.assetId) || [], ...edits.overlays?.map(o => o.assetId) || []]);
  for (const a of Object.values(edits.annotations || {})) for (const mark of a.marks || [])
    if (mark.shape === 'image') used.add(mark.assetId);
  return used;
}
export function cleanAssets(edits: Edits) {
  const used = usedMediaIds(edits);
  for (const id of edits.library || []) used.add(id);
  edits.assets = (edits.assets || []).filter(a => used.has(a.id));
  if (!edits.assets.length) delete edits.assets;
  checkMediaBudget(edits);
}
export function checkMediaBudget(edits: Edits) {
  if ((edits.assets?.length || 0) > 139) throw new Error(tr('media.maxAssets'));
  if ((edits.assets || []).reduce((sum, a) => sum + (a.source.kind === 'embedded' ? a.source.data.length : 0), 0) > MAX_EMBEDDED_DATA)
    throw new Error(tr('media.projectLimit'));
}
export function assignPieceAsset(edits: Edits, keys: PieceKey[], field: PieceAssetField, asset: Asset | null) {
  if (keys.some(key => !PIECE_KEYS.includes(key)) || !['icon', 'move', 'capture'].includes(field)) throw new Error(tr('media.unknownPiece'));
  const id = asset && storeAsset(edits, asset, field === 'icon' ? 'image' : 'audio');
  const settings = edits.pieceAssets ||= {};
  for (const key of keys) {
    const next = { ...settings[key] };
    if (id) next[field] = id; else delete next[field];
    if (Object.keys(next).length) settings[key] = next; else delete settings[key];
  }
  if (!Object.keys(settings).length) delete edits.pieceAssets;
  cleanAssets(edits);
}
export function assignBoardStyle(edits: Edits, tone: BoardTone, change: { color?: string; texture?: Asset | null } | null) {
  if (!['light', 'dark'].includes(tone)) throw new Error(tr('board.unknownSquare'));
  const settings = edits.boardStyle ||= {}, next = { ...settings[tone] };
  if (change === null) delete settings[tone];
  else {
    if (change.color !== undefined) {
      if (!/^#[\da-f]{6}$/i.test(change.color)) throw new Error(tr('board.invalidColor'));
      next.color = change.color; delete next.texture;
    }
    if (change.texture !== undefined) { if (change.texture) next.texture = storeAsset(edits, change.texture, 'image'); else delete next.texture; }
    if (Object.keys(next).length) settings[tone] = next; else delete settings[tone];
  }
  if (!Object.keys(settings).length) delete edits.boardStyle;
  cleanAssets(edits);
}

export function musicFromAsset(edits: Edits, asset: Asset, startMs: number): Music {
  return { assetId: storeAsset(edits, asset, 'audio'), startMs, offsetMs: 0, durationMs: asset.source.kind === 'embedded' ? asset.source.durationMs! : 0, volume: .6 };
}
export function assignMusic(edits: Edits, asset: Asset | null) {
  if (asset) {
    const trackId = edits.music?.trackId;
    edits.music = musicFromAsset(edits, asset, 0);
    if (trackId) edits.music.trackId = trackId;
  }
  else delete edits.music;
  cleanAssets(edits);
}

export function changeMusicTiming(edits: Edits, timing: Partial<Pick<Music, 'startMs' | 'offsetMs' | 'durationMs'>>) {
  const before = edits.music; if (!before) return;
  const source = edits.assets?.find(a => a.id === before.assetId)?.source;
  const music = { ...before, ...timing };
  const rate = music.rate ?? 1;
  if (source?.kind === 'embedded') music.durationMs = Math.min(music.durationMs, (source.durationMs! - music.offsetMs) / rate, 120000000 - music.startMs);
  const from = (music.offsetMs - before.offsetMs) / rate;
  edits.music = { ...sliceMix(before, before.durationMs, from, from + music.durationMs), assetId: before.assetId, volume: before.volume, startMs: music.startMs, offsetMs: music.offsetMs, durationMs: music.durationMs };
  retimeBeats(edits, before, music, true);
}

export async function importMedia(file: File, kind: 'image' | 'audio'): Promise<Asset> {
  if (kind === 'audio') return (await importAudio(file, 'effect')).asset;
  if (!file.size || file.size > MAX_MEDIA_BYTES) throw new Error(tr('media.imageLimit'));
  const id = `custom:${crypto.randomUUID()}`, name = file.name;
  const mime = imageTypes.get(extension(file));
  if (!mime) throw new Error(tr('media.imageFormats'));
  // Explorer may provide no MIME type, especially for SVG.
  const url = URL.createObjectURL(file.slice(0, file.size, 'image/' + mime)), image = new Image();
  try {
    image.src = url;
    await image.decode().catch(() => { throw new Error(tr('media.decodeImage', { name })); });
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 4096 || image.naturalHeight > 4096) throw new Error(tr('media.imageDimensions'));
    const scale = Math.min(1, 1024 / image.naturalWidth, 1024 / image.naturalHeight);
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d'); if (!ctx) throw new Error(tr('media.unreadableImage'));
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const asset: Asset = { id, kind, source: { kind: 'embedded', name, data: canvas.toDataURL('image/png') } };
    validateEmbeddedAsset(asset);
    return asset;
  } finally { URL.revokeObjectURL(url); }
}

export async function importAudio(file: File, role: 'music' | 'effect', signal = new AbortController().signal) {
  const music = role === 'music', limit = music ? MAX_MUSIC_INPUT : MAX_MEDIA_BYTES;
  let mime = audioTypes.get(extension(file));
  if (!mime) throw new Error(tr('media.audioFormats'));
  if (!file.size || file.size > limit) throw new Error(tr(music ? 'media.musicFileLimit' : 'media.audioFileLimit', { limit: limit / 1024 / 1024 }));
  const ctx = new OfflineAudioContext(1, 1, 48000);
  const decode = async (source: Blob) => {
    const bytes = await source.arrayBuffer();
    signal.throwIfAborted();
    const buffer = await ctx.decodeAudioData(bytes).catch(() => {
      throw new Error(tr('audio.decode', { name: file.name }));
    });
    signal.throwIfAborted();
    if (buffer.duration <= 0 || buffer.duration > (music ? 600 : 60)) throw new Error(music ? tr('audio.musicLimit') : tr('audio.effectLimit'));
    return buffer;
  };
  let source: Blob = file, buffer = await decode(file);
  if (source.size > MAX_MEDIA_BYTES) {
    source = await compressMusic(buffer, signal);
    if (source.size > MAX_MEDIA_BYTES) throw new Error(tr('audio.compressedLimit'));
    mime = 'aac';
    // Measure and analyze the exact samples used for playback, including codec padding.
    buffer = await decode(source);
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error(tr('audio.readError')));
    reader.readAsDataURL(source);
  });
  signal.throwIfAborted();
  const asset: Asset = { id: `custom:${crypto.randomUUID()}`, kind: 'audio', source: {
    kind: 'embedded', name: file.name, data: `data:audio/${mime};base64,${data}`, durationMs: Math.ceil(buffer.duration * 1000),
  } };
  validateEmbeddedAsset(asset);
  return { asset, buffer };
}
