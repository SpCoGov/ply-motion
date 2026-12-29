import { validSwitches, type SwitchId } from './effect-switches.ts';
import type { Clip, Easing, MotionEdit, MotionFrame, NagId, Segment } from './types.ts';
import { tr } from './i18n.ts';
import { isNagId } from './glyphs.ts';
import { validEasing } from './keyframes.ts';
import { validateMotions } from './editing.ts';
import { MOVE_PRESETS, movePreset, motionPreset, type MovePreset } from './move-presets.ts';
import { NAG_PRESETS, NAG_PARTICLES, nagParticles, nagPreset, type NagParticle } from './nag-presets.ts';
import { sqCR } from './board.ts';

export const presetEffects = ['nag', 'nag-exit', 'move', 'capture', 'hit', 'check', 'relation-square', 'relation-exit',
  'king-fall', 'gift', 'promotion', 'result', 'winner'] as const;
export type PresetEffect = typeof presetEffects[number];
export const supportsPreset = (kind: string): kind is PresetEffect => presetEffects.some(effect => effect === kind);
export const badgeEffect = (effect: string) => effect === 'nag' || effect === 'nag-exit';
type Parts = Record<string, MotionEdit>;

// A rule describes only the fields to replace. No move, project, absolute time,
// local file name or engine score is part of the transferable animation.
export type AnimationRule = {
  effect: PresetEffect;
  nag?: NagId;
  style?: string;
  particles?: NagParticle | 'none' | 'custom';
  durationMs?: number;
  easing?: Easing | 'original';
  motions?: Parts;
  travel?: { x: number; y: number };
  keepKeys?: boolean;
};
export type NamedAnimation = { name: string; rule: AnimationRule };
export type AnimationLibrary = { effectDefaults?: SwitchId[]; presets: NamedAnimation[]; defaults: AnimationRule[] };
export const libraryKey = 'plymotion.animations.v1';
export const maxPresetBytes = 2 * 1024 * 1024;

export function styleChoices(effect: PresetEffect): Record<string, string> {
  switch (effect) {
    case 'move': return MOVE_PRESETS;
    case 'nag': case 'nag-exit': return NAG_PRESETS[effect];
    case 'check': case 'hit': return { recoil: tr('motion.recoil'), shake: tr('motion.shake'), blink: tr('motion.blink') };
    case 'king-fall': return { tip: tr('motion.tip'), topple: tr('motion.topple'), fade: tr('preset.fadeOut') };
    case 'promotion': return { fade: tr('motion.crossfade'), spin: tr('preset.spinIn') };
    case 'capture': case 'relation-exit': return { fade: tr('preset.fadeOut'), shrink: tr('preset.shrinkOut'), spin: tr('preset.spinOut') };
    default: return { fade: tr('motion.fadeIn'), pop: tr('preset.bounceIn'), rise: tr('preset.floatIn'), spin: tr('preset.spinIn') };
  }
}

function requireValid(ok: unknown): asserts ok {
  if (!ok) throw new Error(tr('motion.invalid'));
}
function fields(value: unknown, names: string[]) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => names.includes(k)));
}

function validateRule(r: AnimationRule) {
  fields(r, ['effect','nag','style','particles','durationMs','easing','motions','travel','keepKeys']);
  requireValid(supportsPreset(r.effect) && (r.nag === undefined || badgeEffect(r.effect) && isNagId(r.nag)));
  requireValid(r.durationMs === undefined || Number.isFinite(r.durationMs) && r.durationMs >= 1 && r.durationMs <= 60000);
  requireValid(r.easing === undefined || r.easing === 'original' || validEasing(r.easing));
  requireValid(r.keepKeys === undefined || typeof r.keepKeys === 'boolean');
  requireValid(r.style === undefined || typeof r.style === 'string' &&
    (r.style === 'default' || r.style === 'custom' || Object.hasOwn(styleChoices(r.effect), r.style)));
  requireValid(r.particles === undefined || badgeEffect(r.effect) && typeof r.particles === 'string' &&
    (r.particles === 'none' || r.particles === 'custom' || Object.hasOwn(NAG_PARTICLES, r.particles)));
  requireValid(r.style || r.particles || r.durationMs || r.easing);
  requireValid((r.motions !== undefined) === (r.style === 'custom' || r.particles === 'custom'));
  if (r.motions !== undefined) {
    validateMotions(r.motions, r.effect);
    for (const id of Object.keys(r.motions)) {
      requireValid(id.startsWith('nag-particle:') ? r.particles === 'custom' :
        r.style === 'custom' && allowedParts(r.effect).includes(id));
    }
  }
  if (r.travel !== undefined) {
    fields(r.travel, ['x','y']);
    requireValid((r.effect === 'move' || r.effect === 'promotion') && r.style === 'custom' &&
      [r.travel.x, r.travel.y].every(v => Number.isInteger(v) && Math.abs(v) <= 7));
  }
}

