/* main.js — the page thread.
 *
 * Starts the render thread, wires the interface, and then does as close to
 * nothing per frame as possible. It holds no camera, no tiles and no decode
 * pool: those all live on the render thread, which is why typing in the search
 * box cannot cost a frame.
 */

import { spawnWorker } from './core/workers.js';
import { noteError, Report } from './ui/report.js';
import { compileCore } from './core/wasm.js';
import { Settings } from './core/settings.js';
import { Session } from './core/session.js';
import { InputBridge } from './core/input.js';
import { registry } from './adapters/index.js';
import { Boot, Readout, Toast } from './ui/hud.js';
import { Search } from './ui/search.js';
import { Menu, keyLabel } from './ui/menu.js';
import { PerfPanel } from './ui/perf.js';
import { Cockpit } from './ui/cockpit.js';
import { Views } from './ui/views.js';
import { BUILD } from './build.js';

const boot = new Boot();
boot.build(BUILD);
boot.step('gpu', 'Checking WebGPU');
boot.step('wasm', 'Compiling native core');
boot.step('threads', 'Starting threads');
boot.step('render', 'Opening the view');

const settings = new Settings();
const session = new Session();
const readout = new Readout();
const toast = new Toast();
const cockpit = new Cockpit();
let flying = false;   // in the airplane (the crosshair is its pointer)

/** Latest state pushed up from the render thread. */
const live = { camera: null, view: null, info: null };
let perf = null;
let views = null;   // the view as a link and the camera at a command (ui/views.js, 5.18e)
let report = null;  // what one points at, as text on the clipboard (ui/report.js)
let startLink = ''; // the view link started from, kept to once what is round it has loaded

for (const type of ['error', 'unhandledrejection']) addEventListener(type, (e) => noteError(`page: ${e.message ?? e.reason?.message ?? e.reason}`));

start().catch((err) => {
  console.error(err);
  boot.fail(err.message + lastLoss(), 'Reload once the cause is fixed.');
});

/* The last lost GPU, kept in this browser (keepLoss), said again at a start that fails (Chrome turns WebGPU off for a
 * site that lost it twice: "No GPU adapter"). */
const LOSS_KEY = 'swissgpu.gpuLost';
function lastLoss() {
  try {
    const l = JSON.parse(localStorage.getItem(LOSS_KEY) ?? 'null');
    if (!l) return '';
    return ` The GPU was last reset on this site ${new Date(l.at).toLocaleString()} (build ${l.build}): ${l.message || l.reason}.${describeLoss(l.report)}`;
  } catch { return ''; }
}
/* The browser and its version, as it names itself ('Google Chrome 157 on Windows'). */
function browserName() {
  try {
    const d = navigator.userAgentData;
    const b = d?.brands?.find((x) => !/not.?a.?brand/i.test(x.brand) && x.brand !== 'Chromium') ?? d?.brands?.find((x) => x.brand === 'Chromium');
    if (b) return `${b.brand} ${b.version} on ${d.platform || '?'}`;
    const m = /(Edg|Chrome|Firefox|Safari)\/([0-9]+)/.exec(navigator.userAgent);
    return m ? `${m[1]} ${m[2]}` : '';
  } catch { return ''; }
}
function keepLoss(reason, message, report) {
  try {
    localStorage.setItem(LOSS_KEY, JSON.stringify({ at: Date.now(), build: BUILD, reason, message, report }));
  } catch { /* storage unavailable */ }
}
/* Whether to start again by itself after a lost GPU: not if it did so less than RESTART_AFTER_MS ago (a GPU that is
 * lost again at once would go round; Chrome turns WebGPU off for a site that loses it twice in a short while). */
const RESTART_KEY = 'swissgpu.restartedAt', RESTART_AFTER_MS = 5 * 60 * 1000;
function restartOnce() {
  try {
    const last = Number(sessionStorage.getItem(RESTART_KEY) ?? 0);
    if (Date.now() - last < RESTART_AFTER_MS) return false;
    sessionStorage.setItem(RESTART_KEY, String(Date.now()));
    return true;
  } catch { return false; }
}

