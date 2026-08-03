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
    // Tone spread across the six plates. These were set so that an unlit
    // surface already landed at 0.49 -- the plum/madder boundary -- with a
    // hard max(ndl, 0) term on top, so every away-facing petal pinned to one
    // value and the whole bloom printed in two inks out of six. Weighting the
    // wrapped term over the clamped one gives the away-facing half somewhere
    // to go, and the plate separation the palette was designed for shows up.
    u_ambient: { value: 0.30 },
    u_diffuse: { value: 0.55 },
    u_fill: { value: 0.45 },
    u_rimStrength: { value: 0.12 },
    // Depth tone: view-space z of the bloom center, and luma gained per world
    // unit in front of it (the bloom spans roughly +/- 0.7 around the ref)
    u_depthRef: { value: -3.0 },
    u_depthLift: { value: 0.30 },
    // Narrow seam, moderate depth: at width 0.5 / depth 0.85 the crease was a
    // gradient across half the petal, dragging whole faces down several bands
    // and starving the warm inks
    u_creaseWidth: { value: 0.40 },
    u_creaseDepth: { value: 0.68 },
    // Darkest printable band: bone-on-void has no gray, so a zero band is a
    // hole in the silhouette rather than a shadow
    u_shadowFloor: { value: 0.3 },
    // Densest printable band. Band 5 used to land on exactly 1.0, so every
    // Bayer cell passed and bone printed as flat unbroken ink -- invisible
    // while bone covered nothing, but the moment it became the majority plate
    // the largest region of the bloom lost its halftone. Under 1.0 the top
    // plate stays a dense dot field with void speckling through.
    u_highlightDensity: { value: 0.88 },
    // Tone window: normalize raw luma into [black, white], then gamma. This
    // used to have to land the distribution on six band edges, which is why it
    // was so tight and so heavily gamma'd (0.04 / 0.445 / 1.6). Now that ink
    // is chosen per petal and the banding is gone, the window has exactly one
    // job -- shape the dot-density curve within a single petal -- so it can be
    // wide and near-linear. Everything at or above u_toneWhite prints at full
    // density, everything at or below u_toneBlack drops to the shadow floor.
    // Solved off the measured raw-luma CDF, which tops out around 0.51 -- the
    // old white point of 0.445 was tuned for a different (banded) pipeline and
    // a first guess of 0.62 was literally unreachable, so nothing ever clipped
    // to full ink and the whole bloom printed as mid-density gray haze.
    // Gamma is now BELOW 1, the opposite of the old rule: that rule was about
    // placing six band edges, and with banding gone the gamma only shapes the
    // density curve, where <1 lifts midtones for a light key.
    u_toneBlack: { value: 0.08 },
    u_toneWhite: { value: 0.40 },
    u_toneGamma: { value: 0.9 },
    // Plate edges, as thresholds on the station variable (the petal's position
    // along the spiral, normalized to [0,1] in PETAL INDEX, 0 at the furled
    // center). Petals inside u_plateRose print rose, and the inner subset of
    // those inside u_plateMadder print madder instead; everything outside
    // prints bone. So u_plateMadder < u_plateRose, always.
    // Solved off a MEASURED area CDF for roughly 10 / 20 / 70 -- visible area
    // along the spiral is nothing like uniform, so plausible-looking edges
    // collapse the print onto one plate.
    // Landed bone 71.4 / rose 18.4 / madder 10.3. Do NOT fine-tune these by
    // eye: the CDF is a step function over ~25 petals and one guard petal is
    // 14% of printed area on its own, so u_plateRose 0.404 -> 0.406 drops bone
    // from 71.4 to 57 in a single jump. Re-solve off a fresh CDF after ANY
    // change to thetaMin/thetaMax/density.
    u_plateMadder: { value: 0.196 },
    u_plateRose: { value: 0.404 },
    // Scatter applied to the station before thresholding, in station units.
    // Without it the warm inks form one contiguous arc along the spiral, which
    // reads as a separate object sitting BEHIND the rose instead of as tinted
    // petals belonging to it.
    u_tierJitter: { value: 0.16 },
    // Engraved outline: near-silhouette darkening applied AFTER toon banding
    // so every form gets a contour line separating it from what's behind
    u_outlineStart: { value: 0.62 },
    u_outlineDepth: { value: 0.9 },
    // Inked petal rim (aX near 1), independent of view angle
    u_rimInkStart: { value: 0.9 },
    u_rimInk: { value: 0.85 },

    // --- Botany terms (see the vertex shader for what each one does) ---
    // Seconds since load; drives the breeze. Frozen at 0 on mobile and under
    // reduced motion, where the spatial terms still vary.
    u_time: { value: 0.0 },
    // Reflex: extra opening angle accumulated along the petal's own length,
    // so the tip rolls back under instead of ending in a flat tab
    u_curl: { value: 0.30 },
    u_curlStart: { value: 0.5 },
    // Cupping: the petal bows across its width into a bowl. Rose bloom form is
    // described as moderately cupped to globular; a flat ribbon is neither.
    u_cup: { value: 0.07 },
    // Per-petal opening angle (radians). Without this the outer whorl splays
    // at one uniform angle, quantizes to a single plate, and prints as a flat
    // skirt -- six petals reading as one sheet of crumpled paper.
    u_petalTilt: { value: 0.10 },
    // Furl occlusion: how far the tightly wound center is darkened. The bud
    // spikes a full world unit toward the camera, so u_depthLift was printing
    // it as the brightest thing on the plate -- a flare where a rose has its
    // deepest shadow. A furl occludes itself; this is that shadow.
    u_furlShade: { value: 0.62 },
    // Per-petal tone jitter, in luma. One band is 1/6, so this is a little
    // over half a plate either way -- enough to push neighbouring petals onto
    // different inks, not enough to read as noise instead of form.
    u_petalToneAmp: { value: 0.05 },
    // Cusped margin: amplitude of the out-of-plane fold, and where along the
    // cross-section it starts. Frequency is cusps per half-petal.
    u_cuspAmp: { value: 0.03 },
    u_cuspFreq: { value: 2.0 },
    u_cuspStart: { value: 0.55 },
    // Per-petal variation: how far the scallop phase is allowed to wander.
    // Must stay well under u_petalDensity or the scallop reverses and folds.
    u_jitter: { value: 0.22 },
    // Breeze: rim travel in world units at full gust, and the gust envelope
    // itself (0 at rest), driven from scene-controller so the whole-bloom nod
    // can share one source of truth
    u_windAmp: { value: 0.013 },
    u_windGust: { value: 0.0 },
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
    uniform float u_time;
    uniform float u_curl;
    uniform float u_curlStart;
    uniform float u_cup;
    uniform float u_cuspAmp;
    uniform float u_cuspFreq;
    uniform float u_cuspStart;
    uniform float u_jitter;
    uniform float u_petalTilt;
    uniform float u_windAmp;
    uniform float u_windGust;

    varying vec3 vViewPos;
    varying float vScallop;
    varying float vEdge;
    varying float vOpen;
    varying float vFurl;
    varying float vPetalTone;
    // Petal index as a CONTINUOUS coordinate, floored in the FRAGMENT stage.
    // highp is required -- it runs to ~27, and mediump quantizes it coarsely
    // enough to merge neighbouring petals onto one plate.
    varying highp float vPetalCoord;

    const float PI = 3.141592653589793;

    float hash(float n) {
      return fract(sin(n * 12.9898) * 43758.5453) * 2.0 - 1.0;
    }

    // Two incommensurate sines: a cheap wobble that never repeats over the
    // bloom's 17*PI of theta. Per-petal variation HAS to come from something
    // continuous in theta -- a hash of the petal index would tear the surface
    // open at every mod() seam, since neighbouring petals share vertices.
    float wob(float t, float phase) {
      return sin(t * 0.83 + phase) * 0.6 + sin(t * 1.47 + phase * 2.3 + 1.7) * 0.4;
    }

    void main() {
      // phi decays with theta, so high theta is the furled center; mapping
      // t=0 there keeps the column-ordered drawRange tracing center-out.
      float theta = mix(u_thetaMax, u_thetaMin, aT);

      // Three decorrelated wobbles: petal width, reflex depth, margin
      float jWidth = wob(theta, 0.0);
      float jCurl = wob(theta, 2.9);
      float jEdge = wob(theta, 5.1);

      // Taper the cross-section to nothing at the outer end. The strip's
      // free boundary at thetaMin is a straight radial rib -- untapered it
      // prints as a rectangular tab stuck to the silhouette. Narrowing the
      // petal over the last turn turns that rib into a furling tip.
      // The wobble makes petals unequal in length, which is most of what
      // separates a bloom from a clockwork spiral.
      float x = aX * smoothstep(1.0, u_taperStart, aT) * (1.0 + 0.08 * jEdge);

      float phi0 = (PI / 2.0) * exp(-theta / (u_phiDecay * PI));

      // How free this petal is: 0 in the wound bud, 1 out in the open whorls.
      // Keyed to aT, not phi -- phi decays exponentially, so a phi-based ramp
      // called the inner THIRD of the spiral "furled" and left reflex, cusps
      // and wind confined to the outermost eighth, where none of them showed.
      float open = smoothstep(0.25, 0.65, aT);
      vOpen = open;

      // The genuinely wound core -- a much tighter region than open inverted
      vFurl = 1.0 - smoothstep(0.03, 0.25, aT);

      // Every petal splays at its own angle. This is the term that breaks the
      // outer whorl apart: neighbours a tenth of a radian off each other land
      // on different plates, and the flat skirt becomes overlapping petals.
      phi0 += u_petalTilt * open * jCurl;

      // Petal scallop; X = 1/2 on both sides of the mod() seam, so the
      // surface stays crack-free on a shared-vertex grid. Jittering the phase
      // (not the density) keeps that identity while making petals unequal.
      float mArg = u_petalDensity * theta + u_jitter * jWidth;
      float m = mod(mArg, 2.0 * PI) / PI;

      // Petal identity, carried whole so the fragment stage can floor it.
      // Flooring HERE would tear the surface: seam vertices are shared between
      // neighbouring petals, so a per-petal integer is double-valued there.
      // Flooring per-fragment instead makes the petal boundary a hard ink edge,
      // which is exactly what a petal boundary should be.
      vPetalCoord = mArg / (2.0 * PI);
      float q = (5.0 / 4.0) * (1.0 - m) * (1.0 - m) - 0.25;
      float X = 1.0 - 0.5 * q * q;

      // Distance from the inter-petal seam, for engraved crease shading
      vScallop = min(m, 2.0 - m);

      // Petal-center profile: 0 at both seams, 1 along the midline. Used for
      // cupping and for the per-petal tone below.
      float petalProfile = vScallop * (2.0 - vScallop);

      // Per-petal tone. hash() of the petal index is discontinuous at the
      // seam, and seam vertices are SHARED between neighbours -- but the
      // profile is zero there, so both petals agree on the value and the
      // varying stays single-valued. Each petal's tone swells to its own
      // level along its midline and returns to neutral at its edges.
      // The profile is squared off with a smoothstep: a raw bump would put a
      // tonal gradient down the middle of every petal, and the band edge would
      // print as a contour ring inside the form. Plateauing it means the petal
      // is one flat plate that ramps to neutral only at its seams, where the
      // crease is already dark enough to hide the transition.
      vPetalTone = hash(floor(mArg / (2.0 * PI))) * smoothstep(0.0, 0.30, petalProfile);

      // aX = 1 is the petal's free rim; carried through so the fragment
      // stage can ink it as a line
      vEdge = aX;

      float b = 1.27689 * x - 1.0;
      float y = 1.95653 * x * x * b * b * sin(phi0);

      // Cupping: bow the petal across its width so the face holds light.
      // Peaks at the petal's midline, zero at both seams, growing toward the
      // rim -- without it every petal shades like a flat ribbon.
      y += u_cup * open * petalProfile * x * x;

      // Cusped margin. Rose petals are the documented exception to smooth
      // edge ripple: Mainardi-Codazzi-Peterson stress focusing folds the
      // margin into DISCRETE SHARP POINTS rather than the gentle Gauss
      // undulation every other petal and leaf gets. Keeping the sign of the
      // sine while sharpening its magnitude is what makes cusps instead of
      // waves -- adjacent lobes fold opposite ways and meet at a point.
      float ca = PI * u_cuspFreq * m + jEdge * 1.4;
      float sca = sin(ca);
      float cusp = sign(sca) * pow(abs(sca), 0.4);
      y += u_cuspAmp * open * cusp * smoothstep(u_cuspStart, 1.0, aX);

      // Breeze: a travelling wave gated by the gust envelope. Weighted by
      // aX*aX so the margin flutters and the petal base stays anchored --
      // moving the whole surface reads as jelly, not air.
      float wind = sin(u_time * 1.3 + theta * 0.42) * 0.7 + sin(u_time * 0.77 + theta * 0.9 + 2.2) * 0.3;
      float gustHere = u_windAmp * u_windGust * open * wind * aX * aX;
      y += gustHere;

      // Reflex. Nylander's phi is the petal's opening angle; letting it keep
      // growing along the petal's OWN length rolls the tip back under, which
      // is the single strongest cue that this is a flower. The formula on the
      // plate stays true -- phi is now a function of theta and x, not theta
      // alone.
      float phi = phi0 + u_curl * open * (1.0 + 0.3 * jCurl) * smoothstep(u_curlStart, 1.0, aX);

      float r = X * (x * sin(phi) + y * cos(phi));
      float z = X * (x * cos(phi) - y * sin(phi)) - u_zCenter;

      // Lateral half of the breeze: the same wave swings the rim sideways, so
      // the flutter isn't purely in and out of the plane
      float thetaW = theta + gustHere * 0.55;
      vec3 pos = vec3(r * sin(thetaW), r * cos(thetaW), z);

      vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
      vViewPos = mvPosition.xyz;
      gl_Position = projectionMatrix * mvPosition;
    }
  `,

  fragmentShader: /* glsl */ `
    uniform vec3 u_lightDir;
    uniform float u_ambient;
    uniform float u_diffuse;
    uniform float u_fill;
    uniform float u_rimStrength;
    uniform float u_depthRef;
    uniform float u_depthLift;
    uniform float u_creaseWidth;
    uniform float u_creaseDepth;
    uniform float u_shadowFloor;
    uniform float u_highlightDensity;
    uniform float u_toneBlack;
    uniform float u_toneWhite;
    uniform float u_toneGamma;
    uniform float u_outlineStart;
    uniform float u_outlineDepth;
    uniform float u_rimInkStart;
    uniform float u_rimInk;
    uniform float u_furlShade;
    uniform float u_petalToneAmp;
    uniform float u_plateRose;
    uniform float u_plateMadder;
    uniform float u_tierJitter;
    // Spiral extent, for normalizing the station into petal index
    uniform float u_thetaMin;
    uniform float u_thetaMax;
    uniform float u_petalDensity;

    varying vec3 vViewPos;
    varying float vScallop;
    varying float vEdge;
    varying float vOpen;
    varying float vFurl;
    varying float vPetalTone;
    varying highp float vPetalCoord;

    const float PI = 3.141592653589793;

    // Same hash as the vertex stage. Safe to use on a per-petal integer here:
    // the fragment stage has no shared-vertex problem, and the discontinuity
    // at the seam is wanted -- it IS the ink boundary.
    float hash(float n) {
      return fract(sin(n * 12.9898) * 43758.5453) * 2.0 - 1.0;
    }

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

      float luma = u_ambient + u_diffuse * lambert + u_fill * fill + rim;

      // Depth tone: petals in front print lighter than the ones behind them.
      // Lambert alone gives near-identical values to stacked petals at the
      // same angle, so the layering vanishes into one flat field -- this is
      // what pushes each layer into its own band.
      luma += u_depthLift * (vViewPos.z - u_depthRef);

      // Clamp BEFORE the shading terms below. The lit center runs well past 1
      // on its own, so a multiply applied to the raw value gets eaten by the
      // headroom and changes nothing.
      luma = clamp(luma, 0.0, 1.0);

      // Furl occlusion: the wound center sits deep in its own well and almost
      // no light reaches it. Without this the depth lift prints the bud as the
      // brightest thing on the plate, purely because it leans nearest the
      // camera -- a flare where a rose has its deepest shadow.
      luma *= mix(1.0, u_furlShade, vFurl);

      // Per-petal tone. Geometry alone can't separate the outer whorl: those
      // petals lie nearly flat, so a fifth of a radian of tilt moves them a
      // third of a band and they still print as one sheet. Giving each petal
      // its own tone is what an engraver does anyway -- the plate separates
      // forms by assigning them tones, not by simulating light.
      luma += u_petalToneAmp * vPetalTone;

      luma = clamp(luma, 0.0, 1.0);

      // Engraved crease: darken toward the inter-petal seam so each petal
      // reads as a separate shape after two-tone quantization
      // The open outer whorl needs the deepest seams: those petals lie nearly
      // flat and shade almost identically, so the crease is the only thing
      // telling one from the next. The furled center has plenty of self-shadow
      // already and a deep seam there just eats the bud.
      float crease = smoothstep(0.0, u_creaseWidth, vScallop);
      luma *= mix(1.0 - u_creaseDepth, 1.0, crease);

      // Tone window: normalize into [black, white], then gamma. Runs AFTER
      // the crease so a darkened seam falls out of the bottom of the window
      // and prints as sparse dots -- that is where this bloom's shadow comes
      // from, the raw lambert range being far too narrow to supply it alone.
      // No toon banding follows any more. Banding only ever existed because
      // the band index WAS the plate index; an ordered Bayer screen over a
      // continuous gradient is already a halftone, so quantizing first just
      // threw away five sixths of each petal's dot range.
      float t = clamp((luma - u_toneBlack) / max(u_toneWhite - u_toneBlack, 1e-4), 0.0, 1.0);
      luma = pow(t, u_toneGamma);

      // Lift the shadows off the void. Bone-on-black means a zero is a HOLE --
      // shaded petals and undersides would cut the silhouette to pieces. The
      // floor keeps every lit surface printing sparse stipple, so only the
      // contour below is allowed to reach true void.
      luma = mix(u_shadowFloor, u_highlightDensity, luma);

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

      // --- Plate select: ink is a property of the PETAL, not of the tone ---
      // Keyed to tone, the color boundaries were contour lines of luma running
      // ACROSS forms: one guard petal would print plum, olive and rust in
      // sequence, so color described the lighting and said nothing about which
      // petal you were looking at. That is what read as oil-slick. Each petal
      // now holds ONE flat ink edge to edge and the dot density alone shades
      // it, the way a chromolithograph stone works.
      float petal = floor(vPetalCoord);

      // Station: how far along the spiral this petal sits, 0 at the furled
      // center and 1 at the outer rim. Measured in PETAL INDEX, never in phi
      // -- phi decays exponentially in theta, so against it the whole visible
      // bloom collapses into a narrow slice of the range.
      float petalMin = u_petalDensity * u_thetaMin / (2.0 * PI);
      float petalMax = u_petalDensity * u_thetaMax / (2.0 * PI);
      float station = clamp((petal - petalMax) / (petalMin - petalMax), 0.0, 1.0);

      // Scatter before thresholding. Without it the warm inks form a single
      // contiguous arc along the spiral, which reads as a separate object
      // sitting BEHIND the rose rather than as tinted petals belonging to it.
      float s = station + u_tierJitter * hash(petal);

      // 0 = rose, 1 = madder, 2 = bone. Madder is the rare deep ink at the
      // heart, rose the ring outside it, bone the majority of the bloom.
      float plate = 2.0;
      plate = mix(plate, 0.0, step(s, u_plateRose));
      plate = mix(plate, 1.0, step(s, u_plateMadder));

      // .r is the tone the Bayer pass thresholds; .g carries the plate index
      // as index/15 (255/15 = 17, so every level is an exact 8-bit value).
      // Only valid because the scene renders straight into a NearestFilter
      // target with no MSAA -- any filtering or blending would corrupt the
      // decode and print an ink that was never in the palette.
      // .b carries the JITTERED station -- the quantity the thresholds above
      // actually compare against, not the raw station -- so one readback of
      // the scene target yields tone, plate and the area CDF the plate edges
      // are solved from, all at once. Clamping is safe: the thresholds live in
      // (0,1), so values outside the range keep their side of every edge.
      gl_FragColor = vec4(clamp(luma, 0.0, 1.0), plate * (1.0 / 15.0), clamp(s, 0.0, 1.0), 1.0);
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

