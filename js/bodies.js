import { SOLAR, BEYOND, ORBITS, GM } from "./solar.js";
import { starColor, hashString, rng } from "./texture.js";

export const G_EARTH = 9.80665;
const KM_PER_AU = 1.496e8;
const KM_PER_LY = 9.4607e12;
const LY_PER_PC = 3.26156;
const KM_PER_EARTH_RADIUS = 6371;
const KM_PER_SUN_RADIUS = 695700;
const G_NEWTON = 6.674e-11;
const massFrom = (g, radiusKm) => (radiusKm ? (g * (radiusKm * 1000) ** 2) / G_NEWTON : null);

const GM_SUN = 1.32712e11; // km³/s²
const escapeVelocity = (g, radiusKm) => Math.sqrt(2 * g * radiusKm * 1000) / 1000; // km/s
const orbitalSpeed = (gm, days) => Math.cbrt((2 * Math.PI * gm) / (days * 86400)); // km/s

const kms = (v) =>
  `${fmtNum(v)} km/s${v > 3000 ? `, ${fmtNum(v / 2997.92458, 2)}% of light speed` : ""}`;

const cap = (s) => s[0].toUpperCase() + s.slice(1);

/** The hand-written bodies: the Solar System, and two stars beyond it. */
export function curatedBodies() {
  return [...SOLAR.map((b) => curated(b, "solar")), ...BEYOND.map((b) => curated(b, "star"))];
}

function curated(b, source) {
  const star = ["star", "whitedwarf", "neutron"].includes(b.style);
  const sheet = [
    ["Surface gravity", `${fmtNum(b.g)} m/s²`],
    ["Radius", `${fmtNum(b.radiusKm)} km`],
    ["Escape velocity", kms(escapeVelocity(b.g, b.radiusKm))],
  ];
  const orbit = ORBITS[b.name];
  if (orbit) {
    const [parent, days, speed] = orbit;
    sheet.push(["Orbits", cap(parent)]);
    sheet.push([parent === "the Sun" ? "Year length" : "One lap takes", fmtPeriod(days)]);
    const v = speed ?? (GM[parent] && orbitalSpeed(GM[parent], days));
    if (v) sheet.push(["Orbital speed", kms(v)]);
  }
  return {
    id: (source === "solar" ? "sol:" : "star:") + b.name,
    name: b.title ?? b.name,
    inSentence: b.name,
    source,
    kind: b.kind,
    g: b.g,
    radiusKm: b.radiusKm,
    massKg: massFrom(b.g, b.radiusKm),
    distKm: b.ly != null ? b.ly * KM_PER_LY : b.dist * KM_PER_AU,
    tempK: b.tempK,
    surface: b.surface !== false,
    look: star
      ? { style: b.style, rgb: starColor(b.tempK), teff: b.tempK, spots: b.spots, tilt: b.tilt }
      : {
          style: b.style,
          palette: b.palette,
          rings: b.rings === true ? "broad" : (b.rings ?? null),
          atmosphere: b.atmosphere,
          shape: b.shape,
          tilt: b.tilt,
        },
    blurb: b.blurb,
    pack: b.pack,
    sheet,
  };
}

// Every random choice about a body is seeded by its name, so it looks and reads the same each time.
const pick = (list, r) => list[Math.floor(r() * list.length)];

