import { PlanetView, SURPRISE_SWAP_MS } from "./render.js";
import { loadIndex, bodiesNear, allBodies, loadedBodies } from "./data.js";
import { curatedBodies, matchesFor, firstMatchTest, G_EARTH, fmtNum } from "./bodies.js";
import { startSky } from "./sky.js";
import { createMotion, roomAt, atTime, EASE, RESIZE_MS } from "./motion.js";
import { pickSurprise } from "./pick.js";
import {
  LB_PER_KG,
  TEMP_UNITS,
  BOX_MAX,
  linkWeight,
  verbFor,
  blurbFor,
  facts,
  closeness,
  hintFor,
  trip,
  diet,
  packing,
  themeColors,
  clean,
  parseWeight,
  fmtInput,
  fmtW,
  fmtTnum,
  rows,
  glue,
  tight,
  esc,
} from "./words.js";

const $ = (id) => document.getElementById(id);
const MAX_MATCHES = 50;
const ALTS = 12;
const MIN_SCALE = 0.5;
const SOL = `<svg class="sol" viewBox="0 0 16 16" role="img" aria-label="In our Solar System"><title>In our Solar System</title><circle cx="8" cy="8" r="6"/><circle class="dot" cx="8" cy="8" r="1.8"/></svg>`;
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const curated = curatedBodies();
const count = (source) => curated.filter((b) => b.source === source).length;
let weakest = Math.min(...curated.map((b) => b.g));
let strongest = Math.max(...curated.map((b) => b.g));

const globe = new PlanetView($("globe"), { size: 560, interactive: true });

let unit = "kg";
let tempUnit = "c";
let ranked = [];
let pos = 0;

// The weights the answer on show is for, in the unit shown, and the text they were typed as. Kept
// while a box is being retyped, for the link, the list and every number on show.
let input = null;
let boxesOk = true;
let shownIn = null;
let shownId = null;
let chosen = null;
let hintMode = "example";
let request = 0;
let revealed = false;
let globeMode = "fade";

// Numbers on their way into a box (see setBox): read the boxes through valueOf().
const easing = new Map();
const boxValue = (el) => easing.get(el)?.value ?? el.value;
const valueOf = (id) => boxValue($(id));

// A box still showing the number a unit switch put there is read at its exact value, so that
// switching units never changes the answer.
const exactly = new Map();

const weightOf = (id) => {
  const e = exactly.get($(id));
  const text = valueOf(id);
  return e?.text === text ? e.value : parseWeight(text);
};

const slideSky = startSky($("sky"), 2);
const SKY_SPIN = 600;
$("year").textContent = new Date().getFullYear();

// The page stays hidden until the first answer, its globe and the font are ready, or for 1.5 s at
// most; a globe that takes longer grows in by itself.
let firstGlobe = null;

async function reveal() {
  if (revealed) return;
  let drawn = false;
  const globeReady = (firstGlobe ?? Promise.resolve()).then(() => {
    drawn = true;
  });
  await Promise.race([Promise.all([document.fonts?.ready, globeReady]), wait(1500)]);
  if (!drawn) globeReady.then(() => globe.appear());
  for (const id of ["current", "target"]) sizeInput($(id));
  fitTitle();
  revealed = true;
  document.documentElement.classList.remove("loading");
}

let timer;

