/**
 * The plate page
 *
 * The recto of the spread: the running head, and the caption under the figures
 * naming the specimen and its plate. Set once from 'rosechange' when the bloom
 * finishes opening; the specimen never changes after that.
 *
 * The lettered callouts on the diagram were struck 2026-09-04 along with the
 * caption's key: with nothing keying them the letters explained nothing.
 *
 * The chrome's erosion when a record is up is pure CSS: body:has(.detail-panel
 * .is-visible) drives --dither-ink on .plate-chrome (components.css).
 */

import type { RoseSpec } from '../webgl/rose-params';
import type { RoseChangeDetail, SceneController } from '../webgl/scene-controller';

interface PlatePageDeps {
  sceneController: SceneController | null;
}

export interface PlatePageHandle {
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

  if (!page) return { dispose: () => {} };

  const ac = new AbortController();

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
    }) as EventListener,
    { signal: ac.signal },
  );

  return {
    dispose: () => ac.abort(),
  };
}
