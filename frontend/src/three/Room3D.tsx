/**
 * React Three Fiber view of a layout document (the same document the 2D designer edits).
 *
 * * One InstancedMesh per part kind (seat desks, chairs, walls…), so a 500-seat hall is ~10 draw calls.
 * * `frameloop="demand"`: nothing renders unless the camera moves or data changes.
 * * Cameras: perspective (orbit), isometric (orthographic, fixed 45° azimuth), top (orthographic plan).
 * * Seat picking: click a seat (desk or chair) → `onSeatClick(seatId)`; hover shows its number.
 */
import { Html, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { Canvas, useThree, type ThreeEvent } from "@react-three/fiber";
import { Box, Eye, EyeOff, Grid2x2, Maximize2, Minimize2, Mountain, RotateCcw } from "lucide-react";
import * as React from "react";
import * as THREE from "three";
import { Button } from "@/components/ui/button";
import type { LayoutDocument } from "@/editor/types";
import { cn } from "@/utils/cn";
import { buildScene, groupParts, HEIGHTS, seatColor, STATUS_COLORS, type Part, type PartKind, type SeatInfo, type SeatStatus } from "./scene";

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
}

const MATERIAL: Record<Exclude<PartKind, "seat_desk" | "seat_chair">, { color: string; opacity?: number }> = {
  desk: { color: "#c8a27a" },
  chair: { color: "#64748b" },
  table: { color: "#d4b48c" },
  round_table: { color: "#d4b48c" },
  cabinet: { color: "#a8a29e" },
  wall: { color: "#e2e8f0" },
  partition: { color: "#94a3b8", opacity: 0.85 },
  door: { color: "#d97706" },
  window: { color: "#7dd3fc", opacity: 0.45 },
};

const tmpMatrix = new THREE.Matrix4();
const tmpQuat = new THREE.Quaternion();
const tmpPos = new THREE.Vector3();
const tmpScale = new THREE.Vector3();
const tmpEuler = new THREE.Euler();
const tmpColor = new THREE.Color();

function shade(hex: string, factor: number): string {
  return `#${tmpColor.set(hex).multiplyScalar(factor).getHexString()}`;
}

function InstancedParts({
  parts,
  color,
  colors,
  opacity = 1,
  round = false,
  heightScale = 1,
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
      <meshStandardMaterial color={colors ? "#ffffff" : color} transparent={opacity < 1} opacity={opacity} roughness={0.8} />
    </instancedMesh>
  );
}

function Cameras({ mode, width, depth, resetKey }: { mode: CameraMode; width: number; depth: number; resetKey: number }) {
  const size = useThree((s) => s.size);
  const cx = width / 2;
  const cz = depth / 2;
  const span = Math.max(width, depth, 2);
  const target: [number, number, number] = [cx, 0, cz];
  const fitZoom = Math.min(size.width / (span * 1.25), size.height / (span * 1.05));
  const key = `${mode}-${resetKey}`;
  if (mode === "top") {
    return (
      <>
        <OrthographicCamera key={key} makeDefault position={[cx, 50, cz]} up={[0, 0, -1]} zoom={Math.min(size.width / (width * 1.15), size.height / (depth * 1.15))} near={0.1} far={200} onUpdate={(c) => c.lookAt(cx, 0, cz)} />
        <OrbitControls key={`c-${key}`} target={target} enableRotate={false} screenSpacePanning makeDefault />
      </>
    );
  }
  if (mode === "isometric") {
    const d = span * 2;
    return (
      <>
        <OrthographicCamera key={key} makeDefault position={[cx + d, d * 0.82, cz + d]} zoom={fitZoom * 0.8} near={0.1} far={500} onUpdate={(c) => c.lookAt(cx, 0, cz)} />
        <OrbitControls key={`c-${key}`} target={target} enableRotate={false} screenSpacePanning makeDefault />
      </>
    );
  }
  return (
    <>
      <PerspectiveCamera key={key} makeDefault fov={45} position={[cx + span * 0.35, span * 0.85, cz + span * 1.05]} near={0.05} far={500} />
      <OrbitControls key={`c-${key}`} target={target} maxPolarAngle={Math.PI / 2.05} minDistance={1} maxDistance={span * 4} makeDefault />
    </>
  );
}