for (const id of ["current", "target"]) {
  for (const type of ["focus", "pointerdown", "beforeinput"]) {
    $(id).addEventListener(type, () => settleBox($(id)));
  }
  $(id).addEventListener("paste", (e) => {
    settleBox(e.target);
    const text = e.clipboardData?.getData("text") ?? "";
    if (!/^\s*\d{1,3}(,\d{3})+(\.\d*)?\s*$/.test(text)) return;
    e.preventDefault();
    const el = e.target;
    el.setRangeText(text.trim().replaceAll(",", ""), el.selectionStart, el.selectionEnd, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  $(id).addEventListener("input", (e) => {
    const el = e.target;
    const cleaned = clean(el.value);
    if (cleaned !== el.value) {
      const caret = clean(el.value.slice(0, el.selectionStart ?? el.value.length)).length;
      el.value = cleaned;
      el.setSelectionRange(caret, caret);
    }
    sizeInput(el);
    hintMode = "auto";
    chosen = null;
    clearTimeout(timer);
    timer = setTimeout(update, 250);
  });
}

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(timer);
  update();
});

$("unitSwitch").addEventListener("click", () => setUnit(unit === "kg" ? "lb" : "kg", true));

{
  const top = document.querySelector(".top");
  const button = $("menuButton");
  const menu = $("menu");
  let animTimer;
  const setOpen = (open, animate = true) => {
    if (open === isOpen()) return;
    clearTimeout(animTimer);
    top.classList.toggle("menu-anim", animate);
    if (animate) animTimer = setTimeout(() => top.classList.remove("menu-anim"), 350);
    top.classList.toggle("open", open);
    button.setAttribute("aria-expanded", String(open));
  };
  const isOpen = () => button.getAttribute("aria-expanded") === "true";
  button.addEventListener("click", () => setOpen(!isOpen()));
  menu.addEventListener("click", (e) => {
    if (e.target.closest("a")) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen()) {
      setOpen(false);
      button.focus();
    }
  });
  document.addEventListener("pointerdown", (e) => {
    if (isOpen() && !top.contains(e.target)) setOpen(false);
  });
  top.addEventListener("focusout", (e) => {
    if (isOpen() && e.relatedTarget && !top.contains(e.relatedTarget)) setOpen(false);
  });
  matchMedia("(max-width: 900px)").addEventListener("change", () => setOpen(false, false));
}

$("facts").addEventListener("click", (e) => {
  const t = e.target.closest("[data-t]")?.dataset.t;
  if (t) setTempUnit(t, true);
});

$("facts").addEventListener("keydown", (e) => {
  const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!by || !e.target.closest("[data-t]")) return;
  e.preventDefault();
  const keys = Object.keys(TEMP_UNITS);
  const t = keys[(keys.indexOf(tempUnit) + by + keys.length) % keys.length];
  setTempUnit(t, true);
  $("facts").querySelector(`[data-t="${t}"]`)?.focus();
});

$("next").addEventListener("click", () => step(1));
$("prev").addEventListener("click", () => step(-1));

$("share").addEventListener("click", async () => {
  let ok = false;
  try {
    await navigator.clipboard.writeText(location.href);
    ok = true;
  } catch {
    const box = Object.assign(document.createElement("textarea"), { value: location.href });
    box.style.cssText = "position:fixed;opacity:0";
    document.body.append(box);
    box.select();
    try {
      ok = document.execCommand("copy");
    } catch {}
    box.remove();
  }
  flash($("share"), ok ? "Copied" : "Failed");
});

$("surprise").addEventListener("click", surprise);

// "Surprise me" deals from everything there is, so the data starts loading once it looks wanted.
for (const type of ["pointerenter", "focus", "touchstart"]) {
  $("surprise").addEventListener(type, () => allBodies().catch(() => {}), {
    once: true,
    passive: true,
  });
}

// After a hard fling the caption quips, then goes back to the instructions. Each quip stays up
// long enough to be read.
const QUIPS = [
  "Wheee.",
  "Steady on.",
  "It was already spinning, you know.",
  "Faster than any real planet turns.",
  "It's starting to look dizzy.",
];

const QUIP_MS = 2500;
let flings = 0;
let quipSince = 0;
let captionTimer;

$("globe").addEventListener("pointerup", () => {
  if (!(globe.spinRate > 0.25)) return;
  const cap = document.querySelector(".globe figcaption");
  const now = performance.now();
  if (!quipSince) {
    quipSince = now;
    motion.put(cap, esc(QUIPS[flings++ % QUIPS.length]));
    motion.commit();
  }
  clearTimeout(captionTimer);
  captionTimer = setTimeout(
    () => {
      quipSince = 0;
      motion.put(cap, "Drag to spin.");
      motion.commit();
    },
    Math.max(QUIP_MS - (now - quipSince), 1800),
  );
});

// Previous, Next and the list each queue a move, { lands(from), go(to), alone }, which plays out in
// full before the next starts. One more can wait behind it and further clicks are dropped; a
// surprise plays alone.
const moves = { playing: null, waiting: null, to: 0 };

function queueMove(move) {
  if (!moves.playing) playMove(move);
  else if (!moves.waiting && !move.alone && !moves.playing.alone) {
    moves.waiting = move;
  } else {
    return false;
  }
  markEnds();
  return true;
}

