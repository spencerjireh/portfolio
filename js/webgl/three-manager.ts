/**
 * Three.js Manager
 *
 * Renders the sculpted rose twice a frame and composites both onto the page:
 *
 *   1. PLATE   -- the bloom into a low-res G-buffer (one texel per 2px dither
 *                 cell), which the composite thresholds through the blue-noise
 *                 screen onto a sky; see shaders/dither.ts.
 *   2. DIAGRAM -- the same bloom, same pose, through shaders/diagram.ts into a
 *                 full-res target, which the composite reads as a line drawing.
 *   3. COMPOSITE -- one quad over the canvas: sky and print inside the plate
 *                 figure, hairlines inside the diagram figure, paper elsewhere.
 *
 * The figures are DOM boxes (index.html, [data-plate-figure] and
 * [data-diagram-figure]); the canvas is their sibling, absolute inside the
 * plate page, so their rects are measured against the canvas and never move
 * with scroll. Each figure's box decides its target's size and its camera's
 * aspect, and the fit solve frames the bloom against the box, not the viewport.
 *
 * The bloom arrives asynchronously from assets/rose.glb (see rose-mesh.ts). The
 * page renders immediately without it -- an empty scene prints bare sky -- so
 * the first frame, and therefore the page reveal, never waits on the fetch.
 */

import * as THREE from 'three';
import { loadRoseAsset, type RoseAsset } from './rose-mesh';
import { FALLBACK_SPEC, FIT, gustEnvelope, PAPER, POSE, PRECESS, type RoseSpec, TILT, WIND } from './rose-params';
import { diagramShader } from './shaders/diagram';
import { createScreenTexture, ditherShader } from './shaders/dither';
import { roseShader } from './shaders/rose';
import { SCREENS, type ScreenName } from './shaders/screens.generated';
import { createSkyTexture } from './sky-texture';

interface ThreeManagerConfig {
  canvas: HTMLCanvasElement;
  isMobile: boolean;
}

/** A figure's content box in canvas pixels, top-left origin. Zero size = absent. */
interface FigureRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const NO_RECT: FigureRect = { left: 0, top: 0, width: 0, height: 0 };

// Dither cell size in CSS pixels. Fixed regardless of DPR so the stipple
// reads identically on 1x and 3x displays.
const DOT_SCALE = 2;
// The screen the plate ships through: blue noise, chosen in the 2026-09-03
// screen study over Bayer, clustered-dot and line screens for the legibility of
// the silhouette and the wedge. bayer8 stays registered as the baseline;
// setScreen (rose-probe) swaps at runtime.
const DEFAULT_SCREEN: ScreenName = 'noise64';

// Fallback silhouette reach, used only until the mesh lands. The real value is
// baked into the glb (extras.rose.radialExtent) rather than measured by hand.
const ROSE_EXTENT_FALLBACK = 1.0;
// Scale before the first fit runs. Any value works -- applyFit overwrites it as
// soon as the figure has a size -- but a plausible one avoids a first-frame pop.
const PRELOAD_SCALE = 0.62;
/** Azimuths sampled per profile point. Radial error between samples is 1-cos(pi/n), 0.2% here. */
const PHI_STEPS = 48;
/** Model-space slack for the breeze, which moves vertices outside the baked hull. */
const HULL_PAD = 0.02;

// glTF is Y-up, but the whole scene hierarchy assumes the bloom axis is +Z:
// spinGroup.rotation.z is "spin about the disc normal" and ROLL_Z is a roll
// about the view axis. Rx(+90 deg) maps +Y to +Z, so one rotation on the mesh
// keeps every downstream transform's meaning intact.
const GLTF_Y_UP_TO_Z_UP = Math.PI / 2;

// A long lens, not a wide one. At 35mm-equivalent from 3 units the near guard
// petals magnified 1.36x against the bloom's centre -- a wide-angle bulge, the
// opposite of what an engraved plate looks like. Near/far are tight around a
// bloom of radius ~1 at this distance. Both cameras share these.
const CAMERA_FOV = 18;
const CAMERA_NEAR = 3.0;
const CAMERA_FAR = 9.0;
const CAMERA_DIST = 6;

export class ThreeManager {
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  isMobile: boolean;
  hasWebGL = false;

