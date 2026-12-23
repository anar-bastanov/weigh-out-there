// Fetches the NASA Exoplanet Archive and writes the gravity-sorted chunks the site loads.
// Usage: node scripts/build-data.mjs [outDir]

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const OUT = process.argv[2] ?? "data";
const CHUNK = 250;
const G_EARTH = 9.80665;
const TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync";

async function query(adql) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${TAP}?query=${encodeURIComponent(adql)}&format=json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === 3) throw err;
      console.warn(`NASA query failed (${err.message}), retrying…`);
      await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
}

const r4 = (x) => (x == null || !Number.isFinite(x) ? null : Number(x.toPrecision(4)));

const rows = await query(`select pl_name, hostname, pl_bmasse, pl_rade, pl_eqt, pl_orbper, sy_dist,
  disc_year, discoverymethod, pl_bmassprov, pl_rade_reflink, pl_bmasselim, pl_radelim, pl_bmasseerr1, pl_bmasseerr2,
  st_teff, st_rad, st_mass, st_logg, st_spectype, sy_pnum from pscomppars`);

if (!Array.isArray(rows)) {
  throw new Error(
    `NASA answered with something other than a table: ${JSON.stringify(rows).slice(0, 200)}`,
  );
}

console.log(`NASA returned ${rows.length} planets`);

const bodies = [];

// Only planets whose mass and radius were both measured: not derived from each other, not
// bounds, and not too uncertain. Impossible densities (g/cm³) are catalogue errors; bodies
// over 13 Jupiter masses are brown dwarfs, which may be far denser.
function measured(r) {
  if (!(r.pl_bmasse > 0) || !(r.pl_rade > 0)) return false;
  if (!["Mass", "Msin(i)/sin(i)"].includes(r.pl_bmassprov)) return false;
  if (!r.pl_rade_reflink || r.pl_rade_reflink.includes("CALCULATED")) return false;
  if (r.pl_bmasselim || r.pl_radelim) return false;
  const err = Math.max(Math.abs(r.pl_bmasseerr1 ?? Infinity), Math.abs(r.pl_bmasseerr2 ?? 0));
  if (err > 0.5 * r.pl_bmasse) return false;
  const density = (5.514 * r.pl_bmasse) / r.pl_rade ** 3;
  return density <= (r.pl_bmasse < 13 * 317.83 ? 30 : 250);
}

for (const r of rows) {
  if (!measured(r)) continue;
  // ["p", name, host, g, massE, radiusE, tempK, periodDays, distPc, year, method, starMassSun]
  bodies.push([
    "p",
    r.pl_name,
    r.hostname,
    r4((G_EARTH * r.pl_bmasse) / r.pl_rade ** 2),
    r4(r.pl_bmasse),
    r4(r.pl_rade),
    r4(r.pl_eqt),
    r4(r.pl_orbper),
    r4(r.sy_dist),
    r.disc_year,
    r.discoverymethod,
    r4(r.st_mass),
  ]);
}

const planetCount = bodies.length;

const seen = new Set();

for (const r of rows) {
  if (seen.has(r.hostname)) continue;
  seen.add(r.hostname);
  // log g is in cgs units; failing that, from mass and radius in solar units (274 m/s² at the Sun)
  const g =
    r.st_logg != null
      ? 10 ** r.st_logg / 100
      : r.st_mass > 0 && r.st_rad > 0
        ? (274.0 * r.st_mass) / r.st_rad ** 2
        : null;
  if (!(g > 0)) continue;
  // ["s", name, g, teffK, radiusSun, massSun, distPc, spectralType, planetCount]
  bodies.push([
    "s",
    r.hostname,
    r4(g),
    r4(r.st_teff),
    r4(r.st_rad),
    r4(r.st_mass),
    r4(r.sy_dist),
    r.st_spectype || null,
    r.sy_pnum,
  ]);
}

// A partial answer from the archive must never replace a good deploy.
const MIN_PLANETS = 1000;
const MIN_STARS = 3000;

if (planetCount < MIN_PLANETS || bodies.length - planetCount < MIN_STARS) {
  throw new Error(
    `Only ${planetCount} planets and ${bodies.length - planetCount} stars passed: not deploying that.`,
  );
}

const gOf = (b) => (b[0] === "p" ? b[3] : b[2]);
bodies.sort((a, b) => gOf(a) - gOf(b));

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const chunks = [];
// Dated names, so a page holding an older index never mixes it with newer chunks.
const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");

for (let i = 0; i * CHUNK < bodies.length; i++) {
  const part = bodies.slice(i * CHUNK, (i + 1) * CHUNK);
  const file = `chunk-${stamp}-${String(i).padStart(3, "0")}.json`;
  await writeFile(join(OUT, file), JSON.stringify(part));
  // [lowest g, highest g, file, planet count]
  chunks.push([gOf(part[0]), gOf(part.at(-1)), file, part.filter((b) => b[0] === "p").length]);
}

await writeFile(
  join(OUT, "index.json"),
  JSON.stringify({
    source: "NASA Exoplanet Archive",
    updated: new Date().toISOString(),
    planets: planetCount,
    stars: bodies.length - planetCount,
    chunks,
  }),
);

console.log(
  `Wrote ${planetCount} planets and ${bodies.length - planetCount} stars in ${chunks.length} chunks to ${OUT}/`,
);
