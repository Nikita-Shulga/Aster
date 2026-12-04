'use strict';
// Facts about apps on this Mac that several pages need: where the apps are, their names and identifiers,
// who signed them and which processors they are built for.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {plist, mapLimit, HOME} = require('./sh.cjs');
const {clean} = require('./names.cjs');

const ROOTS = ['/Applications', '/Applications/Utilities', path.join(HOME, 'Applications')];
const SYSTEM_ROOTS = ['/System/Applications', '/System/Applications/Utilities'];

async function findApps(roots, depth = 2) {
  const out = [];
  const visit = async (dir, d) => {
    let entries; try { entries = await fsp.readdir(dir, {withFileTypes: true}); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.name.endsWith('.app') && (e.isDirectory() || e.isSymbolicLink())) out.push(full);
      else if (e.isDirectory() && !e.isSymbolicLink() && d > 1 && !e.name.startsWith('.')) await visit(full, d - 1);
    }
  };
  for (const r of roots) await visit(r, depth);
  return [...new Set(out)];
}

// The name of an app bundle as Finder shows it, without the invisible characters some apps add.
const bundleName = (info, p) => clean(info?.CFBundleDisplayName || info?.CFBundleName || '') || clean(path.basename(p, '.app'));

// Installed apps (also Apple's) with name and bundle identifier, kept for a minute because several pages ask at once.
let indexCache = null;
async function appIndex({maxAge = 60000} = {}) {
  if (indexCache && Date.now() - indexCache.at < maxAge) return indexCache.promise;
  const promise = (async () => {
    const paths = await findApps([...ROOTS, ...SYSTEM_ROOTS]);
    const infos = await mapLimit(paths, 8, p => plist(path.join(p, 'Contents', 'Info.plist')));
    return paths.map((p, i) => ({path: p, name: bundleName(infos[i], p), bundleId: infos[i]?.CFBundleIdentifier || null}));
  })();
  indexCache = {at: Date.now(), promise};
  promise.catch(() => { indexCache = null; });
  return promise;
}

// Who signed the code, read from its signature (no network, no verification of the whole bundle):
// developer: "Developer ID Application: Valve Corporation (MXGJJ98X76)" → {kind: 'developer', name: 'Valve Corporation', team}
// appstore: signed by Apple for the Mac App Store (the developer's name is not in the signature)
// apple: part of macOS or an Apple app · adhoc: signed without an identity · unsigned: no signature
// self: signed with a certificate Apple didn't issue ("SnipClip Local Signing"), so it proves nothing about the maker.
function parseSignature(text) {
  const out = String(text || '');
  if (/not signed at all/i.test(out)) return {kind: 'unsigned', name: null, team: null};
  const team = (/^TeamIdentifier=(\w+)$/m.exec(out) || [])[1];
  const chain = [...out.matchAll(/^Authority=(.+)$/gm)].map(m => m[1].trim());
  const authority = chain[0];
  if (!authority) return /Signature=adhoc/i.test(out) ? {kind: 'adhoc', name: null, team: null} : null;
  if (!chain.includes('Apple Root CA')) return {kind: 'self', name: null, team: null};
  if (/^Software Signing$/i.test(authority)) return {kind: 'apple', name: 'Apple', team: null};
  if (/^Apple Mac OS Application Signing$/i.test(authority)) return {kind: 'appstore', name: null, team: team && team !== 'not' ? team : null};
  const m = /^(?:Developer ID Application|Apple Development|Apple Distribution|Mac Developer|3rd Party Mac Developer Application):\s*(.+?)(?:\s*\((\w+)\))?$/i.exec(authority);
  if (m) return {kind: 'developer', name: clean(m[1]), team: m[2] || team || null};
  return {kind: 'developer', name: clean(authority), team: team || null};
}

// Whether a file is there. A file in a folder Aster may not look into counts as there: "can't check" is not "missing".
function present(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return false;
  try { fs.statSync(p); return true; } catch (e) { return !['ENOENT', 'ENOTDIR'].includes(e.code); }
}

const signCache = new Map();
async function codeSign(file) {
  if (typeof file !== 'string' || !file.startsWith('/')) return null;
  let st; try { st = await fsp.stat(file); } catch { return null; }
  const key = `${file}|${st.mtimeMs}`;
  if (signCache.has(key)) return signCache.get(key);
  const result = await new Promise(resolve => {
    execFile('/usr/bin/codesign', ['-dv', '--verbose=2', '--', file], {timeout: 15000, encoding: 'utf8'}, (error, stdout, stderr) => {
      const text = `${stdout || ''}\n${stderr || ''}`;
      resolve(error && !/not signed at all/i.test(text) ? null : parseSignature(text));
    });
  });
  signCache.set(key, result);
  return result;
}

// CPU types in Mach-O headers.
const CPU = {0x01000007: 'x86_64', 7: 'i386', 0x0100000c: 'arm64', 0x0200000c: 'arm64', 12: 'arm', 18: 'ppc', 0x01000012: 'ppc'};

// Which processors a program is built for, from the first bytes of its file:
// 'universal' (Apple silicon and Intel), 'arm' (Apple silicon only), 'intel' (Intel only, needs Rosetta on Apple silicon),
// 'script' (a script runs anywhere) or null when it can't be told.
async function archOf(file) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const buf = Buffer.alloc(4096);
    const {bytesRead} = await fh.read(buf, 0, 4096, 0);
    if (bytesRead < 8) return null;
    if (buf[0] === 0x23 && buf[1] === 0x21) return 'script';
    const archs = new Set();
    const be = buf.readUInt32BE(0), le = buf.readUInt32LE(0);
    if (be === 0xcafebabe || be === 0xcafebabf) {
      const n = buf.readUInt32BE(4), size = be === 0xcafebabf ? 32 : 20;
      if (n < 1 || n > 16 || 8 + n * size > bytesRead) return null;
      for (let i = 0; i < n; i++) archs.add(CPU[buf.readInt32BE(8 + i * size)] || 'other');
    } else if (le === 0xfeedfacf || le === 0xfeedface) {
      archs.add(CPU[buf.readInt32LE(4)] || 'other');
    } else return null;
    const arm = archs.has('arm64'), intel = archs.has('x86_64') || archs.has('i386');
    return arm && intel ? 'universal' : arm ? 'arm' : intel ? 'intel' : null;
  } catch { return null; } finally { await fh?.close().catch(() => {}); }
}

// The main program inside an app bundle.
function mainExecutable(appPath, info) {
  const name = info?.CFBundleExecutable || path.basename(appPath, '.app');
  const p = path.join(appPath, 'Contents', 'MacOS', name);
  return fs.existsSync(p) ? p : null;
}

// Apple silicon (also when Aster itself runs through Rosetta).
let silicon = null;
function appleSilicon() {
  if (silicon != null) return silicon;
  return (silicon = process.platform === 'darwin' && (process.arch === 'arm64' || /Apple/i.test(os.cpus()[0]?.model || '')));
}

module.exports = {ROOTS, SYSTEM_ROOTS, findApps, bundleName, appIndex, codeSign, parseSignature, archOf, mainExecutable, appleSilicon, present};
