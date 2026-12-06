/**
 * Reading hall: the sample hall from the home page, in line. Fifteen desks in
 * rows A to C, three cubicles behind partitions on the right wall, a reception
 * counter by the door. The pointer picks a desk: a free one lifts and its chair
 * slides out, staggered outwards from it; a booked one carries a closed book
 * and stays down. At rest, A3 is the desk taken. The slider is the stagger.
 *
 * The pattern: discrete items (Riffle's). Tweens, a stagger by grid distance,
 * a hit test on the desks' resting tops, and the rest pose as the thumbnail.
 */
const {
  Cam, fit, prism, proj, facing, rings, unproj,
  tdone, tset, tval, tween, disposer, mk, pointer, put, register, solid,
} = HL;

const W = 24, D = 13, TOP = 15, SLAB = 2.2, PX = 36, PY = 44, OUT = 12, LIFT = 12;
const BOOKED = new Set(["A2", "B1", "B4", "C3", "P2"]), HOME = "A3";
const REST_OUT = { A1: 2, A4: 4, B2: 3, B5: 1, C1: 5, C4: 2, P1: 3, P3: 1 };

/** Every desk: rows A to C of five, then the three cubicles, which face the right wall. */
function desks() {
  const out = [];
  ["A", "B", "C"].forEach((row, r) => {
    for (let c = 0; c < 5; c++) out.push({ id: row + (c + 1), r, c, x0: c * PX, y0: r * PY, w: W, d: D, cube: false });
  });
  for (let r = 0; r < 3; r++) out.push({ id: "P" + (r + 1), r, c: 5.4, x0: 196, y0: r * PY - 4, w: 13, d: 24, cube: true });
  return out;
}

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  let stag = value;
  const C = Cam(45, 0.5, 1.3);
  fit(C, [[-16, -16, -3], [228, 150, -3], [228, -16, -3], [-16, 150, -3], [0, 0, 24], [210, -10, 26]], 200, 170);
  const P = proj(C), front = facing(C);
  const shape = (parent, x0, y0, x1, y1, r, b, z0, z1) => put(solid(parent), prism(P, front, ...rings(x0, y0, x1, y1, r, b), z0, z1));

  const g = mk("g", {}, svg);
  // the floor, then the far walls with the entrance cut into the left one
  shape(g, -16, -16, 228, 150, 8, 2, -3, 0);
  shape(g, -16, -16, 228, -12, 1.5, 0.8, 0, 12);
  shape(g, -16, -12, -12, 98, 1.5, 0.8, 0, 12);
  shape(g, -16, 124, -12, 150, 1.5, 0.8, 0, 12);

  // everything stands in paint order: far corner first (smallest x + y)
  const list = desks().map((dk) => ({ ...dk, key: dk.x0 + dk.y0 }));
  const extras = [
    ...[0, 1, 2].map((r) => ({ part: "partition", key: 184 + r * PY + 26, r })),
    { part: "reception", key: 50 + 128 },
  ];
  const items = [...list, ...extras].sort((a, b) => a.key - b.key);

  for (const it of items) {
    if (it.part === "partition") { shape(g, 182, it.r * PY + 24, 226, it.r * PY + 26, 1, 0.5, 0, 22); continue; }
    if (it.part === "reception") { shape(g, 48, 128, 112, 138, 3, 1.2, 0, 13); continue; }
    const grp = mk("g", {}, g);
    // a cubicle's chair sits to its left (farther), a row desk's chair in front of it (nearer)
    const chairFirst = it.cube;
    const chair = { g: null };
    const makeChair = () => { chair.g = mk("g", {}, grp); chair.seat = solid(chair.g); chair.back = solid(chair.g); };
    if (chairFirst) makeChair();
    const lift = mk("g", {}, grp);
    const panel = solid(lift), top = solid(lift);
    const book = BOOKED.has(it.id) ? solid(lift) : null;
    if (!chairFirst) makeChair();
    Object.assign(it, { panel, top, book, chair, lift: tween(0), out: tween(REST_OUT[it.id] ?? (it.id === HOME ? OUT : 0)), drawn: [] });
  }
  const all = items.filter((it) => it.id);

  function draw(dk, z, o) {
    if (dk.drawn[0] === z && dk.drawn[1] === o) return;
    dk.drawn = [z, o];
    const { x0, y0, w, d } = dk;
    // a modesty panel at the desk's back (a cubicle's back is the wall side), so the space under the top stays open
    const pr = dk.cube ? [x0 + w - 2.6, y0 + 1, x0 + w - 0.6, y0 + d - 1] : [x0 + 1, y0 + 0.6, x0 + w - 1, y0 + 2.6];
    put(dk.panel, prism(P, front, ...rings(...pr, 0.9, 0.4), z, TOP + z));
    put(dk.top, prism(P, front, ...rings(x0, y0, x0 + w, y0 + d, 2.5, 1), TOP + z, TOP + SLAB + z));
    if (dk.book) put(dk.book, prism(P, front, ...rings(x0 + w / 2 - 5, y0 + 3, x0 + w / 2 + 4, y0 + d - 3, 1, 0.5), TOP + SLAB + z, TOP + SLAB + 2 + z));
    const S = 9;
    if (dk.cube) {
      const cx = x0 - 5 - o, cy = y0 + d / 2;
      put(dk.chair.seat, prism(P, front, ...rings(cx - S / 2, cy - S / 2, cx + S / 2, cy + S / 2, 2.2, 0.9), 0, 8));
      put(dk.chair.back, prism(P, front, ...rings(cx - S / 2, cy - S / 2, cx - S / 2 + 2, cy + S / 2, 0.9, 0.4), 8, 19));
    } else {
      const cx = x0 + w / 2, cy = y0 + d + 6 + o;
      put(dk.chair.seat, prism(P, front, ...rings(cx - S / 2, cy - S / 2, cx + S / 2, cy + S / 2, 2.2, 0.9), 0, 8));
      put(dk.chair.back, prism(P, front, ...rings(cx - S / 2, cy + S / 2 - 2, cx + S / 2, cy + S / 2, 0.9, 0.4), 8, 19));
    }
  }

  const B = register(stage, (_dt, now) => {
    let moving = false;
    for (const dk of all) {
      draw(dk, tval(dk.lift, now), tval(dk.out, now));
      if (!tdone(dk.lift, now) || !tdone(dk.out, now)) moving = true;
    }
    return moving;
  });
  bag.add(B.unregister);

  /** The desk under the pointer, on the plane of the resting desk tops (they never move); null between desks. */
  function hit([sx, sy]) {
    const [x, y] = unproj(C, sx, sy, TOP + SLAB);
    for (const dk of all) {
      const reach = dk.cube ? [dk.x0 - 14, dk.y0 - 3, dk.x0 + dk.w + 3, dk.y0 + dk.d + 3] : [dk.x0 - 3, dk.y0 - 3, dk.x0 + dk.w + 3, dk.y0 + dk.d + 14];
      if (x > reach[0] && x < reach[2] && y > reach[1] && y < reach[3]) return dk;
    }
    return null;
  }

  let act;
  function setActive(a) {
    if (a === act) return;
    const now = performance.now(), from = a || act || all.find((d) => d.id === HOME);
    act = a;
    for (const dk of all) {
      const delay = (Math.abs(dk.r - from.r) + Math.abs(dk.c - from.c)) * stag;
      const free = !BOOKED.has(dk.id);
      tset(dk.lift, a && dk === a && free ? LIFT : 0, now, delay);
      tset(dk.out, a ? (dk === a && free ? OUT : 0) : REST_OUT[dk.id] ?? (dk.id === HOME ? OUT : 0), now, delay);
      const on = a ? dk === a : dk.id === HOME;
      dk.top.sil.classList.toggle("hi", on);
      dk.chair.seat.sil.classList.toggle("hi", on && free);
      if (dk.book) dk.book.sil.classList.toggle("hi", on);
    }
    read.textContent = a ? `${a.id} · ${BOOKED.has(a.id) ? "booked" : "free"}` : "rest";
    B.wake();
  }
  setActive(null);

  bag.add(pointer(stage, { move: (p) => setActive(hit(p)), leave: () => setActive(null) }));
  bag.add(() => svg.replaceChildren());
  return { set: (v) => { stag = v; }, destroy: bag.dispose };
}

hairline({
  name: "reading-hall",
  means: "A sample reading hall: point at a desk and a free one lifts and its chair slides out; a booked one keeps its book and stays down.",
  rules: [1, 2, 5, 8],
  range: [0, 35, 70],
  tour: [[162, 119], [228, 153], [342, 172], null],
  mount,
});
