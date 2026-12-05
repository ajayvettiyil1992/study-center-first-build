/**
 * Banquet: a party hall laid with four round tables, six chairs to a table.
 * Each table is a round top on a pedestal and a foot; each chair a round seat
 * on a post with its back turned away from the table. The pointer picks a
 * table: a free one's chairs slide out to welcome a party, staggered outwards
 * from it, while the other tables tuck theirs in; a reserved one carries a
 * centrepiece and keeps its chairs in. At rest T2 is set, its chairs out and
 * its top bright. The slider is the stagger.
 *
 * The pattern: discrete items (Riffle's). Tweens, a stagger by distance, a hit
 * test on the tables' resting tops.
 */
const {
  Cam, circ, fit, prism, proj, facing, rings, unproj,
  tdone, tset, tval, tween, disposer, mk, pointer, put, register, solid,
} = HL;

const TOP = 17, R = 15, SEAT = 3.8, IN = 17.5, OUT = 26, SP = 62, HOME = 1;
const TABLES = [[0, 0], [SP, 0], [0, SP], [SP, SP]];
const RESERVED = new Set([2, 3]);

/** A disc footprint centred on (cx, cy), and its crease. */
const disc = (cx, cy, r, b, n = 20) => [circ(r, n), circ(r - b, n)].map((ring) => ring.map((q) => ({ ...q, u: q.u + cx, v: q.v + cy })));

/** Turns a ring's samples by a radians about (cx, cy). */
const turn = (ring, a, cx, cy) => {
  const c = Math.cos(a), s = Math.sin(a);
  return ring.map((q) => ({ u: cx + (q.u - cx) * c - (q.v - cy) * s, v: cy + (q.u - cx) * s + (q.v - cy) * c, nu: q.nu * c - q.nv * s, nv: q.nu * s + q.nv * c }));
};

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  let stag = value;
  const C = Cam(45, 0.5, 1.85);
  const E = OUT + 10;
  fit(C, [[-E, -E, -3], [SP + E, SP + E, -3], [SP + E, -E, -3], [-E, SP + E, -3], [0, 0, TOP + 2]], 200, 166);
  const P = proj(C), front = facing(C);
  const shape = (parent, [ring, inner], z0, z1) => put(solid(parent), prism(P, front, ring, inner, z0, z1));

  const g = mk("g", {}, svg);
  // the hall's floor
  shape(g, rings(-E, -E, SP + E, SP + E, 10, 2.2), -3, 0);

  const tables = TABLES.map(([cx, cy], i) => ({ i, cx, cy, out: tween(i === HOME ? 1 : 0), drawn: NaN }))
    .sort((a, b) => a.cx + a.cy - (b.cx + b.cy));
  for (const t of tables) {
    const grp = mk("g", {}, g);
    // six chairs round the table: the three behind it are drawn first, the three in front after
    const depth = (a) => Math.cos(a) + Math.sin(a);
    const angles = [0, 1, 2, 3, 4, 5].map((k) => (k * Math.PI) / 3 + Math.PI / 12).sort((p, q) => depth(p) - depth(q));
    const behind = angles.filter((a) => depth(a) < 0), ahead = angles.filter((a) => depth(a) >= 0);
    const chair = (a) => ({ a, g: mk("g", {}, grp) });
    t.chairs = behind.map(chair);
    const tg = mk("g", {}, grp);
    shape(tg, disc(t.cx, t.cy, 5, 1), 0, 1.2);
    shape(tg, disc(t.cx, t.cy, 1.8, 0.6, 12), 1.2, TOP);
    t.top = solid(tg);
    put(t.top, prism(P, front, ...disc(t.cx, t.cy, R, 1.4, 28), TOP, TOP + 1.8));
    // a reserved table's centrepiece: a vase, and the posy on it
    if (RESERVED.has(t.i)) {
      shape(tg, disc(t.cx, t.cy, 2, 0.6, 14), TOP + 1.8, TOP + 7);
      t.posy = solid(tg);
      put(t.posy, prism(P, front, ...disc(t.cx, t.cy, 4.2, 1.2, 18), TOP + 7, TOP + 10));
    }
    t.chairs.push(...ahead.map(chair));
    for (const c of t.chairs) { c.post = solid(c.g); c.seat = solid(c.g); c.back = solid(c.g); }
  }

  function draw(t, o) {
    if (t.drawn === o) return;
    t.drawn = o;
    for (const c of t.chairs) {
      const d = IN + (OUT - IN) * o, x = t.cx + d * Math.cos(c.a), y = t.cy + d * Math.sin(c.a);
      put(c.post, prism(P, front, ...disc(x, y, 1, 0.4, 10), 0, 9));
      put(c.seat, prism(P, front, ...disc(x, y, SEAT, 1, 16), 9, 11));
      // the back stands on the seat's far side from the table
      const bx = x + (SEAT - 1) * Math.cos(c.a), by = y + (SEAT - 1) * Math.sin(c.a);
      const [ring, inner] = rings(bx - 0.8, by - 3.4, bx + 0.8, by + 3.4, 0.7, 0.3).map((r) => turn(r, c.a, bx, by));
      put(c.back, prism(P, front, ring, inner, 11, 21));
    }
  }

  const B = register(stage, (_dt, now) => {
    let moving = false;
    for (const t of tables) { draw(t, tval(t.out, now)); if (!tdone(t.out, now)) moving = true; }
    return moving;
  });
  bag.add(B.unregister);

  /** The table under the pointer, on the plane of the resting table tops, chairs' reach included. */
  function hit([sx, sy]) {
    const [x, y] = unproj(C, sx, sy, TOP);
    return tables.find((t) => Math.hypot(x - t.cx, y - t.cy) < R + 8) || null;
  }

  let act;
  function setActive(a) {
    if (a === act) return;
    const now = performance.now(), from = a || act || tables.find((t) => t.i === HOME);
    act = a;
    for (const t of tables) {
      const delay = (Math.hypot(t.cx - from.cx, t.cy - from.cy) / SP) * stag;
      const on = a ? t === a : t.i === HOME, free = !RESERVED.has(t.i);
      tset(t.out, on && free ? 1 : 0, now, delay);
      t.top.sil.classList.toggle("hi", on && free);
      if (t.posy) t.posy.sil.classList.toggle("hi", on);
    }
    read.textContent = a ? `T${a.i + 1} · ${RESERVED.has(a.i) ? "booked" : "free"}` : "rest";
    B.wake();
  }
  setActive(null);

  bag.add(pointer(stage, { move: (p) => setActive(hit(p)), leave: () => setActive(null) }));
  bag.add(() => svg.replaceChildren());
  return { set: (v) => { stag = v; }, destroy: bag.dispose };
}

hairline({
  name: "banquet",
  means: "A party hall of round tables: point at a free one and its chairs slide out; a reserved one keeps its centrepiece and its chairs in.",
  rules: [1, 2, 5, 8],
  range: [0, 60, 120],
  tour: [[130, 170], [270, 170], [200, 220], null],
  mount,
});
