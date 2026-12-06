/**
 * Hall: a row of four desks in a reading hall, each with a reading lamp and a
 * chair. The pointer picks a desk: its chair slides out and its lamp swings up
 * to the bright stroke, while the other chairs tuck in and their lamps lower,
 * staggered outwards from the desk picked. At rest the hall is lived in: chairs
 * left at odd distances, lamps at odd angles, one lamp lit. The slider is the
 * stagger, in ms.
 *
 * The pattern: discrete items (Riffle's). Tweens, a stagger by grid distance,
 * and a hit test on the desks' resting tops, which never move.
 */
const {
  Cam, circ, fit, lerp, prism, proj, facing, rings, seg, unproj,
  tdone, tset, tval, tween, disposer, mk, pointer, put, register, solid,
} = HL;

const COLS = 4, ROWS = 1, W = 40, D = 22, TOP = 26, SLAB = 3, CP = 52, RP = 0;
const LEG = 3, SEAT = 12, SEAT_Z = 12, BACK_Z = 30, OUT_MAX = 14;
const REST_OUT = [6, 0, 11, 3], REST_LAMP = [0.3, 0.05, 1, 0.45], LIT = 2;
const NAMES = ["desk 1", "desk 2", "desk 3", "desk 4"];

/** A circle footprint centred on (cx, cy): the ring and its crease. */
const disc = (cx, cy, R, b) => [circ(R, 24), circ(R - b, 24)].map((r) => r.map((q) => ({ ...q, u: q.u + cx, v: q.v + cy })));

