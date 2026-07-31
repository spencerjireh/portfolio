/**
 * Nylander Rose Shader + Geometry
 * Paul Nylander's rose-shaped parametric surface, computed in the vertex
 * shader so the shape uniforms are live. Geometry stores only normalized
 * (aT, aX) parameters; the index buffer is ordered as theta-strips so
 * setDrawRange traces the bloom petal-by-petal from the bud outward.
 * Reference: https://nylander.wordpress.com/2006/06/21/rose-shaped-parametric-surface/
 */

import * as THREE from 'three';

export const roseShader = {
  uniforms: {
    u_thetaMin: { value: -2 * Math.PI },
    u_thetaMax: { value: 15 * Math.PI },
    u_petalDensity: { value: 3.6 },
    u_phiDecay: { value: 8.0 },
    u_zCenter: { value: 0.2 },
    // aT below which the petal is at full width; above it the cross-section
    // tapers to a point at the outer rim
    u_taperStart: { value: 0.88 },
    // Aimed for the face-forward pose: upper left, well in front of the plane,
    // so the petal faces catch light and the recesses fall away
    u_lightDir: { value: new THREE.Vector3(-0.35, 0.5, 0.79).normalize() },
    u_ambient: { value: 0.36 },
    u_fill: { value: 0.26 },
    u_rimStrength: { value: 0.12 },
    // Depth tone: view-space z of the bloom center, and luma gained per world
    // unit in front of it (the bloom spans roughly +/- 0.7 around the ref)
    u_depthRef: { value: -3.0 },
    u_depthLift: { value: 0.3 },
    // Narrow seam, moderate depth: at width 0.5 / depth 0.85 the crease was a
    // gradient across half the petal, dragging whole faces down several bands
    // and starving the warm inks
    u_creaseWidth: { value: 0.3 },
    u_creaseDepth: { value: 0.55 },
    // Darkest printable band: bone-on-void has no gray, so a zero band is a
    // hole in the silhouette rather than a shadow
    u_shadowFloor: { value: 0.3 },
    // Tonal bands, one ink per band (see BAND_COUNT in rose-params)
    u_bandCount: { value: 6.0 },
    // Engraved outline: near-silhouette darkening applied AFTER toon banding
    // so every form gets a contour line separating it from what's behind
    u_outlineStart: { value: 0.62 },
    u_outlineDepth: { value: 0.9 },
    // Inked petal rim (aX near 1), independent of view angle
    u_rimInkStart: { value: 0.9 },
    u_rimInk: { value: 0.85 },
  },

  vertexShader: /* glsl */ `
    attribute float aT;   // 0 = furled bud (thetaMax), 1 = open rim (thetaMin)
    attribute float aX;   // petal cross-section parameter in [0, 1]

    uniform float u_thetaMin;
    uniform float u_thetaMax;
    uniform float u_petalDensity;
    uniform float u_phiDecay;
    uniform float u_zCenter;
    uniform float u_taperStart;

    varying vec3 vViewPos;
    varying float vScallop;
    varying float vEdge;

    const float PI = 3.141592653589793;

    void main() {
      // phi decays with theta, so high theta is the furled center; mapping
      // t=0 there keeps the column-ordered drawRange tracing center-out.
      float theta = mix(u_thetaMax, u_thetaMin, aT);

      // Taper the cross-section to nothing at the outer end. The strip's
      // free boundary at thetaMin is a straight radial rib -- untapered it
      // prints as a rectangular tab stuck to the silhouette. Narrowing the
      // petal over the last turn turns that rib into a furling tip.
      float x = aX * smoothstep(1.0, u_taperStart, aT);

      float phi = (PI / 2.0) * exp(-theta / (u_phiDecay * PI));

      // Petal scallop; X = 1/2 on both sides of the mod() seam, so the
      // surface stays crack-free on a shared-vertex grid.
      float m = mod(u_petalDensity * theta, 2.0 * PI) / PI;
      float q = (5.0 / 4.0) * (1.0 - m) * (1.0 - m) - 0.25;
      float X = 1.0 - 0.5 * q * q;

      // Distance from the inter-petal seam, for engraved crease shading
      vScallop = min(m, 2.0 - m);

      // aX = 1 is the petal's free rim; carried through so the fragment
      // stage can ink it as a line
      vEdge = aX;

      float b = 1.27689 * x - 1.0;
      float y = 1.95653 * x * x * b * b * sin(phi);

      float r = X * (x * sin(phi) + y * cos(phi));
      float z = X * (x * cos(phi) - y * sin(phi)) - u_zCenter;

      vec3 pos = vec3(r * sin(theta), r * cos(theta), z);

      vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
      vViewPos = mvPosition.xyz;
      gl_Position = projectionMatrix * mvPosition;
    }
  `,

  fragmentShader: /* glsl */ `
    uniform vec3 u_lightDir;
    uniform float u_ambient;
    uniform float u_fill;
    uniform float u_rimStrength;
    uniform float u_depthRef;
    uniform float u_depthLift;
    uniform float u_creaseWidth;
    uniform float u_creaseDepth;
    uniform float u_shadowFloor;
    uniform float u_bandCount;
    uniform float u_outlineStart;
    uniform float u_outlineDepth;
    uniform float u_rimInkStart;
    uniform float u_rimInk;

    varying vec3 vViewPos;
    varying float vScallop;
    varying float vEdge;

    void main() {
      // Flat normals from screen-space derivatives (faceted shading dithers well)
      vec3 normal = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
      if (!gl_FrontFacing) normal = -normal;

      float ndl = dot(normal, u_lightDir);
      float lambert = max(ndl, 0.0);
      // Half-lambert wrap keeps petal undersides from quantizing to pure void
      float fill = ndl * 0.5 + 0.5;
      vec3 viewDir = normalize(-vViewPos);
      float rim = pow(1.0 - abs(dot(normal, viewDir)), 2.0) * u_rimStrength;

      float luma = u_ambient + 0.85 * lambert + u_fill * fill + rim;

      // Depth tone: petals in front print lighter than the ones behind them.
      // Lambert alone gives near-identical values to stacked petals at the
      // same angle, so the layering vanishes into one flat field -- this is
      // what pushes each layer into its own band.
      luma += u_depthLift * (vViewPos.z - u_depthRef);
      luma = clamp(luma, 0.0, 1.0);

      // Engraved crease: darken toward the inter-petal seam so each petal
      // reads as a separate shape after two-tone quantization
      float crease = smoothstep(0.0, u_creaseWidth, vScallop);
      luma *= mix(1.0 - u_creaseDepth, 1.0, crease);

      // Slight gamma push: keeps the mid field from crowding the top band,
      // while still letting lit petal faces print solid bone
      luma = pow(luma, 1.05);

      // Toon banding: smooth gradients turn to checkerboard mush under the
      // Bayer pass; discrete bands keep regions clean, dither only at edges.
      // The band index doubles as the plate index -- each tonal band prints
      // in its own ink.
      float band = min(floor(luma * u_bandCount), u_bandCount - 1.0);
      luma = band / (u_bandCount - 1.0);

      // Lift the darkest band off the void. Bone-on-black means a zero band
      // is a HOLE -- shaded petals and undersides would cut the silhouette to
      // pieces. The floor keeps every lit surface printing sparse stipple, so
      // only the contour below is allowed to reach true void.
      luma = mix(u_shadowFloor, 1.0, luma);

      // Engraved contour: darken near-silhouette fragments AFTER banding so
      // interior bands stay clean and overlapping petals separate. This is
      // the one term that may punch through the floor -- it draws thin lines,
      // never fills areas.
      float edge = 1.0 - abs(dot(normal, viewDir));
      luma *= 1.0 - u_outlineDepth * smoothstep(u_outlineStart, 1.0, edge);

      // Petal rim, inked: the contour term above only finds silhouettes, so
      // a petal edge facing the camera has nothing separating it from the
      // petal behind. This draws every rim as a line, whatever its angle.
      luma *= 1.0 - u_rimInk * smoothstep(u_rimInkStart, 1.0, vEdge);

      // .r is the tone the Bayer pass thresholds; .g carries the plate index
      // as index/15 (255/15 = 17, so every level is an exact 8-bit value).
      // Only valid because the scene renders straight into a NearestFilter
      // target with no MSAA -- any filtering or blending would corrupt the
      // decode and print an ink that was never in the palette.
      gl_FragColor = vec4(clamp(luma, 0.0, 1.0), band * (1.0 / 15.0), 0.0, 1.0);
    }
  `,
};

