'use strict';
// macOS startup items: login items (System Events), launch agents (per user and all users)
// and launch daemons. Agents are switched with launchctl enable/disable — the same override
// macOS uses when you toggle items in System Settings → Login Items.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {sh, osa, sudo, q, asString, plist, mapLimit, LIB, uid, volumeOf} = require('./sh.cjs');
const {appIndex, codeSign, bundleName, present} = require('./apps.cjs');
const {clean, compact, humanize, idName, appBrands, appForId, publisherFromId, known} = require('./names.cjs');
const {td} = require('../i18n.cjs');

const DIRS = [
  {dir: path.join(LIB, 'LaunchAgents'), type: 'agent', scope: 'user', source: 'Launch agent · Only me'},
  {dir: '/Library/LaunchAgents', type: 'agent', scope: 'machine', source: 'Launch agent · All users'},
  {dir: '/Library/LaunchDaemons', type: 'daemon', scope: 'machine', source: 'Background service (daemon)'}
];

async function disabledMap(domain) {
  try {
    const out = await sh('/bin/launchctl', ['print-disabled', domain], {timeout: 10000});
    const map = new Map();
    for (const m of out.matchAll(/"([^"]+)"\s*=>\s*(disabled|enabled|true|false)/g)) map.set(m[1], m[2] === 'disabled' || m[2] === 'true');
    return map;
  } catch { return new Map(); }
}

// The .app bundles a path is inside, outermost first:
// ".../zoom.us.app/Contents/Library/LaunchAgents/ZoomUpdater.app/Contents/MacOS/ZoomUpdater" → [zoom.us.app, ZoomUpdater.app]
function bundlesIn(p) {
  const out = [];
  if (typeof p !== 'string') return out;
  for (const m of p.matchAll(/\.app(?=\/|$)/g)) out.push(p.slice(0, m.index + 4));
  return out;
}

// The app an "open" command starts: open /Applications/X.app, open -a "Name", open -b bundle.id.
function openTarget(file, args, index) {
  if (!file || !/(^|\/)open$/.test(file)) return null;
  const a = args.slice(1).filter(x => typeof x === 'string');
  const direct = a.find(x => /\.app\/?$/.test(x));
  if (direct) return direct.replace(/\/$/, '');
  const after = flag => { const i = a.indexOf(flag); return i >= 0 ? a[i + 1] : null; };
  const b = after('-b');
  if (b) return index.find(x => x.bundleId === b)?.path || null;
  const n = after('-a');
  if (n) return n.startsWith('/') ? n : index.find(x => x.name === n || path.basename(x.path, '.app') === n)?.path || `/Applications/${n.replace(/\.app$/, '')}.app`;
  return null;
}

// When launchd starts the item; the page words it in the interface language.
function schedule(p) {
  const keep = p.KeepAlive;
  return {
    load: p.RunAtLoad === true || p.RunAtLoad === 'true',
    always: keep === true || keep === 'true' || (!!keep && typeof keep === 'object' && ('SuccessfulExit' in keep || 'Crashed' in keep)),
    every: Number(p.StartInterval) > 0 ? Number(p.StartInterval) : null,
    calendar: !!p.StartCalendarInterval,
    watch: !!((Array.isArray(p.WatchPaths) && p.WatchPaths.length) || (Array.isArray(p.QueueDirectories) && p.QueueDirectories.length))
  };
}

// "ZoomUpdater" → "Zoom Updater"; names with spaces or capitals in a row ("zoom.us", "AmneziaVPN") stay as they are.
const tidy = (n, brands) => /^[A-Za-z][a-z0-9]+([A-Z][a-z0-9]+)+$/.test(n) ? humanize(n, brands) : n;

