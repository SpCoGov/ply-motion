import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseSync } from 'vite';
import { resolveLocale, tr } from '../web/lib/i18n.ts';
import { validateMcpArguments } from '../web/lib/mcp.ts';

const locales = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko'];
const read = file => readFileSync(file, 'utf8');
const catalog = (root, locale) => JSON.parse(read(root + '/locales/' + locale + '.json'));
const params = text => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]))].sort();

test('language matching respects explicit Chinese scripts, regions, preference order and English fallback', () => {
  for (const [language, expected] of [
    ['zh', 'zh-CN'], ['zh_CN', 'zh-CN'], ['zh-SG', 'zh-CN'], ['zh-Hans-HK', 'zh-CN'], ['zh-CHS', 'zh-CN'],
    ['zh-Hant-CN', 'zh-TW'], ['ZH_tw', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh-MO', 'zh-TW'], ['zh-CHT', 'zh-TW'],
    ['ja-JP', 'ja'], ['ko-KR', 'ko'], ['en-GB', 'en'], ['fr-FR', 'en'], ['', 'en'], ['?bad', 'en'],
  ]) assert.equal(resolveLocale([language]), expected, language);
  assert.equal(resolveLocale([]), 'en');
  assert.equal(resolveLocale(['', 'fr-CA', 'ko-KR', 'ja']), 'ko');
  assert.equal(resolveLocale(['en-US', 'zh-CN']), 'en');
});

test('formatting inserts file names literally and only once', () => {
  const name = 'A $& $1 {name} {path} <b>.png';
  assert.ok(tr('media.readImage', { name }).includes(name));
});

test('MCP validation uses editor messages for invalid arguments', () => {
  assert.throws(() => validateMcpArguments('missing', {}), { message: tr('mcp.unknownTool', { name: 'missing' }) });
  assert.throws(() => validateMcpArguments('seek_timeline', { timeMs: -1 }), { message: tr('mcp.invalidTime') });
  assert.throws(() => validateMcpArguments('undo', { revision: -1 }), { message: tr('mcp.invalidRevision') });
});

for (const root of ['web', 'src']) {
  test(root + ' translations have identical keys and named parameters in every language', () => {
    const en = catalog(root, 'en');
    for (const locale of locales) {
      const messages = catalog(root, locale);
      assert.deepEqual(Object.keys(messages).sort(), Object.keys(en).sort(), locale);
      for (const [key, value] of Object.entries(messages)) {
        const hint = locale + ' ' + key;
        assert.match(key, /^[a-z][\w]*(?:\.\w+)+$/, hint);
        assert.ok(typeof value === 'string' && value.trim(), hint);
        assert.deepEqual(params(value), params(en[key]), hint);
        assert.doesNotMatch(value.replace(/\{\w+\}/g, ''), /[{}]/, hint);
        if (locale === 'en') assert.doesNotMatch(value, /\p{Script=Han}/u, hint);
      }
    }
  });
}

function walk(node, visit, parent) {
  if (!node?.type) return;
  visit(node, parent);
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) child.forEach(item => walk(item, visit, node));
    else if (child?.type) walk(child, visit, node);
  }
}

function keys(node) {
  return node.type === 'ConditionalExpression' ? [...keys(node.consequent), ...keys(node.alternate)] : [node.value];
}

test('web UI calls and static templates use existing keys with named parameters, without inline fallback strings', () => {
  const en = catalog('web', 'en');
  const used = new Set();
  for (const file of globSync(['web/app.ts', 'web/app/**/*.ts', 'web/editor/**/*.{ts,tsx}', 'web/lib/**/*.ts', 'web/legacy.html'])) {
    const source = read(file);
    function check(key, supplied, start) {
      const hint = file + ':' + source.slice(0, start).split('\n').length + ' ' + key;
      assert.ok(Object.hasOwn(en, key), hint);
      assert.deepEqual(supplied.sort(), params(en[key]), hint);
      used.add(key);
    }
    for (const match of source.matchAll(/\{\{([\w.]+)\}\}|data-i18n-[\w-]+="([\w.]+)"/g)) {
      check(match[1] ?? match[2], [], match.index);
    }
    const markup = file.endsWith('.html') ? source : source.match(/<main class="detached-preview[\s\S]*?<\/main>/)?.[0];
    if (markup) {
      assert.doesNotMatch(markup, /\s(?:aria-label|title|placeholder|alt)=["'][^"']+["']/, file);
      const text = markup.replace(/<[^>]+>|\{\{[\w.]+\}\}/g, '');
      assert.doesNotMatch(text, /\p{L}/u, file);
    }
    if (file.endsWith('.html')) continue;
    const { program, errors } = parseSync(file, source);
    assert.deepEqual(errors, [], file);
    walk(program, (node, parent) => {
      if (node.type === 'JSXText' || node.type === 'Literal' && parent.type === 'JSXAttribute'
          && /^(?:aria-label|title|placeholder|alt|label)$/.test(parent.name.name)) {
        assert.doesNotMatch(node.value, /\p{L}/u, file + ' ' + node.value);
      }
      if ((node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateElement') {
        assert.doesNotMatch(node.type === 'Literal' ? node.value : node.value.raw, /\p{Script=Han}/u, file);
      }
      if (node.type === 'MemberExpression' && node.object.name === 'catalog' && node.computed) {
        check(node.property.value, [], node.start);
      }
      if (node.type !== 'CallExpression' || !['tr', 'splitMessage'].includes(node.callee.name)) return;
      // Static HTML markers above are resolved by the two dynamic calls in this helper.
      if (file.endsWith('localize-markup.ts')) return;
      const [key, values] = node.arguments;
      assert.ok(node.arguments.length <= 2, file);
      if (node.callee.name === 'splitMessage') return check(key.value, [values.value], node.start);
      if (values) assert.equal(values.type, 'ObjectExpression', file);
      const names = values?.properties.map(property => property.key.name) ?? [];
      for (const name of keys(key)) check(name, names, node.start);
    });
  }
  assert.deepEqual(Object.keys(en).filter(key => !used.has(key)), [], 'Unused web keys');
});

test('native translations are used with matching parameters', () => {
  const en = catalog('src', 'en');
  const used = new Set();
  for (const file of globSync('src/**/*.rs')) {
    const source = read(file).split('mod tests {')[0];
    for (const match of source.matchAll(/\b(?:tr|message)\(\s*"([\w.]+)"(?:,\s*&\[([\s\S]*?)\])?/g)) {
      const [, key, values = ''] = match;
      const hint = file + ' ' + key;
      assert.ok(Object.hasOwn(en, key), hint);
      assert.deepEqual([...values.matchAll(/\("(\w+)"/g)].map(m => m[1]).sort(), params(en[key]), hint);
      used.add(key);
    }
  }
  assert.deepEqual(Object.keys(en).filter(key => !used.has(key)), [], 'Unused native keys');
});
