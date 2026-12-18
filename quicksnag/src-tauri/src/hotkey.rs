//! Raccourcis globaux, enregistrés directement auprès de Windows (RegisterHotKey).
//!
//! La touche est retrouvée avec la disposition du clavier en cours : sur un clavier AZERTY,
//! « Ctrl+< » ou « Ctrl+Shift+A » désignent bien les touches marquées ainsi.
//!
//! Format : modificateurs (Ctrl, Alt, Shift, Super) puis la touche, séparés par « + ».
//! La touche est un nom (F1…F24, PrintScreen, Space, Numpad1, ArrowUp…), une lettre ou un chiffre,
//! un caractère imprimé sur la touche (<, ù, ^…), ou à défaut « VK<code> ».

use std::sync::mpsc::{channel, Receiver, Sender};

use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY};

/// Touches nommées : (nom, code virtuel Windows).
const NAMED: &[(&str, u16)] = &[
    ("PrintScreen", 0x2C),
    ("Pause", 0x13),
    ("ScrollLock", 0x91),
    ("Space", 0x20),
    ("Enter", 0x0D),
    ("Tab", 0x09),
    ("Backspace", 0x08),
    ("Insert", 0x2D),
    ("Delete", 0x2E),
    ("Home", 0x24),
    ("End", 0x23),
    ("PageUp", 0x21),
    ("PageDown", 0x22),
    ("ArrowLeft", 0x25),
    ("ArrowUp", 0x26),
    ("ArrowRight", 0x27),
    ("ArrowDown", 0x28),
    ("NumpadMultiply", 0x6A),
    ("NumpadAdd", 0x6B),
    ("NumpadSubtract", 0x6D),
    ("NumpadDecimal", 0x6E),
    ("NumpadDivide", 0x6F),
    // Anciens noms (positions du clavier américain), gardés pour les réglages existants.
    ("IntlBackslash", 0xE2),
    ("Backquote", 0xC0),
    ("Minus", 0xBD),
    ("Equal", 0xBB),
    ("BracketLeft", 0xDB),
    ("BracketRight", 0xDD),
    ("Backslash", 0xDC),
    ("Semicolon", 0xBA),
    ("Quote", 0xDE),
    ("Comma", 0xBC),
    ("Period", 0xBE),
    ("Slash", 0xBF),
];

/// Code virtuel d'un nom de touche.
fn key_vk(key: &str) -> Option<u32> {
    if let Some(&(_, vk)) = NAMED.iter().find(|(n, _)| n.eq_ignore_ascii_case(key)) {
        return Some(vk as u32);
    }
    if let Some(n) = key.strip_prefix('F').or_else(|| key.strip_prefix('f')).and_then(|n| n.parse::<u32>().ok()) {
        if (1..=24).contains(&n) {
            return Some(0x70 + n - 1);
        }
    }
    if let Some(n) = key.strip_prefix("Numpad").and_then(|n| n.parse::<u32>().ok()) {
        if n <= 9 {
            return Some(0x60 + n);
        }
    }
    if let Some(n) = key.strip_prefix("VK").and_then(|n| n.parse::<u32>().ok()) {
        return (1..=0xFE).contains(&n).then_some(n);
    }
    let mut chars = key.chars();
    let (Some(c), None) = (chars.next(), chars.next()) else { return None };
    if c.is_ascii_alphanumeric() {
        return Some(c.to_ascii_uppercase() as u32);
    }
    // Caractère imprimé sur une touche : la disposition du clavier dit laquelle.
    let mut buf = [0u16; 2];
    if c.encode_utf16(&mut buf).len() != 1 {
        return None;
    }
    let r = unsafe { VkKeyScanW(buf[0]) };
    if r == -1 {
        return None;
    }
    Some((r as u16 & 0xFF) as u32)
}

/// Modificateurs et touche d'un raccourci, ou None s'il est illisible.
pub fn parse(sc: &str) -> Option<(HOT_KEY_MODIFIERS, u32)> {
    let sc = sc.trim();
    // La touche est après le dernier « + », sauf si c'est la touche « + » elle-même.
    let (mods, key) = if let Some(m) = sc.strip_suffix("++") {
        (m, "+")
    } else if sc == "+" {
        ("", "+")
    } else {
        match sc.rsplit_once('+') {
            Some((m, k)) => (m, k),
            None => ("", sc),
        }
    };
    let mut flags = MOD_NOREPEAT;
    for m in mods.split('+').filter(|m| !m.is_empty()) {
        flags |= match m.to_ascii_lowercase().as_str() {
            "ctrl" | "control" => MOD_CONTROL,
            "alt" => MOD_ALT,
            "shift" => MOD_SHIFT,
            "super" | "win" | "meta" => MOD_WIN,
            _ => return None,
        };
    }
    Some((flags, key_vk(key)?))
}

