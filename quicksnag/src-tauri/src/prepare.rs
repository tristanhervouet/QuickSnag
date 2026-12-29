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
pub const BAR_REC: f64 = 400.0;
const BAR_SETUP: f64 = 690.0;
/// Hauteur de la liste des tailles. Elle ne s'ouvre que vers le bas, et s'écrase s'il manque de place.
const LIST: f64 = 230.0;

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

/// Ouvre le cadre et la barre de contrôle autour de la zone choisie. `saved` : on vient de terminer un
/// enregistrement (vrai s'il a été copié) ; la barre le confirme, et le clavier reste où il est.
pub fn open(app: &AppHandle, kind: record::Kind, rect: Rect, exact: bool, saved: Option<bool>) {
    let s = Setup { id: history::now_ms(), kind, rect, exact, counting: false };
    *app.state::<Arc<AppState>>().setup.lock().unwrap() = Some(s);
    let _ = app.emit_to("frame", "frame-phase", serde_json::json!({ "phase": "setup", "n": 0 }));
    emit_setup(app, &s, saved);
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
        if saved.is_none() {
            let _ = bar.set_focus();
        }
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

fn emit_setup(app: &AppHandle, s: &Setup, saved: Option<bool>) {
    let mon = capture::monitor_at(s.rect.x + s.rect.w / 2, s.rect.y + s.rect.h / 2);
    let kind = if s.kind == record::Kind::Gif { "gif" } else { "video" };
    let (sound, mic, device, highlight, zoom) = {
        let state = app.state::<Arc<AppState>>();
        let g = state.settings.lock().unwrap();
        (g.record_sound, g.record_mic, g.mic_device.clone(), g.click_highlight, g.click_zoom)
    };
    let _ = app.emit_to(
        "recbar",
        "rec-setup",
        serde_json::json!({ "kind": kind, "w": s.rect.w, "h": s.rect.h, "mon": mon, "exact": s.exact, "saved": saved, "sound": sound, "mic": mic, "device": device, "highlight": highlight, "zoom": zoom }),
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

/// Barre de contrôle sous la zone, sinon au-dessus, sinon dedans. Jamais sur la barre des tâches,
/// et pendant la préparation avec la place d'ouvrir la liste des tailles.
pub fn place_bar(bar: &WebviewWindow, r: Rect, width: f64) {
    let _ = bar.set_size(LogicalSize::new(width, 52.0));
    let k = scale_of(bar);
    let (w, h) = ((width * k).round() as i32, (52.0 * k).round() as i32);
    let list = if width == BAR_SETUP { (LIST * k).round() as i32 } else { 0 };
    let (x, y) = bar_position(r, w, h, list, capture::work_area_at(r.x + r.w / 2, r.y + r.h / 2));
    let _ = bar.set_position(PhysicalPosition::new(x, y));
}

fn bar_position(r: Rect, w: i32, h: i32, list: i32, scr: Rect) -> (i32, i32) {
    let gap = 14;
    let lowest = scr.y + scr.h - h - list;
    let mut y = r.y + r.h + gap;
    if y > lowest {
        y = r.y - h - gap;
    }
    if y < scr.y {
        y = r.y + r.h - h - gap;
    }
    // Dedans ou au-dessus d'une zone basse : remontée juste ce qu'il faut.
    let y = y.min(if list > 0 { lowest } else { lowest - gap }).max(scr.y);
    ((r.x + r.w / 2 - w / 2).clamp(scr.x, (scr.x + scr.w - w).max(scr.x)), y)
}

/// Zone du dernier enregistrement, reproposée au suivant, même après un redémarrage.
#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct LastZone {
    rect: Rect,
    exact: bool,
}

fn last_zone_path(app: &AppHandle) -> PathBuf {
    app.state::<Arc<AppState>>().dir.join("last-zone.json")
}

/// Rien si elle n'est plus entièrement à l'écran (écran débranché, définition changée).
pub fn last_zone(app: &AppHandle) -> Option<LastZone> {
    let z: LastZone = serde_json::from_str(&std::fs::read_to_string(last_zone_path(app)).ok()?).ok()?;
    let r = z.rect;
    let (right, bottom) = (r.x + r.w - 1, r.y + r.h - 1);
    let visible = [(r.x, r.y), (right, r.y), (r.x, bottom), (right, bottom)]
        .iter()
        .all(|&(x, y)| capture::monitor_at(x, y).contains(x, y));
    (r.w > 1 && r.h > 1 && visible).then_some(z)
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
                emit_setup(&app, &s, None);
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
    emit_setup(&app, &s, None);
}

#[tauri::command]
pub fn rec_setup_cancel(app: AppHandle) {
    cancel(&app);
}

/// Sons à enregistrer d'après les réglages.
pub fn sounds(s: &Settings) -> Vec<audio::Source> {
    let mut v = vec![];
    if s.record_sound {
        v.push(audio::Source::System);
    }
    if s.record_mic {
        v.push(audio::Source::Mic(s.mic_device.clone()));
    }
    v
}

/// Bouton « son de l'ordinateur » ou « micro » de la barre. Refusé si la source ne s'ouvre pas : mieux
/// vaut le savoir avant de filmer. Mémorisé dans les réglages.
#[tauri::command(async)]
pub fn rec_set_sound(app: AppHandle, source: String, on: bool) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>();
    let mic = source == "mic";
    if on {
        let device = state.settings.lock().unwrap().mic_device.clone();
        audio::check(if mic { audio::Source::Mic(device) } else { audio::Source::System })?;
    }
    {
        let mut s = state.settings.lock().unwrap();
        if mic {
            s.record_mic = on;
        } else {
            s.record_sound = on;
        }
        s.save(&state.dir.join("settings.json")).map_err(err)?;
    }
    let _ = app.emit("settings-changed", ());
    Ok(())
}

/// Boutons « clics » et « zoom » de la barre, mémorisés dans les réglages.
#[tauri::command(async)]
pub fn rec_set_clicks(app: AppHandle, effect: String, on: bool) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>();
    {
        let mut s = state.settings.lock().unwrap();
        if effect == "zoom" {
            s.click_zoom = on;
        } else {
            s.click_highlight = on;
        }
        s.settings_updated_at = history::now_ms();
        s.save(&state.dir.join("settings.json")).map_err(err)?;
    }
    let _ = app.emit("settings-changed", ());
    Ok(())
}

