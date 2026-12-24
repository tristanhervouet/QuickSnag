import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { loadSettings } from "./api";
import { t } from "./i18n";

type Phase = { phase: "setup" | "count" | "rec"; n: number };

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/**
 * Mesures arrondies au pixel physique, comme dans prepare.rs : à 125 ou 150 %, des tailles CSS simples
 * donneraient des traits d'épaisseurs différentes selon le côté.
 */
function sizes(dpr: number, [w, h]: number[]) {
  const px = (v: number) => Math.round(v * dpr);
  const [margin, line, puck] = [px(12), px(3), px(52)];
  const dot = line + 2 * px(5);
  const out = { margin, line, puck, handle: 2 * margin - line, dot, ring: px(2) };
  // Le centième évite qu'un trait de 5 pixels, calculé à 4,999, soit arrondi à 4.
  const vars = Object.fromEntries(Object.entries(out).map(([k, v]) => [`--${k}`, `${(v + 0.01) / dpr}px`]));
  return { ...vars, width: w / dpr, height: h / dpr } as React.CSSProperties;
}

/** Cadre autour de la zone : ajustable pendant la préparation, puis compte à rebours, puis simple contour. */
export default function RecFrame() {
  const [st, setSt] = useState<Phase>({ phase: "rec", n: 0 });
  const [size, setSize] = useState([0, 0]);
  const [dpr, setDpr] = useState(devicePixelRatio);

  useEffect(() => {
    loadSettings();
    const un = listen<Phase>("frame-phase", (e) => {
      if (e.payload.phase === "setup") loadSettings().then(() => setSt((s) => ({ ...s })));
      setSt(e.payload);
    });
    const unSize = listen<number[]>("frame-size", (e) => setSize(e.payload));
    // L'échelle change quand le cadre passe d'un écran à l'autre.
    const onResize = () => setDpr(devicePixelRatio);
    addEventListener("resize", onResize);
    return () => {
      removeEventListener("resize", onResize);
      un.then((f) => f());
      unSize.then((f) => f());
    };
  }, []);

  if (st.phase !== "setup") {
    return (
      <div className="rec-frame" style={sizes(dpr, size)}>
        {st.phase === "count" && (
          <div className="rec-count" key={st.n}>
            <svg viewBox="0 0 100 100">
              <circle cx="50" cy="50" r="46" />
              <text x="50" y="51" textAnchor="middle" dominantBaseline="central">
                {st.n}
              </text>
            </svg>
          </div>
        )}
      </div>
    );
  }

  const drag = (handle: string) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    invoke("rec_frame_drag", { handle });
  };
  return (
    <div className="rec-setup" style={sizes(dpr, size)} title={t("rec_move")} onPointerDown={drag("move")}>
      <div className="edge" />
      {HANDLES.map((h) => (
        <div key={h} className={`handle ${h}`} title={t("rec_resize")} onPointerDown={drag(h)} />
      ))}
      <svg className="puck" viewBox="0 0 52 52">
        <circle cx="26" cy="26" r="25" />
        <path d="M26 15v22M15 26h22M22.5 18.5l3.5-3.5 3.5 3.5M22.5 33.5l3.5 3.5 3.5-3.5M18.5 22.5l-3.5 3.5 3.5 3.5M33.5 22.5l3.5 3.5-3.5 3.5" />
      </svg>
    </div>
  );
}
