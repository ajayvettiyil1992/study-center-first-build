/**
 * Comb: a honeycomb of forty-two rounded hexagonal cells, the field the mark is
 * cut from. The pointer is put back on the ground, and the cells near it rise,
 * the farther the less, each on its own spring; the cell under it takes the
 * bright edge. At rest the comb lies in a low swell, and one cell stands
 * proud of it, bright, the way the spot that is yours does in the mark. The
 * slider is the radius, in cells.
 *
 * The pattern: a continuous field (Terrain's), on hexagons: springs, a
 * falloff by distance, a hit test on the ground plane, which never moves.
 */
const {
  Cam, clamp, facing, fit, prism, proj, unproj, spring, stepS,
  mk, pointer, put, register, disposer, solid,
} = HL;

const COLS = 7, ROWS = 6, R = 9.6, GAP = 1.4, HMAX = 26;
const DX = 1.5 * (R + GAP / 2), DY = Math.sqrt(3) * (R + GAP / 2);
const PROUD = [3, 2];

/** A rounded flat-topped hexagon of circumradius r about (cx, cy), corner radius k, as a ring of samples. */
function hexRing(cx, cy, r, k) {
  const out = [], d = r - k / Math.cos(Math.PI / 6);
  for (let i = 0; i < 6; i++) {
    const t = (i * Math.PI) / 3, vx = cx + d * Math.cos(t), vy = cy + d * Math.sin(t);
    for (let s = 0; s <= 4; s++) {
      const a = t - Math.PI / 6 + (s / 4) * (Math.PI / 3);
      out.push({ u: vx + k * Math.cos(a), v: vy + k * Math.sin(a), nu: Math.cos(a), nv: Math.sin(a) });
    }
  }
  return out;
}

/** The share of the rise at u radii from the pointer: 1 → .31 at 42% → .06 beyond. */
const falloff = (u) => (u <= 0 ? 1 : u <= 0.417 ? 1 - (u / 0.417) * 0.6875 : u <= 1 ? 0.3125 - ((u - 0.417) / 0.583) * 0.25 : 0.06);

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  const C = Cam(45, 0.5, 2.05);
  const X1 = (COLS - 1) * DX + R, Y1 = (ROWS - 0.5) * DY + R;
  fit(C, [[-R, -R, 0], [X1, Y1, 0], [X1, -R, 0], [-R, Y1, 0], [0, 0, HMAX], [DX * PROUD[0], DY * PROUD[1], HMAX]], 200, 166);
  const P = proj(C), front = facing(C);
  let rad = value * DX, over = null;

  const g = mk("g", {}, svg), cells = [];
  for (let i = 0; i < COLS; i++) for (let j = 0; j < ROWS; j++) {
    const cx = i * DX, cy = j * DY + (i % 2 ? DY / 2 : 0);
    const u = cx / X1, v = cy / Y1;
    const proud = i === PROUD[0] && j === PROUD[1];
    const h0 = proud ? HMAX * 0.85 : 2 + 7 * Math.exp(-((u - 0.3) ** 2 + (v - 0.35) ** 2) / 0.09) + 3 * Math.exp(-((u - 0.8) ** 2 + (v - 0.8) ** 2) / 0.05);
    cells.push({ i, j, cx, cy, h0, proud, ring: hexRing(cx, cy, R, 2.2), inner: hexRing(cx, cy, R - 1.1, 1.4), sp: spring(h0, { eps: 0.04 }), drawn: NaN });
  }
  // back to front: by the centre's x + y
  cells.sort((a, b) => a.cx + a.cy - (b.cx + b.cy));
  for (const c of cells) c.el = solid(mk("g", {}, g));
  const proudCell = cells.find((c) => c.proud);
  let lit = null, want = proudCell;

  function draw(c) {
    const h = Math.max(1, c.sp.x);
    if (h === c.drawn) return;
    c.drawn = h;
    put(c.el, prism(P, front, c.ring, c.inner, 0, h));
  }
  function drawLit() {
    if (want === lit) return;
    if (lit) lit.el.sil.classList.remove("hi");
    lit = want;
    lit.el.sil.classList.add("hi");
  }

  const B = register(stage, (dt) => {
    let m = false;
    for (const c of cells) { if (stepS(c.sp, dt)) m = true; draw(c); }
    drawLit();
    return m;
  });
  bag.add(B.unregister);

  function retarget() {
    let near = null, best = Infinity;
    for (const c of cells) {
      if (!over) { c.sp.t = c.h0; continue; }
      const d = Math.hypot(c.cx - over[0], c.cy - over[1]);
      c.sp.t = clamp(HMAX * falloff(d / rad), 1, HMAX);
      if (d < best) { best = d; near = c; }
    }
    const inside = near && best < R;
    want = inside ? near : proudCell;
    read.textContent = inside ? `cell ${near.i + 1}·${near.j + 1}` : "rest";
    B.wake();
  }

  bag.add(pointer(stage, {
    move: (p) => { over = unproj(C, p[0], p[1], 0); retarget(); },
    leave: () => { over = null; retarget(); },
  }));
  bag.add(() => svg.replaceChildren());

  return {
    set: (v) => { rad = v * DX; if (over) retarget(); },
    destroy: bag.dispose,
  };
}

hairline({
  name: "comb",
  means: "A honeycomb of cells, the field the mark is cut from: the cells near the pointer rise, the farther the less.",
  rules: [1, 3, 5, 9],
  range: [1.2, 2.2, 3.4],
  tour: [[150, 150], [250, 190], [270, 140], null],
  mount,
});
