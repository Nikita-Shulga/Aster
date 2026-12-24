'use strict';
// Where the window opens: the same place and size as last time, if that place is still on a connected screen;
// otherwise the usual size in the middle, never larger than the screen.
const SIZE = {width: 1320, height: 860};
const MIN = {width: 980, height: 640};

const overlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0);

// displays: Electron's screen.getAllDisplays() (primary first). Returns BrowserWindow bounds.
function windowBounds(saved, displays) {
  const areas = displays.map(d => d.workArea);
  if (saved) {
    // Enough of the title bar must be reachable to drag the window back.
    const area = areas.find(a => overlap(saved.x, saved.x + saved.width, a.x, a.x + a.width) >= 200 && saved.y >= a.y - 8 && saved.y <= a.y + a.height - 80);
    if (area) return {x: saved.x, y: saved.y, width: Math.max(MIN.width, Math.min(saved.width, area.width)), height: Math.max(MIN.height, Math.min(saved.height, area.height))};
  }
  const a = areas[0];
  return a ? {width: Math.max(MIN.width, Math.min(SIZE.width, a.width)), height: Math.max(MIN.height, Math.min(SIZE.height, a.height))} : {...SIZE};
}

// What is stored in settings: whole numbers and a flag, or null.
function cleanState(v) {
  if (!v || typeof v !== 'object') return null;
  const [x, y, width, height] = [v.x, v.y, v.width, v.height].map(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100000 ? Math.round(n) : null);
  if ([x, y, width, height].includes(null) || width < 200 || height < 200) return null;
  return {x, y, width, height, maximized: v.maximized === true};
}

module.exports = {windowBounds, cleanState, MIN, SIZE};
