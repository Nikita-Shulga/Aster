'use strict';
// The window's place, progress on the taskbar or Dock, and the automatic cleaning task.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {windowBounds, cleanState} = require('../src/main/window-state.cjs');
const {TaskProgress, fraction} = require('../src/main/progress.cjs');
const {Schedule} = require('../src/main/schedule.cjs');
const {Store} = require('../src/main/store.cjs');

const screen = (x, y, width, height) => ({workArea: {x, y, width, height}});

test('the window opens where it was, unless that screen is gone', () => {
  const saved = {x: 2100, y: 80, width: 1400, height: 900};
  assert.deepStrictEqual(windowBounds(saved, [screen(0, 0, 1920, 1040), screen(1920, 0, 1920, 1040)]), saved);
  assert.deepStrictEqual(windowBounds(saved, [screen(0, 0, 1920, 1040)]), {width: 1320, height: 860}, 'centred on the screen that is left');
  assert.deepStrictEqual(windowBounds(null, [screen(0, 0, 1280, 720)]), {width: 1280, height: 720}, 'never larger than the screen');
  assert.ok(!('x' in windowBounds({...saved, x: 100, y: -500}, [screen(0, 0, 1920, 1040)])), 'the title bar must be reachable');
});

test('only a sensible window place is stored', () => {
  assert.deepStrictEqual(cleanState({x: 10.4, y: 20, width: 1200, height: 800, maximized: true, extra: 1}), {x: 10, y: 20, width: 1200, height: 800, maximized: true});
  for (const bad of [null, 'x', {}, {x: 0, y: 0, width: 10, height: 10}, {x: NaN, y: 0, width: 1200, height: 800}]) assert.strictEqual(cleanState(bad), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aster-window-'));
  try {
    new Store(root).updateSettings({windowState: {x: 5, y: 6, width: 1000, height: 700}});
    assert.deepStrictEqual(new Store(root).getSettings().windowState, {x: 5, y: 6, width: 1000, height: 700, maximized: false});
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('progress of long tasks shows on the icon, and asks for attention only in the background', async () => {
  assert.strictEqual(fraction('cleaner', {index: 3, total: 12}), 0.25);
  assert.strictEqual(fraction('duplicates', {phase: 'scan', files: 9}), null);
  assert.strictEqual(fraction('cleaner', {index: 1, total: 0}), null);

  const calls = [];
  let focused = false, clock = 0;
  const win = {isDestroyed: () => false, isFocused: () => focused, setProgressBar: v => calls.push(v), flashFrame: on => calls.push(on ? 'flash' : 'calm'), once: () => {}};
  const p = new TaskProgress(() => win, {showAfter: 5, attentionAfter: 1000, now: () => clock});
  const wait = ms => new Promise(r => setTimeout(r, ms));

  await p.track('settings.get', async () => wait(20));
  await p.track('disk.analyze', async () => {});
  assert.deepStrictEqual(calls, [], 'quick work and other calls show nothing');

  await p.track('cleaner.clean', async () => { await wait(30); p.event('cleaner', {index: 1, total: 2}); clock = 5000; });
  assert.deepStrictEqual(calls, [2, 0.5, -1, 'flash']);

  calls.length = 0; focused = true; clock = 0;
  await assert.rejects(p.track('cleaner.clean', async () => { clock = 5000; throw new Error('stopped'); }));
  assert.deepStrictEqual(calls, [], 'the user is already looking at it');
  assert.strictEqual(p.running, 0);
});

test('automatic cleaning follows Aster when its file moves', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aster-schedule-'));
  try {
    const store = new Store(root);
    const s = new Schedule({app: {isPackaged: true, getAppPath: () => root}, store});
    let written = 0;
    s.install = async () => { written++; };
    s.installed = () => true;
    assert.strictEqual(await s.refresh(), false, 'switched off: nothing is written');
    store.updateSettings({autoClean: {enabled: true, frequency: 'daily', file: path.join(root, 'Aster-2.11.0.exe')}});
    assert.strictEqual(await s.refresh(), true);
    assert.strictEqual(store.getSettings().autoClean.file, process.env.PORTABLE_EXECUTABLE_FILE || process.execPath);
    assert.strictEqual(store.getSettings().autoClean.frequency, 'daily');
    assert.strictEqual(await s.refresh(), false, 'the path is right now');
    assert.strictEqual(written, 1);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});
