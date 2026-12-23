const EASE_CURVE = [0.2, 0.8, 0.2, 1];
const GLIDE_CURVE = [0.4, 0, 0.2, 1];
/** Easing for things appearing: quick, then settling. */
export const EASE = `cubic-bezier(${EASE_CURVE})`;
/** Easing for things moving: the gentle start hides a busy first frame. */
export const GLIDE = `cubic-bezier(${GLIDE_CURVE})`;
/** Duration of a glide to a new position. */
export const MOVE_MS = 480;
/** Duration of a box easing to the width of its new number. */
export const RESIZE_MS = 300;
const OUT_CURVE = [0.4, 0, 1, 1];
const OUT = `cubic-bezier(${OUT_CURVE})`;
// Old content fades out rising LIFT px; new content fades in from RISE px below its place.
const OUT_MS = 170;
const LIFT = 6;
const IN_MS = 420;
const RISE = 8;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Wording without its numbers: where only numbers change, content updates in place, not fading.
const NUMBERS =
  /[\d.,\u00a0 −-]+|\b(?:thousand|million|billion|trillion|quadrillion|quintillion)\b|&nbsp;/g;

const words = (html) => html.replace(NUMBERS, "#");

// Progress of a cubic-bezier easing at time fraction t.
function eased([x1, y1, x2, y2], t) {
  const at = (s, a, b) => 3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const s = (lo + hi) / 2;
    if (at(s, x1, x2) < t) {
      lo = s;
    } else {
      hi = s;
    }
  }
  return at((lo + hi) / 2, y1, y2);
}

// The inverse: the time fraction at which the easing reaches progress p.
function timeAt([x1, y1, x2, y2], p) {
  const at = (s, a, b) => 3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const s = (lo + hi) / 2;
    if (at(s, y1, y2) < p) {
      lo = s;
    } else {
      hi = s;
    }
  }
  return at((lo + hi) / 2, x1, x2);
}

const SNAP_MS = 4;

// Keyframes for a move between two offsets along an easing curve, held at whole device pixels so
// that outlines and text stay sharp on the way. Each step holds with steps(1, end), so the
// animation must play with linear easing; steps closer than SNAP_MS are merged.
function slide([x0, y0], [x1, y1], curve, ms) {
  const dpr = devicePixelRatio || 1;
  const snap = (v) => Math.round(v * dpr) / dpr + 0;
  const at = (p) => `translate(${snap(x0 + (x1 - x0) * p)}px, ${snap(y0 + (y1 - y0) * p)}px)`;
  const crossings = [];
  for (const [a, b] of [
    [x0 * dpr, x1 * dpr],
    [y0 * dpr, y1 * dpr],
  ]) {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (let h = Math.floor(lo + 0.5) + 0.5; h < hi; h++) {
      crossings.push(timeAt(curve, (h - a) / (b - a)));
    }
  }
  crossings.sort((s, t) => s - t);
  const gap = SNAP_MS / ms;
  const cuts = [0];
  for (const t of crossings) if (t - cuts[cuts.length - 1] >= gap && 1 - t >= gap) cuts.push(t);
  cuts.push(1);
  const frames = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const transform = at(eased(curve, (cuts[i] + cuts[i + 1]) / 2));
    if (frames.at(-1)?.transform !== transform) {
      frames.push({ offset: cuts[i], transform, easing: "steps(1, end)" });
    }
  }
  frames.push({ offset: 1, transform: at(1) });
  return frames;
}

const both = (a, b) => ({
  finished: Promise.allSettled([a.finished, b.finished]),
  cancel() {
    a.cancel();
    b.cancel();
  },
});

const STEPS = 30;
const GLIDE_AT = Array.from({ length: STEPS + 1 }, (_, k) => eased(GLIDE_CURVE, k / STEPS));
const EASE_AT = Array.from({ length: STEPS + 1 }, (_, k) => eased(EASE_CURVE, k / STEPS));

/**
 * For a box easing from width `from` to `to` over RESIZE_MS: the fraction of that time after
 * which it is at least need(progress) wide.
 */
export function roomAt(from, to, need) {
  for (let k = 0; k <= STEPS; k++) {
    if (from + (to - from) * EASE_AT[k] >= need(EASE_AT[k]) - 0.01) return k / STEPS;
  }
  return 1;
}

/**
 * Runs fn in the first frame in which `anim` has reached `ms`, or never if it is cancelled first.
 *
 * @returns {() => void} Calls it off.
 */
