import { useEffect, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save, ask } from "@tauri-apps/plugin-dialog";
import { fmtBytes, fmtDuration, type Entry, type SettingsView } from "./api";
import { ago, t, errText } from "./i18n";

const DAY = 86_400_000;
const startOfDay = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
const locale = () => document.documentElement.lang || undefined;

/** Regroupe les captures (déjà triées de la plus récente à la plus ancienne) par période. */
function groupByDay(items: Entry[]): { key: string; label: string; items: Entry[] }[] {
  const today = startOfDay(Date.now());
  const out: { key: string; label: string; items: Entry[] }[] = [];
  for (const e of items) {
    const day = startOfDay(e.created_at);
    let key: string;
    let label: string;
    if (day >= today) [key, label] = ["today", t("group_today")];
    else if (day >= today - DAY) [key, label] = ["yesterday", t("group_yesterday")];
    else if (day >= today - 6 * DAY) [key, label] = ["week", t("group_week")];
    else {
      const d = new Date(e.created_at);
      key = `${d.getFullYear()}-${d.getMonth()}`;
      label = d.toLocaleDateString(locale(), { month: "long", year: "numeric" });
    }
    const last = out[out.length - 1];
    if (last?.key === key) last.items.push(e);
    else out.push({ key, label, items: [e] });
  }
  return out;
}

/** Date sous la vignette : relative aujourd'hui, l'heure hier, la date au-delà. */
function when(ms: number, group: string): string {
  if (group === "today") return ago(ms);
  const d = new Date(ms);
  if (group === "yesterday") return d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
}

const fileType = (e: Entry) =>
  e.kind === "gif" ? "GIF" : e.kind === "video" ? "MP4" : e.path.toLowerCase().endsWith(".jpg") ? "JPG" : "PNG";
import { Icon } from "./icons";
import { startCapture } from "./MainWindow";
import Trim from "./Trim";

type Props = { view: SettingsView; onFlash: (text: string, err?: boolean) => void };

