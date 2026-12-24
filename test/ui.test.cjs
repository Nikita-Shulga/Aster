'use strict';
// Page code that can be checked without a browser.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

// The page code looks at these when it loads; no window is needed.
globalThis.location = {search: '', hash: ''};
globalThis.window = {aster: {platform: 'win32', invoke: async () => ({}), on() {}}};
globalThis.document = {documentElement: {dataset: {}}, getElementById: () => null, querySelector: () => null};
const load = f => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'js', f)));

test('checkbox: a file name with quotes or & stays one attribute', async () => {
  const {html, str, checkbox} = await load('lib.js');
  const file = 'C:\\Users\\Alex\\Tom & "Jerry" <1>.txt';
  const out = str(checkbox(html`data-change="select" data-path="${file}"`, true));
  assert.strictEqual(out.match(/data-path="([^"]*)"/)[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'), file);
  assert.match(out, / checked /);
});

test('quick search: the best match comes first, every word must fit', async () => {
  const {rank} = await load('palette.js');
  const items = [
    {id: 'cleaner', title: 'Cleaner', words: 'junk cache free space', start: true, weight: 3},
    {id: 'disk', title: 'Disk analyzer', words: 'space large files', start: true, weight: 3},
    {id: 'chrome', title: 'Google Chrome · Cache', words: 'pages and images'},
    {id: 'light', title: 'Включить тёмную тему'}
  ];
  const ids = q => rank(items, q).map(i => i.id);
  assert.deepStrictEqual(ids(''), ['cleaner', 'disk'], 'without a query: where to start');
  assert.deepStrictEqual(ids('cache'), ['chrome', 'cleaner'], 'the title counts more than keywords');
  assert.deepStrictEqual(ids('large disk'), ['disk']);
  assert.deepStrictEqual(ids('темную'), ['light'], 'е finds ё');
  assert.deepStrictEqual(ids('cache zzz'), []);
  assert.deepStrictEqual(ids('c++ ('), [], 'symbols are plain text');
});

test('overview warns about a drive that is nearly full, not about small or external ones', async () => {
  const {nearlyFull} = await load('pages/overview.js');
  const GB = 1024 ** 3;
  const d = (free, total, type = 'Fixed') => nearlyFull({free: free * GB, total: total * GB, type});
  assert.ok(d(8, 228));
  assert.ok(d(40, 1000));
  assert.ok(!d(30, 228));
  assert.ok(!d(90, 2000), 'plenty of room on a large drive');
  assert.ok(!d(1, 16), 'a small system partition');
  assert.ok(!d(1, 500, 'Removable'));
});
