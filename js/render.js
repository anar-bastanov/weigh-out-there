import { hashString, rng, hex, toLinear, buildTexture } from "./texture.js";

// Linear light to sRGB, by lookup.
const LUT_SIZE = 4096;
const TO_SRGB = new Uint8ClampedArray(LUT_SIZE + 1);

for (let i = 0; i <= LUT_SIZE; i++) {
  const x = i / LUT_SIZE;
  TO_SRGB[i] = Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
}

const srgb = (x) => TO_SRGB[x >= 1 ? LUT_SIZE : x <= 0 ? 0 : (x * LUT_SIZE) | 0];

// Orientations are 3×3 matrices from body space to view space (x right, y down, z towards you).
const mul = (a, b) => {
  const r = new Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
    }
  }
  return r;
};

function axisAngle([x, y, z], t) {
  const c = Math.cos(t);
  const s = Math.sin(t);
  const C = 1 - c;
  return [
    c + x * x * C,
    x * y * C - z * s,
    x * z * C + y * s,
    y * x * C + z * s,
    c + y * y * C,
    y * z * C - x * s,
    z * x * C - y * s,
    z * y * C + x * s,
    c + z * z * C,
  ];
}

const apply = (m, [x, y, z]) => [
  m[0] * x + m[1] * y + m[2] * z,
  m[3] * x + m[4] * y + m[5] * z,
  m[6] * x + m[7] * y + m[8] * z,
];

const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const unit = (v) => {
  const l = Math.hypot(...v) || 1;
  return v.map((x) => x / l);
};

function orthonormalize(m) {
  const a = unit([m[0], m[3], m[6]]);
  let b = [m[1], m[4], m[7]];
  const d = dot3(a, b);
  b = unit(b.map((x, i) => x - d * a[i]));
  const c = cross(a, b);
  return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
}

// Within 0.00001 radians of Math.atan2, and several times faster.
function atan2(y, x) {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const mx = ax > ay ? ax : ay;
  if (mx === 0) return 0;
  const a = (ax > ay ? ay : ax) / mx;
  const s = a * a;
  let r =
    ((((-0.0134804 * s + 0.0574773) * s - 0.121239) * s + 0.1956359) * s - 0.3329946) * s * a + a;
  if (ay > ax) r = 1.5707963267948966 - r;
  if (x < 0) r = 3.141592653589793 - r;
  return y < 0 ? -r : r;
}

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const SKY = [0x05, 0x06, 0x0b].map(toLinear);
const MAX_LEAN = 45;

// A body's resting orientation: tipped slightly towards you, and leaning as its axis really does
// (look.tilt), by MAX_LEAN at most so that nothing tumbles; past 90° it spins backwards. An
// unknown tilt leans a little at random, seeded per body.
function restPose(look, seed) {
  const lean = (rng(seed)() - 0.5) * 0.6;
  let roll = lean;
  if (look.tilt != null) {
    const t =
      look.tilt <= 90 ? Math.min(look.tilt, MAX_LEAN) : 180 - Math.min(180 - look.tilt, MAX_LEAN);
    roll = (Math.sign(lean || 1) * t * Math.PI) / 180;
  }
  return mul(axisAngle([0, 0, 1], roll), axisAngle([1, 0, 0], -0.35));
}

const LIGHT = unit([-0.72, -0.42, 0.55]);
const HALF = unit([LIGHT[0], LIGHT[1], LIGHT[2] + 1]);
const EMISSIVE = new Set(["star", "whitedwarf", "neutron"]);
/** Time from the start of a surprise spin to the swap to the new body. */
export const SURPRISE_SWAP_MS = 650;
const SURPRISE_PEAK = 0.28;
// The sunlight a spot needs before the haze at the edge brightens it, a little and fully.
const LIFT_FROM = 0.1;
const LIFT_FULL = 0.7;

// Textures are built in two workers, one for the globe and one for thumbnails, so that a row of
// thumbnails never holds up the globe. Finished ones are kept for a while (KEEP per lane).
const VERSION = new URL(import.meta.url).search;
const lanes = [null, null];
let workersBroken = typeof Worker === "undefined";
const jobs = new Map();
let jobId = 0;
const kept = [new Map(), new Map()];
const KEEP = [8, 48];

function textureFor(look, seed, tw, th) {
  const lane = tw >= 512 ? 0 : 1;
  const cache = kept[lane];
  const key = `${seed}`;
  let p = cache.get(key);
  if (p) {
    cache.delete(key);
  } else {
    p = buildInWorker(lane, look, seed, tw, th);
  }
  cache.set(key, p);
  if (cache.size > KEEP[lane]) cache.delete(cache.keys().next().value);
  return p;
}

function buildInWorker(lane, look, seed, tw, th) {
  if (!workersBroken && !lanes[lane]) {
    try {
      const w = new Worker(new URL(`./texture-worker.js${VERSION}`, import.meta.url), {
        type: "module",
      });
      w.onmessage = ({ data }) => {
        jobs.get(data.id)?.resolve(data);
        jobs.delete(data.id);
      };
      w.onerror = (e) => {
        e.preventDefault();
        workersBroken = true;
        for (const j of jobs.values()) j.resolve(buildTexture(j.look, j.seed, j.tw, j.th));
        jobs.clear();
      };
      lanes[lane] = w;
    } catch {
      workersBroken = true;
    }
  }
  if (workersBroken) return Promise.resolve(buildTexture(look, seed, tw, th));
  return new Promise((resolve) => {
    const id = ++jobId;
    jobs.set(id, { resolve, look, seed, tw, th });
    lanes[lane].postMessage({ id, look, seed, tw, th });
  });
}

// Broad and bright like Saturn's, narrow and dark like Uranus's, or faint dust like Jupiter's.
const RINGS = {
  broad: {
    inner: 1.3,
    outer: 2.15,
    count: 26,
    width: 0.045,
    alpha: [0.25, 0.5],
    gap: 0.72,
    colors: ["#d8c9a8", "#a8977a", "#efe4cc"],
  },
  narrow: {
    inner: 1.55,
    outer: 2,
    count: 6,
    width: 0.018,
    alpha: [0.45, 0.35],
    gap: 0,
    colors: ["#8d949b", "#b8bec4", "#6e747a"],
  },
  faint: {
    inner: 1.25,
    outer: 1.85,
    count: 18,
    width: 0.04,
    alpha: [0.05, 0.12],
    gap: 0,
    colors: ["#b59a7a", "#8f7a62"],
  },
};

const ellipsoid = (a) => ({ lobes: [{ c: [0, 0, 0], a }], crease: 0 });

// Bodies that aren't round, as ellipsoids in body space (y along the spin axis), each with a
// centre c and semi-axes a, 1 being the longest radius. crease rounds off the shading where two
// meet; shapes with a centre are blended into one mesh (see meshFor).
const SHAPES = {
  egg: ellipsoid([1, 0.51, 0.8]),
  top: {
    lens: true,
    axial: true,
    crease: 0.05,
    lobes: [
      { c: [0, -0.225, 0], a: [1.025, 1.025, 1.025] },
      { c: [0, 0.225, 0], a: [1.025, 1.025, 1.025] },
    ],
  },
  duck: {
    blend: 0.3,
    centre: [0.1, -0.05, 0],
    lobes: [
      { c: [-0.2, 0.3, 0], a: [0.88, 0.4, 0.7], tilt: -0.12 },
      { c: [0.36, -0.34, 0.02], a: [0.55, 0.4, 0.49], tilt: 0.45 },
    ],
  },
};

// The texture as a cube map, each face with a one-texel border from its neighbours: a lookup then
// takes a few divisions instead of two arctangents, and filtering shows no seams.
function toCube(tex, shiny, TW, TH) {
  const F = TW >> 2;
  const S = F + 2;
  const out = new Float32Array(6 * S * S * 3);
  const wet = new Uint8Array(6 * S * S);
  const INV_TAU = 1 / (2 * Math.PI);
  const INV_PI = 1 / Math.PI;
  for (let f = 0; f < 6; f++) {
    for (let j = 0; j < S; j++) {
      for (let i = 0; i < S; i++) {
        const u = ((i - 0.5) / F) * 2 - 1;
        const v = ((j - 0.5) / F) * 2 - 1;
        const [bx, by, bz] =
          f === 0
            ? [1, v, -u]
            : f === 1
              ? [-1, v, u]
              : f === 2
                ? [u, 1, -v]
                : f === 3
                  ? [u, -1, v]
                  : f === 4
                    ? [u, v, 1]
                    : [-u, v, -1];
        let tu = atan2(bx, bz) * INV_TAU;
        if (tu < 0) tu += 1;
        tu = tu * TW - 0.5;
        const tv = (atan2(by, Math.sqrt(bx * bx + bz * bz)) * INV_PI + 0.5) * (TH - 1);
        let x0 = Math.floor(tu);
        const fx = tu - x0;
        if (x0 < 0) x0 += TW;
        else if (x0 >= TW) x0 -= TW;
        const x1 = x0 + 1 === TW ? 0 : x0 + 1;
        const y0 = Math.min(TH - 1, Math.floor(tv));
        const y1 = Math.min(TH - 1, y0 + 1);
        const fy = tv - y0;
        const o = (f * S + j) * S + i;
        for (let ch = 0; ch < 3; ch++) {
          out[o * 3 + ch] =
            tex[(y0 * TW + x0) * 3 + ch] * (1 - fx) * (1 - fy) +
            tex[(y0 * TW + x1) * 3 + ch] * fx * (1 - fy) +
            tex[(y1 * TW + x0) * 3 + ch] * (1 - fx) * fy +
            tex[(y1 * TW + x1) * 3 + ch] * fx * fy;
        }
        wet[o] = shiny[Math.round(tv) * TW + (((Math.round(tu) % TW) + TW) % TW)];
      }
    }
  }
  return { F, S, tex: out, wet };
}

