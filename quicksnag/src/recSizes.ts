import type { Rect } from "./api";

/** Tailles prédéfinies d'un enregistrement, en pixels réels de l'écran. */
export const REC_SIZES: { name: string; w: number; h: number }[] = [
  { name: "HD", w: 1280, h: 720 },
  { name: "Full HD", w: 1920, h: 1080 },
  { name: "QHD", w: 2560, h: 1440 },
  { name: "4K", w: 3840, h: 2160 },
  { name: "size_square", w: 1080, h: 1080 },
  { name: "size_vertical", w: 1080, h: 1920 },
  { name: "size_vertical", w: 720, h: 1280 },
];

export const fits = (s: { w: number; h: number }, mon: Rect) => s.w <= mon.w && s.h <= mon.h;