  // Rose scene. roseGroup carries the tilt/fit-scale, spinGroup carries the
  // z-spin, and the single bloom lives inside the spinning frame.
  roseScene: THREE.Scene;
  /** Frames the plate. Aspect follows the plate figure's raster. */
  plateCamera: THREE.PerspectiveCamera;
  /** Frames the diagram: same lens, own aspect, zoomed to the diagram figure. */
  diagramCamera: THREE.PerspectiveCamera;
  roseGroup: THREE.Group;
  spinGroup: THREE.Group;
  /** Null until the baked mesh lands. Everything that touches it must guard. */
  roseMesh: THREE.Mesh | null = null;
  roseMaterial: THREE.ShaderMaterial;
  /** The diagram G-buffer material. Shares roseMaterial's uniforms object. */
  diagramMaterial: THREE.ShaderMaterial;
  /** Resolves once the bloom is in the scene; rejects if the asset never arrives. */
  readonly roseReady: Promise<void>;
  private plateLUT: THREE.DataTexture | null = null;
  private currentSpec: RoseSpec = FALLBACK_SPEC;
  /**
   * (radius, axis) silhouette hull, both poses, post-normalization. A flat disc
   * until the mesh lands. This is the only extent the fit reads.
   */
  private profile: number[][] = [
    [ROSE_EXTENT_FALLBACK, 0],
    [0, 0],
  ];

  // Composite pass
  ditherScene: THREE.Scene;
  ditherCamera: THREE.OrthographicCamera;
  ditherMaterial: THREE.ShaderMaterial;
  private ditherMesh: THREE.Mesh;
  private screenTexture: THREE.DataTexture;
  private screenName: ScreenName = DEFAULT_SCREEN;
  private skyTexture: THREE.DataTexture;
  plateTarget: THREE.WebGLRenderTarget | null = null;
  diagramTarget: THREE.WebGLRenderTarget | null = null;

  // The figures, and where they are on the canvas
  private plateEl: HTMLElement | null;
  private diagramEl: HTMLElement | null;
  private plateRect: FigureRect = NO_RECT;
  private diagramRect: FigureRect = NO_RECT;

  // Pointer tilt, eased by the SceneController and folded into setPrecession.
  // tiltMax is live rather than read straight off TILT so the probe can retune
  // it without a rebuild; it is the value posedHull budgets against, so moving
  // it means re-solving the fit.
  private tiltX = 0;
  private tiltY = 0;
  tiltMax: number = TILT.MAX;

  // Resolves after the first composited frame hits the canvas
  readonly firstFrameRendered: Promise<void>;
  private resolveFirstFrame!: () => void;
  private hasRenderedFirstFrame = false;

  private resizeObserver: ResizeObserver;

  // The drawing buffer's current size. resize() skips setSize when the canvas
  // has not changed, because setting canvas.width to the same value still
  // clears the buffer -- so a figure-only reflow repaints without a blank.
  private lastCanvasWidth: number = 0;
  private lastCanvasHeight: number = 0;

