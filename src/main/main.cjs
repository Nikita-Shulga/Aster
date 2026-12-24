'use strict';
const {app, BrowserWindow, ipcMain, dialog, shell, nativeImage, nativeTheme, session, Menu, screen} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const {powershell} = require('./ps.cjs');
const {Store} = require('./store.cjs');
const {Cleaner} = require('./cleaner.cjs');
const {Disk} = require('./disk.cjs');
const {Updater} = require('./updater.cjs');
const {ScanCache, pruneDuplicates} = require('./scans.cjs');
const {Schedule, runAutoClean} = require('./schedule.cjs');
const {TaskProgress} = require('./progress.cjs');
const {windowBounds, MIN} = require('./window-state.cjs');
const i18n = require('./i18n.cjs');
const {t, tdLabel, tError} = i18n;

// Platform layer: the same API on Windows and macOS, implemented natively for each.
const isMac = process.platform === 'darwin';
const P = isMac ? {
  system: require('./mac/system.cjs'),
  Registry: require('./mac/leftovers.cjs').MacLeftovers,
  Programs: require('./mac/programs.cjs').MacPrograms,
  Startup: require('./mac/startup.cjs').MacStartup,
  Updates: require('./mac/updates.cjs').MacUpdates,
  Tools: require('./mac/tools.cjs').MacTools,
  identify: require('./mac/identify.cjs').identify,
  Tweaks: require('./mac/tweaks.cjs').MacTweaks,
  Display: require('./mac/display.cjs').MacDisplay,
  Search: require('./mac/search.cjs').MacSearch,
  health: require('./mac/health.cjs'),
  Repair: require('./mac/repair.cjs').MacRepair
} : {
  system: require('./system.cjs'),
  Registry: require('./registry.cjs').Registry,
  Programs: require('./programs.cjs').Programs,
  Startup: require('./startup.cjs').Startup,
  Updates: require('./updates.cjs').Updates,
  Tools: require('./tools.cjs').Tools,
  identify: require('./identify.cjs').identify,
  Tweaks: require('./tweaks.cjs').Tweaks,
  Display: require('./display.cjs').Display,
  Search: require('./search.cjs').Search,
  health: require('./health.cjs'),
  Repair: require('./repair.cjs').Repair
};
const {system, identify} = P;
const FDA_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';

const RENDERER = path.join(__dirname, '..', 'renderer', 'index.html');
const relaunched = process.argv.includes('--aster-relaunch');
const autoClean = process.argv.includes('--auto-clean');
let win = null;

app.setAppUserModelId('com.nikitashulga.aster');

function acquireLock(attempt = 0) {
  if (app.requestSingleInstanceLock()) return Promise.resolve(true);
  // After "Restart as administrator" the previous instance may still be closing.
  if (relaunched && attempt < 20) return new Promise(r => setTimeout(r, 250)).then(() => acquireLock(attempt + 1));
  return Promise.resolve(false);
}

