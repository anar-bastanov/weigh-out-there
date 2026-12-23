const BAG = ["home", "home", "giant", "giant", "rocky", "rocky", "star", "dead"];
const SYSTEM_GAP = 6;
const KEEP = 400;
const STORE = "weigh-out-there:surprise";

/** The "Surprise me" category of a body: one of the kinds in `BAG`. */
export function kindOf(b) {
  if (b.source === "solar") return "home";
  if (b.source === "star") return b.look.style === "star" ? "star" : "dead";
  return ["gas", "ice", "hazy"].includes(b.look.style) ? "giant" : "rocky";
}

function systemOf(b) {
  if (b.source === "exo") return b.system ?? b.name;
  if (b.source === "star") return b.name;
  return /^Moon of (.+)$/.exec(b.kind)?.[1] ?? b.name;
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE));
    if (Array.isArray(s?.bag) && Array.isArray(s?.seen)) {
      return { bag: s.bag.filter((k) => BAG.includes(k)), seen: s.seen.filter(Array.isArray) };
    }
  } catch {}
  return { bag: [], seen: [] };
}

const remember = (state) => {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
  } catch {}
};

/**
 * Picks the next "Surprise me" destination.
 *
 * A category is drawn from a shuffled bag (refilled when empty, never the same one three times
 * running), then a body of that category that hasn't been shown since the category last cycled
 * through, preferring systems absent from the last few picks. The history lives in localStorage.
 *
 * @param {object[]} candidates
 * @param {object | null} shown The body on screen, which counts as the latest pick.
 * @param {() => number} [rand] Uniform random source in [0, 1).
 * @returns {object | null} null when there is nothing to pick from.
 */
export function pickSurprise(candidates, shown, rand = Math.random) {
  const state = load();
  if (shown && state.seen[0]?.[0] !== shown.id) {
    state.seen.unshift([shown.id, kindOf(shown), systemOf(shown)]);
  }
  const byKind = new Map();
  const ids = new Set();
  for (const b of candidates) {
    if (ids.has(b.id) || b.id === shown?.id) continue;
    ids.add(b.id);
    const k = kindOf(b);
    if (!byKind.has(k)) byKind.set(k, []);
    byKind.get(k).push(b);
  }
  if (!ids.size) return null;

  let kind = null;
  const [k1, k2] = state.seen.map((e) => e[1]);
  for (let tries = 0; !kind && tries < 3 * BAG.length; tries++) {
    if (!state.bag.length) state.bag = [...BAG];
    const ok = state.bag.map((_, i) => i).filter((i) => !(k1 === k2 && state.bag[i] === k1));
    const from = ok.length ? ok : state.bag.map((_, i) => i);
    const [k] = state.bag.splice(from[Math.floor(rand() * from.length)], 1);
    if (byKind.get(k)?.length) kind = k;
  }
  kind ??= [...byKind.keys()][0];

  const members = byKind.get(kind);
  const ofKind = state.seen.filter((e) => e[1] === kind).map((e) => e[0]);
  const near = new Set(state.seen.slice(0, SYSTEM_GAP).map((e) => e[2]));
  const notIn = (n) => {
    const last = new Set(ofKind.slice(0, n));
    return members.filter((b) => !last.has(b.id));
  };
  const apart = (list) => list.filter((b) => !near.has(systemOf(b)));
  const round = members.length - 1;
  const pool = [apart(notIn(round)), apart(notIn(round >> 1)), notIn(round), members].find(
    (l) => l.length,
  );
  const pick = pool[Math.floor(rand() * pool.length)];

  state.seen.unshift([pick.id, kind, systemOf(pick)]);
  state.seen.length = Math.min(state.seen.length, KEEP);
  remember(state);
  return pick;
}
