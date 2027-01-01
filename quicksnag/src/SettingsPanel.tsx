import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getVersion } from "@tauri-apps/api/app";
import { checkForUpdate, pendingUpdate } from "./updater";
import { applyTheme, type Settings, type SettingsView } from "./api";
import { ago, setLang, t, errText, type Key } from "./i18n";
import { Icon } from "./icons";
import { MicOptions, useMics } from "./MicOptions";

type Props = { view: SettingsView; onSaved: () => void; onFlash: (text: string, err?: boolean) => void };

const SECTIONS = ["sec_capture", "sec_output", "sec_recording", "sec_history", "sec_shortcuts", "sec_sync", "sec_general", "sec_update"] as const;

/** Icône de chaque section dans le menu. */
const SECTION_ICONS: Record<(typeof SECTIONS)[number], string> = {
  sec_capture: "camera",
  sec_output: "folder",
  sec_recording: "video",
  sec_history: "clock",
  sec_shortcuts: "keyboard",
  sec_sync: "sync",
  sec_general: "sliders",
  sec_update: "download",
};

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

/** Sans accents ni majuscules, pour comparer. */
const plain = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Autres mots (français et anglais) qui mènent à une section. */
const SECTION_WORDS: Partial<Record<Key, string>> = {
  sec_output: "sortie export taille dimension resolution",
  sec_recording: "film fps fluidite recording",
  sec_history: "stockage disque nettoyage storage",
  sec_shortcuts: "touche clavier hotkey keyboard combinaison",
  sec_sync: "cloud onedrive google drive dropbox partage pc",
  sec_update: "upgrade nouvelle version",
};

/** Filtre en cours, et mots de la section où se trouve la ligne. */
const Filter = createContext<{ words: string[]; section: string }>({ words: [], section: "" });