// The faint light on the night side, fading out smoothly well before the edge.
function night(nz) {
  const t = Math.min(1, nz);
  return t * t * (3 - 2 * t);
}

// Lambertian shading with the corner at the terminator rounded off over ±knee, so a night side
// that isn't black shows no line along it.
function lambert(x, knee) {
  if (x >= knee) return x;
  if (x <= -knee) return 0;
  return ((x + knee) * (x + knee)) / (4 * knee);
}

// A small, heavily blurred copy of a texture: the average colour around any point.
function blurred(tex, TW, TH) {
  const W = 64;
  const H = 32;
  const sx = TW / W;
  const sy = TH / H;
  const out = new Float32Array(W * H * 3);
  const tmp = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let j = y * sy; j < (y + 1) * sy; j++) {
        for (let i = x * sx; i < (x + 1) * sx; i++) {
          const o = (j * TW + i) * 3;
          r += tex[o];
          g += tex[o + 1];
          b += tex[o + 2];
          n++;
        }
      }
      const o = (y * W + x) * 3;
      tmp[o] = r / n;
      tmp[o + 1] = g / n;
      tmp[o + 2] = b / n;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const o = (yy * W + ((x + dx + W) % W)) * 3;
          r += tmp[o];
          g += tmp[o + 1];
          b += tmp[o + 2];
          n++;
        }
      }
      const o = (y * W + x) * 3;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
    }
  }
  return { W, H, data: out };
}

const meshes = new WeakMap();

// A mesh, built once, for a shape whose lobes melt into each other. The surface is where a smooth
// blend of the lobes' distance fields is zero; vertices lie on it straight out from the shape's
// centre, in directions from a cube's faces, so the mesh is even and has no seams. How open the
// surface is around each vertex is worked out here too, as it doesn't change as the body turns.
function meshFor(shape) {
  if (meshes.has(shape)) return meshes.get(shape);
  const kb = shape.blend;
  const P = shape.centre;
  const nl = shape.lobes.length;
  const L = new Float64Array(nl * 8);
  shape.lobes.forEach(({ c, a, tilt = 0 }, i) =>
    L.set([c[0], c[1], c[2], Math.cos(tilt), Math.sin(tilt), a[0], a[1], a[2]], i * 8),
  );
  const field = (x, y, z) => {
    let dist = 0;
    for (let i = 0, o = 0; i < nl; i++, o += 8) {
      const ct = L[o + 3];
      const st = L[o + 4];
      const ax = L[o + 5];
      const ay = L[o + 6];
      const az = L[o + 7];
      const X = x - L[o];
      const Y = y - L[o + 1];
      const Z = z - L[o + 2];
      const qx = (ct * X + st * Y) / ax;
      const qy = (ct * Y - st * X) / ay;
      const qz = Z / az;
      const k0 = Math.sqrt(qx * qx + qy * qy + qz * qz);
      const rx = qx / ax;
      const ry = qy / ay;
      const rz = qz / az;
      const k1 = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1e-9;
      const di = (k0 * (k0 - 1)) / k1;
      if (!i) {
        dist = di;
        continue;
      }
      const h = Math.max(0, Math.min(1, 0.5 + (0.5 * (di - dist)) / kb));
      dist = di + (dist - di) * h - kb * h * (1 - h);
    }
    return dist;
  };
  const N = 40;
  const S = N + 1;
  const nv = 6 * S * S;
  const nt = 6 * N * N * 2;
  const pos = new Float64Array(nv * 3);
  const nrm = new Float64Array(nv * 3);
  const open = new Float64Array(nv);
  const tris = new Int32Array(nt * 3);
  const tan = new Float64Array(S);
  for (let i = 0; i <= N; i++) tan[i] = Math.tan((((i / N) * 2 - 1) * Math.PI) / 4);
  for (let f = 0, k = 0; f < 6; f++) {
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++, k++) {
        const u = tan[i];
        const v = tan[j];
        const q = 1 / Math.sqrt(1 + u * u + v * v);
        const x = (f === 0 ? 1 : f === 1 ? -1 : f === 5 ? -u : u) * q;
        const y = (f === 2 ? 1 : f === 3 ? -1 : v) * q;
        const z = (f === 0 ? -u : f === 1 ? u : f === 2 ? -v : f === 3 ? v : f === 4 ? 1 : -1) * q;
        let lo = 0;
        let hi = 2.5;
        let flo = field(P[0], P[1], P[2]);
        let fhi = field(P[0] + x * hi, P[1] + y * hi, P[2] + z * hi);
        let side = 0;
        for (let it = 0; it < 60 && hi - lo > 1e-6; it++) {
          const r = (lo * fhi - hi * flo) / (fhi - flo);
          const fr = field(P[0] + x * r, P[1] + y * r, P[2] + z * r);
          if (fr < 0) {
            lo = r;
            flo = fr;
            if (side === -1) fhi /= 2;
            side = -1;
          } else {
            hi = r;
            fhi = fr;
            if (side === 1) flo /= 2;
            side = 1;
          }
        }
        const r = (lo + hi) / 2;
        const px = P[0] + x * r;
        const py = P[1] + y * r;
        const pz = P[2] + z * r;
        const e = 1e-4;
        let nx = field(px + e, py, pz) - field(px - e, py, pz);
        let ny = field(px, py + e, pz) - field(px, py - e, pz);
        let nz = field(px, py, pz + e) - field(px, py, pz - e);
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= len;
        ny /= len;
        nz /= len;
        const out = 0.08;
        open[k] = Math.max(
          0,
          Math.min(1, field(px + nx * out, py + ny * out, pz + nz * out) / out),
        );
        pos[k * 3] = px;
        pos[k * 3 + 1] = py;
        pos[k * 3 + 2] = pz;
        nrm[k * 3] = nx;
        nrm[k * 3 + 1] = ny;
        nrm[k * 3 + 2] = nz;
      }
    }
  }
  for (let f = 0, t = 0; f < 6; f++) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = (f * S + j) * S + i;
        const b = a + 1;
        const c = a + S;
        const d = a + S + 1;
        for (let h = 0; h < 2; h++, t += 3) {
          const p = a;
          const q = h ? d : b;
          const r = h ? c : d;
          const ux = pos[q * 3] - pos[p * 3];
          const uy = pos[q * 3 + 1] - pos[p * 3 + 1];
          const uz = pos[q * 3 + 2] - pos[p * 3 + 2];
          const vx = pos[r * 3] - pos[p * 3];
          const vy = pos[r * 3 + 1] - pos[p * 3 + 1];
          const vz = pos[r * 3 + 2] - pos[p * 3 + 2];
          const outward =
            (uy * vz - uz * vy) * (nrm[p * 3] + nrm[q * 3] + nrm[r * 3]) +
            (uz * vx - ux * vz) * (nrm[p * 3 + 1] + nrm[q * 3 + 1] + nrm[r * 3 + 1]) +
            (ux * vy - uy * vx) * (nrm[p * 3 + 2] + nrm[q * 3 + 2] + nrm[r * 3 + 2]);
          tris[t] = p;
          tris[t + 1] = outward >= 0 ? q : r;
          tris[t + 2] = outward >= 0 ? r : q;
        }
      }
    }
  }
  const mesh = { nv, nt, pos, nrm, open, tris };
  meshes.set(shape, mesh);
  return mesh;
}

// Built while the page is idle, so a shape's first appearance doesn't stall the animation.
if (typeof requestIdleCallback === "function") {
  for (const shape of Object.values(SHAPES)) {
    if (shape.centre) requestIdleCallback(() => meshFor(shape), { timeout: 4000 });
  }
}

/**
 * A procedurally textured, lit and spinning planet or star, drawn on a canvas in software.
 *
 * Each body's texture is generated once from seeded noise, in a worker. Every frame samples the
 * visible hemisphere from it and lights it in linear colour space.
 */
