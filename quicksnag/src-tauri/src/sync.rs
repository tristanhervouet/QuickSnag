//! Synchronisation des réglages et des styles de l'éditeur entre ordinateurs, via un dossier
//! partagé (OneDrive, Google Drive, Dropbox…), comme dans WinPaste.
//!
//! Chaque appareil est le seul à écrire son propre fichier `QuickSnag-Sync/devices/<id>.json`
//! et lit ceux des autres : le service cloud ne crée jamais de copies en conflit. Les réglages
//! les plus récents gagnent ; les styles sont fusionnés un par un (le plus récent gagne).

use crate::settings::SyncedSettings;
use crate::{AppState, Style};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const FOLDER: &str = "QuickSnag-Sync";

#[derive(Serialize, Deserialize)]
struct Snapshot {
    device: String,
    written_at: i64,
    settings: SyncedSettings,
    styles: Vec<Style>,
}

#[derive(Default, Clone, Serialize)]
pub struct Status {
    pub enabled: bool,
    pub dir: String,
    pub last_sync: i64,
    pub devices: usize,
    pub error: String,
}

/// Le dossier de synchronisation réel : `QuickSnag-Sync` dans le dossier choisi
/// (ou le dossier lui-même s'il s'appelle déjà ainsi).
pub fn root_of(dir: &str) -> PathBuf {
    let p = PathBuf::from(dir.trim_end_matches(['\\', '/']));
    if p.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case(FOLDER)).unwrap_or(false) {
        p
    } else {
        p.join(FOLDER)
    }
}

/// Fusionne deux listes de styles : pour chaque identifiant, la version la plus récente.
pub fn merge_styles(local: &[Style], remote: &[Style]) -> Vec<Style> {
    let mut map: HashMap<String, Style> = HashMap::new();
    for s in local.iter().chain(remote.iter()) {
        match map.get(&s.id) {
            Some(cur) if cur.updated_at >= s.updated_at => {}
            _ => {
                map.insert(s.id.clone(), s.clone());
            }
        }
    }
    let mut v: Vec<Style> = map.into_values().collect();
    v.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
    v
}

