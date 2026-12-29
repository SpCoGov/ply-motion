import { useEffect, useRef, useState } from 'react';
import { createMoveScene } from '../lib/animation.ts';
import { badgeEffect, type AnimationRule } from '../lib/animation-presets.ts';
import { parsePgn } from '../lib/game.ts';
import { tr } from '../lib/i18n.ts';
import { createProject, projectPlans } from '../lib/project.ts';
import { editedProject } from '../lib/editing.ts';
import { Button } from './ui/button';

// Use the same scene and clock as the timeline on a small isolated game.
// Preview is available even before the current PGN contains a matching clip.
function example(rule: AnimationRule) {
  const effect = rule.effect;
  const pgn = effect === 'promotion' ? '[SetUp "1"]\n[FEN "7k/1P6/8/8/8/8/8/5K2 w - - 0 1"]\n\n1. b8=Q+ *'
    : ['king-fall','check','result','winner'].includes(effect) ? '1. f3 e5 2. g4 Qh4# 0-1'
    : effect === 'capture' ? '1. e4 d5 2. exd5 *'
    : badgeEffect(effect) || effect === 'gift' ? '[SetUp "1"]\n[FEN "k7/8/8/8/8/2N5/8/7K w - - 0 1"]\n\n1. Ne4 *' : '1. e4 e5 2. Nf3 *';
  const game = parsePgn(pgn);
  const preview = effect === 'gift' ? { ...rule, effect: 'nag' as const } : rule;
  if (badgeEffect(preview.effect)) game.moves[0].cls = 'best';
  // A palette entry may be a non-engine glyph, so substitute the glyph when
  // building the preview plan rather than casting it to an engine class.
  const project = createProject(game, { animationDefaults: [{ ...preview, nag: undefined }] });
  const plan = { ...projectPlans(project).at(-1)! };
  if (preview.nag) plan.cls = preview.nag;
  const identity = editedProject(project).segments.at(-1)!;
  const clips = editedProject(project).clips.filter(c => c.moveId === identity.id && c.effect === preview.effect);
  const start = Math.min(...clips.map(c => c.startMs)), end = Math.max(...clips.map(c => c.startMs + c.durationMs));
  // Isolate the badge from the lead-in move so the piece is at rest beneath it.
  const delay = badgeEffect(preview.effect) ? 600 : 0;
  if (delay) {
    plan.events = plan.events.map(e => badgeEffect(e.type) ? { ...e, at:e.at+delay } : e).sort((a,b)=>a.at-b.at);
    plan.duration += delay;
  }
  return { project, plan, identity, start:start+delay, end:end+delay };
}

export function AnimationPreview({ rule }: { rule: AnimationRule }) {
  const board = useRef<HTMLDivElement>(null);
  const [playing,setPlaying] = useState(false);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    const target = board.current!;
    let frame = 0, dispose: (() => void) | undefined;
    try {
      const { project, plan, identity, start, end } = example(rule);
      if (!Number.isFinite(start + end)) throw new Error();
      const scene = createMoveScene(target, plan.move, { plan, project, identity });
      dispose = scene.dispose;
      setFailed(false);
      const begin = performance.now(), length = end - start;
      const render = (now: number) => {
        const offset = (now - begin) % (length + 550);
        scene.seek(start + Math.min(offset, length));
        frame = requestAnimationFrame(render);
      };
      if (playing) frame = requestAnimationFrame(render);
      else scene.seek(start + length * (rule.effect === 'nag-exit' ? .22 : .62));
    } catch { setFailed(true); }
    return () => { cancelAnimationFrame(frame); dispose?.(); target.replaceChildren(); };
  }, [rule, playing]);
  return <div className="preset-preview">
    <div className="preset-screen">
      <div className="export-board" data-badge={badgeEffect(rule.effect)} ref={board} aria-hidden="true" />
    </div>
    {failed ? <span role="alert">{tr('motion.previewError')}</span> :
      <Button variant="ghost" size="sm" icon={playing ? 'pause' : 'play_arrow'} aria-pressed={playing}
        onClick={() => setPlaying(!playing)}>{playing ? tr('playback.pause') : tr('motion.preview')}</Button>}
  </div>;
}
