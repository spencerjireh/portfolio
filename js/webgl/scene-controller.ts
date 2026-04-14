/**
 * Scene Controller
 * Manages section transitions, mouse tracking, and color updates
 * Mouse position controls Kuwahara filter reveal
 */

import { PAINTINGS, type ThreeManager } from './three-manager';

interface MousePos {
  x: number;
  y: number;
}

export class SceneController {
  threeManager: ThreeManager;
  mousePos: MousePos;
  targetMousePos: MousePos;
  prevMousePos: MousePos;
  mouseLerp: number;
  isMouseActive: boolean;
  moveIntensity: number;
  targetMoveIntensity: number;
  isAnimating: boolean;
  lastFrameTime: number;
  startTime: number;

  // Idle state - using setInterval for reliable cross-tab timing
  idleTimeout: number = 15000; // 15s
  lastActivityTime: number = Date.now();
  isIdle: boolean = false;
  idleStartTime: number = 0;
  idleCheckInterval: number | null = null;

  // Painting cycle
  currentPaintingIndex: number = 0;
  totalPaintings: number = PAINTINGS.length;

  // Mouse event handler references for cleanup
  private mouseMoveHandler: ((e: MouseEvent) => void) | null = null;
  private mouseEnterHandler: (() => void) | null = null;
  private mouseLeaveHandler: (() => void) | null = null;
  private scrollHandler: (() => void) | null = null;

  // Visibility change handler for background tab optimization
  private visibilityHandler: (() => void) | null = null;
  private wasAnimatingBeforeHidden: boolean = false;

  // Wash transition
  isWashTransitioning: boolean = false;
  washProgress: number = 0;
  washStartTime: number = 0;
  washDuration: number = 6000; // 6s watercolor wash

  constructor(threeManager: ThreeManager) {
    this.threeManager = threeManager;

    this.mousePos = { x: 0.5, y: 0.5 };
    this.targetMousePos = { x: 0.5, y: 0.5 };
    this.prevMousePos = { x: 0.5, y: 0.5 };
    this.mouseLerp = 0.1;
    this.isMouseActive = false;
    this.moveIntensity = 0;
    this.targetMoveIntensity = 0;

    this.isAnimating = false;
    this.lastFrameTime = Date.now();
    this.startTime = Date.now();

    // Set up event listeners
    this.setupMouseTracking();
    this.setupIdleDetection();
    this.setupVisibilityHandling();
  }

  /**
   * Set up mouse tracking (controls Kuwahara reveal)
   */
  setupMouseTracking(): void {
    if (this.threeManager.isMobile) return;

    const onActivity = (): void => {
      this.lastActivityTime = Date.now();
      if (this.isIdle) {
        this.exitIdleState();
      }
    };

    this.mouseMoveHandler = (e: MouseEvent): void => {
      if (this.threeManager.isMobile) return;
      this.targetMousePos.x = e.clientX / window.innerWidth;
      this.targetMousePos.y = 1.0 - e.clientY / window.innerHeight;
      this.isMouseActive = true;
      onActivity();
    };

    this.mouseEnterHandler = () => {
      this.isMouseActive = true;
    };
    this.mouseLeaveHandler = () => {
      this.isMouseActive = false;
    };

    window.addEventListener('mousemove', this.mouseMoveHandler, { passive: true });
    document.addEventListener('mouseenter', this.mouseEnterHandler, { passive: true });
    document.addEventListener('mouseleave', this.mouseLeaveHandler, { passive: true });
  }

  /**
   * Set up idle detection using setInterval
   * Runs even when tab is hidden - reliable cross-tab timing
   */
  setupIdleDetection(): void {
    if (this.threeManager.isMobile) return;

    // Scroll counts as activity: keep the painting stable while reading.
    this.scrollHandler = (): void => {
      this.lastActivityTime = Date.now();
      if (this.isIdle) this.exitIdleState();
    };
    window.addEventListener('scroll', this.scrollHandler, { passive: true });

    // Check idle state every 500ms - works even when tab is hidden
    this.idleCheckInterval = window.setInterval(() => {
      const now = Date.now();
      const timeSinceActivity = now - this.lastActivityTime;

      // Enter idle state after timeout
      if (timeSinceActivity > this.idleTimeout && !this.isIdle) {
        this.isIdle = true;
        this.idleStartTime = now;
      }

      // Trigger next painting after another timeout period of idle
      if (this.isIdle && !this.isWashTransitioning) {
        const idleDuration = now - this.idleStartTime;
        if (idleDuration > this.idleTimeout) {
          this.triggerNextPainting();
        }
      }
    }, 500);
  }

