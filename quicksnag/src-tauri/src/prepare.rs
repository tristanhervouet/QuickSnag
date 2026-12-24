//! Préparation d'un enregistrement : cadre à déplacer ou redimensionner, barre de contrôle, puis
//! compte à rebours. Rien n'est enregistré avant la fin du compte à rebours.

use super::*;
use tauri::{LogicalSize, WebviewWindow};
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Gdi::{
    CombineRgn, CreateEllipticRgn, CreateRectRgn, DeleteObject, HRGN, RGN_DIFF, RGN_OR, SetWindowRgn,
};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SM_SWAPBUTTON, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOZORDER, SetWindowPos,
};

/// Mesures du cadre, en pixels CSS : les mêmes que dans RecFrame.tsx, avec les mêmes arrondis.
const MARGIN: f64 = 12.0;
const LINE: f64 = 3.0;
const PUCK: f64 = 52.0;
/// En dessous de cette taille, la poignée centrale cacherait la zone : on déplace par le bord.
const PUCK_MIN: f64 = 130.0;
const MIN_SIZE: i32 = 64;

/// Largeur de la barre de contrôle selon ce qu'elle montre.
pub const BAR_REC: f64 = 340.0;
const BAR_SETUP: f64 = 500.0;

#[derive(Clone, Copy)]
pub struct Setup {
    id: i64,
    kind: record::Kind,
    rect: Rect,
    /// Taille prédéfinie : le fichier garde exactement ces dimensions, sans la mise à l'échelle des réglages.
    exact: bool,
    counting: bool,
}

fn current(app: &AppHandle) -> Option<Setup> {
    *app.state::<Arc<AppState>>().setup.lock().unwrap()
}

/// Ouvre le cadre et la barre de contrôle autour de la zone choisie.
pub fn open(app: &AppHandle, kind: record::Kind, rect: Rect, exact: bool) {
    let s = Setup { id: history::now_ms(), kind, rect, exact, counting: false };
    *app.state::<Arc<AppState>>().setup.lock().unwrap() = Some(s);
    let _ = app.emit_to("frame", "frame-phase", serde_json::json!({ "phase": "setup", "n": 0 }));
    emit_setup(app, &s);
    if let Some(f) = app.get_webview_window("frame") {
        let _ = f.set_ignore_cursor_events(false);
        place_setup_frame(&f, rect);
        let _ = f.show();
        // Windows a pu changer l'échelle de la fenêtre en l'amenant sur un autre écran.
        place_setup_frame(&f, rect);
    }
    if let Some(bar) = app.get_webview_window("recbar") {
        place_bar(&bar, rect, BAR_SETUP);
        let _ = bar.show();
        place_bar(&bar, rect, BAR_SETUP);
        let _ = bar.set_focus();
    }
}

/// Abandonne la préparation, compte à rebours compris. Renvoie faux s'il n'y en avait pas.
pub fn cancel(app: &AppHandle) -> bool {
    if app.state::<Arc<AppState>>().setup.lock().unwrap().take().is_none() {
        return false;
    }
    for label in ["frame", "recbar"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.hide();
        }
    }
    true
}

fn emit_setup(app: &AppHandle, s: &Setup) {
    let mon = capture::monitor_at(s.rect.x + s.rect.w / 2, s.rect.y + s.rect.h / 2);
    let kind = if s.kind == record::Kind::Gif { "gif" } else { "video" };
    let _ = app.emit_to(
        "recbar",
        "rec-setup",
        serde_json::json!({ "kind": kind, "w": s.rect.w, "h": s.rect.h, "mon": mon, "exact": s.exact }),
    );
}

fn scale_of(w: &WebviewWindow) -> f64 {
    hwnd_of(w).map(|h| unsafe { GetDpiForWindow(h) }).filter(|d| *d > 0).unwrap_or(96) as f64 / 96.0
}

fn move_window(w: &WebviewWindow, x: i32, y: i32, cx: i32, cy: i32) {
    if let Some(h) = hwnd_of(w) {
        unsafe {
            let _ = SetWindowPos(h, None, x, y, cx, cy, SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOCOPYBITS);
        }
    }
}

/// Taille du cadre en pixels physiques : la page ne la connaît qu'arrondie au pixel CSS, ce qui rognait
/// ou décalait d'un pixel les traits de droite et du bas.
fn emit_size(f: &WebviewWindow, w: i32, h: i32) {
    let _ = f.emit_to("frame", "frame-size", [w, h]);
}

