import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pieceSource } from '../web/lib/board.ts';
import { editor, menu, openMenu, openPreview } from './editor-fixture.mjs';

async function checkControls(page) {
  // Include parked panels, disabled commands and dialogs that are currently closed.
  const missing = await page.locator('button, [role="menuitem"]').evaluateAll(controls => controls.filter(control => {
    // Only the top menu headings are plain text. Their commands still need icons.
    if (control.matches('[role="menubar"] > [role="menuitem"]')) return false;
    const graphic = control.querySelector('.material-icon, img, svg');
    return !graphic || (graphic.matches('.material-icon') && getComputedStyle(graphic).maskImage === 'none')
      || !(control.getAttribute('aria-label') || control.textContent.trim());
  }).map(control => control.id || control.outerHTML.slice(0, 180)));
  assert.deepEqual(missing, []);
}

const headings = ['工程(F)', '编辑(E)', '棋局(C)', '画面(V)', '时间线(T)', '播放(P)', '窗口(W)', '设置(S)'];

test('the dark desktop menu switches on hover between project, chess, video and settings commands', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 900, height: 700 });
  const bar = page.getByRole('menubar', { name: '主菜单' });
  const items = bar.locator(':scope > [role=menuitem]');
  assert.deepEqual(await items.allTextContents(), headings);
  assert.equal(await bar.locator('a, img, svg, .material-icon').filter({ visible: true }).count(), 0);
  assert.equal(await bar.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(32, 32, 32)');
  assert.ok(await bar.evaluate(el => el.offsetHeight <= 22 && el.scrollWidth === el.clientWidth));
  assert.ok(await items.evaluateAll(nodes => nodes.every(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)')));
  await items.first().hover();
  assert.equal(await page.getByRole('menu').count(), 0);
  await items.first().click();
  const commands = ['导出视频…', '复制片段', '开始分析', '添加文字', '片段吸附', '播放', '工作区', 'MCP 设置…'];
  for (const [index, name] of commands.entries()) {
    await items.nth(index).hover();
    await page.getByRole('menu').getByRole('menuitem', { name, exact: true }).waitFor();
    assert.equal(await page.getByRole('menu').count(), 1);
    await checkControls(page);
  }
  await items.last().click();
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  await items.first().hover();
  assert.equal(await bar.locator('[aria-expanded=true]').count(), 0);
  await menu(page, '设置', 'MCP 设置…');
  const panel = page.getByRole('dialog', { name: 'MCP 设置' });
  assert.equal(await panel.getByRole('switch').isChecked(), false);
  await panel.getByLabel('本机端口').press('ArrowRight');
  assert.equal(await panel.isVisible(), true);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
});

test('Alt access keys, F10 and arrow navigation work without invoking editing shortcuts', async t => {
  const page = await editor(t);
  const bar = page.getByRole('menubar');
  const playhead = page.getByRole('slider', { name: '时间线播放头' });
  const before = await playhead.getAttribute('aria-valuenow');
  const press = key => page.keyboard.press(key);
  await page.locator('#flip').focus();
  await press('F10');
  assert.equal(await bar.locator(':focus').textContent(), '工程(F)');
  await press('ArrowLeft');
  assert.equal(await bar.locator(':focus').textContent(), '设置(S)');
  await press('ArrowDown');
  await page.getByRole('menuitem', { name: '快速入门…' }).waitFor();
  await press('ArrowRight');
  await page.getByRole('menuitem', { name: '载入 PGN…' }).waitFor();
  await press('Alt+c');
  await page.getByRole('menuitem', { name: '开始分析' }).waitFor();
  await press('ArrowDown');
  await page.locator('.menu-bar-popup [aria-haspopup=menu]:focus').waitFor();
  await press('ArrowRight');
  await page.getByRole('menuitem', { name: '选择引擎…' }).waitFor();
  await press('ArrowLeft');
  await page.getByRole('menuitem', { name: '选择引擎…' }).waitFor({ state: 'hidden' });
  await press('Escape');
  await bar.locator('[role=menuitem]:focus').filter({ hasText: '棋局' }).waitFor();
  await press('s');
  await page.getByRole('menuitem', { name: 'MCP 设置…', exact: true }).waitFor();
  for (const name of headings) {
    const key = name.at(-2);
    await press('Alt+' + key.toLowerCase());
    await bar.locator('[aria-expanded=true]').filter({ hasText: name }).waitFor();
  }
  await press('Escape');
  await bar.locator('[role=menuitem]:focus').filter({ hasText: '设置' }).waitFor();
  await press('Escape');
  assert.equal(await page.locator('#flip:focus').count(), 1);
  assert.equal(await playhead.getAttribute('aria-valuenow'), before);
  assert.ok(!(await page.title()).endsWith(' *'));
});

test('top menus share editing, marker, title and workspace actions with the panels', async t => {
  const page = await editor(t);
  await menu(page, '时间线', '标记入点');
  await page.waitForFunction(() => document.title.endsWith(' *'));
  await menu(page, '编辑', '撤销');
  await page.waitForFunction(() => !document.title.endsWith(' *'));
  await menu(page, '节拍', '在播放头添加节拍');
  await page.waitForFunction(() => document.title.endsWith(' *'));
  await menu(page, '编辑', '撤销');
  await page.waitForFunction(() => !document.title.endsWith(' *'));
  await menu(page, '画面', '添加文字');
  await page.locator('.overlay-inspector textarea').first().waitFor();
  await menu(page, '工作区', '保存为自定义布局…');
  await page.getByRole('dialog', { name: '保存工作区布局' }).waitFor();
  await page.keyboard.press('Escape');
  await menu(page, '设置', '快速入门…');
  await page.getByRole('dialog', { name: '快速入门' }).getByRole('button', { name: '关闭' }).click();
});

test('migrate the old camera tab into Properties and keep music independently dockable', async t => {
  const page = await editor(t);
  const key = 'plymotion.workspace.v1';
  const tab = name => page.getByRole('tab', { name, exact: true });
  const dock = page.getByRole('tablist').filter({ has: tab('属性') });
  const camera = page.locator('#camera-settings'), music = page.locator('#music-settings');
  await menu(page, '画面', '镜头');
  const check = async () => {
    assert.deepEqual(await dock.getByRole('tab').allTextContents(), ['棋局', '属性', '音乐与卡点']);
    assert.equal(await page.locator('.camera-page [role=tablist]').count(), 0);
    assert.ok(await dock.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  };
  await check();
  await tab('音乐与卡点').click();
  await music.waitFor();
  await menu(page, '窗口', '关闭当前面板');
  await music.waitFor({ state: 'detached' });
  await page.waitForFunction(k => {
    const saved = JSON.parse(localStorage.getItem(k));
    return saved?.version === 3 && saved.layout.panels.inspector && !saved.layout.panels.music;
  }, key);
  await page.evaluate(k => {
    const saved = JSON.parse(localStorage.getItem(k));
    saved.version = 1;
    const layout = JSON.parse(JSON.stringify(saved.layout).replaceAll('"inspector"', '"camera"'));
    saved.layout = layout;
    saved.layout.panels.camera.title = '镜头与卡点';
    localStorage.setItem(k + ':旧版布局', JSON.stringify(saved));
  }, key);
  await page.reload();
  await tab('属性').waitFor();
  assert.equal(await tab('音乐与卡点').count(), 0);
  await menu(page, '工作区', '旧版布局');
  await tab('音乐与卡点').waitFor();
  await check();
  await openMenu(page, '工作区');
  await page.getByRole('menuitem', { name: '删除布局', exact: true }).hover();
  // The first item with this name loads the layout. The one in the submenu appears after a short hover.
  await page.getByRole('menuitem', { name: '旧版布局', exact: true }).nth(1).click();
  await page.waitForFunction(k => localStorage.getItem(k + ':旧版布局') === null, key);
  await openMenu(page, '工作区');
  await page.getByRole('menuitem', { name: '重置工作区', exact: true }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: /旧版布局|删除布局/ }).count(), 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await tab('音乐与卡点').click();
  await menu(page, '窗口', '浮动当前面板');
  await menu(page, '画面', '镜头');
  await camera.waitFor();
  await music.waitFor();
  assert.notEqual(await tab('属性').getAttribute('aria-controls'), await tab('音乐与卡点').getAttribute('aria-controls'));
});

test('camera inspector reflows the same controls between one and two columns at a 6px row gap', async t => {
  const page = await editor(t);
  await menu(page, '画面', '镜头');
  const panel = page.locator('.camera-page:visible');
  for (const [target, columns] of [[364, 1], [620, 2], [278, 1]]) {
    const { x, y, width } = await panel.boundingBox();
    if (width !== target) {
      await page.mouse.move(x - 1, y + 50);
      await page.mouse.down();
      await page.mouse.move(x - 1 + width - target, y + 50, { steps: 8 });
      await page.mouse.up();
    }
    assert.ok(Math.abs((await panel.boundingBox()).width - target) <= 2);
    for (const name of ['镜头', '音乐与卡点']) {
      await menu(page, name === '镜头' ? '画面' : '窗口', name);
      const pane = page.locator(name === '镜头' ? '#camera-settings' : '#music-settings');
      await pane.waitFor();
      const layout = await pane.locator('details[open] .camera-grid').last().evaluate(grid => {
        const [first, second] = [...grid.querySelectorAll(':scope > label')].map(label => label.getBoundingClientRect());
        return [Math.abs(first.top - second.top) < 1 ? 2 : 1, getComputedStyle(grid).rowGap];
      });
      assert.deepEqual(layout, [columns, '6px'], name + ' / ' + target);
      assert.ok(await pane.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
  }
});

test('editor panels, menus and preview controls keep their icons and accessible labels', async t => {
  const page = await editor(t);
  const avatars = page.locator('.game-players .avatar');
  assert.deepEqual(await avatars.allTextContents(), ['', '']);
  assert.deepEqual(await avatars.locator('img.piece-icon').evaluateAll(images => images.map(img => img.getAttribute('src'))),
    [pieceSource('p', 'b'), pieceSource('p', 'w')]);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.getByRole('menuitem', { name: '画面', exact: true }).click();
  await page.getByRole('menuitem', { name: '镜头', exact: true }).waitFor();
  await checkControls(page);
  await page.getByRole('menuitem', { name: '镜头', exact: true }).click();
  await page.getByRole('button', { name: '记录镜头关键帧' }).click();
  await page.locator('summary').filter({ hasText: '镜头震动' }).click();
  await page.getByRole('button', { name: '添加镜头震动' }).click();
  await page.getByRole('tab', { name: '音乐与卡点', exact: true }).click();
  await page.getByRole('button', { name: '在播放头添加节拍' }).click();
  assert.ok(await page.locator('#music-settings').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator('#board .pc:visible').first().click();
  await menu(page, '面板', '属性');
  await page.locator('.inspector .curve-toggle').first().click();
  assert.ok(await page.locator('.inspector').evaluate(el => el.scrollWidth <= el.clientWidth));
  await checkControls(page);
  await menu(page, '面板', '构图与叠加');
  await page.getByRole('button', { name: '添加文字' }).click();
  await checkControls(page);
  await menu(page, '面板', '素材');
  await page.getByRole('button', { name: '设置白兵' }).click();
  await checkControls(page);
  await page.getByRole('button', { name: '完成', exact: true }).click();
  const detached = await openPreview(page);
  await detached.locator('#detachedPlay').click();
  await detached.locator('#detachedPlay [data-icon="pause"]').waitFor();
  await page.locator('#play [data-icon="pause"]').waitFor();
  await checkControls(detached);
  await detached.locator('#detachedPlay').click();
  await page.locator('#play [data-icon="play_arrow"]').waitFor();
  await detached.close();
});

test('annotation palettes keep their graphic controls and labels in the narrow dock', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 900, height: 700 });
  await menu(page, '棋局', '棋盘标注');
  const panel = page.locator('.annotation-panel');
  const use = name => panel.getByRole('button', { name, exact: true }).click();
  for (const step of ['走子与 NAG', '路径', '添加路径', '标记与图片', '添加标记']) {
    await use(step);
    await checkControls(page);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth), step);
  }
});