/* A loss's report in a few sentences (render.js lossReport). */
function describeLoss(r) {
  if (!r) return '';
  const out = [];
  const minutes = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
  if (r.at) out.push(`At ${r.at.lat.toFixed(4)}, ${r.at.lon.toFixed(4)}, ${r.at.height} m (${r.at.mode ?? '?'}), ${minutes(r.ranS ?? 0)} after the start.`);
  const g = r.gpu;
  if (g) {
    out.push(`The GPU's last frame took ${g.last} ms (the longest lately ${g.worst} ms), ${g.inFlight} frames still on it, the last one done ${g.sinceDone} ms before.`);
    for (const p of g.pending ?? []) {
      const w = p.what;
      if (w) out.push(`Frame ${p.frame}, sent ${p.ago} ms before: ${w.terrain} terrain tiles (${w.cut ?? 0} cut along tunnels, ${w.cutPieces ?? 0} pieces; ${w.portals} opened at portals), ${w.buildings} building tiles (${w.cutBuildings} cut), ${w.tunnels} tunnels${w.inside ? ' (in one)' : ''}${w.meeting ? ` (${w.meeting} joined to others, ${w.meetPieces} pieces)` : ''}, ${(w.triangles / 1e6).toFixed(2)} M triangles.`);
    }
  }
  if (r.passes?.length) out.push(`Longest passes: ${r.passes.map(([k, v]) => `${k} ${v} ms`).join(', ')}.`);
  if (r.size) out.push(`Drawn at ${r.size[0]}×${r.size[1]} (scale ${Math.round((r.scale ?? 1) * 100)}%).`);
  if (r.mb) out.push(`GPU memory: ${Object.entries(r.mb).map(([k, v]) => `${k} ${v} MB`).join(', ')}.`);
  if (r.journal?.length) {
    out.push(`On the GPU just before: ${r.journal.map((e) => `${e.n > 1 ? `${e.n} × ` : ''}${e.name} ${e.kind}${e.kb ? ` (${e.kb} kB)` : ''} ${e.ago} ms before`).join('; ')}.`);
  } else if (r.journal) out.push('Nothing made or destroyed on the GPU in the 3 s before.');
  if (r.browser) out.push(`${r.browser}.`);
  return out.length ? ` ${out.join(' ')}` : '';
}

/* A start after a reset this build had while the ground was cut along the tunnels (render.js lossReport `boreCut`):
 * that cut is switched off, once, and said (5.17k: 5.17e's cut went with his GPU being reset; this one is made
 * differently, and if it does too, the app carries on without it). */
function boreCutAfterLoss() {
  try {
    const l = JSON.parse(localStorage.getItem(LOSS_KEY) ?? 'null');
    if (!l || l.build !== BUILD || !l.report?.boreCut || l.boreCutOff) return '';
    settings.set('boreCut', false);
    l.boreCutOff = true;
    localStorage.setItem(LOSS_KEY, JSON.stringify(l));
    return 'The GPU was reset last time while the ground was cut along the tunnels: that cut is off now, tunnels open at their portals only. Settings → Graphics → Diagnostics → "Cut the ground along tunnels" switches it on again.';
  } catch { return ''; }
}

/* Milliseconds the render thread may take to open the view: after an update every shader is compiled once, 8 to 26 s on
 * a laptop, longer while it saves power. (25000 until 5.18x: it gave up there on a start that was nearly done.) */
const INIT_TIMEOUT_MS = 120000;

