import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { editor, menu, openMenu } from './editor-fixture.mjs';

const byName = (scope, name) => scope.getByRole('button', { name, exact: true });
const section = (page, name) => page.getByRole('region', { name, exact: true });
const manager = page => page.getByRole('dialog', { name: '组件管理' });
const stored = (page, key) => page.evaluate(key => localStorage.getItem(key), key);
const encoder = page => stored(page, 'plymotion.ffmpeg.path');
const engine = async page => JSON.parse(await stored(page, 'plymotion.engines.v1')).selected;
const ffmpeg = 'component:ffmpeg-9.1';

function desktop() {
  window.events = [];
  window.__TAURI__ = { core: { async invoke(command, args) {
    window.events.push({ command, args });
    const installed = JSON.parse(localStorage.testInstalled || '[]');
    switch (command) {
      case 'list_project_snapshots': return [];
      case 'component_catalog':
        return { supported: true, directory: 'C:/test/components-v1', entries: ['19', '18', '9.1', '9.0.2'].map(version => {
          const sf = !version.includes('.');
          const id = (sf ? 'sf-' : 'ffmpeg-') + version;
          return { kind: sf ? 'stockfish' : 'ffmpeg', version, id, size: 80000000, exeSize: 123000000, installed: installed.includes(id),
            broken: false, source: 'https://example.test/source/' + id, url: 'https://example.test/' + id, archiveSha256: 'abc', exeSha256: 'def' };
        }) };
      case 'install_component':
        if (window.pauseDownload) await new Promise((resolve, reject) => { window.cancelTransfer = () => reject(Error('已取消下载')); });
        if (window.badDownload) throw Error('SHA-256 校验失败');
        localStorage.testInstalled = JSON.stringify([...installed, args.id]);
        return;
      case 'component_progress':
        if (args.cancel) window.cancelTransfer();
        return 12000000;
      case 'uninstall_component':
        localStorage.testInstalled = JSON.stringify(installed.filter(id => id !== args.id));
        return;
      case 'pick_ffmpeg': return 'D:/my programs/ffmpeg.exe';
      case 'check_ffmpeg': return '支持 H.264 和 AAC';
      case 'export_ffmpeg_source': return true;
      case 'start_engine':
        if (window.failBoot) throw Error('无法启动引擎');
        window.uciName = 'Stockfish ' + args.path.split('-').at(-1);
        return 13;
      case 'engine_exchange':
        return args.commands.at(-1) === 'uci' ? ['id name ' + window.uciName, 'id author Test', 'uciok'] : ['readyok'];
    }
  } } };
}