/// Une passe : écrit l'instantané de cet appareil, lit ceux des autres et applique les nouveautés.
pub fn run_once(app: &AppHandle, state: &Arc<AppState>) -> Result<(), String> {
    let (enabled, dir, device) = {
        let s = state.settings.lock().unwrap();
        (s.sync_enabled, s.sync_dir.clone(), s.device_id.clone())
    };
    if !enabled || dir.trim().is_empty() {
        return Ok(());
    }
    let root = root_of(&dir);
    let devices = root.join("devices");
    std::fs::create_dir_all(&devices).map_err(|_| "E:sync_dir".to_string())?;

    // Lecture des autres appareils.
    let mut best_settings: Option<SyncedSettings> = None;
    let mut remote_styles: Vec<Style> = vec![];
    let mut count = 1;
    if let Ok(rd) = std::fs::read_dir(&devices) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if p.file_stem().and_then(|s| s.to_str()) == Some(device.as_str()) {
                continue;
            }
            let Some(snap) = std::fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str::<Snapshot>(&s).ok())
            else {
                continue;
            };
            count += 1;
            if best_settings.as_ref().is_none_or(|b| snap.settings.updated_at > b.updated_at) {
                best_settings = Some(snap.settings);
            }
            remote_styles = merge_styles(&remote_styles, &snap.styles);
        }
    }

    // Réglages plus récents ailleurs : on les applique ici.
    if let Some(r) = best_settings {
        let local_at = state.settings.lock().unwrap().settings_updated_at;
        if r.updated_at > local_at {
            let old = state.settings.lock().unwrap().clone();
            {
                let mut s = state.settings.lock().unwrap();
                s.apply_synced(&r);
                let s2 = s.clone().sanitize();
                *s = s2;
                let _ = s.save(&state.dir.join("settings.json"));
            }
            crate::after_settings_change(app, &old);
            let _ = app.emit("settings-changed", ());
        }
    }

    // Styles : fusion.
    {
        let mut styles = state.styles.lock().unwrap();
        let merged = merge_styles(&styles, &remote_styles);
        if serde_json::to_string(&merged).ok() != serde_json::to_string(&*styles).ok() {
            *styles = merged;
            crate::save_styles(&state.dir, &styles);
            let _ = app.emit("styles-changed", ());
        }
    }

    // Écriture de notre instantané, seulement s'il a changé.
    let snap = Snapshot {
        device: device.clone(),
        written_at: crate::history::now_ms(),
        settings: state.settings.lock().unwrap().synced(),
        styles: state.styles.lock().unwrap().clone(),
    };
    let path = devices.join(format!("{device}.json"));
    let old: Option<Snapshot> = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str(&s).ok());
    let changed = old.is_none_or(|o| {
        serde_json::to_string(&(&o.settings, &o.styles)).ok() != serde_json::to_string(&(&snap.settings, &snap.styles)).ok()
    });
    if changed {
        let tmp = path.with_extension("tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(&snap).unwrap_or_default()).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    }
    let mut st = state.sync.lock().unwrap();
    st.last_sync = crate::history::now_ms();
    st.devices = count;
    st.error.clear();
    Ok(())
}

pub fn start_loop(app: AppHandle, state: Arc<AppState>) {
    std::thread::spawn(move || {
        loop {
            if let Err(e) = run_once(&app, &state) {
                state.sync.lock().unwrap().error = e;
            }
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

#[derive(Serialize)]
pub struct DirSuggestion {
    label: String,
    path: String,
}

/// Dossiers OneDrive, Google Drive et Dropbox trouvés sur ce PC.
pub fn suggest_dirs() -> Vec<DirSuggestion> {
    let mut out: Vec<DirSuggestion> = vec![];
    for var in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Ok(p) = std::env::var(var) {
            if Path::new(&p).is_dir() && !out.iter().any(|d| d.path == p) {
                out.push(DirSuggestion { label: "OneDrive".into(), path: p });
            }
        }
    }
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let mut candidates = vec![
        PathBuf::from(&home).join("Google Drive"),
        PathBuf::from(&home).join("Google Drive").join("My Drive"),
        PathBuf::from(&home).join("Mon Drive"),
        PathBuf::from(&home).join("Dropbox"),
    ];
    for letter in ['G', 'H', 'I'] {
        candidates.push(PathBuf::from(format!("{letter}:\\My Drive")));
        candidates.push(PathBuf::from(format!("{letter}:\\Mon Drive")));
    }
    for c in candidates {
        if c.is_dir() {
            let label = if c.to_string_lossy().contains("Dropbox") { "Dropbox" } else { "Google Drive" };
            out.push(DirSuggestion { label: label.into(), path: c.to_string_lossy().into_owned() });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn st(id: &str, at: i64, name: &str) -> Style {
        Style { id: id.into(), name: name.into(), tool: "arrow".into(), props: serde_json::json!({}), created_at: 1, updated_at: at, deleted: false }
    }

    #[test]
    fn merge_keeps_most_recent() {
        let a = vec![st("1", 10, "a-old"), st("2", 5, "b")];
        let b = vec![st("1", 20, "a-new"), st("3", 1, "c")];
        let m = merge_styles(&a, &b);
        assert_eq!(m.len(), 3);
        assert_eq!(m.iter().find(|s| s.id == "1").unwrap().name, "a-new");
    }

    #[test]
    fn merge_keeps_custom_colors_of_every_device() {
        let color = |hex: &str, at: i64, deleted: bool| Style { tool: "color".into(), deleted, ..st(&format!("color-{hex}"), at, hex) };
        // Même couleur ajoutée des deux côtés, une couleur propre à chaque PC, une suppression plus récente.
        let a = vec![color("#112233", 10, false), color("#aaaaaa", 5, false), color("#bbbbbb", 5, false)];
        let b = vec![color("#112233", 12, false), color("#cccccc", 6, false), color("#bbbbbb", 9, true)];
        let m = merge_styles(&a, &b);
        let mut kept: Vec<&str> = m.iter().filter(|s| !s.deleted).map(|s| s.name.as_str()).collect();
        kept.sort();
        assert_eq!(kept, ["#112233", "#aaaaaa", "#cccccc"]);
    }

    #[test]
    fn root_of_does_not_nest() {
        assert_eq!(root_of(r"C:\cloud"), PathBuf::from(r"C:\cloud").join(FOLDER));
        assert_eq!(root_of(r"C:\cloud\QuickSnag-Sync\"), PathBuf::from(r"C:\cloud\QuickSnag-Sync"));
    }
}