  constructor(config: ThreeManagerConfig) {
    this.canvas = config.canvas;
    this.isMobile = config.isMobile;

    this.firstFrameRendered = new Promise<void>((resolve) => {
      this.resolveFirstFrame = resolve;
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: false,
      antialias: false,
      powerPreference: 'low-power',
    });
    this.hasWebGL = this.renderer.getContext() != null;

    // DPR intentionally fixed at 1: the drawing buffer matches CSS pixels so
    // dither dots keep the same physical size on high-density displays, and
    // so one diagram texel is one hairline pixel.
    this.renderer.setPixelRatio(1);

    // --- Rose scene ---
    this.roseScene = new THREE.Scene();
    // No background, and a zero clear alpha, so the targets clear to (0,0,0,0).
    // The rose writes a=1 into the plate target, which makes .a an exact
    // coverage mask for the probe's readback; the diagram's petal channel
    // relies on the background staying 0.
    this.roseScene.background = null;
    this.renderer.setClearAlpha(0);
    this.plateCamera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, CAMERA_NEAR, CAMERA_FAR);
    this.plateCamera.position.set(0, 0, CAMERA_DIST);
    this.diagramCamera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, CAMERA_NEAR, CAMERA_FAR);
    this.diagramCamera.position.set(0, 0, CAMERA_DIST);

    this.roseMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(roseShader.uniforms),
      vertexShader: roseShader.vertexShader,
      fragmentShader: roseShader.fragmentShader,
      side: THREE.DoubleSide,
    });
    // Depth tone is measured from the bloom's centre in VIEW space, which is
    // exactly where the camera is. Derived rather than repeated: moving the
    // camera without moving this drives every fragment's luma negative.
    this.roseMaterial.uniforms.u_depthRef.value = -CAMERA_DIST;
    // The diagram material shares the rose's uniforms OBJECT, so bloom, time,
    // gust and the plate LUT stay in sync with no extra code. Its own uniforms
    // are merged in; the rose program ignores the keys it does not declare.
    Object.assign(this.roseMaterial.uniforms, THREE.UniformsUtils.clone(diagramShader.uniforms));
    this.diagramMaterial = new THREE.ShaderMaterial({
      uniforms: this.roseMaterial.uniforms,
      vertexShader: roseShader.vertexShader,
      fragmentShader: diagramShader.fragmentShader,
      side: THREE.DoubleSide,
    });

    this.roseGroup = new THREE.Group();
    // ZYX so the Z roll applies after the X pitch -- a roll about the view
    // axis (silhouette attitude), not a spin offset about the disc normal
    this.roseGroup.rotation.order = 'ZYX';
    this.roseGroup.rotation.set(POSE.TILT_X, 0, POSE.ROLL_Z);
    this.roseGroup.position.set(0, FIT.SHIFT_Y, 0);
    this.roseGroup.scale.setScalar(PRELOAD_SCALE);
    this.spinGroup = new THREE.Group();
    this.roseGroup.add(this.spinGroup);
    this.roseScene.add(this.roseGroup);

    this.roseReady = loadRoseAsset().then((asset) => this.attachRose(asset));

    // --- Composite pass ---
    this.ditherScene = new THREE.Scene();
    this.ditherCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.ditherMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(ditherShader.uniforms),
      vertexShader: ditherShader.vertexShader,
      fragmentShader: ditherShader.fragmentShader,
    });
    const screen = createScreenTexture(DEFAULT_SCREEN);
    this.screenTexture = screen.texture;
    this.ditherMaterial.uniforms.tScreen.value = screen.texture;
    this.ditherMaterial.uniforms.u_screenSize.value = screen.size;
    this.skyTexture = createSkyTexture();
    this.ditherMaterial.uniforms.tSky.value = this.skyTexture;
    this.ditherMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.ditherMaterial);
    this.ditherScene.add(this.ditherMesh);

    this.plateEl = document.querySelector<HTMLElement>('[data-plate-figure]');
    this.diagramEl = document.querySelector<HTMLElement>('[data-diagram-figure]');

    // Initial size
    this.resize();

    // Webfont metrics reflow the caption and therefore the figures -- re-measure
    // once fonts land, and repaint if the first frame already went out.
    document.fonts?.ready.then(() => {
      this.updateFigureRects();
      if (this.hasRenderedFirstFrame) this.render();
    });

    // Observe the canvas AND the figures: CMS content and fonts reshape the
    // figures without touching the canvas. Every change goes through resize(),
    // which resizes the buffer only when the canvas itself moved: the rects are
    // measured in canvas pixels against gl_FragCoord, so a buffer left at the
    // old size under new rects would print the sky and the hairlines offset
    // from the borders. (An earlier mobile filter skipped small height changes
    // for the iOS toolbar; below 1024px the canvas sits in the in-flow plate
    // page and never follows the viewport, and above it the figures share the
    // page's height, so a changed canvas always means changed figures.)
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    if (this.plateEl) this.resizeObserver.observe(this.plateEl);
    if (this.diagramEl) this.resizeObserver.observe(this.diagramEl);
  }

  /**
   * Put the baked bloom in the scene. Called once, when the fetch resolves.
   */
  private attachRose(asset: RoseAsset): void {
    this.plateLUT = asset.plateLUT;
    this.roseMaterial.uniforms.u_plateLUT.value = asset.plateLUT;
    this.currentSpec = asset.spec;
    this.profile = asset.profile;

    const mesh = new THREE.Mesh(asset.geometry, this.roseMaterial);
    // Mesh's constructor calls updateMorphTargets(), which reads
    // geometry.morphAttributes -- so morphTargetInfluences is populated here
    // without any help from the material.
    mesh.rotation.x = GLTF_Y_UP_TO_Z_UP;
    // One always-onscreen object whose vertices the morph and the breeze push
    // outside any bounding volume we could compute. Culling it is pure risk.
    mesh.frustumCulled = false;
    this.spinGroup.add(mesh);
    this.roseMesh = mesh;

    // Start furled: the reveal opens it. Without this the bloom would pop in
    // fully open for one frame before the controller takes over.
    this.setBloomProgress(0);

    // The fit solve needs the real extents, which only exist now.
    this.applyFit();
    if (this.hasRenderedFirstFrame) this.render();
  }

  getRoseSpec(): RoseSpec {
    return this.currentSpec;
  }

  /**
   * Reassign one petal's ink at runtime. The plate table is a texture, so this
   * is a two-byte poke. Used by rose-probe.
   */
  setPetalPlate(petal: number, plate: number): void {
    const lut = this.plateLUT;
    if (!lut || petal < 0 || petal > 255) return;
    (lut.image.data as Uint8Array)[petal * 4] = plate;
    lut.needsUpdate = true;
  }

  /**
   * How much ink the plate carries, in [0, 1]. 1 is the full print, 0 bare
   * paper: the sky and the diagram erode on the same value. See u_printDensity
   * in shaders/dither.ts for why this screens rather than fades.
   *
   * Returns whether the value actually moved, so the caller can skip a render
   * on a demand-rendered (mobile) loop that is otherwise asleep.
   */
  setPrintDensity(d: number): boolean {
    const next = Math.max(0, Math.min(1, d));
    const uniform = this.ditherMaterial.uniforms.u_printDensity;
    if (uniform.value === next) return false;
    uniform.value = next;
    return true;
  }

  getPrintDensity(): number {
    return this.ditherMaterial.uniforms.u_printDensity.value as number;
  }

  /**
   * Print the plate through a different screen. Disposes the outgoing texture
   * rather than leaking one per swap. Returns whether anything changed. Used by
   * rose-probe for the screen study; the shipped default is DEFAULT_SCREEN.
   */
  setScreen(name: ScreenName): boolean {
    if (name === this.screenName || !(name in SCREENS)) return false;
    const screen = createScreenTexture(name);
    this.screenTexture.dispose();
    this.screenTexture = screen.texture;
    this.screenName = name;
    this.ditherMaterial.uniforms.tScreen.value = screen.texture;
    this.ditherMaterial.uniforms.u_screenSize.value = screen.size;
    return true;
  }

  getScreen(): ScreenName {
    return this.screenName;
  }

  /**
   * Bloom progress in [0, 1]: 0 is the furled bud, 1 the open flower.
   */
  setBloomProgress(p: number): void {
    const t = Math.max(0, Math.min(1, p));
    if (this.roseMesh?.morphTargetInfluences) {
      this.roseMesh.morphTargetInfluences[0] = 1 - t;
    }
    // Gates the breeze: a bud has nothing loose to flutter.
    this.roseMaterial.uniforms.u_bloom.value = t;
  }

  /**
   * Bloom spin (radians, about the tilted disc's own axis)
   */
  setRotation(rad: number): void {
    this.spinGroup.rotation.z = rad;
  }

  /**
   * Pointer tilt, radians, added to the pose by setPrecession. Eased on the
   * SceneController's clock; this only stores it. Budgeted in posedHull.
   */
  setTilt(x: number, y: number): void {
    this.tiltX = x;
    this.tiltY = y;
  }

  /**
   * Retune the tilt's peak (dev probe). The fit has to be re-solved: the swing
   * is budgeted inside posedHull, so a wider tilt buys its room by shrinking
   * the bloom, and skipping this would let it clip the figure's walls.
   */
  setTiltMax(max: number): void {
    this.tiltMax = Math.max(0, max);
    this.applyFit();
  }

  /**
   * Precession: walk the pose around a slow cone about the base tilt, so the
   * silhouette changes over a revolution instead of turning like a record on
   * a turntable. Desktop only -- on mobile the render loop sleeps when the
   * scene is at rest, and a permanently moving pose would never let it.
   *
   * This is the SOLE writer of roseGroup.rotation.x/.y, so the pointer tilt is
   * added here rather than fighting it from a second place. That is also why
   * the tilt cannot strand: on mobile and under reduced motion this never runs
   * and the pose stays at POSE.TILT_X / 0.
   */
  setPrecession(elapsedS: number): void {
    const phase = (2 * Math.PI * elapsedS) / PRECESS.PERIOD_S;

    // The nod trails the petals: air reaches the margins before the whole
    // bloom leans. Without the lag the two move as one and it reads as the
    // camera shaking rather than the flower being pushed.
    const nod = gustEnvelope(elapsedS - WIND.NOD_LAG_S) * WIND.NOD;

    this.roseGroup.rotation.x = POSE.TILT_X + PRECESS.AMPLITUDE * Math.sin(phase) + nod + this.tiltX;
    this.roseGroup.rotation.y = PRECESS.AMPLITUDE * Math.cos(phase) + nod * 0.6 + this.tiltY;
  }

  /**
   * Update the time uniforms: the rose's breeze and the sky's drift. Left at 0
   * on mobile and under reduced motion, so the demand-render loop can sleep
   * and a still page stays still.
   */
  updateTime(time: number): void {
    if (this.isMobile) return;
    this.roseMaterial.uniforms.u_time.value = time;
    this.roseMaterial.uniforms.u_windGust.value = gustEnvelope(time);
    this.ditherMaterial.uniforms.u_skyTime.value = time;
  }

  /**
   * Resize the renderer to the canvas if the canvas changed, then re-measure
   * the figures either way.
   */
  resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;

    if (width !== this.lastCanvasWidth || height !== this.lastCanvasHeight) {
      this.lastCanvasWidth = width;
      this.lastCanvasHeight = height;

      // false = don't set inline styles, CSS handles sizing
      this.renderer.setSize(width, height, false);

      // setSize hands back a black buffer, and on a paper page black shows if
      // anything presents it before the first frame (a zero-size figure makes
      // render() return early). Paper it now; the targets must still clear to
      // transparent black, so the clear colour goes straight back.
      if (!this.hasRenderedFirstFrame) {
        this.renderer.setClearColor(new THREE.Color(...PAPER), 1);
        this.renderer.clear();
        this.renderer.setClearColor(0x000000, 0);
      }
    }

    this.updateFigureRects();

    // A reallocated target leaves the canvas blank until something repaints.
    // The animation loop covers that on desktop, but under reduced motion
    // (one frame, no loop) and on mobile after the demand-render sleep there
    // is nothing to cover it.
    if (this.hasRenderedFirstFrame) this.render();
  }

  /** A figure's content box relative to the canvas, in whole pixels. */
  private measure(el: HTMLElement | null, canvasRect: DOMRect): FigureRect {
    if (!el) return NO_RECT;
    const r = el.getBoundingClientRect();
    const width = el.clientWidth;
    const height = el.clientHeight;
    if (width === 0 || height === 0) return NO_RECT;
    return {
      left: Math.round(r.left + el.clientLeft - canvasRect.left),
      top: Math.round(r.top + el.clientTop - canvasRect.top),
      width,
      height,
    };
  }

  /**
   * Hand the figures' boxes to the composite, reallocating a target when a
   * box changes size. Rects are canvas pixels: DPR is pinned to 1, so buffer
   * px are CSS px, and the plate's 2px cells anchor at the box's top-left.
   */
  private updateFigureRects(): void {
    const canvasRect = this.canvas.getBoundingClientRect();
    const plate = this.measure(this.plateEl, canvasRect);
    const diagram = this.measure(this.diagramEl, canvasRect);
    let refit = false;

    if (plate.width !== this.plateRect.width || plate.height !== this.plateRect.height) {
      this.plateTarget?.dispose();
      this.plateTarget = null;
      if (plate.width > 0) {
        // Low-res: each texel becomes one DOT_SCALE-px dither cell
        const lowW = Math.ceil(plate.width / DOT_SCALE);
        const lowH = Math.ceil(plate.height / DOT_SCALE);
        this.plateTarget = new THREE.WebGLRenderTarget(lowW, lowH, {
          magFilter: THREE.NearestFilter,
          minFilter: THREE.NearestFilter,
          depthBuffer: true,
        });
        this.ditherMaterial.uniforms.tPlate.value = this.plateTarget.texture;
        (this.ditherMaterial.uniforms.u_plateSize.value as THREE.Vector2).set(lowW, lowH);
        // The raster's aspect, not the box's: the last row may be a half cell.
        this.plateCamera.aspect = lowW / lowH;
        this.plateCamera.updateProjectionMatrix();
      }
      refit = true;
    }
    if (diagram.width !== this.diagramRect.width || diagram.height !== this.diagramRect.height) {
      this.diagramTarget?.dispose();
      this.diagramTarget = null;
      if (diagram.width > 0) {
        this.diagramTarget = new THREE.WebGLRenderTarget(diagram.width, diagram.height, {
          magFilter: THREE.NearestFilter,
          minFilter: THREE.NearestFilter,
          depthBuffer: true,
        });
        this.ditherMaterial.uniforms.tDiagram.value = this.diagramTarget.texture;
        this.diagramCamera.aspect = diagram.width / diagram.height;
        this.diagramCamera.updateProjectionMatrix();
      }
      refit = true;
    }

    this.plateRect = plate;
    this.diagramRect = diagram;
    const canvasH = this.canvas.clientHeight;
    (this.ditherMaterial.uniforms.u_plateRect.value as THREE.Vector4).set(
      plate.left,
      canvasH - plate.top,
      plate.width,
      plate.height,
    );
    (this.ditherMaterial.uniforms.u_diagramRect.value as THREE.Vector4).set(
      diagram.left,
      canvasH - diagram.top,
      diagram.width,
      diagram.height,
    );

    if (refit) this.applyFit();
  }

  /**
   * Half extents of a camera's view at the bloom plane (z = 0), in world units.
   */
  private halfExtents(camera: THREE.PerspectiveCamera): { halfW: number; halfH: number } {
    const halfH = Math.tan((camera.fov * Math.PI) / 360) * CAMERA_DIST;
    return { halfW: halfH * camera.aspect, halfH };
  }

  /**
   * Every silhouette point the bloom can reach, in the group's frame, over the
   * worst-case poses. Precession walks rotation.x and .y around a circle of
   * radius AMPLITUDE together, so the four corners of the enclosing square
   * contain every pose it reaches; the gust nod and the pointer tilt stack on
   * top of both.
   *
   * TILT.MAX belongs HERE and nowhere else. This is where a pose swing is paid
   * for: widening the swing shrinks the solved scale (~2.3% for 0.055 at the
   * desktop figure's aspect) and the bloom is framed at its tilted extremes
   * rather than clipping the figure's walls. Putting it in HULL_PAD instead
   * would be wrong -- that is model-space slack for the breeze, and it does not
   * scale with the pose. Verified against a 13x13 dense pose grid: the corners
   * still bound the widened box exactly, so four poses remain sufficient.
   */
  private posedHull(): THREE.Vector3[] {
    const swingX = PRECESS.AMPLITUDE + WIND.NOD + this.tiltMax;
    const swingY = PRECESS.AMPLITUDE + WIND.NOD * 0.6 + this.tiltMax;
    const poses: THREE.Matrix4[] = [];
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        // ROLL_Z must go through the matrix, not be folded into a scalar pitch:
        // it turns the projected silhouette in-plane, and on an elongated
        // silhouette that swings real width into the vertical budget.
        const euler = new THREE.Euler(POSE.TILT_X + sx * swingX, sy * swingY, POSE.ROLL_Z, 'ZYX');
        poses.push(new THREE.Matrix4().makeRotationFromEuler(euler));
      }
    }
    const points: THREE.Vector3[] = [];
    for (const [r0, u0] of this.profile) {
      // Inflate for the breeze, which pushes vertices outside the baked hull.
      const r = r0 + HULL_PAD;
      const u = u0 + Math.sign(u0 || 1) * HULL_PAD;
      for (let k = 0; k < PHI_STEPS; k++) {
        const phi = (k / PHI_STEPS) * Math.PI * 2;
        // In the group's frame the bloom axis is +Z and the profile radius sweeps XY.
        const lx = r * Math.cos(phi);
        const ly = r * Math.sin(phi);
        for (const m of poses) {
          points.push(new THREE.Vector3(lx, ly, u).applyMatrix4(m));
        }
      }
    }
    return points;
  }

  /**
   * Scale the bloom so the full rotating specimen stays inside the plate
   * figure, then zoom the diagram camera so the same bloom fills the diagram
   * figure. Called whenever a figure changes size, and again once the mesh
   * lands with its real extents.
   */
  private applyFit(): void {
    if (!this.plateTarget) return;
    const hull = this.posedHull();
    const dist = CAMERA_DIST;

    // Four walls, each an outward direction and the world-unit room between the
    // anchor and that wall. The figure's border is outside its content box, so
    // the only margin is FILL.
    const wallsFor = (camera: THREE.PerspectiveCamera) => {
      const { halfW, halfH } = this.halfExtents(camera);
      return [
        { name: 'top', nx: 0, ny: 1, room: halfH - FIT.SHIFT_Y },
        { name: 'bottom', nx: 0, ny: -1, room: halfH + FIT.SHIFT_Y },
        { name: 'right', nx: 1, ny: 0, room: halfW },
        { name: 'left', nx: -1, ny: 0, room: halfW },
      ];
    };

    let scale = Infinity;
    let winner = '';
    for (const v of hull) {
      for (const wall of wallsFor(this.plateCamera)) {
        const extent = wall.nx * v.x + wall.ny * v.y;
        // S <= room*d / (extent*d + room*z), from projecting (anchor + S*v)
        // and requiring it land inside the wall. A non-positive denominator
        // means this direction never binds.
        const den = extent * dist + wall.room * v.z;
        if (den <= 0) continue;
        const s = (wall.room * dist) / den;
        if (s < scale) {
          scale = s;
          if (import.meta.env.DEV) winner = wall.name;
        }
      }
    }
    if (!Number.isFinite(scale) || scale <= 0) return;
    const S = scale * FIT.FILL;
    this.roseGroup.scale.setScalar(S);

    // The diagram: same bloom, same scale, framed by zoom. Zoom rescales the
    // image without touching view-space geometry, so the depth and the wind
    // are identical in both passes. Same inequality, solved for zoom.
    if (this.diagramTarget) {
      let zoom = Infinity;
      for (const v of hull) {
        for (const wall of wallsFor(this.diagramCamera)) {
          const extent = wall.nx * v.x + wall.ny * v.y;
          if (extent <= 0) continue;
          const z = (wall.room * (dist - S * v.z)) / (S * extent * dist);
          if (z < zoom) zoom = z;
        }
      }
      if (Number.isFinite(zoom) && zoom > 0) {
        this.diagramCamera.zoom = zoom * FIT.FILL;
        this.diagramCamera.updateProjectionMatrix();
      }
    }

    // Depth window for the diagram's packed depth: the bloom's own reach
    // along the view axis, so 16 bits are spent where the folds are.
    let reach = 0;
    for (const v of hull) reach = Math.max(reach, v.length());
    const range = this.roseMaterial.uniforms.u_depthRange.value as [number, number];
    range[0] = dist - S * reach;
    range[1] = 2 * S * reach;

    // Which wall decided the size. The first thing to read when the bloom is
    // clipped or unexpectedly small.
    if (import.meta.env.DEV) {
      console.debug(
        `[rose] fit ${S.toFixed(4)} bound by ${winner}; diagram zoom ${this.diagramCamera.zoom.toFixed(3)}`,
      );
    }
  }

  /**
   * Render frame: plate pass, diagram pass, composite.
   */
  render(): void {
    if (!this.plateTarget) return;

    this.renderer.setRenderTarget(this.plateTarget);
    this.roseScene.overrideMaterial = null;
    this.renderer.render(this.roseScene, this.plateCamera);

    if (this.diagramTarget) {
      this.renderer.setRenderTarget(this.diagramTarget);
      this.roseScene.overrideMaterial = this.diagramMaterial;
      this.renderer.render(this.roseScene, this.diagramCamera);
      this.roseScene.overrideMaterial = null;
    }

    this.renderer.setRenderTarget(null);
    this.renderer.render(this.ditherScene, this.ditherCamera);

    if (!this.hasRenderedFirstFrame) {
      this.hasRenderedFirstFrame = true;
      this.resolveFirstFrame();
    }
  }

  /**
   * Clean up resources
   */
  dispose(): void {
    this.roseMesh?.geometry.dispose();
    this.roseMaterial.dispose();
    this.diagramMaterial.dispose();
    this.plateLUT?.dispose();
    this.ditherMesh.geometry.dispose();
    this.ditherMaterial.dispose();
    this.screenTexture.dispose();
    this.skyTexture.dispose();
    this.plateTarget?.dispose();
    this.diagramTarget?.dispose();

    this.resizeObserver.disconnect();
    this.renderer.dispose();
  }
}
