/** 32-bit FNV-1a hash of a string, for seeding. */
export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Seeded PRNG (mulberry32) returning numbers in [0, 1). */
export function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded 3D value noise. The returned function sums `oct` octaves, normalised to [0, 1]. */
export function makeNoise(seed) {
  const rand = rng(seed);
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    perm[i] = i;
    vals[i] = rand();
  }
  for (let i = 255; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const s = (t) => t * t * (3 - 2 * t);
  const lerp = (a, b, t) => a + (b - a) * t;
  const v = (x, y, z) => vals[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]];
  const noise = (x, y, z) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const xf = s(x - xi);
    const yf = s(y - yi);
    const zf = s(z - zi);
    return lerp(
      lerp(
        lerp(v(xi, yi, zi), v(xi + 1, yi, zi), xf),
        lerp(v(xi, yi + 1, zi), v(xi + 1, yi + 1, zi), xf),
        yf,
      ),
      lerp(
        lerp(v(xi, yi, zi + 1), v(xi + 1, yi, zi + 1), xf),
        lerp(v(xi, yi + 1, zi + 1), v(xi + 1, yi + 1, zi + 1), xf),
        yf,
      ),
      zf,
    );
  };
  return (x, y, z, oct = 5) => {
    let a = 0.5;
    let f = 1;
    let sum = 0;
    let norm = 0;
    for (let i = 0; i < oct; i++) {
      sum += a * noise(x * f, y * f, z * f);
      norm += a;
      a *= 0.5;
      f *= 2.03;
    }
    return sum / norm;
  };
}

/** "#rrggbb" to [r, g, b] in 0–255. */
export const hex = (h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];

