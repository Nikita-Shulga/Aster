'use strict';
// Readable names on a Mac: identifiers become names people recognise, publishers come from signatures,
// and Intel-only programs are told apart from Apple silicon ones. Pure rules, so this runs on every platform.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const n = require('../src/main/mac/names.cjs');
const {parseSignature, archOf} = require('../src/main/mac/apps.cjs');

const APPS = [
  {name: 'Steam', bundleId: 'com.valvesoftware.steam'}, {name: 'AmneziaVPN', bundleId: 'com.yourcompany.AmneziaVPN'},
  {name: 'Claude', bundleId: 'com.anthropic.claudefordesktop'}, {name: 'zoom.us', bundleId: 'us.zoom.xos'},
  {name: 'Discord', bundleId: 'com.hnc.Discord'}, {name: 'Safari', bundleId: 'com.apple.Safari'}, {name: 'Notes', bundleId: 'com.apple.Notes'}
];
const brands = n.appBrands(APPS);

test('invisible characters are removed from names', () => {
  assert.strictEqual(n.clean('‎WhatsApp'), 'WhatsApp');
  assert.strictEqual(n.clean('©️Martin  Ruckert '), '©Martin Ruckert');
  assert.strictEqual(n.clean(' Google​ Chrome '), 'Google Chrome');
});

test('identifiers of background items read as names', () => {
  const cases = {
    'com.dropbox.DropboxUpdater.wake': 'Dropbox Updater Wake',
    'com.windscribe.helper.macos': 'Windscribe Helper',
    'com.microsoft.autoupdate.helper': 'Microsoft AutoUpdate Helper',
    'com.f5.edgeclientagent.uninstallhelper': 'F5 Edge Client Agent Uninstall Helper',
    'AmneziaVPN-service': 'AmneziaVPN Service',
    'us.zoom.ZoomDaemon': 'Zoom Daemon',
    'com.github.GitHubClient.ShipIt': 'GitHub Client Ship It',
    'com.adobe.ARMDCHelper.cc24aef4a1b4': 'Adobe ARMDC Helper',
    'com.epicgames.EpicWebHelper': 'Epic Web Helper',
    'com.epicgames.EpicGamesModSdk': 'Epic Games Mod SDK'
  };
  for (const [id, want] of Object.entries(cases)) assert.strictEqual(n.idName(id, brands), want, id);
});

test('well-known items have a name and an explanation, and Apple app names never split other words', () => {
  assert.strictEqual(n.known('com.google.keystone.xpcservice').name, 'Google Software Update');
  assert.strictEqual(n.known('us.zoom.ZoomDaemon').name, 'Zoom helper');
  assert.strictEqual(n.known('com.example.nothing'), null);
  for (const [re, name, what] of n.KNOWN) assert.ok(re instanceof RegExp && name && what.endsWith('.'), name);
  assert.ok(!brands.has('notes') && !brands.has('safari'));
});

test('folders named after apps show the app’s name; plain folder names stay', () => {
  assert.strictEqual(n.folderTitle('com.hnc.Discord', APPS, brands), 'Discord');
  assert.strictEqual(n.folderTitle('com.hnc.Discord.plist', APPS, brands), 'Discord');
  assert.strictEqual(n.folderTitle('us.zoom.xos', APPS, brands), 'zoom.us');
  assert.strictEqual(n.folderTitle('com.anthropic.claudefordesktop.ShipIt', APPS, brands), 'Claude Ship It');
  assert.strictEqual(n.folderTitle('com.apple.Safari', APPS, brands), 'Safari');
  assert.strictEqual(n.folderTitle('com.apple.akd', APPS, brands), 'macOS: akd');
  assert.strictEqual(n.folderTitle('Ultimaker B.V.', APPS, brands), 'Ultimaker B.V.');
  assert.strictEqual(n.folderTitle('Steam', APPS, brands), 'Steam');
});

