import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, currentMonitor, LogicalSize, LogicalPosition } from "@tauri-apps/api/window";
import { message, save as saveDialog } from "@tauri-apps/plugin-dialog";
import Konva from "konva";
import { Stage, Layer, Image as KImage, Rect as KRect, Ellipse, Line, Text, Group, Circle, Shape as KShape, Transformer } from "react-konva";
import { loadSettings, type Entry, type Style } from "./api";
import { t, errText, type Key } from "./i18n";
import { Icon } from "./icons";
import { TitleBar } from "./MainWindow";
import { addAsset, assetOf, drawLens, LensLink, placeLens, readPicture, SpotDim, stampAnchor, StampIcon, StampShape, STAMPS, usedAssets, type Stamp } from "./EditorExtras";
import { boxOf, GLOW_MS, pickText, TextCard, TextFrame, TextGlow, useImageText, type Box } from "./EditorText";
import { Card, ColorAdd, Line as Field, Seg, Slider } from "./EditorControls";

// ---------- Colonne de droite ----------

const SIDE = { key: "editor-side", base: 296, min: 240, max: 640 };
/** Largeur permise : l'image garde toujours au moins la moitié de la fenêtre. */
const sideWidth = (w: number) => Math.round(Math.max(SIDE.min, Math.min(SIDE.max, window.innerWidth / 2, w)));

// ---------- Modèle ----------

type Tool = "select" | "arrow" | "curve" | "line" | "rect" | "ellipse" | "text" | "callout" | "highlight" | "step" | "stamp" | "image" | "blur" | "spotlight" | "magnifier" | "pen" | "crop";
type ShapeType = Exclude<Tool, "select" | "crop">;

type Dash = "solid" | "dash" | "dot";

/** Forme du bout des flèches. */
const TIPS = ["triangle", "open", "stealth", "circle", "bar"] as const;
type Tip = (typeof TIPS)[number];

export type Props = {
  /** Trait ou contour (vide = aucun). */
  stroke: string;
  fill: string;
  width: number;
  fontSize: number;
  /** Ombre : 0 aucune, 1 légère, 2 moyenne, 3 forte (anciennes annotations : vrai / faux). */
  shadow: number;
  opacity: number;
  head: "end" | "both";
  tip: Tip;
  radius: number;
  textColor: string;
  bold: boolean;
  dash: Dash;
  font: string;
  italic: boolean;
  underline: boolean;
  align: "left" | "center" | "right";
  /** Marge autour du texte : 0 serrée (celle des anciennes annotations), 1 normale, 2 large. */
  pad: number;
  /** Outil Flou : pixels, ou masque opaque dont rien ne peut être retrouvé. */
  mask: "pixel" | "solid";
  /** Projecteur et loupe : ovale plutôt que rectangle. */
  round: boolean;
  /** Agrandissement de la loupe. */
  zoomBy: number;
  stamp: Stamp;
};

/** Textes : `w` = largeur choisie (0 : le cadre suit le texte). */
export type Shape = {
  id: string;
  type: ShapeType;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Traits et flèches : [x1, y1, x2, y2], suivis des deux points de courbure d'une flèche courbée ; crayon : suite de points ; bulle : pointe [x, y] ;
   *  loupe : centre de la zone agrandie. */
  points: number[];
  text: string;
  /** Image insérée (voir EditorExtras). */
  asset?: string;
  props: Props;
};

type ColorKey = "stroke" | "fill" | "textColor";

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
const BASE: Props = { stroke: VIOLET, fill: "", width: 5, fontSize: 28, shadow: 1, opacity: 1, head: "end", tip: "triangle", radius: 6, textColor: VIOLET, bold: true, dash: "solid", font: "Segoe UI", italic: false, underline: false, align: "left", pad: 1, mask: "pixel", round: false, zoomBy: 2, stamp: "check" };

const DEFAULTS: Record<ShapeType, Partial<Props>> = {
  arrow: { stroke: ORANGE, width: 6 },
  curve: { stroke: ORANGE, width: 6 },
  line: { stroke: VIOLET, width: 4 },
  rect: { stroke: ORANGE, width: 4, fill: "" },
  ellipse: { stroke: ORANGE, width: 4, fill: "" },
  text: { textColor: "#ffffff", fontSize: 20, fill: VIOLET, stroke: "", width: 2, radius: 6, shadow: 0 },
  callout: { stroke: VIOLET, width: 3, fill: "#ffffff", textColor: "#1a2230", fontSize: 18, radius: 12, bold: false },
  highlight: { fill: "#fde047", opacity: 0.45, shadow: 0 },
  step: { fill: VIOLET, textColor: "#ffffff", fontSize: 22 },
  blur: { width: 20, shadow: 0, fill: "#111827" },
  pen: { stroke: VIOLET, width: 4, shadow: 0 },
  stamp: { fill: "", stroke: "", fontSize: 48 },
  image: { stroke: "", width: 2, radius: 0, shadow: 0 },
  spotlight: { stroke: "", fill: "#111827", opacity: 0.6, radius: 8, shadow: 0 },
  magnifier: { stroke: ORANGE, width: 4, round: true, radius: 12, shadow: 2 },
};

const COLORS = ["#e11d48", "#f97316", "#facc15", "#22c55e", "#0f766e", "#0ea5e9", "#6366f1", "#7c3aed", "#111827", "#6b7280", "#ffffff"];

/** Polices proposées en tête de liste, si elles sont installées. */
const FONTS = ["Segoe UI", "Arial", "Calibri", "Verdana", "Georgia", "Times New Roman", "Consolas", "Comic Sans MS", "Impact"];

const TOOLS: { tool: Tool; icon: string; key: string; label: Key }[] = [
  { tool: "select", icon: "pointer", key: "v", label: "ed_select" },
  { tool: "arrow", icon: "arrow", key: "a", label: "ed_arrow" },
  { tool: "curve", icon: "curve", key: "u", label: "ed_curve" },
  { tool: "line", icon: "line", key: "l", label: "ed_line" },
  { tool: "rect", icon: "rect", key: "r", label: "ed_rect" },
  { tool: "ellipse", icon: "ellipse", key: "e", label: "ed_ellipse" },
  { tool: "text", icon: "text", key: "t", label: "ed_text" },
  { tool: "callout", icon: "callout", key: "b", label: "ed_callout" },
  { tool: "highlight", icon: "highlight", key: "h", label: "ed_highlight" },
  { tool: "step", icon: "step", key: "n", label: "ed_step" },
  { tool: "stamp", icon: "stamp", key: "k", label: "ed_stamp" },
  { tool: "image", icon: "image", key: "i", label: "ed_image" },
  { tool: "blur", icon: "blur", key: "f", label: "ed_blur" },
  { tool: "spotlight", icon: "spotlight", key: "s", label: "ed_spotlight" },
  { tool: "magnifier", icon: "magnifier", key: "m", label: "ed_magnifier" },
  { tool: "pen", icon: "pen", key: "p", label: "ed_pen" },
  { tool: "crop", icon: "crop", key: "c", label: "ed_crop" },
];

/** Formes définies par leurs deux bouts. */
const ENDS: string[] = ["arrow", "curve", "line"];

/** Type sous lequel un style est enregistré : les deux flèches partagent les leurs. */
const styleTool = (type: string | null) => (type === "curve" ? "arrow" : type);

/** Formes que la touche Maj rend carrées ou rondes. */
const SQUARE: string[] = ["rect", "ellipse", "highlight", "blur", "spotlight", "magnifier"];

const uid = () => Math.random().toString(36).slice(2, 10);

/** Police choisie, avec Segoe UI en secours si elle n'est pas installée sur ce PC. */
const fontOf = (p: Props) => `"${(p.font || "Segoe UI").replace(/["\\]/g, "")}", "Segoe UI", sans-serif`;
const fontStyleOf = (p: Props) => `${p.italic ? "italic " : ""}${p.bold ? "bold" : "normal"}`;

/** Marges entre le texte et le bord de son fond ou de son contour. */
function textPad(p: Props) {
  if (!p.fill && !p.stroke) return { x: 0, y: 0 };
  const [kx, ky] = [[0.3, 0.3], [0.7, 0.4], [1.1, 0.7]][p.pad] ?? [0.7, 0.4];
  return { x: Math.round(p.fontSize * kx), y: Math.round(p.fontSize * ky) };
}
function calloutPad(p: Props) {
  if (p.pad === 0) return { x: 12, y: 10 };
  return p.pad === 2 ? { x: Math.max(22, Math.round(p.fontSize * 1.3)), y: 16 } : { x: Math.max(14, Math.round(p.fontSize * 0.8)), y: 10 };
}

/** Dimensions d'un texte et de son cadre. */
function textBox(s: Shape) {
  const p = s.props;
  const pad = textPad(p);
  const n = new Konva.Text({
    text: s.text || t("ed_text_placeholder"),
    fontSize: p.fontSize,
    lineHeight: 1.25,
    fontFamily: fontOf(p),
    fontStyle: fontStyleOf(p),
    ...(s.w > 0 ? { width: Math.max(1, s.w - pad.x * 2) } : {}),
  });
  const iw = n.width();
  const ih = n.height();
  n.destroy();
  return { pad, iw, ih, w: iw + pad.x * 2, h: ih + pad.y * 2 };
}

