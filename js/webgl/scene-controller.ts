/**
 * Scene Controller
 * Drives the single rose: the load bloom, ambient rotation, scroll spin-up.
 * The bloom never changes shape after it opens -- scroll's only job is
 * boosting the rotation.
 *
 * The mesh arrives asynchronously, so the controller starts in 'waiting' and
 * renders void until it lands. If it never lands, void is the final state and
 * the rest of the page is unaffected.
 */

import { type RoseSpec, SCROLL, TILT } from './rose-params';
import type { ThreeManager } from './three-manager';

interface SceneControllerOptions {
  /** Reduced motion: render a single settled frame, no bloom, no rotation */
  staticMode?: boolean;
}

/**
 * 'void' is the mesh having failed to arrive: bare sky is the final picture,
 * nothing is left to animate, and on mobile the loop may sleep on it exactly as
 * it would on 'settled'.
 */
type RevealState = 'waiting' | 'blooming' | 'settled' | 'void';

export type RoseChangeSource = 'init';

export interface RoseChangeDetail {
  spec: RoseSpec;
  source: RoseChangeSource;
  /**
   * True while the bloom is still opening. Nothing consumes it since the
   * diagram callouts were struck (2026-09-04) -- it was what held the letters
   * back while the bud was closed. Kept on the event as public state.
   */
  isRevealing: boolean;
}

const BLOOM_IN_DURATION = 2.6; // furled bud to open flower, seconds
/**
 * Time constant for the plate coming off the table and going back on. With
 * the 2% snap below, 0.13s puts a bare table at about half a second: slow
 * enough to read as the ink thinning out, fast enough that the last dust is
 * gone before the legend's type (readable at ~330ms) has been read.
 */
const DENSITY_TAU_S = 0.13;
/**
 * Below this the plate is bare and the ease snaps to its target. Not smaller,
 * because an exponential ease never quite arrives: the blue-noise screen's
 * lowest threshold is 1/255, so even at 1% ink the densest cells still light
 * one in a few hundred, a speckle that hung under the legend's type well after
 * it was readable. At 2% the snap removes a scatter of dots the eye reads as
 * the last of the ink going, not as a blink; on the way back it adds the last
 * 2% to a full print, which is invisible.
 */