export default function History({ view, onFlash }: Props) {
  const [items, setItems] = useState<Entry[]>([]);
  const [filter, setFilter] = useState<"all" | "image" | "gif" | "video">("all");
  const [menu, setMenu] = useState<{ x: number; y: number; e: Entry } | null>(null);

  const [trim, setTrim] = useState<Entry | null>(null);

  const reload = () => invoke<Entry[]>("list_history").then(setItems);

  useEffect(() => {
    reload();
    const un = listen("history-changed", reload);
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      un.then((f) => f());
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, []);

  const run = (p: Promise<unknown>, ok?: string) =>
    p.then(() => ok && onFlash(ok)).catch((e) => onFlash(errText(e), true));

  const copy = (e: Entry) => run(invoke("copy_capture", { id: e.id }), t("copied"));
  const copyText = (e: Entry) =>
    invoke<number>("copy_capture_text", { id: e.id })
      .then((n) => (n ? onFlash(t(n > 1 ? "toast_text_lines" : "toast_text", { n })) : onFlash(t("toast_no_text"), true)))
      .catch((x) => onFlash(errText(x), true));
  const pin = (e: Entry) => run(invoke("pin_capture", { id: e.id }));
  const edit = (e: Entry) => run(invoke("edit_capture", { id: e.id }));
  const open = (e: Entry) => run(invoke("open_capture", { id: e.id }));
  const reveal = (e: Entry) => run(invoke("reveal_capture", { id: e.id }));
  const del = (e: Entry) => run(invoke("delete_capture", { id: e.id }));
  const saveAs = async (e: Entry) => {
    const ext = e.path.split(".").pop() ?? "png";
    const name = e.path.split(/[\\/]/).pop();
    const filters =
      e.kind === "image"
        ? [
            { name: "PNG", extensions: ["png"] },
            { name: "JPG", extensions: ["jpg", "jpeg"] },
          ].sort((a) => (a.extensions.includes(ext) ? -1 : 1))
        : [{ name: ext.toUpperCase(), extensions: [ext] }];
    const dest = await save({ defaultPath: name, filters });
    if (dest) run(invoke("export_capture", { id: e.id, dest }));
  };
  const clear = async () => {
    if (await ask(t("clear_confirm", { n: items.length }), { kind: "warning", title: "QuickSnag" })) run(invoke("clear_history"));
  };

  const shown = items.filter((e) => filter === "all" || e.kind === filter);
  const groups = groupByDay(shown);
  const shortcut = view.settings.shortcut;

  return (
    <>
      <div className="toolbar">
        <button className="btn primary" onClick={() => startCapture("image")}>
          <Icon name="image" /> {t("capture")}
        </button>
        {(["scroll", "gif", "video", "text", "pin"] as const).map((m) => (
          <button key={m} className="icon-btn tool" title={t(`tip_${m}`)} aria-label={t(`tip_${m}`)} onClick={() => startCapture(m)}>
            <Icon name={m === "text" ? "ocr" : m} />
          </button>
        ))}
        <div className="spacer" />
        <div className="pills">
          {(["all", "image", "gif", "video"] as const).map((f) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {t(f === "all" ? "filter_all" : f === "image" ? "filter_images" : f === "gif" ? "filter_gifs" : "filter_videos")}
              {filter === f && shown.length > 0 && ` · ${shown.length}`}
            </button>
          ))}
        </div>
        <button className="icon-btn" title={t("open_folder")} onClick={() => run(invoke("open_capture_dir"))}>
          <Icon name="folder" />
        </button>
        <button className="icon-btn" title={t("clear_history")} disabled={!items.length} onClick={clear}>
          <Icon name="trash" />
        </button>
      </div>
      <div className="content">
        {shown.length === 0 ? (
          <div className="empty">
            <div>
              <Icon name="camera" size={40} />
              <h2>{t("empty_title")}</h2>
              <div>
                {t("empty_hint").split("{shortcut}")[0]}
                <kbd>{shortcut}</kbd>
                {t("empty_hint").split("{shortcut}")[1]}
              </div>
            </div>
          </div>
        ) : (
          groups.map((g) => (
            <section key={g.key} className="day">
              <h3>{g.label}</h3>
              <div className="grid">
                {g.items.map((e) => (
                  <div
                    key={e.id}
                    className="card"
                    onDoubleClick={() => (e.kind === "image" ? edit(e) : open(e))}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      setMenu({ x: Math.min(ev.clientX, window.innerWidth - 220), y: Math.min(ev.clientY, window.innerHeight - 320), e });
                    }}
                  >
                    <div className="thumb">
                      {e.kind === "video" ? (
                        <video src={convertFileSrc(e.path)} muted preload="metadata" onMouseEnter={(v) => v.currentTarget.play()} onMouseLeave={(v) => v.currentTarget.pause()} loop />
                      ) : (
                        <img src={`${convertFileSrc(e.path)}?v=${e.bytes}`} loading="lazy" alt="" draggable={false} />
                      )}
                      {/* Seules les exceptions sont signalées : GIF, vidéo, capture annotée. */}
                      {e.kind !== "image" && (
                        <span className="badge">
                          {e.kind === "gif" ? "GIF" : "MP4"}
                          {e.duration_ms > 0 && ` · ${fmtDuration(e.duration_ms)}`}
                        </span>
                      )}
                      {e.kind === "image" && e.edited && <span className="badge">{t("edited")}</span>}
                      <span className="hover-info">
                        {fileType(e)} · {fmtBytes(e.bytes)}
                      </span>
                      <div className="hover-bar" onDoubleClick={(ev) => ev.stopPropagation()}>
                        <button className="icon-btn" title={t("copy")} aria-label={t("copy")} onClick={() => copy(e)}>
                          <Icon name="copy" size={16} />
                        </button>
                        {e.kind === "image" ? (
                          <button className="icon-btn" title={t("edit")} aria-label={t("edit")} onClick={() => edit(e)}>
                            <Icon name="pen" size={16} />
                          </button>
                        ) : (
                          <button className="icon-btn" title={t("open")} aria-label={t("open")} onClick={() => open(e)}>
                            <Icon name="external" size={16} />
                          </button>
                        )}
                        {e.kind === "video" && (
                          <button className="icon-btn" title={t("trim")} aria-label={t("trim")} onClick={() => setTrim(e)}>
                            <Icon name="cut" size={16} />
                          </button>
                        )}
                        <button className="icon-btn" title={t("save_as")} aria-label={t("save_as")} onClick={() => saveAs(e)}>
                          <Icon name="download" size={16} />
                        </button>
                        <span className="sep" />
                        <button className="icon-btn danger" title={t("delete")} aria-label={t("delete")} onClick={() => del(e)}>
                          <Icon name="trash" size={16} />
                        </button>
                      </div>
                    </div>
                    <div className="meta">
                      <span className="dim">
                        {e.width} × {e.height}
                      </span>
                      <span title={new Date(e.created_at).toLocaleString()}>{when(e.created_at, g.key)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))
        )}
      </div>
      {trim && (
        <Trim
          entry={trim}
          onClose={() => setTrim(null)}
          onSaved={() => {
            setTrim(null);
            onFlash(t("trim_saved"));
          }}
        />
      )}
      {menu && (
        <div className="menu" style={{ left: menu.x, top: menu.y }} onClick={(ev) => ev.stopPropagation()}>
          {[
            ["copy", t("copy"), () => copy(menu.e)],
            ...(menu.e.kind === "image"
              ? [
                  ["ocr", t("copy_text"), () => copyText(menu.e)],
                  ["pen", t("edit"), () => edit(menu.e)],
                  ["pin", t("pin_action"), () => pin(menu.e)],
                ]
              : []),
            ...(menu.e.kind === "video" ? [["cut", t("trim"), () => setTrim(menu.e)]] : []),
            ["external", t("open"), () => open(menu.e)],
            ["download", t("save_as"), () => saveAs(menu.e)],
            ["folder", t("reveal"), () => reveal(menu.e)],
          ].map(([icon, label, fn]) => (
            <button
              key={label as string}
              onClick={() => {
                setMenu(null);
                (fn as () => void)();
              }}
            >
              <Icon name={icon as string} size={16} /> {label as string}
            </button>
          ))}
          <hr />
          <button
            className="danger"
            onClick={() => {
              setMenu(null);
              del(menu.e);
            }}
          >
            <Icon name="trash" size={16} /> {t("delete")}
          </button>
        </div>
      )}
    </>
  );
}