const iconCache = new Map();
let genericIcon;
// Windows returns a blank "document" icon for files without their own icon; treat that as no icon.
async function blankIcon() {
  if (genericIcon !== undefined) return genericIcon;
  try {
    const probe = path.join(app.getPath('temp'), 'aster-icon-probe.asterunknown');
    fs.writeFileSync(probe, '');
    genericIcon = (await app.getFileIcon(probe, {size: 'large'})).toDataURL();
    fs.rmSync(probe, {force: true});
  } catch { genericIcon = null; }
  return genericIcon;
}
// macOS: read the bundle's own .icns and convert it with sips (avoids app.getFileIcon on bundles).
async function macIcon(file) {
  const sh = require('./mac/sh.cjs');
  const bundle = (/^(.*?\.app)(\/|$)/.exec(file) || [])[1];
  if (!bundle) return null;
  const info = await sh.plist(path.join(bundle, 'Contents', 'Info.plist')).catch(() => ({}));
  let name = info.CFBundleIconFile || 'AppIcon';
  if (!/\.icns$/i.test(name)) name += '.icns';
  const icns = path.join(bundle, 'Contents', 'Resources', name);
  if (!fs.existsSync(icns)) return null;
  const out = path.join(app.getPath('temp'), `aster-icon-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
  try {
    await sh.sh('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '64', icns, '--out', out], {timeout: 10000});
    const img = nativeImage.createFromPath(out);
    return img.isEmpty() ? null : img.toDataURL();
  } finally { fs.rmSync(out, {force: true}); }
}

async function getIcon(file) {
  const key = file.toLowerCase();
  if (iconCache.has(key)) return iconCache.get(key);
  let url = null;
  if (isMac) {
    try { url = await macIcon(file); } catch {}
    iconCache.set(key, url);
    return url;
  }
  try {
    if (/\.(png|jpg|jpeg|ico)$/i.test(file)) {
      const img = nativeImage.createFromPath(file);
      url = img.isEmpty() ? null : img.resize({width: 64, height: 64, quality: 'best'}).toDataURL();
    } else {
      const img = await app.getFileIcon(file, {size: 'large'});
      url = img.isEmpty() ? null : img.toDataURL();
      if (url && url === await blankIcon()) url = null;
    }
  } catch {}
  iconCache.set(key, url);
  return url;
}

const trash = p => shell.trashItem(path.resolve(p));

const taskProgress = new TaskProgress(() => win);
function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send('aster:event', {channel, ...payload});
  taskProgress.event(channel, payload || {});
}

function overlayColors(theme) {
  const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors);
  return dark ? {color: '#121215', symbolColor: '#e8e8ed', height: 44} : {color: '#f7f7f9', symbolColor: '#1d1d22', height: 44};
}

// macOS needs an application menu for Quit, Copy/Paste and window shortcuts. Electron names the standard items in
// English, so they are listed with our own labels, in the interface language.
function appMenu() {
  if (!isMac) return null;
  const name = app.name, sep = {type: 'separator'};
  const item = (role, key, vars) => ({role, label: t(key, vars)});
  const go = (key, accelerator, payload) => ({label: t(key), accelerator, click: () => { if (win) { win.show(); send('command', payload); } }});
  return Menu.buildFromTemplate([
    {label: name, submenu: [item('about', 'menu.about', {name}), go('menu.checkUpdates', undefined, {page: 'settings', run: 'checkUpdate'}), sep, go('menu.settings', 'Cmd+,', {page: 'settings'}), sep, item('services', 'menu.services'), sep, item('hide', 'menu.hide', {name}), item('hideOthers', 'menu.hideOthers'), item('unhide', 'menu.showAll'), sep, item('quit', 'menu.quit', {name})]},
    {label: t('menu.edit'), submenu: [item('undo', 'menu.undo'), item('redo', 'menu.redo'), sep, item('cut', 'menu.cut'), item('copy', 'menu.copy'), item('paste', 'menu.paste'), item('pasteAndMatchStyle', 'menu.pasteAndMatchStyle'), item('delete', 'menu.delete'), item('selectAll', 'menu.selectAll')]},
    {label: t('menu.view'), submenu: [go('menu.search', 'Cmd+K', {palette: true}), sep, item('resetZoom', 'menu.resetZoom'), item('zoomIn', 'menu.zoomIn'), item('zoomOut', 'menu.zoomOut'), sep, item('togglefullscreen', 'menu.fullScreen')]},
    {role: 'windowMenu', label: t('menu.window'), submenu: [item('minimize', 'menu.minimize'), item('zoom', 'menu.zoom'), sep, item('front', 'menu.front')]}
  ]);
}

// Cleaner location names in the interface language. "key" keeps the English name so a saved analysis can be
// renamed when the language changes (older saves have only the English label).
const relabel = analysis => ({...analysis, results: (analysis?.results || []).map(r => ({...r, locations: (r.locations || []).map(l => ({...l, key: l.key ?? l.label, label: tdLabel(l.key ?? l.label)}))}))});

// Scheduled cleaning: no window, no single-instance lock (if Aster is open, the run is skipped so it never cleans
// behind your back while you look at results). Cleans, logs to History, optionally notifies, quits.
// If you open Aster while it runs, it stops cleaning and opens the normal window instead.
async function autoCleanMain() {
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  const started = Date.now();
  let cleaner = null, opened = false;
  const open = () => { opened = true; cleaner?.cancel(); };
  app.on('second-instance', (_e, argv) => { if (!argv.includes('--auto-clean')) open(); });
  // macOS: a click on the app. The first moments are ignored, so the scheduled start itself can never count as one.
  app.on('activate', () => { if (Date.now() - started > 3000) open(); });
  app.dock?.hide(); // nothing to show: no icon jumping in the Dock
  await app.whenReady();
  const store = new Store(app.getPath('userData'));
  i18n.setLanguage(store.getSettings().language);
  cleaner = new Cleaner({getSettings: () => store.getSettings(), getDrives: async () => (await system.info()).drives, trash});
  try {
    const info = await system.info().catch(() => ({}));
    const fda = isMac ? require('./mac/sh.cjs').hasFullDiskAccess() : true;
    const r = opened ? null : await runAutoClean({store, cleaner, admin: !!info.admin, fda});
    const {Notification} = require('electron');
    if (!opened && r && r.freed > 0 && store.getSettings().autoClean?.notify !== false && Notification.isSupported()) {
      const bytes = n => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toLocaleString(i18n.locale(), {maximumFractionDigits: i ? 1 : 0})} ${i18n.getLanguage() === 'ru' ? ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'][i] : u[i]}`; };
      const n = new Notification({title: 'Aster', body: t('autoClean.notify', {size: bytes(r.freed)}), silent: true});
      n.show();
      await new Promise(res => setTimeout(res, 4000));
    }
  } finally {
    if (opened) app.relaunch({args: process.argv.slice(1).filter(a => a !== '--auto-clean'), ...(process.env.PORTABLE_EXECUTABLE_FILE ? {execPath: process.env.PORTABLE_EXECUTABLE_FILE} : {})});
    app.quit();
  }
}

