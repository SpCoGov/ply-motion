// Project tools offered to MCP clients.
import { tr } from '../lib/i18n.ts';
import type { Edits } from '../lib/types.ts';
import { parsePgn } from '../lib/game.ts';
import { parseProject, serializeProject } from '../lib/project.ts';
import { reconcileLayers } from '../lib/layers.ts';
import { checkProjectMedia } from '../lib/assets.ts';
import { validateTrackChanges } from '../lib/editing.ts';
import { validateMcpRequest, type McpPermissions } from '../lib/mcp.ts';
import { newAnimationProject, state } from './state.ts';
import { history, currentMcpRevision, editorSnapshot } from './session.ts';
import { stopPlaying, seekTime } from './transport.ts';
import { editProject } from './edits.ts';
import { loadGame, undoEdit } from './loaded-project.ts';

export async function executeMcpTool(name: string, value: unknown, permissions: McpPermissions, isActive: () => boolean) {
  const args = validateMcpRequest(name, value, permissions);
  const checkRequest = () => {
    if (!isActive()) throw new Error(tr('mcp.inactive'));
    if (name === 'get_project') return;
    if (state.fileBusy || state.editBase || state.job) throw new Error(tr('mcp.editorBusy'));
    if ('revision' in args && args.revision !== currentMcpRevision()) throw new Error(tr('mcp.projectChanged'));
  };
  checkRequest();
  if (name === 'set_pgn') {
    const game = parsePgn(args.pgn as string), project = newAnimationProject(game, state.chesscom);
    if (state.dirty && args.replaceUnsaved !== true) throw new Error(tr('mcp.unsaved'));
    loadGame(game, project);
  } else if (name === 'update_animation') {
    const updates = args.edits as Partial<Edits>;
    const edits = { ...state.project.edits, ...updates };
    if (updates.annotations && edits.visualLayers) {
      // Removing an annotated mark also removes its saved timeline reference.
      // Never mutate the live layout before validation or revision checks.
      edits.visualLayers = structuredClone(edits.visualLayers);
      reconcileLayers(state.project.edits, edits);
    }
    const candidate = parseProject(JSON.stringify({ ...state.project, edits }));
    validateTrackChanges(state.project, candidate);
    await checkProjectMedia(candidate, state.project);
    checkRequest();
    const error = editProject(edits => Object.assign(edits, candidate.edits));
    if (error) throw new Error(error);
  } else if (name === 'seek_timeline') {
    if ((args.timeMs as number) > state.timeMap.duration) throw new Error(tr('project.timeExceeded'));
    stopPlaying(); seekTime(args.timeMs as number);
  } else if (name === 'undo' || name === 'redo') {
    stopPlaying(); undoEdit(name === 'redo');
  }
  const snapshot = editorSnapshot();
  const result = { revision: currentMcpRevision(), projectName: state.projectName, dirty: state.dirty,
    timeMs: state.timeMs, durationMs: state.timeMap.duration, canUndo: history.canUndo, canRedo: history.canRedo };
  if (name === 'get_project') {
    const project = JSON.parse(serializeProject(state.project));
    if (args.includeAssetData !== true) for (const asset of project.edits.assets || []) if (asset.source.kind === 'embedded') delete asset.source.data;
    return { ...result, assetDataIncluded: args.includeAssetData === true, project,
      scene: { objects: snapshot.project.objects, clips: snapshot.project.clips, segments: snapshot.project.segments } };
  }
  return result;
}
