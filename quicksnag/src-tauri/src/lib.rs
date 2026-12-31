mod audio;
mod capture;
mod clicks;
mod clip;
mod fonts;
pub mod history;
mod hotkey;
mod i18n;
mod ocr;
mod pin;
mod prepare;
mod record;
mod scroll;
mod settings;
mod sync;
mod trim;

use base64::Engine;
use capture::{Frame, Rect, WinInfo};
use history::{Entry, History};
use serde::{Deserialize, Serialize};
use settings::Settings;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_opener::OpenerExt;

/// Style enregistré dans l'éditeur (flèche, trait, bulle, texte…), synchronisé entre PC.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Style {
    pub id: String,
    pub name: String,
    /// Outil auquel le style s'applique : arrow, line, rect, ellipse, text, callout, highlight, step…
    /// « color » : couleur personnalisée (`name` = #rrggbb), qui profite ainsi de la même synchronisation.
    pub tool: String,
    /// Propriétés libres (couleurs, épaisseur, police…), lues par l'éditeur.
    pub props: serde_json::Value,
    #[serde(default)]
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

/// Sélection en cours : l'écran figé au moment du raccourci et les fenêtres visibles.
struct Session {
    frame: Frame,
    vs: Rect,
    windows: Vec<WinInfo>,
    mode: String,
}

struct ActiveRec {
    rec: record::Recording,
    kind: record::Kind,
    src: Rect,
    exact: bool,
}

pub struct AppState {
    pub dir: PathBuf,
    pub settings: Mutex<Settings>,
    pub styles: Mutex<Vec<Style>>,
    history: Mutex<History>,
    pub sync: Mutex<sync::Status>,
    session: Mutex<Option<Session>>,
    recording: Mutex<Option<ActiveRec>>,
    /// Zone d'un GIF ou d'une vidéo en préparation (cadre ajustable, compte à rebours).
    setup: Mutex<Option<prepare::Setup>>,
    uia: Mutex<Sender<capture::uia::Request>>,
    /// Raccourcis globaux (fil Windows dédié).
    hotkeys: hotkey::Hotkeys,
    /// Raccourcis que Windows a refusés (déjà pris par une autre application, ou illisibles).
    failed_shortcuts: Mutex<Vec<String>>,
    /// Vrai pendant la saisie d'un raccourci dans les réglages (les raccourcis globaux sont ignorés).
    editing_shortcut: AtomicBool,
    /// Une des valeurs `PLACE_…`.
    history_place: AtomicU8,
    /// Vrai pendant la finalisation d'un GIF / d'une vidéo.
    busy: AtomicBool,
    /// Version plus récente trouvée par la vérification des mises à jour (vide sinon).
    update_version: Mutex<String>,
    /// Dernière taille et position de la fenêtre de l'éditeur.
    editor_geom: Mutex<Option<EditorGeom>>,
}

/// Taille et position de l'éditeur (pixels physiques), gardées d'une ouverture à l'autre.
#[derive(Clone, Copy, Serialize, Deserialize)]
struct EditorGeom {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    maximized: bool,
}

fn editor_geom_path(state: &AppState) -> PathBuf {
    state.dir.join("editor-window.json")
}

fn load_editor_geom(dir: &Path) -> Option<EditorGeom> {
    serde_json::from_str(&std::fs::read_to_string(dir.join("editor-window.json")).ok()?).ok()
}

type St<'a> = State<'a, Arc<AppState>>;

fn err<E: ToString>(e: E) -> String {
    e.to_string()
}

// ---------- Dossiers, styles ----------

fn default_capture_dir(app: &AppHandle) -> PathBuf {
    app.path().app_local_data_dir().unwrap_or_else(|_| std::env::temp_dir().join("QuickSnag")).join("Captures")
}

fn capture_dir(app: &AppHandle, s: &Settings) -> PathBuf {
    let d = if s.capture_dir.trim().is_empty() { default_capture_dir(app) } else { PathBuf::from(s.capture_dir.trim()) };
    let _ = std::fs::create_dir_all(&d);
    d
}

fn default_save_dir(app: &AppHandle) -> PathBuf {
    app.path().desktop_dir().unwrap_or_else(|_| default_capture_dir(app))
}

/// Dossier des images enregistrées depuis l'éditeur.
fn save_dir(app: &AppHandle, s: &Settings) -> PathBuf {
    if s.save_dir.trim().is_empty() { default_save_dir(app) } else { PathBuf::from(s.save_dir.trim()) }
}

pub fn save_styles(dir: &Path, styles: &[Style]) {
    let _ = std::fs::write(dir.join("styles.json"), serde_json::to_string_pretty(styles).unwrap_or_default());
}

