/**
 * LoadingManager - Orchestrates asset loading and controls loader visibility
 */

import type { ThreeManager } from './webgl/three-manager';

export class LoadingManager {
  private loader: HTMLElement | null;
  private body: HTMLElement;
  private timeout = 5000;
  private minDisplayTime = 300;
  private startTime: number;
  private prefersReducedMotion: boolean;

  constructor() {
    this.loader = document.querySelector('.site-loader');
    this.body = document.body;
    this.startTime = performance.now();
    this.prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  async waitForAssets(threeManager: ThreeManager | null, ...extras: Promise<unknown>[]): Promise<void> {
    const promises: Promise<unknown>[] = [document.fonts.ready, this.waitForFirstFrame(), ...extras];

    if (threeManager) {
      promises.push(threeManager.firstFrameRendered);
    }

    await Promise.race([Promise.all(promises), this.timeoutPromise()]);

    await this.ensureMinDisplayTime();
  }

  private waitForFirstFrame(): Promise<void> {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve());
      });
    });
  }

  private timeoutPromise(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.timeout));
  }

  private async ensureMinDisplayTime(): Promise<void> {
    const elapsed = performance.now() - this.startTime;
    const remaining = this.minDisplayTime - elapsed;

    if (remaining > 0 && !this.prefersReducedMotion) {
      await new Promise((resolve) => setTimeout(resolve, remaining));
    }
  }

  reveal(): void {
    if (this.prefersReducedMotion) {
      this.loader?.classList.add('is-hidden');
      this.body.removeAttribute('data-loading');
      setTimeout(() => this.loader?.remove(), 0);
    } else {
      this.loader?.classList.add('is-hidden');
      this.body.removeAttribute('data-loading');
      setTimeout(() => this.loader?.remove(), 600);
    }
  }
}
