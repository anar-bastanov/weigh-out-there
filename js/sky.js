const TILE_W = 1600;
const TILE_H = 1200;

function tile(density) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(TILE_W * density);
  canvas.height = Math.round(TILE_H * density);
  const ctx = canvas.getContext("2d");
  ctx.scale(density, density);
  for (let i = 0; i < 1100; i++) {
    const big = rnd() < 0.04;
    const x = rnd() * TILE_W;
    const y = rnd() * TILE_H;
    const r = big ? 1.4 : 0.4 + rnd() * 0.6;
    const a = 0.25 + rnd() * 0.7;
    ctx.fillStyle = rnd() < 0.12 ? "#ffe2bd" : rnd() < 0.2 ? "#cfe0ff" : "#fff";
    ctx.globalAlpha = a;
    // Stars on an edge are repeated on the opposite edge so the tile wraps without a seam.
    const xs = x < r ? [x, x + TILE_W] : x > TILE_W - r ? [x, x - TILE_W] : [x];
    const ys = y < r ? [y, y + TILE_H] : y > TILE_H - r ? [y, y - TILE_H] : [y];
    for (const cx of xs) {
      for (const cy of ys) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }
  return new Promise((done) =>
    canvas.toBlob((blob) => done(blob ? URL.createObjectURL(blob) : null)),
  );
}

function paint(el) {
  // Capped: the stars are soft dots, and a full-density tile would be a huge mostly black bitmap.
  const density = Math.min(1.5, Math.max(1, devicePixelRatio || 1));
  tile(density).then(async (url) => {
    if (!url) return;
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {});
    const old = el.dataset.tile;
    el.style.backgroundImage = `url("${url}")`;
    el.dataset.tile = url;
    if (!old && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 600, easing: "ease" });
    }
    if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
  });
  matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`).addEventListener(
    "change",
    () => paint(el),
    { once: true },
  );
}

// Returns a setter for a speed source in px/s. The stars ease toward speed(), and coast to a stop
// once it returns null.
function slider(el) {
  let x = 0;
  let v = 0;
  let frame = 0;
  let speed = () => null;
  const step = (now, last) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    const want = speed();
    v += ((want ?? 0) - v) * Math.min(1, dt / 0.12);
    x += v * dt;
    el.style.translate = `${-(((-x % TILE_W) + TILE_W) % TILE_W)}px 0`;
    if (want === null && Math.abs(v) < 2) {
      frame = 0;
      return;
    }
    frame = requestAnimationFrame((t) => step(t, now));
  };
  return (fn) => {
    speed = fn;
    if (!frame) frame = requestAnimationFrame((t) => step(t, t));
  };
}

/**
 * Fills `el` with a tiled star field fixed behind the page, drifting up `drift` times as fast as
 * the page scrolls. The layer is one tile larger than the viewport each way and wraps by whole
 * tiles, so it stays small however long the page is.
 *
 * @param {HTMLElement} el
 * @param {number} [drift]
 * @returns {(speed: () => number | null) => void} Slides the stars sideways (see slider); a no-op
 *   when reduced motion is preferred.
 */
export function startSky(el, drift = 2) {
  Object.assign(el.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: `calc(100% + ${TILE_W}px)`,
    zIndex: "-1",
    pointerEvents: "none",
    backgroundSize: `${TILE_W}px ${TILE_H}px`,
  });
  paint(el);
  // lvh where supported: the tallest the viewport gets on phones, with the address bar hidden.
  el.style.height = `calc(100vh + ${TILE_H}px)`;
  el.style.height = `calc(100lvh + ${TILE_H}px)`;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  el.style.willChange = "transform, translate";
  const slide = slider(el);
  const root = document.documentElement;

  if ("ScrollTimeline" in window) {
    // Scroll-linked keyframes over the first RANGE px of scrolling, snapping back by one tile each
    // time the layer has moved a whole tile.
    const RANGE = 100000;
    const frames = [{ offset: 0, transform: "translateY(0)" }];
    const travel = RANGE * drift;
    let jumps = 0;
    for (; (jumps + 1) * TILE_H < travel; jumps++) {
      const at = ((jumps + 1) * TILE_H) / travel;
      frames.push(
        { offset: at, transform: `translateY(${-TILE_H}px)` },
        { offset: at, transform: "translateY(0)" },
      );
    }
    frames.push({ offset: 1, transform: `translateY(${-(travel - jumps * TILE_H)}px)` });
    try {
      const anim = el.animate(frames, {
        timeline: new ScrollTimeline({ source: root, axis: "block" }),
        fill: "both",
        rangeStart: "0px",
        rangeEnd: `${RANGE}px`,
      });
      // Without support for pixel ranges, the scroll listener below takes over.
      if (anim.rangeEnd?.offset?.value === RANGE) return slide;
      anim.cancel();
    } catch {}
  }

  let queued = false;
  const move = () => {
    queued = false;
    el.style.transform = `translateY(${-((scrollY * drift) % TILE_H)}px)`;
  };
  addEventListener(
    "scroll",
    () => {
      if (!queued) {
        queued = true;
        requestAnimationFrame(move);
      }
    },
    { passive: true },
  );
  move();
  return slide;
}