fn load_styles(dir: &Path) -> Vec<Style> {
    std::fs::read_to_string(dir.join("styles.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

// ---------- Raccourcis ----------

/// (Ré)enregistre les raccourcis globaux. Renvoie ceux qui n'ont pas pu l'être.
fn register_shortcuts(app: &AppHandle) -> Vec<String> {
    let state = app.state::<Arc<AppState>>();
    let s = state.settings.lock().unwrap().clone();
    let list: Vec<(String, String)> = [
        (&s.shortcut, "default"),
        (&s.shortcut_image, "image"),
        (&s.shortcut_gif, "gif"),
        (&s.shortcut_video, "video"),
        (&s.shortcut_scroll, "scroll"),
        (&s.shortcut_text, "text"),
        (&s.shortcut_pin, "pin"),
    ]
    .into_iter()
    .filter(|(sc, _)| !sc.trim().is_empty())
    .map(|(sc, m)| (sc.clone(), m.to_string()))
    .collect();
    let failed = state.hotkeys.set(list);
    for sc in &failed {
        eprintln!("Raccourci {sc} indisponible");
    }
    *state.failed_shortcuts.lock().unwrap() = failed.clone();
    failed
}

/// À appeler après un changement de réglages (ici ou depuis un autre PC).
pub fn after_settings_change(app: &AppHandle, old: &Settings) {
    let state = app.state::<Arc<AppState>>();
    let s = state.settings.lock().unwrap().clone();
    let keys = |s: &Settings| {
        [&s.shortcut, &s.shortcut_image, &s.shortcut_gif, &s.shortcut_video, &s.shortcut_scroll, &s.shortcut_text, &s.shortcut_pin].map(String::clone)
    };
    if keys(old) != keys(&s) {
        register_shortcuts(app);
    }
    if old.language != s.language {
        build_tray_menu(app);
    }
    let mut h = state.history.lock().unwrap();
    h.prune(s.history_max as usize);
    h.save();
}

// ---------- Fenêtres ----------

fn show_main(app: &AppHandle, tab: &str) {
    // Ouverte par l'utilisateur, elle n'a pas à repasser derrière à la prochaine séquence.
    app.state::<Arc<AppState>>().history_place.store(PLACE_USER, Ordering::Relaxed);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.emit("show-tab", tab);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Place de l'historique d'un enregistrement à l'autre : là où l'utilisateur l'a mis, devant parce qu'un
/// enregistrement vient de finir, ou renvoyé derrière pour la séquence en cours.
const PLACE_USER: u8 = 0;
const PLACE_RAISED: u8 = 1;
const PLACE_LOWERED: u8 = 2;

fn restack_main(app: &AppHandle, after: windows::Win32::Foundation::HWND) {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE};
    if let Some(h) = app.get_webview_window("main").and_then(|w| hwnd_of(&w)) {
        unsafe {
            let _ = SetWindowPos(h, Some(after), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
    }
}

/// Affiche l'historique à la fin d'un enregistrement. Le cadre et la barre restent au-dessus, prêts pour
/// une autre séquence.
fn show_history_after_record(app: &AppHandle) {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, HWND_TOP};
    let state = app.state::<Arc<AppState>>();
    let was_front = app
        .get_webview_window("main")
        .and_then(|w| hwnd_of(&w))
        .is_some_and(|h| unsafe { GetForegroundWindow() } == h);
    // Renvoyé derrière, il peut rester la fenêtre active : `show_main` seul ne le remonterait pas.
    let ours = !was_front || state.history_place.load(Ordering::Relaxed) == PLACE_LOWERED;
    show_main(app, "history");
    restack_main(app, HWND_TOP);
    if ours {
        state.history_place.store(PLACE_RAISED, Ordering::Relaxed);
    }
}

/// Avant une nouvelle séquence : l'historique que QuickSnag a ouvert de lui-même repasse derrière, pour
/// ne pas être filmé à la place de ce qu'il recouvre.
fn lower_history(app: &AppHandle) {
    let place = &app.state::<Arc<AppState>>().history_place;
    if place.compare_exchange(PLACE_RAISED, PLACE_LOWERED, Ordering::Relaxed, Ordering::Relaxed).is_ok() {
        restack_main(app, windows::Win32::UI::WindowsAndMessaging::HWND_BOTTOM);
    }
}

fn hwnd_of(w: &tauri::WebviewWindow) -> Option<windows::Win32::Foundation::HWND> {
    w.hwnd().ok().map(|h| windows::Win32::Foundation::HWND(h.0 as *mut _))
}

/// Les fenêtres de QuickSnag visibles pendant un enregistrement ne doivent pas y apparaître.
fn exclude_from_capture(w: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE};
    if let Some(h) = hwnd_of(w) {
        unsafe {
            let _ = SetWindowDisplayAffinity(h, WDA_EXCLUDEFROMCAPTURE);
        }
    }
}

/// Pas d'animation d'ouverture ni de fermeture (zoom et fondu de Windows) : la fenêtre apparaît d'un coup.
fn no_window_animation(w: &tauri::WebviewWindow) {
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
    if let Some(h) = hwnd_of(w) {
        let on = windows::core::BOOL(1);
        unsafe {
            let _ = DwmSetWindowAttribute(h, DWMWA_TRANSITIONS_FORCEDISABLED, &on as *const _ as *const _, 4);
        }
    }
}

/// Retire pour de bon la barre de titre et la bordure de Windows. Tauri les garde, invisibles, même sans
/// décorations ; or Windows les redessine dans leur ancien style dès qu'on découpe la fenêtre
/// (`SetWindowRgn`). Tauri recalcule le style à chaque changement d'état : on filtre donc ce qu'il demande,
/// et on ne laisse Windows peindre ni cadre ni fond : la page dessine tout.
fn no_native_frame(w: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Gdi::{PatBlt, BLACKNESS, HDC};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClientRect, GetWindowLongW, SetWindowLongW, GWL_STYLE, STYLESTRUCT, WM_ERASEBKGND, WM_NCACTIVATE, WM_NCPAINT,
        WM_STYLECHANGING, WS_CAPTION, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };
    // Messages internes du thème de Windows, qui dessinent la barre de titre et le cadre.
    const WM_NCUAHDRAWCAPTION: u32 = 0x00AE;
    const WM_NCUAHDRAWFRAME: u32 = 0x00AF;
    fn bare(style: u32) -> u32 {
        style & !(WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX).0 | WS_POPUP.0
    }
    unsafe extern "system" fn filter(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _: usize, _: usize) -> LRESULT {
        unsafe {
            if msg == WM_STYLECHANGING && wp.0 as i32 == GWL_STYLE.0 {
                let s = &mut *(lp.0 as *mut STYLESTRUCT);
                s.styleNew = bare(s.styleNew);
            }
            match msg {
                WM_NCPAINT | WM_NCUAHDRAWCAPTION | WM_NCUAHDRAWFRAME => LRESULT(0),
                // -1 : prévenir de l'activation sans redessiner la barre de titre.
                WM_NCACTIVATE => DefSubclassProc(h, msg, wp, LPARAM(-1)),
                // Du noir GDI est transparent dans une fenêtre transparente.
                WM_ERASEBKGND => {
                    let mut r = RECT::default();
                    let _ = GetClientRect(h, &mut r);
                    let _ = PatBlt(HDC(wp.0 as *mut _), 0, 0, r.right, r.bottom, BLACKNESS);
                    LRESULT(1)
                }
                _ => DefSubclassProc(h, msg, wp, lp),
            }
        }
    }
    if let Some(h) = hwnd_of(w) {
        unsafe {
            let _ = SetWindowSubclass(h, Some(filter), 1, 0);
            SetWindowLongW(h, GWL_STYLE, bare(GetWindowLongW(h, GWL_STYLE) as u32) as i32);
        }
    }
}

fn build_helper_windows(app: &AppHandle) -> tauri::Result<()> {
    let overlay = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("index.html".into()))
        .title("QuickSnag")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .focused(false)
        .build()?;
    exclude_from_capture(&overlay);
    no_window_animation(&overlay);
    let frame = WebviewWindowBuilder::new(app, "frame", WebviewUrl::App("index.html".into()))
        .title("QuickSnag")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .focused(false)
        .focusable(false)
        .build()?;
    no_native_frame(&frame);
    let _ = frame.set_ignore_cursor_events(true);
    exclude_from_capture(&frame);
    let bar = WebviewWindowBuilder::new(app, "recbar", WebviewUrl::App("index.html".into()))
        .title("QuickSnag")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .focused(false)
        .inner_size(340.0, 52.0)
        .build()?;
    exclude_from_capture(&bar);
    Ok(())
}

fn open_editor(app: &AppHandle, id: &str) {
    if let Some(w) = app.get_webview_window("editor") {
        let _ = w.emit("editor-open", id);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let state = app.state::<Arc<AppState>>().inner().clone();
    let geom = *state.editor_geom.lock().unwrap();
    // La position enregistrée n'est reprise que si elle tombe encore sur un écran.
    let geom = geom.filter(|g| {
        app.available_monitors().unwrap_or_default().iter().any(|m| {
            let (p, s) = (m.position(), m.size());
            let (cx, cy) = (g.x + g.w as i32 / 2, g.y + 20);
            cx >= p.x && cx < p.x + s.width as i32 && cy >= p.y && cy < p.y + s.height as i32
        })
    });
    let url = WebviewUrl::App(format!("index.html?edit={id}").into());
    let built = WebviewWindowBuilder::new(app, "editor", url)
        .title("QuickSnag")
        .decorations(false)
        .inner_size(1200.0, 800.0)
        .min_inner_size(760.0, 480.0)
        .center()
        .visible(false)
        .focused(true)
        .build();
    let Ok(w) = built else { return };
    match geom {
        Some(g) => {
            let _ = w.set_size(PhysicalSize::new(g.w, g.h));
            let _ = w.set_position(PhysicalPosition::new(g.x, g.y));
            if g.maximized {
                let _ = w.maximize();
            }
        }
        // Première ouverture : plein écran.
        None => {
            let _ = w.maximize();
        }
    }
    let _ = w.show();
    let _ = w.set_focus();
    let win = w.clone();
    w.on_window_event(move |e| match e {
        WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
            if win.is_minimized().unwrap_or(false) {
                return;
            }
            let maximized = win.is_maximized().unwrap_or(false);
            let mut g = state.editor_geom.lock().unwrap();
            if maximized {
                // On garde la taille d'avant l'agrandissement pour le jour où on le réduit.
                if let Some(g) = g.as_mut() {
                    g.maximized = true;
                } else if let (Ok(p), Ok(s)) = (win.outer_position(), win.inner_size()) {
                    *g = Some(EditorGeom { x: p.x, y: p.y, w: s.width, h: s.height, maximized: true });
                }
            } else if let (Ok(p), Ok(s)) = (win.outer_position(), win.inner_size()) {
                *g = Some(EditorGeom { x: p.x, y: p.y, w: s.width, h: s.height, maximized: false });
            }
        }
        WindowEvent::Destroyed => {
            if let Some(g) = *state.editor_geom.lock().unwrap() {
                let _ = std::fs::write(editor_geom_path(&state), serde_json::to_string(&g).unwrap_or_default());
            }
        }
        _ => {}
    });
}

// ---------- Sélection ----------

/// Masque la fenêtre principale, sans le fondu de Windows : l'écran est figé juste après.
fn hide_main(app: &AppHandle) {
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
    let Some(w) = app.get_webview_window("main") else { return };
    if !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false) {
        return;
    }
    let fade = |off: i32| {
        if let Some(h) = hwnd_of(&w) {
            unsafe {
                let _ = DwmSetWindowAttribute(h, DWMWA_TRANSITIONS_FORCEDISABLED, &off as *const i32 as *const _, 4);
            }
        }
    };
    fade(1);
    let _ = w.hide();
    // Laisse le temps à ce qui était dessous de réapparaître.
    std::thread::sleep(Duration::from_millis(80));
    fade(0);
}

