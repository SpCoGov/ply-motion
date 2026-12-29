// The state shared by all editor modules.
import { readLibrary } from '../lib/animation-presets.ts';
import { tr } from '../lib/i18n.ts';
import type { Game, Move, AnalyzedMove, Review, Project, AnimationPlan, Scene } from '../lib/types.ts';
import type { Engine } from '../lib/engine.ts';
import { parsePgn, SAMPLE_PGN } from '../lib/game.ts';
import { timeMap, type TimeMap } from '../lib/playback.ts';
import { createProject } from '../lib/project.ts';
import type { PropertySource } from '../lib/object-properties.ts';
import { message } from './dom.ts';

export type AnalysisJob = { engine: Engine | null; signal: { cancelled: boolean }; done: Promise<void>; game: Game; progress?: { done: number; total: number } };

// A move, an annotation and a piece can refer to the same chess object.
// Keep the user's explicit selection independent of the current playback frame.
type Inspection = { kind: 'camera' | 'annotations' | 'moves' } |
  { kind: 'shakes' | 'music' | 'layers' | 'objects'; ids: string[] };

export type AnnotationTarget = { section?: 'move' | 'paths' | 'marks'; itemId?: string; at?: number; fromTrack?: boolean };
export type OverlayRequest = { id: string; source: 'timeline' | 'preview' | 'insert' | 'transform' };

type AppState = { game: Game; project: Project; review: Review | null; ply: number; flip: boolean; sound: boolean; playing: boolean; motion: { index: number; scene: Scene } | null; job: AnalysisJob | null; chesscom: boolean; dirty: boolean; projectPath: string | null; projectName: string; fileBusy: boolean; timeMs: number; selectedObjectId: string | null; selectedClipId: string | null; selectedClipIds: string[]; selectedBeatTimes: number[]; selectedProperty: string | null; selectedKeyTime: number | null; autoKey: boolean; follow: boolean;
  // While an edit is open, its starting point. Undo and saving see the finished edit only.
  editBase: Project | null; savedProject: Project | null;
  plans: AnimationPlan[]; timeMap: TimeMap; loopPlayback: boolean;
  // During a move jump, the requested ply can differ from the last segment that started.
  navigation: { index: number; local?: number; carried?: boolean } | null;
  selectedMoves: ReadonlySet<string>; moveAnchor: number | undefined; selectedPropertySource: PropertySource;
  inspection: Inspection | null; overlayRequest: OverlayRequest | null; annotationRequest: (AnnotationTarget & { moveId: string }) | null;
};

export function newAnimationProject(game: Game, chesscom: boolean) {
  try {
    const { defaults, effectDefaults } = readLibrary();
    return createProject(game, { chesscom, animationDefaults: defaults, effectDefaults });
  }
  catch (error) {
    // Invalid local preferences must never prevent launching or opening a PGN.
    const project = createProject(game, { chesscom });
    setTimeout(() => message(tr('motion.skippedDefaults', { reason: String(error) })), 0);
    return project;
  }
}

export const initialGame = parsePgn(SAMPLE_PGN);

export const state: AppState = { game: initialGame, review: null, ply: 0, flip: false, sound: true, playing: false, motion: null, job: null, chesscom: false,
  project: newAnimationProject(initialGame, false), dirty: false, projectPath: null, projectName: tr('project.untitled'), fileBusy: false, timeMs: 0, selectedObjectId: null, selectedClipId: null, selectedClipIds: [], selectedBeatTimes: [], selectedProperty: null, selectedKeyTime: null, autoKey: false, follow: true,
  editBase: null, savedProject: null, plans: [], timeMap: timeMap([]), loopPlayback: false, navigation: null,
  selectedMoves: new Set(), moveAnchor: undefined, selectedPropertySource: null, inspection: null, overlayRequest: null, annotationRequest: null };

export const getCurrentProject = () => state.project;
export const rows = (): (Move & Partial<AnalyzedMove>)[] => state.review?.moves || state.game.moves;
export const current = () => rows()[state.ply - 1];
export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