test('the workspace keeps controls and validation while omitting instructional paragraphs and hover tutorials', async t => {
  const page = await editor(t);
  const check = async () => {
    const hints = await page.evaluate(() => [...document.querySelectorAll('[title]')].map(el => el.title).filter(s =>
      /拖动|拖拽|右键打开|点击输入|加速.*微调/.test(s)));
    assert.deepEqual(hints, []);
  };
  await menu(page, '面板', '构图与叠加');
  await page.getByRole('button', { name: '添加文字', exact: true }).click();
  assert.equal(await page.locator('.annotation-bar[title]').count(), 0);
  await check();
  await page.locator('#board .pc:visible').first().click();
  await menu(page, '面板', '属性');
  await page.locator('.inspector .curve-toggle').first().click();
  assert.equal(await page.locator('.curve-help').count(), 0);
  await check();
  await menu(page, '棋局', '棋盘标注');
  const text = await page.locator('.annotation-panel').innerText();
  assert.doesNotMatch(text, /单独改色的格子|双方各走一次/);
  await menu(page, '工程', '导出视频…');
  assert.equal(await page.locator('#videoDialog p:not([role]):not(#videoEstimate)').count(), 0);
  assert.ok(await page.locator('#videoShowEvaluation').isVisible());
  assert.ok(await page.locator('#videoEstimate').isVisible());
  await page.locator('#closeVideo').click();
  await check();
});

