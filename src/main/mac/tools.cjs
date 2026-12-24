'use strict';
const {sh, sudo, osa} = require('./sh.cjs');
const {t, td} = require('../i18n.cjs');

const APPS = {activity: 'Activity Monitor', diskutil: 'Disk Utility', console: 'Console', sysinfo: 'System Information', terminal: 'Terminal', keychain: 'Keychain Access', timemachine: 'Time Machine', script: 'Script Editor'};
const SETTINGS = {
  storage: 'x-apple.systempreferences:com.apple.settings.Storage', update: 'x-apple.systempreferences:com.apple.Software-Update-Settings.extension',
  loginitems: 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension', privacy: 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension',
  displays: 'x-apple.systempreferences:com.apple.Displays-Settings.extension', battery: 'x-apple.systempreferences:com.apple.Battery-Settings.extension',
  network: 'x-apple.systempreferences:com.apple.Network-Settings.extension', fda: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
};

const CATALOG = {
  actions: [
    {id: 'snapshot', icon: 'restore', tone: 'blue', title: 'Create a Time Machine snapshot', text: 'Saves a local snapshot of your Mac you can restore from if a change goes wrong.'},
    {id: 'thin', icon: 'drive', tone: 'green', title: 'Free space used by local snapshots', text: 'Removes Time Machine local snapshots, which can hold many gigabytes of “purgeable” space.'},
    {id: 'purge', icon: 'gauge', tone: 'blue', title: 'Free up memory', text: 'Clears inactive memory and disk caches so a sluggish Mac gets room back for apps. Asks for your password.', admin: true},
    {id: 'dns', icon: 'network', tone: 'green', title: 'Flush DNS cache', text: 'Fixes sites that fail to load after network or DNS changes. Asks for your password.', admin: true},
    {id: 'lsreset', icon: 'apps', tone: '', title: 'Fix duplicate “Open With” entries', text: 'Rebuilds the Launch Services database that lists which apps open which files.'},
    {id: 'bin', icon: 'trash', tone: 'amber', title: 'Empty the Trash', text: 'Permanently deletes everything in the Trash.'}
  ],
  launchers: [['activity', 'Activity Monitor', 'gauge'], ['diskutil', 'Disk Utility', 'drive'], ['console', 'Console', 'list'], ['sysinfo', 'System Information', 'info'], ['terminal', 'Terminal', 'terminal'], ['keychain', 'Keychain Access', 'key'], ['timemachine', 'Time Machine', 'restore']],
  settings: [['storage', 'Storage', 'pie'], ['update', 'Software Update', 'refresh'], ['loginitems', 'Login Items', 'power'], ['privacy', 'Privacy & Security', 'lock'], ['displays', 'Displays', 'monitor'], ['battery', 'Battery', 'battery'], ['network', 'Network', 'network']],
  binRule: 'macos.trash'
};

const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
// Newer macOS versions dropped lsregister's -kill and -domain. There the database is tidied (-gc removes entries of apps
// that are gone, which is what shows up twice in "Open With") and the apps are registered again.
const lsArgs = help => /^\s*-kill\b/m.test(help)
  ? ['-kill', '-r', '-domain', 'local', '-domain', 'system', '-domain', 'user']
  : ['-gc', '-r', '-f', '-apps', 'system,local,user'];
const countSnapshots = async () => (await sh('/usr/bin/tmutil', ['listlocalsnapshots', '/']).catch(() => '')).split('\n').filter(l => /^com\.apple\.TimeMachine\./.test(l.trim())).length;

class MacTools {
  constructor({store, shell}) { this.store = store; this.shell = shell; }
  // Titles and texts are written in English above and shown in the interface language.
  catalog() {
    return {...CATALOG, actions: CATALOG.actions.map(a => ({...a, title: td(a.title), text: td(a.text)})),
      launchers: CATALOG.launchers.map(([id, name, icon]) => [id, td(name), icon]), settings: CATALOG.settings.map(([id, name, icon]) => [id, td(name), icon])};
  }
  async launch({id}) {
    if (SETTINGS[id]) { await this.shell.openExternal(SETTINGS[id]); return {ok: true}; }
    if (!APPS[id]) throw new Error('Unknown tool');
    await sh('/usr/bin/open', ['-a', APPS[id]]);
    return {ok: true};
  }
  async run({id}) {
    switch (id) {
      case 'snapshot': await sh('/usr/bin/tmutil', ['localsnapshot'], {timeout: 120000}); this.store.log({kind: 'tool', key: 'activity.snapshot'}); return {ok: true, message: td('Snapshot created')};
      case 'thin': {
        const before = await countSnapshots();
        if (!before) return {ok: true, message: td('No local snapshots were found')};
        await sh('/usr/bin/tmutil', ['thinlocalsnapshots', '/', '999999999999', '4'], {timeout: 300000});
        // macOS decides which snapshots can go; report what really happened.
        const removed = Math.max(0, before - await countSnapshots());
        if (!removed) return {ok: true, message: td('macOS kept the snapshots: they are in use or still needed')};
        this.store.log({kind: 'tool', key: 'activity.snapshotsRemoved'});
        return {ok: true, message: t('mac.snapshotsRemoved', {count: removed})};
      }
      case 'dns': await sudo('/usr/bin/dscacheutil -flushcache; /usr/bin/killall -HUP mDNSResponder'); this.store.log({kind: 'tool', key: 'activity.dnsFlushed'}); return {ok: true, message: td('DNS cache flushed')};
      case 'reindex': await sudo('/usr/bin/mdutil -E /'); this.store.log({kind: 'tool', key: 'activity.spotlight'}); return {ok: true, message: td('Spotlight is re-indexing in the background')};
      case 'purge': await sudo('/usr/sbin/purge', {timeout: 120000}); this.store.log({kind: 'tool', key: 'activity.purge'}); return {ok: true, message: td('Inactive memory freed')};
      // Finder can empty the Trash without Full Disk Access (macOS asks once to allow Aster to control Finder).
      case 'bin':
        await osa('tell application "Finder" to empty trash', {timeout: 600000}).catch(e => { throw new Error(/-1743|not authori[sz]ed/i.test(e.message) ? 'Allow Aster to control Finder in System Settings → Privacy & Security → Automation.' : e.message); });
        this.store.log({kind: 'clean', key: 'activity.trashEmptied'}); return {ok: true, message: td('Trash emptied')};
      case 'lsreset':
        // The help text goes to stderr or stdout and may end with an error code, depending on the macOS version.
        await sh(LSREGISTER, lsArgs(await sh(LSREGISTER, ['-h'], {timeout: 10000}).catch(e => `${e.stdout || ''}${e.stderr || ''}`)), {timeout: 300000});
        this.store.log({kind: 'tool', key: 'activity.launchServices'}); return {ok: true, message: td('“Open With” list rebuilt')};
      default: throw new Error('Unknown action');
    }
  }
  async flushDns() { return this.run({id: 'dns'}); }
  async restorePoint() { return this.run({id: 'snapshot'}); }
}

module.exports = {MacTools, lsArgs};