async function start() {
  const boreCutSaid = boreCutAfterLoss();
  if (boreCutSaid) setTimeout(() => toast.show(boreCutSaid, 14000), 1500);
  boot.mark('gpu', 'active');
  if (!navigator.gpu) {
    boot.mark('gpu', 'failed', 'WebGPU is unavailable');
    throw new Error('This browser has no WebGPU. Use Chrome or Edge 113+ on desktop.');
  }
  boot.mark('gpu', 'done', 'WebGPU available');

  boot.mark('wasm', 'active');
  const wasmModule = await compileCore();
  boot.mark('wasm', 'done', 'Native core compiled');

  boot.mark('threads', 'active');
  let render;
  try {
    render = await spawnWorker(new URL('./workers/render.js', import.meta.url), 'render');
  } catch (err) {
    boot.mark('threads', 'failed', 'The render thread could not start');
    throw new Error(`${err.message} Serve the folder over http, not from a file:// path.`);
  }

  views = new Views(render, { toast });
  report = new Report({ render, views, settings, toast, live });
  render.on('stats', onStats);
  render.on('notice', ({ text }) => toast.show(text));
  // The airplane's display (Settings → Vehicles → Airplane display): the
  // crosshair becomes the pointer, a dot, faded while looking round; the
  // rest is drawn by the cockpit from the state the render thread sends
  // every frame while any of it is on. The classes only change when they must.
  const crosshair = document.getElementById('crosshair');
  const PLANE_DISPLAY = { ladder: 'planeLadder', marker: 'planeMarker', speed: 'planeSpeed', altitude: 'planeAltitude',
    heading: 'planeHeading', throttle: 'planeThrottle', warnings: 'planeWarnings' };
  const show = {};
  const configure = () => {
    for (const k in PLANE_DISPLAY) show[k] = settings.get(PLANE_DISPLAY[k]) === true;
    cockpit.configure(show);
  };
  for (const k in PLANE_DISPLAY) settings.on(PLANE_DISPLAY[k], configure);
  configure();
  const pointer = (on) => crosshair.classList.toggle('crosshair--nopointer', !on);
  settings.on('planePointer', pointer);
  pointer(settings.get('planePointer') !== false);
  let away = false;
  render.on('plane', (state) => {
    const now = !state.off;
    cockpit.update(state);
    if (now !== flying) { flying = now; crosshair.classList.toggle('crosshair--plane', flying); }
    const looking = now && Boolean(state.looking);
    if (looking !== away) { away = looking; crosshair.classList.toggle('crosshair--away', away); }
  });
  render.on('device-lost', ({ reason, message, report }) => {
    const full = report ? { ...report, browser: browserName() } : report;
    keepLoss(reason, message, full);
    const off = full?.boreCut ? ' The ground was cut along the tunnels then: at the next start that is off (Settings → Graphics → Diagnostics switches it on again).' : '';
    // 5.17o: it starts again by itself, once in RESTART_AFTER_MS (the camera where it was: session.js), rather than
    // stopping at this report (his 5.17n on his RTX 2080 Ti, after 2 min 17 s).
    const again = restartOnce();
    boot.fail(`The GPU was reset while the app ran (${message || reason}).${describeLoss(full)}${off}${again ? ' Starting again by itself in 4 s.' : ''}`,
      again ? 'Starting again…' : 'Reload to go on. If it happens again on this site, Chrome turns WebGPU off for it until Chrome is started again.');
    if (again) setTimeout(() => location.reload(), 4000);
  });
  render.on('gpu-error', ({ message }) => { console.error('[gpu]', message); noteError(`gpu: ${message}`); });
  render.on('render-error', ({ message, stack }) => {
    console.error(`[render] ${message}\n${stack}`);
    noteError(`render: ${message}${whereIn(stack)}`);
    boot.fail(`Rendering stopped: ${message}${whereIn(stack)} (build ${BUILD})`, 'Reload to restart it.');
  });
  render.onfail = (err) => boot.fail(`The render thread stopped: ${err.message}`, 'Reload to restart it.');

  boot.mark('render', 'active');
  const canvasEl = document.getElementById('view');
  const offscreen = canvasEl.transferControlToOffscreen();

  const info = await render.request('init', {
    canvas: offscreen,
    wasmModule,
    settings: settings.snapshot(),
    size: viewportSize(),
    camera: startingCamera(),
  }, [offscreen], { timeout: INIT_TIMEOUT_MS });

  // Every thread must be running this delivery's files: a browser or a local
  // server can hand out old copies of some of them after an update.
  const pageBuild = document.documentElement.dataset.build;
  const builds = { page: pageBuild, main: BUILD, render: info.build, decode: info.codecBuilds?.join('/') };
  if (Object.values(builds).some((b) => b !== BUILD)) {
    boot.mark('threads', 'failed', 'Old copies of some files');
    throw new Error(`Some files are old copies (${Object.entries(builds).map(([k, v]) => `${k} ${v ?? '?'}`).join(', ')}): ` +
      'the browser or the local server handed out cached files. Reload with Ctrl+Shift+R; if the numbers still differ, ' +
      'the server is not serving the folder you updated.');
  }
  boot.mark('threads', 'done', `${info.codecThreads} decode + 1 render (${info.spawnMode})`);
  boot.mark('render', 'done', info.gpu);
  live.info = info;

  buildReadout(info);
  wireInterface(render, canvasEl);
  // Started from a view link: placed there again once it has loaded, if the ground held the camera off it meanwhile
  // (a tunnel's tube not known yet).
  if (startLink) views.go(startLink).catch(() => {});

  // A handle for the browser console and the verification rig:
  // swissgpu.probe() shows the physics state now, swissgpu.send() drives it.
  globalThis.swissgpu = Object.freeze({
    send: (type, payload) => render.send(type, payload),
    probe: () => render.request('probe', null, undefined, { timeout: 2000 }),
    // What a search flight keeps clear of near a point (engine/flight/obstacles.js).
    bounds: (lon, lat, radius = 0) => render.request('bounds', { lon, lat, radius }, undefined, { timeout: 2000 }),
    // The ground as drawn at [lon, lat] points (null where not known exactly), for the rig.
    ground: (points) => render.request('ground', { points }, undefined, { timeout: 2000 }),
    get stats() { return live.stats; },
    // For checking (5.18e, ui/views.js): go('…#@46.1545,8.9868,219a,174h,90t' | '46.1545, 8.9868' |
    // { lat, lon, height or above, heading, tilt, walk }) and wait until it has loaded; look(heading, tilt); the view
    // now (with its link); wait until nothing is loading.
    go: (where, options) => views.go(where, options),
    look: (heading, tilt) => views.look(heading, tilt),
    view: () => views.view(),
    // What the report key copies (ui/report.js).
    report: async () => (await report.make()).text,
    settled: (options) => views.settled(options),
    // Every railway line within `within` metres of a point, in the tubes and in the open, with each one's offset right
    // of the tube's spine (5.18g: where the tracks meet at a portal).
    lines: (lon, lat, within = 60) => render.request('lines', { lon, lat, within }, undefined, { timeout: 8000 }),
  });

  const sendSize = () => render.send('resize', viewportSize());
  new ResizeObserver(sendSize).observe(document.documentElement);
  addEventListener('resize', sendSize);
  // Leaving the page (a reload, the app's own update, closing it): the render thread stops drawing first.
  addEventListener('pagehide', () => render.send('stop'));

  console.info('[swissgpu]', {
    gpu: info.gpu, adapter: info.adapter, features: info.features, blockCompression: info.bc,
    gpuTimestamps: info.timestamps, wasm: info.wasm,
    threads: `${info.codecThreads} decode (${info.spawnMode})`,
    adapters: registry.all.map((a) => a.id),
    terrainServices: info.services,
    imagery: info.imagery,
  });

  boot.done();
}