test('offline FFmpeg source bundle matches the shipped exporter, build instructions and upstream archives', () => {
  const root = 'licenses/ffmpeg/';
  const sha = data => createHash('sha256').update(data).digest('hex');
  const source = readFileSync(root + 'SOURCE.md', 'utf8').replaceAll('\r\n', '\n');
  const extract = name => execFileSync('tar', ['-xOf', root + 'ffmpeg-9.1-lite-source.tar.gz', 'ffmpeg-9.1-lite/' + name],
    { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  const exe = readFileSync('resources/ffmpeg/ffmpeg-lite.exe');
  assert.ok(source.includes(sha(exe)));
  assert.ok(!exe.includes('--enable-nonfree'));
  for (const flag of ['--enable-libx264', '--enable-version3', '--enable-gpl', '--disable-network']) assert.ok(exe.includes(flag));
  for (const name of ['SOURCE.md', 'COPYING.txt', 'ZLIB.txt', 'build-lite.sh'])
    assert.equal(extract(name).toString('utf8'), readFileSync(root + name, 'utf8').replaceAll('\r\n', '\n'));
  for (const name of ['ffmpeg-9.1.tar.xz', 'x264.tar.gz', 'zlib-1.4.tar.gz'])
    assert.ok(source.includes(sha(extract(name))), name);
});

test('optional FFmpeg versions support install, update, rollback, persisted selection and confirmed uninstall', async t => {
  const page = await editor(t, desktop);
  await page.setViewportSize({ width: 900, height: 700 });
  await byName(page, '组件管理').click();
  assert.equal(await page.evaluate(() => window.events.some(e => e.command === 'install_component')), false);
  const ff = section(page, 'FFmpeg');
  const select = ff.getByRole('combobox');
  await select.selectOption('ffmpeg-9.0.2');
  await byName(ff, '安装并启用').click();
  await byName(ff, '新版 9.1').click();
  assert.equal(await encoder(page), 'component:ffmpeg-9.0.2');
  await byName(ff, '更新并启用').click();
  await byName(ff, '卸载').waitFor();
  assert.equal(await encoder(page), ffmpeg);
  assert.ok(await manager(page).evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight));
  await page.reload();
  await menu(page, '设置', 'FFmpeg 设置…');
  assert.equal(await page.getByRole('dialog').getByRole('combobox').inputValue(), ffmpeg);
  await byName(page.getByRole('dialog'), '取消').click();
  await menu(page, '设置', '组件管理…');
  await select.selectOption('ffmpeg-9.0.2');
  await byName(ff, '启用').click();
  assert.equal(await encoder(page), 'component:ffmpeg-9.0.2');
  await byName(ff, '卸载').click();
  await byName(manager(page), '取消').click();
  assert.equal(await encoder(page), 'component:ffmpeg-9.0.2');
  await byName(ff, '卸载').click();
  await byName(manager(page), '确认卸载').click();
  await byName(ff, '安装并启用').waitFor();
  assert.equal(await encoder(page), '');
  assert.deepEqual(JSON.parse(await stored(page, 'testInstalled')), ['ffmpeg-9.1']);
});

test('cancellation and verification failures preserve a custom encoder and allow retry', async t => {
  const page = await editor(t, desktop);
  await menu(page, '设置', '组件管理…');
  const ff = section(page, 'FFmpeg');
  await byName(ff, '选择本地文件…').click();
  await page.evaluate(() => { window.pauseDownload = true; });
  await byName(ff, '安装并启用').click();
  await byName(manager(page), '转入后台').click();
  await page.waitForFunction(() => document.querySelector('.component-float progress')?.value > 0);
  await byName(page, '打开组件管理').click();
  await byName(manager(page), '取消下载').click();
  await manager(page).getByText(/已取消下载/).waitFor();
  assert.equal(await encoder(page), 'D:/my programs/ffmpeg.exe');
  await page.evaluate(() => { window.pauseDownload = false; window.badDownload = true; });
  await byName(ff, '安装并启用').click();
  await manager(page).getByText(/SHA-256 校验失败/).waitFor();
  assert.equal(await encoder(page), 'D:/my programs/ffmpeg.exe');
  await page.evaluate(() => { window.badDownload = false; });
  await byName(ff, '安装并启用').click();
  await byName(ff, '卸载').waitFor();
  assert.equal(await encoder(page), ffmpeg);
});

test('a failed UCI upgrade restores the older choice and removal of the active engine switches to Lite', async t => {
  const page = await editor(t, desktop);
  await menu(page, '设置', '组件管理…');
  const sf = section(page, 'Stockfish');
  await sf.getByRole('combobox').selectOption('sf-18');
  await byName(sf, '安装并启用').click();
  await byName(sf, '新版 19').click();
  assert.equal(await engine(page), 'component:sf-18');
  await page.evaluate(() => { window.failBoot = true; });
  await byName(sf, '更新并启用').click();
  await manager(page).getByText(/无法启动引擎/).waitFor();
  assert.equal(await engine(page), 'component:sf-18');
  await page.evaluate(() => { window.failBoot = false; });
  await byName(sf, '启用').click();
  await manager(page).getByText('已启用 Stockfish 19 原生版。').waitFor();
  assert.equal(await engine(page), 'component:sf-19');
  await byName(sf, '卸载').click();
  await byName(manager(page), '确认卸载').click();
  await manager(page).getByText(/已卸载 Stockfish 19/).waitFor();
  assert.equal(await engine(page), 'builtin');
  assert.deepEqual(JSON.parse(await stored(page, 'testInstalled')), ['sf-18']);
});

test('settings provides a single component manager with both licenses even if the catalog is unavailable', async t => {
  const page = await editor(t, () => {
    window.__TAURI__ = { core: { async invoke(command) {
      if (command === 'component_catalog') throw Error('无法读取组件目录');
      if (command === 'list_project_snapshots') return [];
    } } };
  });
  for (const name of ['工程', '引擎']) {
    await openMenu(page, name);
    await page.getByRole('menuitem', { name: name === '工程' ? '导出视频…' : '引擎设置…' }).waitFor();
    assert.equal(await page.getByRole('menuitem', { name: /许可|源码|组件管理/ }).count(), 0);
    if (name === '引擎') await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  }
  for (const kind of ['Stockfish', 'FFmpeg']) {
    await menu(page, '设置', '组件管理…');
    await manager(page).getByText('无法读取组件目录').waitFor();
    await byName(section(page, kind), '许可与源码').click();
    const notice = page.getByRole('dialog', { name: kind + ' 许可与源码' });
    assert.match(await notice.locator('textarea').inputValue(), /GNU GENERAL PUBLIC LICENSE/);
    await byName(notice, '关闭').click();
  }
});

test('the licensing view exports bundled sources and identifies the selected download', async t => {
  const page = await editor(t, desktop);
  await menu(page, '设置', '组件管理…');
  await byName(section(page, 'FFmpeg'), '许可与源码').first().click();
  const notice = page.getByRole('dialog', { name: 'FFmpeg 许可与源码' });
  assert.match(await notice.locator('textarea').inputValue(), /GNU GENERAL PUBLIC LICENSE/);
  await byName(notice, '导出源码包').click();
  await notice.getByText('源码包已保存。').waitFor();
  await byName(notice, '返回组件管理').click();
  await byName(section(page, 'FFmpeg'), '许可与源码').last().click();
  await notice.locator('summary').click();
  assert.match(await notice.locator('pre').innerText(), /source\/ffmpeg-9.1/);
  await byName(notice, '返回组件管理').click();
  assert.equal(await manager(page).locator('button:not(:has(.material-icon))').count(), 0);
});
