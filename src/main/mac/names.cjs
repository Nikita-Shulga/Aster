'use strict';
// Readable names on a Mac. Launch agents, caches, preferences and some apps are named by reverse-DNS
// identifiers ("com.google.keystone.agent", "us.zoom.ZoomDaemon", "com.hnc.Discord"). These helpers turn them
// into names people recognise, preferring the name of an installed app. Pure functions: nothing here reads the
// disk (apps.cjs does), so the rules are easy to test on any platform.

// Bidi marks, zero-width characters and variation selectors that some apps put in their names ("‎WhatsApp").
const INVISIBLE = /[­​-‏‪-‮⁠-⁯︀-️﻿]/g;
const clean = s => typeof s === 'string' ? s.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim() : s;
const compact = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// The second part of a bundle identifier is usually the vendor; these spell it the way the company does.
const VENDORS = {
  google: 'Google', microsoft: 'Microsoft', adobe: 'Adobe', apple: 'Apple', valvesoftware: 'Valve', epicgames: 'Epic Games',
  getdropbox: 'Dropbox', dropbox: 'Dropbox', hnc: 'Discord', discord: 'Discord', openai: 'OpenAI', anthropic: 'Anthropic',
  jetbrains: 'JetBrains', zoom: 'Zoom', spotify: 'Spotify', tinyspeck: 'Slack', slack: 'Slack', docker: 'Docker', oracle: 'Oracle',
  teamviewer: 'TeamViewer', logi: 'Logitech', logitech: 'Logitech', parallels: 'Parallels', vmware: 'VMware', virtualbox: 'VirtualBox',
  nordvpn: 'NordVPN', expressvpn: 'ExpressVPN', windscribe: 'Windscribe', protonvpn: 'Proton VPN', proton: 'Proton', github: 'GitHub',
  mozilla: 'Mozilla', brave: 'Brave', operasoftware: 'Opera', vivaldi: 'Vivaldi', yandex: 'Yandex', whatsapp: 'WhatsApp',
  facebook: 'Meta', skype: 'Skype', cisco: 'Cisco', f5: 'F5', f5networks: 'F5', wolfram: 'Wolfram', blenderfoundation: 'Blender Foundation',
  videolan: 'VideoLAN', ultimaker: 'UltiMaker', unity3d: 'Unity', eltima: 'Eltima', netsoft: 'Hubstaff', julialang: 'Julia',
  rstudio: 'RStudio', posit: 'Posit', keepcoder: 'Telegram', telegram: 'Telegram', amneziavpn: 'AmneziaVPN', malwarebytes: 'Malwarebytes',
  avast: 'Avast', bitdefender: 'Bitdefender', kaspersky: 'Kaspersky', eset: 'ESET', sophos: 'Sophos', crowdstrike: 'CrowdStrike',
  canon: 'Canon', epson: 'Epson', hp: 'HP', brother: 'Brother', razer: 'Razer', corsair: 'Corsair', steelseries: 'SteelSeries',
  elgato: 'Elgato', grammarly: 'Grammarly', notion: 'Notion', figma: 'Figma', postmanlabs: 'Postman', citrix: 'Citrix',
  paloaltonetworks: 'Palo Alto Networks', agilebits: '1Password', '1password': '1Password', lastpass: 'LastPass', bitwarden: 'Bitwarden',
  backblaze: 'Backblaze', setapp: 'Setapp', macpaw: 'MacPaw', rogueamoeba: 'Rogue Amoeba', 'rogue-amoeba': 'Rogue Amoeba',
  obsproject: 'OBS', blackmagic: 'Blackmagic', blackmagicdesign: 'Blackmagic Design', autodesk: 'Autodesk', nvidia: 'NVIDIA', intel: 'Intel',
  amazon: 'Amazon', todesktop: 'ToDesktop', electron: null, cursor: 'Cursor', todoist: 'Todoist', evernote: 'Evernote', viber: 'Viber',
  tencent: 'Tencent', bytedance: 'ByteDance', samsung: 'Samsung', sonos: 'Sonos', garmin: 'Garmin', wacom: 'Wacom', ableton: 'Ableton',
  nativeinstruments: 'Native Instruments', steinberg: 'Steinberg', avid: 'Avid', jamf: 'Jamf', kandji: 'Kandji', okta: 'Okta',
  macromates: 'TextMate', sublimetext: 'Sublime Text', barebones: 'Bare Bones', panic: 'Panic', omnigroup: 'The Omni Group',
  culturedcode: 'Cultured Code', flexibits: 'Flexibits', readdle: 'Readdle', 'pqrs': 'Karabiner', objectivesee: 'Objective-See',
  insightful: 'Insightful', workpuls: 'Insightful'
};
// Identifiers made from a project template ("com.yourcompany.App") say nothing about who made the app.
const PLACEHOLDERS = new Set(['yourcompany', 'mycompany', 'yourname', 'company', 'example', 'local', 'localhost', 'test', 'testing', 'default',
  'electron', 'unknown', 'sample', 'myapp', 'apps', 'app', 'developer', 'organization', 'orgname', 'domain', 'none', 'github', 'githubusercontent']);
