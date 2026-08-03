/**
 * Main Entry Point
 * Initializes all systems: dithered rose WebGL scene, navigation, and animations
 */

import '../css/main.css';

import { loadContent } from './api/content-loader';
import { renderAllContent } from './api/renderers';
import { LoadingManager } from './loading-manager';
import { initChatWidget } from './ui/chat-widget';
import { initCopyEmail } from './ui/copy-email';
import { initDetailPanel } from './ui/detail-panel';
import { initNavigation } from './ui/navigation';
import { initRevealAnimations } from './ui/reveal-animations';
import { initRoseCaption } from './ui/rose-caption';
import { initSectionObserver } from './ui/section-observer';
import { initSkillsInteraction } from './ui/skills-interaction';
import { initSmoothScroll } from './ui/smooth-scroll';
import { detectMobile } from './utils';
import { SceneController } from './webgl/scene-controller';
import { ThreeManager } from './webgl/three-manager';

declare global {
  interface Window {
    portfolio: Portfolio;
  }
}

/**
 * How long the loader will hold for the rose mesh before revealing into void.
 * Short enough that a slow connection doesn't stall the page, long enough that
 * a normal one never shows an empty hero.
 */
const ROSE_REVEAL_BUDGET_MS = 1200;

class Portfolio {
  threeManager: ThreeManager | null = null;
  sceneController: SceneController | null = null;
  private disposers: (() => void)[] = [];

  constructor() {
    this.init();
  }

  init(): void {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => this.setup());
    } else {
      this.setup();
    }
  }

  async setup(): Promise<void> {
    const isMobile = detectMobile();
    const loadingManager = new LoadingManager();

    // Reduced motion: static mode renders one settled rose frame -- no trace,
    // no rotation
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.initWebGL(isMobile, prefersReducedMotion);

    const contentReady = contentPromise.then((bundle) => {
      try {
        if (bundle) {
          const contentDisposers = renderAllContent(bundle);
          this.disposers.push(...contentDisposers);
        }
      } catch (e) {
        console.warn('Content render failed, using hardcoded HTML:', e);
      }
    });

    await loadingManager.waitForAssets(this.threeManager, contentReady, this.roseRevealBudget());
    loadingManager.reveal();

    // Init UI modules -- collect dispose functions.
    // section-observer must init after content render (injected project sections).
    const navDispose = initNavigation();
    const revealDispose = initRevealAnimations();
    const scrollDispose = initSmoothScroll();
    const expDispose = initDetailPanel();
    const skillsDispose = initSkillsInteraction();
    const sectionDispose = initSectionObserver();
    const captionDispose = initRoseCaption({ sceneController: this.sceneController });
    const emailDispose = initCopyEmail();
    const chatDispose = initChatWidget();

    this.disposers.push(
      navDispose,
      revealDispose,
      scrollDispose,
      expDispose,
      skillsDispose,
      sectionDispose,
      captionDispose,
      emailDispose,
      chatDispose,
    );
  }

  /**
   * A BOUNDED wait on the rose mesh, so a fast fetch doesn't let the bloom pop
   * in just after the loader dismisses.
   *
   * Deliberately not the raw promise: waitForAssets races Promise.all against a
   * 5s timeout, so handing it an unbounded fetch would stall the entire page
   * reveal behind a hero asset on a slow connection. The catch matters too -- a
   * rejection inside Promise.all short-circuits it, which would dismiss the
   * loader early on exactly the failure where we least want surprises.
   */
  private roseRevealBudget(): Promise<unknown> {
    if (!this.threeManager) return Promise.resolve();
    return Promise.race([
      this.threeManager.roseReady.catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, ROSE_REVEAL_BUDGET_MS)),
    ]);
  }

  initWebGL(isMobile: boolean, staticMode: boolean): void {
    const canvas = document.getElementById('webgl-canvas') as HTMLCanvasElement | null;
    if (!canvas) {
      console.warn('WebGL canvas not found');
      return;
    }

    try {
      this.threeManager = new ThreeManager({
        canvas,
        isMobile,
      });

      if (this.threeManager.webglVersion === 0) {
        console.warn('WebGL not supported, using CSS fallback');
        canvas.style.display = 'none';
        return;
      }

      this.sceneController = new SceneController(this.threeManager, { staticMode });
      this.sceneController.start();

      // Print-tuning instrument. The dynamic import keeps it out of the
      // production bundle entirely rather than merely unreachable.
      if (import.meta.env.DEV) {
        const tm = this.threeManager;
        import('./webgl/rose-probe').then(({ installRoseProbe }) => installRoseProbe(tm));
      }
    } catch (error) {
      console.error('Failed to initialize WebGL:', error);
      canvas.style.display = 'none';
    }
  }

  dispose(): void {
    for (const fn of this.disposers) fn();
    this.sceneController?.dispose();
    this.threeManager?.dispose();
  }
}

const contentPromise = loadContent();
const portfolio = new Portfolio();
window.portfolio = portfolio;
