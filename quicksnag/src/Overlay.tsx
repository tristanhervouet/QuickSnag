import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { loadSettings, type Rect } from "./api";
import { t } from "./i18n";
import { Icon } from "./icons";
import { fits, REC_SIZES } from "./recSizes";

/** `last` : zone du dernier enregistrement, si elle est toujours à l'écran. */
type Start = { mode: string; vs: Rect; mon: Rect; last: { rect: Rect; exact: boolean } | null };
type Pt = { x: number; y: number };

const LOUPE_SRC = 22; // pixels physiques montrés dans la loupe

/** Plein écran figé : sélection d'une zone, d'une fenêtre ou d'un élément, puis choix du type. */
export default function Overlay() {
  const [start, setStart] = useState<Start | null>(null);
  const [src, setSrc] = useState("");
  const [chain, setChain] = useState<Rect[]>([]);
  const [level, setLevel] = useState(0);
  const [mouse, setMouse] = useState<Pt | null>(null);
  const [drag, setDrag] = useState<{ a: Pt; b: Pt } | null>(null);
  const [chosen, setChosen] = useState<Rect | null>(null);
  /** GIF et vidéo : « Zone personnalisée » choisie dans la barre, on peut tracer. */
  const [custom, setCustom] = useState(false);
  const [outSize, setOutSize] = useState<[number, number] | null>(null);
  const img = useRef<HTMLImageElement>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const down = useRef<Pt | null>(null);
  const busy = useRef(false);
  const pendingHit = useRef<Pt | null>(null);

  useEffect(() => {
    const uns = [
      // La fenêtre s'affiche aussitôt (transparente, sur l'écran réel) ; l'écran figé arrive ensuite.
      listen<Start>("overlay-start", (e) => {
        reset();
        setSrc("");
        setStart(e.payload);
        loadSettings();
      }),
      listen<number>("overlay-frame", (e) => setSrc(`http://snap.localhost/frame?t=${e.payload}`)),
      listen("overlay-end", () => {
        reset();
        setStart(null);
        setSrc("");
      }),
    ];
    return () => uns.forEach((u) => u.then((f) => f()));
  }, []);

  const reset = () => {
    setChain([]);
    setLevel(0);
    setDrag(null);
    setChosen(null);
    setMouse(null);
    setOutSize(null);
    setCustom(false);
    down.current = null;
  };

  // Pour un GIF ou une vidéo, on choisit d'abord entre une zone à tracer et une taille prédéfinie.
  const recording = start?.mode === "video" || start?.mode === "gif";
  const choosing = recording && !custom;

  // Échelle pixels physiques / pixels CSS.
  const sx = start ? start.vs.w / window.innerWidth : 1;
  const sy = start ? start.vs.h / window.innerHeight : 1;
  const toPhys = (p: Pt): Pt => ({ x: Math.round(start!.vs.x + p.x * sx), y: Math.round(start!.vs.y + p.y * sy) });
  const toCss = (r: Rect) => ({
    left: (r.x - start!.vs.x) / sx,
    top: (r.y - start!.vs.y) / sy,
    width: r.w / sx,
    height: r.h / sy,
  });

  const hit = (p: Pt) => {
    if (busy.current) {
      pendingHit.current = p;
      return;
    }
    busy.current = true;
    const ph = toPhys(p);
    invoke<Rect[]>("hit_test", { x: ph.x, y: ph.y })
      .then((c) => {
        setChain(c);
        setLevel(Math.max(0, c.length - 1));
      })
      .finally(() => {
        busy.current = false;
        const next = pendingHit.current;
        pendingHit.current = null;
        if (next) hit(next);
      });
  };

  const dragRect = (): Rect | null => {
    if (!drag || !start) return null;
    const a = toPhys(drag.a);
    const b = toPhys(drag.b);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
  };

  const hover = chain[Math.min(level, chain.length - 1)] ?? null;
  const current = chosen ?? dragRect() ?? hover;

  useEffect(() => {
    if (!current) return setOutSize(null);
    let alive = true;
    invoke<[number, number]>("output_size", { w: current.w, h: current.h }).then((s) => alive && setOutSize(s));
    return () => {
      alive = false;
    };
  }, [current?.w, current?.h]);

  // La page est vidée et repeinte avant que la fenêtre soit masquée : à la prochaine ouverture,
  // Windows ne remontre pas un instant l'écran figé précédent.
  const finish = (action: string, rect: Rect | null, exact = false) => {
    reset();
    setStart(null);
    setSrc("");
    requestAnimationFrame(() => requestAnimationFrame(() => invoke("finish_selection", { rect, action, exact })));
  };

  const pick = (rect: Rect) => {
    const mode = start?.mode ?? "ask";
    if (mode === "ask") setChosen(rect);
    else finish(mode, rect);
  };

  // Loupe.
  useEffect(() => {
    const c = loupe.current;
    const im = img.current;
    if (!c || !im || !mouse || !start || chosen) return;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    const p = { x: mouse.x * sx, y: mouse.y * sy };
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(im, p.x - LOUPE_SRC / 2, p.y - LOUPE_SRC / 2, LOUPE_SRC, LOUPE_SRC, 0, 0, c.width, c.height);
    const cell = c.width / LOUPE_SRC;
    ctx.strokeStyle = "rgba(25,194,173,.9)";
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.floor(c.width / 2 - cell / 2) + 0.5, Math.floor(c.height / 2 - cell / 2) + 0.5, cell, cell);
  }, [mouse, chosen]);

  useEffect(() => {
    if (!start) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (chosen) {
          setChosen(null);
          setDrag(null);
        } else if (custom) reset();
        else finish("cancel", null);
        return;
      }
      if (chosen) {
        const map: Record<string, string> = { i: "image", g: "gif", v: "video", s: "scroll", t: "text", p: "pin", enter: "image" };
        const a = map[e.key.toLowerCase()];
        if (a) finish(a, chosen);
      } else if (e.key === "Enter" && choosing) {
        if (start.last && !(e.target as HTMLElement).closest("button")) again();
      } else if (e.key === "Enter" && hover) pick(hover);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  /** Reprend le cadre du dernier enregistrement, au même endroit et sur le même écran. */
  const again = () => start?.last && finish(start.mode, start.last.rect, start.last.exact);

  if (!start) return null;

  const onDown = (e: React.MouseEvent) => {
    if (e.button === 2) return finish("cancel", null);
    if (e.button !== 0 || choosing) return;
    if (chosen) {
      setChosen(null);
    }
    down.current = { x: e.clientX, y: e.clientY };
  };
  const onMove = (e: React.MouseEvent) => {
    if (choosing) return;
    const p = { x: e.clientX, y: e.clientY };
    setMouse(p);
    if (chosen) return;
    if (down.current) {
      const d = Math.abs(p.x - down.current.x) + Math.abs(p.y - down.current.y);
      if (drag || d > 4) setDrag({ a: down.current, b: p });
    } else if (!recording) hit(p);
  };
  const onUp = (e: React.MouseEvent) => {
    if (e.button !== 0 || !down.current) return;
    down.current = null;
    const r = dragRect();
    setDrag(null);
    if (r && r.w > 3 && r.h > 3) pick(r);
    else if (hover) pick(hover);
  };
  const onWheel = (e: React.WheelEvent) => {
    if (chosen || drag) return;
    setLevel((l) => Math.max(0, Math.min(chain.length - 1, l + (e.deltaY > 0 ? 1 : -1))));
  };

  const mon = start.mon;
  const last = start.last;
  /** Cadre à la taille voulue au milieu de l'écran ; il reste déplaçable ensuite. La même taille que
   * la dernière fois reprend sa place, pour enchaîner des séquences identiques. */
  const preset = (w: number, h: number, exact: boolean) =>
    exact && last?.exact && last.rect.w === w && last.rect.h === h
      ? again()
      : finish(start.mode, { x: mon.x + Math.round((mon.w - w) / 2), y: mon.y + Math.round((mon.h - h) / 2), w, h }, exact);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  // Aide en haut de l'écran où se trouve la souris : au milieu de l'ensemble des écrans, elle tombait à
  // cheval sur deux d'entre eux.
  const monCss = toCss(mon);
  const hintStyle = { left: monCss.left + monCss.width / 2, top: monCss.top + 18, maxWidth: monCss.width - 24 };

  const box = current ? toCss(current) : null;
  const tagTop = box ? (box.top > 30 ? box.top - 28 : box.top + 6) : 0;
  const chooserStyle = (() => {
    if (!box) return {};
    const w = 690;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, box.left + box.width / 2 - w / 2));
    const below = box.top + box.height + 10;
    const top = below + 70 < window.innerHeight ? below : box.top > 80 ? box.top - 70 : box.top + box.height - 76;
    return { left, top };
  })();

  return (
    <div className={`overlay ${choosing ? "choosing" : ""}`} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onWheel={onWheel} onContextMenu={(e) => e.preventDefault()}>
      <img ref={img} className="shot" src={src || undefined} alt="" draggable={false} />
      {box ? (
        <div className={`sel-box ${!chosen && !drag ? "hover" : ""}`} style={box} />
      ) : (
        <div className="dim-all" />
      )}
      {box && current && (
        <div className="size-tag" style={{ left: box.left, top: tagTop }}>
          {current.w} × {current.h}
          {outSize && (outSize[0] !== current.w || outSize[1] !== current.h) && ` → ${outSize[0]} × ${outSize[1]}`}
        </div>
      )}
      {!chosen && mouse && (
        <>
          <div className="cross-h" style={{ top: mouse.y }} />
          <div className="cross-v" style={{ left: mouse.x }} />
          <div
            className="loupe"
            style={{
              left: mouse.x + 150 > window.innerWidth ? mouse.x - 150 : mouse.x + 18,
              top: mouse.y + 160 > window.innerHeight ? mouse.y - 160 : mouse.y + 18,
            }}
          >
            <canvas ref={loupe} width={132} height={132} />
            <div className="coords">
              {toPhys(mouse).x - start.vs.x}, {toPhys(mouse).y - start.vs.y}
            </div>
          </div>
        </>
      )}
      {!chosen && !drag && !recording && <div className="hint" style={hintStyle}>{t("sel_hint")}</div>}
      {recording && custom && !drag && (
        <div className="hint" style={hintStyle}>
          {t("sel_hint_draw")}
        </div>
      )}
      {choosing && (
        <div
          className="presets"
          style={{ left: monCss.left + monCss.width / 2, top: monCss.top + monCss.height / 2 }}
          onMouseDown={stop}
          onMouseUp={stop}
        >
          <div className="chooser">
            {last && (
              <button title={t("sel_last_tip")} onClick={again}>
                <Icon name="undo" />
                {t("sel_last")}
                <small>
                  {last.rect.w} × {last.rect.h}
                </small>
              </button>
            )}
            <button className="custom" onClick={() => setCustom(true)}>
              <Icon name="crop" />
              {t("sel_custom")}
            </button>
            <div className="sep" />
            {REC_SIZES.map((s) => {
              const ok = fits(s, mon);
              return (
                <button key={`${s.w}x${s.h}`} disabled={!ok} title={ok ? undefined : t("sel_too_big")} onClick={() => preset(s.w, s.h, true)}>
                  {s.name.startsWith("size_") ? t(s.name as "size_square") : s.name}
                  <small>
                    {s.w} × {s.h}
                  </small>
                </button>
              );
            })}
            <div className="sep" />
            <button onClick={() => preset(mon.w, mon.h, false)}>
              {t("sel_full")}
              <small>
                {mon.w} × {mon.h}
              </small>
            </button>
          </div>
          <div className="tip">{t(last ? "sel_hint_rec_last" : "sel_hint_rec")}</div>
        </div>
      )}
      {chosen && (
        <div className="chooser" style={chooserStyle} onMouseDown={(e) => e.stopPropagation()} onMouseUp={(e) => e.stopPropagation()}>
          <span style={{ alignSelf: "center", padding: "0 8px", opacity: 0.7, fontSize: 12 }}>{t("sel_capture_as")}</span>
          {[
            ["image", "image", "I"],
            ["gif", "gif", "G"],
            ["video", "video", "V"],
            ["scroll", "scroll", "S"],
            ["text", "ocr", "T"],
            ["pin", "pin", "P"],
          ].map(([a, icon, k]) => (
            <button key={a} onClick={() => finish(a, chosen)}>
              <Icon name={icon} />
              {t(a as "image")}
              <small>{k}</small>
            </button>
          ))}
          <div className="sep" />
          <button onClick={() => finish("cancel", null)}>
            <Icon name="x" />
            {t("cancel")}
            <small>Esc</small>
          </button>
        </div>
      )}
    </div>
  );
}