/**
 * Build the rose grid: t in [0, 1] x x in [0, 1], both normalized; the
 * shader maps t onto [thetaMax, thetaMin]. Index buffer emits all triangles
 * of theta-column i before column i+1, so drawRange = i * indicesPerColumn
 * draws the bloom up to column i.
 */
export function buildRoseGeometry(thetaSegs: number, xSegs: number): THREE.BufferGeometry {
  const vertsPerRow = xSegs + 1;
  const vertexCount = (thetaSegs + 1) * vertsPerRow;

  const ts = new Float32Array(vertexCount);
  const xs = new Float32Array(vertexCount);
  // Placeholder position attribute (Three requires one); real position computed in shader
  const positions = new Float32Array(vertexCount * 3);

  for (let i = 0; i <= thetaSegs; i++) {
    for (let j = 0; j <= xSegs; j++) {
      const idx = i * vertsPerRow + j;
      ts[idx] = i / thetaSegs;
      xs[idx] = j / xSegs;
    }
  }

  const indices = new Uint32Array(thetaSegs * xSegs * 6);
  let ptr = 0;
  for (let i = 0; i < thetaSegs; i++) {
    for (let j = 0; j < xSegs; j++) {
      const a = i * vertsPerRow + j;
      const b = (i + 1) * vertsPerRow + j;
      indices[ptr++] = a;
      indices[ptr++] = b;
      indices[ptr++] = a + 1;
      indices[ptr++] = b;
      indices[ptr++] = b + 1;
      indices[ptr++] = a + 1;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aT', new THREE.BufferAttribute(ts, 1));
  geometry.setAttribute('aX', new THREE.BufferAttribute(xs, 1));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  // Shader computes positions; disable frustum culling via an oversized bounding sphere
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 10);

  return geometry;
}

/** Indices per theta column, for mapping trace progress to drawRange. */
export function indicesPerThetaColumn(xSegs: number): number {
  return xSegs * 6;
}