// The installed app an item belongs to: the app macOS associates it with, the app it is inside or mentions,
// the app named by its Application Support folder, or the only app from the same vendor.
function ownerOf(r, index) {
  if (r.assocApp) return r.assocApp;
  const viaId = r.label ? appForId(r.label, index)?.app : null;
  if (viaId) return viaId;
  const mentioned = [r.file, ...(r.args || []), ...(r.watch || [])].filter(x => typeof x === 'string').flatMap(bundlesIn);
  for (const b of mentioned) { const hit = index.find(a => a.path === b); if (hit) return hit; }
  const support = /\/Library\/Application Support\/([^/]+)\//.exec(r.file || '');
  if (support) { const hit = index.find(a => !/^com\.apple\./.test(a.bundleId || '') && compact(a.name) === compact(support[1])); if (hit) return hit; }
  // A program inside its own app that isn't in Applications ("Microsoft AutoUpdate.app" in Application Support) belongs to that app.
  const own = bundlesIn(r.file)[0];
  if (own) return {path: own, name: clean(path.basename(own, '.app'))};
  // com.windscribe.helper.macos next to com.windscribe.gui.macos (Windscribe): the only app of that vendor, named after it.
  const parts = (r.label || '').toLowerCase().split('.');
  if (parts.length > 2 && parts[1].length > 2) {
    const same = index.filter(a => !/^com\.apple\./.test(a.bundleId || '') && (a.bundleId || '').toLowerCase().startsWith(parts.slice(0, 2).join('.') + '.'));
    if (same.length === 1 && (compact(same[0].name).includes(parts[1]) || parts[1].includes(compact(same[0].name)))) return same[0];
  }
  return null;
}

class MacStartup {
  constructor({store, getIcon, trash}) { this.store = store; this.getIcon = getIcon; this.trash = trash; this.items = new Map(); }

  async loginItems() {
    // Asking System Events may show a one-time macOS permission prompt (Automation).
    const script = 'set out to ""\ntell application "System Events"\nrepeat with li in login items\nset out to out & (name of li) & tab & (path of li) & tab & (hidden of li) & linefeed\nend repeat\nend tell\nreturn out';
    try {
      const out = await osa(script, {timeout: 20000});
      return out.split('\n').filter(Boolean).map(l => { const [name, p] = l.split('\t'); return {name, path: p}; });
    } catch { return null; }
  }

  async list() {
    const [userDisabled, sysDisabled, index] = await Promise.all([disabledMap(`gui/${uid()}`), disabledMap('system'), appIndex().catch(() => [])]);
    const brands = appBrands(index);
    const raw = [];
    for (const d of DIRS) {
      let names = []; try { names = (await fsp.readdir(d.dir)).filter(n => n.endsWith('.plist')); } catch {}
      const parsed = await mapLimit(names, 8, n => plist(path.join(d.dir, n)));
      names.forEach((n, i) => {
        const p = parsed[i] || {};
        const label = p.Label || n.replace(/\.plist$/, '');
        if (/^com\.apple\./.test(label)) return;
        const args = Array.isArray(p.ProgramArguments) ? p.ProgramArguments.filter(a => typeof a === 'string') : [];
        const assoc = [].concat(p.AssociatedBundleIdentifiers || []).filter(x => typeof x === 'string');
        const assocApp = assoc.map(id => index.find(a => a.bundleId === id)).find(Boolean) || null;
        let program = p.Program || args[0] || null;
        if (!program && p.BundleProgram && assocApp) program = path.join(assocApp.path, p.BundleProgram);
        const opens = openTarget(program, args, index);
        const overrides = d.type === 'daemon' ? sysDisabled : userDisabled;
        const disabled = overrides.has(label) ? overrides.get(label) : p.Disabled === true || p.Disabled === 'true';
        // An empty definition starts nothing. Google and Dropbox leave such files to switch off their old updaters.
        const empty = !program;
        raw.push({type: d.type, label, command: [program, ...args.slice(p.Program ? 0 : 1)].filter(Boolean).join(' '), file: opens || program, opens, args, assocApp,
          watch: [].concat(p.WatchPaths || []), location: path.join(d.dir, n), scope: d.scope, source: d.source, empty,
          enabled: !disabled && !empty, canToggle: !empty, runAtLoad: p.RunAtLoad === true || p.RunAtLoad === 'true', keepAlive: !!p.KeepAlive, when: schedule(p)});
      });
    }
    const logins = await this.loginItems();
    for (const li of logins || []) raw.push({type: 'login', name: clean(li.name), command: li.path, file: li.path, location: li.path, scope: 'user', source: 'Login item', enabled: true, canToggle: false, when: {load: true}});
    this.items.clear();
    const items = await mapLimit(raw, 6, async r => {
      const id = crypto.createHash('sha1').update([r.type, r.location, r.label || r.name].join('|')).digest('hex').slice(0, 16);
      const exists = present(r.file);
      const bundles = bundlesIn(r.file);
      const owner = r.type === 'login' ? null : ownerOf(r, index);
      const fact = known(r.label);
      let name = r.name;
      if (!name && fact) name = fact.name;
      if (!name && r.opens) name = index.find(a => a.path === r.opens)?.name || clean(path.basename(r.opens, '.app'));
      if (!name && bundles.length && exists) {
        const inner = bundles[bundles.length - 1];
        const info = await plist(path.join(inner, 'Contents', 'Info.plist')).catch(() => null);
        const exe = path.basename(r.file);
        // A second program inside an app ("AmneziaVPN.app/Contents/MacOS/AmneziaVPN-service") is named after itself.
        name = r.file.startsWith(inner + '/Contents/MacOS/') && info?.CFBundleExecutable && exe !== info.CFBundleExecutable ? humanize(exe, brands) : tidy(bundleName(info, inner), brands);
      }
      if (!name) name = idName(r.label, brands) || r.label;
      const signer = exists ? await codeSign(r.opens || (bundles.length ? bundles[bundles.length - 1] : r.file)).catch(() => null) : null;
      const publisher = signer?.name || (signer?.kind === 'appstore' ? publisherFromId(owner?.bundleId || r.label, owner?.name) : null);
      const belongsTo = owner && compact(owner.name) !== compact(name) ? owner.name : null;
      const item = {id, ...r, name, exists, publisher, verified: ['developer', 'appstore', 'apple'].includes(signer?.kind), belongsTo, what: fact?.what || null,
        drive: volumeOf(r.file), admin: r.type === 'daemon', iconFile: r.opens || owner?.path || bundles[0] || r.file};
      delete item.assocApp; delete item.args; delete item.watch;
      this.items.set(id, item);
      return item;
    });
    // "source" and "what" stay English in the cached items and are shown in the interface language.
    return {items: items.filter(Boolean).map(i => ({...i, source: td(i.source), what: i.what ? td(i.what) : null})), loginItemsUnavailable: logins === null};
  }