// Whole words with a fixed spelling.
const SPECIAL = {xpcservice: 'XPC service', autoupdate: 'AutoUpdate', macos: 'macOS', osx: 'OS X', ios: 'iOS', vpn: 'VPN', gui: 'GUI',
  cli: 'CLI', ui: 'UI', api: 'API', usb: 'USB', ssh: 'SSH', http: 'HTTP', pdf: 'PDF', ai: 'AI', id: 'ID', tv: 'TV', dns: 'DNS', sdk: 'SDK', swiftpm: 'SwiftPM'};
// Common endings of lowercase compounds ("edgeclientagent" → "edge client agent").
const SUFFIXES = ['xpcservice', 'agent', 'helper', 'daemon', 'service', 'services', 'updater', 'update', 'launcher', 'login', 'check', 'clean',
  'cleaner', 'client', 'server', 'sync', 'monitor', 'manager', 'installer', 'uninstaller', 'uninstall', 'notifier', 'watcher', 'tool', 'tools',
  'menubar', 'menu', 'mac', 'macos', 'osx', 'desktop', 'engine', 'support', 'plugin', 'extension', 'scheduler', 'reporter', 'assistant', 'wake', 'loader'];
// Parts of an identifier that carry no meaning for people: platforms, hashes, version numbers, UUIDs.
const NOISE = /^(plist|launchd|macos|mac|osx|darwin|x64|x86_64|arm64|universal|[0-9a-f]{8,}|\d+|[0-9a-f-]{36})$/i;
const TLD = /^(com|org|net|io|us|co|edu|gov|me|app|dev|ai|tv|cc|eu|uk|de|fr|nl|ru|jp|cn|ch|se|no|fi|dk|pl|it|es|ca|au|at|be|cz|kr|br|in|il|ie|nz|pt|ua|by|kz|info|biz|xyz|so|to|sh|is|ly|fm|im|gg|tech|cloud|studio|design|software|local)$/i;

const isReverseDns = id => /^[a-z0-9]{2,10}\.[\w-]+(\.[\w-]+)*$/i.test(id) && TLD.test(id.split('.')[0]) && id.split('.').length >= 2;
const cap = w => w ? w.charAt(0).toUpperCase() + w.slice(1) : w;

// brands: Map of compact name → spelling, built from installed apps (appBrands) so "amneziavpn" reads "AmneziaVPN".
function splitLower(w, brands) {
  const out = [];
  let rest = w;
  for (let guard = 0; guard < 6 && rest.length > 3; guard++) {
    const sfx = SUFFIXES.find(s => rest.length > s.length + 1 && rest.endsWith(s));
    if (!sfx) break;
    out.unshift(sfx); rest = rest.slice(0, -sfx.length);
  }
  return [rest, ...out].map(p => brands?.get(p) || SPECIAL[p] || cap(p));
}

