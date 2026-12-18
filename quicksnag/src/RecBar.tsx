import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fmtDuration, loadSettings } from "./api";
import { t } from "./i18n";
import { Icon } from "./icons";

type Status = { active: boolean; kind: string; elapsed_ms: number; paused: boolean; w: number; h: number };
type Toast = { kind: string; copied: boolean };

/** Barre de contrôle d'un enregistrement, et petite confirmation après une capture. */
export default function RecBar() {
  const [mode, setMode] = useState<"idle" | "rec" | "finishing" | "toast">("idle");
  const [st, setSt] = useState<Status | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);

  useEffect(() => {
    loadSettings();
    const uns = [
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