fn begin_capture(app: &AppHandle, mode: &str) {
    let state = app.state::<Arc<AppState>>();
    // Le raccourci pendant un enregistrement l'arrête.
    if state.recording.lock().unwrap().is_some() {
        stop_recording(app, false);
        return;
    }
    // Pendant la préparation ou le compte à rebours, il recommence la sélection.
    prepare::cancel(app);
    let Some(w) = app.get_webview_window("overlay") else { return };
    if state.busy.load(Ordering::Relaxed)
        || state.session.lock().unwrap().is_some()
        || w.is_visible().unwrap_or(false)
    {
        return;
    }
    let s = state.settings.lock().unwrap().clone();
    if s.hide_on_capture {
        // Un second appui sur le raccourci pendant ce temps ne lance pas une autre sélection.
        state.busy.store(true, Ordering::Relaxed);
        hide_main(app);
        state.busy.store(false, Ordering::Relaxed);
    }
    let mode = if mode == "default" { s.default_mode.clone() } else { mode.to_string() };
    let vs = capture::virtual_screen();
    let windows = capture::list_windows();
    // La fenêtre de sélection, transparente, s'affiche tout de suite par-dessus l'écran réel : elle
    // est exclue des captures, donc l'écran figé pris juste après ne la contient pas. Il vient
    // ensuite se glisser sous le voile, à l'identique de ce qui était déjà visible.
    let _ = w.emit("overlay-start", serde_json::json!({ "mode": mode, "vs": vs, "mon": capture::monitor_at_cursor(), "last": prepare::last_zone(app) }));
    let _ = w.set_position(PhysicalPosition::new(vs.x, vs.y));
    let _ = w.set_size(PhysicalSize::new(vs.w as u32, vs.h as u32));
    let _ = w.show();
    // Windows peut avoir redimensionné la fenêtre en passant d'un écran à l'autre (DPI).
    let _ = w.set_position(PhysicalPosition::new(vs.x, vs.y));
    let _ = w.set_size(PhysicalSize::new(vs.w as u32, vs.h as u32));
    let _ = w.set_focus();
    if let Some(h) = hwnd_of(&w) {
        unsafe {
            let _ = windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow(h);
        }
    }
    let Some(frame) = capture::grab_rect(vs, s.cursor_image) else {
        hide_overlay(app);
        return;
    };
    // Sélection déjà annulée (Échap) pendant la capture.
    if !w.is_visible().unwrap_or(false) {
        return;
    }
    *state.session.lock().unwrap() = Some(Session { frame, vs, windows, mode });
    let _ = w.emit("overlay-frame", history::now_ms());
}

/// Rectangles (écran, pixels physiques) sous le point : la fenêtre puis les éléments de plus en plus petits.
#[tauri::command]
fn hit_test(state: St, x: i32, y: i32) -> Vec<Rect> {
    let (windows, scroll) = match state.session.lock().unwrap().as_ref() {
        Some(s) => (s.windows.clone(), s.mode == "scroll"),
        None => return vec![],
    };
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = state.uia.lock().unwrap().send(capture::uia::Request { x, y, windows, scroll, reply: tx });
    // La première recherche des zones défilantes d'une fenêtre peut prendre un moment.
    let wait = if scroll { 2500 } else { 400 };
    rx.recv_timeout(Duration::from_millis(wait)).unwrap_or_default()
}

/// Taille finale (après mise à l'échelle) d'une zone, pour l'afficher pendant la sélection.
#[tauri::command]
fn output_size(state: St, w: u32, h: u32) -> (u32, u32) {
    state.settings.lock().unwrap().output_size(w.max(1), h.max(1))
}

fn hide_overlay(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.hide();
        let _ = w.emit("overlay-end", ());
    }
}

/// Fin de la sélection : `action` = image | gif | video | scroll | text | pin | cancel. `rect` en pixels physiques de l'écran.
/// `exact` : taille prédéfinie, à garder telle quelle dans le fichier.
#[tauri::command]
fn finish_selection(app: AppHandle, state: St, rect: Option<Rect>, action: String, exact: Option<bool>) -> Result<(), String> {
    let session = state.session.lock().unwrap().take();
    hide_overlay(&app);
    let (Some(session), Some(r)) = (session, rect) else { return Ok(()) };
    if action == "cancel" || r.w < 2 || r.h < 2 {
        return Ok(());
    }
    let r = r.intersect(&session.vs).ok_or("E:empty")?;
    let _ = session.mode;
    match action.as_str() {
        "image" => {
            let local = session.frame.crop(r.x - session.vs.x, r.y - session.vs.y, r.w as u32, r.h as u32);
            let app2 = app.clone();
            std::thread::spawn(move || {
                let res = save_image(&app2, local.to_rgba(), true);
                report(&app2, res);
            });
        }
        "text" => {
            let local = session.frame.crop(r.x - session.vs.x, r.y - session.vs.y, r.w as u32, r.h as u32);
            let app2 = app.clone();
            std::thread::spawn(move || {
                let res = read_text(&app2, &local.to_rgba());
                toast_text(&app2, res);
            });
        }
        "pin" => {
            let local = session.frame.crop(r.x - session.vs.x, r.y - session.vs.y, r.w as u32, r.h as u32);
            let app2 = app.clone();
            std::thread::spawn(move || {
                let res = store_image(&app2, local.to_rgba(), true).and_then(|id| pin::open(&app2, &id, Some(r)).map(|_| id));
                report(&app2, res);
            });
        }
        "scroll" => {
            let app2 = app.clone();
            state.busy.store(true, Ordering::Relaxed);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(150));
                let res = scroll::capture(r).ok_or("E:capture".to_string()).and_then(|f| save_image(&app2, f.to_rgba(), true));
                app2.state::<Arc<AppState>>().busy.store(false, Ordering::Relaxed);
                report(&app2, res);
            });
        }
        "gif" | "video" => {
            let kind = if action == "gif" { record::Kind::Gif } else { record::Kind::Video };
            prepare::open(&app, kind, r, exact.unwrap_or(false), None);
        }
        _ => {}
    }
    Ok(())
}

