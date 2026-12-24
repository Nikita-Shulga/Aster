'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const isMac = process.platform === 'darwin';
const {allRules, GROUPS} = isMac ? require('./mac/cleaner-rules.cjs') : require('./cleaner-rules.cjs');
const {powershell, run, sys32} = require('./ps.cjs');
const {t, td, tdLabel} = require('./i18n.cjs');

const SAMPLE = 40;

function isSafeTarget(p) {
  const parts = path.resolve(p).split(/[\\/]+/).filter(Boolean);
  return parts.length >= 3; // never a drive root or a top-level folder such as C:\Users
}

const under = (p, roots) => roots.some(r => { const a = p.toLowerCase(), b = r.toLowerCase().replace(/[\\/]+$/, ''); return a === b || a.startsWith(b + path.sep); });

// Volume label used to group and filter locations: "C:" on Windows, "Macintosh HD" / external name on macOS.
const volumeOf = p => isMac ? require('./mac/sh.cjs').volumeOf(p) : path.parse(p).root.replace(/\\$/, '').toUpperCase();

async function runningProcesses() {
  if (isMac) {
    try { return new Set((await run('/bin/ps', ['-axco', 'comm='], {timeout: 10000})).split('\n').map(s => s.trim().toLowerCase()).filter(Boolean)); }
    catch { return new Set(); }
  }
  try {
    const out = await run(sys32('tasklist.exe'), ['/FO', 'CSV', '/NH'], {timeout: 10000});
    return new Set(out.split(/\r?\n/).map(l => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map(s => s.toLowerCase()));
  } catch { return new Set(); }
}

// Visit files of one target. Links and junctions are never followed. ctx.onLink, when set, gets the links themselves.
async function walk(target, visit, ctx) {
  if (target.file) {
    try { const st = await fs.lstat(target.file); if (st.isFile()) await visit(target.file, st); } catch {}
    return;
  }
  if (!isSafeTarget(target.dir)) return;
  const minAge = target.minAgeHours ? Date.now() - target.minAgeHours * 3600e3 : null;
  const stack = [target.dir];
  while (stack.length) {
    if (ctx.signal?.aborted) return;
    const dir = stack.pop();
    try {
      for await (const entry of await fs.opendir(dir)) {
        if (ctx.signal?.aborted) return;
        const full = path.join(dir, entry.name);
        if (ctx.exclusions.length && under(full, ctx.exclusions)) continue;
        if (target.exclude && under(full, target.exclude)) continue;
        if (entry.isDirectory() && !entry.isSymbolicLink()) { if (target.recursive) stack.push(full); continue; }
        const link = entry.isSymbolicLink();
        if (link ? !ctx.onLink : !entry.isFile()) continue;
        if (target.match && !target.match.test(entry.name)) continue;
        let st;
        try { st = await fs.lstat(full); } catch { continue; }
        if (minAge && st.mtimeMs > minAge) continue;
        await (link ? ctx.onLink : visit)(full, st);
      }
    } catch {} // a folder that can't be opened, or disappears while it is read, must not stop the rest
  }
}

// prune: optional test for smart rules — only folders it accepts may be removed, so folders that merely happen to
// be empty next to the files that stay are left alone.
async function removeEmptyDirs(root, signal, prune = null) {
  if (!isSafeTarget(root)) return;
  const visit = async dir => {
    let entries;
    try { entries = await fs.readdir(dir, {withFileTypes: true}); } catch { return false; }
    let empty = true;
    for (const e of entries) {
      if (signal?.aborted) return false;
      if (e.isDirectory() && !e.isSymbolicLink()) { if (!(await visit(path.join(dir, e.name)))) empty = false; } else empty = false;
    }
    if (empty && dir !== root && (!prune || prune(dir))) { try { await fs.rmdir(dir); return true; } catch { return false; } }
    return empty && (!prune || prune(dir));
  };
  await visit(root);
}

// Smart rules (see smart.cjs) sort their files into removable and kept. If sorting fails for any reason, nothing is
// removable: the item reports the problem and stays untouched.
async function classifyRule(rule, ctx) {
  if (!rule.classify) return null;
  try { return await rule.classify({procs: ctx.procs || new Set(), signal: ctx.signal}); }
  catch { return {state: 'unreadable', processes: [], removable: () => false, note: () => '', keptNote: () => t('smart.state.unreadable')}; }
}

let sidCache = null;
async function userSid() {
  if (sidCache) return sidCache;
  const out = await run(sys32('whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
  sidCache = (out.match(/"(S-1-[\d-]+)"/) || [])[1] || null;
  return sidCache;
}

async function recycleBinTargets(drives) {
  const sid = await userSid().catch(() => null);
  if (!sid) return [];
  return drives.map(d => ({dir: `${d.name}\\$Recycle.Bin\\${sid}`, recursive: true, label: `Recycle Bin on drive ${d.name}`}));
}

// The Recycle Bin is emptied per drive. Returns the drive letters to empty, or null for "every drive" (no limits given).
function binLetters(targets, {drives = null, paths = null} = {}) {
  if (!drives && !paths) return null;
  const letter = p => (/^([a-z]):/i.exec(String(p)) || [])[1]?.toUpperCase();
  const wanted = targets.filter(t => (!drives || drives.some(d => letter(d) === letter(t.dir))) && (!paths || paths.includes(t.dir)));
  return [...new Set(wanted.map(t => letter(t.dir)).filter(Boolean))];
}

class Cleaner {
  constructor({getSettings, getDrives, trash}) { this.getSettings = getSettings; this.getDrives = getDrives; this.trash = trash; this.abort = null; }

  // Rule text is written in English in the rule tables and shown in the interface language.
  rules() {
    return {groups: GROUPS.map(g => ({...g, name: td(g.name)})), rules: allRules().map(r => ({
      id: r.id, group: r.group, app: td(r.app), appId: r.appId, name: td(r.name), description: td(r.description),
      defaultOn: !!r.defaultOn, admin: !!r.admin, privacy: !!r.privacy, caution: !!r.caution, fda: !!r.fda,
      verdict: r.verdict || 'safe', contains: td(r.contains || ''), ifDeleted: td(r.ifDeleted || ''), advice: td(r.advice || ''),
      smart: !!r.classify, how: td(r.how || ''),
      processes: r.processes || [], installed: r.installed ? !!r.installed() : true
    }))};
  }

  async targetsFor(rule) {
    if (rule.special === 'recyclebin') return recycleBinTargets(await this.getDrives());
    return rule.resolve ? rule.resolve() : [];
  }

  ctx(signal, procs = null) { return {signal, procs, exclusions: (this.getSettings().exclusions || []).filter(Boolean)}; }

  cancel() { this.abort?.abort(); }

  async analyze({ids, onProgress = () => {}}) {
    const abort = this.abort = new AbortController(); // first, so Cancel works from the very start
    const wanted = new Set(ids);
    const rules = allRules().filter(r => wanted.has(r.id));
    const procs = await runningProcesses();
    const ctx = this.ctx(abort.signal, procs);
    const results = [];
    let i = 0;
    for (const rule of rules) {
      if (ctx.signal.aborted) break;
      onProgress({phase: 'analyze', ruleId: rule.id, label: `${td(rule.app)} · ${td(rule.name)}`, index: i++, total: rules.length});
      const cls = await classifyRule(rule, ctx);
      const running = [...new Set([...(rule.processes || []), ...(cls?.processes || [])])].filter(p => procs.has(p.toLowerCase()));
      let bytes = 0, files = 0; const sample = [];
      const kept = {files: 0, bytes: 0};
      const locations = [];
      for (const target of await this.targetsFor(rule)) {
        const where = target.dir || target.file;
        // key: the English name, so saved results can be renamed when the interface language changes.
        const key = target.label || rule.name;
        const loc = {label: tdLabel(key), key, path: where, drive: volumeOf(where), bytes: 0, files: 0};
        await walk(target, async (file, st) => {
          if (cls && !cls.removable(file, st)) { kept.files++; kept.bytes += st.size; return; }
          bytes += st.size; files++; loc.bytes += st.size; loc.files++;
          if (sample.length < SAMPLE) sample.push({path: file, size: st.size});
          else if (st.size > sample[sample.length - 1].size) { sample[sample.length - 1] = {path: file, size: st.size}; }
          else return;
          sample.sort((a, b) => b.size - a.size);
        }, ctx);
        if (loc.files) locations.push(loc);
      }
      locations.sort((a, b) => b.bytes - a.bytes);
      results.push({id: rule.id, bytes, files, sample, running, locations, ...(cls ? {kept: {...kept, state: cls.state || null}} : {})});
    }
    if (this.abort === abort) this.abort = null;
    return {results, cancelled: ctx.signal.aborted, totalBytes: results.reduce((n, r) => n + r.bytes, 0), totalFiles: results.reduce((n, r) => n + r.files, 0)};
  }

  // drives: optional list like ['D:'] — only locations on those drives are cleaned.
  // paths: optional list of locations (as reported by analyze) — only those are cleaned.
  async clean({ids, closeApps = false, drives = null, paths = null, onProgress = () => {}}) {
    const abort = this.abort = new AbortController(); // first, so Cancel works while apps are being closed too
    const wanted = new Set(ids);
    const onDrive = t => (!drives || drives.includes(volumeOf(t.dir || t.file))) && (!paths || paths.includes(t.dir || t.file));
    const rules = allRules().filter(r => wanted.has(r.id));
    let procs = await runningProcesses();
    // Smart rules are sorted now, with the current state of the machine, and again from this list for each file.
    const classes = new Map();
    for (const r of rules) if (r.classify) classes.set(r.id, await classifyRule(r, this.ctx(null, procs)));
    const processesOf = r => [...(r.processes || []), ...(classes.get(r.id)?.processes || [])];
    if (closeApps && !abort.signal.aborted) {
      const toClose = [...new Set(rules.flatMap(processesOf).filter(p => procs.has(p.toLowerCase())))];
      for (const image of toClose) {
        if (isMac) { if (/^[\w .+-]{1,80}$/.test(image)) await run('/usr/bin/osascript', ['-e', `quit app "${image}"`], {timeout: 15000}).catch(() => {}); }
        else await run(sys32('taskkill.exe'), ['/IM', image, '/T'], {timeout: 10000}).catch(() => {});
      }
      if (toClose.length) { await new Promise(r => setTimeout(r, 2500)); procs = await runningProcesses(); }
    }
    const ctx = this.ctx(abort.signal, procs);
    const results = [];
    let i = 0;
    for (const rule of rules) {
      if (ctx.signal.aborted) break;
      onProgress({phase: 'clean', ruleId: rule.id, label: `${td(rule.app)} · ${td(rule.name)}`, index: i++, total: rules.length});
      const cls = classes.get(rule.id) || null;
      const running = processesOf(rule).filter(p => procs.has(p.toLowerCase()));
      if (running.length) { results.push({id: rule.id, freed: 0, deleted: 0, skipped: 0, blocked: t('cleaner.appRunning', {app: td(rule.app)})}); continue; }
      let freed = 0, deleted = 0, skipped = 0;
      if (rule.special === 'recyclebin') {
        // Only the bins that were asked for: "clean this location" on one drive must not empty the others.
        const bins = await this.targetsFor(rule);
        const letters = binLetters(bins, {drives, paths});
        const chosen = letters ? bins.filter(b => letters.includes(b.dir[0].toUpperCase())) : bins;
        const measure = async () => { let n = 0, size = 0; for (const b of chosen) await walk(b, (_f, st) => { n++; size += st.size; }, this.ctx(null)); return {n, size}; };
        const before = await measure();
        if (!letters || letters.length) {
          try { await powershell(letters ? 'foreach ($l in @($in.letters)) { Clear-RecycleBin -DriveLetter $l -Force -ErrorAction SilentlyContinue }' : 'Clear-RecycleBin -Force -ErrorAction SilentlyContinue', {timeout: 120000, input: {letters}}); } catch {}
        }
        const after = await measure();
        freed = Math.max(0, before.size - after.size); deleted = Math.max(0, before.n - after.n); skipped = after.n;
      } else {
        const targets = (await this.targetsFor(rule)).filter(onDrive);
        // On macOS app bundles are full of links; without removing them (the links, never what they point to) their
        // empty folders would stay behind, for example in the Trash.
        const onLink = isMac && !cls ? async link => { await fs.unlink(link).catch(() => {}); } : null;
        for (const target of targets) {
          await walk(target, async (file, st) => {
            if (cls && !cls.removable(file, st)) return; // a file that something still needs is never touched
            try { await fs.unlink(file); freed += st.size; deleted++; }
            catch (e) {
              if (e.code === 'EPERM' || e.code === 'EACCES') {
                try { await fs.chmod(file, 0o666); await fs.unlink(file); freed += st.size; deleted++; return; } catch {}
              }
              skipped++;
            }
          }, target.recursive && !target.match ? {...ctx, onLink} : ctx);
          if (target.dir && target.recursive) await removeEmptyDirs(target.dir, ctx.signal, cls?.prune || (cls ? () => false : null));
        }
      }
      results.push({id: rule.id, freed, deleted, skipped});
    }
    if (this.abort === abort) this.abort = null;
    return {results, cancelled: ctx.signal.aborted, freed: results.reduce((n, r) => n + r.freed, 0), deleted: results.reduce((n, r) => n + r.deleted, 0), skipped: results.reduce((n, r) => n + r.skipped, 0)};
  }
}

// Every file of one item (or of one of its locations), largest first, so single files can be picked and removed.
// Capped at FILE_LIST files; the item's own clean button still removes everything.
const FILE_LIST = 5000;
const KEPT_LIST = 1000; // files that stay (smart rules), listed for transparency
Cleaner.prototype.listFiles = async function ({id, path: only = null}) {
  const rule = allRules().find(r => r.id === id);
  if (!rule) throw new Error(t('cleaner.analyzeAgain'));
  const targets = (await this.targetsFor(rule)).filter(tg => !only || (tg.dir || tg.file) === only);
  const cls = await classifyRule(rule, this.ctx(null, await runningProcesses()));
  const ctx = this.ctx(null);
  let files = [], total = 0, bytes = 0;
  // Smart rules: the files that stay are listed too, with the reason, so the split can be checked.
  let kept = [], keptTotal = 0, keptBytes = 0;
  const trim = (list, n) => { list.sort((a, b) => b.size - a.size); if (list.length > n) list.length = n; };
  for (const target of targets) {
    const where = target.dir || target.file;
    await walk(target, async (file, st) => {
      if (cls && !cls.removable(file, st)) {
        keptTotal++; keptBytes += st.size;
        kept.push({path: file, size: st.size, mtime: st.mtimeMs, loc: where, note: cls.keptNote(file, st)});
        if (kept.length > KEPT_LIST * 2) trim(kept, KEPT_LIST);
        return;
      }
      total++; bytes += st.size;
      files.push({path: file, size: st.size, mtime: st.mtimeMs, loc: where, ...(cls ? {note: cls.note(file, st)} : {})});
      // Keep memory flat on huge caches: trim back to the largest files now and then.
      if (files.length > FILE_LIST * 2) trim(files, FILE_LIST);
    }, ctx);
  }
  trim(files, FILE_LIST); trim(kept, KEPT_LIST);
  return {files, total, bytes, truncated: total > files.length, recycleBin: rule.special === 'recyclebin',
    ...(cls ? {smart: true, state: cls.state || null, kept, keptTotal, keptBytes} : {})};
};

// Removes individual files the user picked: to the Trash / Recycle Bin, or deleted right away (permanent), like
// cleaning the whole item does. Each file must lie inside one of the rule's own locations, so a forged path can
// never reach anything else. Files already in the Recycle Bin can only be deleted.
Cleaner.prototype.removeFiles = async function ({id, paths, permanent = false}) {
  const rule = allRules().find(r => r.id === id);
  if (!rule) throw new Error(t('cleaner.analyzeAgain'));
  const targets = await this.targetsFor(rule);
  const cls = await classifyRule(rule, this.ctx(null, await runningProcesses()));
  const exclusions = (this.getSettings().exclusions || []).filter(Boolean);
  const inside = p => targets.some(t => t.file ? under(p, [path.resolve(t.file)]) : under(p, [path.resolve(t.dir)]) && p !== path.resolve(t.dir) && (t.recursive || path.dirname(p) === path.resolve(t.dir)) && (!t.match || t.match.test(path.basename(p))) && !(t.exclude && under(p, t.exclude)));
  const done = [], failed = [];
  let freed = 0;
  const remove = permanent || rule.special === 'recyclebin'
    ? async p => { try { await fs.unlink(p); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e; await fs.chmod(p, 0o666); await fs.unlink(p); } }
    : p => this.trash(p);
  for (const raw of (Array.isArray(paths) ? paths : []).slice(0, FILE_LIST)) {
    const p = typeof raw === 'string' && path.isAbsolute(raw) ? path.resolve(raw) : null;
    if (!p || !inside(p) || (exclusions.length && under(p, exclusions))) { failed.push({path: raw, error: t('cleaner.notPartOfItem')}); continue; }
    try {
      const st = await fs.lstat(p);
      if (!st.isFile()) throw new Error(t('cleaner.notAFile'));
      if (cls && !cls.removable(p, st)) throw new Error(t('cleaner.stillNeeded')); // never a file something still needs
      await remove(p);
      done.push(p); freed += st.size;
    } catch (e) { failed.push({path: p, error: e.message}); }
  }
  return {done, failed, freed};
};

module.exports = {Cleaner, runningProcesses, walk, isSafeTarget, binLetters};
