import { G_EARTH, fmtNum, fmtDist, fmtDuration } from "./bodies.js";
import { hashString } from "./texture.js";

export const LB_PER_KG = 2.20462;
export const TEMP_UNITS = { c: "°C", f: "°F", k: "K" };

/** Longest weight each box takes: one that long, switched from kg to lb, still fits. */
export const BOX_MAX = { current: 12, target: 15 };

const DIET_KG_PER_WEEK = 0.5;
const JUMP_V = Math.sqrt(2 * G_EARTH * 0.5); // take-off speed of a 50 cm jump on Earth
const VOYAGER_KMS = 17;
const LIGHT_KMS = 299792.458;
const YEAR = 3.156e7; // seconds

/** How the title gets you there: "Stay on ", "Catch ", "Land on " or "Fly to ". */
export function verbFor(b) {
  if (b.name === "Earth") return "Stay on ";
  if (b.kind === "Comet") return "Catch ";
  return b.surface && !["star", "whitedwarf", "neutron"].includes(b.look.style)
    ? "Land on "
    : "Fly to ";
}

/** A body's blurb, with its {t:kelvin} placeholders written in temperature unit `t`. */
export function blurbFor(b, t) {
  return glue(b.blurb.replace(/\{t:([\d.]+)\}/g, (_, k) => fmtT(+k, t)));
}

/** The gravity, distance and type shown under the answer. */
export function facts(b) {
  const earth = b.name === "Earth";
  return {
    gravity: `${fmtNum(b.g / G_EARTH)}\u00a0×\u00a0Earth`,
    distance: earth ? "You're here" : b.distKm == null ? "Not known" : fmtDist(b.distKm),
    type: b.kind,
  };
}

/** How the reading compares with the goal: small misses in percent, large ones as a ratio. */
export function closeness(there, target, unit) {
  const ratio = there / target;
  return Math.abs(toKg(there - target, unit)) < 0.0005
    ? "spot on, to the gram."
    : Math.abs(ratio - 1) < 0.005
      ? "practically spot on."
      : ratio >= 2
        ? `${fmtNum(ratio, 2)} times your goal.`
        : ratio <= 0.5
          ? `only ${fmtNum(ratio * 100, 2)}% of your goal.`
          : `${fmtNum(Math.abs(ratio - 1) * 100, 2)}% ${ratio > 1 ? "over" : "under"} your goal.`;
}

/**
 * The line under the form for answer `b`, with a remark when one fits.
 *
 * @param {object} b
 * @param {{ current: number, target: number, to: string }} input Weights in `unit`, and the goal
 *   as typed.
 * @param {"kg" | "lb"} unit
 * @returns {[string, string]} The text, and a key that changes only when the remark does.
 */
export function hintFor(b, input, unit) {
  const { current, target } = input;
  const delta = fmtW(Math.abs(target - current), unit);
  const [text, kind] =
    target < current
      ? [`That's ${delta} lighter, with no dieting at all.`, "lighter"]
      : target > current
        ? [`That's ${delta} heavier, without eating a thing.`, "heavier"]
        : ["That's what you weigh now, so you're already there.", "same"];
  for (const [remark, id] of [
    weightJoke(toKg(current, unit), b),
    numberJoke(input.to),
    scaleJoke(target, unit),
    changeJoke(current, target, unit),
  ]) {
    if (remark) return [`${text} ${remark}`, `${kind}:${id}`];
  }
  return [text, kind];
}

function numberJoke(typed) {
  const v = parseWeight(typed);
  const digits = typed.replace(".", "");
  if (v === 42) return ["Also the answer to life, the universe and everything.", "42"];
  if (/^3\.14/.test(typed)) return ["A slice of pi, then.", "pi"];
  if (/^7+$/.test(digits) && digits.length >= 2) return ["Lucky sevens, too.", "777"];
  if ((typed.split(".")[1] ?? "").length > 2) {
    return ["Bathroom scales show one decimal place, but we admire the precision.", "precise"];
  }
  return ["", ""];
}

