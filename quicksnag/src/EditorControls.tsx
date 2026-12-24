// Petits contrôles de la barre de droite de l'éditeur.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";

/** Un bloc de réglages. */
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card-block">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

/** Une ligne : libellé à gauche, contrôle à droite. */
export function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ed-line">
      <span>{label}</span>
      {children}
    </div>
  );
}

/** Choix unique entre quelques options. */
export function Seg<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { v: T; el: ReactNode; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg full" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} className={o.v === value ? "on" : ""} aria-pressed={o.v === value} title={o.title} aria-label={o.title} onClick={() => onChange(o.v)}>
          {o.el}
        </button>
      ))}
    </div>
  );
}

/** Curseur et valeur saisissable au clavier. `done` est faux tant que le geste n'est pas terminé. */
export function Slider({ label, unit, value, min, max, step, onChange }: { label: string; unit: string; value: number; min: number; max: number; step: number; onChange: (v: number, done: boolean) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const finish = () => {
    if (draft === null) return;
    const n = Math.round(Number(draft));
    setDraft(null);
    if (draft.trim() && Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n)), true);
  };
  return (
    <div className="ed-slider">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value), false)}
        onPointerUp={(e) => onChange(Number(e.currentTarget.value), true)}
        onKeyUp={(e) => onChange(Number(e.currentTarget.value), true)}
      />
      <label className="num">
        <input
          type="text"
          inputMode="numeric"
          aria-label={`${label} (${unit})`}
          value={draft ?? value}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === "Enter") finish();
            if (e.key === "Escape") setDraft(null);
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              setDraft(null);
              onChange(Math.max(min, Math.min(max, (Number(draft ?? value) || min) + (e.key === "ArrowUp" ? step : -step))), true);
            }
          }}
        />
        {unit}
      </label>
    </div>
  );
}

/** « + » : ouvre le sélecteur de couleur. Aperçu en direct, ajout à la fermeture du sélecteur. */
export function ColorAdd({ value, title, onPreview, onPick }: { value: string; title: string; onPreview: (v: string) => void; onPick: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  // L'événement « change » natif ne part qu'à la fermeture (celui de React suit chaque mouvement).
  useEffect(() => {
    const el = ref.current!;
    const done = () => pick.current(el.value);
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  return (
    <label className="swatch add" title={title}>
      <Icon name="plus" size={14} />
      <input ref={ref} type="color" aria-label={title} value={value} onChange={(e) => onPreview(e.target.value)} />
    </label>
  );
}
