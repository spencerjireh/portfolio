/**
 * Three.js Manager
 * Renders the sculpted rose specimen into a low-res target, then quantizes it
 * to flat spot inks on void through an ordered Bayer 8x8 dither pass.
 * Two manual passes per frame -- no EffectComposer.
 *
 * The bloom arrives asynchronously from assets/rose.glb (see rose-mesh.ts). The
 * scene renders immediately without it -- an empty roseScene prints pure void --
 * so the first frame, and therefore the page reveal, never waits on the fetch.
 */

import * as THREE from 'three';
import { loadRoseAsset, type RoseAsset } from './rose-mesh';
import {
  FALLBACK_SPEC,
  gustEnvelope,
  PARALLAX,
  POSE,
  PRECESS,
  PUSH,
  type RoseSpec,
  SCATTER,
  WIND,
} from './rose-params';
import { extractFallenPetals } from './rose-scatter';
import { displacementShader } from './shaders/displacement';
import { createBayerTexture, createNeutralDisplacementTexture, ditherShader } from './shaders/dither';
import { roseShader } from './shaders/rose';

interface ThreeManagerConfig {
  canvas: HTMLCanvasElement;
  isMobile: boolean;
}

// Dither cell size in CSS pixels. Fixed regardless of DPR so the stipple
// reads identically on 1x and 3x displays.
const DOT_SCALE = 2;

const ROSE_CENTER_NDC_X = 0.691; // center of the right 62% (0.382 + 0.618/2)
const ROSE_SHIFT_Y = 0.05; // optical center sits a touch above geometric
// Fallback silhouette reach, used only until the mesh lands. The real value is
// baked into the glb (extras.rose.radialExtent) rather than measured by hand:
// the bake normalizes the bloom, so this stopped being a magic number and
// became a guarantee.
const ROSE_EXTENT_FALLBACK = 1.0;
// Scale before the first fit runs. Any value works -- applyFit overwrites it as
// soon as the canvas has a size -- but a plausible one avoids a first-frame pop.
const PRELOAD_SCALE = 0.62;

/**
 * How much of the available room the bloom claims. This is the ONLY size dial.
 *
 * It replaces the old ROSE_SCALE x FIT_MARGIN x MIN_FIT_SCALE arrangement, which
 * put two size controls in series behind a `min(1, ...)` cap and was therefore
 * non-monotone: past ROSE_SCALE ~0.645 the fit began to bind, nearExtent grew
 * superlinearly, and turning the dial up made the bloom SMALLER. One dial that
 * always means what it says is worth more than three that interact.
 */
const FILL = 0.94;
/**
 * Narrow viewports deliberately overflow. A fully-fitted bloom disappears behind
 * the stacked cards, so it bleeds past the edges and shows through the gaps --
 * this is what MIN_FIT_SCALE used to buy, stated as an intention instead of a floor.
 */
const FILL_NARROW = 1.06;
const NARROW_BREAKPOINT = 1024;
/** Right edge of the hero sheet, as a fraction of viewport width. Mirrors --column-ratio. */
const COLUMN_RATIO = 0.382;
/** Azimuths sampled per profile point. Radial error between samples is 1-cos(pi/n), 0.2% here. */
const PHI_STEPS = 48;
/** Model-space slack for the breeze, which moves vertices outside the baked hull. */
const HULL_PAD = 0.02;

// glTF is Y-up, but the whole scene hierarchy assumes the bloom axis is +Z:
// spinGroup.rotation.z is "spin about the disc normal" and ROLL_Z is a roll
// about the view axis. Rx(+90 deg) maps +Y to +Z, so one rotation on the mesh
// keeps every downstream transform's meaning intact.
const GLTF_Y_UP_TO_Z_UP = Math.PI / 2;

/**
 * Width of the decorative frame rule, in CSS pixels.
 *
 * Read from the custom property rather than duplicated, because it steps with
 * the breakpoints (css/layout.css). The fit insets by it: the frame is painted
 * over the canvas, so without this the bloom's edge tucks under the rule.
 */
function frameSizePx(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--frame-size');
  const px = Number.parseFloat(raw);
  return Number.isFinite(px) ? px : 0;
}

export class ThreeManager {
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  isMobile: boolean;

