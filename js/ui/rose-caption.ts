/**
 * Rose Caption
 * Plate line for the rose (bottom-left, desktop only via CSS). Set once from
 * 'rosechange' when the load trace finishes; the specimen never changes after
 * that, so there is nothing to announce.
 */

import type { RoseParams } from '../webgl/rose-params';
import type { RoseChangeDetail, SceneController } from '../webgl/scene-controller';

interface RoseCaptionDeps {
  sceneController: SceneController | null;
}

export function initRoseCaption(deps: RoseCaptionDeps): () => void {
  const caption = document.querySelector<HTMLElement>('[data-rose-caption]');
  const equationEl = document.querySelector<HTMLElement>('[data-rose-equation]');
  const labelEl = document.querySelector<HTMLElement>('[data-rose-label]');

  if (!caption || !equationEl || !labelEl) return () => {};

  const ac = new AbortController();

  let params: RoseParams | null = deps.sceneController?.currentRose ?? null;

  const setText = (): void => {
    if (!params) return;
    equationEl.textContent = `φ = ½π·e^(−θ/${params.decay}π)`;
    labelEl.textContent = `ROSA · ${params.plate}`;
  };

  // Seed from current state -- the settle event may have fired before this
  // module initialized (static mode, slow content load)
  if (deps.sceneController?.isSettled) {
    setText();
    caption.classList.add('is-visible');
  }

  window.addEventListener(
    'rosechange',
    ((e: CustomEvent<RoseChangeDetail>) => {
      params = e.detail.params;
      setText();

      if (e.detail.isTracing) {
        caption.classList.add('is-transitioning');
      } else {
        caption.classList.remove('is-transitioning');
        caption.classList.add('is-visible');
      }
    }) as EventListener,
    { signal: ac.signal },
  );

  return () => ac.abort();
}
