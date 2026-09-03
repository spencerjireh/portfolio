/**
 * The plate page
 *
 * The recto of the spread: the running head, the caption under the figures,
 * and the lettered callouts on the diagram. Set once from 'rosechange' when
 * the bloom finishes opening; the specimen never changes after that. The
 * callouts are written every frame by the WebGL side (ThreeManager.onCallouts)
 * and hidden while the bloom is still opening, because their centroids are
 * the open pose and a letter floating beside a bud would be wrong.
 *
 * The chrome's erosion when a record is up is pure CSS: body:has(.detail-panel
 * .is-visible) drives --dither-ink on .plate-chrome (components.css).
 */

import type { CalloutPoint } from '../webgl/diagram-callouts';
import type { RoseSpec } from '../webgl/rose-params';
import type { RoseChangeDetail, SceneController } from '../webgl/scene-controller';

interface PlatePageDeps {
  sceneController: SceneController | null;
}

export interface PlatePageHandle {
  setCallouts(points: CalloutPoint[]): void;
  dispose(): void;
}

/** 'PL. I' as the bake writes it -> 'Pl. I' for the running head, 'I' for the caption. */
function plateParts(plate: string): { head: string; numeral: string } {
  const m = /^pl\.?\s*(.+)$/i.exec(plate.trim());
  const numeral = m ? m[1] : plate;
  return { head: `Pl. ${numeral}`, numeral };
}

export function initPlatePage(deps: PlatePageDeps): PlatePageHandle {
  const page = document.querySelector<HTMLElement>('[data-plate-page]');
  const speciesEl = document.querySelector<HTMLElement>('[data-rose-species]');
  const labelEl = document.querySelector<HTMLElement>('[data-rose-label]');
  const codeEl = document.querySelector<HTMLElement>('[data-rose-code]');
  const callouts = new Map<string, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>('[data-callout]')) {
    callouts.set(el.dataset.callout ?? '', el);
  }

  if (!page) return { setCallouts: () => {}, dispose: () => {} };

  const ac = new AbortController();
  let revealing = false;

  const setText = (spec: RoseSpec): void => {
    const { head, numeral } = plateParts(spec.plate);
    if (speciesEl) speciesEl.textContent = spec.caption;
    if (labelEl) labelEl.textContent = head;
    if (codeEl) codeEl.textContent = `Plate ${numeral}`;
    page.setAttribute('aria-label', head);
  };

  // Seed from current state -- the settle event may have fired before this
  // module initialized (static mode, slow content load)
  if (deps.sceneController?.isSettled && deps.sceneController.currentSpec) {
    setText(deps.sceneController.currentSpec);
  }

  window.addEventListener(
    'rosechange',
    ((e: CustomEvent<RoseChangeDetail>) => {
      setText(e.detail.spec);
      revealing = e.detail.isRevealing;
      page.classList.toggle('is-revealing', revealing);
    }) as EventListener,
    { signal: ac.signal },
  );

  const setCallouts = (points: CalloutPoint[]): void => {
    for (const p of points) {
      const el = callouts.get(p.letter);
      if (!el) continue;
      const show = p.visible && !revealing;
      if (el.hidden === show) el.hidden = !show;
      if (!show) continue;
      el.style.setProperty('--x', `${(p.x * 100).toFixed(2)}%`);
      el.style.setProperty('--y', `${(p.y * 100).toFixed(2)}%`);
    }
  };

  return {
    setCallouts,
    dispose: () => ac.abort(),
  };
}