  // Rose scene. roseGroup carries the anchor/tilt/fit-scale, spinGroup
  // carries the z-spin, and the single bloom lives inside the spinning frame.
  roseScene: THREE.Scene;
  roseCamera: THREE.PerspectiveCamera;
  roseGroup: THREE.Group;
  spinGroup: THREE.Group;
  /** Null until the baked mesh lands. Everything that touches it must guard. */
  roseMesh: THREE.Mesh | null = null;
  roseMaterial: THREE.ShaderMaterial;
  /** Resolves once the bloom is in the scene; rejects if the asset never arrives. */
  readonly roseReady: Promise<void>;
  private plateLUT: THREE.DataTexture | null = null;
  private currentSpec: RoseSpec = FALLBACK_SPEC;
  /**
   * (radius, axis) silhouette hull, both poses, post-normalization. A flat disc
   * until the mesh lands. This is the only extent the fit reads -- the scalar
   * radial/axial extents still ship in extras for the bake report and as the
   * loader's fallback, but bounding by their product is a cylinder whose corner
   * no vertex occupies, which cost ~30% of the bloom's height.
   */
  private profile: number[][] = [
    [ROSE_EXTENT_FALLBACK, 0],
    [0, 0],
  ];

  // Fallen petals on the table (desktop only). Public because rose-probe hides
  // them during a measure -- they would otherwise pollute the bloom's stats.
  scatterMeshes: THREE.Mesh[] = [];
  private scatterMaterial: THREE.ShaderMaterial | null = null;
  /** The solved fit scale, kept so layoutScatter can size the litter with the bloom. */
  private fitScaleApplied = PRELOAD_SCALE;

  // The fit's solved anchor and the current parallax offset. applyRoseOffset
  // is the ONE writer of roseGroup.position.x/y, so a resize mid-parallax
  // cannot fight the pointer.
  private fitX = 0;
  private fitY = ROSE_SHIFT_Y;
  private parX = 0;
  private parY = 0;

  // Scratch for updatePush (avoids a per-frame allocation)
  private pushPoint = new THREE.Vector3();

  // Dither pass
  ditherScene: THREE.Scene;
  ditherCamera: THREE.OrthographicCamera;
  ditherMaterial: THREE.ShaderMaterial;
  private ditherMesh: THREE.Mesh;
  private bayerTexture: THREE.DataTexture;
  private neutralDisplacement: THREE.DataTexture;
  sceneTarget: THREE.WebGLRenderTarget | null = null;

  // Resolves after the first dithered frame hits the canvas
  readonly firstFrameRendered: Promise<void>;
  private resolveFirstFrame!: () => void;
  private hasRenderedFirstFrame = false;

  // Displacement ping-pong buffers (retained for the cursor-shimmer stretch;
  // the pass only runs when shimmerEnabled is true)
  shimmerEnabled = false;
  displacementTargetA!: THREE.WebGLRenderTarget;
  displacementTargetB!: THREE.WebGLRenderTarget;
  displacementScene!: THREE.Scene;
  displacementCamera!: THREE.OrthographicCamera;
  displacementMaterial!: THREE.ShaderMaterial;
  displacementMesh!: THREE.Mesh;
  currentDisplacementTarget: 'A' | 'B' = 'A';

  // Track WebGL support
  webglVersion: 1 | 2 | 0 = 0;

  // Canvas resize observer
  private resizeObserver: ResizeObserver;

  // Track canvas size for mobile resize filtering (iOS toolbar animation)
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

    // DPR intentionally fixed at 1: the drawing buffer matches CSS pixels so
    // dither dots keep the same physical size on high-density displays.
    this.renderer.setPixelRatio(1);

    // Detect WebGL version
    const gl = this.renderer.getContext();
    if (gl instanceof WebGL2RenderingContext) {
      this.webglVersion = 2;
    } else if (gl) {
      this.webglVersion = 1;
    }

