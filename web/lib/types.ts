import type { Color, PieceSymbol, Square } from '../vendor/chess.ts';
import type { NagId, StatusKind } from './glyphs.ts';
export type { Color, PieceSymbol, Square, NagId, StatusKind };

export type ClassId = 'brilliant' | 'great' | 'best' | 'excellent' | 'good' | 'forced' | 'book' | 'inaccuracy' | 'mistake' | 'miss' | 'blunder';
// Older projects may store PGN codes and alternate side IDs outside the visible palette.
export type StoredNag = NagId | `${StatusKind}-${Color}` | `$${number}`;
export type Phase = 'opening' | 'middlegame' | 'endgame';
export type Outcome = { result: string; winner: Color | null };
export type OutcomeMarker = { square: Square; icon: 'win' | 'loss' | 'draw'; side: Color; title: string };
export type Motif = { kind: string; text: string };
export type Move = {
  san: string; uci: string; from: Square; to: Square; color: Color; flags: string;
  promotion?: PieceSymbol; captured?: PieceSymbol; fenBefore: string; fenAfter: string;
  moveNo: number; nags: number[]; ply: number; cls?: ClassId; motif?: Motif | null;
  cpWhite?: number; mateWhite?: number | null;
};
export type Game = { headers: Record<string, string>; startFen: string; moves: Move[]; pgn: string; outcome: Outcome | null };
export type Evaluation = { cp: number | null; mate: number | null; wdl?: number[] | null; depth?: number; multipv?: number; pv?: string[]; move?: string };
export type EngineNode = { stm?: string; bestmove?: string | null; best: Evaluation | null; played?: Evaluation; lines: Evaluation[] };
export type EngineSettings = { threads: number; hash: number; depth: number; movetime: number; multipv: number };
export type EngineSource = { name: string; url?: string; path?: string };
export type SearchOptions = { depth?: number; movetime?: number; multipv?: number; startFen?: string; moves?: string[]; searchmoves?: string[] };
export type ReviewEngine = { newGame?: () => Promise<unknown>; analyse: (fen: string, options: SearchOptions) => Promise<EngineNode> };
export type AnalyzedMove = Move & {
  reason?: string; cls: ClassId; phase: Phase; cpWhite: number; mateWhite: number | null;
  playedCpWhite: number; playedMateWhite: number | null; bestMove: string | null;
  expectedScoreBest: number; expectedScorePlayed: number; expectedPointsLoss: number; moveAccuracy: number;
  bestSan: string | null; bestFrom: string | null; bestTo: string | null; bestPromo: string | null;
  bestCpWhite: number; bestMateWhite: number | null; bestLine: string[] | null;
  showBetter: boolean; motif: Motif | null; afterLine: string[] | null; sacPiece: PieceSymbol | null;
  sacGiven: number | null; onlyGap: number | null; opening: string | null; loss?: number; cpLoss?: number;
};
export type Review = {
  scoreModel?: string; moves: AnalyzedMove[]; accWhite: number | null; accBlack: number | null;
  phases: Record<Phase, Record<Color, { acc: number; n: number } | null>>;
  est: Record<Color, { elo: number; lo: number; hi: number } | null>;
  counts: Record<Color, Record<ClassId, number>>; opening: string[] | null;
};
export type Easing = 'linear' | 'hold' | number[];
export type Keyframe = { time: number; value: number; easing: Easing };
export type MotionFrame = { offset: number; x: number; y: number; rotation: number; scale: number; opacity: number; easing: Easing };
export type MotionAxis = 'x' | 'y' | 'rotation' | 'scale' | 'opacity';
export type MotionEdit = { frames: MotionFrame[]; easing: Easing; tracks?: Partial<Record<MotionAxis, Keyframe[]>> };
export type Motion = MotionEdit & { id: string; clipId: string; label: string; startMs: number; durationMs: number };
export type SceneObject = { id: string; kind: string; group: string; color?: Color; initialType?: PieceSymbol; initialSquare?: string; visual: Record<string, number>; tracks?: Record<string, Keyframe[]> };
export type MovingPiece = { from: string; to: string; type: PieceSymbol; color: Color; start: number; duration: number };
export type Relation = { kind: 'attack' | 'defense' | 'pin' | 'skewer'; from: string; to: string; via?: string; piece: PieceSymbol; value: number };
export type RelationStep = { square: string; tone: string; attacked: boolean };
export type FreePiece = { from: string; to: string; gain: number; piece: PieceSymbol };
export const EFFECTS = ['previous', 'target', 'move', 'land', 'capture', 'promotion', 'settle', 'relation', 'relation-square', 'relation-exit', 'check', 'hit', 'gift', 'nag', 'result', 'king-fall', 'winner', 'nag-exit'] as const;
export type Effect = typeof EFFECTS[number];
export type SoundKind = 'move' | 'capture';
export type PieceKey = `${Color}${PieceSymbol}`;
export type PieceAssetField = 'icon' | SoundKind;
export type BoardTone = 'light' | 'dark';
export type SoundCue = AudioEnvelope & { at: number; kind: SoundKind | 'music'; durationMs: number; muted?: boolean; assetId?: string; offsetMs?: number; volume?: number };
export type EventParams = { piece?: MovingPiece; relation?: Relation; step?: RelationStep; duration?: number; enterDuration?: number; sound?: SoundKind };
export type AnimationEvent = EventParams & { at: number; type: Effect | 'complete'; giftOnly?: boolean; clipId?: string; motions?: Record<string, MotionEdit>; objectId?: string; hidden?: boolean; copied?: boolean; editorDuration?: number; easing?: Easing; pathId?: string; impact?: { from: string; target: string } };
export type Director = { id: 'classic' | 'focus' | 'lively'; version: number; intensity?: number };
export type AnimationSnapshot = { cls: StoredNag | null; pieces: MovingPiece[]; capturedSquare: string | null; relations: Relation[]; fork: boolean; freePiece: FreePiece | null; check: string | null; mate: boolean; nagAt: number; outcome: Outcome | null; director?: Director };
export type AnimationPlan = AnimationSnapshot & { cls: NagId | null; move: Move; duration: number; overlayEndMs?: number; startMs?: number; events: AnimationEvent[]; identity?: Segment };
export type Segment = { id: string; ply: number; objectId: string; before: Record<string, string>; after: Record<string, string>; capturedObjectId: string | null; capturedSquare: string | null; rookObjectId: string | null; promotion: PieceSymbol | null; durationMs: number; overlayEndMs?: number; startMs?: number; snapshot: AnimationSnapshot; annotationEvents?: AnimationEvent[] };
export type Clip = { id: string; objectId: string; moveId: string | null; kind: string; effect: Effect | 'sound'; startMs: number; durationMs: number; params: EventParams; hidden?: boolean; copied?: boolean; sourceId?: string; spanControlled?: boolean; easing?: Easing; motions?: Record<string, MotionEdit> };
export type TrackState = { locked?: boolean; hidden?: boolean; muted?: boolean; solo?: boolean; sync?: boolean };
export type CameraPose = { x: number; y: number; scale: number; rotation: number };
export type CameraKey = CameraPose & { time: number; easing: Easing };
export type CameraFocus = { scale: number; durationMs: number };
export type CameraShake = { id: string; startMs: number; durationMs: number; strength: number; frequencyHz?: number };
export type Camera = { keys: CameraKey[]; shakes: CameraShake[];
  follow?: { enabled: boolean; moves: Record<string, CameraFocus> } };
