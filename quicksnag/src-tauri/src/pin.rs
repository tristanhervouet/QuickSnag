//! Captures épinglées : petites fenêtres au-dessus des autres, à déplacer et redimensionner.

use super::*;
use tauri::menu::CheckMenuItem;
use tauri::WebviewWindow;

/// Ouvre la capture `id` au-dessus des autres fenêtres. `at` : place à l'écran (là où elle a été
/// prise) ; sinon au milieu de l'écran où se trouve la souris, réduite si elle n'y tient pas.
pub fn open(app: &AppHandle, id: &str, at: Option<Rect>) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>();
    let e = state.history.lock().unwrap().get(id).cloned().ok_or("E:not_found")?;
    if e.kind != "image" {
        return Err("E:not_image".into());
    }
    let r = at.unwrap_or_else(|| centered(e.width, e.height, capture::monitor_at_cursor()));
    let label = format!("pin-{}", uuid::Uuid::new_v4());
    let w = WebviewWindowBuilder::new(app, label, WebviewUrl::App(format!("index.html?pin={id}").into()))
        .title("QuickSnag")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        // La page l'affiche une fois l'image chargée.
        .visible(false)
        .focused(false)
        .build()
        .map_err(err)?;
    no_window_animation(&w);
    // Deux fois : Windows peut changer l'échelle de la fenêtre en l'amenant sur un autre écran.
    for _ in 0..2 {
        let _ = w.set_position(PhysicalPosition::new(r.x, r.y));
        let _ = w.set_size(PhysicalSize::new(r.w as u32, r.h as u32));
    }
    let win = w.clone();
    let id = id.to_string();
    w.on_menu_event(move |_, ev| menu_action(&win, &id, ev.id.as_ref()));
    Ok(())
}

fn centered(w: u32, h: u32, mon: Rect) -> Rect {
    let k = (mon.w as f64 * 0.8 / w.max(1) as f64).min(mon.h as f64 * 0.8 / h.max(1) as f64).min(1.0);
    let (w, h) = (((w as f64 * k) as i32).max(1), ((h as f64 * k) as i32).max(1));
    Rect { x: mon.x + (mon.w - w) / 2, y: mon.y + (mon.h - h) / 2, w, h }
}

fn menu_action(w: &WebviewWindow, id: &str, action: &str) {
    let app = w.app_handle();
    let state = app.state::<Arc<AppState>>();
    let res = match action {
        "pin-copy" => copy_capture(state, id.to_string()),
        "pin-text" => {
            let (app, id) = (app.clone(), id.to_string());
            std::thread::spawn(move || {
                let res = text_of(&app, &id);
                toast_text(&app, res);
            });
            Ok(())
        }
        "pin-edit" => {
            let (app, id) = (app.clone(), id.to_string());
            std::thread::spawn(move || open_editor(&app, &id));
            Ok(())
        }
        "pin-close" => w.close().map_err(err),
        "pin-close-all" => {
            for (label, w) in app.webview_windows() {
                if label.starts_with("pin-") {
                    let _ = w.close();
                }
            }
            Ok(())
        }
        // Taille réelle et transparence : gérées par la page.
        _ => w.emit_to(w.label(), "pin-action", action).map_err(err),
    };
    report_error(app, res);
}

fn report_error(app: &AppHandle, res: Result<(), String>) {
    if let Err(e) = res {
        let _ = app.emit_to("recbar", "toast", serde_json::json!({ "kind": "error", "error": e }));
        show_toast(app);
    }
}

#[tauri::command]
pub async fn pin_capture(app: AppHandle, id: String) -> Result<(), String> {
    open(&app, &id, None)
}

/// Menu du clic droit sur une capture épinglée. `opacity` : transparence en cours, en %.
#[tauri::command]
pub async fn pin_menu(app: AppHandle, window: WebviewWindow, opacity: u32) -> Result<(), String> {
    let lang = i18n::resolve(&app.state::<Arc<AppState>>().settings.lock().unwrap().language);
    let t = i18n::pin(lang);
    let build = || -> tauri::Result<Menu<tauri::Wry>> {
        let item = |id: &str, text: &str| MenuItem::with_id(&app, id, text, true, None::<&str>);
        let menu = Menu::with_items(
            &app,
            &[
                &item("pin-copy", t.copy)?,
                &item("pin-text", t.text)?,
                &item("pin-edit", t.edit)?,
                &PredefinedMenuItem::separator(&app)?,
                &item("pin-real", t.real)?,
            ],
        )?;
        for v in [100u32, 75, 50, 25] {
            let label = format!("{} {v} %", t.opacity);
            menu.append(&CheckMenuItem::with_id(&app, format!("pin-opacity-{v}"), label, true, v == opacity, None::<&str>)?)?;
        }
        menu.append(&PredefinedMenuItem::separator(&app)?)?;
        menu.append(&item("pin-close", t.close)?)?;
        menu.append(&item("pin-close-all", t.close_all)?)?;
        Ok(menu)
    };
    let menu = build().map_err(err)?;
    window.popup_menu(&menu).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn centered_fits_the_screen() {
        let mon = Rect { x: 100, y: 0, w: 1000, h: 500 };
        assert_eq!(centered(200, 100, mon), Rect { x: 500, y: 200, w: 200, h: 100 });
        assert_eq!(centered(400, 4000, mon), Rect { x: 580, y: 50, w: 40, h: 400 });
    }
}