fn report(app: &AppHandle, res: Result<String, String>) {
    match res {
        Ok(_) => {
            let _ = app.emit("history-changed", ());
        }
        Err(e) => {
            let _ = app.emit("capture-error", e);
        }
    }
}

/// Lit le texte d'une image et le copie. Renvoie le nombre de lignes (0 : pas de texte, rien n'est copié).
fn read_text(app: &AppHandle, img: &image::RgbaImage) -> Result<usize, String> {
    let lang = i18n::resolve(&app.state::<Arc<AppState>>().settings.lock().unwrap().language);
    let text = ocr::read(img, lang)?.text();
    if text.trim().is_empty() {
        return Ok(0);
    }
    clip::set_text(&text)?;
    Ok(text.lines().count())
}

/// Texte d'une capture de l'historique, telle qu'enregistrée (les zones masquées le restent).
fn text_of(app: &AppHandle, id: &str) -> Result<usize, String> {
    let e = app.state::<Arc<AppState>>().history.lock().unwrap().get(id).cloned().ok_or("E:not_found")?;
    if e.kind != "image" {
        return Err("E:not_image".into());
    }
    read_text(app, &image::open(&e.path).map_err(err)?.to_rgba8())
}

fn toast_text(app: &AppHandle, res: Result<usize, String>) {
    let msg = match res {
        Ok(n) => serde_json::json!({ "kind": "text", "lines": n }),
        Err(e) => serde_json::json!({ "kind": "error", "error": e }),
    };
    let _ = app.emit_to("recbar", "toast", msg);
    show_toast(app);
}

/// Enregistre une image, puis ouvre l'éditeur ou affiche une confirmation.
fn save_image(app: &AppHandle, img: image::RgbaImage, scale: bool) -> Result<String, String> {
    let id = store_image(app, img, scale)?;
    let (edit, copied) = {
        let state = app.state::<Arc<AppState>>();
        let s = state.settings.lock().unwrap();
        (s.open_editor, s.copy_to_clipboard)
    };
    if edit {
        open_editor(app, &id);
    } else {
        let _ = app.emit_to("recbar", "toast", serde_json::json!({ "kind": "image", "copied": copied }));
        show_toast(app);
    }
    Ok(id)
}

/// Enregistre une image (mise à l'échelle si `scale`), l'ajoute à l'historique et la copie.
fn store_image(app: &AppHandle, img: image::RgbaImage, scale: bool) -> Result<String, String> {
    let state = app.state::<Arc<AppState>>();
    let s = state.settings.lock().unwrap().clone();
    let img = if scale {
        let (w, h) = s.output_size(img.width(), img.height());
        if (w, h) != img.dimensions() {
            image::imageops::resize(&img, w, h, image::imageops::FilterType::Lanczos3)
        } else {
            img
        }
    } else {
        img
    };
    let ext = if s.image_format == "jpg" { "jpg" } else { "png" };
    let path = capture_dir(app, &s).join(history::file_name(ext));
    write_image(&img, &path, &s)?;
    let id = uuid::Uuid::new_v4().to_string();
    let entry = Entry {
        id: id.clone(),
        kind: "image".into(),
        path: path.to_string_lossy().into_owned(),
        width: img.width(),
        height: img.height(),
        bytes: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
        created_at: history::now_ms(),
        duration_ms: 0,
        edited: false,
    };
    state.history.lock().unwrap().add(entry, s.history_max as usize);
    if s.copy_to_clipboard {
        clip::set_image(&img)?;
    }
    Ok(id)
}

fn write_image(img: &image::RgbaImage, path: &Path, s: &Settings) -> Result<(), String> {
    let is_jpg = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"));
    if is_jpg {
        let rgb = image::DynamicImage::ImageRgba8(img.clone()).to_rgb8();
        let f = std::fs::File::create(path).map_err(err)?;
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(std::io::BufWriter::new(f), s.jpg_quality);
        enc.encode_image(&rgb).map_err(err)
    } else {
        img.save_with_format(path, image::ImageFormat::Png).map_err(err)
    }
}

/// Petite confirmation « Capture copiée » en bas de l'écran où se trouve la souris.
fn show_toast(app: &AppHandle) {
    let Some(w) = app.get_webview_window("recbar") else { return };
    if bar_in_use(app) {
        return;
    }
    let _ = w.set_size(tauri::LogicalSize::new(prepare::BAR_REC, 52.0));
    position_bar_bottom(app, &w);
    let _ = w.show();
    let w2 = w.clone();
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1800));
        if !bar_in_use(&app2) {
            let _ = w2.hide();
        }
    });
}

/// Barre occupée par un enregistrement ou sa préparation : une confirmation ne doit ni la remplacer ni la masquer.
fn bar_in_use(app: &AppHandle) -> bool {
    let state = app.state::<Arc<AppState>>();
    let setup = state.setup.lock().unwrap().is_some();
    setup || state.recording.lock().unwrap().is_some()
}

fn position_bar_bottom(app: &AppHandle, w: &tauri::WebviewWindow) {
    let mon = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    if let (Some(m), Ok(size)) = (mon, w.outer_size()) {
        let wa = m.work_area();
        let x = wa.position.x + (wa.size.width as i32 - size.width as i32) / 2;
        let y = wa.position.y + wa.size.height as i32 - size.height as i32 - (24.0 * m.scale_factor()) as i32;
        let _ = w.set_position(PhysicalPosition::new(x, y));
    }
}

// ---------- Enregistrement ----------

