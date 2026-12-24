import {html, str, ic, api, app, isMac, t} from './lib.js';
import {onLanguageChange} from './i18n.js';
import {loadRules} from './state.js';

// Quick search (Ctrl+K / ⌘K): one box that finds pages, settings, tools and Cleaner items by name and takes you
// there. It only opens things and presses the same buttons you would; every confirmation stays where it is.

// ---------- Matching ----------
const norm = s => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[«»“”"']/g, '');
// How well an item fits: every word must be found, in the title (best at its start) or among the keywords. 0 = no match.
export function score(item, query) {
  const words = norm(query).split(/\s+/).filter(Boolean);
  const title = norm(item.title), extra = norm(`${item.sub || ''} ${item.words || ''}`);
  let sum = 0;
  for (const w of words) {
    const at = title.indexOf(w);
    if (at === 0) sum += 12;
    else if (at > 0 && /[\s(·—-]/.test(title[at - 1])) sum += 8;
    else if (at > 0) sum += 4;
    else if (new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(extra)) sum += 3;
    else return 0;
  }
  return sum + (item.weight || 0);
}
export function rank(items, query, limit = 9) {
  if (!norm(query).trim()) return items.filter(i => i.start).slice(0, limit);
  return items.map((item, i) => ({item, i, s: score(item, query)})).filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i).slice(0, limit).map(x => x.item);
}

// ---------- What can be found ----------
let pages = [], go = () => {};
let loaded = null; // rules, tweaks and tools, fetched once per language
onLanguageChange(() => { loaded = null; });
const TWEAK_PAGE = {performance: 'optimize', gaming: 'optimize', privacy: 'optimize'}; // the rest are on the settings page

function load() {
  if (loaded) return loaded;
  loaded = {tweaks: [], tools: null, rules: []};
  const into = loaded;
  const groups = [...Object.keys(TWEAK_PAGE), 'appearance', 'explorer', 'taskbar', ...(isMac ? ['input', 'screenshots'] : [])];
  Promise.allSettled([
    api('tweaks.list', {groups}).then(r => { into.tweaks = r.items; }),
    api('tools.catalog').then(c => { into.tools = c; }),
    loadRules().then(c => { into.rules = c.rules.filter(r => r.installed); })
  ]).then(() => { if (into === loaded && dlg?.open) paint(); });
  return loaded;
}

// Waits for an element of the page that was just opened, scrolls to it and lights it up for a moment.
async function spot(selector, {click = false} = {}) {
  for (let i = 0; i < 40; i++) {
    const el = document.querySelector(`#page ${selector}`);
    if (el && !el.disabled) {
      if (click) { el.click(); return; }
      const box = el.closest('.tweak, .rule, .tool, .launch') || el;
      box.scrollIntoView({block: 'center'});
      box.classList.add('spotlight');
      setTimeout(() => box.classList.remove('spotlight'), 1800);
      return;
    }
    await new Promise(r => setTimeout(r, 100));
  }
}
const press = (page, selector) => () => { go(page); spot(selector, {click: true}); };
const esc = v => CSS.escape(String(v));

function items(query) {
  const {tweaks, tools, rules} = load();
  const dark = document.documentElement.dataset.theme === 'dark';
  const page = id => pages.find(p => p.id === id);
  const list = [
    {id: 'a:scan', start: true, weight: 2, icon: 'zap', title: t('overview.hero.run'), sub: t('palette.action'), words: t('palette.words.scan'), run: press('overview', '[data-action="scan"]')},
    {id: 'a:analyze', start: true, weight: 1, icon: 'sparkles', title: t('palette.analyze'), sub: t('palette.action'), words: t('palette.words.cleaner'), run: press('cleaner', '[data-action="analyze"]')},
    ...pages.map(p => ({id: `p:${p.id}`, start: !['overview', 'whatsnew'].includes(p.id), weight: 3, icon: p.icon, title: p.title, sub: t('palette.page'), words: t(`palette.words.${p.id}`), run: () => go(p.id)})),
    {id: 'a:theme', icon: dark ? 'sun' : 'moon', title: t(dark ? 'palette.light' : 'palette.dark'), sub: t('palette.action'), words: t('palette.words.theme'), run: async () => { const s = await api('settings.update', {theme: dark ? 'light' : 'dark'}); app.settings = s; window.asterApplyTheme(s.theme); }},
    {id: 'a:update', icon: 'download', title: t('palette.checkUpdate'), sub: t('palette.action'), words: t('palette.words.update'), run: press('settings', '[data-action="checkUpdate"]')},
    ...(tools?.actions || []).map(a => ({id: `t:${a.id}`, icon: a.icon, title: a.title, sub: page('tools').title, words: a.text, run: () => { go('tools'); spot(`[data-action="run"][data-id="${esc(a.id)}"]`); }})),
    ...[...(tools?.launchers || []), ...(tools?.settings || [])].map(([id, name, icon]) => ({id: `l:${id}`, icon, title: name, sub: t(isMac ? 'palette.opensMac' : 'palette.opensWin'), run: () => api('tools.launch', {id})})),
    ...tweaks.map(tw => { const at = TWEAK_PAGE[tw.group] || 'wsettings'; return {id: `w:${tw.id}`, icon: page(at).icon, title: tw.title, sub: page(at).title, words: tw.what, run: () => { page(at).showAll?.(); go(at); spot(`[data-tweak="${esc(tw.id)}"]`); }}; }),
    ...rules.map(r => ({id: `r:${r.id}`, icon: 'sparkles', title: `${r.app} · ${r.name}`, sub: page('cleaner').title, words: r.description, run: () => { page('cleaner').openApp(r.appId); go('cleaner'); spot(`.rule [data-id="${esc(r.id)}"]`); }}))
  ];
  const q = query.trim();
  // Programs are searched on their own page, which knows their sizes and publishers.
  if (q) list.push({id: 'a:program', icon: 'apps', title: t('palette.findProgram', {q}), sub: page('programs').title, always: true, run: () => { page('programs').find(q); go('programs'); }});
  return list;
}

// ---------- The dialog ----------
let dlg = null, shown = [], active = 0, query = '';

function paint() {
  const all = items(query);
  shown = rank(all.filter(i => !i.always), query);
  if (query.trim()) shown.push(...all.filter(i => i.always));
  active = Math.min(active, Math.max(0, shown.length - 1));
  dlg.querySelector('.palette-list').innerHTML = str(html`${shown.map((i, n) => html`<div class="palette-item ${n === active ? 'on' : ''}" role="option" id="palette-${n}" data-n="${n}" aria-selected="${n === active ? 'true' : 'false'}">
    <span class="palette-icon">${ic(i.icon, 17)}</span><span class="truncate grow">${i.title}</span><span class="palette-sub">${i.sub}</span></div>`)}`);
  dlg.querySelector('input').setAttribute('aria-activedescendant', shown.length ? `palette-${active}` : '');
}
function move(to) {
  if (!shown.length) return;
  active = (to + shown.length) % shown.length;
  dlg.querySelectorAll('.palette-item').forEach((el, n) => { el.classList.toggle('on', n === active); el.setAttribute('aria-selected', String(n === active)); });
  dlg.querySelector('input').setAttribute('aria-activedescendant', `palette-${active}`);
  dlg.querySelector('.palette-item.on')?.scrollIntoView({block: 'nearest'});
}
function choose(n) {
  const item = shown[n];
  if (!item) return;
  dlg.close();
  Promise.resolve(item.run()).catch(e => window.dispatchEvent(new CustomEvent('aster-error', {detail: e})));
}

export function togglePalette() {
  if (dlg?.open) { dlg.close(); return; }
  if (document.querySelector('dialog[open]')) return; // a question or a running task is on screen
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.className = 'palette';
    document.body.append(dlg);
    dlg.addEventListener('click', e => {
      if (e.target === dlg) { dlg.close(); return; }
      const el = e.target.closest('[data-n]');
      if (el) choose(+el.dataset.n);
    });
    dlg.addEventListener('mousemove', e => { const el = e.target.closest('[data-n]'); if (el && +el.dataset.n !== active) move(+el.dataset.n); });
    dlg.addEventListener('input', e => { query = e.target.value; active = 0; paint(); });
    dlg.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(active - 1); }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); choose(active); }
    });
  }
  query = ''; active = 0;
  dlg.setAttribute('aria-label', t('palette.button'));
  dlg.innerHTML = str(html`
    <div class="palette-head">${ic('search', 18)}<input type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list" placeholder="${t('palette.placeholder')}" aria-label="${t('palette.placeholder')}" spellcheck="false" autocomplete="off"></div>
    <div class="palette-list" id="palette-list" role="listbox"></div>
    <div class="palette-foot"><span><kbd class="kbd">↑</kbd> <kbd class="kbd">↓</kbd> ${t('palette.hintMove')}</span><span><kbd class="kbd">${isMac ? '↩' : 'Enter'}</kbd> ${t('palette.hintOpen')}</span><span><kbd class="kbd">Esc</kbd> ${t('palette.hintClose')}</span></div>`);
  paint();
  dlg.showModal();
  dlg.querySelector('input').focus();
}

export function initPalette(options) { pages = options.pages; go = options.navigate; }