async function playMove(move) {
  moves.playing = move;
  moves.to = move.lands(pos);
  try {
    await move.go(moves.to);
    await settled();
  } catch (e) {
    console.error(e);
  } finally {
    moves.playing = null;
    const next = moves.waiting;
    moves.waiting = null;
    if (next) playMove(next);
    markEnds();
  }
}

function landing() {
  const at = moves.playing ? moves.to : pos;
  return moves.waiting ? moves.waiting.lands(at) : at;
}

async function settled() {
  for (;;) {
    if (motion.busy()) await motion.idle();
    else if (globe.busy) {
      await wait(30);
    } else {
      return;
    }
  }
}

// Previous and Next go through the best MAX_MATCHES. A place shown from further down the ranking
// joins them at the end until the ranking changes.
let beyond = null;

function order() {
  const n = Math.min(ranked.length, MAX_MATCHES);
  const all = Array.from({ length: n }, (_, i) => i);
  if (beyond != null && beyond >= n && beyond < ranked.length) all.push(beyond);
  return all;
}

function stepFrom(from, by) {
  const all = order();
  const i = all.indexOf(from);
  return i < 0 ? from : all[Math.max(0, Math.min(all.length - 1, i + by))];
}

function markEnds() {
  const at = landing();
  const off = !ranked.length || !!moves.playing?.alone;
  const all = order();
  const i = all.includes(at) ? all.indexOf(at) : all.length;
  $("prev").disabled = off || i <= 0;
  $("next").disabled = off || i >= all.length - 1;
}

async function moveTo(p) {
  if (!ranked.length || p === pos || p < 0 || p >= ranked.length) return;
  pos = p;
  if (p >= MAX_MATCHES) beyond = p;
  chosen = ranked[pos].body.id;
  await show();
}

function step(by) {
  if (!queueMove({ lands: (from) => stepFrom(from, by), go: moveTo })) return;
  const at = landing();
  if (ranked[at] && at !== pos) globe.prepare(ranked[at].body.look, ranked[at].body.name);
}

function stepTo(id) {
  const where = () => ranked.findIndex((m) => m.body.id === id);
  return queueMove({ lands: (from) => (where() >= 0 ? where() : from), go: moveTo });
}

function setUnit(u, convert) {
  if (u !== "kg" && u !== "lb") u = "kg";
  const label = () => {
    for (const el of document.querySelectorAll(".field .unit")) el.textContent = u;
  };
  if (convert && u !== unit) {
    const k = u === "lb" ? LB_PER_KG : 1 / LB_PER_KG;
    for (const id of ["current", "target"]) {
      const v = weightOf(id);
      if (v > 0) {
        const text = fmtInput(v * k);
        exactly.set($(id), { text, value: v * k });
        setBox($(id), text, id === "target" ? label : null);
      } else if (id === "target") label();
    }
    if (input) {
      const [current, target] = [input.current * k, input.target * k];
      input = { current, target, from: fmtInput(current), to: fmtInput(target) };
    }
  } else {
    label();
  }
  unit = u;
  $("unitSwitch").setAttribute("aria-checked", String(u === "lb"));
  savePrefs();
  if (convert) update();
}

function setTempUnit(t, refresh) {
  if (!Object.hasOwn(TEMP_UNITS, t)) t = "c";
  tempUnit = t;
  savePrefs();
  const seg = $("tempSwitch");
  seg.style.setProperty("--i", Object.keys(TEMP_UNITS).indexOf(t));
  for (const btn of seg.children) {
    btn.setAttribute("aria-checked", String(btn.dataset.t === t));
    btn.tabIndex = btn.dataset.t === t ? 0 : -1;
  }
  if (!refresh || !ranked.length) return;
  const b = ranked[pos].body;
  if (b.tempK != null) putTemp(b);
  motion.put($("blurb"), esc(blurbFor(b, tempUnit)), { key: b.id });
  renderPack(b);
  motion.commit();
  saveUrl(b);
}