function changeJoke(current, target, unit) {
  const kg = Math.abs(toKg(target - current, unit));
  const losing = target < current;
  if (!kg) return ["", ""];
  if (losing && target < current / 2) {
    return ["That's more than half of you, gone, and you get to keep every bit.", "half"];
  }
  if (target >= 3 * current) {
    return [`That's ${fmtNum(target / current, 2)} of you, at least on paper.`, "many"];
  }
  if (target >= 2 * current) return ["Twice the you, none of the calories.", "twice"];
  const things = [
    [0.005, "About a teaspoon of sugar."],
    [0.6, losing ? "You could also just skip lunch." : "You could also just have lunch."],
    [1.5, "About the weight of a pineapple."],
    [4, "About the weight of a newborn baby."],
    [8, "About the weight of a bowling ball."],
    [18, "About the weight of a car tyre."],
    [30, "About one checked suitcase, filled to the airline limit."],
    [80, "About the weight of a whole other person."],
    [250, "About the weight of a motorbike."],
    [600, "About the weight of a grand piano."],
  ];
  const hit = things.find(([max]) => kg < max);
  return hit ? [hit[1], `thing${hit[0]}`] : ["", ""];
}

// Bathroom scales show steps of 0.1 kg or 0.2 lb and stop at about 180 kg or 400 lb.
function scaleJoke(target, unit) {
  const kg = toKg(target, unit);
  if (kg > 1e6) {
    return ["No scale on Earth goes that high, so you'll have to take our word for it.", "noscale"];
  }
  if (kg > 180) {
    return [
      `Most bathroom scales stop at ${unit === "lb" ? "400 lb" : "180 kg"}, so bring one built for lorries.`,
      "lorry",
    ];
  }
  if (target < (unit === "lb" ? 0.1 : 0.05)) {
    return ["Most bathroom scales would just say 0.0.", "zero"];
  }
  return ["", ""];
}

// Returns [remark, id], or empty strings when nothing fits.
function weightJoke(kg, b) {
  if (b.massKg && kg > b.massKg) {
    return [
      `You outweigh ${b.inSentence} itself, so technically it would land on you.`,
      "outweigh",
    ];
  }
  const tiers = [
    [5e11, "That's more than everyone on Earth put together."],
    [6e9, "That's more than the Great Pyramid of Giza."],
    [3e8, "That's more than the Empire State Building."],
    [5.2e7, "That's more than the Titanic."],
    [1e7, "That's more than the Eiffel Tower."],
    [4.4e5, "That's more than a fully loaded jumbo jet."],
    [1.5e5, "That's more than a blue whale."],
    [5000, "We'll assume you're an elephant."],
    [640, "That's more than anyone on record. We'll assume you're a cow."],
  ];
  const big = tiers.find(([min]) => kg > min);
  if (big) return [big[1], String(big[0])];
  const small = [
    [1e-6, "We'll assume you're a speck of dust."],
    [2e-5, "We'll assume you're an ant."],
    [0.001, "We'll assume you're a bee."],
    [0.05, "We'll assume you're a mouse."],
    [0.3, "We'll assume you're a hamster."],
    [8, "We'll assume you're a cat."],
    [14, "We'll assume you're a corgi."],
    [20, "We'll assume you're a toddler, and a very good typist."],
  ];
  const tiny = small.find(([max]) => kg < max);
  return tiny ? [tiny[1], `small${tiny[0]}`] : ["", ""];
}

/** Ways to a body and how long each takes, as { rows: [label, time][], note }. */
export function trip(b) {
  if (b.name === "Earth") return { rows: [["Distance", "None. You're here."]], note: "" };
  if (b.distKm == null) return { rows: [["Distance", "Not known"]], note: "" };
  const rows = [];
  const car = b.distKm / (100 / 3600);
  const probe = b.distKm / VOYAGER_KMS;
  if (b.distKm < 1e6) rows.push(["On foot, without stopping", fmtDuration(b.distKm / (5 / 3600))]);
  rows.push(["By car at 100 km/h", fmtDuration(car)]);
  rows.push(["At Voyager 1's speed", fmtDuration(probe)]);
  if (b.source === "solar") {
    rows.push(["Light takes", fmtDuration(b.distKm / LIGHT_KMS)]);
  } else {
    rows.push(["A text and its reply", fmtDuration((2 * b.distKm) / LIGHT_KMS)]);
  }
  const note =
    car > 1.38e10 * YEAR
      ? "The drive would take longer than the universe has existed."
      : car > 4.54e9 * YEAR
        ? "The drive would take longer than Earth has existed."
        : probe > 3e5 * YEAR
          ? "Even at Voyager 1's speed, the trip takes longer than humans have existed."
          : probe > 5000 * YEAR
            ? "Even at Voyager 1's speed, the trip takes longer than all of recorded history."
            : b.distKm < 1e6
              ? "That's assuming someone builds a road, and you never stop to sleep."
              : "";
  return { rows, note };
}