  /**
   * Set up visibility change handling for background tab optimization
   * Pauses animation when tab is hidden to save CPU/battery
   */
  setupVisibilityHandling(): void {
    this.visibilityHandler = () => {
      if (document.hidden) {
        // Tab hidden - pause animation
        this.wasAnimatingBeforeHidden = this.isAnimating;
        if (this.isAnimating) {
          this.stop();
        }
      } else {
        // Tab visible - resume if was running
        if (this.wasAnimatingBeforeHidden && !this.isAnimating) {
          this.start();
        }
      }
    };

    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  /**
   * Exit idle state - called on mouse activity
   */
  exitIdleState(): void {
    this.isIdle = false;
    this.lastActivityTime = Date.now();
  }

  /**
   * Trigger transition to next painting
   */
  triggerNextPainting(): void {
    if (this.isWashTransitioning) return;

    // Clear displacement buffer to prevent misalignment with new image
    this.threeManager.clearDisplacementBuffer();

    // Prepare next painting texture
    const nextIndex = (this.currentPaintingIndex + 1) % this.totalPaintings;
    this.threeManager.prepareNextPainting(nextIndex);

    // Randomize wash direction
    this.threeManager.randomizeWashAngle();

    this.isWashTransitioning = true;
    this.washProgress = 0;
    this.washStartTime = Date.now();
    this.currentPaintingIndex = nextIndex;

    // Broadcast transition state for UI feedback
    document.body.classList.add('is-painting-transitioning');

    // Dispatch painting change event with metadata
    const painting = PAINTINGS[nextIndex];
    window.dispatchEvent(
      new CustomEvent('paintingchange', {
        detail: {
          index: nextIndex,
          title: painting.title,
          artist: painting.artist,
          year: painting.year,
          isTransitioning: true,
        },
      }),
    );

    // Reset idle timer for next cycle
    this.idleStartTime = Date.now();
  }

  /**
   * Update wash transition animation
   */
  updateWashTransition(now: number): void {
    const elapsed = now - this.washStartTime;
    this.washProgress = Math.min(elapsed / this.washDuration, 1);

    // Update shader
    this.threeManager.updateWashProgress(this.washProgress);

    if (this.washProgress >= 1) {
      this.completeWashTransition();
    }
  }

  /**
   * Complete wash transition
   */
  completeWashTransition(): void {
    this.isWashTransitioning = false;
    this.washProgress = 0;

    // Swap textures in ThreeManager
    this.threeManager.completePaintingTransition(this.currentPaintingIndex);
    this.threeManager.updateWashProgress(0);

    // Broadcast transition state for UI feedback
    document.body.classList.remove('is-painting-transitioning');

    // Dispatch painting change complete event
    const painting = PAINTINGS[this.currentPaintingIndex];
    window.dispatchEvent(
      new CustomEvent('paintingchange', {
        detail: {
          index: this.currentPaintingIndex,
          title: painting.title,
          artist: painting.artist,
          year: painting.year,
          isTransitioning: false,
        },
      }),
    );
  }

  /**
   * Linear interpolation
   */
  lerp(start: number, end: number, t: number): number {
    return start + (end - start) * t;
  }

  /**
   * Update loop
   */
  update(): void {
    const now = Date.now();
    this.lastFrameTime = now;

    // Smooth mouse following
    this.mousePos.x = this.lerp(this.mousePos.x, this.targetMousePos.x, this.mouseLerp);
    this.mousePos.y = this.lerp(this.mousePos.y, this.targetMousePos.y, this.mouseLerp);

    // Calculate mouse movement speed
    const dx = this.mousePos.x - this.prevMousePos.x;
    const dy = this.mousePos.y - this.prevMousePos.y;
    const moveSpeed = Math.sqrt(dx * dx + dy * dy);

    // Update target intensity based on movement
    this.targetMoveIntensity = Math.min(moveSpeed * 50, 1.0);

    // Smooth the intensity (fast ramp up, slow decay)
    if (this.targetMoveIntensity > this.moveIntensity) {
      this.moveIntensity = this.lerp(this.moveIntensity, this.targetMoveIntensity, 0.3);
    } else {
      this.moveIntensity = this.lerp(this.moveIntensity, this.targetMoveIntensity, 0.05);
    }

    // Store previous position for next frame
    this.prevMousePos.x = this.mousePos.x;
    this.prevMousePos.y = this.mousePos.y;

    // Update wash transition animation (desktop only)
    if (!this.threeManager.isMobile && this.isWashTransitioning) {
      this.updateWashTransition(now);
    }

    // Update ThreeManager uniforms
    const elapsed = (now - this.startTime) / 1000;
    this.threeManager.updateTime(elapsed);
    this.threeManager.updateMouse(this.mousePos.x, this.mousePos.y);

    // Update displacement with mouse position and movement intensity
    this.threeManager.updateDisplacement(this.mousePos.x, this.mousePos.y, this.isMouseActive, this.moveIntensity);

    // Render
    this.threeManager.render();
  }

  /**
   * Start animation loop
   */
  start(): void {
    if (this.isAnimating) return;

    this.isAnimating = true;
    this.lastFrameTime = Date.now();

    // Dispatch initial painting info
    const painting = PAINTINGS[this.currentPaintingIndex];
    window.dispatchEvent(
      new CustomEvent('paintingchange', {
        detail: {
          index: this.currentPaintingIndex,
          title: painting.title,
          artist: painting.artist,
          year: painting.year,
          isTransitioning: false,
        },
      }),
    );

    const animate = (): void => {
      if (!this.isAnimating) return;

      this.update();
      requestAnimationFrame(animate);
    };

    animate();
  }

  /**
   * Stop animation loop
   */
  stop(): void {
    this.isAnimating = false;
  }

  /**
   * Clean up
   */
  dispose(): void {
    this.stop();

    if (this.idleCheckInterval) {
      clearInterval(this.idleCheckInterval);
    }

    // Remove mouse listeners
    if (this.mouseMoveHandler) {
      window.removeEventListener('mousemove', this.mouseMoveHandler);
    }
    if (this.mouseEnterHandler) {
      document.removeEventListener('mouseenter', this.mouseEnterHandler);
    }
    if (this.mouseLeaveHandler) {
      document.removeEventListener('mouseleave', this.mouseLeaveHandler);
    }

    if (this.scrollHandler) {
      window.removeEventListener('scroll', this.scrollHandler);
    }

    // Remove visibility listener
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
  }
}