test('publishers: signature first, then copyright, then a known vendor — never a template placeholder', () => {
  assert.strictEqual(n.publisherOf({signer: {kind: 'developer', name: 'Valve Corporation'}, bundleId: 'com.valvesoftware.steam', name: 'Steam'}), 'Valve Corporation');
  assert.strictEqual(n.publisherOf({apple: true}), 'Apple');
  assert.strictEqual(n.publisherOf({copyright: 'Copyright © 2024 Telegram. All rights reserved.', bundleId: 'ru.keepcoder.Telegram'}), 'Telegram');
  assert.strictEqual(n.publisherOf({copyright: 'Copyright (C) 2025 by Posit Software, PBC'}), 'Posit Software, PBC');
  assert.strictEqual(n.publisherOf({copyright: '©️Martin Ruckert 2022'}), 'Martin Ruckert');
  assert.strictEqual(n.publisherOf({copyright: 'R.app GUI 1.82 (8536 High Sierra build), S. Urbanek & H.-J. Bibiko, © R Foundation, 2025'}), null);
  assert.strictEqual(n.publisherOf({bundleId: 'com.hnc.Discord', name: 'Discord'}), 'Discord');
  assert.strictEqual(n.publisherOf({bundleId: 'org.quietai.desktop', name: 'Quiet AI'}), 'Quiet AI');
  assert.strictEqual(n.publisherOf({bundleId: 'com.yourcompany.AmneziaVPN', name: 'AmneziaVPN'}), null);
  assert.strictEqual(n.publisherOf({bundleId: 'com.local.VolumeMixer', name: 'Volume Mixer'}), null);
});

test('signatures: developer, App Store, Apple, ad hoc, self-signed and unsigned', () => {
  const chain = a => `Executable=/x\nIdentifier=x\n${a.map(x => `Authority=${x}`).join('\n')}\nTeamIdentifier=MXGJJ98X76\n`;
  assert.deepStrictEqual(parseSignature(chain(['Developer ID Application: Valve Corporation (MXGJJ98X76)', 'Developer ID Certification Authority', 'Apple Root CA'])), {kind: 'developer', name: 'Valve Corporation', team: 'MXGJJ98X76'});
  assert.strictEqual(parseSignature(chain(['Apple Mac OS Application Signing', 'Apple Worldwide Developer Relations Certification Authority', 'Apple Root CA'])).kind, 'appstore');
  assert.deepStrictEqual(parseSignature(chain(['Software Signing', 'Apple Code Signing Certification Authority', 'Apple Root CA'])), {kind: 'apple', name: 'Apple', team: null});
  assert.deepStrictEqual(parseSignature('Executable=/x\nSignature=adhoc\nTeamIdentifier=not set\n'), {kind: 'adhoc', name: null, team: null});
  assert.deepStrictEqual(parseSignature('Executable=/x\nAuthority=SnipClip Local Signing\nTeamIdentifier=not set\n'), {kind: 'self', name: null, team: null});
  assert.strictEqual(parseSignature('/x: code object is not signed at all').kind, 'unsigned');
});

test('processor types are read from the program’s header', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aster-arch-'));
  const write = (name, buf) => { const f = path.join(dir, name); fs.writeFileSync(f, buf); return f; };
  const thin = cpu => { const b = Buffer.alloc(64); b.writeUInt32LE(0xfeedfacf, 0); b.writeInt32LE(cpu, 4); return b; };
  const fat = cpus => { const b = Buffer.alloc(8 + cpus.length * 20 + 16); b.writeUInt32BE(0xcafebabe, 0); b.writeUInt32BE(cpus.length, 4); cpus.forEach((c, i) => b.writeInt32BE(c, 8 + i * 20)); return b; };
  try {
    assert.strictEqual(await archOf(write('arm', thin(0x0100000c))), 'arm');
    assert.strictEqual(await archOf(write('intel', thin(0x01000007))), 'intel');
    assert.strictEqual(await archOf(write('universal', fat([0x01000007, 0x0100000c]))), 'universal');
    assert.strictEqual(await archOf(write('old', fat([0x01000007, 7]))), 'intel');
    assert.strictEqual(await archOf(write('script', Buffer.from('#!/bin/sh\necho hi\n'))), 'script');
    assert.strictEqual(await archOf(write('text', Buffer.from('hello world, not a program'))), null);
    assert.strictEqual(await archOf(path.join(dir, 'missing')), null);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
