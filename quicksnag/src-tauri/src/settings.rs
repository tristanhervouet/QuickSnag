use serde::{Deserialize, Serialize};
use std::path::Path;

/// Alt+Maj+S (« S » comme Snag). Impr. écran est souvent pris par l'Outil Capture de Windows,
/// et Ctrl+Maj+X par d'autres logiciels de capture.
pub const DEFAULT_SHORTCUT: &str = "Alt+Shift+S";
/// Ancien raccourci par défaut (première version de développement), remplacé au chargement.
const OLD_DEFAULT_SHORTCUT: &str = "Ctrl+Shift+X";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    /// auto | fr | en
    pub language: String,
    /// auto | light | dark
    pub appearance: String,
    /// Raccourci principal : lance une capture du type par défaut.
    pub shortcut: String,
    /// Raccourcis directs (vides = aucun).
    pub shortcut_image: String,
    pub shortcut_gif: String,
    pub shortcut_video: String,
    #[serde(default)]
    pub shortcut_scroll: String,
    /// Copie du texte d'une zone, et capture épinglée à l'écran.
    pub shortcut_text: String,
    pub shortcut_pin: String,
    /// ask | image | gif | video | scroll | text | pin
    pub default_mode: String,
    /// png | jpg
    pub image_format: String,
    pub jpg_quality: u8,
    /// Met la capture dans le presse-papier à la fin.
    pub copy_to_clipboard: bool,
    /// Ouvre l'éditeur après une capture d'image.
    pub open_editor: bool,
    /// Ouvre l'historique à la fin d'un enregistrement GIF ou vidéo.
    pub open_history_after_record: bool,
    /// Masque la fenêtre QuickSnag (historique, réglages) dès qu'une capture commence.
    pub hide_on_capture: bool,
    /// Inclut le curseur de la souris dans les images.
    pub cursor_image: bool,
    /// Inclut le curseur de la souris dans les GIF et les vidéos.
    pub cursor_video: bool,
    /// Son enregistré avec les vidéos : celui de l'ordinateur, celui du micro.
    pub record_sound: bool,
    pub record_mic: bool,
    /// Identifiant Windows du micro choisi (vide = micro par défaut).
    pub mic_device: String,
    /// Bips du compte à rebours avant un GIF ou une vidéo.
    pub countdown_beep: bool,
    /// GIF et vidéos : cercle à chaque clic, zoom sur l'endroit cliqué.
    pub click_highlight: bool,
    pub click_zoom: bool,
    /// Aspect des clics : « disc », « ring » ou « glow », et intensité de 1 à 3.
    pub click_style: String,
    pub click_level: u32,
    /// Force du zoom, de 1 à 3.
    pub click_zoom_level: u32,
    /// Taille maximale (pixels) des captures : réduites automatiquement au-delà. 0 = sans limite.
    pub max_width: u32,
    pub max_height: u32,
    /// Mise à l'échelle appliquée à chaque capture (en %), comme dans Snagit.
    pub scale_width: u32,
    pub scale_height: u32,
    /// Nombre de captures gardées dans l'historique.
    pub history_max: u32,
    /// Dossier temporaire : les captures de l'historique, supprimées avec les plus anciennes (vide = par défaut).
    pub capture_dir: String,
    /// Dossier où le bouton Enregistrer de l'éditeur met les images (vide = Bureau).
    pub save_dir: String,
    pub gif_fps: u32,
    pub video_fps: u32,
    /// low | medium | high
    pub video_quality: String,
    /// Limite de durée des enregistrements, en secondes (0 = sans limite).
    pub max_record_seconds: u32,
    pub autostart: bool,
    pub device_id: String,
    pub sync_enabled: bool,
    /// Dossier synchronisé par OneDrive, Google Drive ou autre.
    pub sync_dir: String,
    /// Date de la dernière modification des réglages synchronisés (la plus récente gagne).
    pub settings_updated_at: i64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            language: "auto".into(),
            appearance: "auto".into(),
            shortcut: DEFAULT_SHORTCUT.into(),
            shortcut_image: String::new(),
            shortcut_gif: String::new(),
            shortcut_video: String::new(),
            shortcut_scroll: String::new(),
            shortcut_text: String::new(),
            shortcut_pin: String::new(),
            default_mode: "ask".into(),
            image_format: "png".into(),
            jpg_quality: 90,
            copy_to_clipboard: true,
            open_editor: false,
            open_history_after_record: true,
            hide_on_capture: true,
            cursor_image: false,
            cursor_video: true,
            record_sound: false,
            record_mic: false,
            mic_device: String::new(),
            countdown_beep: true,
            click_highlight: false,
            click_zoom: false,
            click_style: "disc".into(),
            click_level: 2,
            click_zoom_level: 2,
            max_width: 0,
            max_height: 0,
            scale_width: 100,
            scale_height: 100,
            history_max: 50,
            capture_dir: String::new(),
            save_dir: String::new(),
            gif_fps: 15,
            video_fps: 30,
            video_quality: "medium".into(),
            max_record_seconds: 0,
            autostart: false,
            device_id: String::new(),
            sync_enabled: false,
            sync_dir: String::new(),
            settings_updated_at: 0,
        }
    }
}