/// Cadre de préparation : seuls le bord, les poignées et le bouton central font partie de la fenêtre.
/// On peut donc continuer à cliquer dans la zone pour préparer ce qu'on va filmer.
fn place_setup_frame(f: &WebviewWindow, r: Rect) {
    let k = scale_of(f);
    let px = |v: f64| (v * k).round() as i32;
    let (m, puck) = (px(MARGIN), px(PUCK));
    // Poignée centrée sur le trait, dont le bord intérieur touche la zone.
    let hs = 2 * m - px(LINE);
    let (w, h) = (r.w + 2 * m, r.h + 2 * m);
    move_window(f, r.x - m, r.y - m, w, h);
    emit_size(f, w, h);
    let Some(hwnd) = hwnd_of(f) else { return };
    unsafe {
        let rgn = CreateRectRgn(0, 0, w, h);
        let combine = |part: HRGN, mode| {
            CombineRgn(Some(rgn), Some(rgn), Some(part), mode);
            let _ = DeleteObject(part.into());
        };
        combine(CreateRectRgn(m, m, w - m, h - m), RGN_DIFF);
        for x in [0, (w - hs) / 2, w - hs] {
            for y in [0, (h - hs) / 2, h - hs] {
                if x == (w - hs) / 2 && y == (h - hs) / 2 {
                    continue;
                }
                combine(CreateRectRgn(x, y, x + hs, y + hs), RGN_OR);
            }
        }
        if r.w >= px(PUCK_MIN) && r.h >= px(PUCK_MIN) {
            let (x, y) = ((w - puck) / 2, (h - puck) / 2);
            // Un peu plus large que le rond dessiné : une découpe au ras mangerait son contour lissé.
            combine(CreateEllipticRgn(x - 2, y - 2, x + puck + 3, y + puck + 3), RGN_OR);
        }
        // Windows devient propriétaire de la région.
        SetWindowRgn(hwnd, Some(rgn), true);
    }
}

/// Cadre fin et traversé par la souris : compte à rebours puis enregistrement.
pub fn place_rec_frame(f: &WebviewWindow, r: Rect) {
    // Même trait, au même endroit, que pendant la préparation.
    let b = (LINE * scale_of(f)).round() as i32;
    let _ = f.set_ignore_cursor_events(true);
    if let Some(h) = hwnd_of(f) {
        unsafe {
            SetWindowRgn(h, None, true);
        }
    }
    move_window(f, r.x - b, r.y - b, r.w + 2 * b, r.h + 2 * b);
    emit_size(f, r.w + 2 * b, r.h + 2 * b);
}

/// Barre de contrôle sous la zone, sinon au-dessus, sinon dedans.
pub fn place_bar(bar: &WebviewWindow, r: Rect, width: f64) {
    let _ = bar.set_size(LogicalSize::new(width, 52.0));
    let k = scale_of(bar);
    let (w, h) = ((width * k).round() as i32, (52.0 * k).round() as i32);
    let scr = capture::monitor_at(r.x + r.w / 2, r.y + r.h / 2);
    let gap = 14;
    let mut y = r.y + r.h + gap;
    if y + h > scr.y + scr.h {
        y = r.y - h - gap;
    }
    if y < scr.y {
        y = (r.y + r.h).min(scr.y + scr.h) - h - gap;
    }
    let x = (r.x + r.w / 2 - w / 2).clamp(scr.x, (scr.x + scr.w - w).max(scr.x));
    let _ = bar.set_position(PhysicalPosition::new(x, y));
}

/// Zone de `w`×`h` centrée comme `r`, ramenée dans l'écran `mon`.
fn resized(r: Rect, w: i32, h: i32, mon: Rect) -> Rect {
    let x = r.x + (r.w - w) / 2;
    let y = r.y + (r.h - h) / 2;
    Rect { x: x.clamp(mon.x, (mon.x + mon.w - w).max(mon.x)), y: y.clamp(mon.y, (mon.y + mon.h - h).max(mon.y)), w, h }
}

/// Zone obtenue en tirant la poignée `handle` (« move », ou des lettres n, s, e, w) de (dx, dy).
fn dragged(r: Rect, handle: &str, dx: i32, dy: i32, vs: Rect) -> Rect {
    if handle == "move" {
        return resized(Rect { x: r.x + dx, y: r.y + dy, ..r }, r.w, r.h, vs);
    }
    let (mut l, mut t, mut rr, mut b) = (r.x, r.y, r.x + r.w, r.y + r.h);
    if handle.contains('w') {
        l = (l + dx).min(rr - MIN_SIZE).max(vs.x);
    }
    if handle.contains('e') {
        rr = (rr + dx).max(l + MIN_SIZE).min(vs.x + vs.w);
    }
    if handle.contains('n') {
        t = (t + dy).min(b - MIN_SIZE).max(vs.y);
    }
    if handle.contains('s') {
        b = (b + dy).max(t + MIN_SIZE).min(vs.y + vs.h);
    }
    Rect { x: l, y: t, w: rr - l, h: b - t }
}

