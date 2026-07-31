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

    await loadingManager.waitForAssets(this.threeManager, contentReady);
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
