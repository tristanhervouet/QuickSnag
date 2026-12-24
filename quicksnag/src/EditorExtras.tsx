// Loupe, projecteur, images insérées et tampons de l'éditeur.
import type Konva from "konva";
import { Group, Path, Rect, Shape as KShape } from "react-konva";
import type { Shape } from "./Editor";

type Box = { x: number; y: number; w: number; h: number };

const native = (ctx: Konva.Context) => (ctx as unknown as { _context: CanvasRenderingContext2D })._context;
const boxOf = (s: Shape): Box => ({ x: Math.min(s.x, s.x + s.w), y: Math.min(s.y, s.y + s.h), w: Math.abs(s.w), h: Math.abs(s.h) });

/** Ajoute un rectangle (arrondi) ou un ovale au tracé en cours. */
export function addOutline(c: CanvasRenderingContext2D, b: Box, round: boolean, radius = 0) {
  if (round) {
    c.moveTo(b.x + b.w, b.y + b.h / 2);
    c.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
  } else c.roundRect(b.x, b.y, b.w, b.h, Math.min(radius, b.w / 2, b.h / 2));
}

// ---------- Images insérées ----------

/** Images en mémoire. Les annotations n'en gardent que l'identifiant : l'historique d'annulation reste léger. */
const assets = new Map<string, HTMLImageElement>();
export const assetOf = (s: Shape) => (s.asset ? assets.get(s.asset) : undefined);

export async function addAsset(src: string, id: string) {
  if (!src.startsWith("data:image/")) throw new Error("image");
  const im = new window.Image();
  im.src = src;
  await im.decode();
  assets.set(id, im);
  return im;
}

/** Images utilisées par les annotations, à enregistrer avec elles. */
export function usedAssets(shapes: Shape[]) {
  const out: Record<string, string> = {};
  for (const s of shapes) {
    const im = assetOf(s);
    if (im) out[s.asset!] = im.src;
  }
  return out;
}