/**
 * Dieting (or bulking up) to the goal, against the trip there at Voyager 1's speed.
 *
 * @returns {{ title: string, row: [string, string], verdict: string } | null} null when there is
 *   no change to make or no distance to compare with.
 */
export function diet(b, input, unit) {
  const delta = Math.abs(input.target - input.current);
  if (!(delta > 0 && b.distKm > 0)) return null;
  const losing = input.target < input.current;
  const perWeek = unit === "lb" ? DIET_KG_PER_WEEK * LB_PER_KG : DIET_KG_PER_WEEK;
  const dietSec = (delta / perWeek) * 7 * 86400;
  const tripSec = b.distKm / VOYAGER_KMS;
  const ratio = Math.max(dietSec, tripSec) / Math.min(dietSec, tripSec);
  const tie = ratio < 1.15;
  const dietWins = !tie && dietSec < tripSec;
  return {
    title: `Or ${dietWins ? "just " : ""}${losing ? "diet" : "bulk up"}`,
    row: [`At ${fmtNum(perWeek, 2)} ${unit} a week`, fmtDuration(dietSec)],
    verdict: verdict(losing, dietSec, tripSec, ratio, tie, dietWins, b),
  };
}

// The remark is chosen by the place, so it varies between places but never changes for one.
function verdict(losing, dietSec, tripSec, ratio, tie, dietWins, b) {
  const doing = losing ? "Dieting" : "Bulking up";
  const pick = (list) => list[hashString(b.id) % list.length];
  if (dietSec > 100 * YEAR && tripSec > 100 * YEAR) {
    return "Both take longer than a lifetime. Maybe learn to love the number you have.";
  }
  if (tie) return "It's about a tie. Toss a coin.";
  const times = `${fmtNum(ratio, 2)} times quicker.`;
  if (!dietWins) {
    return `The trip is ${times} ${
      ratio >= 10
        ? pick([
            "Diets hate this one weird trick.",
            "No willpower required.",
            "And there's an in-flight meal.",
          ])
        : pick(["No willpower required.", "The view is better, too."])
    }`;
  }
  if (dietSec < 86400) {
    return `${doing} is ${times} ${losing ? "A long walk would about cover it." : "One big lunch would about cover it."}`;
  }
  if (dietSec < 7 * 86400) return `${doing} is ${times} You'd be done by the weekend.`;
  if (tripSec > 1e6 * YEAR) {
    return `${doing} is ${times} ${pick([
      "By the time you landed, your scale would be a fossil.",
      "Your scale's batteries wouldn't last the trip anyway.",
      "Then again, nobody has ever regretted a trip this scenic.",
      "Maybe start with somewhere closer.",
    ])}`;
  }
  if (tripSec > 100 * YEAR) {
    return `${doing} is ${times} ${pick([
      "Your grandchildren would be the ones stepping on the scale.",
      "Sorry.",
      "The trip does come with a better view, though.",
    ])}`;
  }
  if (ratio >= 10) {
    return `${doing} is ${times} ${pick(["Sorry.", "Though the trip comes with snacks."])}`;
  }
  return `${doing} is ${times} The trip has the better view, though.`;
}