const DENSITY_EPSILON = 0.02;
// One revolution every ~4 minutes: ambient drift you sense rather than
// watch; scroll boost stays the one kinetic moment
const ROTATION_SPEED = 0.025; // rad/s

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export class SceneController {
  threeManager: ThreeManager;
  staticMode: boolean;

  // Reveal state machine (load bloom only; the rose never re-blooms)
  private state: RevealState = 'waiting';
  private stateStart: number = 0;
  private rotation: number = 0;

  // How much ink the plate is carrying, and where it is headed. The plate comes
  // off the table when a record is set in its place; see plate-restrike.ts.
  private density: number = 1;
  private densityTarget: number = 1;

  // Pointer tilt: target from the pointer, current eased toward it in update()
  private tiltX = 0;
  private tiltY = 0;
  private tiltTargetX = 0;
  private tiltTargetY = 0;
  private tiltAbort: AbortController | null = null;

  // Scroll -> rotation boost (decays back to 1). On mobile, where the base
  // rotation is 0, scroll is the only thing that turns the rose.
  private rotationBoost: number = 1;
  private lastScrollY: number = 0;
  private lastScrollTime: number = 0;

  isAnimating: boolean;
  startTime: number;
  private lastFrameTime: number = 0;

  // Event handler reference for cleanup
  private scrollHandler: (() => void) | null = null;

  // Visibility change handler for background tab optimization
  private visibilityHandler: (() => void) | null = null;
  private wasAnimatingBeforeHidden: boolean = false;

  constructor(threeManager: ThreeManager, options: SceneControllerOptions = {}) {
    this.threeManager = threeManager;
    this.staticMode = options.staticMode ?? false;

    this.isAnimating = false;
    this.startTime = Date.now();

    this.setupScrollTracking();
    this.setupVisibilityHandling();
    this.setupPointerTilt();

    // Armed once, here rather than in start(), because start() is also the
    // mobile wake path and must stay idempotent.
    this.threeManager.roseReady.then(
      () => this.onRoseReady(),
      (error) => {
        // The hero stays void and the rest of the page is untouched. The
        // caption never reveals, because it only reveals on a rosechange that
        // will now never fire -- correct by construction. The state moves on
        // from 'waiting' so the mobile demand-render loop can sleep instead of
        // drawing a static sky at full rate for the life of the tab.
        console.error('[rose] mesh failed to load; hero will stay void', error);
        this.state = 'void';
      },
    );
  }

  /**
   * The bloom has landed. Open it -- or, under reduced motion, just show it.
   */
  private onRoseReady(): void {
    if (this.staticMode) {
      this.state = 'settled';
      this.applyProgress(1);
      this.threeManager.setRotation(0);
      this.threeManager.render();
      this.dispatchRoseChange(this.threeManager.getRoseSpec(), 'init', false);
      return;
    }

    this.state = 'blooming';
    this.stateStart = Date.now();
    this.applyProgress(0);
    this.dispatchRoseChange(this.threeManager.getRoseSpec(), 'init', true);
    // On mobile the loop may already have gone to sleep waiting for this.
    this.wake();
  }

  /**
   * The pointer tilts the bloom toward it. A rigid whole-body pose offset --
   * the one pointer coupling the 2px screen lets through; see TILT in
   * rose-params.ts for the four rounds that established that.
   *
   * Desktop mouse only. Under reduced motion and on mobile no listener binds,
   * and setPrecession -- the only writer of the pose -- never runs there
   * either, so the tilt cannot be left stranded at a non-zero value.
   *
   * Normalized against the VIEWPORT, not the plate figure: "toward the mouse"
   * means toward where the reader actually is, and at >=1024px the reader is
   * working the register on the left leaf while the plate stands on the right.
   * Note the consequence -- a reader who stays on the leaf holds the bloom
   * yawed left for most of a session, and only crossing to the recto swings it
   * back. That is the intended reading (the bloom attends to the reader), but
   * it means the visible range is the near half, not the full sweep.
   *
   * ny is measured DOWNWARD, matching clientY, not NDC. With Euler order 'ZYX'
   * and the base pose, a positive rotation.y turns the face toward screen right
   * and a positive rotation.x tips it toward screen bottom, so both terms are
   * added with a plus sign. Flip one and the bloom will shy away from the
   * pointer instead of facing it.
   */
  setupPointerTilt(): void {
    if (this.staticMode || this.threeManager.isMobile) return;

    this.tiltAbort = new AbortController();
    const { signal } = this.tiltAbort;

    window.addEventListener(
      'pointermove',
      (e: PointerEvent): void => {
        if (e.pointerType !== 'mouse') return;
        const halfW = window.innerWidth / 2;
        const halfH = window.innerHeight / 2;
        const nx = Math.max(-1, Math.min(1, (e.clientX - halfW) / halfW));
        const ny = Math.max(-1, Math.min(1, (e.clientY - halfH) / halfH));
        const max = this.threeManager.tiltMax;
        this.tiltTargetX = max * ny;
        this.tiltTargetY = max * nx;
      },
      { passive: true, signal },
    );

    // The pointer leaving the window and the window losing focus both send the
    // bloom home. Only the TARGET is set: the ease carries the current value,
    // so a tab hidden mid-swing resumes from where it froze rather than jumping.
    // pointerleave does not fire on window, hence documentElement.
    const home = (): void => {
      this.tiltTargetX = 0;
      this.tiltTargetY = 0;
    };
    document.documentElement.addEventListener('pointerleave', home, { signal });
    window.addEventListener('blur', home, { signal });
  }

  /**
   * Scroll feeds the rotation boost. Velocity is peak-held on the event and
   * decays in update().
   */
  setupScrollTracking(): void {
    if (this.staticMode) return;

    this.lastScrollY = window.scrollY;
    this.lastScrollTime = Date.now();

    this.scrollHandler = (): void => {
      const now = Date.now();
      const dt = Math.max((now - this.lastScrollTime) / 1000, 1 / 240);
      const velocity = Math.abs(window.scrollY - this.lastScrollY) / dt; // px/s
      this.lastScrollY = window.scrollY;
      this.lastScrollTime = now;

      const targetBoost = Math.min(SCROLL.BOOST_MAX, 1 + velocity * SCROLL.ROT_GAIN);
      this.rotationBoost = Math.max(this.rotationBoost, targetBoost);

      // Mobile demand rendering: the spin-up needs frames
      if (this.threeManager.isMobile) this.wake();
    };
    window.addEventListener('scroll', this.scrollHandler, { passive: true });
  }

  /**
   * Set up visibility change handling for background tab optimization
   */
  setupVisibilityHandling(): void {
    this.visibilityHandler = () => {
      if (document.hidden) {
        this.wasAnimatingBeforeHidden = this.isAnimating;
        if (this.isAnimating) {
          this.stop();
        }
      } else {
        if (this.wasAnimatingBeforeHidden && !this.isAnimating) {
          this.start();
        }
      }
    };

    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  /**
   * Take the plate off the table, or put it back: 1 is the full print, 0 a
   * bare table. Eased in update() so it rides the loop that is already running
   * rather than starting a second one.
   */
  setPlateDensity(target: number): void {
    this.densityTarget = Math.max(0, Math.min(1, target));

    // Reduced motion gets the end state and one frame, no ramp.
    if (this.staticMode) {
      this.density = this.densityTarget;
      this.threeManager.setPrintDensity(this.density);
      this.threeManager.render();
      return;
    }

    // The mobile loop sleeps once the scene settles, so the ease needs frames
    // asked for explicitly.
    this.wake();
  }

  /** True once the plate has finished arriving at whatever it was asked for. */
  private get densityAtRest(): boolean {
    return Math.abs(this.density - this.densityTarget) < DENSITY_EPSILON;
  }

  /** Public snapshot for UI modules that init after events already fired */
  get isSettled(): boolean {
    return this.state === 'settled';
  }

  get currentSpec(): RoseSpec {
    return this.threeManager.getRoseSpec();
  }

  /** True once a bloom actually exists on screen. */
  get hasRose(): boolean {
    return this.state === 'blooming' || this.state === 'settled';
  }

  private dispatchRoseChange(spec: RoseSpec, source: RoseChangeSource, isRevealing: boolean): void {
    window.dispatchEvent(
      new CustomEvent<RoseChangeDetail>('rosechange', {
        detail: { spec, source, isRevealing },
      }),
    );
  }

  private applyProgress(p: number): void {
    this.threeManager.setBloomProgress(p);
  }

  /**
   * Update loop
   */
  update(): void {
    const now = Date.now();
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.1);
    this.lastFrameTime = now;
    const elapsed = (now - this.stateStart) / 1000;

    switch (this.state) {
      case 'waiting':
      case 'void':
        // Nothing in the scene. The frame below still renders, and prints sky.
        break;
      case 'blooming': {
        const t = Math.min(elapsed / BLOOM_IN_DURATION, 1);
        this.applyProgress(easeInOutCubic(t));
        if (t >= 1) {
          this.state = 'settled';
          this.dispatchRoseChange(this.threeManager.getRoseSpec(), 'init', false);
        }
        break;
      }
      case 'settled': {
        // Boost decays back toward 1; on mobile the base term is zero so
        // scroll is the only rotation source
        this.rotationBoost = 1 + (this.rotationBoost - 1) * Math.exp(-dt / SCROLL.DECAY_TAU_S);
        const rate = this.threeManager.isMobile ? this.rotationBoost - 1 : this.rotationBoost;
        this.rotation += dt * ROTATION_SPEED * rate;
        break;
      }
    }

    // The plate coming off the table, or going back on. Runs in every state:
    // a reader can reach a row while the load bloom is still opening, and the
    // plate has to answer that rather than wait for the bloom to finish.
    if (!this.densityAtRest) {
      this.density += (this.densityTarget - this.density) * (1 - Math.exp(-dt / DENSITY_TAU_S));
      if (this.densityAtRest) this.density = this.densityTarget;
      this.threeManager.setPrintDensity(this.density);
    }

    this.threeManager.setRotation(this.rotation);
    // Desktop only: the mobile loop sleeps when the scene is at rest, and a
    // pose that never stops moving would keep it awake forever
    if (!this.threeManager.isMobile) {
      // The pointer tilt rides the same clock as the plate density above, and
      // must be handed over BEFORE setPrecession, which is what applies it.
      const k = 1 - Math.exp(-dt / TILT.TAU_S);
      this.tiltX += (this.tiltTargetX - this.tiltX) * k;
      this.tiltY += (this.tiltTargetY - this.tiltY) * k;
      this.threeManager.setTilt(this.tiltX, this.tiltY);

      this.threeManager.setPrecession((now - this.startTime) / 1000);
    }

    this.threeManager.updateTime((now - this.startTime) / 1000);

    this.threeManager.render();

    // Mobile demand rendering: sleep only after the frame above has landed,
    // and only when the scene is at rest -- which now includes the plate, or
    // the loop would doze off mid-fade and leave the print half-inked.
    const atRest = this.state === 'settled' || this.state === 'void';
    if (this.threeManager.isMobile && atRest && this.rotationBoost - 1 < 0.02 && this.densityAtRest) {
      this.stop();
    }
  }

  /**
   * Ensure the loop is running (after a mobile demand-render stop)
   */
  private wake(): void {
    if (!this.isAnimating && !document.hidden) {
      this.start();
    }
  }

  /**
   * Start animation loop (or render the single static frame)
   */
  start(): void {
    if (this.staticMode) {
      // One frame now so the canvas isn't blank and firstFrameRendered resolves
      // on the existing schedule. It prints void; onRoseReady paints the bloom.
      this.threeManager.setRotation(0);
      this.threeManager.render();
      return;
    }

    if (this.isAnimating) return;

    this.isAnimating = true;
    this.lastFrameTime = Date.now();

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

    if (this.scrollHandler) {
      window.removeEventListener('scroll', this.scrollHandler);
    }
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    this.tiltAbort?.abort();
  }
}