/** The lamp's elbow and the centre of its shade, for a raise t from 0 (low over the desk) to 1 (swung up). */
function lampPose(x0, y0, t) {
  const bx = x0 + W - 6, by = y0 + 5, bz = TOP + SLAB + 1.5;
  const ex = bx - 2, ez = bz + 17;
  const a = lerp(-0.9, 0.35, t), L = 15;
  return { base: [bx, by, bz], elbow: [ex, by, ez], head: [ex - L * Math.cos(a), by + 3, ez + L * Math.sin(a)] };
}

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  let stag = value;
  const C = Cam(45, 0.5, 1.75);
  const X1 = (COLS - 1) * CP + W, Y1 = (ROWS - 1) * RP + D + SEAT + 6 + OUT_MAX;
  fit(C, [[-12, -12, -3], [X1 + 12, Y1 + 12, -3], [X1 + 12, -12, -3], [-12, Y1 + 12, -3], [X1 - 6, 4, 52], [X1, Y1, BACK_Z]], 200, 166);
  const P = proj(C), front = facing(C);
  const shape = (parent, [ring, inner], z0, z1) => put(solid(parent), prism(P, front, ring, inner, z0, z1));

  const g = mk("g", {}, svg);
  // the hall's floor: one low slab under every desk
  shape(g, rings(-12, -12, X1 + 12, Y1 + 12, 10, 2), -3, 0);

  const desks = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const i = r * COLS + c, x0 = c * CP, y0 = r * RP, grp = mk("g", {}, g);
    // the desk: two side panels under an overhanging top
    shape(grp, rings(x0 + 2, y0 + 2, x0 + 2 + LEG, y0 + D - 2, 1, 0.6), 0, TOP);
    shape(grp, rings(x0 + W - 2 - LEG, y0 + 2, x0 + W - 2, y0 + D - 2, 1, 0.6), 0, TOP);
    shape(grp, rings(x0, y0, x0 + W, y0 + D, 3, 1.4), TOP, TOP + SLAB);
    // the lamp: a round foot, two arms, a shade
    const lp = lampPose(x0, y0, 0);
    shape(grp, disc(lp.base[0], lp.base[1], 3.4, 0.8), TOP + SLAB, TOP + SLAB + 1.5);
    const arm = mk("path", { class: "nf" }, grp), shade = solid(grp);
    // the chair: a round foot, a post, a seat, a back
    const chair = mk("g", {}, grp);
    const foot = solid(chair), post = solid(chair), seat = solid(chair), back = solid(chair);
    desks.push({ i, r, c, x0, y0, arm, shade, foot, post, seat, back, out: tween(REST_OUT[i]), lamp: tween(REST_LAMP[i]), drawn: [] });
  }

  function draw(dk, out, t) {
    if (dk.drawn[0] === out && dk.drawn[1] === t) return;
    dk.drawn = [out, t];
    const { x0, y0 } = dk, lp = lampPose(x0, y0, t);
    dk.arm.setAttribute("d", seg(P(...lp.base), P(...lp.elbow)) + seg(P(...lp.elbow), P(...lp.head)));
    const [hx, hy, hz] = lp.head;
    put(dk.shade, prism(P, front, ...rings(hx - 5.5, hy - 4, hx + 5.5, hy + 4, 3.5, 1), hz - 3, hz + 2));
    const cx = x0 + W / 2, sy = y0 + D + 2 + out, cy = sy + SEAT / 2;
    put(dk.foot, prism(P, front, ...disc(cx, cy, 6, 1), 0, 1.2));
    put(dk.post, prism(P, front, ...disc(cx, cy, 1.4, 0.5), 1.2, SEAT_Z));
    put(dk.seat, prism(P, front, ...rings(cx - SEAT / 2, sy, cx + SEAT / 2, sy + SEAT, 3, 1.1), SEAT_Z, SEAT_Z + 2.5));
    put(dk.back, prism(P, front, ...rings(cx - SEAT / 2 + 1, sy + SEAT - 2.4, cx + SEAT / 2 - 1, sy + SEAT, 1.1, 0.5), SEAT_Z + 2.5, BACK_Z));
  }

  const B = register(stage, (_dt, now) => {
    let moving = false;
    for (const dk of desks) {
      draw(dk, tval(dk.out, now), tval(dk.lamp, now));
      if (!tdone(dk.out, now) || !tdone(dk.lamp, now)) moving = true;
    }
    return moving;
  });
  bag.add(B.unregister);

  /** The desk under the pointer, read on the plane of the desks' resting tops (they never move); -1 between them. */
  function hit([sx, sy]) {
    const [x, y] = unproj(C, sx, sy, TOP + SLAB);
    for (const dk of desks) if (x > dk.x0 - 6 && x < dk.x0 + W + 6 && y > dk.y0 - 6 && y < dk.y0 + D + SEAT + 10) return dk.i;
    return -1;
  }

  let act = -2;
  function setActive(a) {
    if (a === act) return;
    const now = performance.now(), from = a >= 0 ? a : act;
    act = a;
    const fc = from % COLS;
    for (const dk of desks) {
      const delay = from >= 0 ? Math.abs(dk.c - fc) * stag : 0;
      tset(dk.out, a < 0 ? REST_OUT[dk.i] : dk.i === a ? OUT_MAX : 0, now, delay);
      tset(dk.lamp, a < 0 ? REST_LAMP[dk.i] : dk.i === a ? 1 : 0, now, delay);
      dk.shade.sil.classList.toggle("hi", a < 0 ? dk.i === LIT : dk.i === a);
      dk.seat.sil.classList.toggle("hi", dk.i === a);
    }
    read.textContent = a < 0 ? "rest" : NAMES[a];
    B.wake();
  }
  setActive(-1);

  bag.add(pointer(stage, { move: (p) => setActive(hit(p)), leave: () => setActive(-1) }));
  bag.add(() => svg.replaceChildren());
  return { set: (v) => { stag = v; }, destroy: bag.dispose };
}

hairline({
  name: "hall",
  means: "A row of desks in a reading hall: pick one and its chair slides out and its lamp swings up, while the rest tuck in.",
  rules: [1, 2, 5, 8],
  range: [0, 45, 90],
  tour: [[124, 60], [252, 124], [316, 156], null],
  mount,
});