/** Une ligne de réglage, masquée si elle ne contient pas tous les mots cherchés. `words` : synonymes et choix proposés. */
function Row({ title, hint, words = "", col, children }: { title: string; hint?: string; words?: string; col?: boolean; children?: React.ReactNode }) {
  const f = useContext(Filter);
  if (f.words.length) {
    const hay = plain([title, hint, words, f.section].join(" "));
    if (!f.words.every((w) => hay.includes(w))) return null;
  }
  return (
    <div className={`row ${col ? "col" : ""}`}>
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

const MODIFIER_KEYS = ["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"];

function ShortcutInput({ value, onChange, allowEmpty }: { value: string; onChange: (v: string) => void; allowEmpty: boolean }) {
  const [wait, setWait] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!wait) return;
    invoke("set_editing_shortcut", { on: true });
    const handle = async (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "keydown" && ["Escape", "Delete", "Backspace"].includes(e.code)) {
        // Échap, Suppr ou Retour arrière : enlève le raccourci (ou annule s'il est obligatoire).
        if (allowEmpty) onChange("");
        return setWait(false);
      }
      if (MODIFIER_KEYS.includes(e.code)) return;
      // Impr. écran n'envoie que le relâchement de la touche.
      if (e.type === "keyup" && e.code !== "PrintScreen") return;
      // Nom de la touche selon la disposition du clavier (Windows) : « < », « S », « F9 »…
      const k = await invoke<string | null>("shortcut_key_label", { vk: e.keyCode }).catch(() => null);
      if (!k) return;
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
    <div className="inline sc-wrap">
      <button ref={ref} className={`field sc-input ${wait ? "wait" : ""}`} onClick={() => setWait(!wait)} onBlur={() => setWait(false)}>
        {wait ? t("shortcut_press") : value || t("shortcut_none")}
      </button>
      <button className="btn ghost small sc-clear" title={t("shortcut_clear")} disabled={!allowEmpty || !value} onClick={() => onChange("")}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

export default function SettingsPanel({ view, onSaved, onFlash }: Props) {
  const [s, setS] = useState<Settings>(view.settings);
  const [section, setSection] = useState<(typeof SECTIONS)[number]>("sec_capture");
  const [failed, setFailed] = useState<string[]>(view.failed_shortcuts);
  const [mics] = useMics();
  const [lock, setLock] = useState(view.settings.scale_width === view.settings.scale_height);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [dirs, setDirs] = useState<DirSuggestion[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  const refs = useRef<Record<string, HTMLElement | null>>({});

  // Une seule section à la fois, sauf pendant une recherche : toutes celles qui ont un résultat s'affichent.
  // Filtre : chaque ligne se masque elle-même ; une section sans ligne visible disparaît, dans le menu aussi.
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const words = plain(query).split(/\s+/).filter(Boolean);
  const [found, setFound] = useState<readonly string[]>(SECTIONS);
  useLayoutEffect(() => {
    const next = SECTIONS.filter((sec) => refs.current[sec]?.querySelector(".row"));
    setFound((p) => (p.join() === next.join() ? p : next));
  });
  useEffect(() => {
    panel.current?.scrollTo({ top: 0 });
  }, [query, section]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      search.current?.focus();
      search.current?.select();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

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
  // Un même raccourci ne peut servir qu'une fois : on le retire des autres lignes.
  const SC_KEYS = ["shortcut", "shortcut_image", "shortcut_gif", "shortcut_video", "shortcut_scroll", "shortcut_text", "shortcut_pin"] as const;
  const setShortcut = (k: (typeof SC_KEYS)[number], v: string) =>
    setS((p) => {
      const n = { ...p, [k]: v };
      if (v) for (const o of SC_KEYS) if (o !== k && n[o].toLowerCase() === v.toLowerCase()) n[o] = "";
      return n;
    });

  const saveAll = async () => {
    try {
      const f = await invoke<string[]>("set_settings", { settings: s });
      // Raccourci refusé par Windows : l'avertissement est dans la vue Raccourcis.
      if (f.some((x) => !failed.includes(x))) go("sec_shortcuts");
      setFailed(f);
      setLang(s.language === "auto" ? view.lang : s.language);
      applyTheme(s.appearance);
      onSaved();
      onFlash(t("saved"));
    } catch (e) {
      onFlash(errText(e), true);
    }
  };

  const pickDir = async (key: "capture_dir" | "save_dir" | "sync_dir") => {
    const d = await open({ directory: true, defaultPath: s[key] || undefined });
    if (typeof d === "string") set(key, d);
  };

  // Choisir une section dans le menu quitte la recherche et n'affiche plus qu'elle.
  const go = (sec: (typeof SECTIONS)[number]) => {
    setQuery("");
    setSection(sec);
  };

  const sec = (id: (typeof SECTIONS)[number], children: React.ReactNode) => (
    <section ref={(el) => { refs.current[id] = el; }} hidden={words.length ? !found.includes(id) : section !== id}>
      <h3>{t(id)}</h3>
      <Filter.Provider value={{ words, section: `${t(id)} ${SECTION_WORDS[id] ?? ""}` }}>{children}</Filter.Provider>
    </section>
  );

  return (
    <div className="settings">
      <nav>
        <div className="set-filter">
          <Icon name="search" size={15} />
          <input
            ref={search}
            className="field"
            value={query}
            placeholder={t("set_filter")}
            aria-label={t("set_filter")}
            title="Ctrl+F"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
          {query && (
            <button
              title={t("set_filter_clear")}
              aria-label={t("set_filter_clear")}
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
        {SECTIONS.filter((sec) => found.includes(sec)).map((sec) => (
          <button key={sec} className={!words.length && section === sec ? "on" : ""} aria-current={!words.length && section === sec} onClick={() => go(sec)}>
            <Icon name={SECTION_ICONS[sec]} size={16} />
            {t(sec)}
          </button>
        ))}
      </nav>
      <div className={`panel ${words.length ? "filtering" : ""}`} ref={panel}>
        {found.length === 0 && <p className="set-none" role="status">{t("set_filter_none", { q: query.trim() })}</p>}
        {sec("sec_capture", <>
        <Row title={t("default_mode")} words={[t("image"), t("gif"), t("video"), t("scroll"), t("text"), t("pin")].join(" ")} hint={t("default_mode_hint")}>
          <select className="field" value={s.default_mode} onChange={(e) => set("default_mode", e.target.value)}>
            <option value="ask">{t("mode_ask")}</option>
            <option value="image">{t("image")}</option>
            <option value="gif">{t("gif")}</option>
            <option value="video">{t("video")}</option>
            <option value="scroll">{t("scroll")}</option>
            <option value="text">{t("text")}</option>
            <option value="pin">{t("pin")}</option>
          </select>
        </Row>
        <Row title={t("copy_to_clipboard")} words="copier coller clipboard paste" hint={t("copy_to_clipboard_hint")}>
          <Switch checked={s.copy_to_clipboard} onChange={(v) => set("copy_to_clipboard", v)} />
        </Row>
        <Row title={t("hide_on_capture")} words="cacher fermer reduire fenetre hide window" hint={t("hide_on_capture_hint")}>
          <Switch checked={s.hide_on_capture} onChange={(v) => set("hide_on_capture", v)} />
        </Row>
        <Row title={t("open_editor")} words="annotation" hint={t("open_editor_hint")}>
          <Switch checked={s.open_editor} onChange={(v) => set("open_editor", v)} />
        </Row>
        <Row title={t("open_history_after_record")} hint={t("open_history_after_record_hint")}>
          <Switch checked={s.open_history_after_record} onChange={(v) => set("open_history_after_record", v)} />
        </Row>
        <Row title={t("cursor_image")} words="souris pointeur mouse pointer">
          <Switch checked={s.cursor_image} onChange={(v) => set("cursor_image", v)} />
        </Row>
        <Row title={t("cursor_video")} words="souris pointeur mouse pointer">
          <Switch checked={s.cursor_video} onChange={(v) => set("cursor_video", v)} />
        </Row>
        <Row title={t("record_sound")} words="audio volume haut-parleur speaker">
          <Switch checked={s.record_sound} onChange={(v) => set("record_sound", v)} />
        </Row>
        <Row title={t("record_mic")} words="audio microphone voix voice son sound" hint={t("record_mic_hint")}>
          <Switch checked={s.record_mic} onChange={(v) => set("record_mic", v)} />
        </Row>
        {s.record_mic && (
          <Row title={t("mic_choose")} words="audio microphone peripherique device">
            <select className="field" value={s.mic_device} onChange={(e) => set("mic_device", e.target.value)}>
              <MicOptions mics={mics} device={s.mic_device} />
            </select>
          </Row>
        )}
        <Row title={t("countdown_beep")} words="son sound decompte bip">
          <Switch checked={s.countdown_beep} onChange={(v) => set("countdown_beep", v)} />
        </Row>
        </>)}

        {sec("sec_output", <>
        <Row title={t("image_format")} words={`png jpg jpeg ${t("jpg_quality")}`}>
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
        <Row title={t("scale")} words="redimensionner reduire resize pourcentage" hint={t("scale_hint")}>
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
        <Row title={t("max_size")} words="redimensionner limite resize" hint={t("max_size_hint")}>
          <div className="inline">
            <span>{t("max_width")}</span>
            <Num value={s.max_width} onChange={(v) => set("max_width", v)} />
            <span>{t("max_height")}</span>
            <Num value={s.max_height} onChange={(v) => set("max_height", v)} />
          </div>
        </Row>
        </>)}

        {sec("sec_recording", <>
        <Row title={t("gif_fps")} words="fps fluidite">
          <Num value={s.gif_fps} min={1} max={50} onChange={(v) => set("gif_fps", v)} />
        </Row>
        <Row title={t("video_fps")} words="fps fluidite">
          <Num value={s.video_fps} min={5} max={60} onChange={(v) => set("video_fps", v)} />
        </Row>
        <Row title={t("video_quality")} words="mp4 poids compression">
          <div className="seg">
            {(["low", "medium", "high"] as const).map((q) => (
              <button key={q} className={s.video_quality === q ? "on" : ""} onClick={() => set("video_quality", q)}>
                {t(`q_${q}` as Key)}
              </button>
            ))}
          </div>
        </Row>
        <Row title={t("max_record")} words="temps limite duration">
          <Num value={s.max_record_seconds} max={36000} onChange={(v) => set("max_record_seconds", v)} />
        </Row>
        <Row title={t("click_highlight")} words="souris clic mouse click cercle">
          <Switch checked={s.click_highlight} onChange={(v) => set("click_highlight", v)} />
        </Row>
        {s.click_highlight && (
          <>
            <Row title={t("click_style")} words="souris clic mouse click cercle anneau halo ring glow couleur">
              <div className="seg">
                {(["disc", "ring", "glow"] as const).map((k) => (
                  <button key={k} className={`click-style ${s.click_style === k ? "on" : ""}`} aria-pressed={s.click_style === k} onClick={() => set("click_style", k)}>
                    <i className={k} /> {t(`click_${k}`)}
                  </button>
                ))}
              </div>
            </Row>
            <Row title={t("click_level")} words="souris clic mouse click taille size discret large">
              <div className="seg">
                {([1, 2, 3] as const).map((v) => (
                  <button key={v} className={s.click_level === v ? "on" : ""} aria-pressed={s.click_level === v} onClick={() => set("click_level", v)}>
                    {t(`click_level_${v}`)}
                  </button>
                ))}
              </div>
            </Row>
          </>
        )}
        <Row title={t("click_zoom")} words="souris clic mouse click loupe agrandir" hint={t("click_zoom_hint")}>
          <Switch checked={s.click_zoom} onChange={(v) => set("click_zoom", v)} />
        </Row>
        {s.click_zoom && (
          <Row title={t("click_zoom_level")} words="souris clic mouse click agrandir intensite niveau">
            <div className="seg">
              {([1, 2, 3] as const).map((v) => (
                <button key={v} className={s.click_zoom_level === v ? "on" : ""} aria-pressed={s.click_zoom_level === v} onClick={() => set("click_zoom_level", v)}>
                  {t(`click_zoom_${v}`)}
                </button>
              ))}
            </div>
          </Row>
        )}
        </>)}

        {sec("sec_history", <>
        <Row title={t("history_max")} words="limite nombre conserver supprimer" hint={t("history_max_hint")}>
          <Num value={s.history_max} min={1} max={10000} onChange={(v) => set("history_max", v)} />
        </Row>
        <Row col title={t("capture_dir")} hint={t("capture_dir_hint", { dir: view.default_capture_dir })} words="emplacement repertoire chemin folder path">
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
        </Row>
        <Row col title={t("save_dir")} hint={t("save_dir_hint", { dir: view.default_save_dir })} words="bureau desktop enregistrer emplacement repertoire chemin folder path">
          <div className="inline">
            <input className="field wide" value={s.save_dir} placeholder={view.default_save_dir} onChange={(e) => set("save_dir", e.target.value)} />
            <button className="btn" onClick={() => pickDir("save_dir")}>
              {t("browse")}
            </button>
            {s.save_dir && (
              <button className="btn ghost" onClick={() => set("save_dir", "")}>
                {t("reset")}
              </button>
            )}
          </div>
        </Row>
        </>)}

        {sec("sec_shortcuts", <>
        {failed.map((sc) => (
          <div key={sc} className="warnbox">
            {t("shortcut_failed", { sc })}
          </div>
        ))}
        <p style={{ color: "var(--muted)", margin: "0 0 8px" }}>{t("shortcut_hint")}</p>
        <Row title={t("shortcut_main")}>
          <ShortcutInput value={s.shortcut} allowEmpty={false} onChange={(v) => setShortcut("shortcut", v)} />
        </Row>
        <Row title={t("shortcut_image")}>
          <ShortcutInput value={s.shortcut_image} allowEmpty onChange={(v) => setShortcut("shortcut_image", v)} />
        </Row>
        <Row title={t("shortcut_gif")}>
          <ShortcutInput value={s.shortcut_gif} allowEmpty onChange={(v) => setShortcut("shortcut_gif", v)} />
        </Row>
        <Row title={t("shortcut_video")}>
          <ShortcutInput value={s.shortcut_video} allowEmpty onChange={(v) => setShortcut("shortcut_video", v)} />
        </Row>
        <Row title={t("shortcut_scroll")}>
          <ShortcutInput value={s.shortcut_scroll} allowEmpty onChange={(v) => setShortcut("shortcut_scroll", v)} />
        </Row>
        <Row title={t("shortcut_text")} words="ocr lire reconnaissance">
          <ShortcutInput value={s.shortcut_text} allowEmpty onChange={(v) => setShortcut("shortcut_text", v)} />
        </Row>
        <Row title={t("shortcut_pin")} hint={t("pin_tip")}>
          <ShortcutInput value={s.shortcut_pin} allowEmpty onChange={(v) => setShortcut("shortcut_pin", v)} />
        </Row>
        </>)}

        {sec("sec_sync", <>
        <Row title={t("sync_enable")} words="dossier repertoire folder couleurs styles" hint={t("sync_hint")}>
          <Switch checked={s.sync_enabled} onChange={(v) => set("sync_enabled", v)} />
        </Row>
        {s.sync_enabled && (
          <Row
            col
            title={t("sync_dir")}
            words="repertoire chemin folder path"
            hint={
              sync?.enabled && sync.dir
                ? `${sync.dir} — ${sync.error ? errText(sync.error) : sync.last_sync ? t("sync_status", { when: ago(sync.last_sync), n: sync.devices }) : t("sync_never")}`
                : undefined
            }
          >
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
          </Row>
        )}
        </>)}

        {sec("sec_general", <>
        <Row title={t("language")} words="francais english anglais french">
          <select className="field" value={s.language} onChange={(e) => set("language", e.target.value)}>
            <option value="auto">{t("lang_auto")}</option>
            <option value="fr">Français</option>
            <option value="en">English</option>
          </select>
        </Row>
        <Row title={t("appearance")} words={`theme mode ${t("app_light")} ${t("app_dark")}`}>
          <select className="field" value={s.appearance} onChange={(e) => set("appearance", e.target.value)}>
            <option value="auto">{t("app_auto")}</option>
            <option value="light">{t("app_light")}</option>
            <option value="dark">{t("app_dark")}</option>
          </select>
        </Row>
        <Row title={t("autostart")} words="demarrage startup boot ouverture session">
          <Switch checked={s.autostart} onChange={(v) => set("autostart", v)} />
        </Row>
        </>)}

        {sec("sec_update", <>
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
        </>)}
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