fn start_recording(app: &AppHandle, kind: record::Kind, r: Rect, exact: bool) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>();
    let s = state.settings.lock().unwrap().clone();
    let (mut ow, mut oh) = if exact { (r.w as u32, r.h as u32) } else { s.output_size(r.w as u32, r.h as u32) };
    if kind == record::Kind::Video {
        // L'encodeur H.264 de Windows accepte au plus 4096 × 2304 et des dimensions paires.
        let f = (4096.0 / ow as f64).min(2304.0 / oh as f64).min(1.0);
        ow = ((ow as f64 * f) as u32 & !1).max(2);
        oh = ((oh as f64 * f) as u32 & !1).max(2);
    }
    let ext = if kind == record::Kind::Gif { "gif" } else { "mp4" };
    let path = capture_dir(app, &s).join(history::file_name(ext));
    let bpp = match s.video_quality.as_str() {
        "low" => 0.05,
        "high" => 0.2,
        _ => 0.1,
    };
    let clicks = (s.click_highlight || s.click_zoom).then(|| clicks::Options {
        mark: s.click_highlight.then(|| clicks::Mark::new(&s.click_style, s.click_level)),
        zoom: s.click_zoom.then(|| clicks::zoom_of(s.click_zoom_level)),
        scale: app.monitor_from_point((r.x + r.w / 2) as f64, (r.y + r.h / 2) as f64).ok().flatten().map_or(1.0, |m| m.scale_factor()),
        ignore: app.get_webview_window("recbar").and_then(|w| hwnd_of(&w)).map_or(0, |h| h.0 as isize),
    });
    let opts = record::Options {
        kind,
        src: r,
        out_w: ow,
        out_h: oh,
        fps: if kind == record::Kind::Gif { s.gif_fps } else { s.video_fps },
        cursor: s.cursor_video,
        path,
        bpp,
        max_seconds: s.max_record_seconds,
        sounds: if kind == record::Kind::Video { prepare::sounds(&s) } else { vec![] },
        clicks,
    };
    let app2 = app.clone();
    {
        // Verrou pris avant de démarrer : un échec immédiat ne peut pas finir avant d'être inscrit.
        let mut active = state.recording.lock().unwrap();
        let rec = record::start(opts, move |res| finish_recording(&app2, kind, ow, oh, res));
        *active = Some(ActiveRec { rec, kind, src: r, exact });
    }

    // Cadre autour de la zone et barre de contrôle.
    if let Some(f) = app.get_webview_window("frame") {
        let _ = f.emit("frame-phase", serde_json::json!({ "phase": "rec", "n": 0 }));
        prepare::place_rec_frame(&f, r);
        let _ = f.show();
    }
    if let Some(bar) = app.get_webview_window("recbar") {
        let _ = bar.emit("rec-start", if kind == record::Kind::Gif { "gif" } else { "video" });
        prepare::place_bar(&bar, r, prepare::BAR_REC);
        let _ = bar.show();
    }
    // Déjà terminé (un son ne s'est pas ouvert) : ne pas laisser le cadre à l'écran.
    if !bar_in_use(app) {
        for label in ["frame", "recbar"] {
            if let Some(w) = app.get_webview_window(label) {
                let _ = w.hide();
            }
        }
    }
    Ok(())
}

fn stop_recording(app: &AppHandle, cancel: bool) {
    let state = app.state::<Arc<AppState>>();
    let rec = state.recording.lock().unwrap();
    if let Some(a) = rec.as_ref() {
        if cancel {
            a.rec.cancel.store(true, Ordering::Relaxed);
        }
        a.rec.stop.store(true, Ordering::Relaxed);
        state.busy.store(true, Ordering::Relaxed);
    }
    drop(rec);
    // Terminé : le cadre reste, il resservira pour la séquence suivante.
    if cancel {
        if let Some(f) = app.get_webview_window("frame") {
            let _ = f.hide();
        }
    }
    if let Some(bar) = app.get_webview_window("recbar") {
        let _ = bar.emit("rec-finishing", ());
    }
}

fn finish_recording(app: &AppHandle, kind: record::Kind, w: u32, h: u32, res: Result<Option<PathBuf>, String>) {
    let state = app.state::<Arc<AppState>>();
    let done = state.recording.lock().unwrap().take();
    let duration = done.as_ref().map(|a| a.rec.elapsed().as_millis() as u64).unwrap_or(0);
    state.busy.store(false, Ordering::Relaxed);
    if !matches!(res, Ok(Some(_))) {
        if let Some(f) = app.get_webview_window("frame") {
            let _ = f.hide();
        }
    }
    let s = state.settings.lock().unwrap().clone();
    match res {
        Ok(Some(path)) => {
            let entry = Entry {
                id: uuid::Uuid::new_v4().to_string(),
                kind: if kind == record::Kind::Gif { "gif".into() } else { "video".into() },
                path: path.to_string_lossy().into_owned(),
                width: w,
                height: h,
                bytes: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
                created_at: history::now_ms(),
                duration_ms: duration,
                edited: false,
            };
            state.history.lock().unwrap().add(entry, s.history_max as usize);
            if s.copy_to_clipboard {
                let _ = clip::set_file(&path.to_string_lossy());
            }
            let _ = app.emit("history-changed", ());
            // Le cadre reste en place, prêt pour une nouvelle séquence. La croix de la barre le retire.
            if let Some(a) = done {
                prepare::open(app, kind, a.src, a.exact, Some(s.copy_to_clipboard));
            }
            if s.open_history_after_record {
                show_history_after_record(app);
            }
        }
        Ok(None) => {
            if let Some(bar) = app.get_webview_window("recbar") {
                let _ = bar.hide();
            }
        }
        Err(e) => {
            if let Some(bar) = app.get_webview_window("recbar") {
                let _ = bar.hide();
            }
            let _ = app.emit("capture-error", e);
            show_main(app, "history");
        }
    }
}

#[tauri::command]
fn rec_control(app: AppHandle, state: St, action: String) {
    match action.as_str() {
        "stop" => stop_recording(&app, false),
        "cancel" => stop_recording(&app, true),
        "pause" | "resume" => {
            if let Some(a) = state.recording.lock().unwrap().as_ref() {
                a.rec.pause.store(action == "pause", Ordering::Relaxed);
            }
        }
        _ => {}
    }
}

#[derive(Serialize)]
struct RecStatus {
    active: bool,
    kind: String,
    elapsed_ms: u64,
    paused: bool,
    w: i32,
    h: i32,
}

#[tauri::command]
fn rec_status(state: St) -> RecStatus {
    match state.recording.lock().unwrap().as_ref() {
        Some(a) => RecStatus {
            active: true,
            kind: if a.kind == record::Kind::Gif { "gif".into() } else { "video".into() },
            elapsed_ms: a.rec.elapsed().as_millis() as u64,
            paused: a.rec.pause.load(Ordering::Relaxed),
            w: a.src.w,
            h: a.src.h,
        },
        None => RecStatus { active: false, kind: String::new(), elapsed_ms: 0, paused: false, w: 0, h: 0 },
    }
}

// ---------- Commandes : capture ----------

#[tauri::command]
fn start_capture(app: AppHandle, mode: String) {
    std::thread::spawn(move || begin_capture(&app, &mode));
}

// ---------- Commandes : historique ----------

#[tauri::command]
fn list_history(state: St) -> Vec<Entry> {
    state.history.lock().unwrap().entries.clone()
}

#[tauri::command]
fn delete_capture(app: AppHandle, state: St, id: String) {
    state.history.lock().unwrap().remove(&id);
    let _ = app.emit("history-changed", ());
}

#[tauri::command]
fn clear_history(app: AppHandle, state: St) {
    state.history.lock().unwrap().clear();
    let _ = app.emit("history-changed", ());
}