/// Les réglages qui voyagent d'un ordinateur à l'autre. Restent propres à chaque PC :
/// l'identifiant d'appareil, les dossiers (captures, enregistrement et synchronisation), le démarrage avec Windows et
/// les sons enregistrés (le micro n'est pas le même partout).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct SyncedSettings {
    pub language: String,
    pub appearance: String,
    pub shortcut: String,
    pub shortcut_image: String,
    pub shortcut_gif: String,
    pub shortcut_video: String,
    #[serde(default)]
    pub shortcut_scroll: String,
    /// Copie du texte d'une zone, et capture épinglée à l'écran.
    pub shortcut_text: String,
    pub shortcut_pin: String,
    pub default_mode: String,
    pub image_format: String,
    pub jpg_quality: u8,
    pub copy_to_clipboard: bool,
    pub open_editor: bool,
    pub open_history_after_record: bool,
    pub hide_on_capture: bool,
    pub cursor_image: bool,
    pub cursor_video: bool,
    pub countdown_beep: bool,
    /// GIF et vidéos : cercle à chaque clic, zoom sur l'endroit cliqué.
    pub click_highlight: bool,
    pub click_zoom: bool,
    /// Aspect des clics : « disc », « ring » ou « glow », et intensité de 1 à 3.
    pub click_style: String,
    pub click_level: u32,
    /// Force du zoom, de 1 à 3.
    pub click_zoom_level: u32,
    pub max_width: u32,
    pub max_height: u32,
    pub scale_width: u32,
    pub scale_height: u32,
    pub history_max: u32,
    pub gif_fps: u32,
    pub video_fps: u32,
    pub video_quality: String,
    pub max_record_seconds: u32,
    pub updated_at: i64,
}

impl Default for SyncedSettings {
    fn default() -> Self {
        Settings::default().synced()
    }
}

