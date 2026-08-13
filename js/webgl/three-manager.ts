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
import { FALLBACK_SPEC, gustEnvelope, POSE, PRECESS, type RoseSpec, WIND } from './rose-params';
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

const ROSE_SCALE = 0.62; // bloom world radius at fit-scale 1
const ROSE_CENTER_NDC_X = 0.691; // center of the right 62% (0.382 + 0.618/2)
const ROSE_SHIFT_Y = 0.05; // optical center sits a touch above geometric
// Fallback silhouette reach, used only until the mesh lands. The real value is
// baked into the glb (extras.rose.radialExtent) rather than measured by hand:
// the bake normalizes the bloom, so this stopped being a magic number and
// became a guarantee.
const ROSE_EXTENT_FALLBACK = 1.0;
const FIT_MARGIN = 0.94; // breathing room inside the tightest viewport constraint
// Floor for narrow (mobile) viewports: a fully-fitted disc vanishes behind the
// stacked cards, so let it bleed past the edges and peek through layout gaps
const MIN_FIT_SCALE = 0.65;

// glTF is Y-up, but the whole scene hierarchy assumes the bloom axis is +Z:
// spinGroup.rotation.z is "spin about the disc normal" and ROLL_Z is a roll
// about the view axis. Rx(+90 deg) maps +Y to +Z, so one rotation on the mesh
// keeps every downstream transform's meaning intact.
const GLTF_Y_UP_TO_Z_UP = Math.PI / 2;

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
  private radialExtent = ROSE_EXTENT_FALLBACK;
  private axialExtent = 0;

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
    this.roseCamera = new THREE.PerspectiveCamera(35, 1, 0.1, 20);
    this.roseCamera.position.set(0, 0, 3);

    // Geometry arrives from the bake. Level of detail is baked too, so there is
    // no longer a mobile/desktop mesh split -- the sculpt is budgeted well below
    // what the old parametric grid cost on either.
    this.roseMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(roseShader.uniforms),
      vertexShader: roseShader.vertexShader,
      fragmentShader: roseShader.fragmentShader,
      side: THREE.DoubleSide,
    });
    this.roseGroup = new THREE.Group();
    // ZYX so the Z roll applies after the X pitch -- a roll about the view
    // axis (silhouette attitude), not a spin offset about the disc normal
    this.roseGroup.rotation.order = 'ZYX';
    this.roseGroup.rotation.set(POSE.TILT_X, 0, POSE.ROLL_Z);
    this.roseGroup.scale.setScalar(ROSE_SCALE);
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
    this.radialExtent = asset.radialExtent;
    this.axialExtent = asset.axialExtent;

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

    // Center the bloom horizontally in the right 62% of the viewport.
    // On narrow (mobile) viewports the column layout stacks, so center instead.
    const centerNdcX = width < 1024 ? 0.5 : ROSE_CENTER_NDC_X;
    const { halfW, halfH } = this.getViewHalfExtents();
    this.roseGroup.position.x = (centerNdcX * 2 - 1) * halfW;
    this.roseGroup.position.y = ROSE_SHIFT_Y;

    const rRadial = this.radialExtent * ROSE_SCALE;
    const rAxial = this.axialExtent * ROSE_SCALE;
    const dist = this.roseCamera.position.z;
    const roomX = halfW - this.roseGroup.position.x;
    // Budget for the steepest pose the precession reaches, not the base tilt,
    // plus the gust nod stacked on top of it
    const pitch = Math.abs(POSE.TILT_X) + PRECESS.AMPLITUDE + WIND.NOD;

    // The old solve treated the bloom as a zero-thickness disc, which was fair
    // for a flat parametric rosette. A sculpted bloom seen three-quarter has
    // real depth along its axis: tilting it swings that depth into both the
    // vertical silhouette and the distance to the camera. Both terms vanish at
    // rAxial = 0, so this is a strict generalization of what was here before.
    const halfHeight = rRadial * Math.cos(pitch) + rAxial * Math.sin(pitch);
    const nearZ = rRadial * Math.sin(pitch) + rAxial * Math.cos(pitch);
    // The half leaning toward the camera magnifies in perspective; the far
    // half foreshortens. Precession swaps which is which, so both edges get
    // the near-half budget.
    const nearExtent = (halfHeight * dist) / Math.max(dist - nearZ, 0.1);

    const fitScale = Math.max(
      MIN_FIT_SCALE,
      Math.min(
        1,
        // Horizontal still uses the raw radial reach -- slightly optimistic now
        // that the calyx adds depth, but it preserves the tuning of
        // ROSE_CENTER_NDC_X. Revisit only if a sepal clips the nav column.
        (FIT_MARGIN * roomX) / rRadial,
        (FIT_MARGIN * (halfH - ROSE_SHIFT_Y)) / nearExtent,
        (FIT_MARGIN * (halfH + ROSE_SHIFT_Y)) / nearExtent,
      ),
    );
    this.roseGroup.scale.setScalar(ROSE_SCALE * fitScale);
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