// Nudges a palette in hue, saturation and lightness.
function vary(palette, r, hue = 10, sat = 0.18, light = 0.07) {
  const dh = (r() * 2 - 1) * hue;
  const ds = 1 + (r() * 2 - 1) * sat;
  const dl = (r() * 2 - 1) * light;
  return palette.map((h) => {
    let [red, green, blue] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
    const mx = Math.max(red, green, blue);
    const mn = Math.min(red, green, blue);
    const l = (mx + mn) / 2;
    const d = mx - mn;
    let H = 0;
    let S = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    if (d) {
      H =
        mx === red
          ? ((green - blue) / d + 6) % 6
          : mx === green
            ? (blue - red) / d + 2
            : (red - green) / d + 4;
    }
    H = (H * 60 + dh + 360) % 360;
    S = Math.min(1, S * ds);
    const L = Math.min(1, Math.max(0, l + dl));
    const C = (1 - Math.abs(2 * L - 1)) * S;
    const X = C * (1 - Math.abs(((H / 60) % 2) - 1));
    const m = L - C / 2;
    const [a, b, c] =
      H < 60
        ? [C, X, 0]
        : H < 120
          ? [X, C, 0]
          : H < 180
            ? [0, C, X]
            : H < 240
              ? [0, X, C]
              : H < 300
                ? [X, 0, C]
                : [C, 0, X];
    return (
      "#" +
      [a, b, c]
        .map((v) =>
          Math.round((v + m) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  });
}

const CATALOGUES = [
  [
    /^Kepler-/,
    "The name comes from the Kepler space telescope, which stared at 150,000 stars for four years looking for planets.",
  ],
  [
    /^K2-/,
    "K2 was the second career of the Kepler telescope, after two of its four reaction wheels broke.",
  ],
  [
    /^KOI-/,
    "KOI stands for Kepler Object of Interest: something that looked like a planet before anyone was sure.",
  ],
  [
    /^TOI-/,
    "TOI stands for TESS Object of Interest. TESS is a NASA telescope that scans almost the whole sky for planets.",
  ],
  [/^TIC /, "TIC is the TESS Input Catalog, a list of more than a billion stars."],
  [/^HD /, "HD is the Henry Draper Catalogue of stars, published between 1918 and 1924."],
  [/^HIP /, "HIP numbers come from Hipparcos, a 1990s satellite that measured where stars are."],
  [/^GJ /, "GJ is the Gliese–Jahreiß catalogue of stars near the Sun."],
  [
    /^WASP-/,
    "WASP stands for Wide Angle Search for Planets, run with cameras in the Canary Islands and South Africa.",
  ],
  [
    /^HATS?-/,
    "HAT stands for Hungarian-made Automated Telescope, a network of small robotic telescopes.",
  ],
  [/^KELT-/, "KELT stands for Kilodegree Extremely Little Telescope, which is its real name."],
  [
    /^NGTS-/,
    "NGTS stands for Next-Generation Transit Survey, a row of telescopes in Chile's Atacama Desert.",
  ],
  [/^CoRoT-/, "CoRoT was a French-led space telescope that hunted for planets from 2006 to 2013."],
  [/^XO-/, "The XO project started out with two telephoto camera lenses on Maui."],
  [/^TrES-/, "TrES stands for Trans-Atlantic Exoplanet Survey."],
  [/^Qatar-/, "The name comes from the Qatar Exoplanet Survey."],
  [
    /^OGLE-/,
    "OGLE stands for Optical Gravitational Lensing Experiment, a Polish-run survey in Chile.",
  ],
  [
    /^TRAPPIST-/,
    "TRAPPIST is a small telescope whose name is also a nod to Belgium's Trappist beers.",
  ],
  [/^EPIC /, "EPIC is the list of stars watched by K2, the Kepler telescope's second mission."],
  [
    /^LHS /,
    "LHS is a catalogue of stars that move unusually fast across the sky, usually because they are close.",
  ],
];

const catalogueFact = (name) => CATALOGUES.find(([re]) => re.test(name))?.[1] ?? "";

const METHODS = {
  "Transit": "Found by the slight dimming of its star each time it passes in front.",
  "Radial Velocity":
    "Found by the wobble it causes in its star, without anyone seeing it directly.",
  "Imaging": "One of the few exoplanets anyone has photographed: a faint dot beside its star.",
  "Microlensing":
    "Found when its star briefly magnified a star far behind it, an alignment that won't happen again.",
  "Transit Timing Variations":
    "Found because it tugs another planet, making that one pass its star early or late.",
  "Eclipse Timing Variations":
    "Found because it makes its two stars eclipse each other slightly early or late.",
  "Orbital Brightness Modulation":
    "Found from the way its star's light rises and falls as the planet goes round.",
  "Pulsar Timing": "Found from tiny delays in the ticks of the dead star it orbits.",
  "Astrometry":
    "Found from the tiny circle its star traces on the sky as the planet pulls it around.",
};

function densityFact(massE, radiusE) {
  const d = (5.514 * massE) / radiusE ** 3;
  return d < 0.24
    ? "Its average density is lower than cork's."
    : d < 1
      ? "Its average density is lower than water's, so in a big enough bath it would float."
      : d > 19.3
        ? "Its average density is higher than gold's, squeezed by its own weight."
        : d > 11.3
          ? "Its average density is higher than lead's."
          : d > 7.87
            ? "Its average density is higher than iron's."
            : "";
}

// Sudarsky's classes: the clouds a giant planet can have, and so its colour, by temperature.
const CLOUDS = [
  {
    below: 150,
    palette: ["#7a5536", "#c49a6c", "#ead6b4", "#a9703e", "#f4ead8"],
    atmosphere: "#f3e6cc",
    line: "A gas giant like Jupiter, cold enough for clouds of ammonia.",
  },
  {
    below: 350,
    palette: ["#8e979f", "#c4cbd0", "#eef0f0", "#aab2b8", "#f8f8f6"],
    atmosphere: "#eef4f8",
    line: "A gas giant cool enough for clouds of water, which would make it a brilliant white.",
  },
  {
    below: 850,
    palette: ["#1d3f8f", "#2f62c0", "#5b8fe0", "#3a6fcc", "#9fc2f2"],
    atmosphere: "#9cc4ff",
    line: "A gas giant too warm for clouds, so it is probably a clear, deep blue.",
  },
  {
    below: 1400,
    palette: ["#15151f", "#2a2838", "#463d52", "#352a36", "#5e5266"],
    atmosphere: "#7d6f9a",
    line: "Hot enough for sodium and potassium vapour, which soak up light: it may be darker than charcoal.",
  },
  {
    below: Infinity,
    palette: ["#2a0f0a", "#5c2014", "#9a3a1c", "#d86a2a", "#ffb070"],
    atmosphere: "#ff9a5a",
    line: "Hot enough for clouds made of rock, which may rain back down as molten droplets.",
  },
];

const cloudsAt = (t) => CLOUDS.find((c) => (t ?? 100) < c.below);
const glowAt = (t) => (t > 1400 ? Math.min(1, 0.2 + (t - 1400) / 2000) : 0);

const CLASSES = {
  brown: {
    kind: "Giant planet",
    surface: false,
    lines: [
      (m) =>
        `At ${fmtNum(m / 317.83)} times Jupiter's mass, it's heavy enough to be called a brown dwarf, something between a planet and a star.`,
      (m) =>
        `${cap(fmtNum(m / 317.83))} times Jupiter's mass: too heavy for a normal planet, too light to shine like a star.`,
    ],
  },
  hotjupiter: {
    kind: "Hot Jupiter",
    surface: false,
    lines: [
      (m, t) => cloudsAt(t).line,
      () =>
        "A gas giant parked so close to its star that it's hotter than any planet in our Solar System.",
    ],
  },
  gasgiant: { kind: "Gas giant", surface: false, lines: [(m, t) => cloudsAt(t).line] },
  hotneptune: {
    kind: "Hot Neptune",
    surface: false,
    lines: [
      () =>
        "A Neptune-sized world so close to its star that its atmosphere may be boiling off into space.",
      () =>
        "Planets like this are so rare close to their stars that the empty space they leave has a name: the hot Neptune desert. This one lives in it.",
    ],
  },
  neptune: {
    kind: "Ice giant",
    surface: false,
    lines: [
      () =>
        "An ice giant: a deep atmosphere over a slushy mix of water, ammonia and methane, like Neptune.",
      () =>
        "A world of Neptune's kind, probably a thick atmosphere over a hot, high-pressure ocean. Nobody knows what's at the bottom.",
    ],
  },
  minineptune: {
    kind: "Mini-Neptune",
    surface: false,
    lines: [
      () =>
        "Bigger than Earth and smaller than Neptune. Our Solar System has nothing like it, yet it's one of the most common kinds of planet.",
      () =>
        "Either a rocky core under a thick blanket of hydrogen or a planet-wide ocean. Telescopes can't tell which yet.",
    ],
  },
  lava: {
    kind: "Lava world",
    surface: true,
    lines: [
      () => "Hot enough that its surface is probably an ocean of molten rock.",
      () =>
        "So close to its star that rock melts, and probably locked with the same side always facing it.",
    ],
  },
  hotrock: {
    kind: "Hot rocky planet",
    surface: true,
    lines: [
      () => "A rocky world much too close to its star for liquid water.",
      () => "Rocky like Earth, but too hot for oceans: any it had would have boiled away long ago.",
    ],
  },
  temperate: {
    kind: "Temperate rocky planet",
    surface: true,
    lines: [
      () =>
        "A rocky world at a temperature where water could be liquid. Whether it actually has any, nobody knows.",
      () =>
        "One of the few rocky worlds warm enough for liquid water and cool enough to keep it, which is why astronomers watch it closely.",
    ],
  },
  frozen: {
    kind: "Frozen rocky planet",
    surface: true,
    lines: [() => "A rocky world colder than anywhere on Earth."],
  },
  rock: {
    kind: "Rocky planet",
    surface: true,
    lines: [() => "A rocky world we know little else about."],
  },
};

// Mass in Earth masses, radius in Earth radii, temperature in kelvin. Past 13 Jupiter masses it is
// a brown dwarf.
function classify(massE, radiusE, t) {
  if (massE >= 13 * 317.83) return "brown";
  if (radiusE >= 8) return t > 1000 ? "hotjupiter" : "gasgiant";
  if (radiusE >= 1.6) return t > 900 ? "hotneptune" : radiusE >= 3.5 ? "neptune" : "minineptune";
  if (t == null) return "rock";
  if (t > 1100) return "lava";
  if (t > 380) return "hotrock";
  if (t >= 180) return "temperate";
  return "frozen";
}

function planetLook(cls, t, r) {
  const ringFor = (kinds) => ({ kind: pick(kinds, r) });
  switch (cls) {
    case "brown":
      return {
        style: "gas",
        palette: vary(["#2b0b1a", "#5a1730", "#8a2f3a", "#c25a3a", "#e3925a"], r),
        heat: 0.5,
      };
    case "hotjupiter":
    case "gasgiant": {
      const c = cloudsAt(t);
      return {
        style: "gas",
        palette: vary(c.palette, r),
        atmosphere: c.atmosphere,
        heat: glowAt(t),
        rings: (t ?? 0) < 600 && r() < 0.3 ? ringFor(["broad", "broad", "narrow", "faint"]) : null,
      };
    }
    case "hotneptune":
      return {
        style: "hazy",
        atmosphere: "#ffc47a",
        palette: vary(
          t > 1500
            ? ["#4a2614", "#7a4426", "#a8703e", "#d8a868"]
            : ["#6b3f22", "#a8703e", "#d8a868", "#f0d6a4"],
          r,
        ),
      };
    case "neptune":
    case "minineptune": {
      const palette =
        t < 400
          ? ["#2f6f94", "#4f9ac0", "#8cc8dc", "#d2eef5"]
          : t < 700
            ? ["#1f3f9e", "#3a6bd8", "#78a2ee", "#cbdafa"]
            : ["#55657a", "#7d8ca0", "#a9b6c4", "#d5dce4"];
      return {
        style: "ice",
        palette: vary(palette, r),
        atmosphere: "#bfe8ff",
        rings: t < 400 && r() < 0.2 ? ringFor(["narrow", "faint"]) : null,
      };
    }
    case "lava":
      return {
        style: "lava",
        heat: 0.3 + 0.7 * Math.min(1, Math.max(0, (t - 1100) / 1500)),
        molten: Math.min(1, Math.max(0, (t - 1100) / 1500)),
        palette: vary(["#140604", "#3d1408", "#8a2a0b", "#e0571a", "#ffc060"], r, 6),
      };
    case "hotrock":
      return {
        style: "rocky",
        atmosphere: "#f4c98a",
        palette: vary(
          pick(
            [
              ["#4a2e1c", "#8a5a34", "#c18a52", "#e6c08a"],
              ["#2b2b2e", "#4a4a4f", "#6e6c6b", "#97928c"],
              ["#5a4a2a", "#8a7440", "#b8a060", "#e0cf98"],
            ],
            r,
          ),
          r,
        ),
      };
    case "temperate":
      return {
        style: "earth",
        atmosphere: "#7fb3ff",
        seaLevel: 0.36 + r() * 0.3,
        clouds: 0.52 + r() * 0.14,
        palette: vary(["#123f7a", "#1f63b0", "#4b7f3a", "#b09a62", "#f4f8fb"], r, 6, 0.1, 0.04),
      };
    case "frozen":
      return {
        style: "icy",
        atmosphere: "#dff1ff",
        palette: vary(
          pick(
            [
              ["#4a5560", "#7d8a96", "#b7c3cc", "#e9eef2", "#ffffff"],
              ["#6b4a42", "#a07a6e", "#d1b2a4", "#efe2da", "#ffffff"],
            ],
            r,
          ),
          r,
        ),
      };
    default:
      return {
        style: "rocky",
        palette: vary(
          pick(
            [
              ["#3e3a36", "#6b625a", "#9a8e82", "#c8bcae"],
              ["#5a3424", "#8a5440", "#b07a5e", "#d8b49a"],
            ],
            r,
          ),
          r,
        ),
      };
  }
}

function yearFact(days) {
  if (days == null) return "";
  if (days < 1) {
    return `Its whole year is shorter than an Earth day: ${fmtNum(days * 24, 2)} hours.`;
  }
  if (days < 365) {
    return `A year there lasts ${fmtPeriod(days)}, so you'd get ${fmtNum(365.25 / days, 2)} birthdays per Earth year.`;
  }
  const age = (30 * 365.25) / days;
  return `A year there lasts ${fmtPeriod(days)}, so a 30-year-old would ${age < 1 ? "not have had a first birthday yet" : `be about ${Math.round(age)}`}.`;
}

function puffedFact(massE, radiusE) {
  const w = radiusE / 11.21;
  const m = massE / 317.83;
  return w > 1.25 && m < 0.8
    ? `Its star's heat has puffed it up: it's ${fmtNum(w, 2)} times as wide as Jupiter, with ${fmtNum(m * 100, 2)}% of its mass.`
    : "";
}

function planetBody([
  ,
  name,
  host,
  g,
  massE,
  radiusE,
  tempK,
  periodDays,
  distPc,
  year,
  method,
  starMass,
]) {
  const cls = classify(massE, radiusE, tempK);
  const info = CLASSES[cls];
  const r = rng(hashString(name));
  const radiusKm = radiusE * KM_PER_EARTH_RADIUS;
  const sheet = [
    ["Surface gravity", `${fmtNum(g)} m/s²`],
    ["Mass", `${fmtNum(massE)} × Earth`],
    ["Radius", `${fmtNum(radiusE)} × Earth`],
    ["Escape velocity", kms(escapeVelocity(g, radiusKm))],
    ["Orbits", host],
  ];
  if (periodDays != null) sheet.push(["Year length", fmtPeriod(periodDays)]);
  if (periodDays != null && starMass > 0) {
    sheet.push(["Orbital speed", kms(orbitalSpeed(GM_SUN * starMass, periodDays))]);
  }
  if (year) {
    sheet.push(["Discovered", method ? `${year}, by ${method.toLowerCase()}` : String(year)]);
  }
  const look = planetLook(cls, tempK, r);
  const facts = [
    yearFact(periodDays),
    densityFact(massE, radiusE),
    METHODS[method] ?? "",
    catalogueFact(name),
    lightFact(distPc, "its star"),
    cls === "hotjupiter" ? puffedFact(massE, radiusE) : "",
    year >= new Date().getFullYear() - 1
      ? `One of the newest finds: it was discovered in ${year}.`
      : "",
  ].filter(Boolean);
  return {
    id: "exo:" + name,
    name,
    inSentence: name,
    source: "exo",
    system: host,
    kind: info.kind,
    g,
    radiusKm,
    massKg: massE * 5.972e24,
    distKm: distPc != null ? distPc * LY_PER_PC * KM_PER_LY : null,
    tempK,
    periodDays,
    surface: info.surface,
    look,
    blurb: [pick(info.lines, r)(massE, tempK), facts.length ? pick(facts, r) : ""]
      .filter(Boolean)
      .join(" "),
    sheet,
  };
}

// Events to set against the year a star's light left it: [year, what had not happened yet].
const MOMENTS = [
  [-9700, "before the last ice age ended"],
  [-2560, "before the Great Pyramid was built"],
  [-1341, "before Tutankhamun was born"],
  [-776, "before the first Olympic Games"],
  [79, "before Vesuvius buried Pompeii"],
  [1021, "before the Vikings reached America"],
  [1440, "before the printing press"],
  [1609, "before anyone had looked at the sky through a telescope"],
  [1687, "before Newton worked out gravity"],
  [1903, "before the first aeroplane flight"],
  [1969, "before anyone had walked on the Moon"],
];

function lightFact(distPc, whose = "it") {
  if (distPc == null) return "";
  const ly = distPc * LY_PER_PC;
  const left = new Date().getFullYear() - ly;
  const step = left >= 1000 ? 10 : left >= 0 ? 50 : left > -10000 ? 100 : 1000;
  const year = Math.round(left / step) * step || 50;
  const moment = MOMENTS.find(([y]) => year < y);
  if (!moment) {
    return `${whose === "it" ? "Its" : cap(whose) + "'s"} light takes ${fmtNum(ly)} years to get here, so we see it as it was in ${Math.round(left)}.`;
  }
  const when =
    year >= 1000
      ? String(year)
      : year >= 0
        ? `AD ${year}`
        : `${-year >= 10000 ? fmtNum(-year) : -year} BC`;
  return `The light we see from ${whose} set off around ${when}, ${moment[1]}.`;
}

function starSurface(kind, teff, r) {
  switch (kind) {
    case "Red dwarf":
      return { cells: 20, contrast: 0.24, spots: 3 + Math.floor(r() * 6), spotSize: 1.6 };
    case "Orange dwarf":
      return { cells: 18, contrast: 0.3, spots: Math.floor(r() * 5) };
    case "Yellow dwarf":
      return { cells: 18, contrast: 0.32, spots: Math.floor(r() * 4) };
    case "Subgiant star":
      return { cells: 11, contrast: 0.32, spots: Math.floor(r() * 3) };
    case "Giant star":
      return { cells: 3.5 + r() * 2.5, contrast: 0.55, spots: 0 };
    case "White dwarf":
      return { cells: 30, contrast: 0.08, spots: 0 };
    default:
      return {
        cells: 12,
        contrast: teff > 7000 ? 0.08 : 0.18,
        spots: teff < 6500 && r() < 0.3 ? 1 : 0,
      };
  }
}

const STAR_LINES = {
  "Red dwarf": [
    "A small, cool star, the most common kind in the galaxy.",
    "A red dwarf: dim, but so sparing with its fuel that it will shine for trillions of years.",
    "Red dwarfs are prone to flares that can brighten them several times over in minutes.",
  ],
  "Orange dwarf": [
    "A star a little smaller and cooler than the Sun.",
    "Orange dwarfs live longer and calmer lives than the Sun, which makes them good places to look for life.",
  ],
  "Yellow dwarf": [
    "A star much like the Sun.",
    "A star of the Sun's kind, in the long, steady middle of its life.",
  ],
  "White star": [
    "A star hotter and brighter than the Sun.",
    "A star hotter than the Sun, burning through its fuel faster, so it has a shorter life ahead of it.",
  ],
  "Subgiant star": [
    "A star that has started to swell as it ages.",
    "It has used up the hydrogen in its core and started to swell. The Sun will do the same in about 5 billion years.",
  ],
  "Giant star": [
    "When the Sun runs out of fuel in about 5 billion years, it will swell up like this, probably swallowing Mercury and Venus.",
  ],
  "White dwarf": [
    "The leftover core of a dead star, packed into a ball roughly the size of Earth.",
    "A white dwarf: no longer making any energy, just slowly cooling for billions of years.",
  ],
  "Brown dwarf": [
    "Too small to burn hydrogen like a true star, it glows only with the heat left over from its birth.",
  ],
};

function starBody([, name, g, teffK, radiusSun, massSun, distPc, spectral, planets]) {
  const r = rng(hashString(name));
  const t = teffK ?? 5800;
  let kind;
  let style = "star";
  let lines;
  if (radiusSun != null && radiusSun < 0.05) {
    kind = "White dwarf";
    style = "whitedwarf";
  } else if (radiusSun > 5) {
    kind = "Giant star";
    lines = [
      `An old star that has swollen to ${fmtNum(radiusSun)} times the Sun's width, which spreads its gravity thin.`,
    ];
  } else if (g < 60 && radiusSun > 1.5) kind = "Subgiant star";
  else if (massSun != null && massSun < 0.075) {
    kind = "Brown dwarf";
  } else {
    kind =
      t < 3900 ? "Red dwarf" : t < 5300 ? "Orange dwarf" : t < 6000 ? "Yellow dwarf" : "White star";
  }
  lines = [...(lines ?? []), ...STAR_LINES[kind]];
  if (kind === "Yellow dwarf" && Math.abs(t - 5772) < 120 && radiusSun > 0.9 && radiusSun < 1.1) {
    lines = ["Nearly a twin of the Sun, in both size and temperature."];
  }
  const sheet = [["Surface gravity", `${fmtNum(g)} m/s²`]];
  if (massSun) sheet.push(["Mass", `${fmtNum(massSun)} × Sun`]);
  if (radiusSun) {
    sheet.push(["Radius", `${fmtNum(radiusSun)} × Sun`]);
    sheet.push(["Escape velocity", kms(escapeVelocity(g, radiusSun * KM_PER_SUN_RADIUS))]);
  }
  if (spectral) sheet.push(["Spectral type", spectral]);
  sheet.push(["Known planets", String(planets)]);
  const facts = [
    lightFact(distPc),
    catalogueFact(name),
    planets >= 3
      ? `It has ${planets} known planets${planets === 8 ? ", as many as the Sun" : ""}.`
      : "",
  ].filter(Boolean);
  const look =
    kind === "Brown dwarf"
      ? {
          style: "gas",
          palette: vary(["#2b0b1a", "#5a1730", "#8a2f3a", "#c25a3a", "#e3925a"], r),
          heat: Math.min(1, Math.max(0.2, (t - 500) / 2500)),
        }
      : { style, rgb: starColor(teffK), teff: teffK, ...starSurface(kind, t, r) };
  return {
    id: "star:" + name,
    name,
    inSentence: name,
    source: "star",
    kind,
    g,
    radiusKm: radiusSun ? radiusSun * KM_PER_SUN_RADIUS : null,
    massKg: massSun ? massSun * 1.989e30 : massFrom(g, radiusSun && radiusSun * KM_PER_SUN_RADIUS),
    distKm: distPc != null ? distPc * LY_PER_PC * KM_PER_LY : null,
    tempK: teffK,
    surface: false,
    look,
    blurb: [pick(lines, r), facts.length ? pick(facts, r) : ""].filter(Boolean).join(" "),
    sheet,
  };
}

/** A body from a compact data row, as written by scripts/build-data.mjs. */
export const fromRow = (row) => (row[0] === "p" ? planetBody(row) : starBody(row));

/**
 * Bodies ordered by how close their gravity is to `neededG`, as { body, err }. A place with ground
 * beats a star for first place within 5%, and the Solar System beats anything within 2%.
 */
export function rankMatches(bodies, neededG) {
  const lg = Math.log(neededG);
  const ranked = bodies
    .filter((b) => b.g > 0)
    .map((body) => ({ body, err: Math.abs(Math.log(body.g) - lg) }))
    .sort((a, b) => a.err - b.err);
  const promote = (test, within) => {
    const i = ranked.findIndex(test);
    if (i > 0 && ranked[i].err < Math.log(within)) ranked.unshift(...ranked.splice(i, 1));
  };
  if (ranked[0]?.body.source === "star") promote((m) => m.body.source !== "star", NOT_STAR_WITHIN);
  promote((m) => m.body.source === "solar", SOLAR_WITHIN);
  return ranked;
}

const NOT_STAR_WITHIN = 1.05;
const SOLAR_WITHIN = 1.02;

/**
 * The ranked answers for someone weighing `current` who wants their scale to read `target`, in the
 * same unit. Earth is only an answer when the two are equal.
 */
export function matchesFor(bodies, current, target) {
  return rankMatches(
    current === target ? bodies : bodies.filter((b) => b.name !== "Earth"),
    (G_EARTH * target) / current,
  );
}

/**
 * Prepares a fast test of whether a body would rank first in rankMatches for a gravity, so
 * "Surprise me" only lands on the best match for the goal it sets. Ties never count.
 *
 * @returns {(body: object, g: number, withEarth?: boolean) => boolean}
 */
export function firstMatchTest(bodies) {
  const all = bodies
    .filter((b) => b.g > 0)
    .map((b) => ({ b, lg: Math.log(b.g) }))
    .sort((p, q) => p.lg - q.lg);
  const lgs = Float64Array.from(all, (e) => e.lg);
  const nearest = (lg, pass, max = Infinity) => {
    let hi = 0;
    let end = lgs.length;
    while (hi < end) {
      const mid = (hi + end) >> 1;
      if (lgs[mid] < lg) {
        hi = mid + 1;
      } else {
        end = mid;
      }
    }
    let lo = hi - 1;
    let bestErr = Infinity;
    const found = [];
    for (;;) {
      const dl = lo >= 0 ? lg - lgs[lo] : Infinity;
      const dh = hi < lgs.length ? lgs[hi] - lg : Infinity;
      const err = Math.min(dl, dh);
      if (!(err < max) || err > bestErr) break;
      const e = dl <= dh ? all[lo--] : all[hi++];
      if (pass(e.b)) {
        found.push(e.b);
        bestErr = err;
      }
    }
    return found;
  };
  const star = (b) => b.source === "star";
  const only = (list, body) => list.length === 1 && list[0] === body;
  return (body, g, withEarth = false) => {
    const lg = Math.log(g);
    const ok = (b) => withEarth || b.name !== "Earth";
    const home = nearest(lg, (b) => ok(b) && b.source === "solar", Math.log(SOLAR_WITHIN));
    if (home.length) return only(home, body);
    const near = nearest(lg, ok);
    if (near.every(star)) {
      const other = nearest(lg, (b) => ok(b) && !star(b), Math.log(NOT_STAR_WITHIN));
      if (other.length) return only(other, body);
      return only(near, body);
    }
    return only(
      near.filter((b) => !star(b)),
      body,
    );
  };
}

const BIG = [
  [1e21, "sextillion"],
  [1e18, "quintillion"],
  [1e15, "quadrillion"],
  [1e12, "trillion"],
  [1e9, "billion"],
  [1e6, "million"],
];

/** A number to `sig` significant figures, in words past a million: never an exponent. */
export function fmtNum(x, sig = 3) {
  if (x == null || !Number.isFinite(x)) return "unknown";
  const a = Math.abs(x);
  if (a >= 1e24) return "more than a sextillion";
  const r = a >= 1e6 ? Number(a.toPrecision(sig)) : a;
  for (const [v, w] of BIG) {
    if (r >= v) {
      return `${new Intl.NumberFormat("en", { maximumSignificantDigits: sig }).format((Math.sign(x) * r) / v)} ${w}`;
    }
  }
  const digits = a >= 1000 ? Math.max(sig, Math.floor(Math.log10(a)) + 1) : sig;
  return new Intl.NumberFormat("en", { maximumSignificantDigits: digits }).format(x);
}

/** A period in days, written in hours, days or years. */
export function fmtPeriod(d) {
  if (d < 2) return `${fmtNum(d * 24, 2)} hours`;
  if (d < 730) return `${fmtNum(d, 3)} days`;
  return `${fmtNum(d / 365.25, 3)} years`;
}

/** A distance in km, written in km or light-years. */
export function fmtDist(km) {
  const ly = km / KM_PER_LY;
  return ly < 0.5 ? `${fmtNum(Number(km.toPrecision(3)))} km` : `${fmtNum(ly)} light-years`;
}

/** A duration in seconds, written in the largest unit that fits. */
export function fmtDuration(sec) {
  const units = [
    [3.156e7, "year"],
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
    [1, "second"],
  ];
  const [s, w] = units.find(([s]) => sec >= s) ?? units.at(-1);
  const n = fmtNum(sec / s, sec / s < 10 ? 2 : 3);
  return `${n} ${w}${n === "1" ? "" : "s"}`;
}