  async icons({ids}) {
    const out = {};
    await Promise.all((ids || []).slice(0, 200).map(async id => { const it = this.items.get(id); if (it?.iconFile && fs.existsSync(it.iconFile)) out[id] = await this.getIcon(it.iconFile).catch(() => null); }));
    return out;
  }

  async toggle({id, enabled}) {
    const it = this.items.get(id);
    if (!it || !it.canToggle) throw new Error('This item can’t be switched; remove it instead.');
    if (!/^[\w.@-]{1,200}$/.test(it.label)) throw new Error('Unsupported item label.');
    if (it.type === 'daemon') {
      await sudo(enabled ? `/bin/launchctl enable system/${it.label} && /bin/launchctl bootstrap system ${q(it.location)} 2>/dev/null; true` : `/bin/launchctl disable system/${it.label}; /bin/launchctl bootout system/${it.label} 2>/dev/null; true`);
    } else {
      const domain = `gui/${uid()}`;
      await sh('/bin/launchctl', [enabled ? 'enable' : 'disable', `${domain}/${it.label}`]);
      if (enabled) await sh('/bin/launchctl', ['bootstrap', domain, it.location]).catch(() => {});
      else await sh('/bin/launchctl', ['bootout', `${domain}/${it.label}`]).catch(() => {});
    }
    it.enabled = !!enabled;
    this.store.log({kind: 'startup', key: enabled ? 'activity.startupEnabled' : 'activity.startupDisabled', vars: {name: it.name}});
    return {ok: true};
  }

  async remove({id}) {
    const it = this.items.get(id);
    if (!it) throw new Error('Refresh the list and try again.');
    if (it.type === 'login') {
      await osa(`tell application "System Events" to delete login item ${asString(it.name)}`, {timeout: 20000});
    } else {
      if (it.type === 'agent' && it.scope === 'user') await sh('/bin/launchctl', ['bootout', `gui/${uid()}/${it.label}`]).catch(() => {});
      try { await this.trash(it.location); }
      catch { await osa(`tell application "Finder" to delete POSIX file ${asString(it.location)}`, {timeout: 120000}); }
    }
    this.items.delete(id);
    this.store.log({kind: 'startup', key: 'activity.startupRemoved', vars: {name: it.name}});
    return {ok: true, backup: null};
  }

  async add({command}) {
    const appPath = String(command || '').replace(/^"|"$/g, '');
    if (!appPath.startsWith('/')) throw new Error('Choose an app.');
    await osa(`tell application "System Events" to make login item at end with properties {path:${asString(appPath)}, hidden:false}`, {timeout: 20000});
    this.store.log({kind: 'startup', key: 'activity.loginItemAdded', vars: {name: path.basename(appPath, '.app')}});
    return {ok: true};
  }

  fileOf(id) { const it = this.items.get(id); return it?.type === 'login' ? it.file : it?.location; }
}

module.exports = {MacStartup};
