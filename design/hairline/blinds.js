/**
 * Blinds: an afternoon window of four panes, each with a venetian blind of
 * eleven slats between a head rail and a deep sill. The pointer is put on the
 * window's plane, which never moves, and the slats near it tilt open, the
 * farther the less, each on its own spring. At rest the blinds are drawn but
 * for a diagonal band of open slats, where the low sun would come through; one
 * slat in that band is bright. The slider is the radius, in slats.
 *
 * The pattern: a continuous field (Terrain's), stood upright: springs, a
 * falloff by distance, a hit test on a fixed plane.
 */
const {
  Cam, clamp, facing, fit, hull, lerp, open, poly, prism, proj, rad, rings, spring, stepS,
  mk, pointer, put, register, disposer, solid,
} = HL;

const PANES = 4, N = 11, PW = 26, POST = 3, GAP = 7.2, SD = 7.4, SHUT = 76, OPEN = 6;
const W = PANES * PW + (PANES + 1) * POST, H = N * GAP + 4;

/** The share of the opening at u radii from the pointer: 1 → .31 at 42% → 0 beyond. */
const falloff = (u) => (u <= 0 ? 1 : u <= 0.417 ? 1 - (u / 0.417) * 0.6875 : u <= 1 ? 0.3125 * (1 - (u - 0.417) / 0.583) : 0);

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  const C = Cam(45, 0.5, 1.85);
  fit(C, [[-2, -5, -4], [W + 2, 12, -4], [W + 2, -5, H + 5], [-2, -5, H + 5], [W + 2, 12, 0]], 200, 166);
  const P = proj(C), front = facing(C);
  let R = value * GAP, over = null, hit = null;
  const box = (parent, x0, y0, x1, y1, r, b, z0, z1) => put(solid(parent), prism(P, front, ...rings(x0, y0, x1, y1, r, b), z0, z1));

  const g = mk("g", {}, svg), slats = [];
  // the head rail, behind and above everything
  box(g, -2, -4, W + 2, 4, 2, 1, H, H + 5);
  for (let p = 0; p <= PANES; p++) {
    const px = p * (PW + POST);
    // the post at the pane's left, then the pane's slats, top to bottom, so a lower slat covers the one above
    box(g, px, -3.5, px + POST, 3.5, 1, 0.5, 0, H);
    if (p === PANES) break;
    const x0 = px + POST + 0.8, x1 = px + POST + PW - 0.8;
    for (let k = N - 1; k >= 0; k--) {
      const z = 3 + k * GAP, cx = (x0 + x1) / 2;
      const u = (cx / W) - 0.15, v = z / H;
      const a0 = lerp(SHUT, 14, Math.exp(-((u + v - 0.95) ** 2) / 0.06));
      slats.push({ p, k, x0, x1, z, cx, a0, el: solid(g), sp: spring(a0, { eps: 0.2 }), drawn: NaN });
    }
  }
  // the sill: deep, so the window sits in a wall
  box(g, -4, -5, W + 4, 12, 2.5, 1.2, -4, 0);

  const lit0 = slats.reduce((a, b) => (b.a0 < a.a0 ? b : a));
  let lit = null, want = lit0;

  /** A slat tilted a degrees from flat about its long middle: a thin plate, and its front edge as the crease. */
  function drawSlat(t) {
    const a = t.sp.x;
    if (a === t.drawn) return;
    t.drawn = a;
    const c = Math.cos(rad(a)), s = Math.sin(rad(a));
    const r = 1.2;
    const pt = (x, v, k) => P(x, v * c - k * s, t.z + v * s + k * c);
    const edge = (k) => [pt(t.x0 + r, -SD / 2, k), pt(t.x1 - r, -SD / 2, k), pt(t.x1, -SD / 2 + r, k), pt(t.x1, SD / 2 - r, k), pt(t.x1 - r, SD / 2, k), pt(t.x0 + r, SD / 2, k), pt(t.x0, SD / 2 - r, k), pt(t.x0, -SD / 2 + r, k)];
    t.el.sil.setAttribute("d", poly(hull(edge(0).concat(edge(0.7)))));
    t.el.cr.setAttribute("d", open([pt(t.x0 + r, SD / 2 - 0.6, 0.7), pt(t.x1 - r, SD / 2 - 0.6, 0.7)]));
  }
  function drawLit() {
    if (want === lit) return;
    if (lit) lit.el.sil.classList.remove("hi");
    lit = want;
    lit.el.sil.classList.add("hi");
  }

  const B = register(stage, (dt) => {
    let m = false;
    for (const t of slats) { if (stepS(t.sp, dt)) m = true; drawSlat(t); }
    drawLit();
    return m;
  });
  bag.add(B.unregister);

  // The window's plane, y = 0, solved once: screen = o + x·ex + z·ez.
  const o = P(0, 0, 0), ex = P(1, 0, 0), ez = P(0, 0, 1);
  const X = [ex[0] - o[0], ex[1] - o[1]], Z = [ez[0] - o[0], ez[1] - o[1]], det = X[0] * Z[1] - X[1] * Z[0];
  const onWindow = (sx, sy) => {
    const dx = sx - o[0], dy = sy - o[1];
    return [(dx * Z[1] - dy * Z[0]) / det, (X[0] * dy - X[1] * dx) / det];
  };

  function retarget() {
    for (const t of slats) {
      if (!over) { t.sp.t = t.a0; continue; }
      const d = Math.hypot(t.cx - over[0], t.z - over[1]);
      t.sp.t = clamp(lerp(SHUT, OPEN, falloff(d / R)), OPEN, SHUT);
    }
    want = hit || lit0;
    read.textContent = hit ? `pane ${hit.p + 1} · slat ${hit.k + 1}` : "rest";
    B.wake();
  }

  bag.add(pointer(stage, {
    move: (q) => {
      const [x, z] = onWindow(q[0], q[1]);
      if (x >= 0 && x <= W && z >= 0 && z <= H) {
        over = [x, z];
        const k = clamp(Math.round((z - 3) / GAP), 0, N - 1);
        const p = clamp(Math.floor(x / (PW + POST)), 0, PANES - 1);
        hit = slats.find((t) => t.p === p && t.k === k);
      } else { over = null; hit = null; }
      retarget();
    },
    leave: () => { over = null; hit = null; retarget(); },
  }));
  bag.add(() => svg.replaceChildren());

  return {
    set: (v) => { R = v * GAP; if (over) retarget(); },
    destroy: bag.dispose,
  };
}

hairline({
  name: "blinds",
  means: "An afternoon window of venetian blinds: the slats near the pointer tilt open to let the light in, the farther the less.",
  rules: [1, 3, 5, 9],
  range: [2, 3.5, 5.5],
  tour: [[150, 150], [230, 190], [260, 120], null],
  mount,
});