export function ruleKey(r: Pick<AnimationRule, 'effect' | 'nag'>) { return r.effect + '/' + (r.nag || '*'); }

export function validateRules(rules: AnimationRule[]) {
  requireValid(Array.isArray(rules) && rules.length <= 128);
  rules.forEach(validateRule);
  requireValid(new Set(rules.map(ruleKey)).size === rules.length);
}

export function setRule(rules: AnimationRule[], key: string, rule?: AnimationRule) {
  const next = rules.filter(item => ruleKey(item) !== key);
  if (rule) next.push(structuredClone(rule));
  validateRules(next);
  return next;
}

export function encodeLibrary(library: AnimationLibrary) {
  validateRules(library.defaults);
  requireValid(library.effectDefaults === undefined || validSwitches(library.effectDefaults));
  requireValid(Array.isArray(library.presets) && library.presets.length <= 256);
  const names = new Set<string>();
  for (const entry of library.presets) {
    fields(entry, ['name','rule']);
    requireValid(typeof entry.name === 'string' && entry.name.trim() && entry.name.length <= 64 && !names.has(entry.name));
    names.add(entry.name);
    validateRule(entry.rule);
  }
  const json = JSON.stringify({ format: 'plymotion-animations', version: 1, presets: library.presets, defaults: library.defaults, effectDefaults: library.effectDefaults });
  requireValid(new TextEncoder().encode(json).length <= maxPresetBytes);
  return json;
}

export function decodeLibrary(json: string): AnimationLibrary {
  try {
    requireValid(new TextEncoder().encode(json).length <= maxPresetBytes);
    const data = JSON.parse(json);
    fields(data, ['format','version','presets','defaults','effectDefaults']);
    requireValid(data.format === 'plymotion-animations' && data.version === 1);
    const library = { presets: data.presets, defaults: data.defaults,
      ...(data.effectDefaults === undefined ? {} : { effectDefaults:data.effectDefaults }) };
    encodeLibrary(library);
    return library;
  } catch { throw new Error(tr('motion.invalid')); }
}

export function readLibrary(): AnimationLibrary {
  const json = localStorage.getItem(libraryKey);
  return json ? decodeLibrary(json) : { presets: [], defaults: [] };
}
export function saveLibrary(lib: AnimationLibrary) {
  const text = encodeLibrary(lib);
  try { localStorage.setItem(libraryKey, text); } catch { throw new Error(tr('motion.storageError')); }
}

// Store roles instead of scene element IDs. Each application resolves the
// receiving clip's actual squares and piece identity, even after a board flip.
function allowedParts(effect: PresetEffect) {
  switch (effect) {
    case 'move': case 'capture': return ['motion-piece:object'];
    case 'promotion': return ['motion-piece:object','pc:target'];
    case 'hit': case 'king-fall': return ['pc:target'];
    case 'check': return ['pc:target','relation-flash:target'];
    case 'relation-square': case 'relation-exit': return ['relation-flash:target'];
    case 'nag': return ['badge:target','nag-halo:target','nag-ring:target'];
    default: return ['badge:target'];
  }
}

function travel(clip: Clip, segment: Segment) {
  const p = clip.params.piece || segment.snapshot.pieces[0];
  const a = sqCR(p.from, false), b = sqCR(p.to, false);
  return { x: b.c - a.c, y: b.r - a.r };
}

export function captureRule(clip: Clip, segment: Segment): AnimationRule {
  const effect = clip.effect;
  requireValid(supportsPreset(effect));
  const parts: Parts = {};
  for (const [id, motion] of Object.entries(clip.motions || {})) {
    const key = id.startsWith('nag-particle:') ? id : allowedParts(effect).find(role => role.split(':')[0] === id.split(':')[0]);
    if (key) parts[key] = structuredClone(motion);
  }
  if (effect === 'move') {
    // Keep built-in hops and spins parametric. Their lift depends on distance.
    const style = motionPreset(parts['motion-piece:object'], clip.params.piece!);
    if (style !== 'custom') return { effect, style, durationMs: clip.durationMs, easing: clip.easing || 'original' };
  }
  return { effect, style: 'custom', motions: parts, easing: clip.easing || 'original',
    durationMs: Math.max(1, clip.durationMs),
    ...(badgeEffect(effect) ? { particles: 'custom' as const } : {}),
    ...(effect === 'move' || effect === 'promotion' ? { travel: travel(clip, segment) } : {}) };
}