/** Contenu d'un fichier image, réduit s'il est très grand (il est enregistré avec les annotations). */
export async function readPicture(blob: Blob): Promise<string> {
  const url = URL.createObjectURL(blob);
  try {
    const im = new window.Image();
    im.src = url;
    await im.decode();
    const k = Math.min(1, 2400 / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(im.naturalWidth * k));
    c.height = Math.max(1, Math.round(im.naturalHeight * k));
    const ctx = c.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(im, 0, 0, c.width, c.height);
    return blob.type === "image/jpeg" ? c.toDataURL("image/jpeg", 0.92) : c.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- Projecteur ----------

/** Assombrit l'image sauf les zones éclairées. `only` limite l'effet à un rectangle. */
export function SpotDim({ size, spots, only }: { size: { w: number; h: number }; spots: Shape[]; only?: Shape }) {
  const level = Math.max(...spots.map((s) => s.props.opacity));
  return (
    <KShape
      listening={false}
      sceneFunc={(ctx) => {
        const c = native(ctx);
        const area = only ? boxOf(only) : { x: 0, y: 0, ...size };
        c.save();
        // Une découpe par zone : deux zones qui se chevauchent restent éclairées.
        for (const s of spots) {
          c.beginPath();
          c.rect(-1e5, -1e5, 2e5, 2e5);
          addOutline(c, boxOf(s), s.props.round, s.props.radius);
          c.clip("evenodd");
        }
        c.fillStyle = `rgba(0,0,0,${level})`;
        c.fillRect(area.x, area.y, area.w, area.h);
        c.restore();
      }}
    />
  );
}

// ---------- Loupe ----------

/** Zone agrandie par une loupe : `points` en est le centre. */
export const lensSource = (s: Shape): Box => {
  const w = s.w / s.props.zoomBy;
  const h = s.h / s.props.zoomBy;
  return { x: s.points[0] - w / 2, y: s.points[1] - h / 2, w, h };
};

/** Contour de la zone d'origine et trait qui la relie à la loupe. */
export function LensLink({ s }: { s: Shape }) {
  return (
    <KShape
      listening={false}
      opacity={s.props.opacity}
      sceneFunc={(ctx) => {
        if (!s.props.stroke) return;
        const c = native(ctx);
        const src = lensSource(s);
        const rad = s.props.radius / s.props.zoomBy;
        c.save();
        c.strokeStyle = s.props.stroke;
        c.lineWidth = Math.max(1.5, s.props.width * 0.6);
        c.beginPath();
        addOutline(c, src, s.props.round, rad);
        c.stroke();
        c.beginPath();
        c.rect(-1e5, -1e5, 2e5, 2e5);
        addOutline(c, src, s.props.round, rad);
        c.clip("evenodd");
        c.beginPath();
        c.moveTo(s.points[0], s.points[1]);
        c.lineTo(s.x + s.w / 2, s.y + s.h / 2);
        c.stroke();
        c.restore();
      }}
    />
  );
}

/** Contenu de la loupe. Les zones masquées et les images insérées y sont reprises : rien de ce qui est caché
 *  dans l'image ne réapparaît agrandi. */
export function drawLens(ctx: Konva.Context, s: Shape, image: HTMLImageElement, shapes: Shape[]) {
  const c = native(ctx);
  const p = s.props;
  const src = lensSource(s);
  const lens = { x: 0, y: 0, w: s.w, h: s.h };
  c.save();
  c.beginPath();
  addOutline(c, lens, p.round, p.radius);
  c.clip();
  c.fillStyle = "#ffffff";
  c.fillRect(0, 0, s.w, s.h);
  c.scale(p.zoomBy, p.zoomBy);
  c.translate(-src.x, -src.y);
  c.imageSmoothingQuality = "high";
  c.drawImage(image, 0, 0);
  for (const o of shapes) {
    const b = boxOf(o);
    if (b.w < 1 || b.h < 1) continue;
    if (o.type === "image") {
      const im = assetOf(o);
      if (!im) continue;
      c.save();
      c.globalAlpha *= o.props.opacity;
      c.beginPath();
      addOutline(c, b, false, o.props.radius);
      c.clip();
      c.drawImage(im, b.x, b.y, b.w, b.h);
      c.restore();
    } else if (o.type === "blur" && o.props.mask === "solid") {
      c.fillStyle = o.props.fill || "#111827";
      c.fillRect(b.x, b.y, b.w, b.h);
    } else if (o.type === "blur") {
      // Mêmes gros pixels que sur l'image : la zone est réduite, puis agrandie sans lissage.
      const px = Math.max(2, o.props.width);
      const small = document.createElement("canvas");
      small.width = Math.max(1, Math.ceil(b.w / px));
      small.height = Math.max(1, Math.ceil(b.h / px));
      const sc = small.getContext("2d")!;
      sc.imageSmoothingQuality = "high";
      sc.drawImage(image, b.x, b.y, b.w, b.h, 0, 0, small.width, small.height);
      c.save();
      c.imageSmoothingEnabled = false;
      c.drawImage(small, b.x, b.y, b.w, b.h);
      c.restore();
    }
  }
  c.restore();
  if (p.stroke) {
    c.save();
    c.beginPath();
    addOutline(c, lens, p.round, p.radius);
    c.strokeStyle = p.stroke;
    c.lineWidth = p.width;
    c.stroke();
    c.restore();
  }
}

/** Place la loupe à côté de la zone `src`, sans sortir de l'image visible. */
export function placeLens(src: Box, zoomBy: number, view: Box) {
  // Une grande zone est moins agrandie : la loupe ne doit pas couvrir toute l'image.
  const z = Math.max(1.2, Math.min(zoomBy, (view.w * 0.6) / src.w, (view.h * 0.6) / src.h));
  const w = src.w * z;
  const h = src.h * z;
  const cx = src.x + src.w / 2;
  const cy = src.y + src.h / 2;
  const gap = 32;
  const clampX = (x: number) => Math.max(view.x + 8, Math.min(view.x + view.w - w - 8, x));
  const clampY = (y: number) => Math.max(view.y + 8, Math.min(view.y + view.h - h - 8, y));
  const spots = [
    { x: src.x + src.w + gap, y: clampY(cy - h / 2) },
    { x: src.x - gap - w, y: clampY(cy - h / 2) },
    { x: clampX(cx - w / 2), y: src.y + src.h + gap },
    { x: clampX(cx - w / 2), y: src.y - gap - h },
  ];
  const ok = spots.find((q) => q.x >= view.x && q.y >= view.y && q.x + w <= view.x + view.w && q.y + h <= view.y + view.h);
  const at = ok ?? { x: clampX(spots[0].x), y: clampY(spots[0].y) };
  return { ...at, w, h, zoomBy: z, points: [cx, cy] };
}

// ---------- Tampons ----------

export const STAMPS = ["check", "cross", "warning", "cursor"] as const;
export type Stamp = (typeof STAMPS)[number];

const DISC = "M12 1.2a10.8 10.8 0 1 0 0 21.6 10.8 10.8 0 0 0 0-21.6z";
/** Dessins dans un carré de 24 : fond, signe par-dessus, couleur d'origine. */
const ART: Record<Stamp, { base: string; sign?: string; color: string }> = {
  check: { base: DISC, sign: "M7 12.4l3.5 3.5 6.7-7.3", color: "#16a34a" },
  cross: { base: DISC, sign: "M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6", color: "#dc2626" },
  warning: { base: "M12 3L22 21H2z", sign: "M12 9.8v5M12 18v.01", color: "#facc15" },
  cursor: { base: "M4 1.5v18.6l4.6-4.3 2.9 6.6 3.1-1.4-2.9-6.3h6.4z", color: "#ffffff" },
};
/** Point du dessin posé sous la souris : la pointe du curseur, le centre des autres tampons. */
export const stampAnchor = (k: Stamp) => (k === "cursor" ? { x: 4 / 24, y: 1.5 / 24 } : { x: 0.5, y: 0.5 });

/** Blanc ou noir, selon ce qui ressort sur `hex`. */
function contrast(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 150 ? "#111827" : "#ffffff";
}

function stampParts(kind: Stamp, fill: string) {
  const art = ART[kind];
  const color = fill || art.color;
  const line = contrast(color);
  // Disque cerclé de blanc, triangle aux coins arrondis, curseur bordé pour rester visible partout.
  const edge = kind === "warning" ? { stroke: color, width: 2.4 } : { stroke: kind === "cursor" ? line : "#ffffff", width: kind === "cursor" ? 1.4 : 1.2 };
  return { art, color, line, edge };
}

export function StampShape({ s, common, shadow }: { s: Shape; common: object; shadow: { shadowBlur?: number; shadowOffsetX?: number; shadowOffsetY?: number } }) {
  const k = s.w / 24;
  const { art, color, line, edge } = stampParts(s.props.stamp, s.props.fill);
  // L'ombre garde la même taille quelle que soit celle du tampon.
  const sh = shadow.shadowBlur ? { ...shadow, shadowBlur: shadow.shadowBlur / k, shadowOffsetX: shadow.shadowOffsetX! / k, shadowOffsetY: shadow.shadowOffsetY! / k } : {};
  return (
    <Group {...common} x={s.x} y={s.y}>
      <Rect width={s.w} height={s.w} fill="transparent" />
      <Path data={art.base} scaleX={k} scaleY={k} fill={color} stroke={edge.stroke} strokeWidth={edge.width} lineJoin="round" listening={false} {...sh} />
      {art.sign && <Path data={art.sign} scaleX={k} scaleY={k} stroke={line} strokeWidth={2.6} lineCap="round" lineJoin="round" listening={false} />}
    </Group>
  );
}

/** Le même dessin, pour la barre de droite. */
export function StampIcon({ kind, fill, size }: { kind: Stamp; fill: string; size: number }) {
  const { art, color, line, edge } = stampParts(kind, fill);
  return (
    <svg width={size} height={size} viewBox="-1 -1 26 26" strokeLinecap="round" strokeLinejoin="round">
      <path d={art.base} fill={color} stroke={edge.stroke} strokeWidth={edge.width} />
      {art.sign && <path d={art.sign} fill="none" stroke={line} strokeWidth={2.6} />}
    </svg>
  );
}