function words(token, brands) {
  const k = token.toLowerCase();
  if (brands?.has(k)) return [brands.get(k)];
  if (SPECIAL[k]) return [SPECIAL[k]];
  // A brand at the start: "GitHubClient" → GitHub + Client, "steamclean" → Steam + clean.
  if (brands) {
    let best = '';
    for (const b of brands.keys()) if (b.length >= 4 && b.length < k.length - 1 && k.startsWith(b) && b.length > best.length) best = b;
    if (best) return [brands.get(best), ...words(token.slice(best.length), brands)];
  }
  if (/^[a-z]+$/.test(token)) return splitLower(token, brands);
  const parts = token.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' ');
  if (parts.length > 1) return parts.flatMap(p => words(p, brands));
  return [/^[a-z]/.test(token) ? cap(token) : token];
}

// "DropboxUpdater" → "Dropbox Updater", "ARMDCHelper" → "ARMDC Helper", "AmneziaVPN-service" → "AmneziaVPN Service".
function humanize(text, brands) {
  const s = clean(String(text || ''));
  if (!s) return '';
  const whole = brands?.get(compact(s));
  if (whole) return whole;
  const out = s.split(/[\s_\-.]+/).filter(Boolean).flatMap(t => words(t, brands));
  // "Dropbox Dropbox Updater" → "Dropbox Updater"
  return out.filter((w, i) => i === 0 || w.toLowerCase() !== out[i - 1].toLowerCase()).join(' ');
}

// Spellings of installed app names and known vendors, keyed by their compact form. Apple's apps are left out,
// so ordinary words ("Notes", "Music") don't split other names.
function appBrands(apps = []) {
  const m = new Map();
  for (const v of Object.values(VENDORS)) if (v) m.set(compact(v), v);
  for (const a of apps) {
    const n = clean(a.name || '');
    if (/^com\.apple\./i.test(a.bundleId || '')) continue;
    if (n && !/\s/.test(n) && compact(n).length > 2) m.set(compact(n), n);
  }
  return m;
}

function vendorName(key, brands) {
  const k = String(key || '').toLowerCase();
  if (PLACEHOLDERS.has(k)) return null;
  if (Object.hasOwn(VENDORS, k)) return VENDORS[k];
  return brands?.get(k) || humanize(k, brands) || null;
}

// "com.windscribe.helper.macos" → "Windscribe Helper", "com.dropbox.DropboxUpdater.wake" → "Dropbox Updater Wake".
function idName(id, brands) {
  const s = clean(String(id || '')).replace(/\.(plist|app|savedState|binarycookies)$/i, '');
  if (!isReverseDns(s)) return humanize(s, brands);
  const parts = s.split('.');
  const vendor = parts.length > 2 ? vendorName(parts[1], brands) : null;
  const rest = (parts.length > 2 ? parts.slice(2) : parts.slice(1)).filter((p, i, a) => !NOISE.test(p) || a.length === 1);
  const restText = humanize(rest.join(' '), brands);
  if (!restText) return vendor || humanize(parts[1], brands);
  // Don't repeat the vendor: "com.epicgames.EpicWebHelper" → "Epic Web Helper", not "Epic Games Epic Web Helper".
  const first = w => compact(w.split(' ')[0]);
  if (!vendor || compact(restText).startsWith(compact(vendor)) || compact(vendor).startsWith(compact(rest[0])) || first(restText) === first(vendor)) return restText;
  return `${vendor} ${restText}`;
}

// The installed app whose bundle identifier is `id`, or the app that owns it ("com.anthropic.claudefordesktop.ShipIt").
function appForId(id, apps = []) {
  const l = String(id || '').toLowerCase();
  if (!l) return null;
  let best = null;
  for (const a of apps) {
    const b = (a.bundleId || '').toLowerCase();
    if (!b) continue;
    if (b === l) return {app: a, rest: ''};
    if (l.startsWith(b + '.') && (!best || b.length > best.app.bundleId.length)) best = {app: a, rest: id.slice(b.length + 1)};
  }
  return best;
}

