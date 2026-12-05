/**
 * Lot: a small car park of twelve bays in two rows, A and B, facing a lane.
 * Each bay is a low pad between painted kerbs with a wheel stop at its head;
 * five are taken by parked cars, each a body with a narrower cabin whose
 * screens slope. The pointer picks a bay: a free one lifts out of the lot,
 * the way the cell does in the mark, and the others settle back, staggered
 * outwards from it; a taken one keeps its car and stays down. At rest, A3 is
 * the bay that is yours, lifted a little. The slider is the stagger.
 *
 * The pattern: discrete items (Riffle's). Tweens, a stagger by grid distance,
 * a hit test on the resting car roofs first, then on the ground.
 */
const {
  Cam, fit, hull, open, poly, prism, proj, facing, ringAt, rings, rrect, run, unproj,
  tdone, tset, tval, tween, disposer, mk, pointer, put, register, solid,
} = HL;

const N = 6, BW = 26, BD = 44, LANE = 34, PAD = 1.4, LIFT = 15, ROOF = 16;
const TAKEN = new Set(["A2", "A5", "B1", "B3", "B6"]), HOME = "A3";

function bays() {
  const out = [];
  ["A", "B"].forEach((row, r) => {
    for (let c = 0; c < N; c++) out.push({ id: row + (c + 1), r, c, x0: c * BW, y0: r * (BD + LANE) });
  });
  return out;
}

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  let stag = value;
  const C = Cam(45, 0.5, 1.42);
  const X1 = N * BW, Y1 = 2 * BD + LANE;
  fit(C, [[-10, -10, -3], [X1 + 10, Y1 + 10, -3], [X1 + 10, -10, -3], [-10, Y1 + 10, -3], [0, 0, LIFT + 2], [X1, Y1, ROOF]], 200, 168);
  const P = proj(C), front = facing(C);
  const shape = (parent, x0, y0, x1, y1, r, b, z0, z1) => put(solid(parent), prism(P, front, ...rings(x0, y0, x1, y1, r, b), z0, z1));

  /** A solid whose top ring is smaller than its foot: the cabin, with sloping screens. */
  function taper(el, foot, top, z0, z1) {
    const inner = rrect(top.x0 + 0.8, top.y0 + 0.8, top.x1 - 0.8, top.y1 - 0.8, 1.6, 4);
    const f = rrect(foot.x0, foot.y0, foot.x1, foot.y1, 2.4, 4), t = rrect(top.x0, top.y0, top.x1, top.y1, 2.2, 4);
    el.sil.setAttribute("d", poly(hull(ringAt(P, f, z0).concat(ringAt(P, t, z1)))));
    el.cr.setAttribute("d", open(ringAt(P, run(inner, front), z1)));
  }

  const g = mk("g", {}, svg);
  // the lot: one low slab, and a kerb island along the far edge
  shape(g, -10, -10, X1 + 10, Y1 + 10, 8, 2, -3, 0);
  shape(g, -10, -10, X1 + 10, -6, 1.5, 0.7, 0, 4);

  const all = bays().sort((a, b) => a.x0 + a.y0 - (b.x0 + b.y0));
  for (const b of all) {
    const grp = mk("g", {}, g);
    // the kerb on the bay's left, the pad, the wheel stop at its head, then the car on it
    shape(grp, b.x0 - 0.6, b.y0 + 2, b.x0 + 0.6, b.y0 + BD - 2, 0.5, 0.25, 0, 0.8);
    const lift = mk("g", {}, grp);
    const pad = solid(lift), stop = solid(lift);
    const car = TAKEN.has(b.id) ? { far: [solid(lift), solid(lift)], body: solid(lift), cabin: solid(lift), near: [solid(lift), solid(lift)] } : null;
    Object.assign(b, { pad, stop, car, lift: tween(b.id === HOME ? LIFT * 0.55 : 0), drawn: NaN });
  }
  // the last kerb of each row
  for (let r = 0; r < 2; r++) shape(g, X1 - 0.6, r * (BD + LANE) + 2, X1 + 0.6, r * (BD + LANE) + BD - 2, 0.5, 0.25, 0, 0.8);

  function draw(b, z) {
    if (b.drawn === z) return;
    b.drawn = z;
    const { x0, y0 } = b, head = b.r === 0 ? y0 + 4 : y0 + BD - 6;
    put(b.pad, prism(P, front, ...rings(x0 + PAD, y0 + PAD, x0 + BW - PAD, y0 + BD - PAD, 3, 1.2), z, z + 1.2));
    put(b.stop, prism(P, front, ...rings(x0 + 6, head, x0 + BW - 6, head + 2, 0.9, 0.4), z + 1.2, z + 3));
    if (!b.car) return;
    // the car, nose to the lane: a body, then a cabin set back from the nose
    const cx0 = x0 + 4, cx1 = x0 + BW - 4, cy0 = y0 + 7, cy1 = y0 + BD - 7, mid = (cy0 + cy1) / 2;
    // four wheels under the body: the far pair before it, the near pair after
    const wheel = (el, wx, wy) => put(el, prism(P, front, ...rings(wx - 1.6, wy - 3.4, wx + 1.6, wy + 3.4, 1.6, 0.6), z + 1.2, z + 6));
    [cy0 + 6, cy1 - 6].forEach((wy, i) => { wheel(b.car.far[i], cx0 + 0.6, wy); wheel(b.car.near[i], cx1 - 0.6, wy); });
    put(b.car.body, prism(P, front, ...rings(cx0, cy0, cx1, cy1, 4, 1.4), z + 3.4, z + 9));
    const back = b.r === 0 ? -1 : 1;
    taper(b.car.cabin, { x0: cx0 + 1.5, y0: mid - 10 + back * 2, x1: cx1 - 1.5, y1: mid + 10 + back * 2 },
      { x0: cx0 + 3, y0: mid - 5 + back * 3, x1: cx1 - 3, y1: mid + 5 + back * 3 }, z + 9, z + ROOF);
  }

  const B = register(stage, (_dt, now) => {
    let moving = false;
    for (const b of all) {
      draw(b, tval(b.lift, now));
      if (!tdone(b.lift, now)) moving = true;
    }
    return moving;
  });
  bag.add(B.unregister);

  /** The bay under the pointer: a parked car's resting roof first, nearest first, then the ground. */
  function hit([sx, sy]) {
    const near = all.slice().reverse();
    for (const b of near) {
      if (!b.car) continue;
      const [x, y] = unproj(C, sx, sy, ROOF);
      if (x > b.x0 + 4 && x < b.x0 + BW - 4 && y > b.y0 + 7 && y < b.y0 + BD - 7) return b;
    }
    const [x, y] = unproj(C, sx, sy, 0);
    return all.find((b) => x > b.x0 && x < b.x0 + BW && y > b.y0 && y < b.y0 + BD) || null;
  }

  let act;
  function setActive(a) {
    if (a === act) return;
    const now = performance.now(), from = a || act || all.find((b) => b.id === HOME);
    act = a;
    for (const b of all) {
      const delay = (Math.abs(b.r - from.r) + Math.abs(b.c - from.c)) * stag;
      const free = !TAKEN.has(b.id);
      tset(b.lift, a ? (b === a && free ? LIFT : 0) : b.id === HOME ? LIFT * 0.55 : 0, now, delay);
      const on = a ? b === a : b.id === HOME;
      b.pad.sil.classList.toggle("hi", on && free);
      if (b.car) b.car.cabin.sil.classList.toggle("hi", on);
    }
    read.textContent = a ? `${a.id} · ${TAKEN.has(a.id) ? "booked" : "free"}` : "rest";
    B.wake();
  }
  setActive(null);

  bag.add(pointer(stage, { move: (p) => setActive(hit(p)), leave: () => setActive(null) }));
  bag.add(() => svg.replaceChildren());
  return { set: (v) => { stag = v; }, destroy: bag.dispose };
}

hairline({
  name: "lot",
  means: "A small car park: point at a bay and a free one lifts out of the lot; a taken one keeps its car and stays down.",
  rules: [1, 2, 5, 8],
  range: [0, 35, 70],
  tour: [[150, 140], [240, 175], [300, 150], null],
  mount,
});
