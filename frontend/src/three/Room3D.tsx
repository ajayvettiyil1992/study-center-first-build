/**
 * React Three Fiber view of a layout document (the same document the 2D designer edits).
 *
 * * One InstancedMesh per part kind (desk tops, desk legs, chair cushions, backs, walls…), so a 500-seat
 *   hall is still a couple of dozen draw calls.
 * * `frameloop="demand"`: nothing renders unless the camera moves or data changes.
 * * Cameras: perspective (orbit), isometric (orthographic, fixed 45° azimuth), top (orthographic plan),
 *   each framed on the furniture rather than the whole room.
 * * Seat picking: click any part of a seat (desk or chair) → `onSeatClick(seatId)`; hover shows its number.
 * * Seat colours come from the app's own seat colours (`--seat-*`), so the 3D view and the 2D plan agree.
 */
import { Html, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { Box, Eye, EyeOff, Grid2x2, Maximize2, Minimize2, Mountain, RotateCcw } from "lucide-react";
import * as React from "react";
import * as THREE from "three";
import { Button } from "@/components/ui/button";
import type { LayoutDocument } from "@/editor/types";
import { cn } from "@/utils/cn";
import { buildScene, focusOf, groupParts, HEIGHTS, seatColor, STATUS_COLORS, type BuiltScene, type Part, type PartKind, type SeatInfo, type SeatStatus } from "./scene";

export type CameraMode = "perspective" | "isometric" | "top";

export interface Room3DProps {
  doc: LayoutDocument;
  /** Ceiling height in metres (walls are drawn this tall unless cut away). */
  roomHeight?: number;
  categoryColors?: Record<string, string>;
  seatStatus?: Record<string, SeatStatus>;
  selectedIds?: Set<string>;
  onSeatClick?: (seatId: string) => void;
  initialView?: CameraMode;
  className?: string;
  /** Shown in the corner legend when seat statuses are supplied. */
  showLegend?: boolean;
  /** Camera/walls buttons and the drag hint (off for small preview cards: they keep a full-screen button,
   *  and get every control while full screen). */
  controls?: boolean;
}

type Furniture = Exclude<PartKind, `seat_${string}` | `cabin_${string}` | `bay_${string}` | `car_${string}` | `bike_${string}`>;
const MATERIAL: Record<Furniture, { color: string; opacity?: number }> = {
  desk: { color: "#d9c4a5" },
  chair: { color: "#5b6170" },
  table: { color: "#dcc8aa" },
  round_table: { color: "#dcc8aa" },
  cabinet: { color: "#c9c5bd" },
  wall: { color: "#e9e6df" },
  partition: { color: "#c3c8d0", opacity: 0.55 },
  door: { color: "#b98a5a" },
  window: { color: "#9fd3ea", opacity: 0.45 },
  lane: { color: "#80858d" },
  pillar: { color: "#cfcdc6" },
};
/** A car park's paint and the cars in it: quiet paints, so the bays' colours still lead. */
const PAINT = "#f7f6f2";
const WHEEL_STOP = "#d9b23a";
const CAR_PAINTS = ["#d5d8dd", "#3a4150", "#7d8a9c", "#9b4b3f", "#ecebe6", "#55606e"];
const GLASS = "#28303b";
/** A bay shows its vehicle while it is taken. */
const PARKED: ReadonlySet<SeatStatus> = new Set<SeatStatus>(["occupied", "held", "mine"]);
const hashOf = (id: string) => { let h = 0; for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0; return Math.abs(h); };
/** The seat's frame (desk legs, chair post and base): one quiet colour whatever the seat's status. */
const FRAME = "#4a4f5a";
const DESK_TOP = "#f6f4ef";
/** Cabin panels: a light screen colour, so the seat inside still reads from above. */
const CABIN_PANEL = "#d5d9e0";

const STATUS_LABEL: Record<SeatStatus, string> = {
  available: "free", selected: "your pick", held: "being booked", occupied: "booked", unavailable: "unavailable", mine: "yours",
};

const tmpMatrix = new THREE.Matrix4();
const tmpQuat = new THREE.Quaternion();
const tmpPos = new THREE.Vector3();
const tmpScale = new THREE.Vector3();
const tmpEuler = new THREE.Euler();
const tmpColor = new THREE.Color();
const tmpMix = new THREE.Color();

function shade(hex: string, factor: number): string {
  return `#${tmpColor.set(hex).multiplyScalar(factor).getHexString()}`;
}
/** `hex` taken `amount` of the way towards `to`. */
function mix(hex: string, to: string, amount: number): string {
  return `#${tmpColor.set(hex).lerp(tmpMix.set(to), amount).getHexString()}`;
}

/** The seat colours the 2D plan uses, read from the page's CSS (`--seat-*` hold "h s% l%"). */
function readPalette(): Record<SeatStatus, string> {
  if (typeof window === "undefined") return STATUS_COLORS;
  const css = getComputedStyle(document.documentElement);
  const read = (name: string, fallback: string) => {
    const v = css.getPropertyValue(name).trim();
    if (!v) return fallback;
    try {
      return `#${tmpColor.setStyle(`hsl(${v.split(/\s+/).join(", ")})`).getHexString()}`;
    } catch {
      return fallback;
    }
  };
  return {
    available: read("--seat-available", STATUS_COLORS.available),
    selected: read("--seat-selected", STATUS_COLORS.selected),
    held: read("--seat-held", STATUS_COLORS.held),
    occupied: mix(read("--seat-occupied", STATUS_COLORS.occupied), "#ffffff", 0.25),
    unavailable: "#c4c9d1",
    mine: read("--seat-reserved", STATUS_COLORS.mine),
  };
}

function InstancedParts({
  parts,
  color,
  colors,
  opacity = 1,
  round = false,
  heightScale = 1,
  roughness = 0.75,
  shadows = true,
  onPick,
  onHover,
}: {
  parts: Part[];
  color?: string;
  colors?: string[];
  opacity?: number;
  round?: boolean;
  /** Scales heights (used for "cut-away" walls). */
  heightScale?: number;
  roughness?: number;
  shadows?: boolean;
  onPick?: (seatId: string, e: ThreeEvent<MouseEvent>) => void;
  onHover?: (seatId: string | null) => void;
}) {
  const ref = React.useRef<THREE.InstancedMesh>(null);
  const invalidate = useThree((s) => s.invalidate);

  React.useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    parts.forEach((p, i) => {
      const h = p.size[1] * heightScale;
      const baseY = p.position[1] - p.size[1] / 2;
      tmpPos.set(p.position[0], baseY + h / 2, p.position[2]);
      tmpEuler.set(0, p.rotationY, 0);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.set(p.size[0], h, p.size[2]);
      tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
      mesh.setMatrixAt(i, tmpMatrix);
      if (colors) mesh.setColorAt(i, tmpColor.set(colors[i] ?? "#64748b"));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [parts, colors, heightScale, invalidate]);

  if (!parts.length) return null;
  const seatIdAt = (e: ThreeEvent<PointerEvent | MouseEvent>) =>
    e.instanceId !== undefined ? parts[e.instanceId]?.seatId : undefined;

  return (
    <instancedMesh
      // A new count needs a new buffer, so remount when it changes.
      key={parts.length}
      ref={ref}
      args={[undefined, undefined, parts.length]}
      castShadow={shadows}
      receiveShadow={shadows}
      onClick={onPick ? (e) => {
        const id = seatIdAt(e);
        // Ignore clicks that were really orbit drags.
        if (id && e.delta < 6) {
          e.stopPropagation();
          onPick(id, e);
        }
      } : undefined}
      onPointerMove={onHover ? (e) => {
        e.stopPropagation();
        onHover(seatIdAt(e) ?? null);
      } : undefined}
      onPointerOut={onHover ? () => onHover(null) : undefined}
    >
      {round ? <cylinderGeometry args={[0.5, 0.5, 1, 32]} /> : <boxGeometry args={[1, 1, 1]} />}
      <meshStandardMaterial color={colors ? "#ffffff" : color} transparent={opacity < 1} opacity={opacity} roughness={roughness} />
    </instancedMesh>
  );
}

type Focus = ReturnType<typeof focusOf>;

function Cameras({ mode, focus, resetKey }: { mode: CameraMode; focus: Focus; resetKey: number }) {
  const size = useThree((s) => s.size);
  const { cx, cz, width, depth } = focus;
  const span = Math.max(width, depth, 2);
  const target: [number, number, number] = [cx, 0, cz];
  const key = `${mode}-${resetKey}`;
  if (mode === "top") {
    return (
      <>
        <OrthographicCamera key={key} makeDefault position={[cx, 50, cz]} up={[0, 0, -1]} zoom={Math.min(size.width / (width * 1.1), size.height / (depth * 1.1))} near={0.1} far={200} onUpdate={(c) => c.lookAt(cx, 0, cz)} />
        <OrbitControls key={`c-${key}`} target={target} enableRotate={false} screenSpacePanning makeDefault />
      </>
    );
  }
  if (mode === "isometric") {
    const d = span * 2;
    // the footprint seen at 45° is about (width + depth) / √2 across
    const across = (width + depth) / Math.SQRT2;
    return (
      <>
        <OrthographicCamera key={key} makeDefault position={[cx + d, d * 0.82, cz + d]} zoom={Math.min(size.width / (across * 0.92), size.height / (across * 0.62))} near={0.1} far={500} onUpdate={(c) => c.lookAt(cx, 0, cz)} />
        <OrbitControls key={`c-${key}`} target={target} enableRotate={false} screenSpacePanning makeDefault />
      </>
    );
  }
  // A three-quarter view from the front right, pulled back just far enough that the framed area fits the
  // canvas across and down, whatever its shape
  const fov = 38;
  const aspect = size.width / Math.max(1, size.height);
  const v = Math.tan((fov * Math.PI) / 360);
  const h = v * aspect;
  const dir = new THREE.Vector3(0.5, 0.78, 0.95).normalize();
  // the footprint as seen from this side is about its diagonal across, and flattened by the elevation down
  const across = Math.hypot(width, depth) * 0.92;
  const down = across * dir.y * 0.75 + 1.2;
  const dist = Math.max((across / 2) / h, (down / 2) / v) * 0.78;
  // aimed at desk height rather than the floor, so the furniture sits in the middle of the frame
  const aim: [number, number, number] = [cx, HEIGHTS.desk, cz];
  const eye: [number, number, number] = [cx + dir.x * dist, aim[1] + dir.y * dist, cz + dir.z * dist];
  return (
    <>
      <PerspectiveCamera key={key} makeDefault fov={fov} position={eye} near={0.05} far={500} onUpdate={(c) => c.lookAt(...aim)} />
      <OrbitControls key={`c-${key}`} target={aim} maxPolarAngle={Math.PI / 2.1} minDistance={1} maxDistance={dist * 3} makeDefault enableDamping={false} />
    </>
  );
}

/** A key light that casts soft shadows over the framed area, aimed at its centre. */
function KeyLight({ focus }: { focus: Focus }) {
  const ref = React.useRef<THREE.DirectionalLight>(null);
  const span = Math.max(focus.width, focus.depth, 2);
  React.useLayoutEffect(() => {
    const light = ref.current;
    if (!light) return;
    light.target.position.set(focus.cx, 0, focus.cz);
    light.target.updateMatrixWorld();
    const cam = light.shadow.camera;
    cam.left = cam.bottom = -span;
    cam.right = cam.top = span;
    cam.near = 0.5;
    cam.far = span * 6;
    cam.updateProjectionMatrix();
  }, [focus, span]);
  return (
    <directionalLight
      ref={ref}
      position={[focus.cx - span * 0.6, span * 1.6 + 3, focus.cz + span * 0.4]}
      intensity={1.6}
      castShadow
      shadow-mapSize={[2048, 2048]}
      shadow-bias={-0.0004}
      shadow-normalBias={0.02}
    />
  );
}

function SceneContents({
  scene,
  focus,
  categoryColors,
  seatStatus,
  selectedIds,
  onSeatClick,
  lowWalls,
  hovered,
  setHovered,
}: Pick<Room3DProps, "categoryColors" | "seatStatus" | "selectedIds" | "onSeatClick"> & {
  scene: BuiltScene;
  focus: Focus;
  lowWalls: boolean;
  hovered: string | null;
  setHovered: (id: string | null) => void;
}) {
  const groups = React.useMemo(() => groupParts(scene.parts), [scene]);
  const seatsById = React.useMemo(() => new Map(scene.seats.map((s) => [s.id, s])), [scene]);
  const palette = React.useMemo(readPalette, []);

  const colorOf = React.useCallback(
    (seatId: string | undefined) => seatColor(seatsById.get(seatId ?? "") as SeatInfo, { status: seatStatus, categoryColors, highlighted: selectedIds, palette }),
    [seatsById, seatStatus, categoryColors, selectedIds, palette],
  );
  const isPicked = React.useCallback(
    (seatId: string | undefined) => !!seatId && (selectedIds?.has(seatId) || seatStatus?.[seatId] === "selected"),
    [selectedIds, seatStatus],
  );
  const parts = (k: PartKind) => groups.get(k) ?? [];
  const tops = parts("seat_desk");
  const cushions = parts("seat_chair");
  const backs = parts("seat_back");
  // The chair carries the seat's colour; the desk top a light wash of it, solid when the seat is picked
  const topColors = React.useMemo(() => tops.map((p) => (isPicked(p.seatId) ? colorOf(p.seatId) : mix(colorOf(p.seatId), DESK_TOP, 0.72))), [tops, colorOf, isPicked]);
  const cushionColors = React.useMemo(() => cushions.map((p) => colorOf(p.seatId)), [cushions, colorOf]);
  const backColors = React.useMemo(() => backs.map((p) => shade(colorOf(p.seatId), 0.86)), [backs, colorOf]);

  // Bays: the pad carries a wash of the bay's colour (solid when picked); a taken bay has its vehicle in it
  const pads = parts("bay_pad");
  const padColors = React.useMemo(() => pads.map((p) => (isPicked(p.seatId) ? colorOf(p.seatId) : mix(colorOf(p.seatId), "#9ea2a9", 0.3))), [pads, colorOf, isPicked]);
  const parked = React.useCallback((k: PartKind) => (groups.get(k) ?? []).filter((p) => !!p.seatId && !!seatStatus && PARKED.has(seatStatus[p.seatId]) && !isPicked(p.seatId)), [groups, seatStatus, isPicked]);
  const cars = React.useMemo(() => parked("car_body"), [parked]);
  const cabins = React.useMemo(() => parked("car_cabin"), [parked]);
  const bikes = React.useMemo(() => parked("bike_body"), [parked]);
  const bars = React.useMemo(() => parked("bike_bar"), [parked]);
  const carColors = React.useMemo(() => cars.map((p) => CAR_PAINTS[hashOf(p.objectId) % CAR_PAINTS.length]), [cars]);

  const hoveredSeat = hovered ? seatsById.get(hovered) : undefined;
  const picked = scene.seats.filter((s) => isPicked(s.id));
  // Cut away, everything standing taller than a desk drops to about hip height, so the seats show over it
  const cut = (h: number) => (lowWalls ? Math.min(1, 1.1 / h) : 1);
  const scaleOf: Partial<Record<Furniture, number>> = { wall: cut(scene.room.height), partition: cut(HEIGHTS.partition), door: cut(HEIGHTS.door), pillar: cut(scene.room.height) };
  const pick = onSeatClick ? (id: string) => onSeatClick(id) : undefined;
  // Laid flat by the mesh's −90° turn about X, so a shape point (x, −z) lands on the floor at (x, z).
  const floorShape = React.useMemo(() => {
    const o = scene.room.outline;
    if (!o?.length) return null;
    const s = new THREE.Shape();
    o.forEach(([x, z], i) => (i ? s.lineTo(x, -z) : s.moveTo(x, -z)));
    s.closePath();
    return s;
  }, [scene.room.outline]);
  const seatProps = { onPick: pick, onHover: setHovered };

  return (
    <>
      <ambientLight intensity={0.55} />
      <hemisphereLight args={["#ffffff", "#d9d5cc", 0.55]} />
      <KeyLight focus={focus} />
      {/* floor: the room's own shape, or its rectangle */}
      {floorShape ? (
        <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow onPointerMove={() => setHovered(null)}>
          <shapeGeometry args={[floorShape]} />
          <meshStandardMaterial color={scene.parking ? "#c9c9c4" : "#f2f0eb"} roughness={1} side={THREE.DoubleSide} />
        </mesh>
      ) : (
        <>
          <mesh rotation={[-Math.PI / 2, 0, 0]} position={[scene.room.width / 2, 0, scene.room.depth / 2]} receiveShadow onPointerMove={() => setHovered(null)}>
            <planeGeometry args={[scene.room.width, scene.room.depth]} />
            <meshStandardMaterial color={scene.parking ? "#c9c9c4" : "#f2f0eb"} roughness={1} />
          </mesh>
          <gridHelper args={[Math.max(scene.room.width, scene.room.depth), Math.round(Math.max(scene.room.width, scene.room.depth)), "#e4e1da", "#e9e7e1"]} position={[scene.room.width / 2, 0.002, scene.room.depth / 2]} />
        </>
      )}

      <InstancedParts parts={tops} colors={topColors} roughness={0.5} {...seatProps} />
      <InstancedParts parts={parts("seat_leg")} color={FRAME} {...seatProps} />
      <InstancedParts parts={parts("seat_base")} color={FRAME} round {...seatProps} />
      <InstancedParts parts={parts("seat_post")} color={FRAME} {...seatProps} />
      <InstancedParts parts={cushions} colors={cushionColors} roughness={0.85} {...seatProps} />
      <InstancedParts parts={backs} colors={backColors} roughness={0.85} {...seatProps} />
      <InstancedParts parts={parts("cabin_panel")} color={CABIN_PANEL} roughness={0.7} heightScale={cut(1.5)} {...seatProps} />
      <InstancedParts parts={parts("cabin_door")} color={MATERIAL.door.color} heightScale={cut(1.5)} {...seatProps} />

      <InstancedParts parts={pads} colors={padColors} roughness={0.9} {...seatProps} />
      <InstancedParts parts={parts("bay_line")} color={PAINT} roughness={0.9} {...seatProps} />
      <InstancedParts parts={parts("bay_stop")} color={WHEEL_STOP} {...seatProps} />
      <InstancedParts parts={cars} colors={carColors} roughness={0.35} {...seatProps} />
      <InstancedParts parts={cabins} color={GLASS} roughness={0.2} {...seatProps} />
      <InstancedParts parts={bikes} color="#2f3542" roughness={0.5} {...seatProps} />
      <InstancedParts parts={bars} color="#9aa0a8" {...seatProps} />

      {(Object.keys(MATERIAL) as Furniture[]).map((kind) => (
        <InstancedParts
          key={kind}
          // windows sit above the cut, so they go with it
          parts={lowWalls && kind === "window" ? [] : parts(kind)}
          color={MATERIAL[kind].color}
          opacity={MATERIAL[kind].opacity}
          round={kind === "round_table"}
          heightScale={scaleOf[kind] ?? 1}
          // full-height walls would throw the whole room into shade
          shadows={kind !== "wall" && kind !== "window"}
        />
      ))}
      {scene.labels.map((l) => (
        <Html key={l.id} position={l.position} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
          <div className="whitespace-nowrap rounded bg-white/80 px-1 text-[10px] text-slate-600">{l.text}</div>
        </Html>
      ))}
      {/* the seats you picked carry their number above them */}
      {picked.map((s) => (
        <Html key={`pick-${s.id}`} position={[s.centre[0], s.centre[1] + 0.55, s.centre[2]]} center zIndexRange={[15, 10]} style={{ pointerEvents: "none" }}>
          <div className="whitespace-nowrap rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground shadow-tier1">{s.seatNumber}</div>
        </Html>
      ))}
      {hoveredSeat ? (
        <Html position={[hoveredSeat.centre[0], hoveredSeat.centre[1] + 0.55, hoveredSeat.centre[2]]} center zIndexRange={[20, 15]} style={{ pointerEvents: "none" }}>
          <div className="whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow" data-testid="seat-tooltip">
            {hoveredSeat.vehicle ? "Bay" : "Seat"} {hoveredSeat.seatNumber}
            {seatStatus?.[hoveredSeat.id] ? <span className="ml-1 text-slate-300">· {STATUS_LABEL[seatStatus[hoveredSeat.id]]}</span> : null}
          </div>
        </Html>
      ) : null}
    </>
  );
}

const LEGEND: SeatStatus[] = ["available", "selected", "held", "occupied", "unavailable"];

export function Room3D({ doc, roomHeight = HEIGHTS.wall, categoryColors, seatStatus, selectedIds, onSeatClick, initialView = "perspective", className, showLegend, controls = true }: Room3DProps) {
  const container = React.useRef<HTMLDivElement>(null);
  const [mode, setMode] = React.useState<CameraMode>(initialView);
  const [lowWalls, setLowWalls] = React.useState(initialView === "perspective");
  const [resetKey, setResetKey] = React.useState(0);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [hovered, setHovered] = React.useState<string | null>(null);
  const scene = React.useMemo(() => buildScene(doc, roomHeight), [doc, roomHeight]);
  const focus = React.useMemo(() => focusOf(scene), [scene]);
  const palette = React.useMemo(readPalette, []);

  React.useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const showControls = controls || fullscreen;
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void container.current?.requestFullscreen?.();
  };

  const views: { mode: CameraMode; label: string; icon: typeof Box }[] = [
    { mode: "perspective", label: "Perspective", icon: Mountain },
    { mode: "isometric", label: "Isometric", icon: Box },
    { mode: "top", label: "Top", icon: Grid2x2 },
  ];
  const bar = "absolute flex gap-1 rounded-full border border-black/[0.05] bg-card/90 p-1 shadow-tier1 backdrop-blur";

  return (
    <div ref={container} className={cn("relative h-full min-h-[320px] w-full overflow-hidden rounded-2xl bg-gradient-to-b from-[#f5f4f0] to-[#e8e6e0]", className)} data-testid="room-3d">
      <Canvas frameloop="demand" shadows="soft" flat dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} style={{ cursor: hovered && onSeatClick ? "pointer" : "grab" }}>
        <Cameras mode={mode} focus={focus} resetKey={resetKey} />
        <SceneContents
          scene={scene}
          focus={focus}
          categoryColors={categoryColors}
          seatStatus={seatStatus}
          selectedIds={selectedIds}
          onSeatClick={onSeatClick}
          lowWalls={lowWalls && mode !== "top"}
          hovered={hovered}
          setHovered={setHovered}
        />
      </Canvas>
      {showControls ? (
        <>
      <div className={cn(bar, "left-3 top-3 flex-wrap")}>
        {views.map((v) => (
          <Button key={v.mode} size="sm" variant={mode === v.mode ? "default" : "ghost"} className="h-7 rounded-full px-3" onClick={() => setMode(v.mode)} aria-pressed={mode === v.mode}>
            <v.icon /> {v.label}
          </Button>
        ))}
      </div>
      <div className={cn(bar, "right-3 top-3")}>
        <Button size="icon" variant="ghost" className="h-7 w-7 rounded-full" onClick={() => setLowWalls((v) => !v)} title={lowWalls ? "Show full-height walls" : "Cut walls away"} aria-label={lowWalls ? "Show full-height walls" : "Cut walls away"}>
          {lowWalls ? <Eye /> : <EyeOff />}
        </Button>
        <Button size="icon" variant="ghost" className="h-7 w-7 rounded-full" onClick={() => setResetKey((k) => k + 1)} title="Reset camera" aria-label="Reset camera"><RotateCcw /></Button>
        <Button size="icon" variant="ghost" className="h-7 w-7 rounded-full" onClick={toggleFullscreen} title={fullscreen ? "Exit full screen" : "Full screen"} aria-label={fullscreen ? "Exit full screen" : "Full screen"}>
          {fullscreen ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </div>
        </>
      ) : null}
      {!showControls ? (
        <Button size="icon" variant="secondary" className="absolute right-3 top-3 h-8 w-8 rounded-full bg-card/90 shadow-tier1 backdrop-blur" onClick={toggleFullscreen} title="Full screen" aria-label="Full screen">
          <Maximize2 />
        </Button>
      ) : null}
      {showLegend || (fullscreen && !controls && seatStatus) ? (
        <div className="absolute bottom-3 left-3 flex flex-wrap gap-2 rounded-full bg-card/90 px-3 py-1 text-[11px] shadow-tier1">
          {LEGEND.map((s) => (
            <span key={s} className="flex items-center gap-1 capitalize">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: palette[s] }} />
              {s}
            </span>
          ))}
        </div>
      ) : null}
      {showControls ? (
        <div className="pointer-events-none absolute bottom-3 right-3 rounded-full bg-card/70 px-2 py-0.5 text-[10px] text-muted-foreground">
          Drag to {mode === "perspective" ? "turn" : "pan"} · scroll to zoom
        </div>
      ) : null}
    </div>
  );
}

export default Room3D;