/** An sRGB channel in 0–255 to linear light in 0–1. */
export const toLinear = (c) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** The colour at `t` in [0, 1] along a palette of evenly spaced RGB stops. */
export function gradient(pal, t) {
  t = Math.min(0.9999, Math.max(0, t)) * (pal.length - 1);
  const i = Math.floor(t);
  const f = t - i;
  const a = pal[i];
  const b = pal[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** RGB of a blackbody at `teff` kelvin, deepened so that pale star colours still read as tinted. */
export function starColor(teff) {
  const t = Math.max(1000, Math.min(40000, teff || 5800)) / 100;
  let r;
  let g;
  let b;
  if (t <= 66) {
    r = 255;
    g = 99.47 * Math.log(t) - 161.12;
    b = t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  } else {
    r = 329.7 * Math.pow(t - 60, -0.1332);
    g = 288.12 * Math.pow(t - 60, -0.0755);
    b = 255;
  }
  const c = (x) => Math.max(0, Math.min(255, x));
  return [c(r), c(g), c(b)].map((v) => 255 * (v / 255) ** 2.2);
}

/**
 * Generates an equirectangular surface texture for a body's look. Pure, so it can run in a worker.
 *
 * @param {object} look
 * @param {number} seed
 * @param {number} TW Width in texels.
 * @param {number} TH Height in texels.
 * @returns {{ tex: Float32Array, shiny: Uint8Array }} Linear-light RGB per texel, and a mask of
 *   shiny (ocean) texels.
 */
export function buildTexture(look, seed, TW, TH) {
  const noise = makeNoise(seed);
  const rand = rng(seed ^ 0x9e3779b9);
  const pal = (look.palette || ["#777777", "#aaaaaa"]).map(hex);
  const tex = new Float32Array(TW * TH * 3);
  const shiny = new Uint8Array(TW * TH);
  const style = look.style;

  const craters = [];
  if (["cratered", "lumpy", "rocky", "icy"].includes(style)) {
    const n = style === "cratered" ? 60 : style === "lumpy" ? 30 : 14;
    for (let i = 0; i < n; i++) {
      const u = rand() * 2 - 1;
      const th = rand() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const r = 0.02 + rand() ** 3 * 0.22;
      craters.push([s * Math.cos(th), u, s * Math.sin(th), r, Math.cos(r * 1.25)]);
    }
  }
  const bandFreq = 6 + rand() * 10;
  const warp = 0.6 + rand() * 1.2;
  const off = rand() * 100;
  const storm =
    style === "gas" && rand() < 0.7
      ? {
          lat: (rand() - 0.5) * 1.2,
          lon: rand() * Math.PI * 2,
          w: 0.25 + rand() * 0.2,
          h: 0.1 + rand() * 0.06,
        }
      : null;
  const sea = look.seaLevel ?? 0.52;
  const cloudy = look.clouds ?? 0.58;
  const spots = [];
  for (let i = 0; i < (look.spots || 0); i++) {
    // Spots keep near the equator on Sun-like stars and turn up anywhere on red dwarfs.
    const belt = look.spotSize > 1 ? 1.4 : 0.6;
    const lat = (rand() * 2 - 1) * belt;
    const lon = rand() * Math.PI * 2;
    const r = (0.04 + rand() ** 2 * 0.08) * (look.spotSize || 1);
    spots.push([Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon), r]);
  }
  const cells = look.cells ?? 14;
  const contrast = look.contrast ?? 0.35;
  const cellOct = cells < 8 ? 3 : 4;

  for (let y = 0; y < TH; y++) {
    const lat = (y / (TH - 1) - 0.5) * Math.PI;
    const cl = Math.cos(lat);
    const py = Math.sin(lat);
    for (let x = 0; x < TW; x++) {
      const lon = (x / TW) * Math.PI * 2;
      const px = cl * Math.cos(lon);
      const pz = cl * Math.sin(lon);
      let col;
      let wet = 0;
      switch (style) {
        case "gas": {
          const w = noise(px * 2 + off, py * 2, pz * 2, 4) - 0.5;
          const b = Math.sin(py * bandFreq + w * warp * 4) * 0.5 + 0.5;
          const fine = noise(px * 8, py * 40, pz * 8, 3) * 0.25;
          col = gradient(pal, b * 0.8 + fine);
          if (storm) {
            let dl = Math.abs(lon - storm.lon);
            dl = Math.min(dl, Math.PI * 2 - dl);
            const e = (dl / storm.w) ** 2 + ((lat - storm.lat) / storm.h) ** 2;
            if (e < 1) {
              const swirl = noise(px * 12, py * 12, pz * 12, 3);
              const k = (1 - e) ** 0.6;
              const eye = gradient(pal, 0.15 + swirl * 0.2);
              col = col.map((c, i) => c + (eye[i] * 1.1 - c) * k);
            }
          }
          break;
        }
        case "ice":
        case "hazy": {
          const w = noise(px * 2 + off, py * 3, pz * 2, 3) - 0.5;
          const b = Math.sin(py * (style === "ice" ? 5 : 3) + w * 2) * 0.5 + 0.5;
          col = gradient(pal, 0.25 + b * 0.5 + w * 0.3);
          break;
        }
        case "star":
        case "whitedwarf":
        case "neutron": {
          const n = noise(px * cells + off, py * cells, pz * cells, cellOct);
          // Capped, as brighter would clip to white.
          let k = Math.min(1.08, 1 + (n - 0.5) * contrast * (cells < 8 ? 2 : 1));
          for (const [sx, sy, sz, r] of spots) {
            const t = Math.acos(Math.min(1, px * sx + py * sy + pz * sz)) / r;
            // Umbra, then penumbra.
            if (t < 1.6) k *= t < 1 ? 0.45 + t * 0.15 : 0.6 + ((t - 1) / 0.6) * 0.4;
          }
          col = [look.rgb[0] * k, look.rgb[1] * k, look.rgb[2] * k];
          break;
        }
        case "earth": {
          const n = noise(px * 1.8 + off, py * 1.8, pz * 1.8, 6);
          if (n < sea) {
            col = gradient([pal[0], pal[1]], n / sea);
            wet = 1;
          } else {
            col = gradient([pal[2], pal[3]], ((n - sea) / (1 - sea)) * 2.2);
          }
          if (Math.abs(lat) > 1.2 + (noise(px * 4, py * 4, pz * 4, 3) - 0.5) * 0.4) {
            col = pal[4];
            wet = 0;
          }
          const cloud = noise(px * 3 + 50, py * 5, pz * 3, 5);
          if (cloud > cloudy) {
            const a = Math.min(1, (cloud - cloudy) * 5) * 0.85;
            col = col.map((c) => c + (255 - c) * a);
            if (a > 0.4) wet = 0;
          }
          break;
        }
        case "volcanic": {
          const n = noise(px * 3 + off, py * 3, pz * 3, 5);
          col = gradient(pal.slice(0, 2), n);
          const spot = noise(px * 9 + 20, py * 9, pz * 9, 2);
          if (spot > 0.66) col = gradient([pal[2], pal[3]], (spot - 0.66) * 4);
          break;
        }
        case "lava": {
          const n = noise(px * 3 + off, py * 3, pz * 3, 6);
          const crack = 1 - Math.abs(noise(px * 6 + 9, py * 6, pz * 6, 4) - 0.5) * 2;
          const m = look.molten || 0;
          col = gradient(pal, crack ** (6 - m * 4) * 0.9 + n * (0.25 + m * 0.2));
          break;
        }
        default: {
          const n = noise(px * 2.5 + off, py * 2.5, pz * 2.5, 6);
          col = gradient(pal, n * 1.15 - 0.05);
        }
      }
      for (const [cx, cy, cz, r, cosMax] of craters) {
        const dot = px * cx + py * cy + pz * cz;
        if (dot < cosMax) continue;
        const t = Math.acos(Math.min(1, dot)) / r;
        // Dark floor, bright rim.
        const k = t < 1 ? 0.78 + t * 0.12 : 1.15 - (t - 1) * 0.6;
        col = col.map((c) => c * k);
      }
      const i = (y * TW + x) * 3;
      tex[i] = toLinear(Math.min(255, col[0]));
      tex[i + 1] = toLinear(Math.min(255, col[1]));
      tex[i + 2] = toLinear(Math.min(255, col[2]));
      shiny[y * TW + x] = wet;
    }
  }
  return { tex, shiny };
}