// A folder or file in ~/Library named after an app ("com.hnc.Discord" → "Discord", "com.apple.akd" → "macOS: akd").
// Plain names ("Steam", "Ultimaker B.V.") stay as they are.
function folderTitle(name, apps = [], brands = appBrands(apps)) {
  const n = clean(String(name || '')).replace(/\.(plist|savedState|binarycookies)$/i, '');
  if (!isReverseDns(n)) return n;
  const hit = appForId(n, apps);
  if (hit) return hit.rest ? `${clean(hit.app.name)} ${humanize(hit.rest.split('.').filter(p => !NOISE.test(p)).join(' '), brands)}`.trim() : clean(hit.app.name);
  if (/^com\.apple\./i.test(n)) return `macOS: ${n.slice(10)}`;
  return idName(n, brands);
}

// Who made an app, from its copyright line ("Copyright © 2024 Telegram. All rights reserved." → "Telegram").
function publisherFromCopyright(copyright) {
  let c = clean(String(copyright || ''));
  if (!c) return null;
  c = c.replace(/copyright|©|\(c\)|all rights reserved\.?|\d{4}(\s*[-–]\s*\d{4})?/gi, ' ').replace(/\s+/g, ' ').trim();
  c = c.replace(/^(by|from)\s+/i, '').replace(/^[,.\s]+|[,.\s]+$/g, '');
  // "R.app GUI 1.82 (…), S. Urbanek & H.-J. Bibiko, R Foundation…" is a description, not a name.
  if (!c || c.length > 48 || /\d+\.\d+|\(/.test(c)) return null;
  return c;
}

// The vendor named in a bundle identifier, or the app's own name when the identifier repeats it (org.quietai.desktop → Quiet AI).
function publisherFromId(bundleId, appName) {
  const parts = String(bundleId || '').split('.');
  if (parts.length < 3 || !TLD.test(parts[0])) return null;
  const k = parts[1].toLowerCase();
  if (PLACEHOLDERS.has(k)) return null;
  if (Object.hasOwn(VENDORS, k)) return VENDORS[k];
  if (appName && compact(appName) === k) return clean(appName);
  return null;
}

// Best publisher: the verified developer from the code signature, then the copyright line, then the identifier.
function publisherOf({apple, signer, copyright, bundleId, name}) {
  if (apple) return 'Apple';
  if (signer?.name) return signer.name;
  return publisherFromCopyright(copyright) || publisherFromId(bundleId, name);
}

// Well-known background items: a clear name and what they do (the description is translated with td()).
const KNOWN = [
  [/^com\.google\.keystone\./i, 'Google Software Update', 'Keeps Google apps such as Chrome up to date. Newer versions use Google Updater instead.'],
  [/^com\.google\.GoogleUpdater\./i, 'Google Updater', 'Checks about once an hour for updates to Google Chrome and other Google apps.'],
  [/^com\.google\.(drivefs|GoogleDrive)/i, 'Google Drive', 'Keeps Google Drive files in sync.'],
  [/^com\.dropbox\.(dropboxmacupdate|DropboxUpdater)/i, 'Dropbox Updater', 'Checks for Dropbox updates.'],
  [/^com\.microsoft\.(update\.agent|autoupdate)/i, 'Microsoft AutoUpdate', 'Checks for updates to Microsoft Office, Teams, Edge and other Microsoft apps.'],
  [/^com\.microsoft\.EdgeUpdater/i, 'Microsoft Edge Update', 'Keeps Microsoft Edge up to date.'],
  [/^com\.microsoft\.OneDrive/i, 'OneDrive', 'Keeps OneDrive files in sync.'],
  [/^com\.microsoft\.office\.licensing/i, 'Microsoft Office licensing', 'Checks the license of Microsoft Office.'],
  [/^com\.microsoft\.teams/i, 'Microsoft Teams', 'Starts Microsoft Teams or its helper.'],
  [/^com\.adobe\.ARMDC/i, 'Adobe Acrobat Update', 'Checks for updates to Adobe Acrobat and Reader.'],
  [/^com\.adobe\.(GC\.|AGSService|agsservice)/i, 'Adobe Genuine Service', 'Checks that Adobe apps on this Mac are licensed.'],
  [/^com\.adobe\.(AdobeCreativeCloud|acc\.|ccxprocess|CCXProcess)/i, 'Adobe Creative Cloud', 'Starts Creative Cloud and keeps Adobe apps and fonts in sync.'],
  [/^com\.adobe\.(AdobeResourceSynchronizer|ARM)/i, 'Adobe Updater', 'Checks for updates to Adobe apps.'],
  [/^us\.zoom\.(updater|ZoomUpdater)/i, 'Zoom Updater', 'Checks for Zoom updates.'],
  [/^us\.zoom\.ZoomDaemon/i, 'Zoom helper', 'Lets Zoom install updates and share computer audio without asking for your password each time.'],
  [/^com\.valvesoftware\.steamclean/i, 'Steam cleanup', 'Steam’s helper that removes leftover files after Steam or a game updates.'],
  [/^com\.epicgames\.launcher/i, 'Epic Games Launcher', 'Opens Epic Games Launcher in the background when you log in.'],
  [/^com\.oracle\.java\.Java-Updater/i, 'Java Updater', 'Checks for Java updates.'],
  [/^com\.oracle\.java\.Helper-Tool/i, 'Java helper', 'Helps install Java updates.'],
  [/^com\.teamviewer\./i, 'TeamViewer', 'Lets TeamViewer accept remote connections, even before anyone logs in.'],
  [/^com\.docker\./i, 'Docker helper', 'Lets Docker Desktop set up networking and its virtual machine.'],
  [/^com\.spotify\.webhelper/i, 'Spotify web helper', 'Lets web pages start Spotify playback.'],
  [/^com\.skype\./i, 'Skype', 'Starts Skype or its helper.'],
  [/^com\.(logi|logitech)\./i, 'Logitech helper', 'Runs Logitech’s software for mice, keyboards and webcams.'],
  [/^org\.virtualbox\./i, 'VirtualBox', 'VirtualBox’s drivers and helpers for virtual machines.'],
  [/^com\.parallels\./i, 'Parallels Desktop', 'Parallels Desktop’s helpers for virtual machines.'],
  [/^com\.github\.GitHubClient/i, 'GitHub Desktop', 'Starts GitHub Desktop or its helper.'],
  [/^com\.nordvpn\./i, 'NordVPN', 'NordVPN’s helper that manages the VPN connection.'],
  [/^com\.expressvpn\./i, 'ExpressVPN', 'ExpressVPN’s helper that manages the VPN connection.'],
  [/^com\.windscribe\./i, 'Windscribe helper', 'Windscribe’s helper that manages the VPN connection.'],
  [/^com\.f5\.edgeclient/i, 'BIG-IP Edge Client', 'Part of F5 BIG-IP Edge Client, a VPN used by many companies and universities.'],
  [/^com\.cisco\.(anyconnect|secureclient)/i, 'Cisco Secure Client', 'Part of Cisco Secure Client (AnyConnect), a company VPN.'],
  [/^com\.malwarebytes\./i, 'Malwarebytes', 'Malwarebytes’ real-time protection and updates.'],
  [/^com\.grammarly\./i, 'Grammarly', 'Starts Grammarly so it can check your writing in other apps.'],
  [/^com\.citrix\./i, 'Citrix Workspace', 'Citrix Workspace helpers for remote apps and desktops.'],
  [/^com\.paloaltonetworks\.gp\./i, 'GlobalProtect', 'Palo Alto GlobalProtect, a company VPN.'],
  [/^com\.jamf|^com\.jamfsoftware\./i, 'Jamf', 'Jamf device management, used by organisations to manage this Mac.']
];
function known(label) {
  const hit = KNOWN.find(([re]) => re.test(String(label || '')));
  return hit ? {name: hit[1], what: hit[2]} : null;
}

module.exports = {clean, compact, humanize, idName, folderTitle, appForId, appBrands, vendorName, isReverseDns, publisherFromCopyright, publisherFromId, publisherOf, known, KNOWN, VENDORS};
