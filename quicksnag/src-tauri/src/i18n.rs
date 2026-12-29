//! Textes du côté Rust (menu de la zone de notification). Le reste de
//! l'interface est traduit dans `src/i18n.ts`.

/// Résout le réglage de langue ("auto", "fr", "en") en une langue prise en charge.
pub fn resolve(setting: &str) -> &'static str {
    match setting {
        "fr" => "fr",
        "en" => "en",
        _ => system_language(),
    }
}

/// Langue d'affichage de Windows : français si c'est le cas, anglais sinon.
pub fn system_language() -> &'static str {
    use windows::Win32::Globalization::GetUserDefaultUILanguage;
    let id = unsafe { GetUserDefaultUILanguage() };
    if id & 0x3ff == 0x0c { "fr" } else { "en" }
}

pub struct TrayText {
    pub capture: &'static str,
    pub image: &'static str,
    pub gif: &'static str,
    pub video: &'static str,
    pub scroll: &'static str,
    pub text: &'static str,
    pub pin: &'static str,
    pub history: &'static str,
    pub settings: &'static str,
    pub quit: &'static str,
    /// « Mettre à jour vers la version {v} »
    pub update: &'static str,
}

pub fn tray(lang: &str) -> TrayText {
    if lang == "fr" {
        TrayText {
            capture: "Nouvelle capture",
            image: "Capturer une image",
            gif: "Enregistrer un GIF",
            video: "Enregistrer une vidéo",
            scroll: "Capture défilante",
            text: "Copier le texte d'une zone",
            pin: "Épingler une zone à l'écran",
            history: "Historique",
            settings: "Réglages",
            quit: "Quitter",
            update: "Mettre à jour vers la version {v}",
        }
    } else {
        TrayText {
            capture: "New capture",
            image: "Capture an image",
            gif: "Record a GIF",
            video: "Record a video",
            scroll: "Scrolling capture",
            text: "Copy text from an area",
            pin: "Pin an area to the screen",
            history: "History",
            settings: "Settings",
            quit: "Quit",
            update: "Update to version {v}",
        }
    }
}

/// Menu du clic droit sur une capture épinglée.
pub struct PinText {
    pub copy: &'static str,
    pub text: &'static str,
    pub edit: &'static str,
    pub real: &'static str,
    pub opacity: &'static str,
    pub close: &'static str,
    pub close_all: &'static str,
}

pub fn pin(lang: &str) -> PinText {
    if lang == "fr" {
        PinText {
            copy: "Copier l'image",
            text: "Copier le texte",
            edit: "Annoter",
            real: "Taille réelle",
            opacity: "Opacité",
            close: "Fermer",
            close_all: "Fermer toutes les captures épinglées",
        }
    } else {
        PinText {
            copy: "Copy image",
            text: "Copy text",
            edit: "Annotate",
            real: "Actual size",
            opacity: "Opacity",
            close: "Close",
            close_all: "Close all pinned captures",
        }
    }
}
