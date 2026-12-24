'use strict';
// Progress on the taskbar button (Windows) or the Dock icon (macOS) while something long runs, so you can switch to
// another app; when it ends and Aster is in the background, the icon asks for attention once.
const LONG = new Set(['cleaner.analyze', 'cleaner.clean', 'registry.scan', 'disk.analyze', 'disk.duplicates', 'disk.emptyFolders', 'updates.check', 'updates.update', 'appUpdate.download', 'repair.run']);
const SHOW_AFTER = 1200;      // quick work shows nothing
const ATTENTION_AFTER = 10000;

// How far a progress event is, from 0 to 1, or null when it can't be known.
function fraction(channel, p) {
  const part = (done, total) => total > 0 ? Math.max(0, Math.min(1, done / total)) : null;
  if (channel === 'cleaner') return part(p.index, p.total);
  if (channel === 'duplicates') return p.phase === 'hash' ? part(p.hashed, p.totalToHash) : null;
  if (channel === 'appUpdate') return part(p.done, p.total);
  if (channel === 'repair') return p.pct == null ? null : part(p.pct, 100);
  return null;
}

class TaskProgress {
  constructor(getWindow, {showAfter = SHOW_AFTER, attentionAfter = ATTENTION_AFTER, now = Date.now} = {}) {
    Object.assign(this, {getWindow, showAfter, attentionAfter, now, running: 0, value: null, visible: false, timer: null});
  }

  paint() {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    if (!this.visible) win.setProgressBar(-1);
    else if (this.value == null) win.setProgressBar(2, {mode: 'indeterminate'}); // above 1 = "busy" on macOS too
    else win.setProgressBar(Math.max(0.02, this.value), {mode: 'normal'});
  }

  event(channel, payload) {
    if (!this.running) return;
    // With several tasks at once (Smart Scan) no single number is right, so it only shows "busy".
    this.value = this.running === 1 ? fraction(channel, payload) : null;
    if (this.visible) this.paint();
  }

  async track(method, work) {
    if (!LONG.has(method)) return work();
    const started = this.now();
    if (!this.running++) this.timer = setTimeout(() => { this.visible = true; this.paint(); }, this.showAfter);
    try { return await work(); }
    finally {
      if (!--this.running) {
        clearTimeout(this.timer);
        this.value = null;
        if (this.visible) { this.visible = false; this.paint(); }
        const win = this.getWindow();
        if (win && !win.isDestroyed() && !win.isFocused() && this.now() - started >= this.attentionAfter) {
          win.flashFrame(true);
          win.once('focus', () => { if (!win.isDestroyed()) win.flashFrame(false); });
        }
      }
    }
  }
}

module.exports = {TaskProgress, fraction, LONG};
