import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { pcmWave } from '../web/lib/video.ts';
import { editorPort, startAdapter } from './mcp.mjs';
import { MAX_REQUEST_BYTES } from './mcp-input.mjs';

const line = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n';
const init = line(0, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  + line(undefined, 'notifications/initialized');

test('MCP adapter validates the port even when started outside the editor', () => {
  assert.equal(editorPort([]), 4174);
  assert.equal(editorPort(['--port', '65535']), 65535);
  for (const invalid of ['--port', '0', '-1', '', '123.5', '65536', '1e3', '4180oops']) {
    assert.throws(() => editorPort(['--port', invalid]), /--port/);
  }
});

test('an initialized stdio client stays visible between calls on a custom port and disconnects on stdin EOF', { timeout: 12000 }, async t => {
  const ready = Promise.withResolvers(), disconnected = Promise.withResolvers();
  const server = createServer(socket => {
    const stream = createInterface({ input: socket });
    stream.once('line', text => {
      const request = JSON.parse(text);
      if (request.name === 'client_connected') {
        socket.once('end', disconnected.resolve);
        ready.resolve(socket);
      } else {
        assert.deepEqual(request, { name: 'get_project', arguments: {} });
        socket.end('{"result":{"revision":3}}\n');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const args = [fileURLToPath(new URL('./mcp.mjs', import.meta.url)), '--port', String(server.address().port)];
  const proc = spawn(process.execPath, args, { windowsHide: true });
  t.after(() => { if (proc.exitCode === null) proc.kill(); });
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  proc.stdin.write(init);
  assert.equal(JSON.parse((await lines.next()).value).id, 0);
  const presence = await ready.promise;
  proc.stdin.write(line(1, 'tools/call', { name: 'get_project' }));
  assert.deepEqual(JSON.parse((await lines.next()).value).result.structuredContent, { revision: 3 });
  assert.equal(presence.destroyed, false);
  const closed = once(proc, 'close');
  proc.stdin.end();
  await disconnected.promise;
  assert.deepEqual(await closed, [0, null]);
});

test('oversized audio receives a correlated error and the same stdio session still handles ping and tools/list', { timeout: 15000 }, async t => {
  const source = { kind: 'embedded', name: '含有括号 }、引号 " 和反斜线 \\ 的曲目.wav', durationMs: 45000,
    data: 'data:audio/wav;base64,' + Buffer.from(pcmWave(new Float32Array(48000 * 45))).toString('base64') };
  const request = line('配乐🎵', 'tools/call', { name: 'update_animation', arguments: { revision: 0, edits: {
    assets: [{ id: 'custom:song', kind: 'audio', source }],
    music: { assetId: 'custom:song', durationMs: 45000, offsetMs: 0, startMs: 0, volume: 1 },
  } } });
  assert.ok(Buffer.byteLength(request) > MAX_REQUEST_BYTES);
  const proc = spawn(process.execPath, [fileURLToPath(new URL('./mcp.mjs', import.meta.url))], { windowsHide: true });
  t.after(() => { if (proc.exitCode === null) proc.kill(); });
  let stdout = '', stderr = '';
  proc.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  proc.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = once(proc, 'close');
  proc.stdin.end(init + request + line(2, 'ping') + line(3, 'tools/list'));
  assert.deepEqual(await closed, [0, null], stderr);
  assert.equal(stderr, '');
  const messages = stdout.trim().split('\n').map(value => JSON.parse(value));
  assert.deepEqual(messages.map(m => m.id), [0, '配乐🎵', 2, 3]);
  assert.equal(messages[1].error.code, -32600);
  assert.match(messages[1].error.message, /4 MiB/);
  assert.deepEqual(messages[2].result, {});
  assert.match(messages[3].result.tools.find(tool => tool.name === 'update_animation').description, /4 MiB/);
});

function session(invoke) {
  const input = new PassThrough(), messages = [];
  startAdapter(input, { write: value => messages.push(JSON.parse(value)) }, invoke);
  return { input, messages };
}

test('stdio counts bytes, preserves split UTF-8 and resumes within the same chunk', () => {
  const { input, messages } = session();
  const ping = JSON.stringify({ jsonrpc: '2.0', id: '中文', method: 'ping', params: { label: '' } });
  const exact = Buffer.from(ping.replace('""', '"' + 'x'.repeat(MAX_REQUEST_BYTES - Buffer.byteLength(ping)) + '"'));
  assert.equal(exact.length, MAX_REQUEST_BYTES);
  const split = exact.indexOf('中文') + 1;
  input.write(exact.subarray(0, split));
  input.write(exact.subarray(split));
  input.write(Buffer.from('\r\n'));
  input.write(exact);
  input.write(Buffer.from(' \n' + line(3, 'ping') + 'x'.repeat(MAX_REQUEST_BYTES + 1) + '\n' + line(4, 'ping')));
  input.end();
  assert.deepEqual(messages.map(m => [m.id, m.error?.code]), [
    ['中文', undefined], ['中文', -32600], [3, undefined], [null, -32600], [4, undefined],
  ]);
});

test('the ninth in-flight editor call is rejected without interrupting the other eight or future requests', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { input, messages } = session(() => promise);
  const call = id => line(id, 'tools/call', { name: 'get_project', arguments: {} });
  input.write(init + Array.from({ length: 9 }, (_, i) => call(i + 1)).join('') + line(10, 'ping'));
  assert.equal(messages[1].id, 9);
  assert.equal(messages[1].error.code, -32000);
  assert.deepEqual(messages[2].result, {});
  resolve({ result: { revision: 1 } });
  await setImmediate();
  input.end(call(11));
  await setImmediate();
  assert.deepEqual(messages.slice(3).map(m => m.id), [1, 2, 3, 4, 5, 6, 7, 8, 11]);
  assert.ok(messages.slice(3).every(m => m.result.structuredContent.revision === 1));
});
