import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { loadSettings, type SettingsView } from "./api";
import { t, errText } from "./i18n";
import { Icon } from "./icons";
import History from "./History";
import SettingsPanel from "./SettingsPanel";
import { checkForUpdate, onUpdateFound, pendingUpdate } from "./updater";

export function TitleBar({ children, title }: { children?: React.ReactNode; title?: string }) {
  const win = getCurrentWindow();
  return (
    <div className="titlebar">
      <div className="brand">
        <img src="/icon.png" alt="" />
        {title ?? "QuickSnag"}
      </div>
      {children}
      <div className="drag" data-tauri-drag-region />
      <div className="winbtns">
        <button title={t("minimize")} onClick={() => win.minimize()}>
          <Icon name="minus" size={16} />
        </button>
        <button title={t("maximize")} onClick={() => win.toggleMaximize()}>
          <Icon name="square" size={14} />
        </button>
        <button className="close" title={t("close")} onClick={() => win.close()}>
          <Icon name="x" size={16} />
        </button>
      </div>
    </div>
  );
}

export default function Main() {
  const [tab, setTab] = useState<"history" | "settings">("history");
  const [view, setView] = useState<SettingsView | null>(null);
  const [flash, setFlash] = useState<{ text: string; err?: boolean } | null>(null);

  const reload = () => loadSettings().then(setView);

  // Mises à jour : vérification 15 s après le démarrage puis toutes les heures. Toute découverte
  // (y compris via « Rechercher » dans les réglages) affiche le bandeau et l'entrée du menu de la
  // zone de notification.
  const [updateVersion, setUpdateVersion] = useState(pendingUpdate()?.version ?? "");
  const [bannerHidden, setBannerHidden] = useState(false);
  const [installing, setInstalling] = useState(false);
  useEffect(() => {
    let told = "";
    const off = onUpdateFound((u) => {
      setUpdateVersion(u.version);
      invoke("set_update_available", { version: u.version }).catch(() => {});
      if (u.version !== told) {
        told = u.version;
        setBannerHidden(false);
      }
    });
    const run = () => checkForUpdate().catch(() => {
      /* hors ligne ou dépôt injoignable : on réessaiera plus tard */
    });
    const first = window.setTimeout(run, 15_000);
    const every = window.setInterval(run, 3600 * 1000);
    return () => {
      off();
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);
  const installNow = async () => {
    const u = pendingUpdate();
    if (!u) return;
    setInstalling(true);
    try {
      await u.downloadAndInstall();
      await invoke("restart_app");
    } catch (e) {
      setInstalling(false);
      setFlash({ text: `${t("update_error")} ${String(e)}`, err: true });
    }
  };

  useEffect(() => {
    reload();
    const uns = [
      listen<string>("show-tab", (e) => {
        setTab(e.payload === "settings" ? "settings" : "history");
        if (e.payload === "update") setBannerHidden(false);
      }),
      listen("settings-changed", reload),
      listen<string>("capture-error", (e) => setFlash({ text: errText(e.payload), err: true })),
    ];
    return () => uns.forEach((u) => u.then((f) => f()));
  }, []);

  useEffect(() => {
    if (!flash) return;
    const id = setTimeout(() => setFlash(null), 2600);
    return () => clearTimeout(id);
  }, [flash]);

  if (!view) return <div className="aurora" />;

  return (
    <div className="aurora">
      <TitleBar>
        <div className="tabs">
          <button className={`tab ${tab === "history" ? "on" : ""}`} onClick={() => setTab("history")}>
            {t("history")}
          </button>
          <button className={`tab ${tab === "settings" ? "on" : ""}`} onClick={() => setTab("settings")}>
            {t("settings")}
          </button>
        </div>
      </TitleBar>
      {updateVersion && !bannerHidden && (
        <div className="update-banner">
          <Icon name="download" size={16} />
          <span>{t("update_banner").replace("{v}", updateVersion)}</span>
          <button className="btn primary small" disabled={installing} onClick={installNow}>
            {installing ? t("update_installing") : t("update_banner_action")}
          </button>
          {!installing && (
            <button className="btn ghost small" onClick={() => setBannerHidden(true)}>
              {t("update_dismiss")}
            </button>
          )}
        </div>
      )}
      {tab === "history" ? (
        <History view={view} onFlash={(text, err) => setFlash({ text, err })} />
      ) : (
        <SettingsPanel view={view} onSaved={reload} onFlash={(text, err) => setFlash({ text, err })} />
      )}
      {flash && <div className={`flash ${flash.err ? "err" : ""}`}>{flash.text}</div>}
    </div>
  );
}

export async function startCapture(mode: string) {
  await invoke("start_capture", { mode });
}