/// Micro choisi dans la barre (vide : celui par défaut de Windows). Le choisir l'active.
#[tauri::command(async)]
pub fn rec_set_mic(app: AppHandle, id: String) -> Result<(), String> {
    audio::check(audio::Source::Mic(id.clone()))?;
    let state = app.state::<Arc<AppState>>();
    {
        let mut s = state.settings.lock().unwrap();
        s.mic_device = id;
        s.record_mic = true;
        s.save(&state.dir.join("settings.json")).map_err(err)?;
    }
    let _ = app.emit("settings-changed", ());
    Ok(())
}

#[tauri::command(async)]
pub fn audio_mics() -> Vec<audio::Mic> {
    audio::mics()
}

/// Compte à rebours 3, 2, 1 au milieu de la zone, puis enregistrement.
#[tauri::command(async)]
pub fn rec_setup_start(app: AppHandle) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>().inner().clone();
    if current(&app).is_some_and(|s| s.kind == record::Kind::Video) {
        let wanted = sounds(&state.settings.lock().unwrap());
        for src in wanted {
            audio::check(src)?;
        }
    }
    let s = {
        let mut g = state.setup.lock().unwrap();
        let Some(s) = g.as_mut().filter(|s| !s.counting) else { return Ok(()) };
        s.counting = true;
        *s
    };
    std::thread::spawn(move || {
        lower_history(&app);
        if let Some(f) = app.get_webview_window("frame") {
            place_rec_frame(&f, s.rect);
        }
        let beep = state.settings.lock().unwrap().countdown_beep;
        for n in (1..=3).rev() {
            if beep {
                audio::beep();
            }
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
        let zone = LastZone { rect: s.rect, exact: s.exact };
        let _ = std::fs::write(last_zone_path(&app), serde_json::to_string(&zone).unwrap_or_default());
        if let Err(e) = start_recording(&app, s.kind, s.rect, s.exact) {
            report(&app, Err(e));
        }
    });
    Ok(())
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
    fn bar_stays_off_the_taskbar() {
        let work = Rect { h: 1392, ..MON };
        assert_eq!(bar_position(MON, 750, 78, 0, work), (905, 1300));
        // La place sous la zone est prise par la barre des tâches : au-dessus.
        assert_eq!(bar_position(Rect { x: 100, y: 600, w: 1280, h: 720 }, 750, 78, 0, work), (365, 508));
        assert_eq!(bar_position(Rect { x: 100, y: 100, w: 1280, h: 720 }, 750, 78, 0, work), (365, 834));
        // La liste des tailles (345) doit tenir sous la barre, où que soit la zone.
        assert_eq!(bar_position(MON, 750, 78, 345, work), (905, 969));
        assert_eq!(bar_position(Rect { x: 100, y: 400, w: 1280, h: 720 }, 750, 78, 345, work), (365, 308));
        assert_eq!(bar_position(Rect { x: 100, y: 1300, w: 1280, h: 90 }, 750, 78, 345, work), (365, 969));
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
