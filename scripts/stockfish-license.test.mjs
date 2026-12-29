import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { editor, menu } from './editor-fixture.mjs';

const base = 'licenses/stockfish/';
const archive = base + 'stockfish-18.0.8-lite-single-source.tar.gz';
const source = 'stockfish.js-93c994592dcf3b4b21052ab925e9b534df9c0918/';
const lf = data => data.toString('utf8').replaceAll('\r\n', '\n');

test('offline Stockfish package contains the runtime inputs, build files and notices', () => {
  const tar = (...args) => execFileSync('tar', args, { windowsHide: true, maxBuffer: 12 * 1024 * 1024 });
  const files = lf(tar('-tf', archive)).split('\n');
  for (const file of ['AUTHORS', 'build.js', 'src/Makefile', 'src/engine.cpp', 'src/nnue/network.cpp'])
    assert.ok(files.includes(source + file), file);
  const extract = file => tar('-xOf', archive, source + file);
  assert.equal(lf(extract('Copying.txt')), lf(readFileSync(base + 'COPYING.txt')));
  assert.equal(lf(extract('PlyMotion/SOURCE.md')), lf(readFileSync(base + 'SOURCE.md')));
  const entry = 'stockfish-18-lite-single.ts';
  assert.equal(lf(extract('PlyMotion/' + entry)), lf(readFileSync('web/vendor/stockfish/' + entry)));
  const network = extract('src/nn-9067e33176e8.nnue');
  const digest = createHash('sha256').update(network).digest('hex');
  assert.equal(digest, '9067e33176e8c5edb7aa8db6a3aedd012f84a1f39872e86357c6c2d0993f314d');
  // The compiler can split zero-filled ranges across WASM data sections.
  // Compare the actual initialized bytes, without starting the UCI engine.
  const wasm = new WebAssembly.Module(readFileSync('web/vendor/stockfish/stockfish-18-lite-single.wasm'));
  const imports = {};
  for (const item of WebAssembly.Module.imports(wasm)) (imports[item.module] ??= {})[item.name] = () => 0;
  const { exports } = new WebAssembly.Instance(wasm, imports);
  const memory = Object.values(exports).find(value => value instanceof WebAssembly.Memory);
  assert.ok(Buffer.from(memory.buffer).includes(network), 'archive has the network used by the bundled engine');
});

test('the offline license is readable and source export handles cancellation and retry', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.evaluate(() => {
    const invoke = window.__TAURI__.core.invoke;
    let count = 0;
    window.__TAURI__.core.invoke = async (command, args) => {
      if (command !== 'export_stockfish_source') return invoke(command, args);
      if (++count === 2) throw Error('disk full');
      return count === 3;
    };
  });
  await menu(page, '设置', '组件管理…');
  await page.getByRole('region', { name: 'Stockfish' }).getByRole('button', { name: '许可与源码' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stockfish 许可与源码' });
  assert.equal(await dialog.locator('textarea').inputValue(), lf(readFileSync(base + 'COPYING.txt')));
  await dialog.locator('summary').click();
  assert.match(await dialog.locator('pre').innerText(), /93c994592dcf3b4b21052ab925e9b534df9c0918/);
  assert.ok(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth));
  const save = dialog.getByRole('button', { name: '导出源码包' });
  await save.click();
  assert.equal(await dialog.getByRole('status').count(), 0);
  await save.click();
  assert.match(await dialog.getByRole('alert').innerText(), /disk full/);
  await save.click();
  await dialog.getByText('源码包已保存。').waitFor();
  await dialog.getByRole('button', { name: '返回组件管理' }).click();
  await page.getByRole('dialog', { name: '组件管理' }).getByRole('button', { name: '关闭' }).click();
});