    // --- Rose scene ---
    this.roseScene = new THREE.Scene();
    // No background, and a zero clear alpha, so the scene target clears to
    // (0,0,0,0). The rose writes a=1, which makes .a an exact coverage mask for
    // the probe's readback. Output is unchanged: the dither pass reads only .r,
    // and an uncovered texel has luma 0, which never passes a Bayer threshold.
    this.roseScene.background = null;
    this.renderer.setClearAlpha(0);
    // A long lens, not a wide one. At 35mm-equivalent from 3 units the near
    // guard petals magnified 1.36x against the bloom's centre -- a wide-angle
    // bulge, which is the opposite of what an engraved plate looks like. Same
    // framing (tan(9deg)*6 = 0.950 against tan(17.5deg)*3 = 0.946), magnification
    // down to 1.15x. Near/far are tight around a bloom of radius ~1 at this distance.
    this.roseCamera = new THREE.PerspectiveCamera(18, 1, 3.0, 9.0);
    this.roseCamera.position.set(0, 0, 6);

    // Geometry arrives from the bake. Level of detail is baked too, so there is
    // no longer a mobile/desktop mesh split -- the sculpt is budgeted well below
    // what the old parametric grid cost on either.
    this.roseMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(roseShader.uniforms),
      vertexShader: roseShader.vertexShader,
      fragmentShader: roseShader.fragmentShader,
      side: THREE.DoubleSide,
    });
    // Depth tone is measured from the bloom's centre in VIEW space, which is
    // exactly where the camera is. Deriving it rather than repeating the
    // literal: the shader's default was -3.0 because the camera used to sit at
    // z=3, and moving the camera without moving this drives every fragment's
    // luma negative -- the whole bloom renders black, with nothing to suggest
    // the camera was the cause.
    this.roseMaterial.uniforms.u_depthRef.value = -this.roseCamera.position.z;
    // PUSH owns the hand's numbers; the shader defaults only keep an
    // undriven material inert.
    this.roseMaterial.uniforms.u_pushRadius.value = PUSH.RADIUS;
    this.roseMaterial.uniforms.u_pushAmp.value = PUSH.AMP;
    this.roseGroup = new THREE.Group();
    // ZYX so the Z roll applies after the X pitch -- a roll about the view
    // axis (silhouette attitude), not a spin offset about the disc normal
    this.roseGroup.rotation.order = 'ZYX';
    this.roseGroup.rotation.set(POSE.TILT_X, 0, POSE.ROLL_Z);
    this.roseGroup.scale.setScalar(PRELOAD_SCALE);
    this.spinGroup = new THREE.Group();
    this.roseGroup.add(this.spinGroup);
    this.roseScene.add(this.roseGroup);

    this.roseReady = loadRoseAsset().then((asset) => this.attachRose(asset));

    // --- Dither pass ---
    this.ditherScene = new THREE.Scene();
    this.ditherCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.ditherMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(ditherShader.uniforms),
      vertexShader: ditherShader.vertexShader,
      fragmentShader: ditherShader.fragmentShader,
    });
    this.bayerTexture = createBayerTexture();
    this.neutralDisplacement = createNeutralDisplacementTexture();
    this.ditherMaterial.uniforms.tBayer.value = this.bayerTexture;
    this.ditherMaterial.uniforms.tDisplacement.value = this.neutralDisplacement;
    this.ditherMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.ditherMaterial);
    this.ditherScene.add(this.ditherMesh);

    // Displacement buffers (idle unless shimmer is enabled)
    this.initDisplacementBuffers();

    // Initial resize
    this.resize();

    // Webfont metrics shift the printed index's rect -- re-measure once
    // fonts land, and repaint if the first frame already went out
    document.fonts?.ready.then(() => {
      this.updateVoidRect();
      if (this.hasRenderedFirstFrame) this.render();
    });

    // Observe CSS-driven size changes (dvh shifts, orientation, window resize)
    // On mobile, skip height-only changes < 150px (iOS toolbar show/hide during scroll)
    // Width changes always pass through (orientation change)
    this.resizeObserver = new ResizeObserver(() => {
      if (this.isMobile) {
        const w = this.canvas.clientWidth;
        const h = this.canvas.clientHeight;
        if (w === this.lastCanvasWidth && Math.abs(h - this.lastCanvasHeight) < 150) return;
      }
      this.resize();
    });
    this.resizeObserver.observe(this.canvas);
  }

  /**
   * Initialize displacement ping-pong render targets (cursor-shimmer stretch)
   */
  initDisplacementBuffers(): void {
    const size = 512;

    const options: THREE.RenderTargetOptions = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
    };

    this.displacementTargetA = new THREE.WebGLRenderTarget(size, size, options);
    this.displacementTargetB = new THREE.WebGLRenderTarget(size, size, options);

    this.displacementScene = new THREE.Scene();
    this.displacementCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.displacementMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tPrevState: { value: null },
        u_mouse: { value: new THREE.Vector2(0.5, 0.5) },
        u_prevMouse: { value: new THREE.Vector2(0.5, 0.5) },
        u_brushSize: { value: 0.035 },
        u_expandRate: { value: 0.4 },
        u_fillRate: { value: 0.08 },
        u_waveSpeed: { value: 0.2 },
        u_waveDamping: { value: 0.95 },
        u_isActive: { value: 0.0 },
        u_moveIntensity: { value: 0.0 },
        u_resolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
        u_texelSize: { value: new THREE.Vector2(1 / 512, 1 / 512) },
        u_time: { value: 0.0 },
        u_imageAspect: { value: 1.0 },
      },
      vertexShader: displacementShader.vertexShader,
      fragmentShader: displacementShader.fragmentShader,
    });

    const geometry = new THREE.PlaneGeometry(2, 2);
    this.displacementMesh = new THREE.Mesh(geometry, this.displacementMaterial);
    this.displacementScene.add(this.displacementMesh);
  }

  /**
   * Render displacement pass with ping-pong buffering
   */
  renderDisplacementPass(): void {
    const source = this.currentDisplacementTarget === 'A' ? this.displacementTargetA : this.displacementTargetB;
    const target = this.currentDisplacementTarget === 'A' ? this.displacementTargetB : this.displacementTargetA;

    this.displacementMaterial.uniforms.tPrevState.value = source.texture;

    this.renderer.setRenderTarget(target);
    this.renderer.render(this.displacementScene, this.displacementCamera);
    this.renderer.setRenderTarget(null);

    this.currentDisplacementTarget = this.currentDisplacementTarget === 'A' ? 'B' : 'A';
  }

  /**
   * Get current displacement texture for sampling in the dither pass
   */
  getDisplacementTexture(): THREE.Texture {
    return this.currentDisplacementTarget === 'A' ? this.displacementTargetB.texture : this.displacementTargetA.texture;
  }

  /**
   * Clear displacement buffers
   */
  clearDisplacementBuffer(): void {
    this.renderer.setRenderTarget(this.displacementTargetA);
    this.renderer.clear();
    this.renderer.setRenderTarget(this.displacementTargetB);
    this.renderer.clear();
    this.renderer.setRenderTarget(null);
  }

  /**
   * Update displacement uniforms (cursor-shimmer stretch)
   */
  updateDisplacement(x: number, y: number, isActive: boolean, moveIntensity: number): void {
    if (this.isMobile) return;

    const currentMouse = this.displacementMaterial.uniforms.u_mouse.value;
    this.displacementMaterial.uniforms.u_prevMouse.value.set(currentMouse.x, currentMouse.y);

    this.displacementMaterial.uniforms.u_mouse.value.set(x, y);
    this.displacementMaterial.uniforms.u_isActive.value = isActive ? 1.0 : 0.0;
    this.displacementMaterial.uniforms.u_moveIntensity.value = moveIntensity;
  }

  /**
   * Half extents of the view frustum at the rose plane (z = 0), in world
   * units -- used by resize() to fit the bloom into the viewport.
   */
  getViewHalfExtents(): { halfW: number; halfH: number } {
    const dist = this.roseCamera.position.z;
    const halfH = Math.tan((this.roseCamera.fov * Math.PI) / 360) * dist;
    return { halfW: halfH * this.roseCamera.aspect, halfH };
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

    // Fallen petals, extracted from the bloom's own outer islands. Desktop
    // only: they exist to give the parallax its layers, and there is no
    // parallax (and no void to litter) on mobile.
    if (!this.isMobile) this.buildScatter(asset);

    // The fit solve needs the real extents, which only exist now.
    this.applyFit();
    if (this.hasRenderedFirstFrame) this.render();
  }

  /**
   * One cloned material for all the litter, diverging from the bloom's only
   * where a lone petal differs from a petal in a bloom: no depth lift (there
   * is no stack to separate), openRamp collapsed (recentred geometry no longer
   * measures distance from the bloom axis), a paper-twitch breeze instead of
   * the full flutter, and no push -- the hand moves the bloom, not the litter.
   * Same plate LUT: they are petals of THIS rose and print in its inks.
   */
  private buildScatter(asset: RoseAsset): void {
    const geometries = extractFallenPetals(asset.geometry, asset.plates, SCATTER.PETALS.length);
    if (geometries.length === 0) return;

    this.scatterMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(roseShader.uniforms),
      vertexShader: roseShader.vertexShader,
      fragmentShader: roseShader.fragmentShader,
      side: THREE.DoubleSide,
    });
    const u = this.scatterMaterial.uniforms;
    u.u_plateLUT.value = asset.plateLUT;
    u.u_depthRef.value = -this.roseCamera.position.z;
    u.u_bloom.value = 1;
    u.u_windAmp.value = SCATTER.WIND_AMP;
    u.u_depthLift.value = 0;
    u.u_openR0.value = 0;
    u.u_openR1.value = 0.001;
    // No crimson wedge either: the wedge paints the petal's buried base, and
    // on a petal lying face-up that base is in full view -- it printed as a
    // solid crimson shard, the largest flat ink on the table.
    u.u_wedgeStrength.value = 0;

    for (const geometry of geometries) {
      const mesh = new THREE.Mesh(geometry, this.scatterMaterial);
      // The breeze pushes vertices outside any precomputed bounds, same as
      // the bloom -- culling is pure risk.
      mesh.frustumCulled = false;
      mesh.visible = false; // layoutScatter decides
      this.roseScene.add(mesh);
      this.scatterMeshes.push(mesh);
    }
  }

  getRoseSpec(): RoseSpec {
    return this.currentSpec;
  }

  /**
   * Reassign one petal's ink at runtime. The plate table is a texture, so this
   * is a two-byte poke -- retuning the composition doesn't need a Blender round
   * trip until you want to keep the result. Used by rose-probe.
   */
  setPetalPlate(petal: number, plate: number): void {
    const lut = this.plateLUT;
    if (!lut || petal < 0 || petal > 255) return;
    (lut.image.data as Uint8Array)[petal * 4] = plate;
    lut.needsUpdate = true;
  }

  /**
   * How much ink the plate carries, in [0, 1]. 1 is the full print, 0 a bare
   * table. See u_printDensity in shaders/dither.ts for why this screens rather
   * than fades.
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
   * Bloom progress in [0, 1]: 0 is the furled bud, 1 the open flower.
   *
   * Replaces the old center-out drawRange trace, which depended on the index
   * buffer being emitted in theta-column order -- a property a sculpted mesh
   * has no reason to have. A flower opening is also the better image.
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
   * Precession: walk the pose around a slow cone about the base tilt, so the
   * silhouette changes over a revolution instead of turning like a record on
   * a turntable. Desktop only -- on mobile the render loop sleeps when the
   * scene is at rest, and a permanently moving pose would never let it.
   */
  setPrecession(elapsedS: number): void {
    const phase = (2 * Math.PI * elapsedS) / PRECESS.PERIOD_S;

    // The nod trails the petals: air reaches the margins before the whole
    // bloom leans. Without the lag the two move as one and it reads as the
    // camera shaking rather than the flower being pushed.
    const nod = gustEnvelope(elapsedS - WIND.NOD_LAG_S) * WIND.NOD;

    this.roseGroup.rotation.x = POSE.TILT_X + PRECESS.AMPLITUDE * Math.sin(phase) + nod;
    this.roseGroup.rotation.y = PRECESS.AMPLITUDE * Math.cos(phase) + nod * 0.6;
  }

  /**
   * Table-depth parallax: camera x/y offset, in world units. z is untouched,
   * so u_depthRef, getViewHalfExtents and the fit solve -- all of which read
   * only position.z -- never see it. No lookAt either: a pure translation is
   * the shift-lens parallax the depth illusion wants, and a compensating
   * rotation would re-couple the frustum to the fit. Amplitude is bounded by
   * PARALLAX in rose-params.ts, inside the fit's FILL slack.
   */
  setParallax(x: number, y: number): void {
    this.parX = x;
    this.parY = y;
    this.roseCamera.position.x = x;
    this.roseCamera.position.y = y;
    this.applyRoseOffset();
  }

  /**
   * The one place roseGroup.position.x/y is written: the fit's anchor plus
   * the bloom's ROSE_FOLLOW recovery of the camera shift. The bloom sits
   * nearly still under parallax while the fallen petals -- at real depths,
   * not counter-shifted -- carry the layering. A resize mid-parallax composes
   * anchor and offset atomically instead of fighting over the position.
   */
  private applyRoseOffset(): void {
    this.roseGroup.position.x = this.fitX + PARALLAX.ROSE_FOLLOW * this.parX;
    this.roseGroup.position.y = this.fitY + PARALLAX.ROSE_FOLLOW * this.parY;
  }

  /**
   * The hand's push: nx/ny are viewport fractions (bottom-left origin, like
   * the mouse tracking), push the spring value from scene-controller. The
   * pointer is dropped onto the z=0 bloom plane in world space -- the camera
   * translates but never rotates, so the frustum there is centred on camera
   * x/y -- then carried into MODEL space, which inverts the fit scale and this
   * frame's spin/precession along the way.
   */
  updatePush(nx: number, ny: number, push: number): void {
    if (this.isMobile || !this.roseMesh) return;
    const { halfW, halfH } = this.getViewHalfExtents();
    this.pushPoint.set(
      this.roseCamera.position.x + (nx - 0.5) * 2 * halfW,
      this.roseCamera.position.y + (ny - 0.5) * 2 * halfH,
      0,
    );
    // matrixWorld is otherwise one frame stale (the renderer updates it during
    // render), and the spin/precession for THIS frame have already been set.
    this.roseMesh.updateWorldMatrix(true, false);
    this.roseMesh.worldToLocal(this.pushPoint);
    (this.roseMaterial.uniforms.u_pushPoint.value as THREE.Vector3).copy(this.pushPoint);
    // The clamp is part of the slack budget (see PUSH in rose-params.ts): the
    // spring's internal overshoot stays internal.
    this.roseMaterial.uniforms.u_push.value = Math.max(PUSH.MIN, Math.min(PUSH.MAX, push));
  }

  /**
   * Update time uniform: drives the displacement simulation, and the rose's
   * own breeze and ink drift. Left at 0 on mobile and under reduced motion,
   * where the spatial half of both terms still varies.
   */
  updateTime(time: number): void {
    this.displacementMaterial.uniforms.u_time.value = time;

    // Desktop only, for the same reason precession is: the mobile loop sleeps
    // when the scene settles, so a breeze would either keep it awake forever
    // or freeze mid-gust and then jump when scroll wakes it.
    if (this.isMobile) return;
    this.roseMaterial.uniforms.u_time.value = time;
    this.roseMaterial.uniforms.u_windGust.value = gustEnvelope(time);
    // The litter breathes the same air, at its own (smaller) amplitude.
    if (this.scatterMaterial) {
      this.scatterMaterial.uniforms.u_time.value = time;
      this.scatterMaterial.uniforms.u_windGust.value = this.roseMaterial.uniforms.u_windGust.value;
    }
  }

  /**
   * Resize renderer, low-res dither target, and camera framing
   */
  resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;

    // Track for mobile resize filtering
    this.lastCanvasWidth = width;
    this.lastCanvasHeight = height;

    // false = don't set inline styles, CSS handles sizing
    this.renderer.setSize(width, height, false);

    // Low-res scene target: each texel becomes one DOT_SCALE-px dither cell
    const lowW = Math.ceil(width / DOT_SCALE);
    const lowH = Math.ceil(height / DOT_SCALE);
    this.sceneTarget?.dispose();
    this.sceneTarget = new THREE.WebGLRenderTarget(lowW, lowH, {
      magFilter: THREE.NearestFilter,
      minFilter: THREE.NearestFilter,
      depthBuffer: true,
    });
    this.ditherMaterial.uniforms.tScene.value = this.sceneTarget.texture;
    this.ditherMaterial.uniforms.u_lowResolution.value.set(lowW, lowH);
    this.updateVoidRect();

    this.roseCamera.aspect = width / height;
    this.roseCamera.updateProjectionMatrix();
    this.applyFit();

    this.displacementMaterial.uniforms.u_resolution.value.set(width, height);

    // resize() reallocates the scene target, which leaves the canvas blank
    // until something repaints. The animation loop covers that on desktop, but
    // under reduced motion (one frame, no loop) and on mobile after the
    // demand-render sleep there is nothing to cover it.
    if (this.hasRenderedFirstFrame) this.render();
  }

  /**
   * Anchor and scale the bloom so the full rotating specimen stays inside the
   * viewport -- a cropped bloom means petals sliding off-screen every
   * revolution. Called from resize(), and again once the mesh lands with its
   * real extents.
   */
  private applyFit(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;

    const narrow = width < NARROW_BREAKPOINT;
    // Center the bloom horizontally in the right 62% of the viewport.
    // On narrow (mobile) viewports the column layout stacks, so center instead.
    const centerNdcX = narrow ? 0.5 : ROSE_CENTER_NDC_X;
    const { halfW, halfH } = this.getViewHalfExtents();
    const px = (centerNdcX * 2 - 1) * halfW;
    this.fitX = px;
    this.fitY = ROSE_SHIFT_Y;
    this.applyRoseOffset();

    // The decorative frame is drawn over the canvas, so the fit has to know
    // about it or the bloom's top edge tucks under the rule.
    const frame = frameSizePx();
    const insetX = (frame / width) * 2 * halfW;
    const insetY = (frame / height) * 2 * halfH;

    // Four walls, each an outward direction and the world-unit room between the
    // anchor and that wall. The left one is new: at a steep tilt the bloom
    // becomes horizontally bound, and nothing used to stop it reaching into the
    // hero sheet -- only the right gap was ever measured.
    const columnEdgeX = narrow ? -halfW : (COLUMN_RATIO * 2 - 1) * halfW;
    const walls = [
      { name: 'top', nx: 0, ny: 1, room: halfH - insetY - ROSE_SHIFT_Y },
      { name: 'bottom', nx: 0, ny: -1, room: halfH - insetY + ROSE_SHIFT_Y },
      { name: 'right', nx: 1, ny: 0, room: halfW - insetX - px },
      { name: 'left', nx: -1, ny: 0, room: px - (columnEdgeX + insetX) },
    ];

    // Worst-case poses. Precession walks rotation.x and .y around a circle of
    // radius AMPLITUDE together, so the four corners of the enclosing square
    // contain every pose it reaches; the gust nod stacks on top of both.
    const swingX = PRECESS.AMPLITUDE + WIND.NOD;
    const swingY = PRECESS.AMPLITUDE + WIND.NOD * 0.6;
    const poses: THREE.Matrix4[] = [];
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        // ROLL_Z must go through the matrix, not be folded into a scalar pitch:
        // it turns the projected silhouette in-plane, and on an elongated
        // silhouette that swings real width into the vertical budget. Same
        // 'ZYX' order the pose itself uses, so the roll stays about the view axis.
        const euler = new THREE.Euler(POSE.TILT_X + sx * swingX, sy * swingY, POSE.ROLL_Z, 'ZYX');
        poses.push(new THREE.Matrix4().makeRotationFromEuler(euler));
      }
    }

    const dist = this.roseCamera.position.z;
    const v = new THREE.Vector3();
    let scale = Infinity;
    let winner = '';

    for (const [r0, u0] of this.profile) {
      // Inflate for the breeze, which pushes vertices outside the baked hull.
      const r = r0 + HULL_PAD;
      const u = u0 + Math.sign(u0 || 1) * HULL_PAD;
      for (let k = 0; k < PHI_STEPS; k++) {
        const phi = (k / PHI_STEPS) * Math.PI * 2;
        // glTF is Y-up but the mesh node maps +Y to +Z, so in the group's frame
        // the bloom axis is +Z and the profile radius sweeps XY.
        const lx = r * Math.cos(phi);
        const ly = r * Math.sin(phi);
        for (const m of poses) {
          v.set(lx, ly, u).applyMatrix4(m);
          for (const wall of walls) {
            if (wall.room <= 0) continue;
            const extent = wall.nx * v.x + wall.ny * v.y;
            // S <= room*d / (extent*d + room*z), from projecting
            // (anchor + S*v) and requiring it land inside the wall. A
            // non-positive denominator means this direction never binds.
            const den = extent * dist + wall.room * v.z;
            if (den <= 0) continue;
            const s = (wall.room * dist) / den;
            if (s < scale) {
              scale = s;
              if (import.meta.env.DEV) winner = `${wall.name} @ profile (${r0}, ${u0})`;
            }
          }
        }
      }
    }

    if (!Number.isFinite(scale) || scale <= 0) return;
    this.fitScaleApplied = scale * (narrow ? FILL_NARROW : FILL);
    this.roseGroup.scale.setScalar(this.fitScaleApplied);
    this.layoutScatter(narrow);

    // Which wall and which hull point decided the size. The first thing to read
    // when the bloom is clipped or unexpectedly small.
    if (import.meta.env.DEV) {
      console.debug(`[rose] fit ${this.fitScaleApplied.toFixed(4)} bound by ${winner}`);
    }
  }

  /**
   * Place the fallen petals. Positions are authored in screen space (SCATTER
   * in rose-params.ts) and resolved against the frustum at each petal's own
   * depth, so the layout survives any aspect; scale rides the solved fit so
   * the litter reads as petals of THIS bloom at every viewport. Narrow
   * viewports hide them -- the bloom centres and there is no void to litter.
   */
  private layoutScatter(narrow: boolean): void {
    if (this.scatterMeshes.length === 0) return;
    const { halfW, halfH } = this.getViewHalfExtents();
    const camZ = this.roseCamera.position.z;
    for (let i = 0; i < this.scatterMeshes.length; i++) {
      const mesh = this.scatterMeshes[i];
      const entry = SCATTER.PETALS[i % SCATTER.PETALS.length];
      if (narrow) {
        mesh.visible = false;
        continue;
      }
      // The frustum at depth z is the z=0 extents shrunk by (camZ - z)/camZ.
      const d = (camZ - entry.z) / camZ;
      mesh.position.set((entry.ndcX * 2 - 1) * halfW * d, (entry.ndcY * 2 - 1) * halfH * d, entry.z);
      mesh.rotation.set(entry.rot[0], entry.rot[1], entry.rot[2]);
      mesh.scale.setScalar(entry.scale * this.fitScaleApplied);
      mesh.visible = true;
    }
  }

  /**
   * Hand the rect of the type set on the table to the dither pass, so the rose
   * dissolves under it instead of colliding with it. Since the leaf absorbed
   * the navigation, the plate caption is the only type left out here.
   * Offscreen sentinel when it is hidden (below the desktop breakpoint).
   */
  private updateVoidRect(): void {
    const uniform = this.ditherMaterial.uniforms.u_voidRect.value as THREE.Vector4;
    const caption = document.querySelector('.rose-caption');
    // The caption is hidden with `visibility`, which still lays out — so ask
    // the computed style rather than trusting a non-empty rect.
    const shown = caption ? getComputedStyle(caption).visibility !== 'hidden' : false;
    const rect = shown ? caption?.getBoundingClientRect() : null;
    if (!rect || rect.width === 0 || rect.height === 0) {
      uniform.set(-1, -1, -1, -1);
      return;
    }
    // Same normalized space as the mouse tracking: viewport fraction,
    // Y flipped to the shader's bottom-left origin
    uniform.set(
      rect.left / window.innerWidth,
      1 - rect.bottom / window.innerHeight,
      rect.right / window.innerWidth,
      1 - rect.top / window.innerHeight,
    );
  }

  /**
   * Render frame: rose scene to low-res target, then dither pass to canvas
   */
  render(): void {
    if (!this.sceneTarget) return;

    if (this.shimmerEnabled && !this.isMobile) {
      this.renderDisplacementPass();
      this.ditherMaterial.uniforms.tDisplacement.value = this.getDisplacementTexture();
    }

    this.renderer.setRenderTarget(this.sceneTarget);
    this.renderer.render(this.roseScene, this.roseCamera);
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
    for (const mesh of this.scatterMeshes) mesh.geometry.dispose();
    this.scatterMaterial?.dispose();
    this.plateLUT?.dispose();
    this.ditherMesh.geometry.dispose();
    this.ditherMaterial.dispose();
    this.bayerTexture.dispose();
    this.neutralDisplacement.dispose();
    this.sceneTarget?.dispose();

    // Displacement resources
    this.displacementTargetA.dispose();
    this.displacementTargetB.dispose();
    this.displacementMaterial.dispose();
    this.displacementMesh.geometry.dispose();

    this.resizeObserver.disconnect();
    this.renderer.dispose();
  }
}