function SceneContents({
  doc,
  roomHeight,
  categoryColors,
  seatStatus,
  selectedIds,
  onSeatClick,
  lowWalls,
  hovered,
  setHovered,
}: Required<Pick<Room3DProps, "doc">> & Omit<Room3DProps, "doc" | "initialView" | "className" | "showLegend"> & {
  lowWalls: boolean;
  hovered: string | null;
  setHovered: (id: string | null) => void;
}) {
  const scene = React.useMemo(() => buildScene(doc, roomHeight), [doc, roomHeight]);
  const groups = React.useMemo(() => groupParts(scene.parts), [scene]);
  const seatsById = React.useMemo(() => new Map(scene.seats.map((s) => [s.id, s])), [scene]);

  const seatColors = React.useCallback(
    (parts: Part[], factor = 1) =>
      parts.map((p) => {
        const seat = seatsById.get(p.seatId ?? "") as SeatInfo;
        const c = seatColor(seat, { status: seatStatus, categoryColors, highlighted: selectedIds });
        return factor === 1 ? c : shade(c, factor);
      }),
    [seatsById, seatStatus, categoryColors, selectedIds],
  );
  const desks = groups.get("seat_desk") ?? [];
  const chairs = groups.get("seat_chair") ?? [];
  const deskColors = React.useMemo(() => seatColors(desks), [desks, seatColors]);
  const chairColors = React.useMemo(() => seatColors(chairs, 0.65), [chairs, seatColors]);
  const hoveredSeat = hovered ? seatsById.get(hovered) : undefined;
  const wallScale = lowWalls ? Math.min(1, 1.1 / scene.room.height) : 1;
  const pick = onSeatClick ? (id: string) => onSeatClick(id) : undefined;

  return (
    <>
      <ambientLight intensity={0.65} />
      <directionalLight position={[scene.room.width * 0.3, 12, scene.room.depth * 0.2]} intensity={1.1} />
      <hemisphereLight args={["#ffffff", "#cbd5e1", 0.35]} />
      {/* floor */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[scene.room.width / 2, 0, scene.room.depth / 2]} onPointerMove={() => setHovered(null)}>
        <planeGeometry args={[scene.room.width, scene.room.depth]} />
        <meshStandardMaterial color="#f8fafc" roughness={1} />
      </mesh>
      <gridHelper args={[Math.max(scene.room.width, scene.room.depth), Math.round(Math.max(scene.room.width, scene.room.depth)), "#e2e8f0", "#eef2f7"]} position={[scene.room.width / 2, 0.001, scene.room.depth / 2]} />
      <InstancedParts parts={desks} colors={deskColors} onPick={pick} onHover={setHovered} />
      <InstancedParts parts={chairs} colors={chairColors} onPick={pick} onHover={setHovered} />
      {(Object.keys(MATERIAL) as (keyof typeof MATERIAL)[]).map((kind) => (
        <InstancedParts
          key={kind}
          parts={groups.get(kind) ?? []}
          color={MATERIAL[kind].color}
          opacity={MATERIAL[kind].opacity}
          round={kind === "round_table"}
          heightScale={kind === "wall" ? wallScale : 1}
        />
      ))}
      {scene.labels.map((l) => (
        <Html key={l.id} position={l.position} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
          <div className="whitespace-nowrap rounded bg-white/80 px-1 text-[10px] text-slate-600">{l.text}</div>
        </Html>
      ))}
      {hoveredSeat ? (
        <Html position={[hoveredSeat.centre[0], HEIGHTS.desk + 0.35, hoveredSeat.centre[2]]} center zIndexRange={[20, 10]} style={{ pointerEvents: "none" }}>
          <div className="whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow" data-testid="seat-tooltip">
            Seat {hoveredSeat.seatNumber}
            {seatStatus?.[hoveredSeat.id] ? <span className="ml-1 text-slate-300">· {seatStatus[hoveredSeat.id]}</span> : null}
          </div>
        </Html>
      ) : null}
    </>
  );
}