#[tauri::command]
fn copy_capture(state: St, id: String) -> Result<(), String> {
    let e = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    if e.kind == "image" {
        let img = image::open(&e.path).map_err(err)?.to_rgba8();
        clip::set_image(&img)
    } else {
        clip::set_file(&e.path)
    }
}

/// Copie le texte d'une capture. Renvoie le nombre de lignes lues.
#[tauri::command(async)]
fn copy_capture_text(app: AppHandle, id: String) -> Result<usize, String> {
    text_of(&app, &id)
}

#[tauri::command]
fn open_capture(app: AppHandle, state: St, id: String) -> Result<(), String> {
    let e = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    app.opener().open_path(e.path, None::<&str>).map_err(err)
}

#[tauri::command]
fn reveal_capture(app: AppHandle, state: St, id: String) -> Result<(), String> {
    let e = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    app.opener().reveal_item_in_dir(e.path).map_err(err)
}

#[tauri::command]
fn open_capture_dir(app: AppHandle, state: St) -> Result<(), String> {
    let s = state.settings.lock().unwrap().clone();
    let d = capture_dir(&app, &s);
    app.opener().open_path(d.to_string_lossy(), None::<&str>).map_err(err)
}

/// Enregistre une copie de la capture ailleurs (choisi dans la boîte de dialogue « Enregistrer sous »).
#[tauri::command]
fn export_capture(state: St, id: String, dest: String) -> Result<(), String> {
    let e = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    let s = state.settings.lock().unwrap().clone();
    let src_ext = Path::new(&e.path).extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
    let dst_ext = Path::new(&dest).extension().and_then(|x| x.to_str()).unwrap_or("").to_lowercase();
    if e.kind == "image" && src_ext != dst_ext && (dst_ext == "png" || dst_ext == "jpg" || dst_ext == "jpeg") {
        let img = image::open(&e.path).map_err(err)?.to_rgba8();
        let dest = if dst_ext == "jpeg" { Path::new(&dest).with_extension("jpg") } else { PathBuf::from(&dest) };
        write_image(&img, &dest, &s)
    } else {
        std::fs::copy(&e.path, &dest).map(|_| ()).map_err(err)
    }
}

// Asynchrone : créer une fenêtre depuis une commande synchrone bloque l'application sous Windows.
#[tauri::command]
async fn edit_capture(app: AppHandle, id: String) {
    open_editor(&app, &id);
}

// ---------- Commandes : éditeur ----------

#[derive(Serialize)]
struct EditorData {
    id: String,
    /// Image de départ, sans annotations.
    src: String,
    width: u32,
    height: u32,
    annotations: serde_json::Value,
}

#[tauri::command]
fn editor_load(state: St, id: String) -> Result<EditorData, String> {
    let e = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    if e.kind != "image" {
        return Err("E:not_image".into());
    }
    let orig = history::original_path(&e.path);
    let src = if orig.exists() { orig } else { PathBuf::from(&e.path) };
    let (width, height) = image::image_dimensions(&src).map_err(err)?;
    let annotations = std::fs::read_to_string(history::annotations_path(&e.path))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(serde_json::Value::Null);
    Ok(EditorData { id, src: src.to_string_lossy().into_owned(), width, height, annotations })
}

/// Texte de l'image d'origine avec la place de chaque mot, pour l'outil Sélection de l'éditeur.
#[tauri::command(async)]
fn editor_text(state: St, id: String) -> Result<ocr::Page, String> {
    let e = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    let lang = i18n::resolve(&state.settings.lock().unwrap().language);
    let orig = history::original_path(&e.path);
    let src = if orig.exists() { orig } else { PathBuf::from(&e.path) };
    ocr::read(&image::open(&src).map_err(err)?.to_rgba8(), lang)
}

#[tauri::command]
fn copy_text(text: String) -> Result<(), String> {
    clip::set_text(&text)
}

/// Enregistre l'image annotée (PNG en base64 produit par l'éditeur) à la place de la capture.
/// L'original et les annotations sont gardés à côté pour pouvoir les modifier plus tard.
/// `export` (bouton Enregistrer) : met aussi l'image dans le dossier d'enregistrement, et dans le presse-papier si la
/// copie automatique est activée. Sinon (Ctrl+C) : presse-papier seulement.
#[tauri::command]
fn editor_save(app: AppHandle, state: St, id: String, png: String, annotations: serde_json::Value, export: bool) -> Result<Saved, String> {
    let e = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    let s = state.settings.lock().unwrap().clone();
    let orig = history::original_path(&e.path);
    if !orig.exists() {
        let img = image::open(&e.path).map_err(err)?.to_rgba8();
        img.save_with_format(&orig, image::ImageFormat::Png).map_err(err)?;
    }
    let b64 = png.split(',').next_back().unwrap_or("");
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(err)?;
    let img = image::load_from_memory(&bytes).map_err(err)?.to_rgba8();
    write_image(&img, Path::new(&e.path), &s)?;
    let _ = std::fs::write(history::annotations_path(&e.path), serde_json::to_string(&annotations).unwrap_or_default());
    {
        let mut h = state.history.lock().unwrap();
        if let Some(x) = h.get_mut(&id) {
            x.width = img.width();
            x.height = img.height();
            x.bytes = std::fs::metadata(&e.path).map(|m| m.len()).unwrap_or(0);
            x.edited = true;
        }
        h.save();
    }
    let _ = app.emit("history-changed", ());
    let mut saved = Saved { dir: None, copied: !export || s.copy_to_clipboard };
    if export {
        let dir = save_dir(&app, &s);
        std::fs::create_dir_all(&dir).map_err(|_| "E:save_dir")?;
        std::fs::copy(&e.path, history::saved_path(&e.path, &dir)).map_err(|_| "E:save_dir")?;
        saved.dir = Some(dir.to_string_lossy().into_owned());
    }
    if saved.copied {
        clip::set_image(&img)?;
    }
    Ok(saved)
}

#[derive(Serialize)]
struct Saved {
    /// Dossier où l'image a été mise.
    dir: Option<String>,
    copied: bool,
}

/// « Enregistrer sous » de l'éditeur : écrit l'image annotée ailleurs, sans toucher à la capture.
#[tauri::command]
fn editor_export(state: St, png: String, dest: String) -> Result<(), String> {
    let s = state.settings.lock().unwrap().clone();
    let b64 = png.split(',').next_back().unwrap_or("");
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).map_err(err)?;
    let img = image::load_from_memory(&bytes).map_err(err)?.to_rgba8();
    write_image(&img, Path::new(&dest), &s)
}

// ---------- Commandes : styles ----------

#[tauri::command]
fn list_styles(state: St) -> Vec<Style> {
    state.styles.lock().unwrap().iter().filter(|s| !s.deleted).cloned().collect()
}

#[tauri::command]
fn save_style(app: AppHandle, state: St, mut style: Style) -> Style {
    let now = history::now_ms();
    if style.id.is_empty() {
        style.id = uuid::Uuid::new_v4().to_string();
        style.created_at = now;
    }
    style.updated_at = now;
    let mut list = state.styles.lock().unwrap();
    match list.iter_mut().find(|s| s.id == style.id) {
        Some(s) => *s = style.clone(),
        None => list.push(style.clone()),
    }
    save_styles(&state.dir, &list);
    let _ = app.emit("styles-changed", ());
    style
}

