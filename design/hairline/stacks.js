/**
 * Stacks: a reading table with twenty piles of books on it. The pointer is put
 * back on the table's top, and the books of each pile loosen and lift apart by
 * its distance to it, on a spring per pile. At rest the piles rise in a dune,
 * tall at the back left, and the top book of the tallest takes the bright
 * stroke. Each book is a slab with its page edge along the middle of its front
 * faces. The slider is the radius, in piles.
 *
 * The pattern: a continuous field (Terrain's). Springs, a falloff by distance,
 * a hit test on the table's top, which never moves, and a rest that is a dune.
 */
const {
  Cam, clamp, facing, fit, prism, proj, rings, ringAt, run, open, unproj, spring, stepS,
  mk, pointer, put, register, disposer, solid,
} = HL;

const NX = 5, NY = 4, CELL = 24, GMAX = 7.5, EX = NX * CELL, EY = NY * CELL, PB = 4;

/** A small fixed hash, so every book keeps its size and offset between mounts. */
const hash = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

/** Turns a ring's samples by a radians about (cx, cy): a book laid a little askew. */
const turn = (ring, a, cx, cy) => {
  const c = Math.cos(a), s = Math.sin(a);
  return ring.map((q) => ({ u: cx + (q.u - cx) * c - (q.v - cy) * s, v: cy + (q.u - cx) * s + (q.v - cy) * c, nu: q.nu * c - q.nv * s, nv: q.nu * s + q.nv * c }));
};

/** The share of the full gap at u radii from the pointer: 1 → .31 at 42% → .06 beyond. */
const falloff = (u) =>
  u <= 0 ? 1 : u <= 0.417 ? 1 - (u / 0.417) * 0.6875 : u <= 1 ? 0.3125 - ((u - 0.417) / 0.583) * 0.25 : 0.06;

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  const C = Cam(45, 0.5, 1.7);
  const tallest = 5 * 4.2 + 4 * GMAX;
  fit(C, [[-8, -8, -PB], [EX + 8, EY + 8, -PB], [EX + 8, -8, -PB], [-8, EY + 8, -PB], [CELL * 0.5, CELL * 0.5, tallest]], 200, 166);
  const P = proj(C), front = facing(C);
  let R = value * CELL, over = null;

  const g = mk("g", {}, svg);
  // the table's top: one low slab under every pile
  put(solid(g), prism(P, front, ...rings(-8, -8, EX + 8, EY + 8, 8, 2), -PB, 0));

  const piles = [];
  // Diagonal by diagonal from the back corner, so appending paints back to front.
  for (let s = 0; s <= NX + NY - 2; s++) for (let i = 0; i < NX; i++) {
    const j = s - i;
    if (j < 0 || j >= NY) continue;
    const u = i / (NX - 1), v = j / (NY - 1);
    const n = clamp(Math.round(1 + 4 * Math.exp(-((u - 0.15) ** 2 + (v - 0.2) ** 2) / 0.22) + 1.6 * Math.exp(-((u - 0.85) ** 2 + (v - 0.85) ** 2) / 0.08) + hash(i, j) * 0.9 - 0.3), 1, 5);
    const pg = mk("g", {}, g), books = [];
    for (let k = 0; k < n; k++) {
      const w = 15 + hash(i * 7 + k, j) * 4, d = 11 + hash(i, j * 5 + k) * 3, a = (hash(k * 5, i * 2 + j) - 0.5) * 0.5;
      const cx = (i + 0.5) * CELL + (hash(k, i + j) - 0.5) * 2.5, cy = (j + 0.5) * CELL + (hash(j + k, i) - 0.5) * 2.5;
      const [ring, inner] = rings(cx - w / 2, cy - d / 2, cx + w / 2, cy + d / 2, 1.4, 0.8).map((r) => turn(r, a, cx, cy));
      const el = solid(pg), page = mk("path", { class: "lo nf" }, pg);
      books.push({ ring, inner, t: 2.6 + hash(k * 3, i + j * 2) * 1.6, el, page });
    }
    const gap0 = 0.25 + hash(j, i * 3) * 0.6;
    const top = books.reduce((z, b) => z + b.t, 0) + gap0 * (n - 1);
    piles.push({ i, j, books, gap0, top, sp: spring(gap0, { eps: 0.02 }), drawn: NaN });
  }
  const peak = piles.reduce((a, b) => (b.books.length > a.books.length ? b : a));
  let lit = null, want = peak;

  // A pile whose spring hasn't moved keeps its paths.
  function drawPile(p) {
    const gap = Math.max(0, p.sp.x);
    if (gap === p.drawn) return;
    p.drawn = gap;
    let z = 0;
    for (const b of p.books) {
      put(b.el, prism(P, front, b.ring, b.inner, z, z + b.t));
      b.page.setAttribute("d", open(ringAt(P, run(b.ring, front), z + b.t * 0.5)));
      z += b.t + gap;
    }
  }
  function drawLit() {
    if (want === lit) return;
    if (lit) lit.books[lit.books.length - 1].el.sil.classList.remove("hi");
    lit = want;
    lit.books[lit.books.length - 1].el.sil.classList.add("hi");
  }

  const B = register(stage, (dt) => {
    let m = false;
    for (const p of piles) { if (stepS(p.sp, dt)) m = true; drawPile(p); }
    drawLit();
    return m;
  });
  bag.add(B.unregister);

  /** The pile under a screen point, tested against each pile's resting top, nearest first; else null. */
  function pick(sx, sy) {
    let best = null;
    for (const p of piles) {
      const [x, y] = unproj(C, sx, sy, p.top), x0 = p.i * CELL, y0 = p.j * CELL;
      if (x >= x0 && x < x0 + CELL && y >= y0 && y < y0 + CELL && (!best || p.i + p.j > best.i + best.j)) best = p;
    }
    return best;
  }

  function retarget() {
    for (const p of piles) {
      if (!over) { p.sp.t = p.gap0; continue; }
      const dx = (p.i + 0.5) * CELL - over[0], dy = (p.j + 0.5) * CELL - over[1];
      p.sp.t = GMAX * falloff(Math.hypot(dx, dy) / R);
    }
    if (hit) { want = hit; read.textContent = `pile ${hit.i + 1}·${hit.j + 1}`; }
    else { want = peak; read.textContent = "rest"; }
    B.wake();
  }

  let hit = null;
  bag.add(pointer(stage, {
    move: (p) => {
      hit = pick(p[0], p[1]);
      over = hit ? [(hit.i + 0.5) * CELL, (hit.j + 0.5) * CELL] : unproj(C, p[0], p[1], 0);
      retarget();
    },
    leave: () => { over = null; hit = null; retarget(); },
  }));
  bag.add(() => svg.replaceChildren());

  return {
    set: (v) => { R = v * CELL; if (over) retarget(); },
    destroy: bag.dispose,
  };
}

hairline({
  name: "stacks",
  means: "Piles of books on a reading table loosen and lift apart near the pointer, less the farther they stand.",
  rules: [1, 3, 5, 9],
  range: [1, 1.8, 3],
  tour: [[150, 120], [250, 200], [290, 150], null],
  mount,
});
