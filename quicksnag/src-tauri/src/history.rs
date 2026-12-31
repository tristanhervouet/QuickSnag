//! Historique des captures : un index JSON et les fichiers dans le dossier des captures.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Entry {
    pub id: String,
    /// image | gif | video
    pub kind: String,
    /// Chemin complet du fichier.
    pub path: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub created_at: i64,
    /// Durée en millisecondes (GIF et vidéos).
    #[serde(default)]
    pub duration_ms: u64,
    /// Annotations de l'éditeur (fichier JSON à côté de l'original), pour pouvoir les modifier plus tard.
    #[serde(default)]
    pub edited: bool,
}

pub struct History {
    index: PathBuf,
    pub entries: Vec<Entry>,
}

impl History {
    pub fn load(index: PathBuf) -> History {
        let mut entries: Vec<Entry> = std::fs::read_to_string(&index)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        // Fichiers supprimés à la main depuis l'Explorateur.
        entries.retain(|e| Path::new(&e.path).exists());
        History { index, entries }
    }

    pub fn save(&self) {
        let _ = std::fs::write(&self.index, serde_json::to_string_pretty(&self.entries).unwrap_or_default());
    }

    pub fn add(&mut self, e: Entry, max: usize) {
        self.entries.insert(0, e);
        self.prune(max);
        self.save();
    }

    /// Garde les `max` captures les plus récentes et supprime les fichiers des autres.
    pub fn prune(&mut self, max: usize) {
        while self.entries.len() > max.max(1) {
            if let Some(old) = self.entries.pop() {
                remove_files(&old);
            }
        }
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.entries.iter().find(|e| e.id == id)
    }

    pub fn get_mut(&mut self, id: &str) -> Option<&mut Entry> {
        self.entries.iter_mut().find(|e| e.id == id)
    }

    pub fn remove(&mut self, id: &str) {
        if let Some(pos) = self.entries.iter().position(|e| e.id == id) {
            let e = self.entries.remove(pos);
            remove_files(&e);
            self.save();
        }
    }

    pub fn clear(&mut self) {
        for e in self.entries.drain(..) {
            remove_files(&e);
        }
        self.save();
    }
}

/// Fichier de la capture d'origine (avant annotations) et fichier des annotations.
pub fn original_path(path: &str) -> PathBuf {
    let p = Path::new(path);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    p.with_file_name(format!("{stem}.original.png"))
}

pub fn annotations_path(path: &str) -> PathBuf {
    let p = Path::new(path);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    p.with_file_name(format!("{stem}.annotations.json"))
}

/// Fichier mis dans le dossier d'enregistrement `dir`. Il garde le nom de la capture (sa date) : l'enregistrer de
/// nouveau remplace le même fichier. Si c'est aussi le dossier temporaire, un autre nom le protège du nettoyage.
pub fn saved_path(path: &str, dir: &Path) -> PathBuf {
    let p = Path::new(path);
    let dest = dir.join(p.file_name().unwrap_or_default());
    let same = |a: &Path, b: &Path| matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b);
    if !p.parent().is_some_and(|d| d == dir || same(d, dir)) {
        return dest;
    }
    let stem = p.file_stem().unwrap_or_default().to_string_lossy();
    let ext = p.extension().unwrap_or_default().to_string_lossy();
    dir.join(format!("{stem} (2).{ext}"))
}

fn remove_files(e: &Entry) {
    let _ = std::fs::remove_file(&e.path);
    let _ = std::fs::remove_file(original_path(&e.path));
    let _ = std::fs::remove_file(annotations_path(&e.path));
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Nom de fichier lisible et unique : QuickSnag 2026-12-18 08-30-12.png
pub fn file_name(ext: &str) -> String {
    let st = local_time();
    format!(
        "QuickSnag {:04}-{:02}-{:02} {:02}-{:02}-{:02}-{:03}.{ext}",
        st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds
    )
}

fn local_time() -> windows::Win32::Foundation::SYSTEMTIME {
    unsafe { windows::Win32::System::SystemInformation::GetLocalTime() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_file_keeps_its_name_but_never_the_temporary_one() {
        let path = r"C:\Temp\Captures\QuickSnag 2026-12-31 09-00-00-123.png";
        assert_eq!(saved_path(path, Path::new(r"C:\Bureau")), Path::new(r"C:\Bureau\QuickSnag 2026-12-31 09-00-00-123.png"));
        assert_eq!(saved_path(path, Path::new(r"C:\Temp\Captures")), Path::new(r"C:\Temp\Captures\QuickSnag 2026-12-31 09-00-00-123 (2).png"));
    }
}
