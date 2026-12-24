import {html, ic, api, app, num, empty, modal, toast, avatar, isMac, t, th} from '../lib.js';
import {definePage} from '../page.js';
import {onLanguageChange} from '../i18n.js';
import {shared, notify} from '../state.js';
import {chip, countOptions, search as searchBox, resultLine, filterHandlers, driveOf} from '../filters.js';

const DEFAULT_FILTERS = {search: '', status: 'all', drive: 'all', scope: 'all', publisher: 'all'};
const s = {loading: false, tab: 'apps', f: structuredClone(DEFAULT_FILTERS), icons: new Map(), busy: new Set(), page: null};
// Labels are getters so they follow the interface language.
const opt = (value, key, test) => ({value, test, get label() { return t(key); }});
const STATUS = [opt('on', 'startup.status.on', i => i.enabled), opt('off', 'startup.status.off', i => !i.enabled), opt('missing', 'startup.status.missing', i => !i.exists && !!i.file), opt('unsigned', 'startup.status.unsigned', i => !i.publisher)];
const SCOPES = [opt('user', 'startup.scope.user'), opt('machine', 'startup.scope.machine')];
const driveOfItem = i => driveOf(i.file) || driveOf(String(i.command || '').replace(/^"/, ''));
const st = shared.startup;

// "every hour", "every 15 minutes", "every 2 days"
function every(sec) {
  const [n, unit] = sec % 86400 === 0 ? [sec / 86400, 'Day'] : sec % 3600 === 0 ? [sec / 3600, 'Hour'] : [Math.max(1, Math.round(sec / 60)), 'Minute'];
  return n === 1 ? t(`startup.when.every${unit}`) : t(`startup.when.every${unit}s`, {count: n});
}
// When a Mac item runs, in words: "At login, every hour".
function whenText(i) {
  const w = i.when;
  if (!w) return '';
  const parts = [];
  if (w.always) parts.push(t('startup.when.always'));
  else if (w.load) parts.push(t(i.type === 'daemon' ? 'startup.when.boot' : 'startup.when.login'));
  if (w.every) parts.push(every(w.every));
  if (w.calendar) parts.push(t('startup.when.calendar'));
  if (w.watch) parts.push(t('startup.when.watch'));
  if (!parts.length) parts.push(t('startup.when.demand'));
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
// Second line of a Mac row: the app it belongs to, who made it and when it runs. The technical name is in the tooltip and in Details.
function macLine(i) {
  // A missing or empty item has no program to check, so "Unknown publisher" would say nothing.
  const who = i.publisher ? html`<span>${i.publisher}</span>` : i.exists && !i.empty ? html`<span class="faint">${t('startup.status.unsigned')}</span>` : '';
  const lead = i.belongsTo ? html`<span>${t('startup.partOf', {app: i.belongsTo})}</span>` : '';
  const when = i.empty ? '' : whenText(i);
  return [lead, who, when ? html`<span>${when}</span>` : ''].filter(Boolean).map((x, n) => n ? html` · ${x}` : x);
}

async function load() {
  s.loading = true; s.page?.update();
  try { const r = await api('startup.list'); st.items = r.items; st.unavailable = !!r.loginItemsUnavailable; notify(); }
  finally { s.loading = false; s.page?.update(); }
}

// Each item's source ("Registry · Current user"…) comes from the main process in the interface language: fetch the list again.
onLanguageChange(() => { if (st.items && !s.loading) { st.items = null; load().catch(() => {}); } });

const tab = (id, key, test) => ({id, test, get label() { return t(key); }});
const TABS = isMac ? [
  tab('apps', 'startup.tab.appsMac', i => i.type === 'login' || (i.type === 'agent' && i.scope === 'user')),
  tab('tasks', 'startup.tab.tasksMac', i => i.type === 'agent' && i.scope === 'machine'),
  tab('services', 'startup.tab.servicesMac', i => i.type === 'daemon')
] : [
  tab('apps', 'startup.tab.apps', i => i.type === 'registry' || i.type === 'folder'),
  tab('tasks', 'startup.tab.tasks', i => i.type === 'task'),
  tab('services', 'startup.tab.services', i => i.type === 'service')
];

async function loadIcons(page, list) {
  const missing = list.filter(i => !s.icons.has(i.id) && i.exists).map(i => i.id);
  if (!missing.length) return;
  missing.forEach(id => s.icons.set(id, null));
  const res = await api('startup.icons', {ids: missing}).catch(() => ({}));
  for (const [id, url] of Object.entries(res)) {
    if (!url) continue;
    s.icons.set(id, url);
    const cell = page.mounted && page.el.querySelector(`[data-icon="${id}"]`);
    if (cell) cell.innerHTML = `<img class="avatar" src="${url}" width="32" height="32" alt="">`;
  }
}

function matches(i, skip) {
  const f = s.f, q = f.search.trim().toLowerCase();
  return (skip === 'status' || f.status === 'all' || STATUS.find(x => x.value === f.status).test(i)) &&
    (skip === 'drive' || f.drive === 'all' || (driveOfItem(i) || '__none') === f.drive) &&
    (skip === 'scope' || f.scope === 'all' || i.scope === f.scope) &&
    (skip === 'publisher' || f.publisher === 'all' || (i.publisher || '__none') === f.publisher) &&
    (!q || [i.name, i.publisher, i.command, i.label, i.belongsTo].some(x => (x || '').toLowerCase().includes(q)));
}
const inTab = () => (st.items || []).filter(TABS.find(x => x.id === s.tab).test);
function visible() {
  return inTab().filter(i => matches(i)).sort((a, b) => (b.enabled - a.enabled) || a.name.localeCompare(b.name));
}

export default definePage({
  id: 'startup', get title() { return t('page.startup'); }, icon: 'power',
  badge: () => { const n = (st.items || []).filter(i => TABS[0].test(i) && i.enabled).length; return n ? {text: String(n)} : null; },
  view() {
    const head = html`<div class="page-head">
      <div class="titles"><h1>${t('page.startup')}</h1><p>${t(isMac ? 'startup.introMac' : 'startup.intro')}</p></div>
      <div class="actions">
        <button class="btn btn-secondary" data-action="add">${ic('plus', 16)} ${t(isMac ? 'startup.addMac' : 'startup.add')}</button>
        <button class="btn btn-secondary" data-action="refresh" ${s.loading ? 'disabled' : ''}>${ic('refresh', 16, s.loading ? 'spin' : '')} ${t('startup.refresh')}</button>
      </div></div>`;
    if (!st.items) return html`${head}<div class="card card-pad">${[1, 2, 3, 4, 5].map(() => html`<div class="skeleton" style="height:44px;margin:8px 0"></div>`)}</div>`;
    const apps = st.items.filter(TABS[0].test);
    const enabled = apps.filter(i => i.enabled).length;
    // Empty entries start nothing, so they are neither on nor off.
    const disabled = apps.filter(i => !i.enabled && !i.empty).length;
    const missing = st.items.filter(i => i.type !== 'service' && !i.exists && i.file).length;
    const list = visible();
    return html`${head}
      <div class="grid grid-3" style="margin-bottom:16px">
        <div class="card card-pad row" style="gap:14px"><div class="tile green">${ic('play', 18)}</div><div class="stat"><span class="k">${t('startup.stat.enabled')}</span><span class="v num">${num(enabled)}</span></div></div>
        <div class="card card-pad row" style="gap:14px"><div class="tile gray">${ic('stop', 18)}</div><div class="stat"><span class="k">${t('startup.stat.disabled')}</span><span class="v num">${num(disabled)}</span></div></div>
        <div class="card card-pad row" style="gap:14px"><div class="tile ${missing ? 'amber' : 'gray'}">${ic('alert', 18)}</div><div class="stat"><span class="k">${t('startup.stat.missing')}</span><span class="v num">${num(missing)}</span></div></div>
      </div>
      <div class="card">
        <div class="toolbar" style="padding:14px 16px 0">
          <div class="segmented">${TABS.map(x => html`<button class="${s.tab === x.id ? 'on' : ''}" data-action="tab" data-tab="${x.id}">${x.label} <span class="count">${st.items.filter(x.test).length}</span></button>`)}</div>
        </div>
        <div class="toolbar filterbar" style="padding:10px 16px 0">
          ${searchBox(s.f.search, t('startup.search'), 220)}
          ${chip('status', t('startup.filter.status'), STATUS.map(o => ({...o, count: inTab().filter(i => matches(i, 'status') && o.test(i)).length})), s.f.status)}
          ${chip('drive', t('startup.filter.drive'), countOptions(inTab().filter(i => matches(i, 'drive')), driveOfItem, {sort: 'alpha', unknown: t('filters.unknown')}), s.f.drive)}
          ${chip('scope', t('startup.filter.scope'), SCOPES.map(o => ({...o, count: inTab().filter(i => matches(i, 'scope') && i.scope === o.value).length})), s.f.scope)}
          ${chip('publisher', t('startup.filter.publisher'), countOptions(inTab().filter(i => matches(i, 'publisher')), i => i.publisher || null, {unknown: t('startup.status.unsigned')}), s.f.publisher)}
        </div>
        ${resultLine(list.length, inTab().length, s.f, 'startup.showing')}
        ${s.tab === 'services' ? html`<div class="callout" style="margin:12px 16px 0">${ic('info', 16)}<div>${isMac ? t('startup.servicesNoteMac') : th('startup.servicesNote')}</div></div>` : ''}
        ${isMac && st.unavailable && s.tab === 'apps' ? html`<div class="callout amber" style="margin:12px 16px 0">${ic('info', 16)}<div>${th('startup.loginItemsUnavailable')}</div></div>` : ''}
        ${list.length ? html`<div class="table-wrap" style="margin-top:8px"><table class="table">
          <thead><tr><th>${t('startup.col.name')}</th><th>${t('startup.filter.drive')}</th><th>${t('startup.col.source')}</th><th style="width:90px">${t('startup.filter.status')}</th><th></th></tr></thead>
          <tbody>${list.map(i => {
            const lockedAdmin = i.admin && !app.system?.admin && !isMac;
            return html`<tr>
              <td style="max-width:460px"><div class="cell-main"><span data-icon="${i.id}">${avatar(i.name, s.icons.get(i.id), 32)}</span>
                <div class="truncate"><div class="t truncate">${i.name} ${!i.exists && i.file && i.type !== 'service' ? html`<span class="badge amber">${t(i.opens ? 'startup.status.appMissing' : 'startup.status.missing')}</span>` : ''} ${i.empty ? html`<span class="badge" title="${t('startup.emptyTip')}">${t('startup.emptyBadge')}</span>` : ''} ${i.type === 'service' && i.state === 'Running' ? html`<span class="badge green">${t('startup.running')}</span>` : ''}</div>
                ${isMac ? html`<div class="s truncate selectable" title="${[i.label, i.command].filter(Boolean).join('\n')}">${macLine(i)}</div>`
                  : html`<div class="s truncate mono selectable" title="${i.command}">${i.publisher ? html`<span style="font-family:var(--font)">${i.publisher} · </span>` : ''}${i.command}</div>`}</div></div></td>
              <td>${driveOfItem(i) ? html`<span class="drive-tag">${driveOfItem(i)}</span>` : html`<span class="faint">—</span>`}</td>
              <td class="muted" style="white-space:nowrap;font-size:12.5px">${i.source}</td>
              <td>${i.canToggle ? html`<input type="checkbox" class="switch" data-change="toggle" data-id="${i.id}" ${i.enabled ? 'checked' : ''} ${s.busy.has(i.id) ? 'disabled' : ''} title="${lockedAdmin ? t('startup.requiresAdmin') : i.enabled ? t('startup.status.on') : t('startup.status.off')}" aria-label="${t('startup.runAtStartup', {name: i.name})}">` : html`<span class="faint" style="font-size:12px;white-space:nowrap">${t(i.empty ? 'startup.doesNothing' : 'startup.once')}</span>`}</td>
              <td class="actions-cell"><div class="row-actions row" style="gap:2px;justify-content:flex-end">
                ${isMac ? html`<button class="icon-btn sm" data-action="details" data-id="${i.id}" title="${t('startup.details')}">${ic('info', 15)}</button>` : ''}
                ${i.file && i.exists ? html`<button class="icon-btn sm" data-action="reveal" data-id="${i.id}" title="${t('startup.showFile')}">${ic('folderOpen', 15)}</button>` : ''}
                ${i.type !== 'service' ? html`<button class="icon-btn sm" data-action="remove" data-id="${i.id}" title="${t('startup.deleteEntry')}">${ic('trash', 15)}</button>` : ''}
              </div></td>
            </tr>`;
          })}</tbody></table></div>` : empty({iconName: 'power', title: t(inTab().length ? 'startup.noMatch' : 'startup.empty'), text: t(inTab().length ? 'startup.noMatchText' : 'startup.emptyText')})}
      </div>`;
  },
  afterRender() { if (st.items) loadIcons(this, visible()); },
  onMount() { s.page = this; if (!st.items && !s.loading) load(); },
  onUnmount() { s.page = null; },
  on: {
    refresh() { return load(); },
    tab(el) { s.tab = el.dataset.tab; this.update(); },
    ...filterHandlers(() => s.f, DEFAULT_FILTERS),
    async toggle(el) {
      const item = st.items.find(i => i.id === el.dataset.id);
      if (item.admin && !app.system?.admin && !isMac) {
        el.checked = item.enabled;
        const {ok} = await modal({title: t('startup.adminTitle'), icon: 'shield', confirm: t('startup.restartAdmin'), body: t('startup.adminText', {name: item.name})});
        if (ok) window.asterRelaunch();
        return;
      }
      s.busy.add(item.id);
      try { await api('startup.toggle', {id: item.id, enabled: el.checked}); item.enabled = el.checked; toast(t(el.checked ? 'startup.willStart' : 'startup.wontStart', {name: item.name}), {type: 'success'}); }
      catch (e) { el.checked = item.enabled; throw e; }
      finally { s.busy.delete(item.id); notify(); this.update(); }
    },
    reveal(el) { const i = st.items.find(x => x.id === el.dataset.id); api('shell.reveal', {path: i.type === 'folder' ? i.location : i.file}); },
    // Everything Aster knows about a Mac item, with the technical names for people who want them.
    async details(el) {
      const i = st.items.find(x => x.id === el.dataset.id);
      const rows = [
        ['startup.d.what', i.what || (i.empty ? t('startup.emptyTip') : null)],
        ['startup.d.partOf', i.belongsTo],
        ['startup.d.publisher', i.publisher ? (i.verified ? t('startup.d.verified', {name: i.publisher}) : i.publisher) : t('startup.d.unverified')],
        ['startup.d.when', i.empty ? null : whenText(i)],
        ['startup.d.status', !i.exists && i.file ? t(i.opens ? 'startup.status.appMissing' : 'startup.status.missing') : i.empty ? null : t(i.enabled ? 'startup.status.on' : 'startup.status.off')],
        ['startup.d.program', i.file],
        ['startup.d.command', i.command && i.command !== i.file ? i.command : null],
        ['startup.d.definition', i.type === 'login' ? null : i.location],
        ['startup.d.label', i.label]
      ].filter(([, v]) => v);
      await modal({title: i.name, icon: 'info', wide: true, cancel: null, confirm: t('common.close'), body: html`<dl class="facts selectable">${rows.map(([k, v]) => html`<dt>${t(k)}</dt><dd class="${['startup.d.program', 'startup.d.command', 'startup.d.definition', 'startup.d.label'].includes(k) ? 'mono' : ''}">${v}</dd>`)}</dl>`});
    },
    async remove(el) {
      const i = st.items.find(x => x.id === el.dataset.id);
      const {ok} = await modal({title: t('startup.removeTitle', {name: i.name}), icon: 'trash', danger: true, confirm: t('common.delete'), body: t(isMac ? (i.type === 'login' ? 'startup.removeLogin' : 'startup.removeAgent') : i.type === 'folder' ? 'startup.removeFolder' : i.type === 'task' ? 'startup.removeTask' : 'startup.removeRegistry')});
      if (!ok) return;
      await api('startup.remove', {id: i.id});
      st.items = st.items.filter(x => x.id !== i.id);
      toast(t('startup.removed'), {type: 'success'}); notify(); this.update();
    },
    async add() { const r = await api('startup.add'); if (!r.cancelled) { toast(t('startup.added'), {type: 'success'}); await load(); } }
  }
});