export type VolumeKey = { time: number; value: number };
export type AudioEnvelope = {
  trackId?: string; volume?: number; gainDb?: number; rate?: number; preservePitch?: boolean; offsetMs?: number;
  volumeKeys?: VolumeKey[]; fadeInMs?: number; fadeOutMs?: number;
  // Levels at a cut inside an existing fade. Omitted for a full fade to/from silence.
  fadeStart?: number; fadeEnd?: number;
};
export type Music = AudioEnvelope & { assetId: string; startMs: number; offsetMs: number; durationMs: number; volume: number };
// Ranges use the same UTF-16 offsets as textarea selectionStart/selectionEnd.
export type TextFormat = {
  fontFamily: string; fontSize: number; fontWeight: 400 | 600 | 700; color: string;
  italic: boolean; underline: boolean; strokeWidth: number; strokeColor: string; letterSpacing: number;
};
export type TextRange = { start: number; end: number };
export type TextRun = TextRange & { style: Partial<TextFormat> };
export type Overlay = Partial<TextFormat> & {
  id: string; kind: 'text' | 'image'; text: string; assetId?: string;
  startMs: number; durationMs: number; x: number; y: number; width: number; fontSize: number; color: string;
  align: 'left' | 'center' | 'right'; lineHeight?: number; runs?: TextRun[];
  // Scale is a multiplier. Track times are fractions of this clip's duration.
  scale?: number; tracks?: Partial<Record<MotionAxis, Keyframe[]>>;
  opacity: number; rotation: number; fadeInMs: number; fadeOutMs: number; hidden: boolean; locked: boolean;
};
export type Composition = { x: number; y: number; scale: number; rotation: number; background: string; coordinates: boolean };
export type SquarePaint = {
  mode: 'solid' | 'linear' | 'radial' | 'along' | 'cycle' | 'flow' | 'rainbow';
  color: string; endColor?: string; opacity: number; angle?: number; periodMs?: number;
};
export type PathEdit = {
  squares?: string[]; kind?: 'attack' | 'defense'; hidden?: boolean; hit?: boolean;
  startMs?: number; stepMs?: number; holdMs?: number; fadeMs?: number;
  paint?: SquarePaint; colors?: Record<string, SquarePaint>;
};
// Missing span keeps the original, blocking move timing. Steps include the source ply.
// Time spans moved outside their authoring move's local time range can
// have an independent start without moving the mark/NAG to another ply.
export type AnnotationSpan = { mode: 'moves'; steps: number } | { mode: 'time'; durationMs: number; timelineStartMs?: number } | { mode: 'end' };
type MarkBase = { id: string; square: string; span?: AnnotationSpan; startMs?: number; durationMs?: number; hidden?: boolean };
export type SquareMark = MarkBase & (
  { shape: 'fill' | 'ring' | 'border' | 'dot' | 'cross'; paint: SquarePaint; size?: number } |
  { shape: 'image'; assetId: string; size: number; rotation: number; opacity: number; behind: boolean }
);
export type MoveAnnotations = {
  // Absence follows the PGN or analysis. null explicitly suppresses its badge.
  nag?: StoredNag | null; nagSpan?: AnnotationSpan; nagSize?: number; from?: SquarePaint; to?: SquarePaint;
  paths?: Record<string, PathEdit>; marks?: SquareMark[];
};
// Front to back. 'back' is on the squares, 'underlay' is behind the grid.
// Older projects stored auto-packed groups without ids. An explicit V track
// persists even when empty, with overlapping keys ordered front to back.
export type VisualLayer = {
  id?: string; name?: string; height?: number;
  before?: string; // Interleave this V track immediately before a specific piece.
  band: 'screen' | 'badge' | 'front' | 'back' | 'underlay'; keys: string[];
  hidden?: boolean; locked?: boolean;
};
export type WorkArea = { inMs?: number; outMs?: number };
export type Edits = {
  effectDefaults?: import('./effect-switches.ts').SwitchId[];
  effectSwitches?: Record<string, import('./effect-switches.ts').MoveSwitches>;
  animationDefaults?: import('./animation-presets.ts').AnimationRule[];
  workArea?: WorkArea;
  objects: Record<string, { visual?: Record<string, number>; tracks?: Record<string, Keyframe[]> }>;
  clips: Record<string, { startMs?: number; durationMs?: number; hidden?: boolean; easing?: Easing; motions?: Record<string, MotionEdit>; animationSource?: 'auto' | 'batch' }>;
  copies: { id: string; sourceId: string; startMs: number; durationMs: number }[];
  segments: Record<string, { durationMs: number }>;
  // Extra time before each move, relative to the normal or beat-aligned sequence.
  movePauses?: Record<string, number>;
  annotations?: Record<string, MoveAnnotations>;
  visualLayers?: VisualLayer[];
  objectOrder?: string[]; // Front to back. The PGN object table stays immutable.
  camera?: Camera; music?: Music; beats?: number[]; beatSync?: Record<string, number>; beatOffsets?: Record<string, number>; beatStarts?: Record<string, number>;
  // Overlapping moves: fade the paths of a move as soon as the next one starts.
  fadePreviousPaths?: boolean;
  pending?: Pick<Clip, 'id' | 'objectId' | 'moveId' | 'effect' | 'durationMs'>[];
  trackStates?: Record<string, TrackState>; assets?: Asset[];
  // Library membership is independent of the clips that reference these assets.
  library?: string[];
  audioClips?: (Music & { id: string; beatLinked?: boolean })[];
  audioTracks?: { id: string; name: string }[];
  pieceAssets?: Partial<Record<PieceKey, Partial<Record<PieceAssetField, string>>>>;
  boardStyle?: Partial<Record<BoardTone, { color?: string; texture?: string }>>;
  overlays?: Overlay[]; composition?: Composition; coordinates?: { x: number; y: number; scale: number; rotation: number; opacity: number }; audio?: Record<string, AudioEnvelope>;
};
export type VideoSettings = { width: number; height: number; fps: number; crf: number; bitrate: number; speed: number; sound: boolean; showNames: boolean; showMove: boolean; showEvaluation: boolean };
export type Output = VideoSettings & { flip: boolean };
export type Asset = { id: string; kind: string; source: { kind: 'builtin'; id: string } | { kind: 'relative'; path: string } | { kind: 'embedded'; name: string; data: string; durationMs?: number } };
export type Project = { schemaVersion: number; director: Director; pgn: string; analysis: { engine: string; depth: number; settings?: EngineSettings; review: Review } | null; objects: SceneObject[]; segments: Segment[]; clips: Clip[]; edits: Edits; assets: Asset[]; output: Output };
export type TimelineOptions = { signal?: AbortSignal; dispatch: (event: AnimationEvent) => void; seek?: (time: number) => void; now?: () => number };
export type TimelineDriver = (events: AnimationEvent[], duration: number, options: TimelineOptions) => Promise<boolean>;
export type Scene = { seek: (time: number) => void; dispose: () => void; motions: Motion[] };
export type BoardElement = HTMLElement & { animationOwner?: object };
export type SceneOptions = { flip?: boolean; chesscom?: boolean; project?: Project; outcome?: Outcome | null; identity?: Segment | null; speed?: number; plan?: AnimationPlan | null; previousMove?: Move | null; signal?: AbortSignal; reduced?: boolean; timeline?: TimelineDriver; onLand?: () => void; onEvaluation?: () => void; onPhase?: (phase: string) => void };

declare global {
  interface Window {
    chrome?: { webview?: { postMessageWithAdditionalObjects?(message: unknown, objects: File[]): void } };
    __TAURI__: {
      core: { invoke<T = unknown>(command: string, args?: Record<string, unknown> | ArrayBuffer | Uint8Array, options?: { headers: Record<string, string> }): Promise<T> };
      window?: { getCurrentWindow(): { setTitle(title: string): Promise<void> } };
    };
  }
}