function readPrefs() {
  try {
    return JSON.parse(localStorage.getItem("weigh-out-there:units")) ?? {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem("weigh-out-there:units", JSON.stringify({ u: unit, t: tempUnit }));
  } catch {}
}

function surprise() {
  queueMove({ lands: () => 0, go: surpriseMove, alone: true });
}

// Picks a random place that is the best match for the goal it sets, and fills in the boxes for it.
async function surpriseMove() {
  $("surprise").setAttribute("aria-busy", "true");
  try {
    const typed = weightOf("current");
    let current = typed > 0 ? typed : (input?.current ?? (unit === "lb" ? 176 : 80));
    const shown = ranked[pos]?.body;
    const local = curated.filter((s) => s.name !== "Earth");
    const far = (await Promise.race([allBodies(), wait(2000)]).catch(() => null)) ?? loadedBodies();
    const first = firstMatchTest([...curated, ...far]);
    const goalFor = (b) => fmtInput((current * b.g) / G_EARTH);
    const usable = (b) => {
      const s = goalFor(b);
      const goal = parseWeight(s);
      return (
        s.length <= $("target").maxLength &&
        goal > 0 &&
        first(b, (G_EARTH * goal) / current, goal === current)
      );
    };
    let pick = pickSurprise([...local, ...far].filter(usable), shown);
    if (!pick) {
      current = unit === "lb" ? 176 : 80;
      pick = pickSurprise(local.filter(usable), shown);
    }
    const best = !!pick;
    pick ??= local.find((b) => b.id !== shown?.id);
    if (!(typed > 0) || current !== typed) setBox($("current"), fmtInput(current));
    exactly.delete($("target"));
    setBox($("target"), goalFor(pick));
    hintMode = "auto";
    chosen = best ? pick.id : null;
    globeMode = "surprise";
    clearTimeout(timer);
    await update();
  } finally {
    $("surprise").removeAttribute("aria-busy");
  }
}

// Reads the boxes and shows the best match. While a box is invalid, the answer on show stays. On
// first load, a slow data fetch falls back to the Solar System and the full result follows.
async function update() {
  const current = weightOf("current");
  const target = weightOf("target");
  const okC = current > 0;
  const okT = target > 0;
  $("current").setAttribute("aria-invalid", String(!okC));
  $("target").setAttribute("aria-invalid", String(!okT));
  boxesOk = okC && okT;
  if (!boxesOk) {
    const msg = errorFor(!okC, !okT);
    request++; // a lookup still in flight must not overwrite this
    setHint(msg);
    // After a unit switch, the answer on show changes to the new unit.
    if (ranked.length && shownIn !== unit) {
      await show();
    } else {
      motion.commit();
    }
    return;
  }
  input = { current, target, from: valueOf("current"), to: valueOf("target") };
  const need = (G_EARTH * target) / current;
  const mine = ++request;

  const loading = bodiesNear(need);
  const SLOW = Symbol("slow");
  let near = await (
    revealed ? loading : Promise.race([loading, wait(2500).then(() => SLOW)])
  ).catch(() => []);
  if (near === SLOW) {
    near = [];
    loading.then(
      () => {
        if (mine === request) update();
      },
      () => {},
    );
  }
  if (mine !== request) return;
  ranked = matchesFor([...curated, ...near], current, target);
  pos = Math.max(
    0,
    ranked.findIndex((m) => m.body.id === chosen),
  );
  beyond = pos >= MAX_MATCHES ? pos : null;
  await show();
  reveal();
}

function errorFor(badC, badT) {
  const zero = (id) => /^0*\.?0*$/.test(valueOf(id)) && /0/.test(valueOf(id));
  if (badC && badT) {
    return zero("current") && zero("target")
      ? "Both weights need to be above zero. Zero to zero isn't much of a journey."
      : "Both weights need to be numbers above zero.";
  }
  if (badC) {
    return zero("current")
      ? "Your weight needs to be above zero. Even ghosts are said to weigh 21 grams."
      : "Your weight needs to be a number above zero.";
  }
  return zero("target")
    ? "Your goal needs to be above zero. The only place a scale shows zero is floating in space, and there's nothing to stand on."
    : "Your goal needs to be a number above zero.";
}

// Puts ranked[pos] on the page and the globe, and starts preparing the places either side of it.
async function show() {
  const b = ranked[pos].body;
  const changed = b.id !== shownId;
  shownId = b.id;
  markEnds();
  let delay = 0;
  let swapped = null;
  if (changed) {
    const mode = revealed ? globeMode : "none";
    if (mode === "surprise") {
      swapped = globe.surprise(b.look, b.name);
      slideSky(() => (globe.busy ? -SKY_SPIN * globe.spinBoost : null));
      // The text finishes fading out (170 ms) as the globe swaps.
      delay = reducedMotion() ? 0 : SURPRISE_SWAP_MS - 170;
    } else {
      swapped = globe.show(b.look, b.name, mode);
    }
    if (mode === "none") {
      if (!revealed) firstGlobe = swapped;
      swapped = null;
    }
  }
  globeMode = "fade";
  saveUrl(b);
  render(b);
  const done = motion.commit(delay, swapped && Promise.race([swapped, wait(delay + 420)]));
  for (const by of [1, -1]) {
    const p = stepFrom(pos, by);
    if (p !== pos) globe.prepare(ranked[p].body.look, ranked[p].body.name);
  }
  await done;
}

function saveUrl(b) {
  const q = new URLSearchParams({
    from: input.from,
    to: input.to,
    u: unit,
    t: tempUnit,
    pick: b.id,
  });
  history.replaceState(null, "", `?${q}`);
}

const BANDS = ["#sheet", "#others", "#how", ".foot"];

const MOVERS = [
  ".lead > *",
  "#tempSwitch",
  ".globe",
  ...BANDS,
  "#sheet > div > *",
  "#others .head",
  "#alts > li",
];

const motion = createMotion({
  movers: () => MOVERS.flatMap((sel) => [...document.querySelectorAll(sel)]),
  bands: () => BANDS.map((sel) => document.querySelector(sel)),
  enabled: () => revealed && !reducedMotion(),
});

// key: the place the hint is about. A new one fades the hint in anew, even with the same words.
function setHint(text, key) {
  motion.put($("hint"), esc(glue(text)), { key });
}

function render(b) {
  const { current, target } = input;
  const there = (current * b.g) / G_EARTH;
  const earth = b.name === "Earth";

  const key = b.id;
  shownIn = unit;
  motion.after(() => setTheme(b.look));
  if (hintMode === "auto" && boxesOk) setHint(hintFor(b, input, unit)[0], key);

  motion.put(
    $("title"),
    `${esc(verbFor(b))}<span>${esc(earth ? "Earth." : `${b.inSentence}.`)}</span>`,
    { key },
  );
  motion.after(fitTitle);
  motion.put(
    $("readingLine"),
    `Your scale would read <strong>${esc(glue(fmtW(there, unit)))}</strong>, ${esc(glue(accuracy(b, there)))}`,
    { key },
  );
  motion.put($("blurb"), esc(blurbFor(b, tempUnit)), { key });

  const f = facts(b);
  motion.put($("factGravity"), tight(f.gravity), { key });
  motion.put($("factDistance"), tight(f.distance), { key });
  putTemp(b);
  motion.after(() => {
    $("tempSwitch").hidden = b.tempK == null;
    stackTemp(b);
  });
  motion.put($("factType"), tight(f.type), { key });

  motion.put($("details"), rows(b.sheet), { key });
  renderTrip(b);
  renderPack(b);
  renderAlts();
}

function accuracy(b, there) {
  const { current, target } = input;
  const ratio = there / target;
  let text = closeness(there, target, unit);
  if (pos === 0 && (ratio > 1.25 || ratio < 0.8)) {
    const need = (G_EARTH * target) / current;
    text +=
      need < weakest
        ? " Nothing we know of has gravity that weak, apart from empty space, where you'd float off the scale."
        : need > strongest
          ? " Nothing we know of has gravity that strong. A black hole does, but there's nowhere to put the scale."
          : " Nothing we know of has gravity in that range, so this is as close as it gets.";
  } else if (
    pos >= 3 &&
    Math.abs(Math.log(ratio)) >
      3 * Math.abs(Math.log((ranked[0].body.g * current) / G_EARTH / target)) + 0.01
  ) {
    text += ` There are ${pos} closer matches, but we respect your taste.`;
  }
  return text;
}

function renderTrip(b) {
  const { rows: ways, note } = trip(b);
  motion.put($("travel"), rows(ways), { key: b.id });
  motion.put($("tripNote"), esc(glue(note)), { key: b.id });
  const d = diet(b, input, unit);
  motion.put(
    $("dietBox"),
    d
      ? `<h3>${esc(d.title)}</h3><dl class="rows">${rows([d.row])}</dl><p class="verdict">${esc(glue(d.verdict))}</p>`
      : "",
    { key: b.id },
  );
}

function renderPack(b) {
  motion.put(
    $("pack"),
    packing(b, tempUnit)
      .map(
        ([bold, rest]) => `<li><b>${esc(glue(bold))}</b>${rest ? " " + esc(glue(rest)) : ""}</li>`,
      )
      .join(""),
    { key: b.id },
  );
}

const thumbs = new Map();
let resting = 0;

// A place the pointer rests on (rather than passes over), or that gets focus, is likely the next
// one shown, so its globe starts preparing.
const prepareAlt = (e) => {
  const id = e.target.closest("button[data-id]")?.dataset.id;
  const m = id && ranked.find((x) => x.body.id === id);
  if (m) globe.prepare(m.body.look, m.body.name);
};

$("alts").addEventListener("pointerover", (e) => {
  clearTimeout(resting);
  resting = setTimeout(() => prepareAlt(e), 90);
});

$("alts").addEventListener("pointerleave", () => clearTimeout(resting));
$("alts").addEventListener("focusin", prepareAlt);

$("alts").addEventListener("click", (e) => {
  const id = e.target.closest("button[data-id]")?.dataset.id;
  if (!id || !ranked.some((x) => x.body.id === id)) return;
  if (stepTo(id)) scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
});

function thumb(b) {
  let cv = thumbs.get(b.id);
  if (!cv) {
    cv = document.createElement("canvas");
    new PlanetView(cv, { size: 128, animate: false }).show(b.look, b.name);
    thumbs.set(b.id, cv);
    if (thumbs.size > 80) thumbs.delete(thumbs.keys().next().value);
  }
  return cv;
}

function renderAlts() {
  const current = ranked[pos].body;
  const list = ranked.filter((m) => m.body !== current).slice(0, ALTS);
  if (!list.some((m) => m.body.source === "solar")) {
    const s = ranked.find((m) => m.body.source === "solar" && m.body !== current);
    if (s) list[list.length - 1] = s;
  }
  motion.putList(
    $("alts"),
    list.map(({ body: b }) => ({
      key: b.id,
      html: `<button type="button" data-id="${esc(b.id)}"><span data-mount></span><span><span class="name">${b.source === "solar" ? SOL : ""}${esc(b.name)}</span>
      <span class="meta">${esc(b.kind)}, ${tight(`scale reads ${fmtW((input.current * b.g) / G_EARTH, unit)}`)}</span></span></button>`,
      mount: (li) => li.querySelector("span[data-mount]")?.replaceWith(thumb(b)),
    })),
  );
}

function setTheme(look) {
  const c = themeColors(look);
  const s = document.documentElement.style;
  s.setProperty("--accent", c.accent);
  s.setProperty("--light", c.light);
  s.setProperty("--light-ink", c.lightInk);
  s.setProperty("--dark", c.dark);
}

// Marks the grid items that share a row with the one before them, so the separators show only
// between columns that sit side by side.
function markBeside() {
  for (const grid of document.querySelectorAll(".cols, .cols2, .foot-grid")) {
    let prev = null;
    for (const el of grid.children) {
      const r = el.getBoundingClientRect();
      const beside = !!prev && Math.abs(r.top - prev.top) < 2 && r.left >= prev.right - 0.5;
      el.classList.toggle("beside", beside);
      if (beside) el.style.setProperty("--sep", `${(r.left - prev.right) / 2 + 0.5}px`);
      prev = r;
    }
  }
}

{
  const ro = new ResizeObserver(markBeside);
  for (const grid of document.querySelectorAll(".cols, .cols2, .foot-grid")) ro.observe(grid);
}

// The largest size at which the place's name fits on one line, down to 34 px. Names too long for
// that wrap at their spaces instead, at the largest size that fits in two lines.
function fitTitle() {
  const el = $("title");
  const name = el.lastElementChild;
  if (!name) return;
  const max = innerWidth < 640 ? 48 : 72;
  name.style.whiteSpace = "nowrap";
  el.style.fontSize = `${max}px`;
  const room = el.clientWidth;
  const wide = name.getBoundingClientRect().width;
  if (wide <= room) return;
  let size = Math.floor((max * room) / wide);
  if (size >= 34) {
    el.style.fontSize = `${size}px`;
    while (name.getBoundingClientRect().width > room && size > 34) {
      el.style.fontSize = `${--size}px`;
    }
    return;
  }
  name.style.whiteSpace = "normal";
  const fits = (s) => {
    el.style.fontSize = `${s}px`;
    return Math.round(el.offsetHeight / (s * 1.05)) <= 2 && el.scrollWidth <= el.clientWidth;
  };
  if (!fits(28)) return;
  let lo = 28;
  let hi = max;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fits(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  fits(lo);
}

document.fonts?.addEventListener("loadingdone", () => {
  for (const id of ["current", "target"]) sizeInput($(id));
});

addEventListener("resize", () => {
  for (const id of ["current", "target"]) sizeInput($(id));
  if (ranked.length) {
    fitTitle();
    stackTemp(ranked[pos].body);
  }
});

// Sizes a number box to its text, in its own font. Long numbers shrink the font (to MIN_SCALE)
// rather than wrap, and a box that couldn't fit its longest number beside its label sits on its
// own line from the start, so it never jumps while you type.
function sizeInput(el, text = boxValue(el)) {
  const line = el.closest(".line");
  const field = el.parentElement;
  const unitEl = field.querySelector(".unit");
  let mirror = field.querySelector(".mirror");
  if (!mirror) {
    mirror = Object.assign(document.createElement("span"), { className: "mirror" });
    mirror.setAttribute("aria-hidden", "true");
    field.append(mirror);
  }
  const measure = (text) => {
    mirror.textContent = text;
    return mirror.getBoundingClientRect().width;
  };
  const pad = 0.5 * parseFloat(getComputedStyle(mirror).fontSize);
  const natural = measure(text.length >= 2 ? text : "00") + pad;
  const textWidth = measure(text);
  const longest = measure("0".repeat(el.maxLength + 2)) + pad;
  mirror.textContent = "";
  const gap = parseFloat(getComputedStyle(line).columnGap) || 0;
  const others = [...line.children].filter((c) => c !== field);
  const unitW = unitEl
    ? unitEl.offsetWidth + (parseFloat(getComputedStyle(field).columnGap) || 0)
    : 0;
  const roomBeside = (stacked) =>
    line.clientWidth -
    unitW -
    2 -
    (stacked
      ? 0
      : others.reduce((w, c) => {
          const st = getComputedStyle(c);
          return w + c.offsetWidth + parseFloat(st.marginLeft) + parseFloat(st.marginRight) + gap;
        }, 0));
  const stack = roomBeside(false) < longest * MIN_SCALE;
  line.classList.toggle("stack", stack);
  const scale = Math.max(MIN_SCALE, Math.min(1, roomBeside(stack) / natural));
  el.style.fontSize = scale < 1 ? `${1.2 * scale}em` : "";
  el.style.width = `${natural * scale}px`;
  return { width: natural * scale, scale, textWidth, font: 2 * pad };
}

// Puts a number the page chose into a box: the box eases to its new width, and a longer number
// goes in once it fits. then() runs as the number goes in.
function setBox(el, value, then) {
  const from = el.getBoundingClientRect().width;
  const cs = getComputedStyle(el);
  const fromFont = parseFloat(cs.fontSize);
  const inner = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const old = easing.get(el);
  if (old) {
    old.anim?.cancel();
    old.cancel?.();
    if (!old.done) {
      const first = old.then;
      const next = then;
      then =
        first && next
          ? () => {
              first();
              next();
            }
          : (first ?? next);
    }
    easing.delete(el);
  }
  const job = { value, then, anim: null, cancel: null, done: false };
  const show = () => {
    if (job.done) return;
    job.done = true;
    el.value = value;
    job.then?.();
  };
  const { width, scale, textWidth, font } = sizeInput(el, value);
  if (
    !revealed ||
    reducedMotion() ||
    (Math.abs(width - from) < 0.5 && Math.abs(fromFont - font * scale) < 0.1)
  ) {
    show();
    return;
  }
  easing.set(el, job);
  const s0 = fromFont / font;
  const t = roomAt(from, width, (p) => textWidth * (s0 + (scale - s0) * p) + inner);
  job.anim = el.animate(
    [
      { width: `${from}px`, fontSize: `${fromFont}px` },
      { width: `${width}px`, fontSize: `${font * scale}px` },
    ],
    { duration: RESIZE_MS, easing: EASE },
  );
  if (t > 0) {
    job.cancel = atTime(job.anim, t * RESIZE_MS, show);
  } else {
    show();
  }
  job.anim.finished.then(
    () => {
      show();
      if (easing.get(el) === job) easing.delete(el);
    },
    () => {},
  );
}

// Finishes a box's easing at once, as someone reaches for it.
function settleBox(el) {
  const job = easing.get(el);
  if (!job) return;
  easing.delete(el);
  job.anim?.cancel();
  job.cancel?.();
  if (!job.done) {
    job.done = true;
    el.value = job.value;
    job.then?.();
  }
}

// While its box grows, a longer number may reach 6 px into the gap before the unit switch.
function putTemp(b) {
  motion.put($("tempValue"), esc(b.tempK == null ? "Not measured" : fmtTnum(b.tempK, tempUnit)), {
    key: b.id,
    resize: 6,
  });
}

// Puts the unit switch under the temperature where the widest reading, in any unit, would leave
// it too little room beside it.
function stackTemp(b) {
  const temp = $("tempValue").parentElement;
  const dd = temp.parentElement;
  let stack = false;
  if (b?.tempK != null) {
    let probe = dd.querySelector(".probe");
    if (!probe) {
      probe = Object.assign(document.createElement("span"), { className: "probe" });
      probe.setAttribute("aria-hidden", "true");
      dd.append(probe);
    }
    const widest = Math.max(
      ...Object.keys(TEMP_UNITS).map((u) => {
        probe.textContent = fmtTnum(b.tempK, u);
        return probe.getBoundingClientRect().width;
      }),
    );
    probe.textContent = "";
    const gap = parseFloat(getComputedStyle(temp).columnGap) || 0;
    stack = widest + gap + $("tempSwitch").offsetWidth > dd.clientWidth;
  }
  temp.classList.toggle("stack", stack);
}

function flash(el, text) {
  if (el.dataset.label) return;
  el.dataset.label = el.textContent;
  el.style.minWidth = `${el.offsetWidth}px`;
  el.textContent = text;
  setTimeout(() => {
    el.textContent = el.dataset.label;
    delete el.dataset.label;
    el.style.minWidth = "";
  }, 1500);
}

// Startup runs last, so every binding above exists before the first update(). A link's weights
// are used only if both are valid, otherwise the example. Units come from the link, else from the
// last visit, else kg and °C.
const params = new URLSearchParams(location.search);
const prefs = readPrefs();
for (const [id, max] of Object.entries(BOX_MAX)) $(id).maxLength = max;

const linked = [
  linkWeight(params.get("from"), BOX_MAX.current),
  linkWeight(params.get("to"), BOX_MAX.target),
];

const startUnit = [params.get("u"), prefs.u].find((u) => u === "kg" || u === "lb") ?? "kg";
const EXAMPLE = { kg: ["80", "70"], lb: ["176", "154"] };
[$("current").value, $("target").value] = linked.includes(null) ? EXAMPLE[startUnit] : linked;

if (!linked.includes(null)) {
  chosen = params.get("pick");
  hintMode = "auto";
}

setUnit(startUnit, false);

setTempUnit(
  [params.get("t"), prefs.t].find((t) => typeof t === "string" && Object.hasOwn(TEMP_UNITS, t)) ??
    "c",
  false,
);

for (const id of ["current", "target"]) sizeInput($(id));
update();

loadIndex()
  .then((idx) => {
    weakest = Math.min(weakest, idx.chunks[0][0]);
    strongest = Math.max(strongest, idx.chunks.at(-1)[1]);
    const when = new Date(idx.updated).toLocaleDateString("en-GB", { dateStyle: "medium" });
    $("status").innerHTML =
      `${esc(glue(`Checked against ${fmtNum(idx.planets, 4)} exoplanets, ${fmtNum(idx.stars + count("star"), 4)} stars and ${count("solar")} Solar System bodies, marked`))}&nbsp;${SOL}.`;
    $("updated").textContent = `Updated ${when}`;
  })
  .catch(() => {
    $("status").textContent =
      "The exoplanet data couldn't be loaded, so these are Solar System matches only.";
  });