/**
 * Where to begin: the last place you were, a home you pinned, or whatever the
 * adapter suggests. Each falls back to the next, so a cleared browser or a
 * saved position in a country that is no longer registered still starts well.
 */
function startingCamera() {
  // A view link opened (5.18e: the address bar keeps one, so a reload comes back to it too).
  const linked = Views.startFrom(registry);
  if (linked) { startLink = location.hash; return linked; }
  if (settings.get('spawn') === 'last') {
    const saved = session.camera(registry);
    if (saved) return saved;
  }
  const home = settings.get('home');
  if (home && registry.forPoint(home.lon, home.lat)) {
    return { lon: home.lon, lat: home.lat, height: home.height, yaw: home.yaw ?? 0, pitch: -0.28 };
  }
  const fallback = registry.all.find((a) => a.home)?.home;
  if (!fallback) throw new Error('No adapter declares a home, and nothing was saved.');
  return { lon: fallback.lon, lat: fallback.lat, height: fallback.height, pitch: -0.28 };
}

function wireInterface(render, canvasEl) {
  const hint = document.getElementById('lock-hint');
  const crosshair = document.getElementById('crosshair');

  // Opening the menu hands the mouse back, keeping fullscreen; closing it
  // leaves the next click on the view (or E) to take it again.
  const menu = new Menu(settings, {
    // Like E: the mouse is freed, fullscreen and the keyboard lock stay.
    onOpen: () => input.freeMouse(),
  });
  const pressAction = (action) => {
    if (action === 'menu') menu.toggle();
    else if (action === 'readout') settings.set('showTelemetry', !settings.get('showTelemetry'));
    else if (action === 'perf') settings.set('showPerf', !settings.get('showPerf'));
    else if (action === 'link') views.copy().catch((err) => toast.show(`No link: ${err.message}`));
    else if (action === 'report') report.copy().catch((err) => toast.show(`No report: ${err.message}`));
  };

  perf = new PerfPanel({
    onPause: (on) => render.send('pause-streaming', { on }),
    onClose: () => settings.set('showPerf', false),
    context: () => ({ settings: settings.snapshot(), info: live.info }),
  });
  settings.on('showPerf', (v) => perf.visible(v));
  perf.visible(settings.get('showPerf'));

  const input = new InputBridge(canvasEl, render, {
    bindings: settings.get('keybinds'),
    captureKeys: settings.get('captureKeys'),
    doubleTapMs: settings.get('doubleTapMs'),
    onAction: pressAction,
    onLockChange(locked) {
      hint.hidden = locked;
      crosshair.hidden = !locked;
      // Taking the mouse back (E, a click, a pick) is going back to the view.
      if (locked) menu.toggle(false);
    },
  });
  settings.on('captureKeys', (v) => input.setCapture(v));
  settings.on('doubleTapMs', (v) => input.setDoubleTap(v));
  settings.on('keybinds', (v) => { input.setBindings(v); showKeyHint(hint, v); });
  showKeyHint(hint, settings.get('keybinds'));

  // The press actions also work with the mouse free, except while typing.
  addEventListener('keydown', (e) => {
    // Not twice: with the mouse taken, the input bridge acted on it already
    // (and may have just freed the mouse, as opening the menu does).
    if (document.pointerLockElement || e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
    const binds = settings.get('keybinds');
    for (const action of ['menu', 'readout', 'perf', 'link', 'report']) {
      if ((binds[action] || []).includes(e.code)) { e.preventDefault(); pressAction(action); }
    }
  });

  settings.on('showTelemetry', (v) => readout.visible(v));
  settings.on('units', (v) => readout.setUnits(v));
  settings.on('*', (value, id) => render.send('setting', { id, value }));
  readout.visible(settings.get('showTelemetry'));
  readout.setUnits(settings.get('units'));

  settings.onAction('setHome', () => {
    if (!live.camera) return;
    const { lon, lat, height, yaw } = live.camera;
    settings.set('home', { lon, lat, height, yaw });
  });

  new Search(registry, {
    view: () => live.view,
    onPick(place) {
      // A flight there (engine/flight/), clear of everything on the way,
      // arriving facing the way you were at the same height above the ground
      // (a walker lands on the ground and walks on); where there is no
      // terrain it says why. With the flight turned off in Settings, there at
      // once. The pick is a click or Enter, a user gesture, so the mouse can
      // go straight back to the camera. A view link pasted (5.18e): there at
      // once, looking as it was.
      if (place.view) views.go(place.view).catch((err) => toast.show(err.message));
      else {
        render.send('flyto', {
          lon: place.lon, lat: place.lat,
          elevation: Number.isFinite(place.elevation) ? place.elevation : null,
          label: place.label,
          instant: !settings.get('flyToResults'),
        });
      }
      if (settings.get('pickTakesMouse')) input.takeMouse();
    },
  });
}

/* The strip along the bottom, from the current key table. It shows while
 * the mouse is free. */
function showKeyHint(el, binds) {
  const k = (action) => (binds[action] || []).filter(Boolean).map(keyLabel)[0] || '—';
  const move = ['forward', 'left', 'back', 'right'].map(k).join('');
  const pointer = (binds.pointer || []).filter(Boolean).map(keyLabel)[0];
  const parts = [
    pointer ? [`Click or ${pointer}`, 'take the mouse'] : ['', 'Click to start'],
    [move.length === 4 ? move : `${k('forward')} ${k('left')} ${k('back')} ${k('right')}`, 'move'],
    [k('up'), 'jump / up'],
    [k('down'), 'down'],
    [`${k('up')} ×2`, 'walk / fly'],
    [k('airplane'), 'airplane'],
    [k('sprint'), 'run'],
    ['Scroll', 'speed'],
    [k('menu'), 'settings'],
    ...(pointer ? [[pointer, 'free the mouse']] : []),
    ['Esc', 'release'],
  ];
  el.replaceChildren();
  parts.forEach(([key, what], i) => {
    if (i) el.append(' · ');
    const span = document.createElement('span');
    if (key) { const b = document.createElement('b'); b.textContent = key; span.append(b, ` ${what}`); }
    else span.textContent = what;
    el.append(span);
  });
}

function onStats(stats) {
  live.stats = stats;
  live.camera = stats.camera;
  live.view = stats.view;
  updateCredits(stats.view);
  session.record(stats.camera);
  views?.onStats(stats);
  readout.update(stats);
  perf?.update(stats);
}

/** Whoever's data is on screen gets named, and only while it is. */
let creditsShown = '';
function updateCredits(view) {
  if (!view) return;
  const credits = registry.credits(view);
  const key = credits.map((c) => c.label).join('|');
  if (key === creditsShown) return;
  creditsShown = key;

  const el = document.getElementById('attribution');
  el.replaceChildren();
  credits.forEach((c, i) => {
    if (i) el.append(' · ');
    if (!c.url) { el.append(c.label); return; }
    const a = document.createElement('a');
    a.href = c.url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = c.label;
    el.append(a);
  });
}

/* Where an error came from: the file and line of its first stack frame, so a
 * screenshot of the message says where to look. */
function whereIn(stack) {
  const m = /([\w.-]+\.js):(\d+):\d+/.exec(String(stack || ''));
  return m ? ` at ${m[1]}:${m[2]}` : '';
}

function viewportSize() {
  return {
    width: document.documentElement.clientWidth,
    height: document.documentElement.clientHeight,
    dpr: Math.min(devicePixelRatio || 1, 2),
  };
}

function buildReadout(info) {
  readout.row('mode', 'motion');
  readout.row('position', 'position');
  readout.row('altitude', 'altitude');
  readout.row('look', 'heading · tilt');
  readout.row('ground', 'above ground');
  readout.row('speed', 'speed');
  readout.row('tiles', 'terrain');
  readout.row('levels', 'detail');
  readout.row('buildings', 'buildings');
  readout.row('imagery', 'imagery');
  readout.row('sharpest', 'sharpest');
  readout.row('roads', 'roads & rails');
  readout.rule();
  readout.row('fps', 'frames');
  readout.row('cpu', 'work');
  readout.row('worst', 'late frames');
  readout.row('gpu', 'gpu');
  readout.rule();
  readout.row('res', 'buffer');
  readout.row('heap', 'wasm heap');
  readout.row('device', 'device');
  // Which delivery is running (5.17e: two of his screenshots on 5.17d showed what only 5.17c built).
  readout.row('build', 'build');

  readout.set('device', info.gpu.length > 26 ? `${info.gpu.slice(0, 25)}…` : info.gpu);
  readout.set('build', BUILD);
}
