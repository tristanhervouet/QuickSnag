import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { Entry } from "./api";
import { errText, t } from "./i18n";
import { Icon } from "./icons";

const MIN = 0.1; // durée minimale gardée, en secondes

const clock = (s: number) => {
  const d = Math.round(s * 10);
  return `${Math.floor(d / 600)}:${String(Math.floor(d / 10) % 60).padStart(2, "0")}.${d % 10}`;
};

/** Coupe le début et la fin d'une vidéo. L'extrait devient une nouvelle capture. */
export default function Trim({ entry, onClose, onSaved }: { entry: Entry; onClose: () => void; onSaved: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [total, setTotal] = useState(0);
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [start, end] = range;
  const cut = start > 0 || end < total;

  useEffect(() => dialog.current?.focus(), []);

  const seek = (s: number) => {
    if (video.current) video.current.currentTime = s;
    setPos(s);
  };

  /** Déplace une poignée et montre l'image où tombe la coupe. */
  const move = (which: "start" | "end", s: number) => {
    video.current?.pause();
    const v = which === "start" ? Math.max(0, Math.min(end - MIN, s)) : Math.min(total, Math.max(start + MIN, s));
    setRange(which === "start" ? [v, end] : [start, v]);
    seek(v);
  };

  const play = () => {
    const v = video.current;
    if (!v) return;
    if (!v.paused) return v.pause();
    if (v.currentTime < start || v.currentTime >= end - 0.05) v.currentTime = start;
    v.play();
  };

  // Position suivie image par image pendant la lecture, qui s'arrête à la fin de l'extrait.
  useEffect(() => {
    if (!playing) return;
    let id = 0;
    const tick = () => {
      const v = video.current;
      if (!v) return;
      if (v.currentTime >= end) {
        v.pause();
        seek(end);
        return;
      }
      setPos(v.currentTime);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, end]);

  const save = async () => {
    video.current?.pause();
    setSaving(true);
    setError("");
    try {
      await invoke("trim_video", { id: entry.id, startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) });
      onSaved();
    } catch (e) {
      setError(errText(e));
      setSaving(false);
    }
  };

  const at = (x: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (x - r.left) / r.width)) * total;
  };
  const drag = (onMove: (s: number) => void) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0 || saving) return;
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      onMove(at(e.clientX));
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => e.currentTarget.hasPointerCapture(e.pointerId) && onMove(at(e.clientX)),
  });

  const pct = (s: number) => `${total ? (s / total) * 100 : 0}%`;
  const handle = (which: "start" | "end") => {
    const v = which === "start" ? start : end;
    return (
      <div
        className={`handle ${which}`}
        style={{ left: pct(v) }}
        role="slider"
        tabIndex={0}
        aria-label={t(which === "start" ? "trim_start" : "trim_end")}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={v}
        aria-valuetext={clock(v)}
        title={t(which === "start" ? "trim_start" : "trim_end")}
        {...drag((s) => move(which, s))}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 1 : 0.1;
          const d = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
          if (d && !saving) {
            e.preventDefault();
            move(which, v + d);
          }
        }}
      />
    );
  };

  return (
    <div
      className="trim"
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={t("trim")}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !saving) onClose();
        if (e.key === " " && !(e.target as HTMLElement).closest("button")) {
          e.preventDefault();
          play();
        }
      }}
    >
      <div className="screen">
        <video
          ref={video}
          src={convertFileSrc(entry.path)}
          preload="auto"
          onClick={play}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            setTotal(d);
            setRange([0, d]);
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onError={() => setError(t("trim_unreadable"))}
        />
      </div>
      <div className="track" ref={track} {...drag((s) => seek(s))}>
        <div className="rail" />
        <div className="kept" style={{ left: pct(start), right: `calc(100% - ${pct(end)})` }} />
        <div className="head" style={{ left: pct(pos) }} />
        {handle("start")}
        {handle("end")}
      </div>
      <div className="bar">
        <button className="icon-btn" title={t(playing ? "rec_pause" : "trim_play")} aria-label={t(playing ? "rec_pause" : "trim_play")} disabled={!total || saving} onClick={play}>
          <Icon name={playing ? "pause" : "play"} size={16} />
        </button>
        <span className="times">
          {clock(start)} – {clock(end)} · <b>{t("trim_length", { d: clock(end - start) })}</b>
        </span>
        {error && (
          <span className="error" role="alert">
            {error}
          </span>
        )}
        <div className="spacer" />
        <button className="btn ghost" disabled={saving} onClick={onClose}>
          {t("cancel")}
        </button>
        <button className="btn primary" disabled={!cut || saving} title={t("trim_save_tip")} onClick={save}>
          {t(saving ? "trim_saving" : "trim_save")}
        </button>
      </div>
    </div>
  );
}