export function atTime(anim, ms, fn) {
  let id = 0;
  const tick = () => {
    if (anim.playState === "idle") return;
    if (anim.playState === "finished" || (anim.currentTime ?? 0) >= ms) {
      fn();
    } else {
      id = requestAnimationFrame(tick);
    }
  };
  id = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(id);
}

const parse = (html) => {
  const t = document.createElement("template");
  t.innerHTML = html;
  return t.content;
};

const nodeAt = (root, path) => path.reduce((n, i) => n?.childNodes[i], root);
const htmlOf = (n) => (n?.nodeType === 1 ? n.outerHTML : (n?.textContent ?? ""));

const sameShell = (a, b) =>
  a.nodeType === 1 &&
  b.nodeType === 1 &&
  a.tagName === b.tagName &&
  a.attributes.length === b.attributes.length &&
  [...a.attributes].every((x) => b.getAttribute(x.name) === x.value);

// Paths (child indexes from the root) to the smallest nodes where two trees differ.
function differences(a, b, path = [], out = []) {
  const xs = a.childNodes;
  const ys = b.childNodes;
  if (xs.length !== ys.length) {
    out.push(path);
    return out;
  }
  for (let i = 0; i < xs.length; i++) {
    if (xs[i].isEqualNode(ys[i])) continue;
    if (sameShell(xs[i], ys[i])) {
      differences(xs[i], ys[i], [...path, i], out);
    } else {
      out.push([...path, i]);
    }
  }
  return out;
}

const isBlock = (n) => n?.nodeType === 1 && !/^(inline|contents)/.test(getComputedStyle(n).display);

// The blocks of el that change between two contents, as [{ path, node, fade }]. A block fades when
// its wording changes and updates in place when only its numbers do; a new key fades el whole.
function partsOf(el, from, to) {
  if (!from || from.key !== to.key || !el.isConnected) return [{ path: [], node: el, fade: true }];
  const a = parse(from.html);
  const b = parse(to.html);
  const paths = differences(a, b)
    .map((path) => {
      while (path.length && !isBlock(nodeAt(el, path))) path = path.slice(0, -1);
      return path;
    })
    .sort((p, q) => p.length - q.length);
  return paths
    .filter((p, i) => !paths.slice(0, i).some((q) => q.every((v, k) => v === p[k])))
    .map((path) => ({
      path,
      node: path.length ? nodeAt(el, path) : el,
      fade: path.length
        ? words(htmlOf(nodeAt(a, path))) !== words(htmlOf(nodeAt(b, path)))
        : words(from.html) !== words(to.html),
    }));
}

// Turns live into a copy of to in place, keeping the nodes that stay along with their running
// animations. Returns false when live has to be replaced instead. Placeholders marked data-mount
// are left to their mount().
function morph(live, to, replaced) {
  if (to.nodeType === 1 && to.hasAttribute("data-mount")) return true;
  if (live.nodeType !== to.nodeType || (to.nodeType === 1 && live.tagName !== to.tagName)) {
    return false;
  }
  if (to.nodeType !== 1) {
    if (live.nodeValue !== to.nodeValue) live.nodeValue = to.nodeValue;
    return true;
  }
  for (const { name } of [...live.attributes]) {
    if (name !== "style" && !to.hasAttribute(name)) live.removeAttribute(name);
  }
  for (const { name, value } of to.attributes) {
    if (live.getAttribute(name) !== value) live.setAttribute(name, value);
  }
  morphChildren(live, to, replaced);
  return true;
}

function morphChildren(live, to, replaced) {
  const xs = [...live.childNodes];
  const ys = [...to.childNodes];
  if (xs.length !== ys.length) {
    for (const x of xs) replaced(x, live);
    live.replaceChildren(...ys.map((y) => document.importNode(y, true)));
    return;
  }
  xs.forEach((x, i) => {
    if (morph(x, ys[i], replaced)) return;
    const n = document.importNode(ys[i], true);
    x.replaceWith(n);
    replaced(x, n);
  });
}

/**
 * Coordinates every change to the page's content, so all of it animates the same way.
 *
 * Content is staged with put() and putList(), and shown together by commit(): the parts whose
 * wording changes fade out, the new content goes in at once while whatever moved glides from where
 * it was (by transform only, in whole pixels), and the new wording fades in once nothing gliding
 * crosses it. A commit made during another joins it; idle() resolves when everything has settled.
 *
 * @param {object} options
 * @param {() => Element[]} options.movers Elements that glide to their new positions.
 * @param {() => Element[]} options.bands The coloured bands down the page, top to bottom.
 * @param {() => boolean} options.enabled When false, changes show at once.
 */
