import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePgn } from '../web/lib/game.ts';
import { createProject, parseProject, projectSounds, serializeProject } from '../web/lib/project.ts';

const game = parsePgn('1. e4 e5 *');
test('legacy directors migrate before missing sounds are restored, exactly once', () => {
  for (const schema of [1, 2, 3, 4]) for (const id of ['classic', 'focus', 'lively']) {
    const p = createProject(game);
    p.schemaVersion = schema;
    p.director = { id, version: schema === 1 ? 1 : 2 };
    p.edits.composition = { x: 12, y: 0, scale: 1, rotation: 0, coordinates: true, background: '#111715' };
    p.edits.trackStates = { 'audio:sfx': { locked: true } };
    if (schema < 4) {
      p.objects = p.objects.filter(o => o.kind !== 'audio');
      p.clips = p.clips.filter(c => c.effect !== 'sound');
    }
    if (schema === 1 && id !== 'classic') {
      assert.throws(() => parseProject(JSON.stringify(p)), /预设/);
      continue;
    }
    const migrated = parseProject(JSON.stringify(p));
    assert.equal(migrated.schemaVersion, 4);
    assert.deepEqual(migrated.director, { id: 'classic', version: 2 });
    assert.deepEqual(migrated.edits, p.edits);
    assert.deepEqual(projectSounds(migrated), projectSounds(createProject(game)));
    assert.deepEqual(parseProject(serializeProject(migrated)), migrated);
  }
});

test('legacy migrations preserve existing locked sound positions and reject unknown directors', () => {
  const p = createProject(game);
  p.schemaVersion = 3;
  p.director.id = 'lively';
  p.edits.trackStates = { 'audio:sfx': { locked: true } };
  p.clips.find(c => c.id === 'sound:1').startMs = 123;
  assert.equal(projectSounds(parseProject(JSON.stringify(p)))[0].at, 123);
  p.director.id = 'unknown';
  assert.throws(() => parseProject(JSON.stringify(p)), /预设/);
});
