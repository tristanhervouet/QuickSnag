import { useEffect, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { save, ask } from "@tauri-apps/plugin-dialog";
import { fmtBytes, fmtDuration, type Entry, type SettingsView } from "./api";
import { ago, t, errText } from "./i18n";
import { Icon } from "./icons";
import { startCapture } from "./MainWindow";

type Props = { view: SettingsView; onFlash: (text: string, err?: boolean) => void };

export default function History({ view, onFlash }: Props) {
  const [items, setItems] = useState<Entry[]>([]);
  const [filter, setFilter] = useState<"all" | "image" | "gif" | "video">("all");
  const [menu, setMenu] = useState<{ x: number; y: number; e: Entry } | null>(null);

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
  const shortcut = view.settings.shortcut;

  return (
    <>
      <div className="toolbar">
        <button className="btn primary" onClick={() => startCapture("default")}>
          <Icon name="camera" /> {t("new_capture")}
        </button>
        <button className="btn" onClick={() => startCapture("image")}>
          <Icon name="image" /> {t("image")}
        </button>
        <button className="btn" onClick={() => startCapture("gif")}>
          <Icon name="gif" /> {t("gif")}
        </button>
        <button className="btn" onClick={() => startCapture("video")}>
          <Icon name="video" /> {t("video")}
        </button>
        <div className="spacer" />
        <div className="seg">
          {(["all", "image", "gif", "video"] as const).map((f) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {t(f === "all" ? "filter_all" : f === "image" ? "filter_images" : f === "gif" ? "filter_gifs" : "filter_videos")}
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
          <div className="grid">
            {shown.map((e) => (
              <div
                key={e.id}
                className="card"
                onDoubleClick={() => (e.kind === "image" ? edit(e) : open(e))}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  setMenu({ x: Math.min(ev.clientX, window.innerWidth - 220), y: Math.min(ev.clientY, window.innerHeight - 260), e });
                }}
              >
                <div className="thumb">
                  {e.kind === "video" ? (
                    <video src={convertFileSrc(e.path)} muted preload="metadata" onMouseEnter={(v) => v.currentTarget.play()} onMouseLeave={(v) => v.currentTarget.pause()} loop />
                  ) : (
                    <img src={`${convertFileSrc(e.path)}?v=${e.bytes}`} loading="lazy" alt="" draggable={false} />
                  )}
                  <span className="badge">{e.kind === "image" ? (e.path.toLowerCase().endsWith(".jpg") ? "JPG" : "PNG") : e.kind.toUpperCase().replace("VIDEO", "MP4")}</span>
                  {e.edited && <span className="badge right">{t("edited")}</span>}
                </div>
                <div className="meta">
                  <span>
                    {e.width} × {e.height}
                    {e.duration_ms > 0 && ` · ${fmtDuration(e.duration_ms)}`}
                  </span>
                  <span title={new Date(e.created_at).toLocaleString()}>
                    {ago(e.created_at)} · {fmtBytes(e.bytes)}
                  </span>
                </div>
                <div className="actions">
                  <button className="icon-btn" title={t("copy")} onClick={() => copy(e)}>
                    <Icon name="copy" size={16} />
                  </button>
                  {e.kind === "image" && (
                    <button className="icon-btn" title={t("edit")} onClick={() => edit(e)}>
                      <Icon name="pen" size={16} />
                    </button>
                  )}
                  <button className="icon-btn" title={t("open")} onClick={() => open(e)}>
                    <Icon name="external" size={16} />
                  </button>
                  <button className="icon-btn" title={t("save_as")} onClick={() => saveAs(e)}>
                    <Icon name="download" size={16} />
                  </button>
                  <div style={{ flex: 1 }} />
                  <button className="icon-btn" title={t("delete")} onClick={() => del(e)}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {menu && (
        <div className="menu" style={{ left: menu.x, top: menu.y }} onClick={(ev) => ev.stopPropagation()}>
          {[
            ["copy", t("copy"), () => copy(menu.e)],
            ...(menu.e.kind === "image" ? [["pen", t("edit"), () => edit(menu.e)]] : []),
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
