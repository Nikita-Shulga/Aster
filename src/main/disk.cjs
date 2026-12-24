'use strict';
const {Worker} = require('node:worker_threads');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const {t} = require('./i18n.cjs');
const {diskSize} = require('./filesize.cjs');

class Disk {
  constructor({store, trash, cache = null}) { this.store = store; this.trash = trash; this.cache = cache; this.stop = null; this.analysis = null; this.summary = null; this.dupes = null; this.saveTimer = null; }

  // One scan at a time: starting another one cancels the first. A cancelled scan always ends with "Cancelled", so the
  // page that started it never waits forever.
  run(data, onProgress) {
    this.cancel();
    return new Promise((resolve, reject) => {
      const w = new Worker(path.join(__dirname, 'disk-worker.cjs'), {workerData: data});
      const cancelled = () => Object.assign(new Error('Cancelled'), {cancelled: true});
      let settled = false;
      const finish = (settle, value) => {
        if (settled) return;
        settled = true;
        if (this.stop === stop) this.stop = null;
        settle(value);
        w.terminate();
      };
      const stop = () => finish(reject, cancelled());
      this.stop = stop;
      w.on('message', m => {
        if (settled) return;
        if (m.type === 'progress') onProgress?.(m);
        else if (m.type === 'done') finish(resolve, m.result);
        else if (m.type === 'error') finish(reject, new Error(m.message));
      });
      w.on('error', e => finish(reject, e));
      w.on('exit', stop);
    });
  }

  cancel() { this.stop?.(); return {ok: true}; }

  async analyze({root, onProgress}) {
    const r = await this.run({mode: 'analyze', root: checkRoot(root)}, onProgress);
    this.analysis = {root: path.resolve(root), ...r};
    this.summary = {root: this.analysis.root, size: r.tree.s, files: r.files, errors: r.errors, top: r.top, types: r.types, logical: r.logical, at: new Date().toISOString()};
    this.persist(0);
    return this.summary;
  }

