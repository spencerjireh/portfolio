/**
 * Taking the plate off the table.
 *
 * The register's rows no longer open a card. They set the record as a LEGEND in
 * the void, where the rose is printed -- so the rose has to get out of the way.
 * This module is the join between the two: it listens for the `recordchange`
 * the legend dispatches and pulls the ink out of the plate, then puts it back
 * when the table is clear again.
 *
 * It listens rather than being called, because everything three.js is behind a
 * dynamic import (js/webgl/boot.ts) and the legend has to set with or without
 * it. If this module never loads, the legend still works -- it just sets over a
 * plate that stays printed, which is the pre-existing behaviour rather than a
 * broken one.
 */

import type { RecordChangeDetail } from '../ui/detail-panel';
import { TABLE_QUERY } from '../utils';
import type { SceneController } from './scene-controller';

/** Full print: the specimen alone on the table. */
const INK_FULL = 1;

/**
 * What the plate carries while a record is up.
 *
 * Zero, so the table is genuinely bare and the legend has the void to itself.
 * An earlier plan left the plate at ~0.2 as a ghost printing under the type --
 * a plate showing through a thin sheet -- and the whole apparatus for it is
 * still here: raise this and the specimen comes back at that density, screened
 * rather than faded, with the dither structure intact. It is one number because
 * it is worth being able to try again.
 */
const INK_UNDER_LEGEND = 0;

export function initPlateRestrike(sceneController: SceneController): () => void {
  const ac = new AbortController();
  // The plate only comes off where there is a table. Below the desktop
  // breakpoint the legend is not a legend at all -- it is the second sheet,
  // covering the void completely -- so there is nothing to clear, and fading a
  // hidden rose would only wake the demand-rendered loop for no picture.
  const onTable = window.matchMedia(TABLE_QUERY);

  /**
   * Whether a record is currently set on the table. Seeded from the legend
   * itself rather than assumed clear: this module binds only once the three.js
   * chunk lands, and a reader who opened a row before that has already
   * dispatched a `recordchange` to nobody.
   */
  let occupied = document.querySelector('[data-detail-panel]')?.classList.contains('is-visible') ?? false;

  const apply = (): void => {
    sceneController.setPlateDensity(occupied && onTable.matches ? INK_UNDER_LEGEND : INK_FULL);
  };

  window.addEventListener(
    'recordchange',
    ((e: CustomEvent<RecordChangeDetail>) => {
      // Preview and pinned are the same instruction to the plate: something is
      // set where the rose was. What separates them is the reader's place on
      // the leaf, which is the legend's business, not the table's.
      occupied = e.detail.state !== 'closed';
      apply();
    }) as EventListener,
    { signal: ac.signal },
  );

  // Crossing the breakpoint with a record up would otherwise strand the plate:
  // blank on a narrow viewport that has no legend over it, or printed under a
  // legend that has just appeared.
  onTable.addEventListener('change', apply, { signal: ac.signal });

  apply();

  return () => ac.abort();
}
