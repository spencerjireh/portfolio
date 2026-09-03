/**
 * WebGL boot
 *
 * Everything that pulls in three.js lives behind this module so it lands in
 * its own chunk. main.ts imports it dynamically once the page has painted:
 * the rose is the heaviest asset on the page and the least urgent, and the
 * type must never wait on it.
 */

import { initPlatePage } from '../ui/plate-page';
import { initPlateRestrike } from './plate-restrike';
import { SceneController } from './scene-controller';
import { ThreeManager } from './three-manager';

export interface RoseHandle {
  dispose(): void;
}

export function bootRose(isMobile: boolean, staticMode: boolean): RoseHandle | null {
  const canvas = document.getElementById('webgl-canvas') as HTMLCanvasElement | null;
  if (!canvas) return null;

  try {
    const threeManager = new ThreeManager({ canvas, isMobile });

    if (!threeManager.hasWebGL) {
      canvas.style.display = 'none';
      return null;
    }

    const sceneController = new SceneController(threeManager, { staticMode });
    sceneController.start();

    const platePage = initPlatePage({ sceneController });
    threeManager.onCallouts = platePage.setCallouts;
    // The plate figure carries a flat sky in CSS until the first frame is
    // composited, so the box is never bare while three.js is still loading.
    threeManager.firstFrameRendered.then(() => {
      document.querySelector('[data-plate-page]')?.classList.add('is-printed');
    });

    // The legend is already bound from main.ts and already setting records;
    // this only teaches the plate to get out of their way.
    const restrikeDispose = initPlateRestrike(sceneController);

    // Print-tuning instrument; the dynamic import keeps it out of the
    // production bundle entirely rather than merely unreachable.
    if (import.meta.env.DEV) {
      import('./rose-probe').then(({ installRoseProbe }) => installRoseProbe(threeManager, sceneController));
    }

    return {
      dispose() {
        restrikeDispose();
        threeManager.onCallouts = null;
        platePage.dispose();
        sceneController.dispose();
        threeManager.dispose();
      },
    };
  } catch (error) {
    console.error('Failed to initialize WebGL:', error);
    canvas.style.display = 'none';
    return null;
  }
}