  // The last analysis, saved so it survives a restart. Drilling into folders works from the saved tree.
  persist(delay = 1500) {
    if (!this.cache || !this.analysis || !this.summary) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.cache.save('disk', {summary: this.summary, tree: this.analysis.tree}), delay);
  }

  async last() {
    if (this.summary) return {...this.summary, restored: false};
    const saved = await this.cache?.load('disk');
    const d = saved?.data;
    if (!d?.summary || !d.tree || !fs.existsSync(d.summary.root)) return null;
    this.analysis = {root: d.summary.root, tree: d.tree};
    this.summary = d.summary;
    return {...this.summary, restored: true};
  }

  node(p) {
    if (!this.analysis) return null;
    const root = this.analysis.root.replace(/[\\/]+$/, '');
    const target = path.resolve(p).replace(/[\\/]+$/, '');
    if (target.toLowerCase() === root.toLowerCase()) return this.analysis.tree;
    if (!target.toLowerCase().startsWith(root.toLowerCase() + path.sep)) return null;
    let node = this.analysis.tree;
    for (const part of target.slice(root.length + 1).split(path.sep)) {
      node = node?.c?.find(c => c.n.toLowerCase() === part.toLowerCase());
      if (!node) return null;
    }
    return node;
  }

  // Sizes in lists and totals follow the same rule as the analysis itself (see filesize.cjs).
  sizeOf(st) { return diskSize(st, !!this.summary?.logical); }

  async children({path: p}) {
    const node = this.node(p);
    if (!node) throw new Error(t('disk.analyzeAgain'));
    const dir = path.resolve(p);
    const dirs = (node.c || []).map(c => ({name: c.n, path: path.join(dir, c.n), size: c.s, files: c.f, dir: true, hasChildren: !!c.c}));
    let files = [];
    try {
      const entries = await fsp.readdir(dir, {withFileTypes: true});
      for (const e of entries) {
        if (!e.isFile()) continue;
        try { const st = await fsp.lstat(path.join(dir, e.name)); files.push({name: e.name, path: path.join(dir, e.name), size: this.sizeOf(st), mtime: st.mtimeMs, dir: false}); } catch {}
      }
    } catch {}
    files.sort((a, b) => b.size - a.size);
    return {path: dir, size: node.s, files: node.f, items: [...dirs, ...files]};
  }

  async findDuplicates({roots, minSize, onProgress}) {
    const r = await this.run({mode: 'duplicates', roots: roots.map(checkRoot), minSize: Math.max(1, minSize | 0)}, onProgress);
    this.dupes = r;
    return {...r, wasted: r.groups.reduce((n, g) => n + g.size * (g.files.length - 1), 0), at: new Date().toISOString()};
  }

  async findEmptyFolders({roots, onProgress}) {
    const r = await this.run({mode: 'empty', roots: roots.map(checkRoot)}, onProgress);
    return {...r, at: new Date().toISOString()};
  }

  // Empty folders go to the Recycle Bin / Trash, and only if they are still empty now (a file may have appeared).
  async trashEmptyFolders({paths}) {
    const IGNORABLE = /^(\.ds_store|thumbs\.db|ehthumbs\.db)$/i;
    const isEmpty = dir => {
      let entries;
      try { entries = fs.readdirSync(dir, {withFileTypes: true}); } catch { return false; }
      return entries.every(e => !e.isSymbolicLink() && (e.isDirectory() ? isEmpty(path.join(dir, e.name)) : e.isFile() && IGNORABLE.test(e.name)));
    };
    const ok = [], failed = [];
    for (const raw of (Array.isArray(paths) ? paths : []).slice(0, 20000)) {
      const p = typeof raw === 'string' && path.isAbsolute(raw) ? path.resolve(raw) : null;
      if (!p || p.split(/[\\/]+/).filter(Boolean).length < 2) { failed.push({path: raw, error: t('disk.notEmptyAnymore')}); continue; }
      let st;
      try { st = fs.lstatSync(p); } catch { failed.push({path: p, error: t('disk.notEmptyAnymore')}); continue; }
      if (!st.isDirectory() || !isEmpty(p)) { failed.push({path: p, error: t('disk.notEmptyAnymore')}); continue; }
      ok.push(p);
    }
    const done = [];
    for (const p of ok) { try { await this.trash(p); done.push(p); } catch (e) { failed.push({path: p, error: e.message}); } }
    if (done.length) this.store.log({kind: 'trash', key: 'activity.emptyFolders', vars: {count: done.length}, count: done.length});
    return {done, failed};
  }

  // Deletions from the analyzer and duplicate finder always go to the Recycle Bin.
  async trashPaths({paths}) {
    const done = [], failed = [];
    let bytes = 0;
    const guard = await installerGuard();
    for (const p of paths) {
      try {
        if (inSearchIndex(p)) throw new Error(t('disk.searchIndex'));
        const stay = guard && await guard(p);
        if (stay) throw new Error(stay);
        const st = await fsp.lstat(p);
        const size = st.isDirectory() ? (this.node(p)?.s || 0) : this.sizeOf(st);
        await this.trash(p);
        done.push(p); bytes += size;
        this.subtract(p, size);
      } catch (e) { failed.push({path: p, error: e.message}); }
    }
    if (done.length) this.store.log({kind: 'trash', key: 'activity.trashedItems', vars: {count: done.length}, bytes, count: done.length});
    if (done.length && this.summary) {
      const gone = done.map(p => path.resolve(p).toLowerCase());
      const inside = f => gone.some(g => { const p = path.resolve(f).toLowerCase(); return p === g || p.startsWith(g + path.sep); });
      this.summary = {...this.summary, size: this.analysis.tree.s, top: this.summary.top.filter(f => !inside(f.path))};
      this.persist();
    }
    return {done, failed, bytes};
  }

  subtract(p, size) {
    if (!this.analysis) return;
    const parts = [];
    let cur = path.resolve(p);
    const root = this.analysis.root.replace(/[\\/]+$/, '');
    while (cur.length > root.length && path.dirname(cur) !== cur) { parts.unshift(cur); cur = path.dirname(cur); }
    let node = this.analysis.tree;
    node.s = Math.max(0, node.s - size);
    for (const full of parts) {
      const name = path.basename(full);
      const child = node.c?.find(c => c.n.toLowerCase() === name.toLowerCase());
      if (!child) break;
      if (full.toLowerCase() === path.resolve(p).toLowerCase()) { node.c = node.c.filter(c => c !== child); break; }
      child.s = Math.max(0, child.s - size); node = child;
    }
  }
}

// Windows only: what is in the Installer folder may be moved only if nothing needs it (see smart.cjs).
const INSTALLER_DIR = path.join(process.env.SystemRoot || 'C:\\Windows', 'Installer');
// The Windows Search index is open all the time: it is rebuilt through Windows, never moved by hand.
const SEARCH_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Search', 'Data').toLowerCase();
const inSearchIndex = p => process.platform === 'win32' && (path.resolve(p).toLowerCase() + path.sep).startsWith(SEARCH_DIR + path.sep);
async function installerGuard() {
  if (process.platform !== 'win32') return null;
  const smart = require('./smart.cjs');
  const dir = INSTALLER_DIR;
  const procs = await require('./cleaner.cjs').runningProcesses();
  const memo = {};
  return p => smart.installerGuard(p, {dir, procs, memo});
}

function checkRoot(root) {
  if (typeof root !== 'string') throw new Error(t('disk.chooseFolderOrDrive'));
  if (/^[a-z]:$/i.test(root)) root += '\\';
  if (!path.isAbsolute(root)) throw new Error(t('disk.chooseFolderOrDrive'));
  if (!fs.existsSync(root)) throw new Error(t('disk.locationMissing'));
  return path.resolve(root);
}

module.exports = {Disk};