// Preserve transverse lift/overshoot. For an axis with no travel on the
// source move, interpolate the new displacement using the frame's progress.
function retarget(motion: MotionEdit, from: {x:number;y:number}, to: {x:number;y:number}, promotion: boolean) {
  const result = structuredClone(motion);
  for (const axis of ['x','y'] as const) {
    const adapt = (v: number, t: number) => promotion ? v + to[axis] - from[axis]
      : from[axis] ? v * to[axis] / from[axis] : v + t * to[axis];
    for (const f of result.frames) f[axis] = adapt(f[axis], f.offset);
    for (const key of result.tracks?.[axis] || []) key.value = adapt(key.value, key.time);
  }
  return result;
}

const key = (offset: number, rotation = 0, x = 0, y = 0, scale = 1, opacity = 1): MotionFrame =>
  ({ offset, rotation, x, y, scale, opacity, easing: 'linear' });
const motion = (...frames: MotionFrame[]): MotionEdit => ({ frames, easing: 'linear' });

function choreography(style: string, clip: Clip, segment: Segment): Parts {
  const start = key(0), end = key(1);
  const fade = motion(start, { ...end, opacity: 0 });
  switch (clip.effect) {
    case 'move': return { 'motion-piece:object': movePreset(style as MovePreset, clip.params.piece!) };
    case 'promotion': {
      const d = travel(clip, segment);
      return { 'motion-piece:object': motion(key(0, 0, d.x, d.y), key(1, 0, d.x, d.y, 1, 0)),
        'pc:target': style === 'spin' ? nagPreset('nag', style) : motion({ ...start, opacity: 0 }, end) };
    }
    case 'hit': case 'check':
      return { 'pc:target': style === 'blink' ? motion(start, key(.25,0,0,0,1,.25),key(.5),key(.75,0,0,0,1,.25),end)
        : style === 'shake' ? motion(start,key(.18,0,-.13),key(.38,0,.11),key(.6,0,-.07),key(.82,0,.04),end)
        : motion(start,key(.24,-13,-.13,-.08,1.07),key(.62,5,.05),end) };
    case 'king-fall': return { 'pc:target': style === 'fade' ? fade : style === 'tip'
      ? motion(start,key(1,90,-.23,-.17)) : motion(start,key(.52,90,-.24,-.18),key(.72,69,-.18,-.12),key(1,90,-.23,-.17)) };
    case 'capture': case 'relation-exit':
      return { [clip.effect === 'capture' ? 'motion-piece:object' : 'relation-flash:target']: nagPreset('nag-exit',style) };
    case 'nag-exit': return { 'badge:target': nagPreset('nag-exit',style) };
    default: return { [clip.effect === 'relation-square' ? 'relation-flash:target' : 'badge:target']:
      style === 'fade' ? motion({ ...start, opacity: 0 },end) : nagPreset('nag',style) };
  }
}

function destinations(clip: Clip, segment: Segment) {
  const s = segment.snapshot;
  switch (clip.effect) {
    case 'hit': return [clip.params.relation!.via || clip.params.relation!.to];
    case 'check': return [s.check!];
    case 'relation-square': case 'relation-exit': return [clip.params.step!.square];
    case 'king-fall': return Object.keys(segment.after).filter(sq => segment.after[sq] === clip.objectId);
    case 'gift': return [s.freePiece!.to];
    case 'result': case 'winner': return Object.keys(segment.after).filter(sq => {
      const id = segment.after[sq];
      return id.includes(':k:') && (clip.effect === 'winner') === id.startsWith('piece:' + s.outcome?.winner + ':');
    });
    default: return [s.pieces[0].to];
  }
}

export function ruleMotions(rule: AnimationRule, clip: Clip, segment: Segment) {
  const result: Parts = { ...clip.motions };
  const old = clip.motions || {};
  const { style, particles } = rule;
  if (style) {
    const custom = style === 'custom';
    const parts = custom ? rule.motions! : style === 'default' ? {} : choreography(style,clip,segment);
    for (const role of allowedParts(rule.effect)) {
      const kind = role.split(':')[0];
      const ids = role.endsWith(':object') ? [kind + ':' + clip.objectId] : destinations(clip,segment).map(sq => kind + ':' + sq);
      for (const id of ids) {
        const data = parts[role];
        if (!data) {
          if ((custom || style === 'default') && !(rule.keepKeys && old[id]?.tracks)) delete result[id];
          continue;
        }
        const next = rule.travel && kind === 'motion-piece' ? retarget(data, rule.travel, travel(clip,segment), clip.effect === 'promotion') : structuredClone(data);
        if (rule.keepKeys) {
          if (old[id]?.tracks) next.tracks = old[id].tracks;
          else delete next.tracks;
        }
        result[id] = next;
      }
    }
  }
  if (particles) {
    for (const id of Object.keys(result)) if (id.startsWith('nag-particle:')) delete result[id];
    if (particles === 'custom') {
      for (const [id, data] of Object.entries(rule.motions!)) if (id.startsWith('nag-particle:')) result[id] = structuredClone(data);
    } else if (particles !== 'none') Object.assign(result,nagParticles(particles));
  }
  return result;
}