#[tauri::command]
fn delete_style(app: AppHandle, state: St, id: String) {
    let mut list = state.styles.lock().unwrap();
    if let Some(s) = list.iter_mut().find(|s| s.id == id) {
        // Suppression « douce » : elle doit aussi atteindre les autres PC.
        s.deleted = true;
        s.updated_at = history::now_ms();
    }
    save_styles(&state.dir, &list);
    let _ = app.emit("styles-changed", ());
}

/// Polices installées, pour l'outil texte.
#[tauri::command(async)]
fn list_fonts() -> Vec<String> {
    fonts::list()
}

// ---------- Commandes : réglages ----------

#[derive(Serialize)]
struct SettingsView {
    settings: Settings,
    /// Langue réellement utilisée (fr ou en).
    lang: String,
    default_capture_dir: String,
    default_save_dir: String,
    failed_shortcuts: Vec<String>,
}

#[tauri::command]
fn get_settings(app: AppHandle, state: St) -> SettingsView {
    let s = state.settings.lock().unwrap().clone();
    let lang = i18n::resolve(&s.language).to_string();
    let failed = failed_shortcuts(&s, &state);
    SettingsView {
        settings: s,
        lang,
        default_capture_dir: default_capture_dir(&app).to_string_lossy().into_owned(),
        default_save_dir: default_save_dir(&app).to_string_lossy().into_owned(),
        failed_shortcuts: failed,
    }
}

fn failed_shortcuts(_s: &Settings, state: &AppState) -> Vec<String> {
    state.failed_shortcuts.lock().unwrap().clone()
}

#[tauri::command]
fn set_settings(app: AppHandle, state: St, settings: Settings) -> Result<Vec<String>, String> {
    let old = state.settings.lock().unwrap().clone();
    let mut new = settings;
    // Ces valeurs ne se modifient pas depuis le formulaire.
    new.device_id = old.device_id.clone();
    new.settings_updated_at = history::now_ms();
    let new = new.sanitize();
    if new.autostart != old.autostart {
        let al = app.autolaunch();
        let _ = if new.autostart { al.enable() } else { al.disable() };
    }
    *state.settings.lock().unwrap() = new.clone();
    new.save(&state.dir.join("settings.json")).map_err(err)?;
    after_settings_change(&app, &old);
    let _ = app.emit("settings-changed", ());
    Ok(failed_shortcuts(&new, &state))
}

#[tauri::command]
fn set_editing_shortcut(app: AppHandle, state: St, on: bool) {
    state.editing_shortcut.store(on, Ordering::Relaxed);
    // Windows avale les touches d'un raccourci enregistré : on les libère pendant la saisie,
    // pour pouvoir taper aussi un raccourci déjà utilisé par QuickSnag.
    if on {
        state.hotkeys.set(vec![]);
    } else {
        register_shortcuts(&app);
    }
}

/// Nom d'une touche (code virtuel Windows) selon la disposition du clavier en cours.
#[tauri::command]
fn shortcut_key_label(vk: u32) -> Option<String> {
    hotkey::key_label(vk)
}

#[tauri::command]
fn sync_status(state: St) -> sync::Status {
    let s = state.settings.lock().unwrap();
    let mut st = state.sync.lock().unwrap().clone();
    st.enabled = s.sync_enabled;
    st.dir = if s.sync_dir.is_empty() { String::new() } else { sync::root_of(&s.sync_dir).to_string_lossy().into_owned() };
    st
}

#[tauri::command]
fn sync_now(app: AppHandle, state: St) -> Result<(), String> {
    let st = state.inner().clone();
    sync::run_once(&app, &st)
}

#[tauri::command]
fn sync_suggest() -> Vec<sync::DirSuggestion> {
    sync::suggest_dirs()
}