/** Pointillés proportionnels à l'épaisseur du trait. */
const dashPattern = (p: Props) =>
  p.dash === "dash" ? [Math.max(6, p.width * 3), Math.max(4, p.width * 2)] : p.dash === "dot" ? [0.01, Math.max(3, p.width * 2)] : undefined;
const dashOf = (p: Props) => {
  const d = dashPattern(p);
  return d ? { dash: d, lineCap: (p.dash === "dot" ? "round" : "butt") as "round" | "butt" } : {};
};

/** Réglages d'outil retenus d'une session à l'autre (clé renouvelée quand les valeurs d'origine changent). */
const toolKey = (tool: string) => `qs-tool${tool === "text" ? 4 : 3}-${tool}`;

/** Remet au format actuel les réglages d'anciennes annotations ou d'anciens styles, sans changer leur aspect. */
function fixProps(type: string, p: Partial<Props>): Props {
  const next = { ...BASE, ...p };
  const sh = (p as { shadow?: unknown }).shadow;
  if (typeof sh === "boolean") next.shadow = sh ? 2 : 0;
  if (p.dash === undefined) {
    next.pad = 0;
    // Les textes n'avaient pas de contour : la couleur enregistrée n'était pas utilisée.
    if (type === "text") Object.assign(next, { stroke: "", width: 2 });
    if (type === "blur") next.fill = "#111827";
  }
  return next;
}