export function createMotion({ movers, bands, enabled }) {
  const pending = new Map();
  const shown = new WeakMap();
  const lists = new Map();
  const afters = new Set();
  const outs = new Map();
  const moving = new Map();
  const later = new Map();
  const running = new Set();
  const waiters = [];
  let token = 0;
  let notBefore = 0;
  let committing = 0;
  let skirts = 0;

  // key: what the content is about; a new key fades the whole element. mount(el): fills a
  // data-mount placeholder after every change. resize: for a number with more after it on its line,
  // the element eases to its new width, and this is how far (px) a longer number may overflow
  // meanwhile.
  function put(el, html, { key, mount, resize } = {}) {
    pending.set(el, { html, key, mount, resize });
  }
  // Keyed items: one that goes or moves fades out, and a moved one fades back in at its new place.
  function putList(parent, items) {
    lists.set(parent, items);
  }
  function after(fn) {
    afters.add(fn);
  }

  const busy = () => committing > 0 || running.size > 0;
  function settle() {
    if (!busy()) for (const resolve of waiters.splice(0)) resolve();
  }
  const idle = () => (busy() ? new Promise((resolve) => waiters.push(resolve)) : Promise.resolve());
  function play(a, el, done) {
    running.add(a);
    if (el) moving.set(el, [...(moving.get(el) ?? []), a]);
    a.finished
      .then(
        () => done?.(),
        () => {},
      )
      .finally(() => {
        running.delete(a);
        const list = el && moving.get(el);
        if (list) {
          list.splice(list.indexOf(a), 1);
          if (!list.length) moving.delete(el);
        }
        settle();
      });
    return a;
  }
  function stop(el) {
    for (const a of moving.get(el) ?? []) a.cancel();
    moving.delete(el);
    const waiting = later.get(el);
    if (waiting) {
      waiting.cancel();
      later.delete(el);
      el.innerHTML = waiting.html;
    }
  }

  const fade = (el) => {
    const now = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    const timing = { duration: OUT_MS, fill: "forwards" };
    outs.set(
      el,
      both(
        el.animate([{ opacity: 0 }], { ...timing, easing: OUT }),
        el.animate(slide([now.e, now.f], [0, -LIFT], OUT_CURVE, OUT_MS), timing),
      ),
    );
  };
  const fading = (node) => {
    for (let n = node; n; n = n.parentElement) if (outs.has(n)) return true;
    return false;
  };
  const fadeParts = (parts) => {
    for (const p of parts) if (p.fade && !fading(p.node)) fade(p.node);
  };

  function fadeOut() {
    for (const [parent, items] of lists) {
      const next = new Map(items.map((it, i) => [it.key, [it, i]]));
      [...parent.children].forEach((li, i) => {
        const [it, j] = next.get(li.dataset.key) ?? [];
        const now = shown.get(li);
        if (!it || j !== i) {
          if (!outs.has(li)) fade(li);
        } else if (now && now.html !== it.html) fadeParts(partsOf(li, now, it));
      });
    }
    for (const [el, next] of pending) {
      const now = shown.get(el);
      if (now && now.html === next.html && now.key === next.key) {
        shown.set(el, next);
        pending.delete(el);
        continue;
      }
      if (el.isConnected) fadeParts(partsOf(el, now, next));
    }
  }

  // delay: ms before anything fades. ready: a promise to await once the old content is out.
  async function commit(delay = 0, ready = null) {
    notBefore = Math.max(notBefore, performance.now() + delay);
    const mine = ++token;
    committing++;
    try {
      for (;;) {
        const ms = notBefore - performance.now();
        if (ms > 1) {
          await wait(ms);
          if (mine !== token) return;
        }
        if (!enabled()) break;
        fadeOut();
        const fades = [...outs.values()];
        await Promise.all(fades.map((a) => a.finished.catch(() => {})));
        if (mine !== token) return;
        if (ready) {
          await ready;
          ready = null;
          if (mine !== token) return;
          continue;
        }
        if (
          notBefore <= performance.now() + 1 &&
          [...outs.values()].every((a) => fades.includes(a))
        ) {
          break;
        }
      }
      flush();
    } finally {
      committing--;
      settle();
    }
  }

  // Content shrinking below the view would make the browser jump the scroll position. Instead the
  // page keeps its height while the change goes in, scrolls smoothly to the new end if needed, and
  // then lets go.
  let floor = 0;
  const root = document.documentElement;
  function holdFloor() {
    floor = Math.max(floor, root.scrollHeight);
    root.style.minHeight = `${floor}px`;
  }
  function keepFloor() {
    const end = document.body.getBoundingClientRect().bottom + scrollY;
    if (scrollY + innerHeight <= end + 0.5) {
      letGo();
      return;
    }
    addEventListener("scroll", onScroll, { passive: true });
    scrollTo({ top: Math.max(0, end - innerHeight), behavior: "smooth" });
  }
  function onScroll() {
    if (scrollY + innerHeight <= document.body.getBoundingClientRect().bottom + scrollY + 0.5) {
      letGo();
    }
  }
  function letGo() {
    if (!floor) return;
    floor = 0;
    root.style.minHeight = "";
    removeEventListener("scroll", onScroll);
  }

  function flush() {
    const animate = enabled();
    const movs = animate ? movers().filter((el) => !outs.has(el)) : [];
    const strip = animate ? bands() : [];
    const before = movs.map((el) => el.getBoundingClientRect());
    const tops = strip.map((el) => el.getBoundingClientRect().top);
    const widths = new Map();
    if (animate) {
      for (const [el, next] of pending) {
        if (next.resize != null && el.isConnected) {
          widths.set(el, [el.getBoundingClientRect().width, el.innerHTML]);
        }
      }
    }
    for (const el of [...movs, ...widths.keys()]) stop(el);
    if (animate) holdFloor();

    const replaced = new Map();
    const note = (old, now) => replaced.set(old, now);
    const change = (el, parts, html) => {
      let tree = null;
      for (const { path } of parts) {
        tree ??= parse(html);
        if (!path.length) {
          morphChildren(el, tree, note);
          return;
        }
        const live = nodeAt(el, path);
        const to = nodeAt(tree, path);
        if (morph(live, to, note)) continue;
        const n = document.importNode(to, true);
        live.replaceWith(n);
        note(live, n);
      }
    };
    const resized = [];
    for (const [el, next] of pending) {
      const now = shown.get(el);
      const parts = now?.html === next.html && now?.key === next.key ? [] : partsOf(el, now, next);
      change(el, parts, next.html);
      next.mount?.(el);
      shown.set(el, next);
      if (widths.has(el) && !parts.some((p) => p.fade)) {
        resized.push([el, ...widths.get(el), next.resize]);
      }
    }
    pending.clear();
    const added = [];
    for (const [parent, items] of lists) {
      const old = new Map([...parent.children].map((li) => [li.dataset.key, li]));
      const plans = items.map((it) => {
        const li = old.get(it.key);
        const now = li && shown.get(li);
        return now && now.html !== it.html ? partsOf(li, now, it) : null;
      });
      parent.replaceChildren(
        ...items.map((it, i) => {
          let li = old.get(it.key);
          old.delete(it.key);
          if (!li) {
            li = document.createElement("li");
            li.dataset.key = it.key;
            li.innerHTML = it.html;
            added.push(li);
          } else if (plans[i]) change(li, plans[i], it.html);
          it.mount?.(li);
          shown.set(li, it);
          return li;
        }),
      );
      for (const li of old.values()) {
        outs.get(li)?.cancel();
        outs.delete(li);
      }
    }
    lists.clear();
    for (const fn of afters) fn();
    afters.clear();

    if (!animate) {
      for (const a of outs.values()) a.cancel();
      outs.clear();
      return;
    }

    const ins = new Set(added);
    for (const node of outs.keys()) {
      for (let n = node; n; n = n.parentNode) {
        if (n.isConnected) {
          if (n === node) ins.add(n);
          break;
        }
        if (replaced.has(n)) {
          const r = replaced.get(n);
          if (r.isConnected) ins.add(r);
          break;
        }
      }
    }
    for (const a of outs.values()) a.cancel();
    outs.clear();

    // A number that changes width eases to it, showing the old number until the new one fits.
    for (const [el, from, showing, slack] of resized) {
      const to = el.getBoundingClientRect().width;
      const html = el.innerHTML;
      if (Math.abs(to - from) < 0.5) continue;
      const t = to > from ? roomAt(from, to, () => to - slack) : 0;
      if (t > 0) el.innerHTML = showing;
      const a = play(
        el.animate([{ width: `${from}px` }, { width: `${to}px` }], {
          duration: RESIZE_MS,
          easing: EASE,
        }),
        el,
      );
      if (t > 0) {
        later.set(el, {
          html,
          cancel: atTime(a, t * RESIZE_MS, () => {
            later.delete(el);
            el.innerHTML = html;
          }),
        });
      }
    }

    const after = movs.map((el) => el.getBoundingClientRect());
    keepFloor();

    // A band that got shorter fills the gap below it with its colour until the next band glides up.
    const skirted = [];
    strip.forEach((el, i) => {
      const gap =
        i + 1 < strip.length ? tops[i + 1] - tops[i] - el.getBoundingClientRect().height : 0;
      if (gap >= 0.5) {
        el.style.setProperty("--skirt", `${Math.ceil(gap)}px`);
        skirted.push(el);
      } else {
        el.style.removeProperty("--skirt");
      }
    });
    if (skirted.length) {
      const mine = ++skirts;
      play(document.documentElement.animate([], { duration: MOVE_MS }), null, () => {
        if (mine === skirts) for (const el of skirted) el.style.removeProperty("--skirt");
      });
    }
    movs.forEach((el, i) => {
      if (!before[i].height && after[i].height) ins.add(el);
    });
    const fadeIns = [...ins]
      .filter((n) => ![...ins].some((m) => m !== n && m.contains(n)))
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const appearing = (el) => fadeIns.some((n) => n.contains(el));

    // Movers start shifted back to where they were and glide into place. One inside another moves
    // only by its own share, and one that grew is uncovered as it grows, unless it holds movers.
    const off = new Map();
    movs.forEach((el, i) => {
      const b = before[i];
      const r = after[i];
      if (b.height && r.height && !appearing(el)) off.set(el, [b.left - r.left, b.top - r.top]);
    });
    const carried = (node) => {
      for (let n = node; n; n = n.parentElement) if (off.has(n)) return off.get(n);
      return [0, 0];
    };
    const moves = (el) => {
      const o = off.get(el);
      return !!o && (Math.abs(o[0]) >= 1 || Math.abs(o[1]) >= 1);
    };
    const gliders = [];
    const holders = new Set();
    const set = new Set(movs);
    for (const el of movs) {
      for (let n = el.parentElement; n; n = n.parentElement) {
        if (set.has(n)) {
          holders.add(n);
          break;
        }
      }
    }
    movs.forEach((el, i) => {
      const b = before[i];
      const r = after[i];
      const grew = r.height - b.height;
      if (grew >= 1 && b.height > 0 && !holders.has(el)) {
        play(
          el.animate([{ clipPath: `inset(0 0 ${grew}px 0)` }, { clipPath: "inset(0 0 0 0)" }], {
            duration: MOVE_MS,
            easing: GLIDE,
          }),
          el,
        );
      }
      if (!moves(el)) return;
      const o = off.get(el);
      gliders.push([el, r, o]);
      const [px, py] = carried(el.parentElement);
      if (Math.abs(o[0] - px) < 0.5 && Math.abs(o[1] - py) < 0.5) return;
      play(
        el.animate(slide([o[0] - px, o[1] - py], [0, 0], GLIDE_CURVE, MOVE_MS), {
          duration: MOVE_MS,
        }),
        el,
      );
    });

    // New content fades in once nothing gliding still crosses it.
    const rects = fadeIns.map((el) => el.getBoundingClientRect());
    fadeIns.forEach((el, i) => {
      let delay = Math.min(i, 6) * 35;
      const mine = carried(el.parentElement);
      for (const [g, r, o] of gliders) {
        if (g.contains(el) || el.contains(g)) continue;
        delay = Math.max(delay, MOVE_MS * clearAfter(rects[i], mine, r, o));
      }
      const timing = { duration: IN_MS, delay, fill: "backwards" };
      play(el.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, easing: EASE }));
      play(el.animate(slide([0, RISE], [0, 0], EASE_CURVE, IN_MS), timing));
    });
  }

  return { put, putList, after, commit, busy, idle };
}

// The fraction of a glide after which text fading in at rect a (carried by offset a0 at the
// start) and something gliding to rect b (from offset b0) are clear of each other for good.
function clearAfter(a, [ax, ay], b, [bx, by]) {
  const overlap = (s) =>
    a.left + 2 + ax * s < b.right - 2 + bx * s &&
    a.right - 2 + ax * s > b.left + 2 + bx * s &&
    a.top + 2 + ay * s < b.bottom - 2 + by * s &&
    a.bottom - 2 + ay * s > b.top + 2 + by * s;
  if (overlap(0)) return 0;
  for (let k = STEPS; k >= 0; k--) {
    if (overlap(1 - GLIDE_AT[k])) return Math.min(1, (k + 1) / STEPS);
  }
  return 0;
}
