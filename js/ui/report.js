/* report.js — the report key (F4): what one sees, as plain text on the
 * clipboard, to paste where the fault is told. The link to the view and the
 * build; what is in the middle of the picture and where (engine/inspect.js);
 * how fast it runs and on what; the settings that are not the usual ones; the
 * last errors. Nothing personal is in it, and nothing is sent anywhere.
 */
import { BUILD } from '../build.js';
import { ITEMS } from '../core/settings.js';

const ERRORS_KEPT = 5, ERROR_LENGTH = 300;
const errors = [];

/** Keeps an error of any thread for the next report. */
export function noteError(text) {
  errors.push(`at ${Math.round(performance.now() / 1000)} s: ${String(text).slice(0, ERROR_LENGTH)}`);
  if (errors.length > ERRORS_KEPT) errors.shift();
}

const metres = (m) => `${Math.abs(m) < 100 ? Math.abs(m).toFixed(2) : Math.round(Math.abs(m))} m`;
const number = (v, digits = 1) => (Number.isFinite(v) ? v.toFixed(digits) : '?');

/** What the render thread found in the middle of the picture, in words. */
function describe(it) {
  if (!it) return 'not known';
  if (it.distance === null) return it.what;
  return [
    `${it.what}, ${metres(it.distance)} away, at ${it.lat.toFixed(6)},${it.lon.toFixed(6)}, height ${it.height.toFixed(2)} m`,
    it.tunnel && `tunnel ${it.tunnel.key}, ${metres(it.tunnel.wide)} wide, ${metres(it.tunnel.over)} ${it.tunnel.over < 0 ? 'under' : 'over'} its floor`,
    it.ground !== null && `${metres(it.ground)} ${it.ground < 0 ? 'under' : 'over'} the ground`,
    it.tile && `ground tile ${it.tile}`,
    it.built && `in the tile ${it.built}`,
  ].filter(Boolean).join('; ');
}

export class Report {
  /** @param live  the page's latest { stats, info } from the render thread */
  constructor({ render, views, settings, toast, live }) {
    Object.assign(this, { render, views, settings, toast, live });
  }

  #changedSettings() {
    return ITEMS.filter((item) => item.type !== 'button' && typeof item.default !== 'object' && this.settings.get(item.id) !== item.default)
      .map((item) => `${item.id} ${this.settings.get(item.id)}`).join(', ') || 'none';
  }

  /** { text, middle }: the whole report, and what is in the middle in words. */
  async make() {
    const [view, found] = await Promise.all([this.views.view(), this.render.request('inspect', null, undefined, { timeout: 5000 })]);
    const s = this.live.stats ?? {}, middle = describe(found);
    const text = [
      `World Viewer ${BUILD}: ${view.link}`,
      `In the middle: ${middle}`,
      `The eye: ${view.mode}, ${view.above === null ? '?' : metres(view.above)} over the ground`,
      `Speed: ${number(s.fps, 0)} frames a second, 99 in 100 within ${number(s.profile?.frame99)} ms; GPU ${number(s.gpu?.frame)} ms; ${s.width} × ${s.height}, `
        + `render scale ${s.renderScale}; ${this.live.info?.gpu ?? '?'}`,
      `Settings changed: ${this.#changedSettings()}`,
      `Errors: ${errors.join(' | ') || 'none'}`,
    ].join('\n');
    return { text, middle };
  }

  async copy() {
    const { text, middle } = await this.make();
    try {
      await navigator.clipboard.writeText(text);
      this.toast.show(`Report copied, ready to paste. In the middle: ${middle.split(';')[0]}`, 6000);
    } catch {
      console.log(text);
      this.toast.show('Copying was refused here; the report is in the browser\'s console.', 8000);
    }
  }
}