async function main() {
  if (!(await acquireLock())) { app.quit(); return; }
  // A scheduled cleaning that starts while Aster is open is skipped, without bringing the window to the front.
  app.on('second-instance', (_e, argv) => { if (win && !argv.includes('--auto-clean')) { if (win.isMinimized()) win.restore(); win.focus(); } });
  await app.whenReady();
  const store = new Store(app.getPath('userData'));
  i18n.setLanguage(store.getSettings().language);
  Menu.setApplicationMenu(appMenu());
  let sysInfo = null;
  const getDrives = async () => (sysInfo || (sysInfo = await system.info())).drives;
  const cleaner = new Cleaner({getSettings: () => store.getSettings(), getDrives, trash});
  const registry = new P.Registry({store, trash});
  const programs = new P.Programs({store, getIcon, trash});
  const startup = new P.Startup({store, getIcon, trash});
  const updates = new P.Updates({store});
  const scans = new ScanCache(app.getPath('userData'));
  const disk = new Disk({store, trash, cache: scans});
  const tools = new P.Tools({store, shell});
  const tweaks = new P.Tweaks({store, buildNumber: async () => (sysInfo || (sysInfo = await system.info())).build || 0});
  const display = new P.Display({store});
  const search = new P.Search({store, getIcon, getDrives, trash});
  const repair = new P.Repair({store, send: p => send('repair', p)});
  const schedule = new Schedule({app, store});
  const updater = new Updater({app, shell, store, onProgress: p => send('appUpdate', p)});
  setTimeout(() => schedule.refresh().catch(() => {}), 8000); // the app may have moved, or updated under a new file name
  setTimeout(() => updater.cleanup(), 60000); // after an update, give the installer time to exit first

  const pick = async (options) => { const r = await dialog.showOpenDialog(win, options); return r.canceled ? null : r.filePaths; };

  const api = {
    'app.info': () => ({version: app.getVersion(), name: app.getName(), electron: process.versions.electron, dataPath: app.getPath('userData')}),
    'system.info': async a => (sysInfo = await system.info({refresh: !!a?.refresh})),
    'system.live': () => system.live(),
    'system.home': () => require('node:os').homedir(),
    'health.disks': () => P.health.disks(),
    'system.openFullDiskAccess': async () => { if (isMac) await shell.openExternal(FDA_URL); return {ok: true}; },
    'system.relaunchAdmin': async () => {
      if (isMac) { await shell.openExternal(FDA_URL); return {ok: true}; }
      const args = app.isPackaged ? ['--aster-relaunch'] : [app.getAppPath(), '--aster-relaunch'];
      await powershell('Start-Process -FilePath $in.file -ArgumentList $in.args -Verb RunAs', {input: {file: process.execPath, args: args.map(a => `"${a}"`).join(' ')}, timeout: 60000})
        .catch(e => { throw new Error(/cancel/i.test(e.message) ? t('main.elevationCancelled') : e.message); });
      setTimeout(() => app.quit(), 200);
      return {ok: true};
    },

    'appUpdate.check': () => updater.check(),
    'appUpdate.download': () => updater.download(),
    'appUpdate.cancel': () => updater.cancel(),
    'appUpdate.install': () => updater.install(),

    'settings.get': () => store.getSettings(),
    'settings.update': patch => {
      const s = store.updateSettings(patch);
      if (patch && 'theme' in patch) { nativeTheme.themeSource = s.theme; win?.setTitleBarOverlay?.(overlayColors(s.theme)); }
      if (patch && 'language' in patch && i18n.getLanguage() !== s.language) { i18n.setLanguage(s.language); Menu.setApplicationMenu(appMenu()); }
      return s;
    },
    'settings.pickExclusion': async () => (await pick({title: t('dialog.exclusion'), properties: ['openDirectory']}))?.[0] || null,

    'cleaner.rules': () => cleaner.rules(),
    'cleaner.analyze': a => cleaner.analyze({ids: a.ids, onProgress: p => send('cleaner', p)}),
    'cleaner.relabel': a => relabel(a?.analysis),
    'cleaner.clean': async a => {
      const drives = Array.isArray(a.drives) ? a.drives.filter(d => typeof d === 'string' && d.length < 200 && (isMac || /^([A-Z]:|\\\\.+)$/.test(d))) : null;
      const paths = Array.isArray(a.paths) ? a.paths.filter(p => typeof p === 'string' && path.isAbsolute(p)) : null;
      // A limit that matches nothing cleans nothing; it never widens to "everywhere".
      const r = await cleaner.clean({ids: a.ids, closeApps: !!a.closeApps, drives, paths, onProgress: p => send('cleaner', p)});
      if (r.deleted > 0 || r.freed > 0) store.log({kind: 'clean', key: 'activity.cleaned', vars: {count: r.deleted}, bytes: r.freed, count: r.deleted});
      return r;
    },
    'cleaner.removeFiles': async a => {
      const permanent = a?.permanent === true;
      const r = await cleaner.removeFiles({id: String(a?.id || ''), paths: a?.paths, permanent});
      if (r.done.length) store.log(permanent
        ? {kind: 'clean', key: 'activity.deletedFiles', vars: {count: r.done.length}, bytes: r.freed, count: r.done.length}
        : {kind: 'trash', key: isMac ? 'activity.trashedFilesTrash' : 'activity.trashedFilesBin', vars: {count: r.done.length}, bytes: r.freed, count: r.done.length});
      return r;
    },
    'cleaner.listFiles': a => cleaner.listFiles({id: String(a?.id || ''), path: typeof a?.path === 'string' ? a.path : null}),
    'cleaner.cancel': () => { cleaner.cancel(); return {ok: true}; },

    'registry.categories': () => registry.categories(),
    'registry.scan': a => registry.scan({categories: a?.categories}),
    'registry.fix': a => registry.fix({ids: a.ids}),
    'registry.list': a => registry.list({path: a?.path}),
    'registry.edit': a => registry.edit(a),
    'registry.search': a => registry.search(a),
    'registry.export': async a => {
      const r = await dialog.showSaveDialog(win, {title: t('dialog.exportKey'), defaultPath: `${String(a.path).split('\\').pop() || 'registry'}.reg`, filters: [{name: t('dialog.regFile'), extensions: ['reg']}]});
      if (r.canceled || !r.filePath) return {cancelled: true};
      return registry.exportKey({path: a.path, file: r.filePath});
    },
    'registry.import': async () => {
      const files = await pick({title: t('dialog.importReg'), properties: ['openFile'], filters: [{name: t('dialog.regFile'), extensions: ['reg']}]});
      if (!files) return {cancelled: true};
      return registry.importFile({file: files[0]});
    },

    'programs.list': () => programs.list(),
    'programs.icons': a => programs.icons(a),
    'programs.size': a => programs.folderSize(a),
    'programs.uninstall': a => programs.uninstall(a),
    'programs.removeEntry': a => programs.removeEntry(a),
    'programs.leftovers': a => programs.scanLeftovers(a),
    'programs.removeLeftovers': a => programs.removeLeftovers(a),

    'startup.list': () => startup.list(),
    'startup.icons': a => startup.icons(a),
    'startup.toggle': a => startup.toggle(a),
    'startup.remove': a => startup.remove(a),
    'startup.add': async () => {
      const files = isMac
        ? await pick({title: t('dialog.loginApp'), defaultPath: '/Applications', properties: ['openFile', 'treatPackageAsDirectory'].slice(0, 1), filters: [{name: t('dialog.applications'), extensions: ['app']}]})
        : await pick({title: t('dialog.startupProgram'), properties: ['openFile'], filters: [{name: t('dialog.programs'), extensions: ['exe', 'bat', 'cmd', 'lnk']}]});
      if (!files) return {cancelled: true};
      const file = files[0];
      return startup.add({name: path.basename(file, path.extname(file)), command: `"${file}"`});
    },

    'updates.available': () => updates.available(),
    'updates.check': () => updates.check(),
    'updates.last': () => updates.last(),
    'updates.update': a => updates.update({id: a.id, onLine: line => send('updates', {id: a.id, line})}),

    // Last results of slow scans, kept across restarts. The page saves Cleaner and Duplicates results; the disk tree is saved by Disk.
    'scans.load': async a => {
      const kind = String(a?.kind || '');
      if (kind !== 'cleaner' && kind !== 'duplicates') throw new Error(t('main.unknownScan'));
      const saved = await scans.load(kind);
      if (saved && kind === 'duplicates') saved.data = pruneDuplicates(saved.data);
      if (saved && kind === 'cleaner') saved.data = relabel(saved.data);
      return saved;
    },
    'scans.save': async a => {
      const kind = String(a?.kind || '');
      if (kind !== 'cleaner' && kind !== 'duplicates') throw new Error(t('main.unknownScan'));
      return {ok: await scans.save(kind, a?.data ?? null)};
    },
    'disk.last': () => disk.last(),
    'disk.pickFolder': async () => (await pick({title: t('dialog.analyzeFolder'), properties: ['openDirectory']}))?.[0] || null,
    'disk.analyze': a => disk.analyze({root: a.root, onProgress: p => send('disk', p)}),
    'disk.children': a => disk.children(a),
    'disk.duplicates': a => disk.findDuplicates({roots: a.roots, minSize: a.minSize, onProgress: p => send('duplicates', p)}),
    'disk.identify': async a => {
      if (!programs.items.size) await programs.list().catch(() => {});
      return identify({items: (a.items || []).filter(i => i && typeof i.path === 'string').slice(0, 400), programs: [...programs.items.values()]});
    },
    'disk.cancel': () => disk.cancel(),
    'disk.emptyFolders': a => disk.findEmptyFolders({roots: Array.isArray(a?.roots) ? a.roots : [], onProgress: p => send('empty', p)}),
    'disk.trashEmpty': a => disk.trashEmptyFolders({paths: a?.paths}),
    'disk.trash': a => disk.trashPaths({paths: (a.paths || []).filter(p => typeof p === 'string' && path.isAbsolute(p) && path.parse(p).root !== path.resolve(p))}),

    'tweaks.list': a => tweaks.list({groups: Array.isArray(a?.groups) ? a.groups : []}),
    'tweaks.set': a => tweaks.set(a),
    'power.get': () => tweaks.power(),
    'power.set': a => tweaks.setPower(a),
    'power.addHigh': () => tweaks.addHighPerformance(),
    'processes.list': () => tweaks.processes(),
    'processes.end': a => tweaks.endProcess(a),
    'explorer.restart': () => tweaks.restartExplorer(),
    'display.list': () => display.list(),
    'display.set': a => display.set(a),
    'tools.catalog': () => tools.catalog(),
    'tools.run': a => tools.run(a),
    'tools.launch': a => tools.launch(a),
    'tools.flushDns': () => tools.flushDns(),
    'tools.restorePoint': a => tools.restorePoint(a),
    'schedule.get': () => schedule.get(),
    'schedule.set': a => schedule.set({enabled: a?.enabled === true, frequency: String(a?.frequency || ''), notify: a?.notify !== false}),
    'repair.run': a => repair.run({id: String(a?.id || ''), drive: typeof a?.drive === 'string' ? a.drive : null}),
    'repair.status': () => repair.status(),
    'search.check': () => search.check(),
    'search.addApps': a => search.addApps({ids: Array.isArray(a?.ids) ? a.ids.filter(x => typeof x === 'string').slice(0, 200) : []}),
    'search.removeAdded': () => search.removeAdded(),
    'search.fix': a => search.fix({id: String(a?.id || '')}),

    'activity.list': () => store.getActivity(),
    'activity.stats': () => store.stats(),
    'backups.restore': a => store.restoreBackup(a.name),
    'backups.openFolder': () => shell.openPath(store.backupDir),
    'app.openData': () => shell.openPath(app.getPath('userData')),

    'shell.reveal': a => { if (typeof a?.path === 'string' && path.isAbsolute(a.path)) shell.showItemInFolder(a.path); return {ok: true}; },
    'shell.openUrl': a => { if (/^https?:\/\//i.test(a?.url || '')) shell.openExternal(a.url); return {ok: true}; }
  };

  ipcMain.handle('aster:invoke', async (event, method, args) => {
    if (!win || event.sender !== win.webContents || !event.senderFrame?.url?.startsWith('file:')) throw new Error('Unauthorized');
    const fn = api[method];
    if (!fn) throw new Error(`Unknown method ${method}`);
    if (process.env.ASTER_SELFTEST) console.log('[api]', method);
    try { return await taskProgress.track(method, () => fn(args || {})); }
    catch (e) { throw new Error(tError(e?.message) || t('error.failed')); }
  });

  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({cancel: !/^(file|devtools|data):/i.test(d.url)}));

  nativeTheme.themeSource = store.getSettings().theme;
  const theme = store.getSettings().theme;
  const last = store.getSettings().windowState;
  win = new BrowserWindow({
    ...windowBounds(last, [screen.getPrimaryDisplay(), ...screen.getAllDisplays()]), minWidth: MIN.width, minHeight: MIN.height, show: false,
    title: 'Aster',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121215' : '#f7f7f9',
    ...(isMac ? {titleBarStyle: 'hiddenInset', trafficLightPosition: {x: 18, y: 18}} : {titleBarStyle: 'hidden', titleBarOverlay: overlayColors(theme)}),
    webPreferences: {preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, devTools: !app.isPackaged}
  });
  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => { if (last?.maximized) win.maximize(); win.show(); });
  win.on('close', () => { try { store.updateSettings({windowState: {...win.getNormalBounds(), maximized: win.isMaximized()}}); } catch {} });
  nativeTheme.on('updated', () => win?.setTitleBarOverlay?.(overlayColors(store.getSettings().theme)));
  win.on('closed', () => { win = null; disk.cancel(); cleaner.cancel(); });
  await win.loadFile(RENDERER);
  if (!app.isPackaged && process.env.ASTER_SELFTEST) require('../../scripts/selftest.cjs')(win, process.env.ASTER_SELFTEST).finally(() => app.quit());
}

if (autoClean) autoCleanMain().catch(() => app.quit());
else main().catch(e => { dialog.showErrorBox(t('main.couldNotStart'), String(e?.stack || e)); app.quit(); });
app.on('window-all-closed', () => { if (!autoClean) app.quit(); });
app.on('activate', () => { if (win) win.show(); });
