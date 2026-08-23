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

import { LEAN, PARALLAX, type RoseSpec, SCROLL } from './rose-params';
import type { ThreeManager } from './three-manager';

interface MousePos {
  x: number;
  y: number;
}

interface SceneControllerOptions {
  /** Reduced motion: render a single settled frame, no bloom, no rotation */
  staticMode?: boolean;
}

type RevealState = 'waiting' | 'blooming' | 'settled';

export type RoseChangeSource = 'init';

export interface RoseChangeDetail {
  spec: RoseSpec;
  source: RoseChangeSource;
  /** True while the bloom is still opening; the caption stays dimmed until it isn't. */
  isRevealing: boolean;
}

const BLOOM_IN_DURATION = 2.6; // furled bud to open flower, seconds
/**
 * Time constant for the plate coming off the table and going back on. ~0.16s
 * settles visually in a bit under half a second, which is slow enough to read
 * as the ink thinning out and fast enough that it never lags the legend's own
 * 420ms rise.
 */
const DENSITY_TAU_S = 0.16;
/** Below this the plate is bare and the ease can stop asking for frames. */
const DENSITY_EPSILON = 0.002;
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

  // Scroll -> rotation boost (decays back to 1). On mobile, where the base
  // rotation is 0, scroll is the only thing that turns the rose.
  private rotationBoost: number = 1;
  private lastScrollY: number = 0;
  private lastScrollTime: number = 0;

  // Scroll term of the table-depth parallax, eased so a jump scroll does not
  // snap the plate.
  private parallaxScroll: number = 0;

  // The hand: the bloom leans away from the pointer, sprung. Two axes,
  // mildly underdamped on purpose -- the settle's hint of overshoot is what
  // reads as physical rather than animated.
  private leanX: number = 0;
  private leanVelX: number = 0;
  private leanY: number = 0;
  private leanVelY: number = 0;

  // Mouse state (retained for the cursor-shimmer stretch)
  mousePos: MousePos;
  targetMousePos: MousePos;
  prevMousePos: MousePos;
  mouseLerp: number;
  isMouseActive: boolean;
  moveIntensity: number;
  targetMoveIntensity: number;

  isAnimating: boolean;
  startTime: number;
  private lastFrameTime: number = 0;

  // Mouse event handler references for cleanup
  private mouseMoveHandler: ((e: MouseEvent) => void) | null = null;
  private mouseEnterHandler: (() => void) | null = null;
  private mouseLeaveHandler: (() => void) | null = null;
  private scrollHandler: (() => void) | null = null;

  // Visibility change handler for background tab optimization
  private visibilityHandler: (() => void) | null = null;
  private wasAnimatingBeforeHidden: boolean = false;

  constructor(threeManager: ThreeManager, options: SceneControllerOptions = {}) {
    this.threeManager = threeManager;
    this.staticMode = options.staticMode ?? false;

    this.mousePos = { x: 0.5, y: 0.5 };
    this.targetMousePos = { x: 0.5, y: 0.5 };
    this.prevMousePos = { x: 0.5, y: 0.5 };
    this.mouseLerp = 0.1;
    this.isMouseActive = false;
    this.moveIntensity = 0;
    this.targetMoveIntensity = 0;

    this.isAnimating = false;
    this.startTime = Date.now();

    this.setupMouseTracking();
    this.setupScrollTracking();
    this.setupVisibilityHandling();

    // Armed once, here rather than in start(), because start() is also the
    // mobile wake path and must stay idempotent.
    this.threeManager.roseReady.then(
      () => this.onRoseReady(),
      (error) => {
        // The hero stays void and the rest of the page is untouched. The
        // caption never reveals, because it only reveals on a rosechange that
        // will now never fire -- correct by construction.
        console.error('[rose] mesh failed to load; hero will stay void', error);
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
   * Set up mouse tracking (cursor-shimmer stretch)
   */
  setupMouseTracking(): void {
    if (this.threeManager.isMobile || this.staticMode) return;

    this.mouseMoveHandler = (e: MouseEvent): void => {
      this.targetMousePos.x = e.clientX / window.innerWidth;
      this.targetMousePos.y = 1.0 - e.clientY / window.innerHeight;
      this.isMouseActive = true;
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
    return this.state !== 'waiting';
  }

  private dispatchRoseChange(spec: RoseSpec, source: RoseChangeSource, isRevealing: boolean): void {
    window.dispatchEvent(
      new CustomEvent<RoseChangeDetail>('rosechange', {
        detail: { spec, source, isRevealing },
      }),
    );
  }

  /**
   * Linear interpolation
   */
  lerp(start: number, end: number, t: number): number {
    return start + (end - start) * t;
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
        // Nothing in the scene yet. The frame below still renders, and prints void.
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
      this.threeManager.setPrecession((now - this.startTime) / 1000);
    }

    // Mouse smoothing (cursor-shimmer stretch)
    this.mousePos.x = this.lerp(this.mousePos.x, this.targetMousePos.x, this.mouseLerp);
    this.mousePos.y = this.lerp(this.mousePos.y, this.targetMousePos.y, this.mouseLerp);

    const dx = this.mousePos.x - this.prevMousePos.x;
    const dy = this.mousePos.y - this.prevMousePos.y;
    const moveSpeed = Math.sqrt(dx * dx + dy * dy);
    this.targetMoveIntensity = Math.min(moveSpeed * 50, 1.0);

    if (this.targetMoveIntensity > this.moveIntensity) {
      this.moveIntensity = this.lerp(this.moveIntensity, this.targetMoveIntensity, 0.3);
    } else {
      this.moveIntensity = this.lerp(this.moveIntensity, this.targetMoveIntensity, 0.05);
    }

    this.prevMousePos.x = this.mousePos.x;
    this.prevMousePos.y = this.mousePos.y;

    // Table depth: the camera travels with the pointer, so the litter shifts
    // against the fixed sheet (the bloom recovers most of it -- see
    // applyRoseOffset). Desktop only -- the mobile loop renders on demand and
    // a pose tied to the pointer would never let it sleep.
    if (!this.threeManager.isMobile && !this.staticMode) {
      const scrollTarget = Math.min(window.scrollY / window.innerHeight, 1) * PARALLAX.SCROLL_Y;
      this.parallaxScroll += (scrollTarget - this.parallaxScroll) * (1 - Math.exp(-dt / PARALLAX.SCROLL_TAU_S));
      this.threeManager.setParallax(
        (this.mousePos.x - 0.5) * 2 * PARALLAX.X,
        (this.mousePos.y - 0.5) * 2 * PARALLAX.Y + this.parallaxScroll,
      );

      // The hand's lean: the bloom tilts away from a pointer near it and
      // springs back. The target ramps through zero AT the anchor -- without
      // that, crossing the bloom's centre flips the direction at full
      // amplitude and the flower jitters -- and fades to nothing by LEAN.FAR,
      // so a pointer parked over the sheet leaves it alone. Semi-implicit
      // Euler; dt is clamped to 0.1 above, well inside stability. The
      // snap-to-zero matters: without it the spring asymptotes and the rest
      // frame never becomes byte-identical again.
      const anchor = this.threeManager.getRoseAnchorNdc();
      const aspect = window.innerWidth / window.innerHeight;
      const dx = (this.mousePos.x - anchor.x) * aspect;
      const dy = this.mousePos.y - anchor.y;
      const dist = Math.hypot(dx, dy);
      let targetX = 0;
      let targetY = 0;
      if (this.isMouseActive && dist > 1e-4) {
        const t = Math.min(Math.max((dist - LEAN.NEAR) / (LEAN.FAR - LEAN.NEAR), 0), 1);
        const falloff = 1 - t * t * (3 - 2 * t); // smoothstep NEAR..FAR, inverted
        const amp = LEAN.MAX * falloff * Math.min(dist / LEAN.NEAR, 1);
        // Away: pointer above the bloom tips the face down (+x), pointer to
        // the right turns it left (-y). Rotations about the view-plane axes.
        targetX = (amp * dy) / dist;
        targetY = (-amp * dx) / dist;
      }
      this.leanVelX += (LEAN.K * (targetX - this.leanX) - LEAN.C * this.leanVelX) * dt;
      this.leanX += this.leanVelX * dt;
      this.leanVelY += (LEAN.K * (targetY - this.leanY) - LEAN.C * this.leanVelY) * dt;
      this.leanY += this.leanVelY * dt;
      if (
        Math.abs(this.leanX) < 1e-3 &&
        Math.abs(this.leanVelX) < 1e-3 &&
        Math.abs(this.leanY) < 1e-3 &&
        Math.abs(this.leanVelY) < 1e-3 &&
        targetX === 0 &&
        targetY === 0
      ) {
        this.leanX = 0;
        this.leanVelX = 0;
        this.leanY = 0;
        this.leanVelY = 0;
      }
      this.threeManager.setLean(this.leanX, this.leanY);
    }

    this.threeManager.updateTime((now - this.startTime) / 1000);
    this.threeManager.updateDisplacement(this.mousePos.x, this.mousePos.y, this.isMouseActive, this.moveIntensity);

    this.threeManager.render();

    // Mobile demand rendering: sleep only after the frame above has landed,
    // and only when the scene is at rest -- which now includes the plate, or
    // the loop would doze off mid-fade and leave the print half-inked.
    if (this.threeManager.isMobile && this.state === 'settled' && this.rotationBoost - 1 < 0.02 && this.densityAtRest) {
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
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
  }
}