/// Suit la souris jusqu'au relâchement du bouton. Fait ici plutôt que dans la page : la position
/// est en pixels physiques, juste même en passant d'un écran à l'autre.
#[tauri::command]
pub fn rec_frame_drag(app: AppHandle, handle: String) {
    std::thread::spawn(move || {
        let cursor = || unsafe {
            let mut p = POINT::default();
            let _ = GetCursorPos(&mut p);
            p
        };
        let button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 { VK_RBUTTON } else { VK_LBUTTON };
        let Some(start) = current(&app) else { return };
        let (from, vs) = (cursor(), capture::virtual_screen());
        let (Some(f), Some(bar)) = (app.get_webview_window("frame"), app.get_webview_window("recbar")) else { return };
        let mut last = start.rect;
        while unsafe { GetAsyncKeyState(button.0 as i32) } < 0 {
            let p = cursor();
            let r = dragged(start.rect, &handle, p.x - from.x, p.y - from.y, vs);
            if r != last {
                let Some(s) = update(&app, start.id, r, start.exact && (r.w, r.h) == (start.rect.w, start.rect.h)) else { return };
                last = r;
                place_setup_frame(&f, r);
                place_bar(&bar, r, BAR_SETUP);
                emit_setup(&app, &s);
            }
            std::thread::sleep(Duration::from_millis(8));
        }
        if current(&app).is_some_and(|s| s.id == start.id && !s.counting) {
            place_setup_frame(&f, last);
            place_bar(&bar, last, BAR_SETUP);
        }
    });
}

/// Change la zone, sauf si la préparation a été quittée ou si le compte à rebours a commencé.
fn update(app: &AppHandle, id: i64, rect: Rect, exact: bool) -> Option<Setup> {
    let state = app.state::<Arc<AppState>>();
    let mut g = state.setup.lock().unwrap();
    let s = g.as_mut().filter(|s| s.id == id && !s.counting)?;
    s.rect = rect;
    s.exact = exact;
    Some(*s)
}

/// Taille prédéfinie choisie dans la barre. 0 × 0 : tout l'écran où se trouve le cadre.
#[tauri::command]
pub fn rec_setup_size(app: AppHandle, w: i32, h: i32) {
    let Some(s) = current(&app) else { return };
    let mon = capture::monitor_at(s.rect.x + s.rect.w / 2, s.rect.y + s.rect.h / 2);
    let full = w <= 0 || h <= 0;
    if !full && (w > mon.w || h > mon.h) {
        return;
    }
    let r = if full { mon } else { resized(s.rect, w, h, mon) };
    let Some(s) = update(&app, s.id, r, !full) else { return };
    if let Some(f) = app.get_webview_window("frame") {
        place_setup_frame(&f, r);
    }
    if let Some(bar) = app.get_webview_window("recbar") {
        place_bar(&bar, r, BAR_SETUP);
    }
    emit_setup(&app, &s);
}

#[tauri::command]
pub fn rec_setup_cancel(app: AppHandle) {
    cancel(&app);
}

/// Compte à rebours 3, 2, 1 au milieu de la zone, puis enregistrement.
#[tauri::command]
pub fn rec_setup_start(app: AppHandle) {
    let state = app.state::<Arc<AppState>>().inner().clone();
    let s = {
        let mut g = state.setup.lock().unwrap();
        let Some(s) = g.as_mut().filter(|s| !s.counting) else { return };
        s.counting = true;
        *s
    };
    std::thread::spawn(move || {
        if let Some(f) = app.get_webview_window("frame") {
            place_rec_frame(&f, s.rect);
        }
        for n in (1..=3).rev() {
            let _ = app.emit("frame-phase", serde_json::json!({ "phase": "count", "n": n }));
            for _ in 0..20 {
                std::thread::sleep(Duration::from_millis(50));
                if current(&app).is_none_or(|c| c.id != s.id) {
                    return;
                }
            }
        }
        // Annulé au tout dernier moment : rien ne part.
        if state.setup.lock().unwrap().take_if(|c| c.id == s.id).is_none() {
            return;
        }
        if let Err(e) = start_recording(&app, s.kind, s.rect, s.exact) {
            report(&app, Err(e));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const MON: Rect = Rect { x: 0, y: 0, w: 2560, h: 1440 };

    #[test]
    fn preset_stays_centered_and_on_screen() {
        let r = Rect { x: 1000, y: 500, w: 400, h: 200 };
        assert_eq!(resized(r, 1280, 720, MON), Rect { x: 560, y: 240, w: 1280, h: 720 });
        let corner = Rect { x: 2400, y: 1300, w: 100, h: 100 };
        assert_eq!(resized(corner, 1920, 1080, MON), Rect { x: 640, y: 360, w: 1920, h: 1080 });
        assert_eq!(resized(corner, 2560, 1440, MON), MON);
    }

    #[test]
    fn drag_keeps_the_size_or_the_opposite_edge() {
        let r = Rect { x: 100, y: 100, w: 300, h: 200 };
        assert_eq!(dragged(r, "move", -500, 50, MON), Rect { x: 0, y: 150, w: 300, h: 200 });
        assert_eq!(dragged(r, "se", 10, 20, MON), Rect { x: 100, y: 100, w: 310, h: 220 });
        // Tiré au-delà du bord opposé : la zone garde une taille minimale, sans se retourner.
        assert_eq!(dragged(r, "nw", 900, 900, MON), Rect { x: 336, y: 236, w: MIN_SIZE, h: MIN_SIZE });
    }
}
