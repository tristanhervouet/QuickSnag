import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fmtDuration, loadSettings, type Rect } from "./api";
import { errText, t } from "./i18n";
import { Icon } from "./icons";
import { MicOptions, useMics } from "./MicOptions";
import { fits, REC_SIZES } from "./recSizes";

type Status = { active: boolean; kind: string; elapsed_ms: number; paused: boolean; w: number; h: number };
/** `saved` : un enregistrement vient de se terminer (vrai s'il a été copié). */
type Setup = { kind: string; w: number; h: number; mon: Rect; exact: boolean; saved: boolean | null; sound: boolean; mic: boolean; device: string; highlight: boolean; zoom: boolean };
type Toast = { kind: "image"; copied: boolean } | { kind: "text"; lines: number } | { kind: "error"; error: string };

/** Barre de contrôle d'un enregistrement, et petite confirmation après une image. */
export default function RecBar() {
  const [mode, setMode] = useState<"idle" | "setup" | "count" | "rec" | "finishing" | "toast">("idle");
  const [st, setSt] = useState<Status | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  /** Son ou micro indisponible : montré à la place de la liste des tailles. */
  const [problem, setProblem] = useState("");
  const [mics, refreshMics] = useMics();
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
    if (mode === "setup") refreshMics();
    if (mode === "setup") loadSettings().then(() => setSetup((s) => s && { ...s }));
  }, [mode]);

  useEffect(() => {
    if (!problem) return;
    const id = setTimeout(() => setProblem(""), 5000);
    return () => clearTimeout(id);
  }, [problem]);

  const begin = () => {
    setProblem("");
    invoke("rec_setup_start").catch((e) => setProblem(errText(e)));
  };
  const toggleSound = (source: "sound" | "mic") => {
    const on = !setup?.[source];
    setProblem("");
    invoke("rec_set_sound", { source, on })
      .then(() => setSetup((s) => s && { ...s, [source]: on }))
      .catch((e) => setProblem(errText(e)));
  };

  const toggleClicks = (effect: "highlight" | "zoom") => {
    const on = !setup?.[effect];
    invoke("rec_set_clicks", { effect, on })
      .then(() => setSetup((s) => s && { ...s, [effect]: on }))
      .catch((e) => setProblem(errText(e)));
  };

  const chooseMic = (id: string) => {
    setProblem("");
    invoke("rec_set_mic", { id })
      .then(() => setSetup((s) => s && { ...s, mic: true, device: id }))
      .catch((e) => setProblem(errText(e)));
  };

  // La confirmation laisse vite la place à la liste des tailles.
  const saved = mode === "setup" && setup?.saved != null;
  useEffect(() => {
    if (!saved) return;
    const id = setTimeout(() => setSetup((s) => s && { ...s, saved: null }), 2000);
    return () => clearTimeout(id);
  }, [saved]);

  useEffect(() => {
    if (mode !== "setup" && mode !== "count") return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") invoke("rec_setup_cancel");
      else if (e.key === "Enter" && mode === "setup" && !(e.target as HTMLElement).closest("select, button")) begin();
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
    const failed = toast.kind === "error" || (toast.kind === "text" && !toast.lines);
    const text =
      toast.kind === "error"
        ? errText(toast.error)
        : toast.kind === "text"
          ? toast.lines
            ? t(toast.lines > 1 ? "toast_text_lines" : "toast_text", { n: toast.lines })
            : t("toast_no_text")
          : t("toast_image") + (toast.copied ? ` ${t("toast_copied")}` : "");
    return (
      <div className="recbar toast">
        <div className={`ok ${failed ? "no" : ""}`}>
          <Icon name={failed ? "x" : "check"} size={14} />
        </div>
        <span title={text}>{text}</span>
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
        {problem ? (
          <span className="problem" role="alert">
            {problem}
          </span>
        ) : setup.saved != null ? (
          <span className="saved">
            <span className="ok">
              <Icon name="check" size={14} />
            </span>
            {t(setup.saved ? "rec_saved_copied" : "rec_saved")}
          </span>
        ) : (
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
        )}
        {setup.kind === "video" &&
          (["sound", "mic"] as const).map((k) => {
            const on = setup[k];
            const label = t(`rec_${k}_${on ? "on" : "off"}`);
            return (
              <button key={k} className={`src ${on ? "on" : ""}`} title={label} aria-label={label} aria-pressed={on} onClick={() => toggleSound(k)}>
                <Icon name={on ? k : `${k}off`} size={18} />
              </button>
            );
          })}
        {setup.kind === "video" && (
          <span className="micpick" title={`${t("mic_choose")} · ${mics?.find((m) => m.id === setup.device)?.name ?? t("mic_default")}`}>
            <Icon name="chevron" size={14} />
            <select
              aria-label={t("mic_choose")}
              value={setup.device}
              onPointerEnter={refreshMics}
              onChange={(e) => {
                chooseMic(e.target.value);
                e.target.blur();
              }}
            >
              <MicOptions mics={mics} device={setup.device} />
            </select>
          </span>
        )}
        {(["highlight", "zoom"] as const).map((k) => {
          const on = setup[k];
          const label = t(`rec_${k}_${on ? "on" : "off"}`);
          return (
            <button key={k} className={`src ${on ? "on" : ""}`} title={label} aria-label={label} aria-pressed={on} onClick={() => toggleClicks(k)}>
              <Icon name={k === "zoom" ? "zoom" : "click"} size={18} />
            </button>
          );
        })}
        <button className="stop" onClick={begin}>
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
      {st?.kind === "video" &&
        (["sound", "mic"] as const).map((k) => setup?.[k] && (
          <span key={k} className="live" title={t(`rec_${k}_on`)}>
            <Icon name={k} size={16} />
          </span>
        ))}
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