impl Settings {
    pub fn load(path: &Path) -> Self {
        let mut s = std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<Self>(&s).ok())
            .unwrap_or_default();
        if s.shortcut == OLD_DEFAULT_SHORTCUT {
            s.shortcut = DEFAULT_SHORTCUT.into();
        }
        // Ancien nom de la touche « < » (clavier européen) : on affiche le caractère.
        if let Some(lt) = crate::hotkey::key_label(0xE2) {
            for sc in [&mut s.shortcut, &mut s.shortcut_image, &mut s.shortcut_gif, &mut s.shortcut_video, &mut s.shortcut_scroll] {
                if let Some(m) = sc.strip_suffix("IntlBackslash") {
                    *sc = format!("{m}{lt}");
                }
            }
        }
        s.sanitize()
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        std::fs::write(path, serde_json::to_string_pretty(self).unwrap_or_default())
    }

    /// Ramène les valeurs saisies dans des bornes raisonnables.
    pub fn sanitize(mut self) -> Self {
        // Un raccourci ne sert qu'une fois : les doublons (après le principal) sont retirés.
        let mut seen: Vec<String> = vec![];
        for sc in [
            &mut self.shortcut,
            &mut self.shortcut_image,
            &mut self.shortcut_gif,
            &mut self.shortcut_video,
            &mut self.shortcut_scroll,
            &mut self.shortcut_text,
            &mut self.shortcut_pin,
        ] {
            let k = sc.trim().to_lowercase();
            if k.is_empty() {
                continue;
            }
            if seen.contains(&k) {
                sc.clear();
            } else {
                seen.push(k);
            }
        }
        if self.device_id.is_empty() {
            self.device_id = uuid::Uuid::new_v4().to_string();
        }
        if !["ask", "image", "gif", "video", "scroll", "text", "pin"].contains(&self.default_mode.as_str()) {
            self.default_mode = "ask".into();
        }
        if !["png", "jpg"].contains(&self.image_format.as_str()) {
            self.image_format = "png".into();
        }
        if !["low", "medium", "high"].contains(&self.video_quality.as_str()) {
            self.video_quality = "medium".into();
        }
        if !["disc", "ring", "glow"].contains(&self.click_style.as_str()) {
            self.click_style = "disc".into();
        }
        self.click_level = self.click_level.clamp(1, 3);
        self.click_zoom_level = self.click_zoom_level.clamp(1, 3);
        self.jpg_quality = self.jpg_quality.clamp(30, 100);
        self.scale_width = self.scale_width.clamp(5, 100);
        self.scale_height = self.scale_height.clamp(5, 100);
        self.history_max = self.history_max.clamp(1, 10_000);
        self.gif_fps = self.gif_fps.clamp(1, 50);
        self.video_fps = self.video_fps.clamp(5, 60);
        if self.shortcut.trim().is_empty() {
            self.shortcut = DEFAULT_SHORTCUT.into();
        }
        self
    }

    pub fn synced(&self) -> SyncedSettings {
        SyncedSettings {
            language: self.language.clone(),
            appearance: self.appearance.clone(),
            shortcut: self.shortcut.clone(),
            shortcut_image: self.shortcut_image.clone(),
            shortcut_gif: self.shortcut_gif.clone(),
            shortcut_video: self.shortcut_video.clone(),
            shortcut_scroll: self.shortcut_scroll.clone(),
            shortcut_text: self.shortcut_text.clone(),
            shortcut_pin: self.shortcut_pin.clone(),
            default_mode: self.default_mode.clone(),
            image_format: self.image_format.clone(),
            jpg_quality: self.jpg_quality,
            copy_to_clipboard: self.copy_to_clipboard,
            open_editor: self.open_editor,
            open_history_after_record: self.open_history_after_record,
            hide_on_capture: self.hide_on_capture,
            cursor_image: self.cursor_image,
            cursor_video: self.cursor_video,
            countdown_beep: self.countdown_beep,
            click_highlight: self.click_highlight,
            click_zoom: self.click_zoom,
            click_style: self.click_style.clone(),
            click_level: self.click_level,
            click_zoom_level: self.click_zoom_level,
            max_width: self.max_width,
            max_height: self.max_height,
            scale_width: self.scale_width,
            scale_height: self.scale_height,
            history_max: self.history_max,
            gif_fps: self.gif_fps,
            video_fps: self.video_fps,
            video_quality: self.video_quality.clone(),
            max_record_seconds: self.max_record_seconds,
            updated_at: self.settings_updated_at,
        }
    }

    pub fn apply_synced(&mut self, r: &SyncedSettings) {
        self.language = r.language.clone();
        self.appearance = r.appearance.clone();
        self.shortcut = r.shortcut.clone();
        self.shortcut_image = r.shortcut_image.clone();
        self.shortcut_gif = r.shortcut_gif.clone();
        self.shortcut_video = r.shortcut_video.clone();
        self.shortcut_scroll = r.shortcut_scroll.clone();
        self.shortcut_text = r.shortcut_text.clone();
        self.shortcut_pin = r.shortcut_pin.clone();
        self.default_mode = r.default_mode.clone();
        self.image_format = r.image_format.clone();
        self.jpg_quality = r.jpg_quality;
        self.copy_to_clipboard = r.copy_to_clipboard;
        self.open_editor = r.open_editor;
        self.open_history_after_record = r.open_history_after_record;
        self.hide_on_capture = r.hide_on_capture;
        self.cursor_image = r.cursor_image;
        self.cursor_video = r.cursor_video;
        self.countdown_beep = r.countdown_beep;
        self.click_highlight = r.click_highlight;
        self.click_zoom = r.click_zoom;
        self.click_style = r.click_style.clone();
        self.click_level = r.click_level;
        self.click_zoom_level = r.click_zoom_level;
        self.max_width = r.max_width;
        self.max_height = r.max_height;
        self.scale_width = r.scale_width;
        self.scale_height = r.scale_height;
        self.history_max = r.history_max;
        self.gif_fps = r.gif_fps;
        self.video_fps = r.video_fps;
        self.video_quality = r.video_quality.clone();
        self.max_record_seconds = r.max_record_seconds;
        self.settings_updated_at = r.updated_at;
    }

    /// Taille finale d'une capture de `w`×`h` pixels : mise à l'échelle puis limite maximale,
    /// en gardant les proportions pour la limite.
    pub fn output_size(&self, w: u32, h: u32) -> (u32, u32) {
        let mut fw = (w as f64 * self.scale_width as f64 / 100.0).max(1.0);
        let mut fh = (h as f64 * self.scale_height as f64 / 100.0).max(1.0);
        if self.max_width > 0 && fw > self.max_width as f64 {
            fh *= self.max_width as f64 / fw;
            fw = self.max_width as f64;
        }
        if self.max_height > 0 && fh > self.max_height as f64 {
            fw *= self.max_height as f64 / fh;
            fh = self.max_height as f64;
        }
        (fw.round().max(1.0) as u32, fh.round().max(1.0) as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_size_applies_scale_then_limit() {
        let mut s = Settings::default();
        assert_eq!(s.output_size(1000, 500), (1000, 500));
        s.scale_width = 80;
        s.scale_height = 80;
        assert_eq!(s.output_size(10_000, 5_000), (8_000, 4_000));
        s.max_width = 1000;
        assert_eq!(s.output_size(10_000, 5_000), (1000, 500));
        s.max_width = 0;
        s.max_height = 200;
        assert_eq!(s.output_size(1000, 1000), (200, 200));
    }
}