/// Nom à afficher et à enregistrer pour une touche (code virtuel Windows, tel que
/// KeyboardEvent.keyCode le donne), selon la disposition du clavier en cours.
pub fn key_label(vk: u32) -> Option<String> {
    match vk {
        0x10..=0x12 | 0x5B | 0x5C | 0xA0..=0xA5 => return None, // modificateurs seuls
        0x30..=0x39 | 0x41..=0x5A => return Some(char::from(vk as u8).to_string()),
        0x70..=0x87 => return Some(format!("F{}", vk - 0x70 + 1)),
        0x60..=0x69 => return Some(format!("Numpad{}", vk - 0x60)),
        _ => {}
    }
    // Les touches nommées d'abord (sauf les anciens noms de position américaine).
    if let Some(&(n, _)) = NAMED.iter().take_while(|(n, _)| *n != "IntlBackslash").find(|(_, v)| *v as u32 == vk) {
        return Some(n.to_string());
    }
    let c = unsafe { MapVirtualKeyW(vk, MAPVK_VK_TO_CHAR) } & 0x7FFF_FFFF;
    if let Some(c) = char::from_u32(c).filter(|c| !c.is_control() && *c != ' ') {
        let s = c.to_string();
        // Le caractère doit ramener à la même touche (sinon on garde le code).
        if key_vk(&s) == Some(vk) {
            return Some(s);
        }
    }
    Some(format!("VK{vk}"))
}

enum Cmd {
    /// Nouvelle liste (raccourci, type de capture) ; la réponse donne les raccourcis refusés.
    Set(Vec<(String, String)>, Sender<Vec<String>>),
}

pub struct Hotkeys {
    thread: u32,
    tx: Sender<Cmd>,
}

impl Hotkeys {
    /// Démarre le fil qui reçoit les raccourcis. `on_press` reçoit le type de capture.
    pub fn start(on_press: impl Fn(String) + Send + 'static) -> Self {
        let (tx, rx) = channel::<Cmd>();
        let (tid_tx, tid_rx) = channel();
        std::thread::spawn(move || run(rx, tid_tx, on_press));
        let thread = tid_rx.recv().unwrap_or(0);
        Hotkeys { thread, tx }
    }

    /// Remplace tous les raccourcis. Renvoie ceux qui n'ont pas pu être enregistrés.
    pub fn set(&self, list: Vec<(String, String)>) -> Vec<String> {
        let (rtx, rrx) = channel();
        let all: Vec<String> = list.iter().map(|(s, _)| s.clone()).collect();
        if self.tx.send(Cmd::Set(list, rtx)).is_err() {
            return all;
        }
        unsafe {
            let _ = PostThreadMessageW(self.thread, WM_APP, WPARAM(0), LPARAM(0));
        }
        rrx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or(all)
    }
}

fn run(rx: Receiver<Cmd>, tid_tx: Sender<u32>, on_press: impl Fn(String)) {
    let mut msg = MSG::default();
    unsafe {
        // Crée la file de messages du fil avant d'annoncer qu'il est prêt.
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        let _ = tid_tx.send(GetCurrentThreadId());
    }
    let mut current: Vec<String> = vec![];
    loop {
        let r = unsafe { GetMessageW(&mut msg, None, 0, 0) };
        if r.0 <= 0 {
            break;
        }
        if msg.message == WM_APP {
            while let Ok(Cmd::Set(list, reply)) = rx.try_recv() {
                for id in 1..=current.len() {
                    unsafe {
                        let _ = UnregisterHotKey(None, id as i32);
                    }
                }
                current.clear();
                let mut failed = vec![];
                for (sc, mode) in list {
                    current.push(mode);
                    let id = current.len() as i32;
                    let ok = match parse(&sc) {
                        Some((mods, vk)) => unsafe { RegisterHotKey(None, id, mods, vk).is_ok() },
                        None => false,
                    };
                    if !ok {
                        failed.push(sc);
                    }
                }
                let _ = reply.send(failed);
            }
        } else if msg.message == WM_HOTKEY {
            if let Some(mode) = current.get((msg.wParam.0 as usize).wrapping_sub(1)) {
                on_press(mode.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_shortcuts() {
        assert_eq!(parse("Alt+Shift+S"), Some((MOD_NOREPEAT | MOD_ALT | MOD_SHIFT, 0x53)));
        assert_eq!(parse("PrintScreen"), Some((MOD_NOREPEAT, 0x2C)));
        assert_eq!(parse("Ctrl+IntlBackslash"), Some((MOD_NOREPEAT | MOD_CONTROL, 0xE2)));
        assert_eq!(parse("Ctrl+F9"), Some((MOD_NOREPEAT | MOD_CONTROL, 0x78)));
        assert_eq!(parse("Ctrl+VK226"), Some((MOD_NOREPEAT | MOD_CONTROL, 0xE2)));
        assert_eq!(parse("Ctrl+Numpad3"), Some((MOD_NOREPEAT | MOD_CONTROL, 0x63)));
        assert_eq!(parse("Foo+A"), None);
        assert_eq!(parse("Ctrl+Nope"), None);
        assert_eq!(key_label(0x53).as_deref(), Some("S"));
        assert_eq!(key_label(0x2C).as_deref(), Some("PrintScreen"));
        assert_eq!(key_label(0x11), None);
        // Toute touche a un nom qui ramène à elle.
        for vk in [0xE2, 0xBA, 0xBC, 0xBE, 0xC0, 0xDB, 0xDC, 0xDD, 0xDE] {
            let l = key_label(vk).unwrap();
            assert_eq!(parse(&format!("Ctrl+{l}")).map(|p| p.1), Some(vk), "{l}");
        }
    }
}
