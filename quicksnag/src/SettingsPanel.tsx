import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getVersion } from "@tauri-apps/api/app";
import { checkForUpdate, pendingUpdate } from "./updater";
import { applyTheme, type Settings, type SettingsView } from "./api";
import { ago, setLang, t, errText, type Key } from "./i18n";
import { Icon } from "./icons";

type Props = { view: SettingsView; onSaved: () => void; onFlash: (text: string, err?: boolean) => void };

const SECTIONS = ["sec_capture", "sec_output", "sec_recording", "sec_history", "sec_shortcuts", "sec_sync", "sec_general", "sec_update"] as const;

type SyncStatus = { enabled: boolean; dir: string; last_sync: number; devices: number; error: string };
type DirSuggestion = { label: string; path: string };

function Switch({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span />
    </label>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div className="row">
      <div className="label">
        <b>{title}</b>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}

function Num({ value, onChange, min = 0, max = 100000, step = 1 }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  return (
    <input
      className="field"
      type="number"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onChange(Math.max(min, Math.min(max, Number(e.target.value) || 0)))}
    />
  );
}

/** Nom de touche au format des raccourcis Tauri (Ctrl+Shift+X, F9, PrintScreen…). */
function keyName(e: KeyboardEvent): string | null {
  const c = e.code;
  if (["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"].includes(c)) return null;
  if (c.startsWith("Key")) return c.slice(3);
  if (c.startsWith("Digit")) return c.slice(5);
  return c;
}

function ShortcutInput({ value, onChange, allowEmpty }: { value: string; onChange: (v: string) => void; allowEmpty: boolean }) {
  const [wait, setWait] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!wait) return;
    invoke("set_editing_shortcut", { on: true });
    const handle = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape") return setWait(false);
      if ((e.code === "Delete" || e.code === "Backspace") && allowEmpty) {
        onChange("");
        return setWait(false);
      }
      const k = keyName(e);
      // Impr. écran n'envoie que le relâchement de la touche.
      if (!k || (e.type === "keyup" && k !== "PrintScreen")) return;
      const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean);
      // Une simple lettre ne suffit pas (elle bloquerait la saisie partout) ; F1-F24 et Impr. écran, si.
      if (!mods.length && !/^F\d+$/.test(k) && k !== "PrintScreen" && k !== "Pause" && k !== "ScrollLock") return;
      onChange([...mods, k].join("+"));
      setWait(false);
    };
    window.addEventListener("keydown", handle, true);
    window.addEventListener("keyup", handle, true);
    return () => {
      window.removeEventListener("keydown", handle, true);
      window.removeEventListener("keyup", handle, true);
      invoke("set_editing_shortcut", { on: false });
    };
  }, [wait]);
  return (
    <button ref={ref} className={`field sc-input ${wait ? "wait" : ""}`} onClick={() => setWait(!wait)} onBlur={() => setWait(false)}>
      {wait ? t("shortcut_press") : value || t("shortcut_none")}
    </button>
  );
}

