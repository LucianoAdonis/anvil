// The procedural 3D PC (issue #18): boxes from `buildParts`, metal and powder-coat materials,
// orbit controls, a hover label, and a soft glow on parts the advisor points at. Loaded lazily
// (three.js is a large chunk) and only when WebGL works; PcView shows a diagram otherwise.
import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { PMREMGenerator } from "three";
import type { PartKind, PcPart } from "./pcParts";
import { rich, t } from "../../lib/i18n";

interface Look {
  color: string;
  metalness: number;
  roughness: number;
  opacity?: number;
}

/** The app's palette, read from the CSS tokens (styles.css), so the PC sits on the same warm
 *  graphite and paper as everything else, in both themes. Metals stay neutral greys. */
export interface Palette {
  ground: string;
  shell: string;
  board: string;
  dim: string;
  part: string;
  ink: string;
  bad: string;
}

function token(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export function readPalette(dark: boolean): Palette {
  return {
    ground: token("--sunken", dark ? "#181a1d" : "#ededea"),
    shell: token("--surface-2", dark ? "#24262a" : "#f7f6f3"),
    board: token("--rail", "#151619"),
    dim: token("--text-3", "#6c6a65"),
    part: token("--text-2", "#4f4e4a"),
    ink: token("--text", dark ? "#e6e3dd" : "#141518"),
    bad: token("--bad", "#c22f22"),
  };
}

function look(kind: PartKind, c: Palette): Look {
  switch (kind) {
    case "case": return { color: c.shell, metalness: 0.1, roughness: 0.8 };
    case "board": return { color: c.board, metalness: 0.2, roughness: 0.7 };
    case "cpu": return { color: "#bebbb5", metalness: 1, roughness: 0.4 };
    case "soc": return { color: "#cac7c1", metalness: 1, roughness: 0.35 };
    case "ram": return { color: "#8e8b85", metalness: 0.9, roughness: 0.45 };
    case "ram_empty": return { color: c.dim, metalness: 0, roughness: 1, opacity: 0.18 };
    case "gpu": return { color: "#aba8a2", metalness: 1, roughness: 0.38 };
    case "m2": return { color: c.part, metalness: 0.6, roughness: 0.5 };
    case "sata": return { color: c.dim, metalness: 0.7, roughness: 0.5 };
    case "psu": return { color: c.shell, metalness: 0.3, roughness: 0.6 };
  }
}

/** Soft studio reflections, so metal reads as metal instead of black (no HDRI file to ship). */
function Studio() {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [gl, scene]);
  return null;
}

/** Orbit controls for an on-demand canvas: a frame is drawn only while the view moves (dragging,
 *  then the damping settling), not 60 times a second on the GPU the models run on. */
function Controls() {
  const { camera, gl, invalidate } = useThree();
  const ref = useRef<OrbitControls | null>(null);
  useEffect(() => {
    const c = new OrbitControls(camera, gl.domElement);
    c.enableDamping = true;
    c.minDistance = camera.position.length() * 0.4;
    c.maxDistance = camera.position.length() * 2.2;
    c.target.set(0, 0, 0);
    const onChange = () => invalidate();
    c.addEventListener("change", onChange);
    ref.current = c;
    return () => {
      c.removeEventListener("change", onChange);
      c.dispose();
      ref.current = null;
    };
  }, [camera, gl, invalidate]);
  // While damping settles, update() reports a change and asks for the next frame.
  useFrame(() => {
    if (ref.current?.update()) invalidate();
  });
  return null;
}

function Part({ part, palette, hovered, onHover }: { part: PcPart; palette: Palette; hovered: boolean; onHover: (id: string | null) => void }) {
  const l = look(part.kind, palette);
  const interactive = part.kind !== "case" && part.kind !== "board";
  // A steady glow on flagged parts (no animation: the canvas draws only on demand).
  const glow = hovered ? 0.15 : part.flagged ? 0.16 : 0;
  return (
    <mesh
      position={part.position}
      onPointerOver={interactive ? (e) => { e.stopPropagation(); onHover(part.id); } : undefined}
      onPointerOut={interactive ? () => onHover(null) : undefined}
    >
      <boxGeometry args={part.size} />
      <meshStandardMaterial
        color={l.color}
        metalness={l.metalness}
        roughness={l.roughness}
        transparent={l.opacity != null}
        opacity={l.opacity ?? 1}
        // A flagged part glows in the problem colour; hover lifts a part in ink, never a blue glow.
        emissive={part.flagged ? palette.bad : palette.ink}
        emissiveIntensity={glow}
      />
    </mesh>
  );
}

export default function PcView3D({ parts, dark }: { parts: PcPart[]; dark: boolean }) {
  const [hover, setHover] = useState<string | null>(null);
  const hovered = useMemo(() => parts.find((p) => p.id === hover) ?? null, [parts, hover]);
  // Frame the model: a Mac's logic board is far smaller than an ATX case.
  const extent = useMemo(() => Math.max(10, ...parts.map((p) => Math.max(Math.abs(p.position[0]) + p.size[0] / 2, Math.abs(p.position[1]) + p.size[1] / 2))), [parts]);
  const palette = useMemo(() => readPalette(dark), [dark]);
  const camera = useMemo(() => ({ position: [extent * 1.65, extent * 0.95, extent * 2.7] as [number, number, number], fov: 40 }), [extent]);
  return (
    <div className="pc-view-3d" role="img" aria-label={t("3D view of this PC")}>
      <Canvas camera={camera} dpr={[1, 2]} frameloop="demand">
        <color attach="background" args={[palette.ground]} />
        <Studio />
        <hemisphereLight args={["#ffffff", palette.ground, 0.5]} />
        <directionalLight position={[30, 40, 50]} intensity={1.2} />
        <directionalLight position={[-40, 10, -20]} intensity={0.4} />
        {parts.map((p) => <Part key={p.id} part={p} palette={palette} hovered={hover === p.id} onHover={setHover} />)}
        <Controls />
      </Canvas>
      <div className="pc-view-label small" aria-live="polite" style={{ position: "absolute", left: 12, bottom: 10, pointerEvents: "none" }}>
        {hovered ? (
          <span>{hovered.detail ? hovered.flagged ? rich("{label}: {detail} (see the advisor)", { label: <strong>{hovered.label}</strong>, detail: hovered.detail }) : null : hovered.flagged ? rich("{label} (see the advisor)", { label: <strong>{hovered.label}</strong> }) : <strong>{hovered.label}</strong>}</span>
        ) : (
          <span className="subtle">{t("Drag to turn, scroll to zoom, point at a part for details.")}</span>
        )}
      </div>
    </div>
  );
}
