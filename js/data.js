import { fromRow } from "./bodies.js";

let index = null;
const chunks = new Map();
const ready = new Map();

/** Fetches the chunk index once; a failed fetch is not cached, so the next call retries. */
export function loadIndex() {
  index ??= fetch("data/index.json", { cache: "no-cache" })
    .then((r) => {
      if (!r.ok) throw new Error(`index.json: ${r.status}`);
      return r.json();
    })
    .catch((err) => {
      index = null;
      throw err;
    });
  return index;
}

// A 404 means a newer deploy replaced the chunk, so the error is marked stale (see withIndex).
function loadChunk(file) {
  if (!chunks.has(file)) {
    chunks.set(
      file,
      fetch(`data/${file}`)
        .then((r) => {
          if (!r.ok) {
            throw Object.assign(new Error(`${file}: ${r.status}`), { stale: r.status === 404 });
          }
          return r.json();
        })
        .then((rows) => {
          const bodies = rows.map(fromRow);
          ready.set(file, bodies);
          return bodies;
        })
        .catch((err) => {
          chunks.delete(file);
          throw err;
        }),
    );
  }
  return chunks.get(file);
}

// Runs fn against the index, and once more against a fresh one if a chunk turned out to be stale.
async function withIndex(fn) {
  try {
    return await fn(await loadIndex(), false);
  } catch (err) {
    if (!err?.stale) throw err;
    index = null;
    chunks.clear();
    ready.clear();
    return fn(await loadIndex(), true);
  }
}

/** Bodies from the chunk containing surface gravity `g` and from its two neighbours. */
export function bodiesNear(g) {
  return withIndex(async ({ chunks: list }) => {
    let i = list.findIndex(([, hi]) => g <= hi);
    if (i < 0) i = list.length - 1;
    const want = [i - 1, i, i + 1].filter((j) => j >= 0 && j < list.length);
    return (await Promise.all(want.map((j) => loadChunk(list[j][2])))).flat();
  });
}

/** Every body in the dataset. Chunks that fail are skipped; rejects only if none loaded. */
export function allBodies() {
  return withIndex(async ({ chunks: list }, last) => {
    const loaded = await Promise.allSettled(list.map((c) => loadChunk(c[2])));
    if (!last && loaded.some((r) => r.status === "rejected" && r.reason?.stale)) {
      throw loaded.find((r) => r.reason?.stale).reason;
    }
    if (!loaded.some((r) => r.status === "fulfilled")) throw new Error("no data");
    return loaded.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  });
}

/** Bodies from every chunk that has finished loading so far. */
export const loadedBodies = () => [...ready.values()].flat();
