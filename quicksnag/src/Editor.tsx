import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, currentMonitor, LogicalSize, LogicalPosition } from "@tauri-apps/api/window";
import { ask, save as saveDialog } from "@tauri-apps/plugin-dialog";
import Konva from "konva";
import { Stage, Layer, Image as KImage, Rect as KRect, Ellipse, Arrow, Line, Text, Group, Circle, Shape as KShape, Transformer, Label, Tag } from "react-konva";
import { loadSettings, type Style } from "./api";
import { t, errText, type Key } from "./i18n";
import { Icon } from "./icons";
import { TitleBar } from "./MainWindow";

// ---------- Modèle ----------

type Tool = "select" | "arrow" | "line" | "rect" | "ellipse" | "text" | "callout" | "highlight" | "step" | "blur" | "pen" | "crop";
type ShapeType = Exclude<Tool, "select" | "crop">;

type Props = {
  stroke: string;
  fill: string;
  width: number;
  fontSize: number;
  /** Ombre : 0 aucune, 1 légère, 2 moyenne, 3 forte (anciennes annotations : vrai / faux). */
  shadow: number;
  opacity: number;
  head: "end" | "both";
  radius: number;
  textColor: string;
  bold: boolean;
};

type Shape = {
  id: string;
  type: ShapeType;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Traits et flèches : [x1, y1, x2, y2] ; crayon : suite de points ; bulle : pointe [x, y]. */
  points: number[];
  text: string;
  props: Props;
};

type Crop = { x: number; y: number; w: number; h: number } | null;
/** resize : taille de l'image enregistrée, quand elle diffère de la zone affichée. */
type Doc = { shapes: Shape[]; crop: Crop; resize?: { w: number; h: number } };

/** Une capture ouverte dans l'éditeur, avec ses annotations et son historique d'annulation. */
type Tab = {
  id: string;
  image: HTMLImageElement;
  size: { w: number; h: number };
  doc: Doc;
  past: Doc[];
  future: Doc[];
  savedJson: string;
  zoom: number;
  thumb: string;
};

const VIOLET = "#7c3aed";
const ORANGE = "#f97316";

/** Couleurs par défaut : violet partout, orange pour les flèches, rectangles et ellipses. Ombre légère. */
const BASE: Props = { stroke: VIOLET, fill: "", width: 5, fontSize: 28, shadow: 1, opacity: 1, head: "end", radius: 6, textColor: VIOLET, bold: true };

const DEFAULTS: Record<ShapeType, Partial<Props>> = {
  arrow: { stroke: ORANGE, width: 6 },
  line: { stroke: VIOLET, width: 4 },
  rect: { stroke: ORANGE, width: 4, fill: "" },
  ellipse: { stroke: ORANGE, width: 4, fill: "" },
  text: { textColor: "#ffffff", fontSize: 30, fill: VIOLET, radius: 6, shadow: 0 },
  callout: { stroke: VIOLET, width: 3, fill: "#ffffff", textColor: "#1a2230", fontSize: 22, radius: 12, bold: false },
  highlight: { fill: "#fde047", opacity: 0.45, shadow: 0 },
  step: { fill: VIOLET, textColor: "#ffffff", fontSize: 22 },
  blur: { width: 20, shadow: 0 },
  pen: { stroke: VIOLET, width: 4, shadow: 0 },
};

const COLORS = ["#e11d48", "#f97316", "#facc15", "#22c55e", "#0f766e", "#0ea5e9", "#6366f1", "#7c3aed", "#111827", "#6b7280", "#ffffff"];

const TOOLS: { tool: Tool; icon: string; key: string; label: Key }[] = [
  { tool: "select", icon: "pointer", key: "v", label: "ed_select" },
  { tool: "arrow", icon: "arrow", key: "a", label: "ed_arrow" },
  { tool: "line", icon: "line", key: "l", label: "ed_line" },
  { tool: "rect", icon: "rect", key: "r", label: "ed_rect" },
  { tool: "ellipse", icon: "ellipse", key: "e", label: "ed_ellipse" },
  { tool: "text", icon: "text", key: "t", label: "ed_text" },
  { tool: "callout", icon: "callout", key: "b", label: "ed_callout" },
  { tool: "highlight", icon: "highlight", key: "h", label: "ed_highlight" },
  { tool: "step", icon: "step", key: "n", label: "ed_step" },
  { tool: "blur", icon: "blur", key: "f", label: "ed_blur" },
  { tool: "pen", icon: "pen", key: "p", label: "ed_pen" },
  { tool: "crop", icon: "crop", key: "c", label: "ed_crop" },
];

const uid = () => Math.random().toString(36).slice(2, 10);

/** Marge entre le texte et son fond. */
const textPad = (p: Props) => (p.fill ? Math.round(p.fontSize * 0.3) : 0);

/** Réglages d'outil retenus d'une session à l'autre (clé renouvelée quand les valeurs d'origine changent). */
const toolKey = (tool: string) => `qs-tool3-${tool}`;

/** Remet au format actuel les réglages d'anciennes annotations ou d'anciens styles. */
function fixProps<T extends Partial<Props>>(p: T): T {
  const sh = (p as { shadow?: unknown }).shadow;
  if (typeof sh === "boolean") return { ...p, shadow: sh ? 2 : 0 };
  return p;
}

function toolDefaults(tool: ShapeType): Props {
  try {
    const saved = JSON.parse(localStorage.getItem(toolKey(tool)) ?? "null");
    if (saved) return fixProps({ ...BASE, ...DEFAULTS[tool], ...saved });
  } catch {
    /* réglage illisible : valeurs d'origine */
  }
  return { ...BASE, ...DEFAULTS[tool] };
}

/** Rectangle normalisé (largeur et hauteur positives). */
function norm(s: Shape) {
  return { x: Math.min(s.x, s.x + s.w), y: Math.min(s.y, s.y + s.h), w: Math.abs(s.w), h: Math.abs(s.h) };
}

const SHADOWS = [null, { blur: 4, opacity: 0.25, x: 1, y: 1 }, { blur: 8, opacity: 0.38, x: 1, y: 3 }, { blur: 16, opacity: 0.55, x: 2, y: 6 }];
const shadowLevel = (p: Props) => SHADOWS[Math.max(0, Math.min(3, Number(p.shadow) || 0))];
const shadowOf = (p: Props) => {
  const l = shadowLevel(p);
  return l ? { shadowColor: "#000", shadowBlur: l.blur, shadowOpacity: l.opacity, shadowOffsetX: l.x, shadowOffsetY: l.y } : {};
};

// ---------- Formes ----------

function BlurShape({ s, image, common }: { s: Shape; image: HTMLImageElement; common: object }) {
  const ref = useRef<Konva.Image>(null);
  const r = norm(s);
  useEffect(() => {
    const n = ref.current;
    if (!n || r.w < 2 || r.h < 2) return;
    n.cache();
    n.getLayer()?.batchDraw();
  }, [r.x, r.y, r.w, r.h, s.props.width]);
  return (
    <KImage
      ref={ref}
      {...common}
      image={image}
      x={r.x}
      y={r.y}
      width={Math.max(1, r.w)}
      height={Math.max(1, r.h)}
      crop={{ x: r.x, y: r.y, width: Math.max(1, r.w), height: Math.max(1, r.h) }}
      filters={[Konva.Filters.Pixelate]}
      pixelSize={Math.max(2, s.props.width)}
    />
  );
}

