// Outil Sélection de l'éditeur : texte lu dans l'image, en entier ou dans un cadre tracé à la souris.
import { Fragment, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Card } from "./EditorControls";
import { errText, t } from "./i18n";
import { Icon } from "./icons";

export type Box = { x: number; y: number; w: number; h: number };
type Word = Box & { text: string };
type Page = { tight: boolean; lines: Word[][] };
type Reading = { id: string; page?: Page; error?: string };

/** L'image d'origine d'une capture ne change jamais : son texte est lu une seule fois. */
const cache = new Map<string, Page>();

/** Texte de l'image, lu dès que `on` est vrai. */
export function useImageText(id: string | null, on: boolean): Reading | null {
  const [got, setGot] = useState<Reading | null>(null);
  useEffect(() => {
    if (!on || !id) return;
    const known = cache.get(id);
    if (known) return setGot({ id, page: known });
    let live = true;
    invoke<Page>("editor_text", { id })
      .then((page) => {
        cache.set(id, page);
        if (live) setGot({ id, page });
      })
      .catch((e) => live && setGot({ id, error: errText(e) }));
    return () => {
      live = false;
    };
  }, [id, on]);
  return got?.id === id ? got : null;
}

/** Cadre tracé dans n'importe quel sens, remis à l'endroit. */
export const boxOf = (b: Box): Box => ({ x: Math.min(b.x, b.x + b.w), y: Math.min(b.y, b.y + b.h), w: Math.abs(b.w), h: Math.abs(b.h) });

/** Mots dont le centre est dans `area`, sauf ceux que touche un masque. */
export function pickText(page: Page | undefined, area: Box, masks: Box[]) {
  const words: Word[] = [];
  const lines: string[] = [];
  const rows: Word[][] = [];
  for (const l of page?.lines ?? []) {
    const kept = l.filter((w) => {
      const [cx, cy] = [w.x + w.w / 2, w.y + w.h / 2];
      if (cx < area.x || cx > area.x + area.w || cy < area.y || cy > area.y + area.h) return false;
      return !masks.some((m) => w.x < m.x + m.w && w.x + w.w > m.x && w.y < m.y + m.h && w.y + w.h > m.y);
    });
    if (!kept.length) continue;
    words.push(...kept);
    rows.push(kept);
    lines.push(kept.map((w) => w.text).join(page!.tight ? "" : " "));
  }
  return { words, lines, rows, gap: page?.tight ? "" : " " };
}

type Picked = ReturnType<typeof pickText>;

/** Un mot garde sa clé quand le cadre bouge : seuls les mots qui viennent d'y entrer jouent leur fondu. */
const keyOf = (w: Word) => `${w.x},${w.y}`;

/** Bloc de la colonne de droite. Avec `glow`, chaque mot qui arrive passe par la couleur du texte repéré. */
export function TextCard({ reading, picked, zone, glow, onCopy, onAll }: { reading: Reading | null; picked: Picked; zone: boolean; glow: boolean; onCopy: () => void; onAll: () => void }) {
  const { lines, rows, gap } = picked;
  return (
    <Card title={t(zone ? "ed_text_zone" : "ed_text_image")}>
      {!reading ? (
        <small className="note">{t("ed_text_reading")}</small>
      ) : reading.error ? (
        <small className="note">{reading.error}</small>
      ) : lines.length ? (
        <>
          <div className={`ocr-text ${glow ? "glow" : ""}`} tabIndex={0} aria-label={t(zone ? "ed_text_zone" : "ed_text_image")}>
            {rows.map((row, i) => (
              <Fragment key={keyOf(row[0])}>
                {i > 0 && "\n"}
                {row.map((w, j) => (
                  <Fragment key={keyOf(w)}>
                    {j > 0 && gap}
                    <span>{w.text}</span>
                  </Fragment>
                ))}
              </Fragment>
            ))}
          </div>
          <button className="btn primary" onClick={onCopy}>
            <Icon name="copy" size={16} /> {t("copy_text")}
          </button>
        </>
      ) : (
        <small className="note">{t("toast_no_text")}</small>
      )}
      {zone ? (
        <button className="btn small ghost" onClick={onAll}>
          {t("ed_text_all")}
        </button>
      ) : (
        lines.length > 0 && <small className="note">{t("ed_text_hint")}</small>
      )}
    </Card>
  );
}

/** Place d'une zone de l'image à l'écran. */
const placeOf = (b: Box, view: Box, zx: number, zy: number) => ({ left: (b.x - view.x) * zx, top: (b.y - view.y) * zy, width: b.w * zx, height: b.h * zy });

/** Couleur qui passe une fois sur tout le texte lu, de haut en bas, pour montrer qu'il peut être pris. */
export function TextGlow({ view, zx, zy, words }: { view: Box; zx: number; zy: number; words: Word[] }) {
  return (
    <>
      {words.map((w) => (
        <div key={keyOf(w)} className="ocr-word pass" style={{ ...placeOf(w, view, zx, zy), animationDelay: `${Math.round(((w.y - view.y) / view.h) * GLOW_SPREAD)}ms` }} />
      ))}
    </>
  );
}
const GLOW_SPREAD = 450;
/** Durée totale du passage (écart entre le haut et le bas, puis le fondu de `ocr-pass`). */
export const GLOW_MS = GLOW_SPREAD + 1200;

type FrameProps = { zone: Box; drawing: boolean; view: Box; zx: number; zy: number; words: Word[]; reading: boolean; onCopy: () => void };

/** Cadre sur l'image, mots retenus et bouton pour les copier. Posé par-dessus l'image, il n'est jamais enregistré avec elle. */
export function TextFrame({ zone, drawing, view, zx, zy, words, reading, onCopy }: FrameProps) {
  const at = (b: Box) => placeOf(b, view, zx, zy);
  const f = at(zone);
  // Sous le cadre s'il y a la place, sinon dedans, en bas.
  const under = view.h * zy - f.top - f.height > 40;
  const right = Math.max(0, view.w * zx - f.left - f.width);
  return (
    <>
      <div className="ocr-frame" style={f} />
      {words.map((w) => (
        <div key={keyOf(w)} className="ocr-word" style={at(w)} />
      ))}
      {!drawing && (
        <div className="ocr-copy" style={{ right: Math.min(right, Math.max(0, view.w * zx - 130)), top: under ? f.top + f.height + 6 : f.top + f.height - 36 }}>
          {words.length ? (
            <button className="btn primary small" onClick={onCopy}>
              <Icon name="copy" size={14} /> {t("copy_text")}
            </button>
          ) : (
            <span>{t(reading ? "ed_text_reading" : "toast_no_text")}</span>
          )}
        </div>
      )}
    </>
  );
}