/** The packing list for a body in temperature unit `t`, as [bold part, rest] pairs. */
export function packing(b, t) {
  if (b.name === "Earth") return [["Nothing.", "You're already here."]];
  const style = b.look.style;
  if (style === "neutron") {
    return [["Nothing.", "Nothing you could pack would survive. Neither would you."]];
  }
  const rel = b.g / G_EARTH;
  const star = style === "star" || style === "whitedwarf";
  const items = [];

  if (b.pack) items.push(b.pack);
  if (star) items.push(["A heat shield.", "Nobody has invented one this good yet."]);
  if (style === "whitedwarf") {
    items.push([
      "A jeweller's loupe.",
      "As a white dwarf cools, its carbon core may crystallise into a diamond the size of a planet.",
    ]);
  } else if (star) items.push(["Sunglasses.", "Very, very good ones."]);
  if (!star && !b.surface) {
    items.push(["An airship.", "There's nothing to stand on, so the scale goes on the deck."]);
  } else if (!star && b.radiusKm) {
    const R = b.radiusKm * 1000;
    const gR = b.g * R;
    const half = JUMP_V ** 2 / 2;
    if (half >= gR) {
      items.push(["A tether.", "One normal jump would launch you into space."]);
    } else {
      const h = (R * half) / (gR - half);
      if (rel < 0.5) {
        const slow =
          JUMP_V < 0.3 * Math.sqrt(2 * gR) ? `, and lasts ${fmtDuration((2 * JUMP_V) / b.g)}` : "";
        items.push(["Ankle weights.", `A 50 cm jump on Earth goes ${fmtLen(h)} high here${slow}.`]);
        if (h >= 1 && h < 200) {
          items.push(["A basketball.", `You could slam-dunk on a hoop ${fmtLen(2.25 + h)} high.`]);
        }
      } else if (rel > 1.3) {
        items.push([
          "Strong knees.",
          `A 50 cm jump on Earth only gets ${fmtLen(h)} off the ground here.`,
        ]);
      }
      if (b.radiusKm < 400) {
        items.push([
          "Walking shoes.",
          `You could walk all the way around it in ${fmtDuration(((2 * Math.PI * b.radiusKm) / 5) * 3600)}.`,
        ]);
      }
    }
  }
  if (rel > 100) {
    items.push([
      "Somewhere to lie down.",
      `It won't help much at ${fmtNum(rel)} times Earth's gravity, but it's the thought that counts.`,
    ]);
  } else if (rel > 9) {
    items.push([
      "Somewhere to lie down.",
      `Fighter pilots black out at about 9 times Earth's gravity. This is ${fmtNum(rel)}.`,
    ]);
  } else if (rel > 4) {
    items.push([
      "Somewhere to lie down.",
      `Few people could stay standing for long at ${fmtNum(rel)} times Earth's gravity.`,
    ]);
  }
  if (b.surface && !star && rel > 1.5) {
    const fall = (g) => Math.sqrt((2 * 1.2) / g);
    items.push([
      "A phone case.",
      `A dropped phone hits the ground in ${fmtNum(fall(b.g), 2)} seconds instead of ${fmtNum(fall(G_EARTH), 2)}.`,
    ]);
  }
  if (b.look.rings) items.push(["A camera.", "Those rings won't photograph themselves."]);
  if (b.periodDays != null && b.periodDays < 1) {
    items.push([
      "A party hat.",
      `It has ${fmtNum(1 / b.periodDays, 2)} New Years every Earth day.`,
    ]);
  }
  if (b.source !== "solar" && style === "earth") {
    items.push(["Swimwear.", "Just in case there's an ocean."]);
  }
  if (b.source !== "solar" && style === "lava") {
    items.push(["Fireproof boots.", "The ground is probably molten."]);
  }
  if (b.source !== "solar" && style === "icy") {
    items.push(["Ice skates.", "There's a fair chance the ground is frozen solid."]);
  }
  if (!star && b.tempK != null) {
    if (b.tempK < 220) {
      items.push(["A heated suit.", `It's around ${fmtT(b.tempK, t)}${coldNote(b.tempK)}.`]);
    } else if (b.tempK > 330) {
      items.push(["A cooling suit.", `It's around ${fmtT(b.tempK, t)}${heatNote(b.tempK)}.`]);
    }
  }
  if (!star) items.push(["Air to breathe.", ""]);
  const tripYears = b.distKm / VOYAGER_KMS / YEAR;
  if (tripYears > 1e6) {
    items.push([
      "Descendants.",
      "Lots of them. By the time they arrive, they may be a different species.",
    ]);
  } else if (tripYears > 90) {
    items.push([
      "Descendants.",
      "The trip outlasts you, so someone else will have to step on the scale.",
    ]);
  } else if (tripYears > 1) {
    items.push(["A lot of snacks.", ""]);
  } else {
    items.push(["A packed lunch.", ""]);
  }
  items.push([
    "Your bathroom scale.",
    star ? "A fireproof one, ideally." : "It's set for Earth's gravity, which is the whole trick.",
  ]);
  return items;
}

function heatNote(k) {
  return k > 1811
    ? ", hot enough to melt iron"
    : k > 1358
      ? ", hot enough to melt copper"
      : k > 933
        ? ", hot enough to melt aluminium"
        : k > 601
          ? ", hot enough to melt lead"
          : k > 373
            ? ", hot enough to boil water"
            : "";
}

function coldNote(k) {
  return k < 77
    ? ", colder than liquid nitrogen"
    : k < 195
      ? ", cold enough to freeze carbon dioxide"
      : "";
}

