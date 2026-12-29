// Outil Sélection de l'éditeur : texte lu dans l'image, en entier ou dans un cadre tracé à la souris.
import { useEffect, useState } from "react";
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
  for (const l of page?.lines ?? []) {
    const kept = l.filter((w) => {
      const [cx, cy] = [w.x + w.w / 2, w.y + w.h / 2];
      if (cx < area.x || cx > area.x + area.w || cy < area.y || cy > area.y + area.h) return false;
      return !masks.some((m) => w.x < m.x + m.w && w.x + w.w > m.x && w.y < m.y + m.h && w.y + w.h > m.y);
    });
    if (!kept.length) continue;
    words.push(...kept);
    lines.push(kept.map((w) => w.text).join(page!.tight ? "" : " "));
  }
  return { words, lines };
}

/** Bloc de la colonne de droite. */
export function TextCard({ reading, lines, zone, onCopy, onAll }: { reading: Reading | null; lines: string[]; zone: boolean; onCopy: () => void; onAll: () => void }) {
  return (
    <Card title={t(zone ? "ed_text_zone" : "ed_text_image")}>
      {!reading ? (
        <small className="note">{t("ed_text_reading")}</small>
      ) : reading.error ? (
        <small className="note">{reading.error}</small>
      ) : lines.length ? (
        <>
          <div className="ocr-text" tabIndex={0} aria-label={t(zone ? "ed_text_zone" : "ed_text_image")}>
            {lines.join("\n")}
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

type FrameProps = { zone: Box; drawing: boolean; view: Box; zx: number; zy: number; words: Word[]; reading: boolean; onCopy: () => void };

/** Cadre sur l'image, mots retenus et bouton pour les copier. Posé par-dessus l'image, il n'est jamais enregistré avec elle. */
export function TextFrame({ zone, drawing, view, zx, zy, words, reading, onCopy }: FrameProps) {
  const at = (b: Box) => ({ left: (b.x - view.x) * zx, top: (b.y - view.y) * zy, width: b.w * zx, height: b.h * zy });
  const f = at(zone);
  // Sous le cadre s'il y a la place, sinon dedans, en bas.
  const under = view.h * zy - f.top - f.height > 40;
  const right = Math.max(0, view.w * zx - f.left - f.width);
  return (
    <>
      <div className="ocr-frame" style={f} />
      {words.map((w, i) => (
        <div key={i} className="ocr-word" style={at(w)} />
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
