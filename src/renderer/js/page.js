import {str, fixIndeterminate, fail} from './lib.js';

// Everything on a page is drawn again on each change. What the browser would lose with the old elements is carried
// over: keyboard focus (the same control, found by its data attributes) and the position of lists that scroll.
const SCROLLERS = '.rules-scroll, .table-wrap, .reg-tree, .reg-values, .fb-list, .update-notes';
const signature = el => [...el.attributes].filter(a => a.name.startsWith('data-') && !['data-indeterminate', 'data-locked'].includes(a.name)).map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join('');
function remember(root) {
  const scroll = [...root.querySelectorAll(SCROLLERS)].map(el => [el.scrollTop, el.scrollLeft]);
  const active = document.activeElement;
  if (!active || active === root || !root.contains(active)) return {scroll};
  const sel = active.dataset.key ? `[data-key="${CSS.escape(active.dataset.key)}"]` : signature(active) && active.tagName.toLowerCase() + signature(active);
  if (!sel) return {scroll};
  // Text fields also keep the cursor; other inputs have no selection to keep.
  let caret = null;
  try { if (active.selectionStart != null) caret = [active.selectionStart, active.selectionEnd]; } catch {}
  return {scroll, sel, caret, index: [...root.querySelectorAll(sel)].indexOf(active)};
}
function bringBack(root, {scroll, sel, caret, index}) {
  const now = root.querySelectorAll(SCROLLERS);
  if (now.length === scroll.length) scroll.forEach(([top, left], i) => { if (top) now[i].scrollTop = top; if (left) now[i].scrollLeft = left; });
  const again = sel && (root.querySelectorAll(sel)[index] || root.querySelector(sel));
  if (!again) return;
  again.focus({preventScroll: true});
  if (caret) try { again.setSelectionRange(...caret); } catch {}
}

// Minimal page runtime: a view() that returns html, and delegated handlers
// wired through data-action / data-change / data-input attributes.
// Getters in def (such as a translated title) stay live, so they follow the interface language.
export function definePage(def) {
  const page = Object.defineProperties({}, Object.getOwnPropertyDescriptors(def));
  Object.assign(page, {
    el: null,
    mounted: false,
    mount(el) {
      this.el = el; this.mounted = true;
      el.onclick = e => this.dispatch(e, 'action');
      el.onchange = e => this.dispatch(e, 'change');
      el.oninput = e => this.dispatch(e, 'input');
      el.onkeydown = e => {
        if (e.key === 'Enter') this.dispatch(e, 'enter');
        // Escape empties a search field first, like in system search boxes.
        if (e.key === 'Escape' && e.target.dataset?.input === 'search' && e.target.value) { e.target.value = ''; this.dispatch(e, 'input'); }
        // Cards that act as buttons (role="button") work from the keyboard too.
        if ((e.key === 'Enter' || e.key === ' ') && e.target.getAttribute?.('role') === 'button' && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.target.click(); }
      };
      el.ondblclick = e => this.dispatch(e, 'dblclick');
      el.oncontextmenu = e => this.dispatch(e, 'context');
      this.update();
      def.onMount?.call(this);
    },
    unmount() { this.mounted = false; def.onUnmount?.call(this); },
    update() {
      if (!this.mounted || !this.el) return;
      const before = remember(this.el);
      this.el.innerHTML = str(def.view.call(this));
      fixIndeterminate(this.el);
      bringBack(this.el, before);
      def.afterRender?.call(this);
    },
    dispatch(e, kind) {
      const attr = kind === 'action' ? 'action' : kind;
      const target = e.target.closest(`[data-${attr}]`);
      if (!target || !this.el.contains(target)) return;
      const name = target.dataset[attr];
      const fn = def.on?.[name];
      if (!fn) return;
      if (kind === 'context') e.preventDefault();
      if (target.tagName === 'A' || (kind === 'action' && target.type === 'submit')) e.preventDefault();
      Promise.resolve(fn.call(this, target, e)).catch(fail);
    }
  });
  return page;
}
