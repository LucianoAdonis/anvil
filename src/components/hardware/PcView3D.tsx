// The procedural 3D PC (issue #18): boxes from `buildParts`, metal and powder-coat materials,
// orbit controls, a hover label, and a soft glow on parts the advisor points at. Loaded lazily
// (three.js is a large chunk) and only when WebGL works; PcView shows a diagram otherwise.
import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { PMREMGenerator } from "three";
import type { PartKind, PcPart } from "./pcParts";

interface Look {
  color: string;
  metalness: number;
  roughness: number;
  opacity?: number;
}

function look(kind: PartKind, dark: boolean): Look {
  switch (kind) {
    case "case": return { color: dark ? "#1b1f26" : "#eef0f3", metalness: 0.1, roughness: 0.8 };
    case "board": return { color: dark ? "#20262e" : "#2b3138", metalness: 0.2, roughness: 0.7 };
    case "cpu": return { color: "#b9bec6", metalness: 1, roughness: 0.4 };
    case "soc": return { color: "#c9ccd1", metalness: 1, roughness: 0.35 };
    case "ram": return { color: "#8a9099", metalness: 0.9, roughness: 0.45 };
    case "ram_empty": return { color: "#7d8fa3", metalness: 0, roughness: 1, opacity: 0.18 };
    case "gpu": return { color: "#a7adb5", metalness: 1, roughness: 0.38 };
    case "m2": return { color: "#3a4048", metalness: 0.6, roughness: 0.5 };
    case "sata": return { color: "#5a6068", metalness: 0.7, roughness: 0.5 };
    case "psu": return { color: dark ? "#2a2f36" : "#d9dce1", metalness: 0.3, roughness: 0.6 };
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

function Part({ part, dark, hovered, onHover }: { part: PcPart; dark: boolean; hovered: boolean; onHover: (id: string | null) => void }) {
  const l = look(part.kind, dark);
  const interactive = part.kind !== "case" && part.kind !== "board";
  // A steady glow on flagged parts (no animation: the canvas draws only on demand).
  const glow = hovered ? 0.3 : part.flagged ? 0.16 : 0;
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
        emissive={part.flagged ? "#f5a524" : "#5b8def"}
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
  const camera = useMemo(() => ({ position: [extent * 1.65, extent * 0.95, extent * 2.7] as [number, number, number], fov: 40 }), [extent]);
  return (
    <div className="pc-view-3d" style={{ position: "relative", height: 380, borderRadius: 12, overflow: "hidden" }}>
      <Canvas camera={camera} dpr={[1, 2]} frameloop="demand" aria-label="3D view of this PC">
        <color attach="background" args={[dark ? "#0f1216" : "#f6f7f9"]} />
        <Studio />
        <hemisphereLight args={["#ffffff", dark ? "#1a1d22" : "#c7ccd3", 0.5]} />
        <directionalLight position={[30, 40, 50]} intensity={1.2} />
        <directionalLight position={[-40, 10, -20]} intensity={0.4} />
        {parts.map((p) => <Part key={p.id} part={p} dark={dark} hovered={hover === p.id} onHover={setHover} />)}
        <Controls />
      </Canvas>
      <div className="pc-view-label small" aria-live="polite" style={{ position: "absolute", left: 12, bottom: 10, pointerEvents: "none" }}>
        {hovered ? (
          <span><strong>{hovered.label}</strong>{hovered.detail ? `: ${hovered.detail}` : ""}{hovered.flagged ? " (see the advisor)" : ""}</span>
        ) : (
          <span className="subtle">Drag to turn, scroll to zoom, point at a part for details.</span>
        )}
      </div>
    </div>
  );
}