const LEGEND: SeatStatus[] = ["available", "selected", "held", "occupied", "unavailable"];

export function Room3D({ doc, roomHeight = HEIGHTS.wall, categoryColors, seatStatus, selectedIds, onSeatClick, initialView = "perspective", className, showLegend }: Room3DProps) {
  const container = React.useRef<HTMLDivElement>(null);
  const [mode, setMode] = React.useState<CameraMode>(initialView);
  const [lowWalls, setLowWalls] = React.useState(initialView === "perspective");
  const [resetKey, setResetKey] = React.useState(0);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [hovered, setHovered] = React.useState<string | null>(null);

  React.useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === container.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void container.current?.requestFullscreen?.();
  };

  const width = doc.room.width / 100;
  const depth = doc.room.height / 100;
  const views: { mode: CameraMode; label: string; icon: typeof Box }[] = [
    { mode: "perspective", label: "Perspective", icon: Mountain },
    { mode: "isometric", label: "Isometric", icon: Box },
    { mode: "top", label: "Top", icon: Grid2x2 },
  ];

  return (
    <div ref={container} className={cn("relative h-full min-h-[320px] w-full overflow-hidden rounded-md bg-gradient-to-b from-slate-100 to-slate-200", className)} data-testid="room-3d">
      <Canvas frameloop="demand" dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true }} style={{ cursor: hovered && onSeatClick ? "pointer" : "grab" }}>
        <Cameras mode={mode} width={width} depth={depth} resetKey={resetKey} />
        <SceneContents
          doc={doc}
          roomHeight={roomHeight}
          categoryColors={categoryColors}
          seatStatus={seatStatus}
          selectedIds={selectedIds}
          onSeatClick={onSeatClick}
          lowWalls={lowWalls && mode !== "top"}
          hovered={hovered}
          setHovered={setHovered}
        />
      </Canvas>
      <div className="absolute left-2 top-2 flex flex-wrap gap-1 rounded-md bg-white/90 p-1 shadow-sm">
        {views.map((v) => (
          <Button key={v.mode} size="sm" variant={mode === v.mode ? "default" : "ghost"} className="h-7" onClick={() => setMode(v.mode)} aria-pressed={mode === v.mode}>
            <v.icon /> {v.label}
          </Button>
        ))}
      </div>
      <div className="absolute right-2 top-2 flex gap-1 rounded-md bg-white/90 p-1 shadow-sm">
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setLowWalls((v) => !v)} title={lowWalls ? "Show full-height walls" : "Cut walls away"} aria-label={lowWalls ? "Show full-height walls" : "Cut walls away"}>
          {lowWalls ? <Eye /> : <EyeOff />}
        </Button>
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setResetKey((k) => k + 1)} title="Reset camera" aria-label="Reset camera"><RotateCcw /></Button>
        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={toggleFullscreen} title={fullscreen ? "Exit full screen" : "Full screen"} aria-label={fullscreen ? "Exit full screen" : "Full screen"}>
          {fullscreen ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </div>
      {showLegend ? (
        <div className="absolute bottom-2 left-2 flex flex-wrap gap-2 rounded-md bg-white/90 px-2 py-1 text-[11px] shadow-sm">
          {LEGEND.map((s) => (
            <span key={s} className="flex items-center gap-1 capitalize">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: STATUS_COLORS[s] }} />
              {s}
            </span>
          ))}
        </div>
      ) : null}
      <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-white/70 px-1.5 text-[10px] text-slate-500">
        Drag to {mode === "perspective" ? "orbit" : "pan"} · scroll to zoom
      </div>
    </div>
  );
}

export default Room3D;
