import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fmtDuration, loadSettings, type Rect } from "./api";
import { t } from "./i18n";
import { Icon } from "./icons";
import { fits, REC_SIZES } from "./recSizes";

type Status = { active: boolean; kind: string; elapsed_ms: number; paused: boolean; w: number; h: number };
type Setup = { kind: string; w: number; h: number; mon: Rect; exact: boolean };
type Toast = { kind: string; copied: boolean };

/** Barre de contrôle d'un enregistrement, et petite confirmation après une capture. */
export default function RecBar() {
  const [mode, setMode] = useState<"idle" | "setup" | "count" | "rec" | "finishing" | "toast">("idle");
  const [st, setSt] = useState<Status | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);

  useEffect(() => {
    loadSettings();
    const uns = [
      listen<Setup>("rec-setup", (e) => {
        setSetup(e.payload);
        setMode("setup");
      }),
      listen<{ phase: string }>("frame-phase", (e) => e.payload.phase === "count" && setMode("count")),
      listen("rec-start", () => {
        loadSettings();
        setMode("rec");
      }),
      listen("rec-finishing", () => setMode("finishing")),
      listen<Toast>("toast", (e) => {
        loadSettings().then(() => {
          setToast(e.payload);
          setMode("toast");
        });
      }),
    ];
    return () => uns.forEach((u) => u.then((f) => f()));
  }, []);

  // La langue a pu changer depuis la dernière fois.
  useEffect(() => {
    if (mode === "setup") loadSettings().then(() => setSetup((s) => s && { ...s }));
  }, [mode]);

  useEffect(() => {
    if (mode !== "setup" && mode !== "count") return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") invoke("rec_setup_cancel");
      else if (e.key === "Enter" && mode === "setup" && !(e.target as HTMLElement).closest("select, button")) invoke("rec_setup_start");
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [mode]);

  useEffect(() => {
    if (mode !== "rec") return;
    const poll = () => invoke<Status>("rec_status").then(setSt);
    poll();
    const id = setInterval(poll, 250);
    return () => clearInterval(id);
  }, [mode]);

  if (mode === "toast" && toast) {
    const title = toast.kind === "gif" ? t("toast_gif") : toast.kind === "video" ? t("toast_video") : t("toast_image");
    const copied = toast.kind === "image" ? t("toast_copied") : t("toast_copied_m");
    return (
      <div className="recbar toast">
        <div className="ok">
          <Icon name="check" size={14} />
        </div>
        <span>
          {title}
          {toast.copied && ` ${copied}`}
        </span>
      </div>
    );
  }

  if ((mode === "setup" || mode === "count") && setup) {
    const abort = (
      <button title={t("rec_abort")} onClick={() => invoke("rec_setup_cancel")}>
        <Icon name="x" size={16} />
      </button>
    );
    if (mode === "count") {
      return (
        <div className="recbar">
          <div className="dot" />
          <span className="kind">{t("rec_countdown")}</span>
          {abort}
        </div>
      );
    }
    const { mon, w, h } = setup;
    const value = REC_SIZES.some((s) => s.w === w && s.h === h && setup.exact) ? `${w}x${h}` : w === mon.w && h === mon.h ? "0x0" : "";
    return (
      <div className="recbar">
        <span className="fmt">{setup.kind === "gif" ? "GIF" : "MP4"}</span>
        <select
          title={t("rec_size")}
          value={value}
          onChange={(e) => {
            const [nw, nh] = e.target.value.split("x").map(Number);
            invoke("rec_setup_size", { w: nw, h: nh });
            e.target.blur();
          }}
        >
          {!value && (
            <option value="" disabled>
              {t("size_custom")} · {w} × {h}
            </option>
          )}
          {REC_SIZES.map((s) => (
            <option key={`${s.w}x${s.h}`} value={`${s.w}x${s.h}`} disabled={!fits(s, mon)}>
              {s.name.startsWith("size_") ? t(s.name as "size_square") : s.name} · {s.w} × {s.h}
            </option>
          ))}
          <option value="0x0">
            {t("sel_full")} · {mon.w} × {mon.h}
          </option>
        </select>
        <button className="stop" onClick={() => invoke("rec_setup_start")}>
          <span className="rec-dot" /> {t("rec_start")}
        </button>
        {abort}
      </div>
    );
  }

  if (mode === "finishing") {
    return (
      <div className="recbar toast">
        <span>{t("rec_finishing")}</span>
      </div>
    );
  }

  const paused = st?.paused ?? false;
  return (
    <div className="recbar" data-tauri-drag-region>
      <div className={`dot ${paused ? "paused" : ""}`} />
      <span className="time">{fmtDuration(st?.elapsed_ms ?? 0)}</span>
      <span className="kind" data-tauri-drag-region>
        {st?.kind === "gif" ? "GIF" : "MP4"} · {st?.w} × {st?.h}
      </span>
      <button title={paused ? t("rec_resume") : t("rec_pause")} onClick={() => invoke("rec_control", { action: paused ? "resume" : "pause" })}>
        <Icon name={paused ? "play" : "pause"} size={16} />
      </button>
      <button title={t("rec_cancel")} onClick={() => invoke("rec_control", { action: "cancel" })}>
        <Icon name="x" size={16} />
      </button>
      <button className="stop" title={t("rec_stop")} onClick={() => invoke("rec_control", { action: "stop" })}>
        <Icon name="stop" size={14} /> {t("rec_stop")}
      </button>
    </div>
  );
}