/** Bulle : rectangle arrondi et pointe vers `points`. Le contour est tracé puis recouvert par le remplissage
 *  pour qu'il n'apparaisse qu'à l'extérieur (pas de trait entre la pointe et la bulle). */
function calloutPath(ctx: Konva.Context, s: Shape, part: "box" | "tail" | "both" = "both") {
  const r = norm(s);
  const rad = Math.min(s.props.radius, r.w / 2, r.h / 2);
  const c = ctx as unknown as CanvasRenderingContext2D;
  c.beginPath();
  if (part !== "tail") c.roundRect(r.x, r.y, r.w, r.h, rad);
  if (part === "box") return;
  const [tx, ty] = s.points.length >= 2 ? s.points : [r.x, r.y + r.h + 30];
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = tx - cx;
  const dy = ty - cy;
  const len = Math.hypot(dx, dy) || 1;
  const base = Math.max(10, Math.min(36, Math.min(r.w, r.h) * 0.35));
  const px = (-dy / len) * (base / 2);
  const py = (dx / len) * (base / 2);
  c.moveTo(cx + px, cy + py);
  c.lineTo(tx, ty);
  c.lineTo(cx - px, cy - py);
  c.closePath();
}

// ---------- Éditeur ----------

export default function Editor() {
  const [id, setId] = useState<string | null>(() => new URLSearchParams(location.search).get("edit"));
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [doc, setDoc] = useState<Doc>({ shapes: [], crop: null });
  const [past, setPast] = useState<Doc[]>([]);
  const [future, setFuture] = useState<Doc[]>([]);
  const [savedJson, setSavedJson] = useState("");
  const [tool, setTool] = useState<Tool>("arrow");
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [cropDraft, setCropDraft] = useState<Crop>(null);
  const [zoom, setZoom] = useState(1);
  const [editing, setEditing] = useState<string | null>(null);
  const [styles, setStyles] = useState<Style[]>([]);
  const [styleName, setStyleName] = useState<string | null>(null);
  const [toolProps, setToolProps] = useState<Record<string, Props>>({});
  const [flash, setFlash] = useState<{ text: string; err?: boolean } | null>(null);
  const stage = useRef<Konva.Stage>(null);
  const layer = useRef<Konva.Layer>(null);
  const tr = useRef<Konva.Transformer>(null);
  const canvasBox = useRef<HTMLDivElement>(null);

  const dirty = JSON.stringify(doc) !== savedJson;
  const view = doc.crop ?? { x: 0, y: 0, w: size.w, h: size.h };
  const out = doc.resize ?? { w: Math.round(view.w), h: Math.round(view.h) };
  // Échelle d'affichage : le zoom s'applique à la taille d'enregistrement, qui peut différer de l'original.
  const zx = view.w ? (zoom * out.w) / view.w : zoom;
  const zy = view.h ? (zoom * out.h) / view.h : zoom;
  const [keepRatio, setKeepRatio] = useState(true);
  const [sizeDraft, setSizeDraft] = useState<{ w: string; h: string } | null>(null);

  // ---------- Captures ouvertes (vignettes sous l'éditeur) ----------

  const [tabs, setTabs] = useState<Tab[]>([]);

  /** État de la capture affichée, pour le ranger quand on passe à une autre. */
  const snapshot = (): Tab | null => {
    if (!id || !image) return null;
    let thumb = tabs.find((x) => x.id === id)?.thumb ?? "";
    const st = stage.current;
    if (st && st.width() > 0) {
      const hidden = st.find(".ui").filter((n) => n.visible());
      hidden.forEach((n) => n.hide());
      tr.current?.hide();
      try {
        thumb = st.toDataURL({ pixelRatio: Math.min(1, 200 / st.width()), mimeType: "image/png" });
      } catch {
        /* vignette précédente */
      }
      hidden.forEach((n) => n.show());
      tr.current?.show();
    }
    return { id, image, size, doc, past, future, savedJson, zoom, thumb };
  };

  const restore = (tb: Tab) => {
    setId(tb.id);
    setImage(tb.image);
    setSize(tb.size);
    setDoc(tb.doc);
    setPast(tb.past);
    setFuture(tb.future);
    setSavedJson(tb.savedJson);
    setZoom(tb.zoom);
    setSelected(null);
    setEditing(null);
    setDraft(null);
    setCropDraft(null);
    setSizeDraft(null);
  };

  const tabDirty = (tb: Tab) => (tb.id === id ? dirty : JSON.stringify(tb.doc) !== tb.savedJson);

  // Chargement d'une capture dans une nouvelle vignette.
  const load = async (captureId: string) => {
    await loadSettings();
    try {
      const d = await invoke<{ id: string; width: number; height: number; annotations: Doc | null }>("editor_load", { id: captureId });
      const im = new window.Image();
      im.crossOrigin = "anonymous";
      im.onload = () => {
        const loaded: Doc =
          d.annotations && Array.isArray(d.annotations.shapes)
            ? { ...d.annotations, shapes: d.annotations.shapes.map((x) => ({ ...x, props: fixProps(x.props) })) }
            : { shapes: [], crop: null };
        const tb: Tab = { id: captureId, image: im, size: { w: d.width, h: d.height }, doc: loaded, past: [], future: [], savedJson: JSON.stringify(loaded), zoom: 1, thumb: im.src };
        restore(tb);
        setTabs((ts) => [...ts.filter((x) => x.id !== captureId), tb]);
        fit(d.width, d.height, loaded.crop, loaded.resize);
      };
      im.src = `http://snap.localhost/capture/${captureId}?t=${Date.now()}`;
    } catch (e) {
      setFlash({ text: errText(e), err: true });
    }
  };

  /** Affiche une capture : celle d'une vignette déjà ouverte, ou une nouvelle. */
  const openTab = (captureId: string) => {
    if (captureId === id) return;
    const cur = snapshot();
    if (cur) setTabs((ts) => ts.map((x) => (x.id === cur.id ? cur : x)));
    const known = tabs.find((x) => x.id === captureId);
    if (known) restore(known);
    else load(captureId);
  };

  const closeTab = async (captureId: string) => {
    const tb = tabs.find((x) => x.id === captureId);
    if (!tb) return;
    if (tabDirty(tb) && !(await ask(t("ed_unsaved"), { kind: "warning", title: "QuickSnag" }))) return;
    const rest = tabs.filter((x) => x.id !== captureId);
    if (!rest.length) {
      getCurrentWindow().destroy();
      return;
    }
    if (captureId === id) {
      const i = tabs.findIndex((x) => x.id === captureId);
      restore(rest[Math.min(i, rest.length - 1)]);
    }
    setTabs(rest);
  };

  const openRef = useRef(openTab);
  openRef.current = openTab;
  const unsavedRef = useRef(0);
  unsavedRef.current = tabs.filter(tabDirty).length;

  useEffect(() => {
    if (id) load(id);
    const uns = [listen<string>("editor-open", (e) => openRef.current(e.payload)), listen("styles-changed", reloadStyles)];
    reloadStyles();
    const win = getCurrentWindow();
    // Les annotations non enregistrées ne sont signalées qu'à la fermeture de l'éditeur.
    const unClose = win.onCloseRequested(async (ev) => {
      const n = unsavedRef.current;
      if (n > 0) {
        ev.preventDefault();
        const msg = n === 1 ? t("ed_unsaved") : t("ed_unsaved_many").replace("{n}", String(n));
        if (await ask(msg, { kind: "warning", title: "QuickSnag" })) win.destroy();
      }
    });
    return () => {
      uns.forEach((u) => u.then((f) => f()));
      unClose.then((f) => f());
    };
  }, []);

  const docRef = useRef(doc);
  docRef.current = doc;

  const reloadStyles = () => invoke<Style[]>("list_styles").then(setStyles);

  useEffect(() => {
    if (!flash) return;
    const i = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(i);
  }, [flash]);

  /** Zoom qui fait tenir l'image dans la fenêtre, à sa taille d'enregistrement (au plus 100 %). */
  const fit = (w = size.w, h = size.h, crop: Crop = doc.crop, resize: Doc["resize"] | null = doc.resize) => {
    const box = canvasBox.current;
    if (!box || !w) return;
    const vw = resize ? resize.w : crop ? crop.w : w;
    const vh = resize ? resize.h : crop ? crop.h : h;
    const z = Math.min(1, (box.clientWidth - 48) / vw, (box.clientHeight - 48) / vh);
    setZoom(Math.max(0.05, z));
  };

  /** Redimensionne la fenêtre pour montrer l'image à 100 % (ou le plus grand possible sur l'écran). */
  const fitWindow = async () => {
    const box = canvasBox.current;
    if (!box || !out.w) return;
    const win = getCurrentWindow();
    if (await win.isMaximized()) {
      await win.unmaximize();
      await new Promise((r) => setTimeout(r, 120));
    }
    const mon = await currentMonitor();
    const sf = mon?.scaleFactor ?? window.devicePixelRatio;
    // Tout ce qui entoure l'image : barres d'outils, panneau, vignettes, marges et ascenseurs.
    const extraW = window.innerWidth - box.clientWidth + 48 + 18;
    const extraH = window.innerHeight - box.clientHeight + 48 + 18;
    const area = mon ? { x: mon.workArea.position.x / sf, y: mon.workArea.position.y / sf, w: mon.workArea.size.width / sf, h: mon.workArea.size.height / sf } : null;
    let w = out.w + extraW;
    let h = out.h + extraH;
    const fits = !area || (w <= area.w && h <= area.h);
    if (area) {
      w = Math.min(w, area.w);
      h = Math.min(h, area.h);
    }
    w = Math.max(760, Math.round(w));
    h = Math.max(480, Math.round(h));
    await win.setSize(new LogicalSize(w, h));
    if (area) {
      // La fenêtre reste entière sur l'écran.
      const pos = await win.outerPosition();
      const x = Math.min(Math.max(pos.x / sf, area.x), area.x + area.w - w);
      const y = Math.min(Math.max(pos.y / sf, area.y), area.y + area.h - h);
      await win.setPosition(new LogicalPosition(Math.round(x), Math.round(y)));
    }
    if (fits) setZoom(1);
    else setTimeout(() => fit(), 150);
  };

  /** Ouvre la fenêtre principale sur un onglet ; l'éditeur reste ouvert avec ses annotations. */
  const showMain = (tab: "history" | "settings") => {
    invoke("show_window", { tab }).catch((e) => setFlash({ text: errText(e), err: true }));
  };

  // Historique d'annulation.
  const commit = (next: Doc) => {
    setPast((p) => [...p.slice(-80), doc]);
    setFuture([]);
    setDoc(next);
  };
  const setShapes = (shapes: Shape[], push = true) => (push ? commit({ ...doc, shapes }) : setDoc({ ...doc, shapes }));
  const undo = () => {
    if (!past.length) return;
    setFuture((f) => [doc, ...f]);
    setDoc(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
    setSelected(null);
  };
  const redo = () => {
    if (!future.length) return;
    setPast((p) => [...p, doc]);
    setDoc(future[0]);
    setFuture((f) => f.slice(1));
  };

  const sel = doc.shapes.find((s) => s.id === selected) ?? null;
  const activeType: ShapeType | null = sel ? sel.type : tool !== "select" && tool !== "crop" ? tool : null;
  const activeProps: Props | null = sel ? sel.props : activeType ? toolProps[activeType] ?? toolDefaults(activeType) : null;

  const setProp = <K extends keyof Props>(k: K, v: Props[K], push = true) => {
    if (sel) {
      setShapes(
        doc.shapes.map((s) => {
          if (s.id !== sel.id) return s;
          const next = { ...s, props: { ...s.props, [k]: v } };
          if (s.type === "step" && k === "fontSize") {
            // Numéro : le cercle suit la taille du chiffre, autour du même centre.
            const d = (v as number) * 1.8;
            next.x = s.x + s.w / 2 - d / 2;
            next.y = s.y + s.h / 2 - d / 2;
            next.w = d;
            next.h = d;
          }
          return next;
        }),
        push,
      );
    }
    if (activeType) {
      const p = { ...(toolProps[activeType] ?? toolDefaults(activeType)), [k]: v };
      setToolProps((tp) => ({ ...tp, [activeType]: p }));
      localStorage.setItem(toolKey(activeType), JSON.stringify(p));
    }
  };

  const applyStyle = (st: Style) => {
    const props = fixProps({ ...(activeProps ?? BASE), ...(st.props as Partial<Props>) });
    if (sel) setShapes(doc.shapes.map((s) => (s.id === sel.id ? { ...s, props } : s)));
    if (activeType) {
      setToolProps((tp) => ({ ...tp, [activeType]: props }));
      localStorage.setItem(toolKey(activeType), JSON.stringify(props));
    }
  };

  const saveStyle = async () => {
    if (!activeType || !activeProps || !styleName?.trim()) return;
    await invoke("save_style", { style: { id: "", name: styleName.trim(), tool: activeType, props: activeProps, created_at: 0, updated_at: 0, deleted: false } });
    setStyleName(null);
    reloadStyles();
  };

  // Transformateur sur la forme sélectionnée (formes à cadre).
  useEffect(() => {
    const t2 = tr.current;
    if (!t2) return;
    // Cadre de sélection : formes à cadre (redimensionnables), textes et numéros (cadre seul, pour les déplacer).
    const framed = sel && (tool === "select" || tool === sel.type) && ["rect", "ellipse", "highlight", "blur", "callout", "text", "step"].includes(sel.type);
    const node = framed ? stage.current?.findOne(`#${sel!.id}`) : null;
    t2.resizeEnabled(!!sel && sel.type !== "text" && sel.type !== "step");
    t2.nodes(node ? [node] : []);
    t2.getLayer()?.batchDraw();
  }, [selected, doc, tool]);

  // ---------- Souris ----------

  const pos = () => layer.current?.getRelativePointerPosition() ?? { x: 0, y: 0 };

  const onDown = (e: Konva.KonvaEventObject<MouseEvent>) => {
    if (e.evt.button !== 0 || editing) return;
    const p = pos();
    if (tool === "select") {
      const target = e.target;
      if (target === stage.current || target.name() === "bg") setSelected(null);
      return;
    }
    if (tool === "crop") {
      setCropDraft({ x: p.x, y: p.y, w: 0, h: 0 });
      return;
    }
    const props = toolProps[tool] ?? toolDefaults(tool);
    const base: Shape = { id: uid(), type: tool, x: p.x, y: p.y, w: 0, h: 0, points: [], text: "", props };
    if (tool === "arrow" || tool === "line") base.points = [p.x, p.y, p.x, p.y];
    if (tool === "pen") base.points = [p.x, p.y];
    if (tool === "callout") base.points = [p.x, p.y];
    if (tool === "step") {
      const n = doc.shapes.filter((s) => s.type === "step").length + 1;
      const r = props.fontSize * 0.9;
      const s = { ...base, text: String(n), x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
      setShapes([...doc.shapes, s]);
      setSelected(s.id);
      return;
    }
    if (tool === "text") {
      // Sans cela, le clic retire aussitôt le focus de la zone de saisie qui vient d'apparaître,
      // et le texte vide est supprimé.
      e.evt.preventDefault();
      const s = { ...base, text: "" };
      setShapes([...doc.shapes, s]);
      setSelected(s.id);
      setEditing(s.id);
      return;
    }
    setDraft(base);
  };

  const onMove = () => {
    const p = pos();
    if (cropDraft) {
      setCropDraft({ ...cropDraft, w: p.x - cropDraft.x, h: p.y - cropDraft.y });
      return;
    }
    if (!draft) return;
    if (draft.type === "arrow" || draft.type === "line") setDraft({ ...draft, points: [draft.points[0], draft.points[1], p.x, p.y] });
    else if (draft.type === "pen") setDraft({ ...draft, points: [...draft.points, p.x, p.y] });
    else if (draft.type === "callout") {
      // La pointe reste au point de départ ; la bulle suit la souris.
      const [tx, ty] = draft.points;
      setDraft({ ...draft, x: tx + (p.x - tx) * 0.25, y: ty + (p.y - ty) * 0.25, w: (p.x - tx) * 0.75, h: (p.y - ty) * 0.75 });
    } else setDraft({ ...draft, w: p.x - draft.x, h: p.y - draft.y });
  };

  const onUp = () => {
    if (cropDraft) {
      const c = { x: Math.min(cropDraft.x, cropDraft.x + cropDraft.w), y: Math.min(cropDraft.y, cropDraft.y + cropDraft.h), w: Math.abs(cropDraft.w), h: Math.abs(cropDraft.h) };
      const vx = Math.max(view.x, c.x);
      const vy = Math.max(view.y, c.y);
      const cw = Math.min(view.x + view.w, c.x + c.w) - vx;
      const ch = Math.min(view.y + view.h, c.y + c.h) - vy;
      setCropDraft(cw > 4 && ch > 4 ? { x: Math.round(vx), y: Math.round(vy), w: Math.round(cw), h: Math.round(ch) } : null);
      return;
    }
    if (!draft) return;
    let s = draft;
    const tiny =
      s.type === "arrow" || s.type === "line"
        ? Math.hypot(s.points[2] - s.points[0], s.points[3] - s.points[1]) < 4
        : s.type === "pen"
          ? s.points.length < 4
          : Math.abs(s.w) < 4 || Math.abs(s.h) < 4;
    setDraft(null);
    if (tiny && s.type !== "callout") return;
    if (s.type === "callout" && (Math.abs(s.w) < 30 || Math.abs(s.h) < 20)) {
      // Simple clic : bulle de taille standard en haut à droite de la pointe.
      const [tx, ty] = s.points;
      s = { ...s, x: tx + 40, y: ty - 110, w: 220, h: 80 };
    }
    if (s.type !== "arrow" && s.type !== "line" && s.type !== "pen") s = { ...s, ...norm(s) };
    setShapes([...doc.shapes, s]);
    setSelected(s.id);
    if (s.type === "callout") setEditing(s.id);
  };

  const applyCrop = () => {
    if (!cropDraft) return;
    commit({ ...doc, crop: cropDraft, resize: undefined });
    setCropDraft(null);
    setTool("select");
    setTimeout(() => fit(size.w, size.h, cropDraft, null), 0);
  };
  const resetCrop = () => {
    commit({ ...doc, crop: null, resize: undefined });
    setCropDraft(null);
    setTimeout(() => fit(size.w, size.h, null, null), 0);
  };

  const moveShape = (s: Shape, node: Konva.Node) => {
    const dx = node.x();
    const dy = node.y();
    let next: Shape;
    if (s.type === "arrow" || s.type === "line" || s.type === "pen") {
      next = { ...s, points: s.points.map((v, i) => v + (i % 2 === 0 ? dx : dy)) };
      node.position({ x: 0, y: 0 });
    } else if (s.type === "callout") {
      next = { ...s, x: s.x + dx, y: s.y + dy, points: [s.points[0] + dx, s.points[1] + dy] };
      node.position({ x: 0, y: 0 });
    } else if (s.type === "ellipse") {
      next = { ...s, x: dx - s.w / 2, y: dy - s.h / 2 };
    } else {
      next = { ...s, x: dx, y: dy };
    }
    setShapes(doc.shapes.map((x) => (x.id === s.id ? next : x)));
  };

  const transformShape = (s: Shape, node: Konva.Node) => {
    const sx = node.scaleX();
    const sy = node.scaleY();
    node.scale({ x: 1, y: 1 });
    let next: Shape;
    if (s.type === "ellipse") {
      const w = s.w * sx;
      const h = s.h * sy;
      next = { ...s, x: node.x() - w / 2, y: node.y() - h / 2, w, h };
    } else if (s.type === "callout") {
      // Le groupe a été agrandi depuis son origine : on reporte l'échelle sur la bulle et la pointe.
      const gx = node.x();
      const gy = node.y();
      next = { ...s, x: s.x * sx + gx, y: s.y * sy + gy, w: s.w * sx, h: s.h * sy, points: [s.points[0] * sx + gx, s.points[1] * sy + gy] };
      node.position({ x: 0, y: 0 });
    } else {
      next = { ...s, x: node.x(), y: node.y(), w: Math.max(4, s.w * sx), h: Math.max(4, s.h * sy) };
    }
    setShapes(doc.shapes.map((x) => (x.id === s.id ? next : x)));
  };

  // ---------- Clavier ----------

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (editing || (e.target as HTMLElement).closest("input, textarea")) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === "z") return e.preventDefault(), undo();
      if (e.ctrlKey && (k === "y" || (e.shiftKey && k === "z"))) return e.preventDefault(), redo();
      if (e.ctrlKey && k === "s") return e.preventDefault(), save(false);
      if (e.ctrlKey && k === "c") return e.preventDefault(), save(true);
      if (e.ctrlKey && k === "d" && sel) {
        e.preventDefault();
        const copy = { ...sel, id: uid(), x: sel.x + 16, y: sel.y + 16, points: sel.points.map((v) => v + 16) };
        setShapes([...doc.shapes, copy]);
        setSelected(copy.id);
        return;
      }
      if ((k === "delete" || k === "backspace") && sel) {
        setShapes(doc.shapes.filter((s) => s.id !== sel.id));
        setSelected(null);
        return;
      }
      if (k === "escape") {
        setSelected(null);
        setCropDraft(null);
        return;
      }
      if (k === "enter" && cropDraft) return applyCrop();
      if (e.ctrlKey || e.altKey) return;
      const tl = TOOLS.find((x) => x.key === k);
      if (tl) {
        setTool(tl.tool);
        if (tl.tool !== "select") setSelected(null);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  // ---------- Enregistrement ----------

  /** Image finale (annotations comprises), à la taille choisie dans la colonne de droite. */
  const renderPng = async () => {
    const st = stage.current;
    if (!st) return null;
    // Un texte en cours de saisie est validé avant l'export.
    (document.activeElement as HTMLElement | null)?.blur();
    await new Promise((r) => setTimeout(r, 0));
    setSelected(null);
    setEditing(null);
    setCropDraft(null);
    await new Promise((r) => setTimeout(r, 30));
    tr.current?.nodes([]);
    st.find(".ui").forEach((n) => n.hide());
    const full = st.toCanvas({ pixelRatio: 1 / zoom });
    st.find(".ui").forEach((n) => n.show());
    if (full.width === out.w && full.height === out.h) return full.toDataURL("image/png");
    const c = document.createElement("canvas");
    c.width = out.w;
    c.height = out.h;
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(full, 0, 0, out.w, out.h);
    return c.toDataURL("image/png");
  };

  const save = async (copy: boolean) => {
    if (!id) return;
    const png = await renderPng();
    if (!png) return;
    try {
      const current = docRef.current;
      await invoke("editor_save", { id, png, annotations: current, copy });
      setSavedJson(JSON.stringify(current));
      setFlash({ text: copy ? `${t("ed_saved")} · ${t("copied")}` : t("ed_saved") });
    } catch (e) {
      setFlash({ text: errText(e), err: true });
    }
  };

  const saveAs = async () => {
    const dest = await saveDialog({
      defaultPath: `QuickSnag ${new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "-")}.png`,
      filters: [
        { name: "PNG", extensions: ["png"] },
        { name: "JPG", extensions: ["jpg", "jpeg"] },
      ],
    });
    if (!dest) return;
    const png = await renderPng();
    if (!png) return;
    try {
      await invoke("editor_export", { png, dest });
      setFlash({ text: t("ed_exported") });
    } catch (e) {
      setFlash({ text: errText(e), err: true });
    }
  };

  /** Valide la largeur ou la hauteur saisie (les proportions suivent si elles sont verrouillées). */
  const commitSize = (w: number, h: number) => {
    setSizeDraft(null);
    if (!(w >= 1 && h >= 1)) return;
    w = Math.min(20000, Math.round(w));
    h = Math.min(20000, Math.round(h));
    const same = w === Math.round(view.w) && h === Math.round(view.h);
    if (same ? !doc.resize : doc.resize?.w === w && doc.resize?.h === h) return;
    const resize = same ? undefined : { w, h };
    commit({ ...doc, resize });
    setTimeout(() => fit(size.w, size.h, doc.crop, resize ?? null), 0);
  };
  const sizeInput = (k: "w" | "h") => {
    const ratio = view.w / view.h;
    const value = sizeDraft ? sizeDraft[k] : String(out[k]);
    const change = (v: string) => {
      const n = Number(v);
      const d = sizeDraft ?? { w: String(out.w), h: String(out.h) };
      const next = { ...d, [k]: v };
      if (keepRatio && n > 0) {
        if (k === "w") next.h = String(Math.max(1, Math.round(n / ratio)));
        else next.w = String(Math.max(1, Math.round(n * ratio)));
      }
      setSizeDraft(next);
    };
    const done = () => sizeDraft && commitSize(Number(sizeDraft.w), Number(sizeDraft.h));
    return (
      <input
        className="field"
        type="number"
        min={1}
        value={value}
        aria-label={t(k === "w" ? "ed_width_px" : "ed_height_px")}
        onChange={(e) => change(e.target.value)}
        onBlur={done}
        onKeyDown={(e) => {
          if (e.key === "Enter") done();
          if (e.key === "Escape") setSizeDraft(null);
          e.stopPropagation();
        }}
      />
    );
  };

  // ---------- Rendu ----------

  const renderShape = (s: Shape, isDraft = false) => {
    const p = s.props;
    // Avec l'outil texte ou numéro, un clic sur un texte ou un numéro existant le sélectionne au lieu d'en créer un autre.
    const selectable = !isDraft && (tool === "select" || (tool === s.type && (s.type === "text" || s.type === "step")));
    const common = {
      id: s.id,
      opacity: p.opacity,
      draggable: selectable,
      onMouseDown: (e: Konva.KonvaEventObject<MouseEvent>) => {
        if (selectable) {
          e.cancelBubble = true;
          setSelected(s.id);
        }
      },
      onDragEnd: (e: Konva.KonvaEventObject<DragEvent>) => moveShape(s, e.target),
      onTransformEnd: (e: Konva.KonvaEventObject<Event>) => transformShape(s, e.target),
      onDblClick: () => {
        if (s.type === "text" || s.type === "callout" || s.type === "step") {
          setSelected(s.id);
          setEditing(s.id);
        }
      },
    };
    const r = norm(s);
    switch (s.type) {
      case "arrow":
        return (
          <Arrow
            {...common}
            points={s.points}
            stroke={p.stroke}
            fill={p.stroke}
            strokeWidth={p.width}
            pointerLength={p.width * 3 + 6}
            pointerWidth={p.width * 3 + 6}
            pointerAtBeginning={p.head === "both"}
            lineCap="round"
            lineJoin="round"
            hitStrokeWidth={Math.max(16, p.width + 10)}
            {...shadowOf(p)}
          />
        );
      case "line":
        return <Line {...common} points={s.points} stroke={p.stroke} strokeWidth={p.width} lineCap="round" hitStrokeWidth={Math.max(16, p.width + 10)} {...shadowOf(p)} />;
      case "pen":
        return <Line {...common} points={s.points} stroke={p.stroke} strokeWidth={p.width} lineCap="round" lineJoin="round" tension={0.4} hitStrokeWidth={Math.max(16, p.width + 10)} {...shadowOf(p)} />;
      case "rect":
        return (
          <KRect
            {...common}
            x={r.x}
            y={r.y}
            width={r.w}
            height={r.h}
            stroke={p.stroke || undefined}
            strokeWidth={p.stroke ? p.width : 0}
            fill={p.fill || undefined}
            cornerRadius={p.radius}
            strokeScaleEnabled={false}
            {...shadowOf(p)}
          />
        );
      case "ellipse":
        return (
          <Ellipse
            {...common}
            x={r.x + r.w / 2}
            y={r.y + r.h / 2}
            radiusX={r.w / 2}
            radiusY={r.h / 2}
            stroke={p.stroke || undefined}
            strokeWidth={p.stroke ? p.width : 0}
            fill={p.fill || undefined}
            strokeScaleEnabled={false}
            {...shadowOf(p)}
          />
        );
      case "highlight":
        return <KRect {...common} x={r.x} y={r.y} width={r.w} height={r.h} fill={p.fill || "#fde047"} globalCompositeOperation="multiply" />;
      case "blur":
        return image ? <BlurShape s={s} image={image} common={common} /> : null;
      case "text":
        return (
          <Label {...common} x={s.x} y={s.y} visible={editing !== s.id}>
            {/* Fond derrière le texte (ou rien) ; l'ombre va au fond s'il y en a un, au texte sinon. */}
            <Tag fill={p.fill || "transparent"} cornerRadius={p.fill ? p.radius : 0} {...(p.fill ? shadowOf(p) : {})} />
            <Text
              text={s.text || t("ed_text_placeholder")}
              padding={textPad(p)}
              fontSize={p.fontSize}
              lineHeight={1.25}
              fontFamily="Segoe UI, sans-serif"
              fontStyle={p.bold ? "bold" : "normal"}
              fill={p.textColor}
              {...(p.fill ? {} : shadowOf(p))}
            />
          </Label>
        );
      case "step":
        return (
          <Group {...common} x={s.x} y={s.y}>
            <Circle x={s.w / 2} y={s.w / 2} radius={s.w / 2} fill={p.fill} stroke="#ffffff" strokeWidth={Math.max(2, s.w / 20)} {...shadowOf(p)} />
            <Text x={0} y={0} width={s.w} height={s.w} text={s.text} align="center" verticalAlign="middle" fontSize={p.fontSize} fontStyle="bold" fontFamily="Segoe UI, sans-serif" fill={p.textColor} />
          </Group>
        );
      case "callout":
        return (
          <Group {...common}>
            <KShape
              name="box"
              sceneFunc={(ctx) => {
                const c = ctx as unknown as CanvasRenderingContext2D;
                c.save();
                const l = shadowLevel(p);
                if (l) {
                  c.shadowColor = `rgba(0,0,0,${l.opacity})`;
                  c.shadowBlur = l.blur;
                  c.shadowOffsetX = l.x;
                  c.shadowOffsetY = l.y;
                }
                // Bulle et pointe remplies séparément : un seul tracé pourrait s'annuler au remplissage.
                if (p.stroke) {
                  c.lineWidth = p.width * 2;
                  c.lineJoin = "round";
                  c.strokeStyle = p.stroke;
                  for (const part of ["box", "tail"] as const) {
                    calloutPath(ctx, s, part);
                    c.stroke();
                  }
                  c.shadowColor = "transparent";
                }
                c.fillStyle = p.fill || "#ffffff";
                for (const part of ["box", "tail"] as const) {
                  calloutPath(ctx, s, part);
                  c.fill();
                }
                c.restore();
              }}
              hitFunc={(ctx, shape) => {
                calloutPath(ctx, s, "box");
                ctx.fillStrokeShape(shape);
                calloutPath(ctx, s, "tail");
                ctx.fillStrokeShape(shape);
              }}
            />
            <Text
              x={r.x + 12}
              y={r.y + 10}
              width={Math.max(10, r.w - 24)}
              height={Math.max(10, r.h - 20)}
              text={s.text}
              visible={editing !== s.id}
              fontSize={p.fontSize}
              fontFamily="Segoe UI, sans-serif"
              fontStyle={p.bold ? "bold" : "normal"}
              fill={p.textColor}
              verticalAlign="middle"
              listening={false}
            />
          </Group>
        );
    }
  };

  // Poignées des extrémités d'une flèche ou d'un trait sélectionné.
  const endpointHandles = () => {
    if (!sel || tool !== "select" || (sel.type !== "arrow" && sel.type !== "line" && sel.type !== "callout")) return null;
    const pts: [number, number, number][] = sel.type === "callout" ? [[sel.points[0], sel.points[1], 0]] : [[sel.points[0], sel.points[1], 0], [sel.points[2], sel.points[3], 2]];
    return pts.map(([x, y, i]) => (
      <Circle
        key={i}
        name="ui"
        x={x}
        y={y}
        radius={7 / zoom}
        fill="#ffffff"
        stroke="#0f766e"
        strokeWidth={2 / zoom}
        draggable
        onDragMove={(e) => {
          const pts2 = [...sel.points];
          pts2[i] = e.target.x();
          pts2[i + 1] = e.target.y();
          setShapes(doc.shapes.map((s) => (s.id === sel.id ? { ...s, points: pts2 } : s)), false);
        }}
        onDragEnd={() => commit({ ...doc })}
      />
    ));
  };

  const editingShape = doc.shapes.find((s) => s.id === editing);
  const textArea = editingShape && (() => {
    const s = editingShape;
    const r = norm(s);
    const isCallout = s.type === "callout";
    const pad = isCallout ? 0 : textPad(s.props) * zy;
    const left = ((isCallout ? r.x + 12 : s.x) - view.x) * zx;
    const top = ((isCallout ? r.y + 10 : s.y) - view.y) * zy;
    const commitText = (value: string) => {
      setEditing(null);
      if (!value.trim() && s.type === "text") {
        setShapes(doc.shapes.filter((x) => x.id !== s.id));
        setSelected(null);
      } else setShapes(doc.shapes.map((x) => (x.id === s.id ? { ...x, text: value } : x)));
    };
    return (
      <textarea
        autoFocus
        ref={(el) => {
          if (el && document.activeElement !== el) setTimeout(() => el.focus(), 0);
        }}
        className="text-editor"
        defaultValue={s.text}
        style={{
          left,
          top,
          width: isCallout ? (r.w - 24) * zx : undefined,
          height: isCallout ? (r.h - 20) * zy : undefined,
          minWidth: 60,
          fontSize: s.props.fontSize * zy,
          fontFamily: "Segoe UI, sans-serif",
          fontWeight: s.props.bold ? 700 : 400,
          color: s.props.textColor,
          padding: pad,
          background: !isCallout && s.props.fill ? s.props.fill : undefined,
          borderRadius: !isCallout && s.props.fill ? s.props.radius * zy : undefined,
          whiteSpace: isCallout ? "pre-wrap" : "pre",
        }}
        onInput={(e) => {
          const el = e.currentTarget;
          if (!isCallout) {
            el.style.width = "0px";
            el.style.width = `${el.scrollWidth + 8}px`;
            el.style.height = "0px";
            el.style.height = `${el.scrollHeight}px`;
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Enter" && e.ctrlKey)) commitText(e.currentTarget.value);
        }}
        onBlur={(e) => commitText(e.currentTarget.value)}
      />
    );
  })();

  const toolStyles = useMemo(() => styles.filter((s) => s.tool === activeType), [styles, activeType]);
  const has = (k: string) => {
    const map: Record<ShapeType, string[]> = {
      arrow: ["stroke", "width", "shadow", "head", "opacity"],
      line: ["stroke", "width", "shadow", "opacity"],
      pen: ["stroke", "width", "shadow", "opacity"],
      rect: ["stroke", "fill", "width", "radius", "shadow", "opacity"],
      ellipse: ["stroke", "fill", "width", "shadow", "opacity"],
      text: ["textColor", "fill", "fontSize", "radius", "bold", "shadow", "opacity"],
      callout: ["stroke", "fill", "width", "radius", "textColor", "fontSize", "bold", "shadow"],
      highlight: ["fill", "opacity"],
      step: ["fill", "textColor", "fontSize", "shadow"],
      blur: ["width"],
    };
    return activeType ? map[activeType].includes(k) : false;
  };

  const colorRow = (k: "stroke" | "fill" | "textColor", allowNone: boolean) => (
    <div className="swatches">
      {allowNone && <button className={`swatch none ${!activeProps![k] ? "on" : ""}`} title={t("ed_none")} onClick={() => setProp(k, "")} />}
      {COLORS.map((c) => (
        <button key={c} className={`swatch ${activeProps![k] === c ? "on" : ""}`} style={{ background: c }} onClick={() => setProp(k, c)} />
      ))}
      <label className="swatch custom" title="#RRGGBB">
        <input type="color" value={activeProps![k] || "#000000"} onChange={(e) => setProp(k, e.target.value, false)} onBlur={(e) => setProp(k, e.target.value)} />
      </label>
    </div>
  );

  const slider = (k: "width" | "fontSize" | "radius" | "opacity", label: Key, min: number, max: number, step = 1) => (
    <div className="prop">
      <span style={{ width: 86 }}>{t(label)}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={activeProps![k] as number}
        onChange={(e) => setProp(k, Number(e.target.value), false)}
        onPointerUp={(e) => setProp(k, Number((e.target as HTMLInputElement).value))}
      />
      <span style={{ width: 30, textAlign: "right" }}>{k === "opacity" ? Math.round((activeProps![k] as number) * 100) : activeProps![k]}</span>
    </div>
  );

  const stageW = Math.max(1, Math.round(out.w * zoom));
  const stageH = Math.max(1, Math.round(out.h * zoom));
  const cd = cropDraft ? { x: Math.min(cropDraft.x, cropDraft.x + cropDraft.w), y: Math.min(cropDraft.y, cropDraft.y + cropDraft.h), w: Math.abs(cropDraft.w), h: Math.abs(cropDraft.h) } : null;

  return (
    <div className="aurora">
      <div className="editor">
        <TitleBar title={`QuickSnag — ${t("edit")}`}>
          <div className="inline" style={{ marginLeft: 12 }}>
            <button className="icon-btn" title={t("ed_undo")} disabled={!past.length} onClick={undo}>
              <Icon name="undo" />
            </button>
            <button className="icon-btn" title={t("ed_redo")} disabled={!future.length} onClick={redo}>
              <Icon name="redo" />
            </button>
            <button className="icon-btn" title={t("ed_fit_window")} disabled={!image} onClick={fitWindow}>
              <Icon name="fitwin" />
            </button>
            <button className="icon-btn" title={t("save_as")} aria-label={t("save_as")} disabled={!image} onClick={saveAs}>
              <Icon name="download" />
            </button>
            <button className="btn" onClick={() => save(false)} disabled={!image}>
              <Icon name="save" size={16} /> {t("ed_save")}
            </button>
            <button className="btn primary" onClick={() => save(true)} disabled={!image}>
              <Icon name="copy" size={16} /> {t("ed_save_copy")}
            </button>
          </div>
        </TitleBar>
        <div className="ed-body">
          <div className="ed-tools">
            <div className="ed-tools-list">
              {TOOLS.map((x, i) => (
                <div key={x.tool} style={{ display: "contents" }}>
                  {(i === 1 || i === 9) && <hr />}
                  <button
                    className={`icon-btn ${tool === x.tool ? "on" : ""}`}
                    title={t(x.label)}
                    onClick={() => {
                      setTool(x.tool);
                      if (x.tool !== "select") setSelected(null);
                    }}
                  >
                    <Icon name={x.icon} />
                  </button>
                </div>
              ))}
            </div>
            <hr />
            <button className="icon-btn" title={t("ed_open_history")} aria-label={t("ed_open_history")} onClick={() => showMain("history")}>
              <img src="/icon.png" alt="" width={22} height={22} />
            </button>
            <button className="icon-btn" title={t("settings")} aria-label={t("settings")} onClick={() => showMain("settings")}>
              <Icon name="settings" />
            </button>
          </div>
          <div
            className="ed-canvas"
            ref={canvasBox}
            onWheel={(e) => {
              if (!e.ctrlKey) return;
              setZoom((z) => Math.max(0.05, Math.min(8, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))));
            }}
          >
            {image && (
              <div className="stage-wrap" style={{ cursor: tool === "select" ? "default" : tool === "text" ? "text" : "crosshair" }}>
                <Stage ref={stage} width={stageW} height={stageH} scaleX={zx} scaleY={zy} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp}>
                  <Layer ref={layer} offsetX={view.x} offsetY={view.y}>
                    <KImage name="bg" image={image} x={0} y={0} width={size.w} height={size.h} />
                    {doc.shapes.map((s) => <Fragment key={s.id}>{renderShape(s)}</Fragment>)}
                    {draft && renderShape(draft, true)}
                    {endpointHandles()}
                    {cd && (
                      <>
                        <KRect name="ui" x={view.x} y={view.y} width={view.w} height={view.h} fill="rgba(0,0,0,.45)" listening={false} />
                        <KImage name="ui" image={image} x={cd.x} y={cd.y} width={cd.w} height={cd.h} crop={{ x: cd.x, y: cd.y, width: cd.w, height: cd.h }} listening={false} />
                        <KRect name="ui" x={cd.x} y={cd.y} width={cd.w} height={cd.h} stroke="#19c2ad" strokeWidth={2 / zoom} dash={[6 / zoom, 4 / zoom]} listening={false} />
                      </>
                    )}
                    <Transformer
                      ref={tr}
                      name="ui"
                      rotateEnabled={false}
                      ignoreStroke
                      anchorSize={9}
                      anchorStroke="#0f766e"
                      borderStroke="#0f766e"
                      boundBoxFunc={(o, n) => (n.width < 6 || n.height < 6 ? o : n)}
                    />
                  </Layer>
                </Stage>
                {textArea}
              </div>
            )}
          </div>
          <div className="ed-side">
            {image && (
              <div className="img-size">
                <h4>{t("ed_image_size")}</h4>
                <div className="size-row">
                  <label>
                    <span>{t("ed_w")}</span>
                    {sizeInput("w")}
                  </label>
                  <span className="x">×</span>
                  <label>
                    <span>{t("ed_h")}</span>
                    {sizeInput("h")}
                  </label>
                  <span className="unit">px</span>
                </div>
                <label className="prop" style={{ justifyContent: "flex-start" }}>
                  <input
                    type="checkbox"
                    checked={keepRatio}
                    onChange={(e) => {
                      setKeepRatio(e.target.checked);
                      if (e.target.checked && doc.resize) commitSize(doc.resize.w, Math.round(doc.resize.w / (view.w / view.h)));
                    }}
                  />{" "}
                  {t("ed_keep_ratio")}
                </label>
                {doc.resize && (
                  <small className="size-note">
                    {t("ed_original")} : {Math.round(view.w)} × {Math.round(view.h)} ·{" "}
                    <button className="link" onClick={() => commitSize(view.w, view.h)}>
                      {t("ed_restore")}
                    </button>
                  </small>
                )}
              </div>
            )}
            {tool === "crop" ? (
              <>
                <h4>{t("ed_crop")}</h4>
                {cd && (
                  <p>
                    {cd.w} × {cd.h}
                  </p>
                )}
                <div className="inline">
                  <button className="btn primary" disabled={!cd} onClick={applyCrop}>
                    <Icon name="check" size={16} /> {t("ed_apply_crop")}
                  </button>
                  {doc.crop && (
                    <button className="btn" onClick={resetCrop}>
                      {t("reset")}
                    </button>
                  )}
                </div>
              </>
            ) : activeProps && activeType ? (
              <>
                {has("stroke") && (
                  <>
                    <h4>{t("ed_stroke")}</h4>
                    {colorRow("stroke", activeType === "rect" || activeType === "ellipse" || activeType === "callout")}
                  </>
                )}
                {has("fill") && (
                  <>
                    <h4>{t("ed_fill")}</h4>
                    {colorRow("fill", activeType !== "highlight" && activeType !== "step")}
                  </>
                )}
                {has("textColor") && (
                  <>
                    <h4>{t("ed_text_color")}</h4>
                    {colorRow("textColor", false)}
                  </>
                )}
                <h4>{t(TOOLS.find((x) => x.tool === activeType)!.label)}</h4>
                {has("width") && slider("width", activeType === "blur" ? "ed_blur" : "ed_width", activeType === "blur" ? 4 : 1, activeType === "blur" ? 40 : 30)}
                {has("fontSize") && slider("fontSize", activeType === "step" ? "ed_size" : "ed_font", 10, 120)}
                {has("radius") && slider("radius", "ed_radius", 0, 40)}
                {has("opacity") && slider("opacity", "ed_opacity", 0.1, 1, 0.05)}
                {has("head") && (
                  <div className="prop">
                    <span>{t("ed_head")}</span>
                    <div className="seg">
                      <button className={activeProps.head === "end" ? "on" : ""} onClick={() => setProp("head", "end")}>
                        {t("ed_head_end")}
                      </button>
                      <button className={activeProps.head === "both" ? "on" : ""} onClick={() => setProp("head", "both")}>
                        {t("ed_head_both")}
                      </button>
                    </div>
                  </div>
                )}
                {has("bold") && (
                  <label className="prop" style={{ justifyContent: "flex-start" }}>
                    <input type="checkbox" checked={activeProps.bold} onChange={(e) => setProp("bold", e.target.checked)} /> {t("ed_bold")}
                  </label>
                )}
                {has("shadow") && (
                  <div className="prop" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
                    <span>{t("ed_shadow")}</span>
                    <div className="seg shadow-seg">
                      {(["ed_shadow_0", "ed_shadow_1", "ed_shadow_2", "ed_shadow_3"] as const).map((k, lvl) => (
                        <button key={k} className={Number(activeProps.shadow) === lvl ? "on" : ""} onClick={() => setProp("shadow", lvl)}>
                          {t(k)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {sel && (
                  <div className="inline" style={{ marginTop: 8 }}>
                    <button
                      className="icon-btn"
                      title={t("ed_front")}
                      onClick={() => setShapes([...doc.shapes.filter((s) => s.id !== sel.id), sel])}
                    >
                      <Icon name="front" />
                    </button>
                    <button className="icon-btn" title={t("ed_back")} onClick={() => setShapes([sel, ...doc.shapes.filter((s) => s.id !== sel.id)])}>
                      <Icon name="back" />
                    </button>
                    <button
                      className="icon-btn"
                      title={t("ed_delete")}
                      onClick={() => {
                        setShapes(doc.shapes.filter((s) => s.id !== sel.id));
                        setSelected(null);
                      }}
                    >
                      <Icon name="trash" />
                    </button>
                  </div>
                )}

                <h4>{t("ed_styles")}</h4>
                <div className="style-list">
                  {toolStyles.length === 0 && <small style={{ color: "var(--muted)" }}>{t("ed_no_styles")}</small>}
                  {toolStyles.map((st) => {
                    const sp = fixProps({ ...BASE, ...(st.props as Partial<Props>) });
                    return (
                      <div key={st.id} className="style-item" onClick={() => applyStyle(st)}>
                        <svg className="prev" viewBox="0 0 44 26">
                          {activeType === "text" ? (
                            <text x="4" y="19" fontSize="16" fontWeight={sp.bold ? 700 : 400} fill={sp.textColor}>
                              Aa
                            </text>
                          ) : activeType === "arrow" || activeType === "line" || activeType === "pen" ? (
                            <line x1="4" y1="20" x2="38" y2="6" stroke={sp.stroke} strokeWidth={Math.min(6, sp.width)} strokeLinecap="round" />
                          ) : (
                            <rect x="4" y="4" width="36" height="18" rx={Math.min(8, sp.radius)} fill={sp.fill || "none"} stroke={sp.stroke || "none"} strokeWidth={Math.min(4, sp.width)} opacity={sp.opacity} />
                          )}
                        </svg>
                        <span className="name">{st.name}</span>
                        <button
                          className="icon-btn"
                          title={t("ed_delete_style")}
                          onClick={(e) => {
                            e.stopPropagation();
                            invoke("delete_style", { id: st.id }).then(reloadStyles);
                          }}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </div>
                    );
                  })}
                </div>
                {styleName === null ? (
                  <button className="btn small" style={{ marginTop: 8 }} onClick={() => setStyleName("")}>
                    <Icon name="plus" size={14} /> {t("ed_save_style")}
                  </button>
                ) : (
                  <div className="inline" style={{ marginTop: 8 }}>
                    <input
                      className="field wide"
                      autoFocus
                      placeholder={t("ed_style_name")}
                      value={styleName}
                      onChange={(e) => setStyleName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") saveStyle();
                        if (e.key === "Escape") setStyleName(null);
                      }}
                    />
                    <button className="icon-btn" onClick={saveStyle}>
                      <Icon name="check" size={16} />
                    </button>
                  </div>
                )}
              </>
            ) : (
              <small style={{ color: "var(--muted)" }}>{t("ed_select")}</small>
            )}
          </div>
        </div>
        {tabs.length > 0 && (
          <div className="ed-tabs">
            {tabs.map((tb) => (
              <div key={tb.id} className={`ed-tab ${tb.id === id ? "on" : ""}`} onClick={() => openTab(tb.id)} title={tabDirty(tb) ? t("ed_tab_unsaved") : undefined}>
                <img src={tb.thumb} alt="" draggable={false} />
                {tabDirty(tb) && <span className="dot" />}
                <button
                  className="x"
                  title={t("close")}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tb.id);
                  }}
                >
                  <Icon name="x" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="ed-status">
          <span>
            {view.w} × {view.h}
          </span>
          <span>{Math.round(zoom * 100)} %</span>
          <button className="btn small ghost" onClick={() => fit()}>
            {t("ed_zoom_fit")}
          </button>
          <button className="btn small ghost" onClick={() => setZoom(1)}>
            100 %
          </button>
          <div style={{ flex: 1 }} />
          {dirty && <span>●</span>}
        </div>
      </div>
      {flash && <div className={`flash ${flash.err ? "err" : ""}`}>{flash.text}</div>}
    </div>
  );
}