test('starting and cancelling analysis changes both the action and its icon', async t => {
  const page = await editor(t);
  const button = page.locator('#analyze');
  await button.click();
  await button.locator('[data-icon="close"]').waitFor();
  assert.equal(await button.textContent(), '取消分析');
  await button.click();
  await button.locator('[data-icon="analytics"]').waitFor();
  assert.equal(await button.textContent(), '开始分析');
});

test('the chess menu and analysis panel share start and cancel state', async t => {
  const page = await editor(t);
  const button = page.locator('#analyze');
  await menu(page, '棋局', '开始分析');
  await button.locator('[data-icon="close"]').waitFor();
  assert.equal(await button.textContent(), '取消分析');
  await menu(page, '棋局', '取消分析');
  await button.locator('[data-icon="analytics"]').waitFor();
  assert.equal(await button.textContent(), '开始分析');
});

test('text-only and ghost actions stay transparent on hover and press', async t => {
  const page = await editor(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await menu(page, '工程', '载入 PGN…');
  // Simulate an old text-only action that still carries the primary button class.
  await page.locator('#importAnalyze').evaluate(button => button.textContent = '载入并分析');
  for (const selector of ['#sampleButton', '#importAnalyze']) {
    const button = page.locator(selector);
    const transparent = async () => assert.equal(await button.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await transparent();
    await button.hover();
    await transparent();
    await page.mouse.down();
    await transparent();
    await page.mouse.move(0, 0);
    await page.mouse.up();
    await button.evaluate(el => el.disabled = true);
    await transparent();
  }
});