function toolDefaults(tool: ShapeType): Props {
  try {
    const saved = JSON.parse(localStorage.getItem(toolKey(tool)) ?? "null");
    if (saved) return fixProps(tool, { ...BASE, ...DEFAULTS[tool], ...saved });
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

/** Contour en tirets ou en points d'une bulle : bord de la bulle hors de la pointe, puis bord de la pointe hors
 *  de la bulle, pour que les points restent entiers et que rien ne traverse la jonction. */
function calloutDashed(c: CanvasRenderingContext2D, ctx: Konva.Context, s: Shape, dash: number[]) {
  const p = s.props;
  for (const [part, other] of [["box", "tail"], ["tail", "box"]] as const) {
    c.save();
    calloutPath(ctx, s, other);
    c.rect(-1e5, -1e5, 2e5, 2e5);
    c.clip("evenodd");
    calloutPath(ctx, s, part);
    c.lineWidth = p.width;
    c.lineJoin = "round";
    c.lineCap = p.dash === "dot" ? "round" : "butt";
    c.setLineDash(dash);
    c.strokeStyle = p.stroke;
    c.stroke();
    c.restore();
  }
}

/** Type de trait dans l'aperçu d'un style. */
const svgDash = (p: Props) => {
  const q = { ...p, width: Math.min(4, p.width) };
  return p.dash === "solid" ? {} : { strokeDasharray: dashPattern(q)!.join(" "), strokeLinecap: dashOf(q).lineCap };
};

/** Tracé d'un bout de flèche qui pointe vers la droite, son extrémité en (0, 0). */
function tipShape(tip: Tip, width: number): { points: [number, number][]; closed: boolean; radius: number } {
  const l = width * 3 + 6;
  const h = l / 2;
  if (tip === "circle") return { points: [], closed: true, radius: width + 3 };
  if (tip === "bar") return { points: [[0, -h], [0, h]], closed: false, radius: 0 };
  if (tip === "open") return { points: [[-l * 0.85, -h], [0, 0], [-l * 0.85, h]], closed: false, radius: 0 };
  if (tip === "stealth") return { points: [[0, 0], [-l * 1.2, -h], [-l * 0.75, 0], [-l * 1.2, h]], closed: true, radius: 0 };
  return { points: [[0, 0], [-l, -h], [-l, h]], closed: true, radius: 0 };
}

/** Flèche courbée qu'on vient de tracer : un arc léger, bombé vers le haut. */
function bend(x1: number, y1: number, x2: number, y2: number) {
  const k = x2 < x1 ? -0.15 : 0.15;
  const [dx, dy] = [x2 - x1, y2 - y1];
  const at = (u: number) => [x1 + dx * u + dy * k, y1 + dy * u - dx * k];
  return [x1, y1, x2, y2, ...at(1 / 3), ...at(2 / 3)];
}

/** Déplace un bout (`i` : 0 ou 2) d'une flèche courbée : la courbe tourne et s'étire avec lui. */
function moveEnd(pts: number[], i: number, x: number, y: number) {
  const [ox, oy] = [pts[2 - i], pts[3 - i]];
  const [ax, ay, bx, by] = [pts[i] - ox, pts[i + 1] - oy, x - ox, y - oy];
  const d = ax * ax + ay * ay;
  const next = [...pts];
  next[i] = x;
  next[i + 1] = y;
  // Bouts confondus : plus de direction, les points de courbure restent où ils sont.
  if (d < 1 || bx * bx + by * by < 1) return next;
  const [re, im] = [(ax * bx + ay * by) / d, (ax * by - ay * bx) / d];
  for (const j of [4, 6]) {
    const [px, py] = [pts[j] - ox, pts[j + 1] - oy];
    next[j] = ox + px * re - py * im;
    next[j + 1] = oy + px * im + py * re;
  }
  return next;
}

/** Courbe de Bézier qui passe par les deux points de courbure, au tiers et aux deux tiers. */
function bezier(p: number[]) {
  const c = (a: number, q: number, r: number, b: number) => (18 * q - 9 * r - 5 * a + 2 * b) / 6;
  const [x1, y1, x2, y2, ax, ay, bx, by] = p;
  return [x1, y1, c(x1, ax, bx, x2), c(y1, ay, by, y2), c(x2, bx, ax, x1), c(y2, by, ay, y1), x2, y2];
}

/** Direction d'arrivée au bout de la courbe, prise sur la longueur `len` de la pointe : celle-ci reste
 *  dans l'axe du trait même quand il tourne serré. */
function endAngle(b: number[], len: number) {
  const [ex, ey] = [b[6], b[7]];
  let [x, y] = [b[0], b[1]];
  for (let i = 1; i <= 60; i++) {
    const [t1, u] = [1 - i / 60, i / 60];
    const w = [u ** 3, 3 * u * u * t1, 3 * u * t1 * t1, t1 ** 3];
    x = w[0] * b[0] + w[1] * b[2] + w[2] * b[4] + w[3] * b[6];
    y = w[0] * b[1] + w[1] * b[3] + w[2] * b[5] + w[3] * b[7];
    if (Math.hypot(ex - x, ey - y) >= len) break;
  }
  return Math.atan2(ey - y, ex - x);
}

/** Dessine la flèche entière dans une même forme : l'ombre et l'opacité restent uniformes. */
function drawArrow(ctx: Konva.Context, shape: Konva.Shape, s: Shape) {
  const [x1, y1, x2, y2] = s.points;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  const b = s.type === "curve" ? bezier(s.points) : null;
  if (b) ctx.bezierCurveTo(b[2], b[3], b[4], b[5], x2, y2);
  else ctx.lineTo(x2, y2);
  ctx.strokeShape(shape);
  // Le bout reste plein, même quand le trait est en tirets ou en points.
  const dashed = shape.dashEnabled();
  shape.attrs.dashEnabled = false;
  ctx.setLineDash([]);
  const a = Math.atan2(y2 - y1, x2 - x1);
  const g = tipShape(s.props.tip, s.props.width);
  const len = s.props.width * 2 + 4;
  const ends: [number, number, number][] = [[x2, y2, b ? endAngle(b, len) : a]];
  if (s.props.head === "both") ends.push([x1, y1, b ? endAngle([b[6], b[7], b[4], b[5], b[2], b[3], b[0], b[1]], len) : a + Math.PI]);
  for (const [x, y, angle] of ends) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    if (g.radius) ctx.arc(0, 0, g.radius, 0, Math.PI * 2, false);
    g.points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    if (g.closed) {
      ctx.closePath();
      ctx.fillStrokeShape(shape);
    } else ctx.strokeShape(shape);
    ctx.restore();
  }
  shape.attrs.dashEnabled = dashed;
}

/** Aperçu d'une flèche dans la barre de droite, avec les mêmes tracés que sur l'image. */
function ArrowPreview({ tip, both, width, x1, x2, y }: { tip: Tip; both?: boolean; width: number; x1: number; x2: number; y: number }) {
  const g = tipShape(tip, width);
  const end = (x: number, flip: boolean) => (
    <g transform={`translate(${x} ${y})${flip ? " rotate(180)" : ""}`} fill={g.closed ? "currentColor" : "none"} strokeDasharray="none">
      {g.radius ? <circle r={g.radius} /> : <path d={`M${g.points.map((q) => q.join(" ")).join("L")}${g.closed ? "Z" : ""}`} />}
    </g>
  );
  return (
    <g stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round">
      <path d={`M${x1} ${y}H${x2}`} />
      {end(x2, false)}
      {both && end(x1, true)}
    </g>
  );
}

/** Prochain numéro : un de plus que le plus grand déjà posé. */
const nextStep = (shapes: Shape[]) => Math.max(0, ...shapes.filter((s) => s.type === "step").map((s) => parseInt(s.text, 10) || 0)) + 1;

/** Point ramené à un angle multiple de 45° autour de (x0, y0). */
function snap45(x0: number, y0: number, x: number, y: number) {
  const a = (Math.round(Math.atan2(y - y0, x - x0) / (Math.PI / 4)) * Math.PI) / 4;
  const d = (x - x0) * Math.cos(a) + (y - y0) * Math.sin(a);
  return { x: x0 + d * Math.cos(a), y: y0 + d * Math.sin(a) };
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
  const [tool, setTool] = useState<Tool>("select");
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
    before.current = null;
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
      const d = await invoke<{ id: string; width: number; height: number; annotations: (Doc & { assets?: Record<string, string> }) | null }>("editor_load", { id: captureId });
      const { assets = {}, ...saved } = d.annotations ?? { shapes: [], crop: null };
      await Promise.all(Object.entries(assets).map(([k, src]) => addAsset(src, k).catch(() => null)));
      const im = new window.Image();
      im.crossOrigin = "anonymous";
      im.onload = () => {
        const loaded: Doc =
          Array.isArray(saved.shapes)
            ? { ...saved, shapes: saved.shapes.map((x) => ({ ...x, props: fixProps(x.type, x.props) })) }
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

  /** Question avant de fermer une capture modifiée. Les boutons disent ce qu'ils font, un simple « Non » était ambigu. */
  const askSave = async (): Promise<"save" | "discard" | "cancel"> => {
    const yes = t("ed_save");
    const no = t("ed_discard");
    const r = await message(t("ed_unsaved"), { kind: "warning", title: "QuickSnag", buttons: { yes, no, cancel: t("cancel") } });
    return r === yes ? "save" : r === no ? "discard" : "cancel";
  };

  /** Enregistre une capture ouverte, en l'affichant d'abord si besoin. Faux si l'enregistrement a échoué. */
  const saveTab = async (captureId: string) => {
    openRef.current(captureId);
    await new Promise((r) => setTimeout(r, 100));
    const ok = await saveRef.current(true);
    await new Promise((r) => setTimeout(r, 50));
    return ok;
  };

  const closeTab = async (captureId: string) => {
    const tb = tabs.find((x) => x.id === captureId);
    if (!tb) return;
    if (tabDirty(tb)) {
      const choice = await askSave();
      if (choice === "cancel") return;
      if (choice === "save") {
        // L'état a changé pendant l'enregistrement : on repart de la version à jour.
        if (await saveTab(captureId)) closeRef.current(captureId);
        return;
      }
    }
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
  const closeRef = useRef(closeTab);
  closeRef.current = closeTab;
  const unsavedRef = useRef<string[]>([]);
  unsavedRef.current = tabs.filter(tabDirty).map((x) => x.id);

  useEffect(() => {
    if (id) load(id);
    const uns = [
      listen<string>("editor-open", (e) => {
        // Chaque image ouverte commence avec l'outil Sélection, même si un autre servait sur la précédente.
        setTool("select");
        openRef.current(e.payload);
      }),
      listen("styles-changed", reloadStyles),
    ];
    reloadStyles();
    const win = getCurrentWindow();
    // Les annotations non enregistrées ne sont signalées qu'à la fermeture de l'éditeur.
    const unClose = win.onCloseRequested(async (ev) => {
      const unsaved = unsavedRef.current;
      if (!unsaved.length) return;
      ev.preventDefault();
      if (unsaved.length === 1) {
        const choice = await askSave();
        if (choice === "discard" || (choice === "save" && (await saveTab(unsaved[0])))) win.destroy();
        return;
      }
      const close = t("ed_close_anyway");
      const r = await message(t("ed_unsaved_many", { n: unsaved.length }), { kind: "warning", title: "QuickSnag", buttons: { ok: close, cancel: t("cancel") } });
      if (r === close) win.destroy();
    });
    return () => {
      uns.forEach((u) => u.then((f) => f()));
      unClose.then((f) => f());
    };
  }, []);

  const docRef = useRef(doc);
  docRef.current = doc;

  const reloadStyles = () => invoke<Style[]>("list_styles").then(setStyles);

  // Polices installées, lues une fois.
  const [fonts, setFonts] = useState<string[]>([]);
  useEffect(() => {
    invoke<string[]>("list_fonts").then(setFonts).catch(() => {});
  }, []);

  /** « Mes couleurs » : enregistrées comme des styles (tool = "color"), donc synchronisées une par une.
   *  L'identifiant vient de la couleur : ajoutée sur deux PC, elle n'apparaît qu'une fois. */
  const myColors = useMemo(() => styles.filter((s) => s.tool === "color" && /^#[0-9a-f]{6}$/.test(s.name)), [styles]);
  const addColor = async (hex: string) => {
    const name = hex.toLowerCase();
    if (COLORS.includes(name) || myColors.some((c) => c.name === name)) return;
    try {
      await invoke("save_style", { style: { id: `color-${name}`, name, tool: "color", props: {}, created_at: Date.now(), updated_at: 0, deleted: false } });
      reloadStyles();
    } catch (e) {
      setFlash({ text: errText(e), err: true });
    }
  };
  const removeColor = (c: Style) => invoke("delete_style", { id: c.id }).then(reloadStyles);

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
    // Taille sans les barres de défilement : l'image ajustée n'en a pas besoin.
    const z = Math.min(1, (box.offsetWidth - 48) / vw, (box.offsetHeight - 48) / vh);
    setZoom(Math.max(0.05, z));
  };

  // Largeur de la colonne de droite, gardée d'une ouverture à l'autre.
  const [side, setSide] = useState(() => Number(localStorage.getItem(SIDE.key)) || SIDE.base);
  const [sideDrag, setSideDrag] = useState<{ x: number; w: number; fitted: boolean } | null>(null);
  const storeSide = (w: number) => {
    setSide(w);
    localStorage.setItem(SIDE.key, String(w));
  };
  const fitZoom = () => {
    const box = canvasBox.current;
    return box ? Math.min(1, (box.offsetWidth - 48) / out.w, (box.offsetHeight - 48) / out.h) : 0;
  };
  const isFitted = () => Math.abs(zoom - fitZoom()) < 0.005;
  // Une image ajustée à la fenêtre le reste quand la colonne change de largeur.
  useLayoutEffect(() => {
    if (sideDrag?.fitted) setZoom(Math.max(0.05, fitZoom()));
  }, [side]);
  // Le geste est suivi dans toute la fenêtre : la souris va plus vite que le bord de la colonne.
  useEffect(() => {
    if (!sideDrag) return;
    const width = (e: MouseEvent) => sideWidth(sideDrag.w + sideDrag.x - e.clientX);
    const move = (e: MouseEvent) => setSide(width(e));
    const end = (e: MouseEvent) => {
      storeSide(width(e));
      setSideDrag(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
    };
  }, [sideDrag]);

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

  // Historique d'annulation. `before` garde l'état d'avant un geste continu (curseur, poignée, choix de couleur),
  // pour qu'« Annuler » revienne au début du geste.
  const before = useRef<Doc | null>(null);
  const commit = (next: Doc) => {
    const from = before.current ?? doc;
    before.current = null;
    if (JSON.stringify(from) !== JSON.stringify(next)) {
      setPast((p) => [...p.slice(-80), from]);
      setFuture([]);
    }
    setDoc(next);
  };
  const setShapes = (shapes: Shape[], push = true) => {
    if (push) return commit({ ...doc, shapes });
    before.current ??= doc;
    setDoc({ ...doc, shapes });
  };
  const undo = () => {
    before.current = null;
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
          // L'assombrissement est commun à tous les projecteurs de l'image.
          const shared = k === "opacity" && sel.type === "spotlight" && s.type === "spotlight";
          if (s.id !== sel.id && !shared) return s;
          const next = { ...s, props: { ...s.props, [k]: v } };
          if (s.type === "step" && k === "fontSize") {
            // Numéro : le cercle suit la taille du chiffre, autour du même centre.
            const d = (v as number) * 1.8;
            next.x = s.x + s.w / 2 - d / 2;
            next.y = s.y + s.h / 2 - d / 2;
            next.w = d;
            next.h = d;
          }
          if (s.type === "stamp" && k === "fontSize") {
            const d = v as number;
            Object.assign(next, { x: s.x + (s.w - d) / 2, y: s.y + (s.h - d) / 2, w: d, h: d });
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

  /** Avec l'outil tampon, le choix vaut pour le prochain tampon ; avec la sélection, il change celui qui est choisi. */
  const pickStamp = (stamp: Stamp) => {
    if (tool !== "stamp") return setProp("stamp", stamp);
    const p = { ...(toolProps.stamp ?? toolDefaults("stamp")), stamp };
    setToolProps((tp) => ({ ...tp, stamp: p }));
    localStorage.setItem(toolKey("stamp"), JSON.stringify(p));
    setSelected(null);
  };

  const applyStyle = (st: Style) => {
    const props = fixProps(st.tool, st.props as Partial<Props>);
    if (sel) setShapes(doc.shapes.map((s) => (s.id === sel.id ? { ...s, props } : s)));
    if (activeType) {
      setToolProps((tp) => ({ ...tp, [activeType]: props }));
      localStorage.setItem(toolKey(activeType), JSON.stringify(props));
    }
  };

  const saveStyle = async () => {
    if (!activeType || !activeProps || !styleName?.trim()) return;
    await invoke("save_style", { style: { id: "", name: styleName.trim(), tool: styleTool(activeType), props: activeProps, created_at: 0, updated_at: 0, deleted: false } });
    setStyleName(null);
    reloadStyles();
  };

  // Transformateur sur la forme sélectionnée (formes à cadre).
  useEffect(() => {
    const t2 = tr.current;
    if (!t2) return;
    // Cadre de sélection : formes à cadre (redimensionnables), textes et numéros (cadre seul, pour les déplacer).
    const framed = sel && editing !== sel.id && (tool === "select" || tool === sel.type) && ["rect", "ellipse", "highlight", "blur", "callout", "text", "step", "stamp", "image", "spotlight", "magnifier"].includes(sel.type);
    const node = framed ? stage.current?.findOne(`#${sel!.id}`) : null;
    t2.resizeEnabled(!!sel && sel.type !== "step");
    // Texte : seule la largeur se règle, la hauteur suit le nombre de lignes.
    t2.enabledAnchors(
      sel?.type === "text"
        ? ["middle-left", "middle-right"]
        : sel?.type === "stamp" || sel?.type === "image"
        ? ["top-left", "top-right", "bottom-left", "bottom-right"]
        : ["top-left", "top-center", "top-right", "middle-left", "middle-right", "bottom-left", "bottom-center", "bottom-right"],
    );
    t2.nodes(node ? [node] : []);
    t2.getLayer()?.batchDraw();
  }, [selected, doc, tool, editing]);

  // ---------- Souris ----------

  const pos = () => layer.current?.getRelativePointerPosition() ?? { x: 0, y: 0 };

  // Curseur au survol : main sur une poignée ronde, quatre flèches sur une annotation déplaçable. Sinon celui de
  // l'outil. Les poignées du cadre (Transformer) posent elles-mêmes leurs flèches de redimensionnement.
  const setCursor = (c: string) => {
    const box = stage.current?.container();
    if (box) box.style.cursor = c;
  };
  const hover = (e: Konva.KonvaEventObject<MouseEvent>) => {
    if (e.evt.buttons) return;
    const node = e.target.findAncestor((n: Konva.Node) => n.draggable(), true);
    setCursor(!node || node.getParent() === tr.current ? "" : node.hasName("handle") ? "grab" : "move");
  };
  useEffect(() => setCursor(""), [tool, id]);

  // ---------- Texte de l'image (outil Sélection) ----------

  /** Cadre en cours de tracé, puis cadre retenu. */
  const [zoneDraft, setZoneDraft] = useState<Box | null>(null);
  const [zone, setZone] = useState<Box | null>(null);
  const textMode = tool === "select" && !sel && !!image;
  const reading = useImageText(id, textMode);
  // Ce qui est masqué dans l'image ne doit pas revenir par le texte.
  const masks = useMemo(() => doc.shapes.filter((s) => s.type === "blur" || (s.type === "rect" && s.props.fill && s.props.opacity === 1)).map(boxOf), [doc.shapes]);
  const frame = zoneDraft ? boxOf(zoneDraft) : zone;
  const picked = pickText(textMode ? reading?.page : undefined, frame ?? view, masks);
  const copyText = () =>
    invoke("copy_text", { text: picked.lines.join("\r\n") })
      .then(() => setFlash({ text: t(picked.lines.length > 1 ? "toast_text_lines" : "toast_text", { n: picked.lines.length }) }))
      .catch((e) => setFlash({ text: errText(e), err: true }));
  useEffect(() => setZone(null), [tool, selected, id, doc.crop]);
  // La couleur passe sur le texte quand il vient d'être lu ou qu'on prend l'outil, pas à chaque annotation désélectionnée.
  const [glow, setGlow] = useState(false);
  const hasText = tool === "select" && !!reading?.page;
  useEffect(() => {
    setGlow(hasText);
    if (!hasText) return;
    const timer = setTimeout(() => setGlow(false), GLOW_MS);
    return () => clearTimeout(timer);
  }, [hasText, id]);

  // Le tracé continue quand la souris sort de l'image.
  const zoneRef = useRef(zoneDraft);
  zoneRef.current = zoneDraft;
  const drawing = !!zoneDraft;
  useLayoutEffect(() => {
    if (!drawing) return;
    const end = () => {
      const b = zoneRef.current && boxOf(zoneRef.current);
      setZoneDraft(null);
      if (b && b.w * zx > 5 && b.h * zy > 5) setZone(b);
    };
    const move = (e: MouseEvent) => {
      if (!(e.buttons & 1)) return end();
      stage.current?.setPointersPositions(e);
      const p = pos();
      const x = Math.max(view.x, Math.min(view.x + view.w, p.x));
      const y = Math.max(view.y, Math.min(view.y + view.h, p.y));
      setZoneDraft((d) => d && { ...d, w: x - d.x, h: y - d.y });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
    };
  }, [drawing]);

  const onDown = (e: Konva.KonvaEventObject<MouseEvent>) => {
    if (e.evt.button !== 0 || editing) return;
    const p = pos();
    if (tool === "select") {
      const target = e.target;
      if (target === stage.current || target.name() === "bg") {
        setSelected(null);
        setZone(null);
        setZoneDraft({ x: p.x, y: p.y, w: 0, h: 0 });
      }
      return;
    }
    if (tool === "crop") {
      setCropDraft({ x: p.x, y: p.y, w: 0, h: 0 });
      return;
    }
    const props = toolProps[tool] ?? toolDefaults(tool);
    const base: Shape = { id: uid(), type: tool, x: p.x, y: p.y, w: 0, h: 0, points: [], text: "", props };
    if (tool === "arrow" || tool === "line") base.points = [p.x, p.y, p.x, p.y];
    if (tool === "curve") {
      base.points = bend(p.x, p.y, p.x, p.y);
      setSelected(null);
    }
    if (tool === "pen") base.points = [p.x, p.y];
    if (tool === "callout") base.points = [p.x, p.y];
    if (tool === "step") {
      const n = nextStep(doc.shapes);
      const r = props.fontSize * 0.9;
      const s = { ...base, text: String(n), x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
      setShapes([...doc.shapes, s]);
      setSelected(s.id);
      return;
    }
    if (tool === "image") return setSelected(null);
    if (tool === "stamp") {
      const d = props.fontSize;
      const a = stampAnchor(props.stamp);
      const s = { ...base, x: p.x - d * a.x, y: p.y - d * a.y, w: d, h: d };
      setShapes([...doc.shapes, s]);
      setSelected(s.id);
      return;
    }
    if (tool === "spotlight") {
      const other = doc.shapes.find((s) => s.type === "spotlight");
      if (other) base.props = { ...props, opacity: other.props.opacity };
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

  const onMove = (e: Konva.KonvaEventObject<MouseEvent>) => {
    let p = pos();
    if (cropDraft) {
      setCropDraft({ ...cropDraft, w: p.x - cropDraft.x, h: p.y - cropDraft.y });
      return;
    }
    if (!draft) return;
    // Maj : trait à 45°, carré ou cercle.
    if (e.evt.shiftKey) {
      if (ENDS.includes(draft.type)) p = snap45(draft.points[0], draft.points[1], p.x, p.y);
      else if (SQUARE.includes(draft.type)) {
        const d = Math.max(Math.abs(p.x - draft.x), Math.abs(p.y - draft.y));
        p = { x: draft.x + (p.x < draft.x ? -d : d), y: draft.y + (p.y < draft.y ? -d : d) };
      }
    }
    if (draft.type === "arrow" || draft.type === "line") setDraft({ ...draft, points: [draft.points[0], draft.points[1], p.x, p.y] });
    else if (draft.type === "curve") setDraft({ ...draft, points: bend(draft.points[0], draft.points[1], p.x, p.y) });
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
      ENDS.includes(s.type)
        ? Math.hypot(s.points[2] - s.points[0], s.points[3] - s.points[1]) < 4
        : s.type === "pen"
          ? s.points.length < 4
          : Math.abs(s.w) < 4 || Math.abs(s.h) < 4;
    setDraft(null);
    if (tiny && s.type !== "callout" && s.type !== "magnifier") return;
    if (s.type === "magnifier") {
      // Simple clic : petite zone autour du point.
      const src = tiny ? { x: s.x - 45, y: s.y - 30, w: 90, h: 60 } : norm(s);
      const { zoomBy, ...at } = placeLens(src, s.props.zoomBy, view);
      s = { ...s, ...at, props: { ...s.props, zoomBy } };
    }
    if (s.type === "callout" && (Math.abs(s.w) < 30 || Math.abs(s.h) < 20)) {
      // Simple clic : bulle de taille standard en haut à droite de la pointe.
      const [tx, ty] = s.points;
      s = { ...s, x: tx + 40, y: ty - 110, w: 220, h: 80 };
    }
    if (!ENDS.includes(s.type) && s.type !== "pen") s = { ...s, ...norm(s) };
    setShapes([...doc.shapes, s]);
    setSelected(s.id);
    if (s.type === "callout") setEditing(s.id);
    // Zones à ajuster aussitôt : on repasse à la sélection, avec les poignées.
    if (s.type === "magnifier" || s.type === "spotlight") setTool("select");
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
    if (ENDS.includes(s.type) || s.type === "pen") {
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

  /** Largeur d'un texte pendant qu'on tire une poignée : le texte revient à la ligne en direct. */
  const resizeText = (s: Shape, node: Konva.Node) => {
    const old = textBox(s);
    const w = Math.max(old.pad.x * 2 + s.props.fontSize * 1.5, old.w * node.scaleX());
    // Poignée de gauche : le bord droit ne bouge pas.
    const x = Math.abs(node.x() - s.x) > 0.01 ? s.x + old.w - w : s.x;
    node.scale({ x: 1, y: 1 });
    node.position({ x, y: s.y });
    setShapes(doc.shapes.map((o) => (o.id === s.id ? { ...o, x, w } : o)), false);
  };

  /** Projecteur, loupe et masques : ce qui en dépend suit pendant le geste. */
  const follow = (s: Shape, node: Konva.Node) => {
    const next = { ...s, x: node.x(), y: node.y(), w: Math.max(4, s.w * node.scaleX()), h: Math.max(4, s.h * node.scaleY()) };
    node.scale({ x: 1, y: 1 });
    setShapes(doc.shapes.map((o) => (o.id === s.id ? next : o)), false);
  };
  const following = (s: Shape) => ({
    onDragMove: (e: Konva.KonvaEventObject<DragEvent>) => follow(s, e.target),
    onTransform: (e: Konva.KonvaEventObject<Event>) => follow(s, e.target),
  });

  const transformShape = (s: Shape, node: Konva.Node) => {
    if (s.type === "text") return commit({ ...doc });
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
      if (s.type === "stamp") next.props = { ...s.props, fontSize: Math.round(next.w) };
    }
    setShapes(doc.shapes.map((x) => (x.id === s.id ? next : x)));
  };

  // ---------- Images insérées ----------

  /** Pose une image chargée au centre de la partie visible, sans dépasser la moitié de l'image. */
  const placePicture = (captureId: string | null, asset: string, im: HTMLImageElement) => {
    if (captureId !== id) return;
    const k = Math.min(1, (view.w * 0.5) / im.naturalWidth, (view.h * 0.5) / im.naturalHeight);
    const w = im.naturalWidth * k;
    const h = im.naturalHeight * k;
    const s: Shape = { id: uid(), type: "image", x: view.x + (view.w - w) / 2, y: view.y + (view.h - h) / 2, w, h, points: [], text: "", asset, props: toolProps.image ?? toolDefaults("image") };
    setShapes([...doc.shapes, s]);
    setTool("select");
    setSelected(s.id);
  };
  // Le chargement prend un instant : la pose se fait avec les annotations du moment.
  const placeRef = useRef(placePicture);
  placeRef.current = placePicture;
  const insertPicture = async (source: Blob | Promise<Blob>) => {
    try {
      const asset = uid();
      const im = await addAsset(await readPicture(await source), asset);
      placeRef.current(id, asset, im);
    } catch {
      setFlash({ text: t("ed_image_error"), err: true });
    }
  };
  const insertRef = useRef(insertPicture);
  insertRef.current = insertPicture;
  // Ctrl+V : colle une image, par exemple une autre capture.
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).closest?.("input, textarea")) return;
      const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
      if (!f) return;
      e.preventDefault();
      insertRef.current(f);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, []);
  const pictureInput = useRef<HTMLInputElement>(null);
  const [recent, setRecent] = useState<Entry[]>([]);
  useEffect(() => {
    if (tool !== "image") return;
    invoke<Entry[]>("list_history")
      .then((l) => setRecent(l.filter((e) => e.kind === "image" && e.id !== id).sort((a, b) => b.created_at - a.created_at).slice(0, 9)))
      .catch(() => {});
  }, [tool, id]);
  /** Capture telle qu'enregistrée, avec ses annotations et ses masques. */
  const finalUrl = (e: Entry) => `http://snap.localhost/final/${e.id}?v=${e.bytes}`;

  // ---------- Clavier ----------

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (editing || (e.target as HTMLElement).closest("input, textarea, select")) return;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === "z") return e.preventDefault(), undo();
      if (e.ctrlKey && (k === "y" || (e.shiftKey && k === "z"))) return e.preventDefault(), redo();
      if (e.ctrlKey && k === "s") return e.preventDefault(), save(true);
      // Texte choisi dans la colonne de droite : copie habituelle.
      if (e.ctrlKey && k === "c" && window.getSelection()?.toString()) return;
      if (e.ctrlKey && k === "c" && zone && picked.lines.length) return e.preventDefault(), copyText();
      if (e.ctrlKey && k === "c") return e.preventDefault(), save(false);
      if (e.ctrlKey && k === "d" && sel) {
        e.preventDefault();
        const copy = { ...sel, id: uid(), x: sel.x + 16, y: sel.y + 16, points: sel.type === "magnifier" ? sel.points : sel.points.map((v) => v + 16) };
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
        setZone(null);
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

  /** Bouton Enregistrer (`toFolder`) : dossier choisi dans les réglages, et copie automatique si elle est activée. Ctrl+C : copie seule. */
  const save = async (toFolder: boolean): Promise<boolean> => {
    if (!id) return false;
    const png = await renderPng();
    if (!png) return false;
    try {
      const current = docRef.current;
      const done = await invoke<{ dir: string | null; copied: boolean }>("editor_save", { id, png, annotations: { ...current, assets: usedAssets(current.shapes) }, export: toFolder });
      setSavedJson(JSON.stringify(current));
      setFlash({ text: [done.dir && t("ed_saved_in", { dir: done.dir }), done.copied && t("copied")].filter(Boolean).join(" · ") });
      return true;
    } catch (e) {
      setFlash({ text: errText(e), err: true });
      return false;
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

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

  const hasSpot = doc.shapes.some((s) => s.type === "spotlight");

  const renderShape = (s: Shape, isDraft = false) => {
    const p = s.props;
    // Avec l'outil texte ou numéro, un clic sur un texte ou un numéro existant le sélectionne au lieu d'en créer un autre.
    const selectable = !isDraft && (tool === "select" || (tool === s.type && ["text", "step", "stamp", "image"].includes(s.type)));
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
      case "curve":
        return (
          <KShape
            {...common}
            sceneFunc={(ctx, shape) => drawArrow(ctx, shape, s)}
            stroke={p.stroke}
            fill={p.stroke}
            strokeWidth={p.width}
            lineCap="round"
            lineJoin="round"
            {...dashOf(p)}
            hitStrokeWidth={Math.max(16, p.width + 10)}
            {...shadowOf(p)}
          />
        );
      case "line":
        return <Line {...common} points={s.points} stroke={p.stroke} strokeWidth={p.width} lineCap="round" {...dashOf(p)} hitStrokeWidth={Math.max(16, p.width + 10)} {...shadowOf(p)} />;
      case "pen":
        return <Line {...common} points={s.points} stroke={p.stroke} strokeWidth={p.width} lineCap="round" lineJoin="round" tension={0.4} {...dashOf(p)} hitStrokeWidth={Math.max(16, p.width + 10)} {...shadowOf(p)} />;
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
            {...dashOf(p)}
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
            {...dashOf(p)}
            strokeScaleEnabled={false}
            {...shadowOf(p)}
          />
        );
      case "highlight":
        return <KRect {...common} x={r.x} y={r.y} width={r.w} height={r.h} fill={p.fill || "#fde047"} globalCompositeOperation="multiply" />;
      case "blur":
        if (p.mask === "solid") return <KRect {...common} opacity={1} x={r.x} y={r.y} width={r.w} height={r.h} fill={p.fill || "#111827"} />;
        return image ? <BlurShape s={s} image={image} common={hasSpot ? { ...common, ...following(s) } : common} /> : null;
      case "stamp":
        return <StampShape s={s} common={common} shadow={shadowOf(p)} />;
      case "image": {
        const im = assetOf(s);
        return im ? (
          <KImage {...common} image={im} x={s.x} y={s.y} width={s.w} height={s.h} cornerRadius={p.radius} stroke={p.stroke || undefined} strokeWidth={p.stroke ? p.width : 0} {...dashOf(p)} strokeScaleEnabled={false} {...shadowOf(p)} />
        ) : null;
      }
      case "spotlight":
        // Zone à attraper, sous les annotations ; l'assombrissement est dessiné à part.
        return <KRect {...common} {...following(s)} opacity={1} x={r.x} y={r.y} width={r.w} height={r.h} fill="transparent" />;
      case "magnifier": {
        if (!image) return null;
        const line = { stroke: p.stroke || ORANGE, strokeWidth: 2 / zoom, dash: [6 / zoom, 4 / zoom], listening: false };
        if (isDraft)
          return p.round ? <Ellipse {...line} x={r.x + r.w / 2} y={r.y + r.h / 2} radiusX={r.w / 2} radiusY={r.h / 2} /> : <KRect {...line} x={r.x} y={r.y} width={r.w} height={r.h} />;
        const under = { ...shadowOf(p), fill: "#ffffff", opacity: p.opacity, listening: false };
        return (
          <>
            <LensLink s={s} />
            {p.round ? (
              <Ellipse {...under} x={s.x + s.w / 2} y={s.y + s.h / 2} radiusX={s.w / 2} radiusY={s.h / 2} />
            ) : (
              <KRect {...under} x={s.x} y={s.y} width={s.w} height={s.h} cornerRadius={p.radius} />
            )}
            <KShape
              {...common}
              {...following(s)}
              x={s.x}
              y={s.y}
              width={s.w}
              height={s.h}
              sceneFunc={(ctx) => drawLens(ctx, s, image, doc.shapes)}
              hitFunc={(ctx, shape) => {
                ctx.beginPath();
                ctx.rect(0, 0, s.w, s.h);
                ctx.fillStrokeShape(shape);
              }}
            />
          </>
        );
      }
      case "text": {
        const b = textBox(s);
        const boxed = !!(p.fill || p.stroke);
        return (
          <Group {...common} x={s.x} y={s.y} visible={editing !== s.id} onTransform={(e: Konva.KonvaEventObject<Event>) => resizeText(s, e.target)}>
            {/* Cadre derrière le texte (invisible sans fond ni contour, il sert alors à attraper le texte).
                L'ombre va au cadre s'il y en a un, au texte sinon. */}
            <KRect
              width={b.w}
              height={b.h}
              fill={p.fill || "transparent"}
              stroke={p.stroke || undefined}
              strokeWidth={p.stroke ? p.width : 0}
              cornerRadius={boxed ? p.radius : 0}
              {...dashOf(p)}
              {...(boxed ? shadowOf(p) : {})}
            />
            <Text
              x={b.pad.x}
              y={b.pad.y}
              width={b.iw + (s.w > 0 ? 0 : 1)}
              wrap={s.w > 0 ? "word" : "none"}
              align={p.align}
              text={s.text || t("ed_text_placeholder")}
              fontSize={p.fontSize}
              lineHeight={1.25}
              fontFamily={fontOf(p)}
              fontStyle={fontStyleOf(p)}
              textDecoration={p.underline ? "underline" : ""}
              fill={p.textColor}
              {...(boxed ? {} : shadowOf(p))}
            />
          </Group>
        );
      }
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
                const dash = dashPattern(p);
                // Bulle et pointe remplies séparément : un seul tracé pourrait s'annuler au remplissage.
                if (p.stroke && !dash) {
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
                // Second passage sans ombre : celle de la pointe ne doit pas tomber sur la bulle.
                for (const last of p.stroke && dash ? [false, true] : [true]) {
                  if (last && dash) c.shadowColor = "transparent";
                  for (const part of ["box", "tail"] as const) {
                    calloutPath(ctx, s, part);
                    c.fill();
                  }
                }
                if (p.stroke && dash) calloutDashed(c, ctx, s, dash);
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
              x={r.x + calloutPad(p).x}
              y={r.y + calloutPad(p).y}
              width={Math.max(10, r.w - calloutPad(p).x * 2)}
              height={Math.max(10, r.h - calloutPad(p).y * 2)}
              text={s.text}
              visible={editing !== s.id}
              fontSize={p.fontSize}
              fontFamily={fontOf(p)}
              fontStyle={fontStyleOf(p)}
              textDecoration={p.underline ? "underline" : ""}
              align={p.align}
              fill={p.textColor}
              verticalAlign="middle"
              listening={false}
            />
          </Group>
        );
    }
  };

  /** Annotations dans l'ordre. L'assombrissement prend la place du premier projecteur : ce qui est posé après reste vif. */
  const renderShapes = () => {
    const all = draft ? [...doc.shapes, draft] : doc.shapes;
    const spots = all.filter((s) => s.type === "spotlight");
    const first = all.findIndex((s) => s.type === "spotlight");
    return (
      <>
        {doc.shapes.filter((s) => s.type === "spotlight").map((s) => <Fragment key={s.id}>{renderShape(s)}</Fragment>)}
        {all.map((s, i) => {
          if (s.type === "spotlight") return i === first ? <SpotDim key="dim" size={size} spots={spots} /> : null;
          return (
            <Fragment key={s.id}>
              {renderShape(s, s === draft)}
              {/* Un masque posé après montre l'image d'origine : il est assombri comme elle. */}
              {s.type === "blur" && first >= 0 && i > first && <SpotDim size={size} spots={spots} only={s} />}
            </Fragment>
          );
        })}
      </>
    );
  };

  // Poignées des extrémités d'une flèche ou d'un trait sélectionné. Celles d'une flèche courbée sont là dès
  // qu'elle est tracée, pour la courber sans changer d'outil.
  const endpointHandles = () => {
    if (!sel || (tool !== "select" && (tool !== "curve" || sel.type !== "curve")) || (!ENDS.includes(sel.type) && sel.type !== "callout" && sel.type !== "magnifier")) return null;
    const single = sel.type === "callout" || sel.type === "magnifier";
    const pts: [number, number, number][] = single ? [[sel.points[0], sel.points[1], 0]] : [[sel.points[0], sel.points[1], 0], [sel.points[2], sel.points[3], 2]];
    if (sel.type === "curve") pts.push([sel.points[4], sel.points[5], 4], [sel.points[6], sel.points[7], 6]);
    return pts.map(([x, y, i]) => (
      <Circle
        key={i}
        name="ui handle"
        x={x}
        y={y}
        radius={7 / zoom}
        hitStrokeWidth={10 / zoom}
        fill={i >= 4 ? "#facc15" : "#ffffff"}
        stroke="#0f766e"
        strokeWidth={2 / zoom}
        draggable
        onMouseDown={(e) => {
          e.cancelBubble = true;
          setCursor("grabbing");
        }}
        onMouseUp={() => setCursor("grab")}
        onDragMove={(e) => {
          let pts2 = [...sel.points];
          if (e.evt.shiftKey && !single && i < 4) e.target.position(snap45(pts2[2 - i], pts2[3 - i], e.target.x(), e.target.y()));
          if (sel.type === "curve" && i < 4) pts2 = moveEnd(pts2, i, e.target.x(), e.target.y());
          else {
            pts2[i] = e.target.x();
            pts2[i + 1] = e.target.y();
          }
          setShapes(doc.shapes.map((s) => (s.id === sel.id ? { ...s, points: pts2 } : s)), false);
        }}
        onDragEnd={() => {
          setCursor("grab");
          commit({ ...doc });
        }}
      />
    ));
  };

  const editingShape = doc.shapes.find((s) => s.id === editing);
  const textArea = editingShape && (() => {
    const s = editingShape;
    const r = norm(s);
    const isCallout = s.type === "callout";
    const cp = calloutPad(s.props);
    const pad = textPad(s.props);
    const boxed = !isCallout && !!(s.props.fill || s.props.stroke);
    const left = ((isCallout ? r.x + cp.x : s.x) - view.x) * zx;
    const top = ((isCallout ? r.y + cp.y : s.y) - view.y) * zy;
    /** La zone de saisie suit le texte : en largeur et en hauteur, ou en hauteur seule si la largeur est fixée. */
    const grow = (el: HTMLTextAreaElement) => {
      if (isCallout) return;
      if (!s.w) {
        el.style.width = "0px";
        el.style.width = `${el.scrollWidth + 8}px`;
      }
      el.style.height = "0px";
      el.style.height = `${el.scrollHeight + 2}px`;
    };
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
          if (!el) return;
          grow(el);
          if (document.activeElement !== el) setTimeout(() => el.focus(), 0);
        }}
        className="text-editor"
        defaultValue={s.text}
        style={{
          left,
          top,
          width: isCallout ? Math.max(10, r.w - cp.x * 2) * zx : s.w ? s.w * zx + 2 : undefined,
          height: isCallout ? Math.max(10, r.h - cp.y * 2) * zy : undefined,
          minWidth: s.w ? undefined : 60,
          fontSize: s.props.fontSize * zy,
          fontFamily: fontOf(s.props),
          fontWeight: s.props.bold ? 700 : 400,
          fontStyle: s.props.italic ? "italic" : "normal",
          textDecoration: s.props.underline ? "underline" : "none",
          textAlign: s.props.align,
          color: s.props.textColor,
          padding: isCallout ? 0 : `${pad.y * zy}px ${pad.x * zx}px`,
          background: boxed && s.props.fill ? s.props.fill : undefined,
          borderRadius: boxed ? s.props.radius * zy : undefined,
          whiteSpace: isCallout || s.w ? "pre-wrap" : "pre",
        }}
        onInput={(e) => grow(e.currentTarget)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Enter" && e.ctrlKey)) commitText(e.currentTarget.value);
        }}
        onBlur={(e) => commitText(e.currentTarget.value)}
      />
    );
  })();

  const toolStyles = useMemo(() => styles.filter((s) => s.tool === styleTool(activeType)), [styles, activeType]);
  const has = (k: string) => {
    const map: Record<ShapeType, string[]> = {
      arrow: ["stroke", "dash", "width", "shadow", "head", "opacity"],
      curve: ["stroke", "dash", "width", "shadow", "head", "opacity"],
      line: ["stroke", "dash", "width", "shadow", "opacity"],
      pen: ["stroke", "dash", "width", "shadow", "opacity"],
      rect: ["stroke", "fill", "dash", "width", "radius", "shadow", "opacity"],
      ellipse: ["stroke", "fill", "dash", "width", "shadow", "opacity"],
      text: ["textColor", "fill", "stroke", "dash", "width", "fontSize", "font", "radius", "shadow", "opacity"],
      callout: ["textColor", "fill", "stroke", "dash", "width", "radius", "fontSize", "font", "shadow"],
      highlight: ["fill", "opacity"],
      step: ["fill", "textColor", "fontSize", "shadow"],
      blur: activeProps?.mask === "solid" ? ["mask", "fill"] : ["mask", "width"],
      stamp: ["stamp", "fill", "fontSize", "shadow", "opacity"],
      image: ["stroke", "dash", "width", "radius", "shadow", "opacity"],
      spotlight: ["round", "dim", ...(activeProps?.round ? [] : ["radius"])],
      magnifier: ["round", "zoomBy", "stroke", "width", "shadow", ...(activeProps?.round ? [] : ["radius"])],
    };
    return activeType ? map[activeType].includes(k) : false;
  };

  // Une seule palette : on choisit d'abord ce qu'elle colore.
  // Le choix vaut pour le type d'objet en cours ; un autre type repart de sa couleur principale.
  const [colorTab, setColorTab] = useState<{ type: ShapeType | null; key: ColorKey }>({ type: null, key: "stroke" });
  const colorKeys = (["textColor", "fill", "stroke"] as const).filter(has);
  const mainColor: ColorKey = ["text", "callout", "step"].includes(activeType ?? "") ? "fill" : "stroke";
  const wantedColor = colorTab.type === activeType ? colorTab.key : mainColor;
  const colorKey: ColorKey | undefined = colorKeys.includes(wantedColor) ? wantedColor : colorKeys[0];
  const isLine = ENDS.includes(activeType ?? "") || activeType === "pen";
  const colorLabel = (k: ColorKey) => t(k === "textColor" ? "ed_text_placeholder" : k === "fill" ? "ed_background" : isLine ? "ed_stroke" : "ed_outline");
  const palette = (k: ColorKey) => {
    const cur = activeProps![k];
    const allowNone = k === "fill" ? !["highlight", "step", "blur"].includes(activeType!) : k === "stroke" && !isLine;
    return (
      <>
        <div className="swatches">
          {COLORS.map((c) => (
            <button key={c} className={`swatch ${cur === c ? "on" : ""}`} style={{ background: c }} title={c} aria-label={c} onClick={() => setProp(k, c)} />
          ))}
          {allowNone && <button className={`swatch none ${!cur ? "on" : ""}`} title={t(activeType === "stamp" ? "ed_original_color" : "ed_none")} aria-label={t(activeType === "stamp" ? "ed_original_color" : "ed_none")} onClick={() => setProp(k, "")} />}
        </div>
        <div className="sub">{t("ed_my_colors")}</div>
        <div className="swatches">
          {myColors.map((c) => (
            <button
              key={c.id}
              className={`swatch ${cur === c.name ? "on" : ""}`}
              style={{ background: c.name }}
              title={`${c.name} · ${t("ed_remove_color")}`}
              aria-label={c.name}
              onClick={() => setProp(k, c.name)}
              onContextMenu={(e) => {
                e.preventDefault();
                removeColor(c);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Delete") return;
                // Ne supprime pas aussi l'annotation sélectionnée.
                e.stopPropagation();
                removeColor(c);
              }}
            />
          ))}
          <ColorAdd
            value={cur || "#7c3aed"}
            title={t("ed_add_color")}
            onPreview={(v) => setProp(k, v, false)}
            onPick={(v) => {
              setProp(k, v);
              addColor(v);
            }}
          />
        </div>
      </>
    );
  };

  const slider = (k: "width" | "fontSize" | "radius" | "opacity" | "zoomBy", label: Key, min: number, max: number) => {
    const pct = k === "opacity" || k === "zoomBy" ? 100 : 1;
    return (
      <Field label={t(label)}>
        <Slider
          label={t(label)}
          unit={pct === 100 ? "%" : "px"}
          value={Math.round((activeProps![k] as number) * pct)}
          min={min}
          max={max}
          step={k === "zoomBy" ? 10 : pct === 100 ? 5 : 1}
          onChange={(v, done) => setProp(k, v / pct, done)}
        />
      </Field>
    );
  };
  const outlined = has("stroke") && !!activeProps?.stroke;

  const stageW = Math.max(1, Math.round(out.w * zoom));
  const stageH = Math.max(1, Math.round(out.h * zoom));
  const cd = cropDraft ? { x: Math.min(cropDraft.x, cropDraft.x + cropDraft.w), y: Math.min(cropDraft.y, cropDraft.y + cropDraft.h), w: Math.abs(cropDraft.w), h: Math.abs(cropDraft.h) } : null;

  return (
    <div className="aurora">
      <div className="editor">
        <TitleBar title={`QuickSnag — ${t("edit")}`}>
          <div className="inline" style={{ marginLeft: 12 }}>
            <button className="icon-btn" title={t("ed_open_history")} aria-label={t("ed_open_history")} onClick={() => showMain("history")}>
              <img src="/icon.png" alt="" width={22} height={22} />
            </button>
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
            <button className="btn primary" title={t("ed_save_hint")} onClick={() => save(true)} disabled={!image}>
              <Icon name="save" size={16} /> {t("ed_save")}
            </button>
          </div>
        </TitleBar>
        <div className={`ed-body ${sideDrag ? "resizing" : ""}`}>
          <div className="ed-tools">
            <div className="ed-tools-list">
              {TOOLS.map((x, i) => (
                <div key={x.tool} style={{ display: "contents" }}>
                  {(i === 1 || x.tool === "blur") && <hr />}
                  <button
                    className={`icon-btn ${tool === x.tool ? "on" : ""} ${x.tool === "select" ? "with-ocr" : ""}`}
                    title={t(x.label)}
                    onClick={() => {
                      setTool(x.tool);
                      if (x.tool !== "select") setSelected(null);
                    }}
                  >
                    <Icon name={x.icon} />
                    {x.tool === "select" && <small>OCR</small>}
                  </button>
                </div>
              ))}
            </div>
            <hr />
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
                <Stage ref={stage} width={stageW} height={stageH} scaleX={zx} scaleY={zy} onMouseDown={onDown} onMouseMove={(e) => { hover(e); onMove(e); }} onMouseUp={onUp}>
                  <Layer ref={layer} offsetX={view.x} offsetY={view.y}>
                    <KImage name="bg" image={image} x={0} y={0} width={size.w} height={size.h} />
                    {renderShapes()}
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
                {textMode && glow && !frame && <TextGlow view={view} zx={zx} zy={zy} words={picked.words} />}
                {textMode && frame && <TextFrame zone={frame} drawing={drawing} view={view} zx={zx} zy={zy} words={picked.words} reading={!reading} onCopy={copyText} />}
              </div>
            )}
          </div>
          <div
            className="ed-split"
            role="separator"
            aria-orientation="vertical"
            title={t("ed_side_resize")}
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              setSideDrag({ x: e.clientX, w: sideWidth(side), fitted: isFitted() });
            }}
            onDoubleClick={() => {
              const fitted = isFitted();
              storeSide(SIDE.base);
              if (fitted) requestAnimationFrame(() => fit());
            }}
          />
          <div className="ed-side" style={{ width: side }}>
            {tool === "crop" ? (
              <>
                <h4>{t("ed_crop").replace(/ \(.\)$/, "")}</h4>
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
                {has("mask") && (
                  <Card title={t("ed_mask")}>
                    <Seg
                      label={t("ed_mask")}
                      value={activeProps.mask}
                      options={[
                        { v: "pixel", el: t("ed_mask_pixel") },
                        { v: "solid", el: t("ed_mask_solid") },
                      ]}
                      onChange={(v) => setProp("mask", v)}
                    />
                    {has("width") && slider("width", "ed_grain", 4, 40)}
                    <small className="note">{t(activeProps.mask === "solid" ? "ed_mask_solid_hint" : "ed_mask_pixel_hint")}</small>
                  </Card>
                )}
                {tool === "image" && !sel && (
                  <Card title={t("ed_insert")}>
                    <button className="btn" onClick={() => pictureInput.current?.click()}>
                      <Icon name="folder" size={16} /> {t("ed_pick_file")}
                    </button>
                    <input
                      ref={pictureInput}
                      type="file"
                      hidden
                      accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) insertPicture(f);
                      }}
                    />
                    <small className="note">{t("ed_paste_hint")}</small>
                    {recent.length > 0 && (
                      <>
                        <div className="sub">{t("ed_recent")}</div>
                        <div className="recent">
                          {recent.map((e) => (
                            <button
                              key={e.id}
                              title={`${e.width} × ${e.height}`}
                              aria-label={`${t("ed_insert")} ${e.width} × ${e.height}`}
                              onClick={() =>
                                insertPicture(
                                  fetch(finalUrl(e)).then((x) => {
                                    if (!x.ok) throw new Error();
                                    return x.blob();
                                  }),
                                )
                              }
                            >
                              <img src={finalUrl(e)} alt="" loading="lazy" draggable={false} />
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </Card>
                )}
                {has("round") && (
                  <Card title={t(activeType === "magnifier" ? "ed_lens" : "ed_spot")}>
                    <Field label={t("ed_shape")}>
                      <Seg
                        label={t("ed_shape")}
                        value={activeProps.round ? 1 : 0}
                        options={[
                          { v: 0, el: t("ed_shape_rect") },
                          { v: 1, el: t("ed_shape_round") },
                        ]}
                        onChange={(v) => setProp("round", v === 1)}
                      />
                    </Field>
                    {has("zoomBy") && slider("zoomBy", "ed_zoom", 120, 600)}
                    {has("dim") && slider("opacity", "ed_dim", 20, 90)}
                    <small className="note">{t(activeType === "magnifier" ? "ed_lens_hint" : "ed_spot_hint")}</small>
                  </Card>
                )}
                {has("fontSize") && (
                  <Card title={t(has("font") ? "ed_text_placeholder" : has("stamp") ? "ed_stamp_card" : "ed_number")}>
                    {has("stamp") && (
                      <Seg
                        label={t("ed_stamp_card")}
                        value={activeProps.stamp}
                        options={STAMPS.map((v) => ({ v, title: t(`ed_stamp_${v}`), el: <StampIcon kind={v} fill={activeProps.fill} size={24} /> }))}
                        onChange={pickStamp}
                      />
                    )}
                    {has("font") && (
                      <Field label={t("ed_font_family")}>
                        <select
                          className="field"
                          aria-label={t("ed_font_family")}
                          value={activeProps.font}
                          onChange={(e) => {
                            setProp("font", e.target.value);
                            e.target.blur();
                          }}
                        >
                          {!fonts.includes(activeProps.font) && (
                            <option value={activeProps.font}>{fonts.length ? t("ed_font_missing", { f: activeProps.font }) : activeProps.font}</option>
                          )}
                          <optgroup label={t("ed_fonts_common")}>
                            {FONTS.filter((f) => fonts.includes(f)).map((f) => (
                              <option key={f} value={f} style={{ fontFamily: `"${f}"` }}>
                                {f}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label={t("ed_fonts_all")}>
                            {fonts.filter((f) => !FONTS.includes(f)).map((f) => (
                              <option key={f} value={f}>
                                {f}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                      </Field>
                    )}
                    {slider("fontSize", "ed_size", has("stamp") ? 16 : 8, has("stamp") ? 300 : 120)}
                    {has("font") && (
                      <>
                        <Field label={t("ed_text_style")}>
                          <div className="seg full">
                            {(["bold", "italic", "underline"] as const).map((k) => (
                              <button key={k} className={activeProps[k] ? "on" : ""} aria-pressed={activeProps[k]} title={t(`ed_${k}`)} aria-label={t(`ed_${k}`)} onClick={() => setProp(k, !activeProps[k])}>
                                <Icon name={k} size={15} />
                              </button>
                            ))}
                          </div>
                        </Field>
                        <Field label={t("ed_align")}>
                          <Seg
                            label={t("ed_align")}
                            value={activeProps.align}
                            options={(["left", "center", "right"] as const).map((v) => ({ v, title: t(`ed_align_${v}`), el: <Icon name={`align-${v}`} size={15} /> }))}
                            onChange={(v) => setProp("align", v)}
                          />
                        </Field>
                        {(activeType === "callout" || activeProps.fill || activeProps.stroke) && (
                          <Field label={t("ed_pad")}>
                            <Seg label={t("ed_pad")} value={activeProps.pad} options={([0, 1, 2] as const).map((v) => ({ v: v as number, el: t(`ed_pad_${v}`) }))} onChange={(v) => setProp("pad", v)} />
                          </Field>
                        )}
                        {sel?.type === "text" && sel.w > 0 && (
                          <button className="btn small" onClick={() => setShapes(doc.shapes.map((s) => (s.id === sel.id ? { ...s, w: 0 } : s)))}>
                            {t("ed_auto_width")}
                          </button>
                        )}
                      </>
                    )}
                  </Card>
                )}
                {colorKey && (
                  <Card title={t(colorKeys.length > 1 ? "ed_colors" : "ed_color")}>
                    {colorKeys.length > 1 && (
                      <Seg
                        label={t("ed_colors")}
                        value={colorKey}
                        options={colorKeys.map((k) => ({
                          v: k,
                          el: (
                            <>
                              <i className={`chip ${activeProps[k] ? "" : "none"}`} style={activeProps[k] ? { background: activeProps[k] } : undefined} />
                              {colorLabel(k)}
                            </>
                          ),
                        }))}
                        onChange={(key) => setColorTab({ type: activeType, key })}
                      />
                    )}
                    {palette(colorKey)}
                  </Card>
                )}
                {(outlined || has("radius")) && (
                  <Card title={t(isLine ? "ed_stroke" : outlined ? "ed_outline" : "ed_shape")}>
                    {outlined && (
                      <>
                        {has("dash") && <Field label={t("ed_dash")}>
                          <Seg
                            label={t("ed_dash")}
                            value={activeProps.dash}
                            options={(["solid", "dash", "dot"] as const).map((v) => ({
                              v,
                              title: t(`ed_dash_${v}`),
                              el: (
                                <svg width="34" height="10" viewBox="0 0 34 10" stroke="currentColor" strokeWidth={v === "dot" ? 3 : 2} strokeLinecap={v === "dot" ? "round" : "butt"}>
                                  <path d="M2 5H32" strokeDasharray={v === "dash" ? "7 4.5" : v === "dot" ? "0 6" : undefined} />
                                </svg>
                              ),
                            }))}
                            onChange={(v) => setProp("dash", v)}
                          />
                        </Field>}
                        {slider("width", "ed_width", 1, 30)}
                      </>
                    )}
                    {has("radius") && slider("radius", "ed_radius", 0, 40)}
                    {has("head") && (
                      <Field label={t("ed_tip")}>
                        <Seg
                          label={t("ed_tip")}
                          value={activeProps.tip}
                          options={TIPS.map((v) => ({
                            v,
                            title: t(`ed_tip_${v}`),
                            el: (
                              <svg width="24" height="14" viewBox="0 0 24 14">
                                <ArrowPreview tip={v} width={1.5} x1={2} x2={v === "circle" ? 18 : 21} y={7} />
                              </svg>
                            ),
                          }))}
                          onChange={(v) => setProp("tip", v)}
                        />
                      </Field>
                    )}
                    {has("head") && (
                      <Field label={t("ed_head")}>
                        <Seg
                          label={t("ed_head")}
                          value={activeProps.head}
                          options={[
                            { v: "end", el: t("ed_head_end") },
                            { v: "both", el: t("ed_head_both") },
                          ]}
                          onChange={(v) => setProp("head", v)}
                        />
                      </Field>
                    )}
                  </Card>
                )}
                {(has("shadow") || has("opacity")) && (
                  <Card title={t("ed_effects")}>
                    {has("shadow") && (
                      <>
                        <div className="sub">{t("ed_shadow")}</div>
                        <Seg
                          label={t("ed_shadow")}
                          value={Number(activeProps.shadow)}
                          options={(["ed_shadow_0", "ed_shadow_1", "ed_shadow_2", "ed_shadow_3"] as const).map((k, v) => ({ v, el: t(k) }))}
                          onChange={(v) => setProp("shadow", v)}
                        />
                      </>
                    )}
                    {has("opacity") && slider("opacity", "ed_opacity", 10, 100)}
                  </Card>
                )}
                {sel && (
                  <div className="card-block arrange">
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

                <Card title={t("ed_styles")}>
                <div className="style-list">
                  {toolStyles.length === 0 && <small style={{ color: "var(--muted)" }}>{t("ed_no_styles")}</small>}
                  {toolStyles.map((st) => {
                    const sp = fixProps(st.tool, st.props as Partial<Props>);
                    return (
                      <div key={st.id} className="style-item" onClick={() => applyStyle(st)}>
                        <svg className="prev" viewBox="0 0 44 26">
                          {activeType === "stamp" ? (
                            <g transform="translate(10 1)"><StampIcon kind={sp.stamp} fill={sp.fill} size={24} /></g>
                          ) : activeType === "text" ? (
                            <>
                              <rect x="1" y="1" width="42" height="24" rx={Math.min(8, sp.radius)} fill={sp.fill || "none"} stroke={sp.stroke || "none"} strokeWidth={Math.min(3, sp.width)} {...svgDash(sp)} />
                              <text x="22" y="18" textAnchor="middle" fontSize="14" fontFamily={fontOf(sp)} fontWeight={sp.bold ? 700 : 400} fontStyle={sp.italic ? "italic" : "normal"} textDecoration={sp.underline ? "underline" : undefined} fill={sp.textColor}>
                                Aa
                              </text>
                            </>
                          ) : activeType === "arrow" || activeType === "curve" ? (
                            <g color={sp.stroke} opacity={sp.opacity} {...svgDash(sp)}>
                              <ArrowPreview tip={sp.tip} both={sp.head === "both"} width={Math.min(1.8, sp.width)} x1={6} x2={38} y={13} />
                            </g>
                          ) : isLine ? (
                            <line x1="4" y1="20" x2="38" y2="6" stroke={sp.stroke} strokeWidth={Math.min(6, sp.width)} strokeLinecap="round" {...svgDash(sp)} />
                          ) : (
                            <rect x="4" y="4" width="36" height="18" rx={Math.min(8, sp.radius)} fill={sp.fill || "none"} stroke={sp.stroke || "none"} strokeWidth={Math.min(4, sp.width)} opacity={sp.opacity} {...svgDash(sp)} />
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
                  <button className="btn small" onClick={() => setStyleName("")}>
                    <Icon name="plus" size={14} /> {t("ed_save_style")}
                  </button>
                ) : (
                  <div className="inline">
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
                </Card>
              </>
            ) : (
              <>
                {textMode && <TextCard reading={reading} picked={picked} zone={!!frame} glow={glow || !!frame} onCopy={copyText} onAll={() => setZone(null)} />}
                <small className="side-hint">{t("ed_select_hint")}</small>
              </>
            )}
            {image && (
              <details className="card-block">
                <summary>
                  {t("ed_image_size")}
                  <small>
                    {out.w} × {out.h}
                  </small>
                </summary>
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
              </details>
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
          {(tool === "curve" || (tool === "select" && sel?.type === "curve")) && <span>{t("ed_curve_hint")}</span>}
          {(ENDS.includes(tool) || SQUARE.includes(tool)) && <span>{t(SQUARE.includes(tool) ? "ed_shift_square" : "ed_shift_line")}</span>}
          {dirty && <span>●</span>}
        </div>
      </div>
      {flash && <div className={`flash ${flash.err ? "err" : ""}`}>{flash.text}</div>}
    </div>
  );
}