export default function SettingsPanel({ view, onSaved, onFlash }: Props) {
  const [s, setS] = useState<Settings>(view.settings);
  const [section, setSection] = useState<(typeof SECTIONS)[number]>("sec_capture");
  const [failed, setFailed] = useState<string[]>(view.failed_shortcuts);
  const [lock, setLock] = useState(view.settings.scale_width === view.settings.scale_height);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [dirs, setDirs] = useState<DirSuggestion[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  const refs = useRef<Record<string, HTMLHeadingElement | null>>({});

  useEffect(() => setS(view.settings), [view.settings]);
  useEffect(() => {
    invoke<DirSuggestion[]>("sync_suggest").then(setDirs);
    const poll = () => invoke<SyncStatus>("sync_status").then(setSync);
    poll();
    const id = setInterval(poll, 3000);
    return () => clearInterval(id);
  }, []);

  const [version, setVersion] = useState("");
  const [upd, setUpd] = useState<"idle" | "checking" | "uptodate" | "available" | "installing" | "error">(
    pendingUpdate() ? "available" : "idle",
  );
  const [updVersion, setUpdVersion] = useState(pendingUpdate()?.version ?? "");
  const [updError, setUpdError] = useState("");
  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);
  const checkUpdate = async () => {
    setUpd("checking");
    setUpdError("");
    try {
      const u = await checkForUpdate();
      setUpdVersion(u?.version ?? "");
      setUpd(u ? "available" : "uptodate");
    } catch (e) {
      setUpdError(String(e));
      setUpd("error");
    }
  };
  const installUpdate = async () => {
    const u = pendingUpdate();
    if (!u) return;
    setUpd("installing");
    try {
      await u.downloadAndInstall();
      await invoke("restart_app");
    } catch (e) {
      setUpdError(String(e));
      setUpd("error");
    }
  };

  const dirty = JSON.stringify(s) !== JSON.stringify(view.settings);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((p) => ({ ...p, [k]: v }));

  const saveAll = async () => {
    try {
      const f = await invoke<string[]>("set_settings", { settings: s });
      setFailed(f);
      setLang(s.language === "auto" ? view.lang : s.language);
      applyTheme(s.appearance);
      onSaved();
      onFlash(t("saved"));
    } catch (e) {
      onFlash(errText(e), true);
    }
  };

  const pickDir = async (key: "capture_dir" | "sync_dir") => {
    const d = await open({ directory: true, defaultPath: s[key] || undefined });
    if (typeof d === "string") set(key, d);
  };

  const go = (sec: (typeof SECTIONS)[number]) => {
    setSection(sec);
    refs.current[sec]?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const h3 = (sec: (typeof SECTIONS)[number]) => <h3 ref={(el) => { refs.current[sec] = el; }}>{t(sec)}</h3>;

  return (
    <div className="settings">
      <nav>
        {SECTIONS.map((sec) => (
          <button key={sec} className={section === sec ? "on" : ""} onClick={() => go(sec)}>
            {t(sec)}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <button onClick={() => invoke("quit_app")}>{t("quit")}</button>
      </nav>
      <div className="panel" ref={panel}>
        {h3("sec_capture")}
        <Row title={t("default_mode")} hint={t("default_mode_hint")}>
          <select className="field" value={s.default_mode} onChange={(e) => set("default_mode", e.target.value)}>
            <option value="ask">{t("mode_ask")}</option>
            <option value="image">{t("image")}</option>
            <option value="gif">{t("gif")}</option>
            <option value="video">{t("video")}</option>
          </select>
        </Row>
        <Row title={t("copy_to_clipboard")} hint={t("copy_to_clipboard_hint")}>
          <Switch checked={s.copy_to_clipboard} onChange={(v) => set("copy_to_clipboard", v)} />
        </Row>
        <Row title={t("open_editor")} hint={t("open_editor_hint")}>
          <Switch checked={s.open_editor} onChange={(v) => set("open_editor", v)} />
        </Row>
        <Row title={t("cursor_image")}>
          <Switch checked={s.cursor_image} onChange={(v) => set("cursor_image", v)} />
        </Row>
        <Row title={t("cursor_video")}>
          <Switch checked={s.cursor_video} onChange={(v) => set("cursor_video", v)} />
        </Row>

        {h3("sec_output")}
        <Row title={t("image_format")}>
          <div className="seg">
            {["png", "jpg"].map((f) => (
              <button key={f} className={s.image_format === f ? "on" : ""} onClick={() => set("image_format", f)}>
                {f.toUpperCase()}
              </button>
            ))}
          </div>
        </Row>
        {s.image_format === "jpg" && (
          <Row title={t("jpg_quality")}>
            <Num value={s.jpg_quality} min={30} max={100} onChange={(v) => set("jpg_quality", v)} />
          </Row>
        )}
        <Row title={t("scale")} hint={t("scale_hint")}>
          <div className="inline">
            <span>{t("scale_width")}</span>
            <Num value={s.scale_width} min={5} max={100} onChange={(v) => setS((p) => ({ ...p, scale_width: v, scale_height: lock ? v : p.scale_height }))} />
            <span>{t("scale_height")}</span>
            <Num value={s.scale_height} min={5} max={100} onChange={(v) => setS((p) => ({ ...p, scale_height: v, scale_width: lock ? v : p.scale_width }))} />
            <label className="inline" title={t("scale_lock")}>
              <input type="checkbox" checked={lock} onChange={(e) => setLock(e.target.checked)} />
              {t("scale_lock")}
            </label>
          </div>
        </Row>
        <Row title={t("max_size")} hint={t("max_size_hint")}>
          <div className="inline">
            <span>{t("max_width")}</span>
            <Num value={s.max_width} onChange={(v) => set("max_width", v)} />
            <span>{t("max_height")}</span>
            <Num value={s.max_height} onChange={(v) => set("max_height", v)} />
          </div>
        </Row>

        {h3("sec_recording")}
        <Row title={t("gif_fps")}>
          <Num value={s.gif_fps} min={1} max={50} onChange={(v) => set("gif_fps", v)} />
        </Row>
        <Row title={t("video_fps")}>
          <Num value={s.video_fps} min={5} max={60} onChange={(v) => set("video_fps", v)} />
        </Row>
        <Row title={t("video_quality")}>
          <div className="seg">
            {(["low", "medium", "high"] as const).map((q) => (
              <button key={q} className={s.video_quality === q ? "on" : ""} onClick={() => set("video_quality", q)}>
                {t(`q_${q}` as Key)}
              </button>
            ))}
          </div>
        </Row>
        <Row title={t("max_record")}>
          <Num value={s.max_record_seconds} max={36000} onChange={(v) => set("max_record_seconds", v)} />
        </Row>

        {h3("sec_history")}
        <Row title={t("history_max")} hint={t("history_max_hint")}>
          <Num value={s.history_max} min={1} max={10000} onChange={(v) => set("history_max", v)} />
        </Row>
        <div className="row col">
          <div className="label">
            <b>{t("capture_dir")}</b>
            <small>{t("capture_dir_hint", { dir: view.default_capture_dir })}</small>
          </div>
          <div className="inline">
            <input className="field wide" value={s.capture_dir} placeholder={view.default_capture_dir} onChange={(e) => set("capture_dir", e.target.value)} />
            <button className="btn" onClick={() => pickDir("capture_dir")}>
              {t("browse")}
            </button>
            {s.capture_dir && (
              <button className="btn ghost" onClick={() => set("capture_dir", "")}>
                {t("reset")}
              </button>
            )}
          </div>
        </div>

        {h3("sec_shortcuts")}
        {failed.map((sc) => (
          <div key={sc} className="warnbox">
            {t("shortcut_failed", { sc })}
          </div>
        ))}
        <p style={{ color: "var(--muted)", margin: "0 0 8px" }}>{t("shortcut_hint")}</p>
        <Row title={t("shortcut_main")}>
          <ShortcutInput value={s.shortcut} allowEmpty={false} onChange={(v) => set("shortcut", v)} />
        </Row>
        <Row title={t("shortcut_image")}>
          <ShortcutInput value={s.shortcut_image} allowEmpty onChange={(v) => set("shortcut_image", v)} />
        </Row>
        <Row title={t("shortcut_gif")}>
          <ShortcutInput value={s.shortcut_gif} allowEmpty onChange={(v) => set("shortcut_gif", v)} />
        </Row>
        <Row title={t("shortcut_video")}>
          <ShortcutInput value={s.shortcut_video} allowEmpty onChange={(v) => set("shortcut_video", v)} />
        </Row>

        {h3("sec_sync")}
        <Row title={t("sync_enable")} hint={t("sync_hint")}>
          <Switch checked={s.sync_enabled} onChange={(v) => set("sync_enabled", v)} />
        </Row>
        {s.sync_enabled && (
          <div className="row col">
            <div className="label">
              <b>{t("sync_dir")}</b>
              {sync?.enabled && sync.dir && (
                <small>
                  {sync.dir} — {sync.error ? errText(sync.error) : sync.last_sync ? t("sync_status", { when: ago(sync.last_sync), n: sync.devices }) : t("sync_never")}
                </small>
              )}
            </div>
            <div className="inline">
              <input className="field wide" value={s.sync_dir} onChange={(e) => set("sync_dir", e.target.value)} />
              <button className="btn" onClick={() => pickDir("sync_dir")}>
                {t("browse")}
              </button>
              {sync?.enabled && (
                <button className="btn ghost" onClick={() => invoke("sync_now").then(() => invoke<SyncStatus>("sync_status").then(setSync)).catch((e) => onFlash(errText(e), true))}>
                  <Icon name="sync" size={16} /> {t("sync_now")}
                </button>
              )}
            </div>
            {dirs.length > 0 && (
              <div className="inline">
                {dirs.map((d) => (
                  <button key={d.path} className="btn small" onClick={() => set("sync_dir", d.path)} title={d.path}>
                    {d.label} · {d.path}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {h3("sec_general")}
        <Row title={t("language")}>
          <select className="field" value={s.language} onChange={(e) => set("language", e.target.value)}>
            <option value="auto">{t("lang_auto")}</option>
            <option value="fr">Français</option>
            <option value="en">English</option>
          </select>
        </Row>
        <Row title={t("appearance")}>
          <select className="field" value={s.appearance} onChange={(e) => set("appearance", e.target.value)}>
            <option value="auto">{t("app_auto")}</option>
            <option value="light">{t("app_light")}</option>
            <option value="dark">{t("app_dark")}</option>
          </select>
        </Row>
        <Row title={t("autostart")}>
          <Switch checked={s.autostart} onChange={(v) => set("autostart", v)} />
        </Row>
        {h3("sec_update")}
        <Row
          title={t("update_version").replace("{v}", version)}
          hint={
            upd === "uptodate"
              ? t("update_none")
              : upd === "available"
                ? t("update_available").replace("{v}", updVersion)
                : upd === "error"
                  ? `${t("update_error")} ${updError}`
                  : undefined
          }
        >
          {upd === "available" || upd === "installing" ? (
            <button className="btn primary" disabled={upd === "installing"} onClick={installUpdate}>
              <Icon name="download" size={16} /> {upd === "installing" ? t("update_installing") : t("update_install")}
            </button>
          ) : (
            <button className="btn" disabled={upd === "checking"} onClick={checkUpdate}>
              {upd === "checking" ? t("update_checking") : t("update_check")}
            </button>
          )}
        </Row>
      </div>
      {dirty && (
        <div className="savebar">
          <span>{t("unsaved")}</span>
          <button className="btn ghost" onClick={() => setS(view.settings)}>
            {t("discard")}
          </button>
          <button className="btn primary" onClick={saveAll}>
            <Icon name="check" size={16} /> {t("save")}
          </button>
        </div>
      )}
    </div>
  );
}
