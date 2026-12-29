import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/window";
import { loadSettings } from "./api";
import { t } from "./i18n";
import { Icon } from "./icons";

const MIN = 40; // plus petit côté, en pixels physiques

/** Capture épinglée : glisser pour déplacer, molette pour la taille, Ctrl + molette pour l'opacité. */
export default function Pin() {
  const win = getCurrentWindow();
  const id = new URLSearchParams(window.location.search).get("pin") ?? "";
  const [src, setSrc] = useState("");
  const [opacity, setOpacity] = useState(100);
  const [, setReady] = useState(false);
  /** Taille de la fenêtre en pixels CSS. La page ne la connaît qu'arrondie : à 125 ou 150 %, les bords
      droit et bas tombaient un pixel hors de la fenêtre. */
  const [box, setBox] = useState<React.CSSProperties>({});
  const fit = (s: { width: number; height: number }) => setBox({ width: s.width / devicePixelRatio, height: s.height / devicePixelRatio });
  /** Taille réelle de l'image affichée. */
  const natural = useRef({ w: 0, h: 0 });
  const busy = useRef(false);

  /** Change la taille en gardant fixe le point (fx, fy), entre 0 et 1, de la fenêtre. */
  const resize = async (w: number, h: number, fx: number, fy: number) => {
    const [pos, size] = await Promise.all([win.outerPosition(), win.innerSize()]);
    await win.setSize(new PhysicalSize(Math.round(w), Math.round(h)));
    await win.setPosition(new PhysicalPosition(Math.round(pos.x + (size.width - w) * fx), Math.round(pos.y + (size.height - h) * fy)));
  };

  // L'image est relue quand la capture est annotée. Supprimée de l'historique, elle reste affichée.
  const load = () => {
    const url = `http://snap.localhost/final/${id}?t=${Date.now()}`;
    const img = new Image();
    img.onload = async () => {
      const old = natural.current;
      natural.current = { w: img.naturalWidth, h: img.naturalHeight };
      setSrc(url);
      if (old.w && (old.w !== img.naturalWidth || old.h !== img.naturalHeight)) {
        const k = (await win.innerSize()).width / old.w;
        await resize(img.naturalWidth * k, img.naturalHeight * k, 0, 0);
      }
    };
    img.src = url;
  };

  useEffect(() => {
    loadSettings().then(() => setReady(true));
    load();
    const refit = () => win.innerSize().then(fit);
    refit();
    window.addEventListener("resize", refit);
    const uns = [
      win.onResized((e) => fit(e.payload)),
      listen("history-changed", load),
      listen("settings-changed", () => loadSettings().then(() => setReady((r) => !r))),
      win.listen<string>("pin-action", (e) => {
        if (e.payload === "pin-real") resize(natural.current.w, natural.current.h, 0.5, 0.5);
        else if (e.payload.startsWith("pin-opacity-")) setOpacity(Number(e.payload.slice(12)));
      }),
    ];
    const key = (e: KeyboardEvent) => e.key === "Escape" && win.close();
    window.addEventListener("keydown", key);
    return () => {
      uns.forEach((u) => u.then((f) => f()));
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", refit);
    };
  }, []);

  const onWheel = async (e: React.WheelEvent) => {
    const up = e.deltaY < 0;
    if (e.ctrlKey) return setOpacity((o) => Math.max(20, Math.min(100, o + (up ? 10 : -10))));
    const { w, h } = natural.current;
    if (busy.current || !w) return;
    busy.current = true;
    const [fx, fy] = [e.clientX / window.innerWidth, e.clientY / window.innerHeight];
    try {
      const size = await win.innerSize();
      const low = Math.min(1, MIN / Math.min(w, h));
      const k = Math.max(low, Math.min(5, (size.width / w) * (up ? 1.1 : 1 / 1.1)));
      await resize(w * k, h * k, fx, fy);
    } finally {
      busy.current = false;
    }
  };

  return (
    <div
      className="pin"
      style={{ ...box, opacity: opacity / 100 }}
      onMouseDown={(e) => e.button === 0 && e.detail === 1 && win.startDragging()}
      onDoubleClick={() => win.close()}
      onWheel={onWheel}
      onContextMenu={(e) => {
        e.preventDefault();
        invoke("pin_menu", { opacity });
      }}
    >
      {src && <img src={src} alt="" draggable={false} onLoad={() => win.show()} />}
      <button title={t("close")} aria-label={t("close")} onMouseDown={(e) => e.stopPropagation()} onClick={() => win.close()}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}
