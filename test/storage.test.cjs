'use strict';
// Sizes on disk, scans that can be stopped, and links — all in disposable folders.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {diskSize, onlineOnly} = require('../src/main/filesize.cjs');
const {Disk} = require('../src/main/disk.cjs');
const {binLetters, walk} = require('../src/main/cleaner.cjs');

const isWin = process.platform === 'win32';
const fixture = name => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `aster-${name}-`)));

test('a file counts with the space it takes on the drive', () => {
  assert.strictEqual(diskSize({size: 64e9, blocks: 8}), 4096, 'a mostly empty virtual disk');
  assert.strictEqual(diskSize({size: 10000, blocks: 24}), 10000, 'never more than its own size');
  assert.strictEqual(diskSize({size: 300, blocks: 0}), 300, 'tiny files can live inside the file table');
  assert.strictEqual(diskSize({size: 9000, blocks: 0}, true), 9000, 'drives that report no blocks at all');
  assert.strictEqual(diskSize({size: 9000}), 9000);
  assert.ok(onlineOnly({size: 5e6, blocks: 0}));
  assert.ok(!onlineOnly({size: 5e6, blocks: 9800}));
  assert.ok(!onlineOnly({size: 100, blocks: 0}));
});

test('disk analysis: a file with two names is counted once, and both copies of a real duplicate are found', async () => {
  const root = fixture('links');
  try {
    const data = Buffer.alloc(2 * 1024 * 1024, 7);
    fs.writeFileSync(path.join(root, 'one.bin'), data);
    fs.linkSync(path.join(root, 'one.bin'), path.join(root, 'same-file.bin'));
    const disk = new Disk({trash: async () => {}});
    const alone = await disk.analyze({root});
    assert.ok(alone.size >= data.length && alone.size < data.length * 1.5, `counted once: ${alone.size}`);
    assert.strictEqual((await disk.findDuplicates({roots: [root], minSize: 1024})).groups.length, 0, 'two names of one file are not duplicates: deleting one frees nothing');
    fs.writeFileSync(path.join(root, 'copy.bin'), data);
    const dup = await disk.findDuplicates({roots: [root], minSize: 1024});
    assert.strictEqual(dup.groups.length, 1);
    assert.strictEqual(dup.groups[0].files.length, 2);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('stopping an analysis ends it, and a new one takes the place of the old one', {timeout: 20000}, async () => {
  const root = fixture('cancel');
  try {
    for (let d = 0; d < 20; d++) { fs.mkdirSync(path.join(root, `d${d}`)); for (let i = 0; i < 50; i++) fs.writeFileSync(path.join(root, `d${d}`, `${i}.txt`), 'x'); }
    const disk = new Disk({trash: async () => {}});
    const stopped = assert.rejects(disk.analyze({root}), /Cancelled/);
    disk.cancel();
    await stopped;
    const replaced = assert.rejects(disk.analyze({root}), /Cancelled/);
    const r = await disk.analyze({root});
    await replaced;
    assert.strictEqual(r.files, 1000);
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('cleaning part of the Recycle Bin empties only the drives that were asked for', () => {
  const bins = [{dir: 'C:\\$Recycle.Bin\\S-1'}, {dir: 'D:\\$Recycle.Bin\\S-1'}];
  assert.strictEqual(binLetters(bins), null, 'no limit: all of them');
  assert.deepStrictEqual(binLetters(bins, {drives: ['D:']}), ['D']);
  assert.deepStrictEqual(binLetters(bins, {paths: ['C:\\$Recycle.Bin\\S-1']}), ['C']);
  assert.deepStrictEqual(binLetters(bins, {drives: []}), [], 'an empty choice cleans nothing');
  assert.deepStrictEqual(binLetters(bins, {drives: ['E:']}), []);
});

test('a folder is walked without following links', {skip: isWin && 'needs permission to create links'}, async () => {
  const root = fixture('walk'), outside = fixture('outside');
  try {
    fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep me');
    fs.writeFileSync(path.join(root, 'a.txt'), 'x');
    fs.symlinkSync(outside, path.join(root, 'to-folder'));
    fs.symlinkSync(path.join(outside, 'precious.txt'), path.join(root, 'to-file'));
    const files = [], links = [];
    await walk({dir: root, recursive: true}, f => { files.push(path.basename(f)); }, {exclusions: [], onLink: f => { links.push(path.basename(f)); }});
    assert.deepStrictEqual(files, ['a.txt']);
    assert.deepStrictEqual(links.sort(), ['to-file', 'to-folder']);
  } finally { for (const d of [root, outside]) fs.rmSync(d, {recursive: true, force: true}); }
});