#[tauri::command]
fn show_window(app: AppHandle, tab: String) {
    show_main(&app, &tab);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn restart_app(app: AppHandle) {
    app.restart();
}

/// Mise à jour trouvée (ou plus de mise à jour si version est vide) : entrée dans le menu de la
/// zone de notification, infobulle et point orange sur l'icône.
#[tauri::command]
fn set_update_available(app: AppHandle, state: tauri::State<Arc<AppState>>, version: String) {
    *state.update_version.lock().unwrap() = version.clone();
    build_tray_menu(&app);
    if let Some(tray) = app.tray_by_id("main") {
        let tip = if version.is_empty() { "QuickSnag".to_string() } else { format!("QuickSnag · v{version}") };
        let _ = tray.set_tooltip(Some(tip));
        if let Some(base) = app.default_window_icon() {
            let _ = tray.set_icon(Some(if version.is_empty() { base.clone().to_owned() } else { badged_icon(base) }));
        }
    }
}

/// Dessine un point orange (avec un liseré clair) dans le coin bas droit de l'icône.
fn badged_icon(base: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    let (w, h) = (base.width(), base.height());
    let mut px = base.rgba().to_vec();
    let size = w.min(h) as f32;
    let r = size * 0.27;
    let (cx, cy) = (w as f32 - r - size * 0.02, h as f32 - r - size * 0.02);
    for y in 0..h {
        for x in 0..w {
            let d = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            // Anneau blanc puis disque orange, avec un bord adouci d'un pixel.
            let ring = (r + 0.5 - d).clamp(0.0, 1.0);
            if ring <= 0.0 {
                continue;
            }
            let dot = (r - size * 0.07 + 0.5 - d).clamp(0.0, 1.0);
            let i = ((y * w + x) * 4) as usize;
            let mix = |a: u8, b: u8, t: f32| (a as f32 * (1.0 - t) + b as f32 * t) as u8;
            for (k, c) in [255u8, 255, 255].iter().enumerate() {
                px[i + k] = mix(px[i + k], mix(*c, [245u8, 124, 0][k], dot), ring);
            }
            px[i + 3] = mix(px[i + 3], 255, ring);
        }
    }
    tauri::image::Image::new_owned(px, w, h)
}

// ---------- Zone de notification ----------

fn build_tray_menu(app: &AppHandle) {
    let state = app.state::<Arc<AppState>>();
    let lang = i18n::resolve(&state.settings.lock().unwrap().language);
    let t = i18n::tray(lang);
    let update = state.update_version.lock().unwrap().clone();
    let menu = (|| -> tauri::Result<Menu<tauri::Wry>> {
        let sep = PredefinedMenuItem::separator(app)?;
        let sep2 = PredefinedMenuItem::separator(app)?;
        let menu = Menu::with_items(
            app,
            &[
                &MenuItem::with_id(app, "capture", t.capture, true, None::<&str>)?,
                &MenuItem::with_id(app, "image", t.image, true, None::<&str>)?,
                &MenuItem::with_id(app, "gif", t.gif, true, None::<&str>)?,
                &MenuItem::with_id(app, "video", t.video, true, None::<&str>)?,
                &MenuItem::with_id(app, "scroll", t.scroll, true, None::<&str>)?,
                &MenuItem::with_id(app, "text", t.text, true, None::<&str>)?,
                &MenuItem::with_id(app, "pin", t.pin, true, None::<&str>)?,
                &sep,
                &MenuItem::with_id(app, "history", t.history, true, None::<&str>)?,
                &MenuItem::with_id(app, "settings", t.settings, true, None::<&str>)?,
                &sep2,
                &MenuItem::with_id(app, "quit", t.quit, true, None::<&str>)?,
            ],
        )?;
        if !update.is_empty() {
            menu.insert(&PredefinedMenuItem::separator(app)?, 0)?;
            menu.insert(&MenuItem::with_id(app, "update", t.update.replace("{v}", &update), true, None::<&str>)?, 0)?;
        }
        Ok(menu)
    })();
    if let (Ok(menu), Some(tray)) = (menu, app.tray_by_id("main")) {
        let _ = tray.set_menu(Some(menu));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Relancé pendant son propre démarrage : l'installateur le fait deux fois à la fin d'une mise à jour.
    // L'état n'existe pas encore, la fenêtre sera montrée à la fin du démarrage.
    static SHOW_WHEN_READY: AtomicBool = AtomicBool::new(false);
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if app.try_state::<Arc<AppState>>().is_some() {
                show_main(app, "history");
            } else {
                SHOW_WHEN_READY.store(true, Ordering::Relaxed);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--background"])))
        // L'écran figé est servi à la page de sélection sans compression (BMP) : affichage immédiat.
        // /capture/<id> : image d'origine d'une capture, pour l'éditeur (avec l'en-tête CORS qui
        // permet d'exporter le canevas). /final/<id> : la même capture avec ses annotations.
        .register_uri_scheme_protocol("snap", |ctx, req| {
            let state = ctx.app_handle().state::<Arc<AppState>>();
            let path = req.uri().path().to_string();
            let (body, mime) = if let Some(id) = path.strip_prefix("/capture/") {
                let e = state.history.lock().unwrap().get(id).cloned();
                match e {
                    Some(e) => {
                        let orig = history::original_path(&e.path);
                        let p = if orig.exists() { orig } else { PathBuf::from(&e.path) };
                        let jpg = p.extension().is_some_and(|x| x.eq_ignore_ascii_case("jpg"));
                        (std::fs::read(&p).unwrap_or_default(), if jpg { "image/jpeg" } else { "image/png" })
                    }
                    None => (vec![], "image/png"),
                }
            } else if let Some(id) = path.strip_prefix("/final/") {
                // Capture telle qu'enregistrée : ses zones masquées le restent quand on l'insère dans une autre.
                let e = state.history.lock().unwrap().get(id).cloned();
                let path = e.filter(|e| e.kind == "image").map(|e| e.path).unwrap_or_default();
                let jpg = Path::new(&path).extension().is_some_and(|x| x.eq_ignore_ascii_case("jpg"));
                (std::fs::read(&path).unwrap_or_default(), if jpg { "image/jpeg" } else { "image/png" })
            } else {
                (state.session.lock().unwrap().as_ref().map(|s| s.frame.to_bmp()).unwrap_or_default(), "image/bmp")
            };
            tauri::http::Response::builder()
                .header("Content-Type", mime)
                .header("Cache-Control", "no-store")
                .header("Access-Control-Allow-Origin", "*")
                .body(body)
                .unwrap()
        })
        .setup(|app| {
            // QUICKSNAG_DATA_DIR : données séparées (tests).
            let dir = match std::env::var_os("QUICKSNAG_DATA_DIR") {
                Some(d) => PathBuf::from(d),
                None => app.path().app_data_dir()?,
            };
            std::fs::create_dir_all(&dir)?;
            let settings = Settings::load(&dir.join("settings.json"));
            let _ = settings.save(&dir.join("settings.json"));
            if settings.autostart && !app.autolaunch().is_enabled().unwrap_or(false) {
                let _ = app.autolaunch().enable();
            }
            let history = History::load(dir.join("history.json"));
            let styles = load_styles(&dir);
            let state = Arc::new(AppState {
                dir: dir.clone(),
                settings: Mutex::new(settings),
                styles: Mutex::new(styles),
                history: Mutex::new(history),
                sync: Mutex::new(sync::Status::default()),
                session: Mutex::new(None),
                recording: Mutex::new(None),
                setup: Mutex::new(None),
                uia: Mutex::new(capture::uia::start()),
                hotkeys: {
                    let app = app.handle().clone();
                    hotkey::Hotkeys::start(move |mode| {
                        let state = app.state::<Arc<AppState>>();
                        if state.editing_shortcut.load(Ordering::Relaxed) {
                            return;
                        }
                        let app = app.clone();
                        std::thread::spawn(move || begin_capture(&app, &mode));
                    })
                },
                failed_shortcuts: Mutex::new(vec![]),
                editing_shortcut: AtomicBool::new(false),
                busy: AtomicBool::new(false),
                history_place: AtomicU8::new(PLACE_USER),
                editor_geom: Mutex::new(load_editor_geom(&dir)),
                update_version: Mutex::new(String::new()),
            });
            app.manage(state.clone());
            register_shortcuts(app.handle());
            build_helper_windows(app.handle())?;
            sync::start_loop(app.handle().clone(), state.clone());

            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("QuickSnag")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let app = app.clone();
                    match event.id.as_ref() {
                        "capture" => {
                            std::thread::spawn(move || begin_capture(&app, "default"));
                        }
                        m @ ("image" | "gif" | "video" | "scroll" | "text" | "pin") => {
                            let m = m.to_string();
                            std::thread::spawn(move || begin_capture(&app, &m));
                        }
                        "history" => show_main(&app, "history"),
                        "settings" => show_main(&app, "settings"),
                        "update" => show_main(&app, "update"),
                        "quit" => app.exit(0),
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main(tray.app_handle(), "history");
                    }
                })
                .build(app)?;
            build_tray_menu(app.handle());

            if let Some(w) = app.get_webview_window("main") {
                let win = w.clone();
                w.on_window_event(move |e| {
                    if let WindowEvent::CloseRequested { api, .. } = e {
                        api.prevent_close();
                        let _ = win.hide();
                    }
                });
            }
            // Premier lancement (ou lancement manuel) : on montre la fenêtre ; au démarrage de Windows, non.
            if !std::env::args().any(|a| a == "--background") || SHOW_WHEN_READY.load(Ordering::Relaxed) {
                show_main(app.handle(), "history");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            hit_test, output_size, finish_selection, rec_control, rec_status, start_capture,
            prepare::rec_frame_drag, prepare::rec_setup_size, prepare::rec_setup_cancel, prepare::rec_setup_start, prepare::rec_set_sound, prepare::rec_set_mic, prepare::rec_set_clicks, prepare::audio_mics,
            list_history, delete_capture, clear_history, copy_capture, copy_capture_text, pin::pin_capture, pin::pin_menu, trim::trim_video, open_capture, reveal_capture, open_capture_dir,
            export_capture, edit_capture, editor_load, editor_text, copy_text, editor_save,
            editor_export, list_styles, save_style, delete_style, list_fonts,
            get_settings, set_settings, set_editing_shortcut, sync_status, sync_now, sync_suggest, show_window, quit_app,
            restart_app, set_update_available, shortcut_key_label
        ])
        .run(tauri::generate_context!())
        .expect("error while running QuickSnag");
}