export class PlanetView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} [options]
   * @param {number} [options.size] Width and height in pixels.
   * @param {boolean} [options.animate] Spin on its own, unless reduced motion is preferred.
   * @param {boolean} [options.interactive] Can be turned by dragging.
   */
  constructor(canvas, { size = 300, animate = true, interactive = false } = {}) {
    this.canvas = canvas;
    this.size = size;
    this.tw = size >= 256 ? 512 : 192;
    this.th = this.tw / 2;
    canvas.width = size;
    canvas.height = size;
    this.ctx = canvas.getContext("2d");
    this.off = document.createElement("canvas");
    this.auto = animate && !reducedMotion();
    this.live = animate || interactive;
    this.spinAxis = [0, 1, 0];
    this.spinRate = 0;
    this.dir = 1;
    this.visible = true;
    this.token = 0;
    if (interactive) this.enableDrag();
    if (this.live && "IntersectionObserver" in window) {
      new IntersectionObserver(([e]) => {
        this.visible = e.isIntersecting;
      }).observe(canvas);
    }
  }

  /** Whether a surprise spin is playing. */
  get busy() {
    return !!this.ramp;
  }

  /**
   * How far a surprise spin is above the idle speed: 0 to 1, times how fast the near side moves
   * sideways, negative while it moves left. 0 when no surprise spin is playing.
   */
  get spinBoost() {
    const r = this.ramp;
    return r
      ? this.dir * this.M[4] * Math.max(0, (r.rate - this.speed) / (SURPRISE_PEAK - this.speed))
      : 0;
  }

  /** Turns the body by `angle` radians about `axis`, in view space. */
  rotate(axis, angle) {
    this.M = mul(axisAngle(axis, angle), this.M);
    this.dirty = true;
  }

  /** The body's spin axis, in view space. */
  pole() {
    return [this.M[1], this.M[4], this.M[7]];
  }

  /**
   * Records a turn by hand about `axis` (view space): from then on the body keeps spinning that way
   * round its own pole, if that is mostly what the turn did.
   */
  turnedBy(axis) {
    const along = dot3(unit(axis), this.pole());
    if (Math.abs(along) >= 0.5) this.dir = Math.sign(along);
  }

  /** Turns the body like a trackball; let go, it coasts, eases upright and spins on that way. */
  enableDrag() {
    const cv = this.canvas;
    cv.style.touchAction = "none";
    cv.style.cursor = "grab";
    cv.tabIndex = 0;
    let last = null;
    const perPx = () => Math.PI / ((2 * this.radius * cv.clientWidth) / this.size);
    cv.addEventListener("pointerdown", (e) => {
      if (this.ramp || !this.look) return;
      e.preventDefault();
      this.dragging = true;
      this.spinRate = 0;
      last = { x: e.clientX, y: e.clientY, t: e.timeStamp };
      cv.setPointerCapture(e.pointerId);
      cv.style.cursor = "grabbing";
    });
    cv.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      if (e.pointerType === "mouse" && e.buttons === 0) {
        end(e, true);
        return;
      }
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.5) return;
      const axis = [-dy / len, dx / len, 0];
      const angle = len * perPx();
      this.rotate(axis, angle);
      this.spinAxis = axis;
      this.spinRate = (angle / Math.max(8, e.timeStamp - last.t)) * 16;
      this.turnedBy(axis);
      last = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    });
    const end = (e, cut = false) => {
      if (!this.dragging) return;
      this.dragging = false;
      cv.style.cursor = "grab";
      if (cut || e.timeStamp - last.t > 80 || !this.auto) this.spinRate = 0;
    };
    cv.addEventListener("pointerup", (e) => end(e));
    cv.addEventListener("pointercancel", (e) => end(e, true));
    cv.addEventListener("lostpointercapture", (e) => end(e, true));
    addEventListener("blur", (e) => end(e, true));
    cv.addEventListener("keydown", (e) => {
      const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const k = keys[e.key];
      if (!k || !this.look) return;
      e.preventDefault();
      this.spinAxis = [-k[1], k[0], 0];
      this.turnedBy(this.spinAxis);
      if (this.auto) {
        this.spinRate = 0.07;
      } else {
        this.rotate(this.spinAxis, 0.25);
      }
    });
  }

  /**
   * Shows a body, building its texture in a worker meanwhile.
   *
   * @param {object} look
   * @param {string} seedName
   * @param {"none" | "fade"} [mode] "fade" shrinks the old body out and grows the new one in.
   * @returns {Promise<void>} Resolves once the new body is in place, or never if another call takes
   *   over first.
   */
  show(look, seedName, mode = "none") {
    const token = ++this.token;
    this.carrySpin();
    const seed = hashString(seedName);
    const ready = textureFor(look, seed, this.tw, this.th);
    if (mode === "none" || reducedMotion() || !this.look) {
      return new Promise((done) =>
        ready.then((t) => {
          if (token !== this.token) return;
          this.apply(look, seed, t);
          done();
          if (mode !== "none") this.appear();
        }),
      );
    }
    if (!this.out || this.out.playState === "idle") {
      this.out = this.canvas.animate([{ opacity: 0, transform: "scale(0.86)" }], {
        duration: 200,
        easing: "cubic-bezier(.4,0,1,1)",
        fill: "forwards",
      });
    }
    return new Promise((done) =>
      Promise.all([ready, this.out.finished])
        .then(([t]) => {
          if (token !== this.token) return;
          this.apply(look, seed, t);
          done();
          for (const a of this.canvas.getAnimations()) a.cancel();
          this.out = null;
          this.appear();
        })
        .catch(() => {}),
    );
  }

  /** Grows the body on show in from nothing. */
  appear() {
    if (reducedMotion()) return;
    this.canvas.animate(
      [
        { opacity: 0, transform: "scale(1.08)" },
        { opacity: 1, transform: "scale(1)" },
      ],
      { duration: 500, easing: "cubic-bezier(.2,.8,.2,1)" },
    );
  }

  /** Starts building a body's texture, so showing it later doesn't wait. */
  prepare(look, seedName) {
    textureFor(look, hashString(seedName), this.tw, this.th).catch(() => {});
  }

  /** Keeps the current spin as momentum that fades out, rather than stopping dead. */
  carrySpin() {
    if (!this.ramp) return;
    this.spinAxis = this.pole().map((x) => x * this.dir);
    this.spinRate = this.ramp.rate;
    this.ramp = null;
  }

  /**
   * Spins up, swaps to the new body at full speed behind a quick blur SURPRISE_SWAP_MS after the
   * call, then spins back down to the idle pace. Resolves right after the swap, as show() does.
   */
  surprise(look, seedName) {
    const token = ++this.token;
    const seed = hashString(seedName);
    const ready = textureFor(look, seed, this.tw, this.th);
    if (reducedMotion() || !this.look || !this.live) {
      this.ramp = null;
      return new Promise((done) =>
        ready.then((t) => {
          if (token === this.token) {
            this.apply(look, seed, t);
            done();
          }
        }),
      );
    }
    for (const a of this.canvas.getAnimations()) a.cancel();
    this.spinRate = 0;
    if (this.dragging) {
      this.dragging = false;
      this.canvas.style.cursor = "grab";
    }
    const r = (this.ramp = {
      t0: performance.now(),
      look,
      seed,
      tex: null,
      rate: this.speed,
      fading: false,
      swapped: false,
      done: null,
    });
    ready.then((t) => {
      r.tex = t;
    });
    return new Promise((done) => {
      r.done = done;
    });
  }

  stepRamp() {
    const r = this.ramp;
    const UP = SURPRISE_SWAP_MS;
    const DOWN = 1100;
    const PEAK = SURPRISE_PEAK;
    let t = performance.now() - r.t0;
    if (!r.swapped && t >= UP && !r.tex) {
      r.t0 = performance.now() - UP;
      t = UP;
    }
    const ease = (x) => {
      x = Math.max(0, Math.min(1, x));
      return x * x * (3 - 2 * x);
    };
    if (!r.fading && t >= UP - 130) {
      r.fading = true;
      r.out = this.canvas.animate([{ opacity: 0, filter: "blur(3px)" }], {
        duration: 130,
        easing: "ease-in",
        fill: "forwards",
      });
    }
    if (!r.swapped && t >= UP) {
      r.swapped = true;
      this.apply(r.look, r.seed, r.tex);
      this.canvas.animate(
        [
          { opacity: 0, filter: "blur(3px)" },
          { opacity: 1, filter: "blur(0px)" },
        ],
        { duration: 380, easing: "ease-out" },
      );
      r.out?.cancel();
      r.done();
    }
    r.rate =
      t < UP
        ? this.speed + (PEAK - this.speed) * ease(t / UP)
        : this.speed + (PEAK - this.speed) * (1 - ease((t - UP) / DOWN));
    if (!r.swapped) this.upright(0.12);
    this.M = mul(this.M, axisAngle([0, 1, 0], r.rate * this.dir));
    this.dirty = true;
    if (t >= UP + DOWN) this.ramp = null;
  }

  apply(look, seed, { tex, shiny }) {
    const turning = this.ramp
      ? this.pole().map((x) => x * this.dir)
      : this.spinRate > 0
        ? unit(this.spinAxis)
        : null;
    Object.assign(this, { look, seed, tex, shiny });
    this.blur = blurred(tex, this.tw, this.th);
    this.cube = this.live ? toCube(tex, shiny, this.tw, this.th) : null;
    const r = rng(seed);
    this.rings = look.rings ? (RINGS[look.rings.kind ?? look.rings] ?? RINGS.broad) : null;
    this.radius =
      this.size *
      (this.rings
        ? 0.46 / this.rings.outer
        : look.style === "neutron"
          ? 0.1
          : look.style === "whitedwarf"
            ? 0.18
            : look.style === "star"
              ? 0.3
              : 0.42);
    this.M = restPose(look, seed);
    r();
    this.rest = this.pole();
    const side = turning ? turning[1] : 0;
    this.dir = Math.abs(side) >= 0.3 ? Math.sign(side * this.rest[1]) : 1;
    if (this.spinRate > 0) this.spinAxis = this.rest.map((x) => x * this.dir);
    const shape =
      look.shape ?? (look.style === "lumpy" ? [1, 0.7 + r() * 0.12, 0.8 + r() * 0.12] : null);
    this.shape = shape ? (SHAPES[shape] ?? ellipsoid(shape)) : null;
    this.magnetic = null;
    if (look.style === "neutron") {
      this.magnetic = [Math.sin(0.6), Math.cos(0.6), 0];
      this.across = [
        [Math.cos(0.6), -Math.sin(0.6), 0],
        [0, 0, 1],
      ];
      this.sparks = Array.from({ length: 28 }, (_, i) => ({
        side: i % 2 ? 1 : -1,
        spread: Math.sqrt(r()) * 0.8,
        angle: r() * Math.PI * 2,
        phase: r(),
        pace: 0.75 + r() * 0.5,
      }));
      const S = Math.ceil(this.size / 2);
      this.beamCv = document.createElement("canvas");
      this.beamCv.width = S;
      this.beamCv.height = S;
      this.beamImg = this.beamCv.getContext("2d").createImageData(S, S);
    }
    const d = Math.ceil(this.radius * 2 * 1.3);
    this.off.width = d;
    this.off.height = d;
    this.img = this.off.getContext("2d").createImageData(d, d);
    this.atmo = look.atmosphere ? hex(look.atmosphere).map(toLinear) : null;
    this.geo = null;
    this.glow = look.heat > 0 ? look.heat : 0;
    this.speed = look.style === "neutron" ? 0.05 : look.style === "star" ? 0.0012 : 0.003;
    this.dirty = true;
    this.draw();
    if (this.live && !this.raf) this.loop();
  }

  upright(rate) {
    const pole = [this.M[1], this.M[4], this.M[7]];
    const c = dot3(pole, this.rest);
    if (c >= 0.99995) return;
    const axis = cross(pole, this.rest);
    this.rotate(
      Math.hypot(...axis) < 1e-6 ? [1, 0, 0] : unit(axis),
      Math.acos(Math.min(1, c)) * rate,
    );
  }

  loop() {
    let frame = 0;
    let every = 2;
    let cost = 0;
    const tick = () => {
      this.raf = requestAnimationFrame(tick);
      if (!this.visible || !this.look) return;
      frame++;
      if (this.ramp) this.stepRamp();
      else if (!this.dragging && this.auto) {
        if (this.spinRate > this.speed + 0.0005) {
          this.rotate(this.spinAxis, this.spinRate);
          this.spinRate *= 0.955;
        } else {
          this.spinRate = 0;
          this.upright(0.06);
          if (frame % every === 0) {
            this.M = mul(this.M, axisAngle([0, 1, 0], every * this.speed * this.dir));
            this.dirty = true;
            every = Math.max(2, Math.min(6, Math.ceil(cost / 8)));
          }
        }
      }
      if (this.magnetic && this.auto) this.dirty = true;
      if (frame % 120 === 0) this.M = orthonormalize(this.M);
      if (this.dirty) {
        this.dirty = false;
        const t = performance.now();
        this.draw();
        const ms = performance.now() - t;
        cost = cost ? cost * 0.8 + ms * 0.2 : ms;
      }
    };
    tick();
  }

  // Everything that depends only on a pixel's place on the disc, worked out once per body: its
  // surface normal, sunlight and edge smoothing.
  geometry() {
    if (this.shape) return this.shapedGeometry();
    const { look, img } = this;
    const data = img.data;
    const R = this.radius;
    const d = img.width;
    const c = d / 2;
    const emissive = EMISSIVE.has(look.style);
    const gas = look.style === "gas" || look.style === "ice" || look.style === "hazy";
    const atmo = this.atmo;
    const wrap = atmo ? 0.2 : 0.05;
    const knee = atmo ? 0.1 : 0.05;
    const softness = this.softness();
    const limb = emissive
      ? 0.5 - 0.15 * Math.min(1, Math.max(0, ((look.teff || 5800) - 4000) / 6000))
      : 0;
    const g = this.newGeo();
    g.dull = false;
    data.fill(0);
    let n = 0;
    const reach = ((atmo ? 1.09 : 1) + 1.5 / R) * R;
    for (let y = 0; y < d; y++) {
      const ry = y + 0.5 - c;
      if (Math.abs(ry) > reach) continue;
      const half = Math.sqrt(reach * reach - ry * ry);
      const x0 = Math.max(0, Math.floor(c - half - 0.5));
      const x1 = Math.min(d - 1, Math.ceil(c + half - 0.5));
      for (let x = x0; x <= x1; x++) {
        const o = (y * d + x) * 4;
        const dx = (x + 0.5 - c) / R;
        const dy = (y + 0.5 - c) / R;
        const r0 = Math.sqrt(dx * dx + dy * dy);
        let halo = 0;
        if (atmo && r0 < 1.09 && r0 > 0.9) {
          const s = Math.max(0, Math.min(1, ((dx * LIGHT[0] + dy * LIGHT[1]) / r0 + 0.05) / 0.5));
          const sun = s * s * (3 - 2 * s);
          halo = 0.6 * Math.min(1, (1 - (r0 - 1) / 0.09) ** 2) * sun;
        }
        if (r0 > 1 + 1 / R) {
          if (halo > 0) {
            data[o] = srgb(atmo[0]);
            data[o + 1] = srgb(atmo[1]);
            data[o + 2] = srgb(atmo[2]);
            data[o + 3] = 255 * halo;
          }
          continue;
        }
        if (n >= g.cap) continue;
        const rr = Math.min(1, r0);
        const nz = Math.sqrt(Math.max(0, 1 - rr * rr));
        let light;
        let amb = 0;
        let glow = 0;
        let rim = 0;
        let spec = 0;
        if (emissive) {
          light = 1 - limb * (1 - nz);
        } else {
          const ndl = dx * LIGHT[0] + dy * LIGHT[1] + nz * LIGHT[2];
          const diffuse = lambert((ndl + wrap) / (1 + wrap), knee);
          const t = (1 + ndl) / 2;
          const round = 0.35 + 0.65 * t * (2 - t);
          light = 1.05 * diffuse;
          amb = 0.016 * round * night(nz);
          if (gas) {
            light *= 0.72 + 0.28 * nz;
            amb *= 0.72 + 0.28 * nz;
          }
          if (diffuse > 0) {
            const h = dx * HALF[0] + dy * HALF[1] + nz * HALF[2];
            if (h > 0.88) spec = h ** 60 * 0.6;
          }
          glow = 1.25 * round;
          if (gas) glow *= 0.72 + 0.28 * nz;
          if (atmo) {
            const lit = Math.max(0, Math.min(1, (ndl + 0.05) / 0.5));
            const q = 1 - nz;
            rim = 0.75 * q * q * lit * lit * (3 - 2 * lit);
          }
        }
        g.pix[n] = o;
        g.nx[n] = dx;
        g.ny[n] = dy;
        g.nz[n] = nz;
        g.soft[n] = softness(nz);
        g.light[n] = light;
        g.amb[n] = amb;
        g.glow[n] = glow;
        g.rim[n] = rim;
        g.spec[n] = spec;
        const cover = Math.max(0, Math.min(1, (1 - r0) * R + 0.5));
        g.alpha[n] = 255 * cover;
        g.halo[n] = cover < 1 ? halo : 0;
        n++;
      }
    }
    g.n = n;
    this.geo = g;
  }

  // Near the edge a texture is squeezed into a few pixels, where detail would show as a thin line
  // along it; it fades out there instead, over a wider margin on cloudy worlds.
  softness(numbers = false) {
    const style = this.look.style;
    const [most, width] =
      style === "gas" || style === "ice" || style === "hazy"
        ? [0.85, 0.5]
        : this.atmo
          ? [0.6, 0.3]
          : [0.5, 0.12];
    if (numbers) return [most, width];
    return (nz) => {
      const t = Math.min(1, nz / width);
      return most * (1 - t * t * (3 - 2 * t));
    };
  }

  newGeo() {
    const cap = Math.ceil(Math.PI * (this.radius + 2) ** 2);
    if (this.geo?.cap === cap) return this.geo;
    const f = () => new Float32Array(cap);
    return {
      cap,
      pix: new Int32Array(cap),
      nx: f(),
      ny: f(),
      nz: f(),
      tx: f(),
      ty: f(),
      tz: f(),
      light: f(),
      amb: f(),
      glow: f(),
      rim: f(),
      spec: f(),
      alpha: new Uint8Array(cap),
      halo: f(),
      soft: f(),
    };
  }

  // For bodies built from ellipsoids, each pixel's ray is traced to the real surface, so the ground
  // stays put as the body turns. Redone every frame, so the inner loop allocates nothing.
  shapedGeometry() {
    if (this.shape.centre) return this.meshGeometry();
    const { img, M, shape } = this;
    const data = img.data;
    const R = this.radius;
    const d = img.width;
    const c = d / 2;
    const L = shape.lobes;
    const nl = L.length;
    const union = !shape.lens;
    const crease = shape.crease;
    const m0 = M[0];
    const m1 = M[1];
    const m2 = M[2];
    const m3 = M[3];
    const m4 = M[4];
    const m5 = M[5];
    const m6 = M[6];
    const m7 = M[7];
    const m8 = M[8];
    const K =
      this.lobeK?.length === nl * 12 ? this.lobeK : (this.lobeK = new Float64Array(nl * 12));
    for (let i = 0; i < nl; i++) {
      const { c: ctr, a } = L[i];
      const D = [1 / (a[0] * a[0]), 1 / (a[1] * a[1]), 1 / (a[2] * a[2])];
      const q = (j, k) =>
        D[0] * M[j * 3] * M[k * 3] +
        D[1] * M[j * 3 + 1] * M[k * 3 + 1] +
        D[2] * M[j * 3 + 2] * M[k * 3 + 2];
      const q00 = q(0, 0);
      const q01 = q(0, 1);
      const q02 = q(0, 2);
      const q11 = q(1, 1);
      const q12 = q(1, 2);
      const q22 = q(2, 2);
      const o = i * 12;
      K[o] = m0 * ctr[0] + m1 * ctr[1] + m2 * ctr[2];
      K[o + 1] = m3 * ctr[0] + m4 * ctr[1] + m5 * ctr[2];
      K[o + 2] = m6 * ctr[0] + m7 * ctr[1] + m8 * ctr[2];
      K[o + 3] = q00;
      K[o + 4] = q01;
      K[o + 5] = q02;
      K[o + 6] = q11;
      K[o + 7] = q12;
      K[o + 8] = q22;
      K[o + 9] = q00 - (q02 * q02) / q22;
      K[o + 10] = q01 - (q02 * q12) / q22;
      K[o + 11] = q11 - (q12 * q12) / q22;
    }
    const zs = new Float64Array(nl);
    const cov = new Float64Array(nl);
    const bands = new Float64Array(nl);
    for (let i = 0; i < nl; i++) bands[i] = 2 / (R * Math.min(...L[i].a));
    const span = new Float64Array(nl * 4);

    const g = this.newGeo();
    const {
      pix: gPix,
      nx: gNx,
      ny: gNy,
      nz: gNz,
      tx: gTx,
      ty: gTy,
      tz: gTz,
      light: gLight,
      amb: gAmb,
      alpha: gAlpha,
      soft: gSoft,
    } = g;
    const softness = this.softness();
    if (!g.dull) {
      g.glow.fill(0);
      g.rim.fill(0);
      g.spec.fill(0);
      g.halo.fill(0);
      g.dull = true;
    }
    data.fill(0);
    let n = 0;
    const lx = LIGHT[0];
    const ly = LIGHT[1];
    const lz = LIGHT[2];
    for (let y = 0; y < d; y++) {
      const py = (y + 0.5 - c) / R;
      let from = union ? Infinity : -Infinity;
      let to = union ? -Infinity : Infinity;
      for (let i = 0; i < nl; i++) {
        const o = i * 12;
        const Y = py - K[o + 1];
        const A = K[o + 9];
        const B = K[o + 10];
        const C = K[o + 11];
        const band = bands[i];
        const base = Y * Y * (B * B - A * C);
        const mid = K[o] - (B * Y) / A;
        const outer = base + A * (1 + band) * (1 + band);
        const inner = band < 1 ? base + A * (1 - band) * (1 - band) : -1;
        const so = outer > 0 ? Math.sqrt(outer) / A : -1;
        const si = inner > 0 ? Math.sqrt(inner) / A : -1;
        const j = i * 4;
        span[j] = so < 0 ? Infinity : mid - so;
        span[j + 1] = so < 0 ? -Infinity : mid + so;
        span[j + 2] = si < 0 ? Infinity : mid - si;
        span[j + 3] = si < 0 ? -Infinity : mid + si;
        if (union) {
          from = Math.min(from, span[j]);
          to = Math.max(to, span[j + 1]);
        } else {
          from = Math.max(from, span[j]);
          to = Math.min(to, span[j + 1]);
        }
      }
      if (!(from <= to)) continue;
      const x0 = Math.max(0, Math.floor(from * R + c - 0.5));
      const x1 = Math.min(d - 1, Math.ceil(to * R + c - 0.5));
      for (let x = x0; x <= x1; x++) {
        const px = (x + 0.5 - c) / R;
        let any = false;
        for (let i = 0; i < nl; i++) {
          const j = i * 4;
          if (px < span[j] || px > span[j + 1]) {
            cov[i] = 0;
            continue;
          }
          const o = i * 12;
          const X = px - K[o];
          const Y = py - K[o + 1];
          const A = K[o + 9];
          const B = K[o + 10];
          const C = K[o + 11];
          const d2 = A * X * X + 2 * B * X * Y + C * Y * Y;
          let cv = 1;
          if (px <= span[j + 2] || px >= span[j + 3]) {
            const de = Math.sqrt(Math.max(0, d2));
            const gx = A * X + B * Y;
            const gy = B * X + C * Y;
            const grad = Math.sqrt(gx * gx + gy * gy) / (de || 1) / R;
            cv = grad > 0 ? Math.max(0, Math.min(1, (1 - de) / grad + 0.5)) : de < 1 ? 1 : 0;
          }
          cov[i] = cv;
          if (cv > 0) {
            const q22 = K[o + 8];
            const b = K[o + 5] * X + K[o + 7] * Y;
            zs[i] = K[o + 2] + (-b + Math.sqrt(q22 * Math.max(0, 1 - d2))) / q22;
            any = true;
          }
        }
        if (!any) continue;
        let f = -1;
        let s = -1;
        let alpha;
        if (union) {
          alpha = 0;
          for (let i = 0; i < nl; i++) {
            if (cov[i] <= 0) continue;
            if (cov[i] > alpha) alpha = cov[i];
            if (f < 0 || zs[i] > zs[f]) {
              s = f;
              f = i;
            } else if (s < 0 || zs[i] > zs[s]) s = i;
          }
        } else {
          alpha = 1;
          for (let i = 0; i < nl; i++) {
            if (cov[i] < alpha) alpha = cov[i];
            if (f < 0 || zs[i] < zs[f]) {
              s = f;
              f = i;
            } else if (s < 0 || zs[i] < zs[s]) s = i;
          }
          if (alpha <= 0) continue;
        }
        if (n >= g.cap) continue;
        let zf = zs[f];
        let wf = 1;
        if (s >= 0 && cov[s] > 0) {
          if (union && cov[f] < 1) wf = cov[f];
          const gap = Math.abs(zs[f] - zs[s]);
          if (gap < crease) wf = Math.min(wf, 0.5 + (0.5 * gap) / crease);
        }
        let o = f * 12;
        let X = px - K[o];
        let Y = py - K[o + 1];
        let Z = zs[f] - K[o + 2];
        let nx = K[o + 3] * X + K[o + 4] * Y + K[o + 5] * Z;
        let ny = K[o + 4] * X + K[o + 6] * Y + K[o + 7] * Z;
        let nz = K[o + 5] * X + K[o + 7] * Y + K[o + 8] * Z;
        let k = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
        nx *= k;
        ny *= k;
        nz *= k;
        if (wf < 1) {
          o = s * 12;
          X = px - K[o];
          Y = py - K[o + 1];
          Z = zs[s] - K[o + 2];
          const ax = K[o + 3] * X + K[o + 4] * Y + K[o + 5] * Z;
          const ay = K[o + 4] * X + K[o + 6] * Y + K[o + 7] * Z;
          const az = K[o + 5] * X + K[o + 7] * Y + K[o + 8] * Z;
          const w = (1 - wf) / (Math.sqrt(ax * ax + ay * ay + az * az) || 1);
          nx = nx * wf + ax * w;
          ny = ny * wf + ay * w;
          nz = nz * wf + az * w;
          k = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
          nx *= k;
          ny *= k;
          nz *= k;
          if (wf < 0.5) zf = zs[s];
        }
        gTx[n] = px;
        gTy[n] = py;
        gTz[n] = zf;
        const ndl = nx * lx + ny * ly + nz * lz;
        gPix[n] = (y * d + x) * 4;
        gNx[n] = nx;
        gNy[n] = ny;
        gNz[n] = nz;
        gSoft[n] = softness(nz > 0 ? nz : 0);
        gLight[n] = 1.05 * lambert((ndl + 0.05) / 1.05, 0.05);
        gAmb[n] = 0.012 * night(nz > 0 ? nz : 0);
        gAlpha[n] = 255 * (alpha < 1 ? alpha : 1);
        n++;
      }
    }
    g.n = n;
    this.geo = g;
    this.geoPole = [m1, m4, m7];
  }

  // For mesh shapes: drawn with a depth buffer at 2 × 2 samples a pixel. Near the outline, and
  // where one lobe passes in front of another, a pixel takes a tent-filtered average of the samples
  // around it, so the edges come out smooth.
  meshGeometry() {
    const { img, M } = this;
    const data = img.data;
    const R = this.radius;
    const d = img.width;
    const c = d / 2;
    const mesh = meshFor(this.shape);
    const { nv, nt, tris } = mesh;
    const m0 = M[0];
    const m1 = M[1];
    const m2 = M[2];
    const m3 = M[3];
    const m4 = M[4];
    const m5 = M[5];
    const m6 = M[6];
    const m7 = M[7];
    const m8 = M[8];
    const D = d * 2;
    let v = this.meshView;
    if (v?.nv !== nv || v.D !== D) {
      const f = () => new Float64Array(nv);
      v = this.meshView = {
        nv,
        D,
        X: f(),
        Y: f(),
        Z: f(),
        NX: f(),
        NY: f(),
        NZ: f(),
        TX: f(),
        TY: f(),
        TZ: f(),
        tri: new Int32Array(D * D),
        z: new Float32Array(D * D),
        cls: new Uint8Array(d * d),
        pz: new Float32Array(d * d),
        edge: new Uint8Array(d * d),
      };
    }
    const { X, Y, Z, NX, NY, NZ, TX, TY, TZ, tri: tb, z: zb, cls, pz, edge } = v;
    let xmin = Infinity;
    let xmax = -Infinity;
    let ymin = Infinity;
    let ymax = -Infinity;
    const rot = (src, k, A, B, C) => {
      const x = src[k * 3];
      const y = src[k * 3 + 1];
      const z = src[k * 3 + 2];
      A[k] = m0 * x + m1 * y + m2 * z;
      B[k] = m3 * x + m4 * y + m5 * z;
      C[k] = m6 * x + m7 * y + m8 * z;
    };
    for (let k = 0; k < nv; k++) {
      rot(mesh.pos, k, X, Y, Z);
      rot(mesh.nrm, k, NX, NY, NZ);
      TX[k] = X[k];
      TY[k] = Y[k];
      TZ[k] = Z[k];
      X[k] = (X[k] * R + c) * 2 - 0.5;
      Y[k] = (Y[k] * R + c) * 2 - 0.5;
      if (X[k] < xmin) xmin = X[k];
      if (X[k] > xmax) xmax = X[k];
      if (Y[k] < ymin) ymin = Y[k];
      if (Y[k] > ymax) ymax = Y[k];
    }
    const i0 = Math.max(0, Math.floor(xmin) - 4);
    const i1 = Math.min(D - 1, Math.ceil(xmax) + 4);
    const j0 = Math.max(0, Math.floor(ymin) - 4);
    const j1 = Math.min(D - 1, Math.ceil(ymax) + 4);
    for (let j = j0; j <= j1; j++) tb.fill(-1, j * D + i0, j * D + i1 + 1);
    for (let t = 0; t < nt; t++) {
      const a = tris[t * 3];
      const b = tris[t * 3 + 1];
      const e = tris[t * 3 + 2];
      const xa = X[a];
      const ya = Y[a];
      const xb = X[b];
      const yb = Y[b];
      const xc = X[e];
      const yc = Y[e];
      const area = (xb - xa) * (yc - ya) - (yb - ya) * (xc - xa);
      if (area <= 0) continue;
      const inv = 1 / area;
      const za = Z[a];
      const zb2 = Z[b];
      const zc = Z[e];
      const dzi = ((yb - yc) * za + (yc - ya) * zb2 + (ya - yb) * zc) * inv;
      const dzj = ((xc - xb) * za + (xa - xc) * zb2 + (xb - xa) * zc) * inv;
      let x0 = xa;
      let y0 = ya;
      let x1 = xb;
      let y1 = yb;
      let x2 = xc;
      let y2 = yc;
      let tx;
      let ty;
      if (y1 < y0) {
        tx = x0;
        ty = y0;
        x0 = x1;
        y0 = y1;
        x1 = tx;
        y1 = ty;
      }
      if (y2 < y1) {
        tx = x1;
        ty = y1;
        x1 = x2;
        y1 = y2;
        x2 = tx;
        y2 = ty;
      }
      if (y1 < y0) {
        tx = x0;
        ty = y0;
        x0 = x1;
        y0 = y1;
        x1 = tx;
        y1 = ty;
      }
      const top = Math.max(j0, Math.ceil(y0));
      const bottom = Math.min(j1, Math.floor(y2));
      if (top > bottom) continue;
      const long = (x2 - x0) / (y2 - y0);
      const upper = y1 > y0 ? (x1 - x0) / (y1 - y0) : 0;
      const lower = y2 > y1 ? (x2 - x1) / (y2 - y1) : 0;
      for (let j = top; j <= bottom; j++) {
        const xl = x0 + (j - y0) * long;
        const xs = j < y1 ? x0 + (j - y0) * upper : x1 + (j - y1) * lower;
        const from = Math.max(i0, Math.ceil((xl < xs ? xl : xs) - 1e-7));
        const to = Math.min(i1, Math.floor((xl < xs ? xs : xl) + 1e-7));
        let z = za + dzi * (from - xa) + dzj * (j - ya);
        for (let i = from, s = j * D + from; i <= to; i++, s++, z += dzi) {
          if (tb[s] < 0 || z > zb[s]) {
            tb[s] = t;
            zb[s] = z;
          }
        }
      }
    }
    const acc = new Float64Array(8);
    const open = mesh.open;
    const add = (t, i, j, k) => {
      const a = tris[t * 3];
      const b = tris[t * 3 + 1];
      const e = tris[t * 3 + 2];
      const xa = X[a];
      const ya = Y[a];
      const xb = X[b];
      const yb = Y[b];
      const xc = X[e];
      const yc = Y[e];
      const inv = k / ((xb - xa) * (yc - ya) - (yb - ya) * (xc - xa));
      const wa = ((xc - xb) * (j - yb) - (yc - yb) * (i - xb)) * inv;
      const wb = ((xa - xc) * (j - yc) - (ya - yc) * (i - xc)) * inv;
      const wc = k - wa - wb;
      acc[0] += NX[a] * wa + NX[b] * wb + NX[e] * wc;
      acc[1] += NY[a] * wa + NY[b] * wb + NY[e] * wc;
      acc[2] += NZ[a] * wa + NZ[b] * wb + NZ[e] * wc;
      acc[3] += TX[a] * wa + TX[b] * wb + TX[e] * wc;
      acc[4] += TY[a] * wa + TY[b] * wb + TY[e] * wc;
      acc[5] += TZ[a] * wa + TZ[b] * wb + TZ[e] * wc;
      acc[6] += open[a] * wa + open[b] * wb + open[e] * wc;
      acc[7] += k;
    };

    const p0 = (i0 >> 1) + 1;
    const p1 = (i1 >> 1) - 1;
    const q0 = (j0 >> 1) + 1;
    const q1 = (j1 >> 1) - 1;
    const JUMP = 0.03;
    for (let y = q0; y <= q1; y++) {
      for (let x = p0; x <= p1; x++) {
        const s = y * 2 * D + x * 2;
        const o = y * d + x;
        const h0 = tb[s] >= 0;
        const h1 = tb[s + 1] >= 0;
        const h2 = tb[s + D] >= 0;
        const h3 = tb[s + D + 1] >= 0;
        if (h0 && h1 && h2 && h3) {
          const z0 = zb[s];
          const z1 = zb[s + 1];
          const z2 = zb[s + D];
          const z3 = zb[s + D + 1];
          const lo = Math.min(z0, z1, z2, z3);
          const hi = Math.max(z0, z1, z2, z3);
          cls[o] = hi - lo < JUMP ? 1 : 2;
          pz[o] = (lo + hi) / 2;
        } else {
          cls[o] = h0 || h1 || h2 || h3 ? 2 : 0;
        }
      }
    }
    for (let y = q0 - 1; y <= q1 + 1; y++) edge.fill(0, y * d + p0 - 1, y * d + p1 + 2);
    for (let y = q0; y < q1; y++) {
      for (let x = p0; x < p1; x++) {
        const o = y * d + x;
        const own = cls[o];
        if (own === 2) {
          edge[o] = 1;
          continue;
        }
        const r = cls[o + 1];
        const b = cls[o + d];
        if (r !== own || (own === 1 && Math.abs(pz[o + 1] - pz[o]) > JUMP)) {
          edge[o] = 1;
          edge[o + 1] = 1;
        }
        if (b !== own || (own === 1 && Math.abs(pz[o + d] - pz[o]) > JUMP)) {
          edge[o] = 1;
          edge[o + d] = 1;
        }
      }
    }

    const g = this.newGeo();
    const {
      pix: gPix,
      nx: gNx,
      ny: gNy,
      nz: gNz,
      tx: gTx,
      ty: gTy,
      tz: gTz,
      light: gLight,
      amb: gAmb,
      alpha: gAlpha,
      soft: gSoft,
    } = g;
    if (!g.dull) {
      g.glow.fill(0);
      g.rim.fill(0);
      g.spec.fill(0);
      g.halo.fill(0);
      g.dull = true;
    }
    const [most, width] = this.softness(true);
    const lx = LIGHT[0];
    const ly = LIGHT[1];
    const lz = LIGHT[2];
    const cap = g.cap;
    data.fill(0);
    const TENT = [1 / 8, 3 / 8, 3 / 8, 1 / 8];
    const gt = new Int32Array(16);
    const gw = new Float64Array(16);
    const gi = new Float64Array(16);
    const gj = new Float64Array(16);
    let n = 0;
    for (let y = q0; y <= q1; y++) {
      for (let x = p0; x <= p1; x++) {
        const o = y * d + x;
        const same = edge[o] === 0;
        if (same && cls[o] === 0) continue;
        if (n >= cap) continue;
        let ax;
        let ay;
        let az;
        let sx;
        let sy;
        let sz;
        let op;
        let w;
        if (same) {
          const t = tb[y * 2 * D + x * 2];
          const i = x * 2 + 0.5;
          const j = y * 2 + 0.5;
          const a = tris[t * 3];
          const b = tris[t * 3 + 1];
          const e = tris[t * 3 + 2];
          const xa = X[a];
          const ya = Y[a];
          const xb = X[b];
          const yb = Y[b];
          const xc = X[e];
          const yc = Y[e];
          const inv = 1 / ((xb - xa) * (yc - ya) - (yb - ya) * (xc - xa));
          const wa = ((xc - xb) * (j - yb) - (yc - yb) * (i - xb)) * inv;
          const wb = ((xa - xc) * (j - yc) - (ya - yc) * (i - xc)) * inv;
          const wc = 1 - wa - wb;
          ax = NX[a] * wa + NX[b] * wb + NX[e] * wc;
          ay = NY[a] * wa + NY[b] * wb + NY[e] * wc;
          az = NZ[a] * wa + NZ[b] * wb + NZ[e] * wc;
          sx = TX[a] * wa + TX[b] * wb + TX[e] * wc;
          sy = TY[a] * wa + TY[b] * wb + TY[e] * wc;
          sz = TZ[a] * wa + TZ[b] * wb + TZ[e] * wc;
          op = open[a] * wa + open[b] * wb + open[e] * wc;
          w = 1;
        } else {
          acc[0] = acc[1] = acc[2] = acc[3] = acc[4] = acc[5] = acc[6] = acc[7] = 0;
          let m = 0;
          for (let a = 0; a < 4; a++) {
            const j = y * 2 - 1 + a;
            for (let b = 0; b < 4; b++) {
              const i = x * 2 - 1 + b;
              const t = tb[j * D + i];
              if (t < 0) continue;
              const k = TENT[a] * TENT[b];
              let e = 0;
              while (e < m && gt[e] !== t) e++;
              if (e === m) {
                gt[m] = t;
                gw[m] = 0;
                gi[m] = 0;
                gj[m] = 0;
                m++;
              }
              gw[e] += k;
              gi[e] += i * k;
              gj[e] += j * k;
            }
          }
          for (let e = 0; e < m; e++) add(gt[e], gi[e] / gw[e], gj[e] / gw[e], gw[e]);
          w = acc[7];
          if (w <= 0.004) continue;
          ax = acc[0];
          ay = acc[1];
          az = acc[2];
          sx = acc[3] / w;
          sy = acc[4] / w;
          sz = acc[5] / w;
          op = acc[6] / w;
        }
        const len = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
        const nx = ax / len;
        const ny = ay / len;
        const nz = az / len;
        const up = nz > 0 ? nz : 0;
        const ndl = nx * lx + ny * ly + nz * lz;
        gPix[n] = o * 4;
        gNx[n] = nx;
        gNy[n] = ny;
        gNz[n] = nz;
        gTx[n] = sx;
        gTy[n] = sy;
        gTz[n] = sz;
        const ao = 0.55 + 0.45 * op;
        gLight[n] = 1.05 * lambert((ndl + 0.05) / 1.05, 0.05) * ao;
        gAmb[n] = 0.05 * night(up) * ao;
        const st = up < width ? up / width : 1;
        gSoft[n] = most * (1 - st * st * (3 - 2 * st));
        gAlpha[n] = w < 1 ? 255 * w : 255;
        n++;
      }
    }
    g.n = n;
    this.geo = g;
  }

  // A shape's outline and shading change as it turns, unless it is the same all the way round its
  // pole and turning about that pole.
  geoStale() {
    if (!this.geo) return true;
    if (!this.shape) return false;
    const P = this.geoPole;
    const M = this.M;
    return (
      !this.shape.axial ||
      !P ||
      Math.abs(P[0] - M[1]) + Math.abs(P[1] - M[4]) + Math.abs(P[2] - M[7]) > 1e-7
    );
  }

  draw() {
    const { ctx, size, look, tex, shiny, img, M } = this;
    if (this.geoStale()) this.geometry();
    const {
      n,
      pix,
      nx,
      ny,
      nz,
      tx,
      ty,
      tz,
      light,
      amb,
      glow: glowK,
      rim,
      spec,
      alpha,
      halo,
      soft,
    } = this.geo;
    const blur = this.blur.data;
    const BW = this.blur.W;
    const BH = this.blur.H;
    const sx = this.shape ? tx : nx;
    const sy = this.shape ? ty : ny;
    const sz = this.shape ? tz : nz;
    const emissive = EMISSIVE.has(look.style);
    const R = this.radius;
    const c = img.width / 2;
    const TW = this.tw;
    const TH = this.th;
    const data = img.data;
    const atmo = this.atmo;
    const glow = this.glow;
    const wet = look.style === "earth";
    const m0 = M[0];
    const m1 = M[1];
    const m2 = M[2];
    const m3 = M[3];
    const m4 = M[4];
    const m5 = M[5];
    const m6 = M[6];
    const m7 = M[7];
    const m8 = M[8];
    const INV_TAU = 1 / (2 * Math.PI);
    const INV_PI = 1 / Math.PI;
    const cube = this.cube;
    const src = cube ? cube.tex : tex;
    const cubeWet = cube?.wet;
    const CS = cube?.S;
    const halfF = cube ? cube.F / 2 : 0;
    // sample() writes its colour here: numbers in variables shared with a closure are boxed on
    // every change, which this hot path can't afford.
    const tc = new Float64Array(3);
    let wetHere = 0;
    const sample = (bx, by, bz) => {
      let i00;
      let i10;
      let i01;
      let i11;
      let fx;
      let fy;
      if (cube) {
        const ax = bx < 0 ? -bx : bx;
        const ay = by < 0 ? -by : by;
        const az = bz < 0 ? -bz : bz;
        let face;
        let u;
        let v;
        let ma;
        if (ax >= ay && ax >= az) {
          ma = ax;
          v = by;
          if (bx > 0) {
            face = 0;
            u = -bz;
          } else {
            face = 1;
            u = bz;
          }
        } else if (ay >= az) {
          ma = ay;
          u = bx;
          if (by > 0) {
            face = 2;
            v = -bz;
          } else {
            face = 3;
            v = bz;
          }
        } else {
          ma = az;
          v = by;
          if (bz > 0) {
            face = 4;
            u = bx;
          } else {
            face = 5;
            u = -bx;
          }
        }
        const k2 = halfF / ma;
        const tu = u * k2 + halfF + 0.5;
        const tv = v * k2 + halfF + 0.5;
        const x0 = tu | 0;
        const y0 = tv | 0;
        fx = tu - x0;
        fy = tv - y0;
        i00 = (face * CS + y0) * CS + x0;
        wetHere = cubeWet[i00];
        i10 = (i00 + 1) * 3;
        i01 = (i00 + CS) * 3;
        i11 = (i00 + CS + 1) * 3;
        i00 *= 3;
      } else {
        let u = atan2(bx, bz) * INV_TAU;
        if (u < 0) u += 1;
        u = u * TW - 0.5;
        const v = (atan2(by, Math.sqrt(bx * bx + bz * bz)) * INV_PI + 0.5) * (TH - 1);
        let x0 = Math.floor(u);
        fx = u - x0;
        if (x0 < 0) x0 += TW;
        else if (x0 >= TW) x0 -= TW;
        const x1 = x0 + 1 === TW ? 0 : x0 + 1;
        const y0 = Math.min(TH - 1, Math.floor(v));
        const y1 = Math.min(TH - 1, y0 + 1);
        fy = v - y0;
        i00 = (y0 * TW + x0) * 3;
        i10 = (y0 * TW + x1) * 3;
        i01 = (y1 * TW + x0) * 3;
        i11 = (y1 * TW + x1) * 3;
        wetHere = shiny[y0 * TW + x0];
      }
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      tc[0] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
      tc[1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
      tc[2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
    };
    const planar = !!this.shape?.centre;

    for (let k = 0; k < n; k++) {
      const x = sx[k];
      const y = sy[k];
      const z = sz[k];
      const bx = m0 * x + m3 * y + m6 * z;
      const by = m1 * x + m4 * y + m7 * z;
      const bz = m2 * x + m5 * y + m8 * z;
      let r;
      let g;
      let b;
      // A shape with a neck takes three flat projections, one along each axis, weighted by how
      // squarely the surface faces it, so that no stretch of surface smears a single texel.
      if (planar) {
        const ex = nx[k];
        const ey = ny[k];
        const ez = nz[k];
        const ux = m0 * ex + m3 * ey + m6 * ez;
        const uy = m1 * ex + m4 * ey + m7 * ez;
        const uz = m2 * ex + m5 * ey + m8 * ez;
        let wx = ux * ux;
        let wy = uy * uy;
        let wz = uz * uz;
        wx *= wx;
        wy *= wy;
        wz *= wz;
        wx *= wx;
        wy *= wy;
        wz *= wz;
        const sum = wx + wy + wz;
        wx /= sum;
        wy /= sum;
        wz /= sum;
        r = g = b = 0;
        if (wx > 0.02) {
          sample(ux > 0 ? 1 : -1, by, bz);
          r += tc[0] * wx;
          g += tc[1] * wx;
          b += tc[2] * wx;
        }
        if (wy > 0.02) {
          sample(bx, uy > 0 ? 1 : -1, bz);
          r += tc[0] * wy;
          g += tc[1] * wy;
          b += tc[2] * wy;
        }
        if (wz > 0.02) {
          sample(bx, by, uz > 0 ? 1 : -1);
          r += tc[0] * wz;
          g += tc[1] * wz;
          b += tc[2] * wz;
        }
        const kept = (wx > 0.02 ? wx : 0) + (wy > 0.02 ? wy : 0) + (wz > 0.02 ? wz : 0);
        r /= kept;
        g /= kept;
        b /= kept;
      } else {
        sample(bx, by, bz);
        r = tc[0];
        g = tc[1];
        b = tc[2];
      }
      const L = light[k];
      let nr = r;
      let ng = g;
      let nb = b;
      const sf = soft[k];
      if (sf > 0) {
        let u = atan2(bx, bz) * INV_TAU;
        if (u < 0) u += 1;
        u = u * BW - 0.5;
        const v = (atan2(by, Math.sqrt(bx * bx + bz * bz)) * INV_PI + 0.5) * (BH - 1);
        let x0 = Math.floor(u);
        const fu = u - x0;
        if (x0 < 0) x0 += BW;
        const x1 = x0 + 1 === BW ? 0 : x0 + 1;
        const y0 = Math.min(BH - 2, Math.floor(v));
        const fv = v - y0;
        const j00 = (y0 * BW + x0) * 3;
        const j10 = (y0 * BW + x1) * 3;
        const j01 = j00 + BW * 3;
        const j11 = j10 + BW * 3;
        const a00 = (1 - fu) * (1 - fv);
        const a10 = fu * (1 - fv);
        const a01 = (1 - fu) * fv;
        const a11 = fu * fv;
        // Towards the edge the texture gives way to its blurred copy, standing in for haze: that
        // may always tone a bright band down, but lifts a dark one only as far as sunlight reaches.
        const dr = (blur[j00] * a00 + blur[j10] * a10 + blur[j01] * a01 + blur[j11] * a11 - r) * sf;
        const dg =
          (blur[j00 + 1] * a00 +
            blur[j10 + 1] * a10 +
            blur[j01 + 1] * a01 +
            blur[j11 + 1] * a11 -
            g) *
          sf;
        const db =
          (blur[j00 + 2] * a00 +
            blur[j10 + 2] * a10 +
            blur[j01 + 2] * a01 +
            blur[j11 + 2] * a11 -
            b) *
          sf;
        let up = 1;
        if (!emissive) {
          const t =
            L < LIFT_FROM ? 0 : L > LIFT_FULL ? 1 : (L - LIFT_FROM) / (LIFT_FULL - LIFT_FROM);
          up = t * t * (3 - 2 * t);
        }
        if (dr < 0) {
          r += dr;
          nr = r;
        } else {
          r += dr * up;
        }
        if (dg < 0) {
          g += dg;
          ng = g;
        } else {
          g += dg * up;
        }
        if (db < 0) {
          b += db;
          nb = b;
        } else {
          b += db * up;
        }
      }
      if (emissive) {
        r *= L;
        g *= L;
        b *= L;
      } else {
        const lum = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
        const A = amb[k];
        r = r * L + nr * A;
        g = g * L + ng * A;
        b = b * L + nb * A;
        if (wet && spec[k] > 0.002 && wetHere) {
          const s = spec[k];
          r += s;
          g += s;
          b += s * 0.95;
        }
        if (glow) {
          const e = glowK[k] * glow * (0.04 + 0.55 * lum);
          r += 0.42 * e;
          g += 0.09 * e;
          b += 0.02 * e;
        }
        if (atmo) {
          const a = rim[k];
          r += (atmo[0] - r) * a;
          g += (atmo[1] - g) * a;
          b += (atmo[2] - b) * a;
        }
        // Never darker than the sky, or the night side's edge would outline itself in black.
        if (r < SKY[0]) r = SKY[0];
        if (g < SKY[1]) g = SKY[1];
        if (b < SKY[2]) b = SKY[2];
      }
      const o = pix[k];
      const h = halo[k];
      if (h > 0) {
        const a = alpha[k] / 255;
        const hb = h * (1 - a);
        const out = a + hb;
        data[o] = srgb((r * a + atmo[0] * hb) / out);
        data[o + 1] = srgb((g * a + atmo[1] * hb) / out);
        data[o + 2] = srgb((b * a + atmo[2] * hb) / out);
        data[o + 3] = 255 * out;
      } else {
        data[o] = srgb(r);
        data[o + 1] = srgb(g);
        data[o + 2] = srgb(b);
        data[o + 3] = alpha[k];
      }
    }
    this.off.getContext("2d").putImageData(img, 0, 0);

    ctx.clearRect(0, 0, size, size);
    const cx = size / 2;
    const cy = size / 2;

    if (emissive) {
      const [r, g, b] = look.rgb;
      // Hotter stars bloom further. The glow scales with the disc and fades out with no hard edge.
      const heat = Math.max(0, Math.log2((look.teff || 5800) / 3000));
      const glowR = Math.min(size / 2, R * (1.25 + 0.3 * heat));
      const a = Math.min(0.7, 0.3 + 0.06 * heat);
      const grd = ctx.createRadialGradient(cx, cy, R * 0.9, cx, cy, glowR);
      const top = Math.max(r, g, b) || 1;
      const lift = (v) => Math.round(255 - (255 - (v * 255) / top) * 0.6);
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const k = (1 - t) ** 3 * (1 - 0.55 * Math.sqrt(t));
        grd.addColorStop(t, `rgba(${lift(r)},${lift(g)},${lift(b)},${(a * k).toFixed(4)})`);
      }
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, size, size);
    }

    let ring = null;
    if (this.rings) {
      const N = [M[1], M[4], M[7]];
      let u = [N[1], -N[0], 0];
      const ul = Math.hypot(u[0], u[1]);
      u = ul < 1e-3 ? [1, 0, 0] : [u[0] / ul, u[1] / ul, 0];
      const v = cross(N, u);
      const phi = Math.atan2(u[1], u[0]);
      const vy = -v[0] * Math.sin(phi) + v[1] * Math.cos(phi);
      ring = { phi, squash: Math.max(0.002, Math.abs(vy)), front: Math.sign(v[2] * vy) || 1 };
    }
    // Rings lie in the equatorial plane: the far half is drawn before the body, the near one after.
    const drawRings = (front) => {
      if (!ring) return;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(ring.phi);
      ctx.beginPath();
      const nearSide = front ? ring.front : -ring.front;
      ctx.rect(-size, nearSide > 0 ? 0 : -size, size * 2, size);
      ctx.clip();
      const { inner, outer, count, width, alpha, gap, colors } = this.rings;
      const pal = look.ringColors || colors;
      for (let i = 0; i < count; i++) {
        const f = i / (count - 1);
        if (gap && Math.abs(f - gap) < 0.05) continue; // a gap swept clear by a moon
        const rad = R * (inner + f * (outer - inner));
        ctx.beginPath();
        ctx.ellipse(0, 0, rad, rad * ring.squash, 0, 0, Math.PI * 2);
        ctx.strokeStyle = pal[i % pal.length];
        ctx.globalAlpha = alpha[0] + alpha[1] * Math.abs(Math.sin(i * 1.7 + this.seed));
        ctx.lineWidth = R * width;
        ctx.stroke();
      }
      ctx.restore();
    };

    drawRings(false);
    ctx.drawImage(this.off, cx - c, cy - c);
    drawRings(true);
    if (this.magnetic) this.drawBeams(cx, cy);
  }

  // A pulsar's two beams, rendered as volumes at half resolution: each pixel adds up how much beam
  // its line of sight passes through, so a beam is dense where it leaves the star and fans out
  // thinner further away.
  drawBeams(cx, cy) {
    const { ctx, size, M, beamImg } = this;
    const R = this.radius;
    const S = beamImg.width;
    const step = size / S;
    const data = beamImg.data;
    const [mx, my, mzRaw] = apply(M, this.magnetic);
    const mz = Math.abs(mzRaw) < 1e-4 ? 1e-4 : mzRaw;
    const len = (size / 2 / R) * 0.95;
    const Rpx = R / step;
    for (let py = 0; py < S; py++) {
      const y = ((py + 0.5) * step - cy) / R;
      for (let px = 0; px < S; px++) {
        const x = ((px + 0.5) * step - cx) / R;
        const rho2 = x * x + y * y;
        const q = x * mx + y * my;
        let lo = (-len - q) / mz;
        let hi = (len - q) / mz;
        if (lo > hi) {
          const t = lo;
          lo = hi;
          hi = t;
        }
        const cover = Math.max(0, Math.min(1, (1 - Math.sqrt(rho2)) * Rpx + 0.5));
        let sum = cover < 1 ? (1 - cover) * beamSum(lo, hi, rho2, q, mz, len) : 0;
        if (cover > 0) {
          sum +=
            cover * beamSum(Math.max(lo, rho2 < 1 ? Math.sqrt(1 - rho2) : 0), hi, rho2, q, mz, len);
        }
        const o = (py * S + px) * 4;
        const alpha = 1 - Math.exp(-sum);
        data[o] = 150 + 105 * alpha;
        data[o + 1] = 190 + 65 * alpha;
        data[o + 2] = 255;
        data[o + 3] = 255 * alpha;
      }
    }
    this.beamCv.getContext("2d").putImageData(beamImg, 0, 0);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(this.beamCv, 0, 0, size, size);

    const t = performance.now() / 1000;
    const m = apply(M, this.magnetic);
    const e1 = apply(M, this.across[0]);
    const e2 = apply(M, this.across[1]);
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(1, size / 360);
    for (const s of this.sparks) {
      const u = (t * 0.45 * s.pace + s.phase) % 1;
      const at = (d) => {
        const r = s.spread * 0.27 * d;
        const ca = Math.cos(s.angle) * r;
        const sa = Math.sin(s.angle) * r;
        return [0, 1, 2].map((i) => s.side * m[i] * d + e1[i] * ca + e2[i] * sa);
      };
      const d = 1.1 + u * (len - 1.1);
      const w = at(1);
      let from = Math.max(1.05, d - 0.5);
      if (w[2] < 0) from = Math.max(from, 1 / Math.hypot(w[0], w[1]));
      if (from >= d) continue;
      const head = at(d);
      const tail = at(from);
      const a = Math.min(1, u * 10) * (1 - u) ** 1.5 * 0.9;
      ctx.strokeStyle = `rgba(235,245,255,${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(cx + tail[0] * R, cy + tail[1] * R);
      ctx.lineTo(cx + head[0] * R, cy + head[1] * R);
      ctx.stroke();
    }
    ctx.restore();
  }
}

const CONES = [
  [0.27, 2.6],
  [0.1, 15],
];

// How much beam the line of sight through (x, y) crosses between lo and hi, for both cones.
function beamSum(lo, hi, rho2, q, mz, len) {
  if (hi <= lo) return 0;
  let sum = 0;
  for (const [k, w] of CONES) {
    const kk = 1 + k * k;
    let a = 1 - kk * mz * mz;
    if (Math.abs(a) < 1e-9) a = 1e-9;
    const b = -2 * kk * q * mz;
    const cc = rho2 - kk * q * q;
    const disc = b * b - 4 * a * cc;
    if (disc <= 0) continue;
    const sq = Math.sqrt(disc);
    let t1 = (-b - sq) / (2 * a);
    let t2 = (-b + sq) / (2 * a);
    if (t1 > t2) {
      const t = t1;
      t1 = t2;
      t2 = t;
    }
    sum +=
      w *
      (a > 0
        ? beamPath(t1, t2, lo, hi, q, mz, len)
        : beamPath(-Infinity, t1, lo, hi, q, mz, len) + beamPath(t2, Infinity, lo, hi, q, mz, len));
  }
  return sum;
}

// How much beam a line of sight crosses between t0 and t1. The density falls as 1/a² - 1/len²
// with distance a from the star, zero at the beam's end, so the integral has a closed form.
function beamPath(t0, t1, lo, hi, q, mz, len) {
  if (t0 < lo) t0 = lo;
  if (t1 > hi) t1 = hi;
  if (t1 <= t0) return 0;
  const inv = (t) => {
    const a = q + mz * t;
    return 1 / (a < 0 ? Math.min(a, -0.9) : Math.max(a, 0.9));
  };
  return Math.max(0, Math.abs((inv(t0) - inv(t1)) / mz) - (t1 - t0) / (len * len));
}
