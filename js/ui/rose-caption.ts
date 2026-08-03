/**
 * Rose Caption
 * Plate line for the rose (bottom-left, desktop only via CSS). Set once from
 * 'rosechange' when the bloom finishes opening; the specimen never changes
 * after that, so there is nothing to announce.
 *
 * The caption only ever reveals in response to a rosechange, so if the mesh
 * fails to load it stays hidden rather than captioning an empty hero.
 */

import type { RoseSpec } from '../webgl/rose-params';
import type { RoseChangeDetail, SceneController } from '../webgl/scene-controller';

interface RoseCaptionDeps {
  sceneController: SceneController | null;
}

export function initRoseCaption(deps: RoseCaptionDeps): () => void {
  const caption = document.querySelector<HTMLElement>('[data-rose-caption]');
  const speciesEl = document.querySelector<HTMLElement>('[data-rose-species]');
  const labelEl = document.querySelector<HTMLElement>('[data-rose-label]');

  if (!caption || !speciesEl || !labelEl) return () => {};

  const ac = new AbortController();

  let spec: RoseSpec | null = deps.sceneController?.currentSpec ?? null;

  const setText = (): void => {
    if (!spec) return;
    speciesEl.textContent = spec.caption;
    labelEl.textContent = `ROSA · ${spec.plate}`;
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
      spec = e.detail.spec;
      setText();

      if (e.detail.isRevealing) {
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
