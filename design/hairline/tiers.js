/**
 * Tiers: a small lecture hall of three stepped rows, four flip seats a row, with
 * armrests between them. The pointer is put on the row it is over, tested on
 * each row's resting top, and the seats near it fold down as if people were
 * taking them, the farther the less, each on its own spring. At rest three
 * seats are down on a diagonal and the rest up, the middle one bright. The slider is the radius, in seats.
 *
 * The pattern: a continuous field (Terrain's), on stepped parts: springs, a
 * falloff by distance, a hit test on each row's resting top.
 */
const {
  Cam, clamp, facing, fit, hull, lerp, poly, prism, proj, rad, rings, rrect, unproj, spring, stepS,
  mk, pointer, put, register, disposer, solid,
} = HL;

const ROWS = 3, SEATS = 4, PITCH = 22, ROW = 30, STEP = 9, SW = 17, SD = 14, UP = 86;
const W = SEATS * PITCH;
const DOWN = [[0, 3], [1, 2], [2, 0]];
const LIT = [1, 2];

/** The share of the fold at u radii from the pointer: 1 → .31 at 42% → 0 beyond. */
const falloff = (u) => (u <= 0 ? 1 : u <= 0.417 ? 1 - (u / 0.417) * 0.6875 : u <= 1 ? 0.3125 * (1 - (u - 0.417) / 0.583) : 0);

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  const C = Cam(45, 0.5, 1.85);
  const H = ROWS * STEP;
  fit(C, [[-6, 0, 0], [W + 6, 0, H + 24], [W + 6, ROWS * ROW + 4, 0], [-6, ROWS * ROW + 4, 0], [-6, 0, H + 24]], 200, 166);
  const P = proj(C), front = facing(C);
  let R = value * PITCH, over = null, hitSeat = null;

  const g = mk("g", {}, svg), seats = [];
  const topZ = (r) => (ROWS - r) * STEP;
  for (let r = 0; r < ROWS; r++) {
    const y0 = r * ROW, zt = topZ(r);
    // the riser: one stepped slab per row, the back rows higher
    put(solid(g), prism(P, front, ...rings(-6, y0, W + 6, y0 + ROW, 3, 1.4), 0, zt));
    for (let s = 0; s <= SEATS; s++) {
      const ax = s * PITCH;
      // the armrest between two seats: a post with a pad on it
      put(solid(g), prism(P, front, ...rings(ax - 1.2, y0 + 4, ax + 1.2, y0 + 20, 1, 0.5), zt, zt + 11));
      if (s === SEATS) break;
      const x0 = ax + (PITCH - SW) / 2;
      const back = solid(g), seat = solid(g);
      put(back, prism(P, front, ...rings(x0, y0 + 3, x0 + SW, y0 + 5.4, 1, 0.5), zt + 5, zt + 23));
      const down = DOWN.some(([a, b]) => a === r && b === s);
      const a0 = down ? 4 : UP;
      seats.push({ r, s, x0, y0, zt, seat, a0, sp: spring(a0, { eps: 0.2 }), drawn: NaN });
    }
  }
  const ring = rrect(0, 0, SW, SD, 2.6, 4), inner = rrect(1.1, 1.1, SW - 1.1, SD - 1.1, 1.6, 4);
  const lit0 = seats.find((t) => t.r === LIT[0] && t.s === LIT[1]);
  let lit = null, want = lit0;

  /** A flip seat hinged behind, at angle a degrees up from flat: a plate with its thickness and, while it faces up, its crease. */
  function drawSeat(t) {
    const a = t.sp.x;
    if (a === t.drawn) return;
    t.drawn = a;
    const c = Math.cos(rad(a)), s = Math.sin(rad(a)), yh = t.y0 + 6, zh = t.zt + 8;
    const at = (q, k) => P(t.x0 + q.u, yh + q.v * c + k * s, zh + q.v * s - k * c);
    const top = ring.map((q) => at(q, 0)), bot = ring.map((q) => at(q, 1.8));
    t.seat.sil.setAttribute("d", poly(hull(top.concat(bot))));
    t.seat.cr.setAttribute("d", a < 60 ? poly(inner.map((q) => at(q, 0))) : "");
  }
  function drawLit() {
    if (want === lit) return;
    if (lit) lit.seat.sil.classList.remove("hi");
    lit = want;
    lit.seat.sil.classList.add("hi");
  }

  const B = register(stage, (dt) => {
    let m = false;
    for (const t of seats) { if (stepS(t.sp, dt)) m = true; drawSeat(t); }
    drawLit();
    return m;
  });
  bag.add(B.unregister);

  /** The row under a screen point, tested on each row's resting top, nearest row first. */
  function pick(sx, sy) {
    for (let r = ROWS - 1; r >= 0; r--) {
      const [x, y] = unproj(C, sx, sy, topZ(r) + 8);
      if (y >= r * ROW && y < (r + 1) * ROW && x >= 0 && x < W) return [x, r];
    }
    return null;
  }

  function retarget() {
    for (const t of seats) {
      if (!over) { t.sp.t = t.a0; continue; }
      const dx = t.x0 + SW / 2 - over[0], dy = (t.r - over[1]) * PITCH;
      t.sp.t = clamp(lerp(t.a0, 0, falloff(Math.hypot(dx, dy) / R)), 0, UP);
    }
    want = hitSeat || lit0;
    read.textContent = hitSeat ? `row ${hitSeat.r + 1} · seat ${hitSeat.s + 1}` : "rest";
    B.wake();
  }

  bag.add(pointer(stage, {
    move: (p) => {
      const h = pick(p[0], p[1]);
      if (h) {
        const s = clamp(Math.floor(h[0] / PITCH), 0, SEATS - 1);
        hitSeat = seats.find((t) => t.r === h[1] && t.s === s);
        over = [h[0], h[1]];
      } else { hitSeat = null; over = null; }
      retarget();
    },
    leave: () => { over = null; hitSeat = null; retarget(); },
  }));
  bag.add(() => svg.replaceChildren());

  return {
    set: (v) => { R = v * PITCH; if (over) retarget(); },
    destroy: bag.dispose,
  };
}

hairline({
  name: "tiers",
  means: "A small lecture hall of flip seats: near the pointer the seats fold down, as people would take them, the farther the less.",
  rules: [1, 3, 5, 9],
  range: [1.2, 2.2, 3.2],
  tour: [[140, 130], [250, 190], [300, 150], null],
  mount,
});