/** The page's colours for a body: { accent, light, lightInk, dark }. */
export function themeColors(look) {
  let base = look.rgb;
  if (!base) {
    const cols = look.palette.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
    const vivid = ([r, g, b]) => {
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      return mx ? (mx - mn) / 255 : 0;
    };
    base =
      cols.filter((c) => Math.max(...c) < 250).sort((a, b) => vivid(b) - vivid(a))[0] ?? cols[0];
  }
  return {
    accent: tone(base, 0.45),
    light: tone(base, 0.42),
    lightInk: tone(base, 0.012),
    dark: tone(base, 0.022),
  };
}

// Scales a colour to a relative luminance, keeping its hue, so text contrast stays constant.
function tone(rgb, target) {
  let c = rgb.map((v) => {
    v /= 255;
    return (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) + 0.002;
  });
  for (let i = 0; i < 6; i++) {
    const L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    c = c.map((x) => Math.min(1, (x * target) / L));
  }
  return `rgb(${c.map((x) => Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055))).join(",")})`;
}

/**
 * What a number box keeps of typed text: digits and a single point. A comma becomes the point, as
 * many phone keypads have only a decimal comma.
 */
export function clean(s) {
  let out = "";
  let dot = false;
  for (let c of String(s ?? "")) {
    if (c === ",") c = ".";
    if (c >= "0" && c <= "9") out += c;
    else if (c === "." && !dot) {
      out += c;
      dot = true;
    }
  }
  return out;
}

/** The number in a box's text, or NaN unless it is plain digits with at most one point. */
export function parseWeight(s) {
  s = String(s ?? "").trim();
  return /^(\d+\.?\d*|\.\d+)$/.test(s) ? parseFloat(s) : NaN;
}

/** A weight from a link, exactly as given, or null unless it's a clean weight that fits its box. */
export function linkWeight(v, max) {
  return typeof v === "string" && v === clean(v) && v.length <= max && parseWeight(v) > 0
    ? v
    : null;
}

/** `v` in `unit`, in kilograms. */
export const toKg = (v, unit) => (unit === "lb" ? v / LB_PER_KG : v);
// One Intl.NumberFormat per decimal count: "Surprise me" formats thousands of weights.
const inputFormats = new Map();

/** A weight as the boxes show it: no grouping, and never rounded down to 0. */
export function fmtInput(v) {
  const decimals =
    v >= 1000 ? 0 : v >= 10 ? 1 : v >= 1 ? 2 : Math.min(15, 2 - Math.floor(Math.log10(v)));
  let f = inputFormats.get(decimals);
  if (!f) {
    inputFormats.set(
      decimals,
      (f = new Intl.NumberFormat("en", { useGrouping: false, maximumFractionDigits: decimals })),
    );
  }
  return f.format(v);
}

/** A weight and its unit, to 3 or 4 significant figures. */
export function fmtW(v, unit) {
  return `${fmtNum(v, v >= 100 ? 4 : 3)} ${unit}`;
}

/** A temperature in kelvin as a whole number in unit `u`, with a true minus sign. */
export function fmtTnum(k, u) {
  const v = u === "k" ? k : u === "f" ? ((k - 273.15) * 9) / 5 + 32 : k - 273.15;
  const r = Math.round(v);
  return `${r < 0 ? "−" : ""}${new Intl.NumberFormat("en").format(Math.abs(r))}`;
}

/** fmtTnum with the unit's symbol. */
export function fmtT(k, t) {
  return `${fmtTnum(k, t)} ${TEMP_UNITS[t]}`;
}

/** A length in metres, written in km, m or cm. */
export function fmtLen(m) {
  return m >= 1000
    ? `${fmtNum(m / 1000)} km`
    : m >= 1
      ? `${fmtNum(m, 2)} m`
      : `${Math.round(m * 100)} cm`;
}

/** Escaped `<dt>`/`<dd>` pairs for [label, value] rows. */
export function rows(list) {
  return list.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${tight(v)}</dd>`).join("");
}

/** Plain text with non-breaking spaces after numbers, so values never wrap apart from units. */
export function glue(s) {
  return String(s)
    .replace(/(\d)[ \t]+(?=\S)/g, "$1\u00a0")
    .replace(
      /\u00a0(thousand|million|billion|trillion|quadrillion|quintillion) +/g,
      "\u00a0$1\u00a0",
    );
}

/** Escaped HTML of glue(s), with hyphenated words kept whole. */
export function tight(s) {
  return esc(glue(s)).replace(/[\w.,]+(?:-[\w.,]+)+/g, (w) => `<span class="nobr">${w}</span>`);
}

/** Escapes text for HTML. */
export function esc(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}
