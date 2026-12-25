//! Capture de l'écran (GDI), liste des fenêtres visibles et détection des éléments
//! d'interface sous la souris (UI Automation).
//!
//! Toutes les coordonnées sont en pixels physiques de l'écran virtuel (l'application est
//! « Per Monitor DPI aware v2 », comme toute application Tauri).

use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::BOOL;

/// Image BGRA, rangée de haut en bas, alpha à 255.
#[derive(Clone)]
pub struct Frame {
    pub w: u32,
    pub h: u32,
    pub bgra: Vec<u8>,
}

impl Frame {
    pub fn crop(&self, x: i32, y: i32, w: u32, h: u32) -> Frame {
        let x = x.clamp(0, self.w as i32) as u32;
        let y = y.clamp(0, self.h as i32) as u32;
        let w = w.min(self.w - x).max(1);
        let h = h.min(self.h - y).max(1);
        let mut out = Vec::with_capacity((w * h * 4) as usize);
        for row in y..y + h {
            let start = ((row * self.w + x) * 4) as usize;
            out.extend_from_slice(&self.bgra[start..start + (w * 4) as usize]);
        }
        Frame { w, h, bgra: out }
    }

    pub fn to_rgba(&self) -> image::RgbaImage {
        let mut v = self.bgra.clone();
        for p in v.chunks_exact_mut(4) {
            p.swap(0, 2);
        }
        image::RgbaImage::from_raw(self.w, self.h, v).expect("taille d'image")
    }

    /// Fichier BMP 32 bits (lu tel quel par le WebView, sans compression : très rapide).
    pub fn to_bmp(&self) -> Vec<u8> {
        let data_len = self.bgra.len() as u32;
        let mut out = Vec::with_capacity(54 + data_len as usize);
        out.extend_from_slice(b"BM");
        out.extend_from_slice(&(54 + data_len).to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&54u32.to_le_bytes());
        out.extend_from_slice(&40u32.to_le_bytes());
        out.extend_from_slice(&(self.w as i32).to_le_bytes());
        out.extend_from_slice(&(-(self.h as i32)).to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&32u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&data_len.to_le_bytes());
        out.extend_from_slice(&[0u8; 16]);
        out.extend_from_slice(&self.bgra);
        out
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Rect {
    fn from_win(r: RECT) -> Rect {
        Rect { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }
    }
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.w && y < self.y + self.h
    }
    pub fn intersect(&self, o: &Rect) -> Option<Rect> {
        let l = self.x.max(o.x);
        let t = self.y.max(o.y);
        let r = (self.x + self.w).min(o.x + o.w);
        let b = (self.y + self.h).min(o.y + o.h);
        (r > l && b > t).then(|| Rect { x: l, y: t, w: r - l, h: b - t })
    }
}

/// Écran contenant le point, ou le plus proche.
pub fn monitor_at(x: i32, y: i32) -> Rect {
    monitor_rects(x, y).0
}

/// Le même écran sans la barre des tâches.
pub fn work_area_at(x: i32, y: i32) -> Rect {
    monitor_rects(x, y).1
}

fn monitor_rects(x: i32, y: i32) -> (Rect, Rect) {
    unsafe {
        let m = MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if GetMonitorInfoW(m, &mut info).as_bool() {
            (Rect::from_win(info.rcMonitor), Rect::from_win(info.rcWork))
        } else {
            (virtual_screen(), virtual_screen())
        }
    }
}

pub fn monitor_at_cursor() -> Rect {
    let mut p = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut p);
    }
    monitor_at(p.x, p.y)
}

/// Rectangle de l'écran virtuel (tous les moniteurs).
pub fn virtual_screen() -> Rect {
    unsafe {
        Rect {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            w: GetSystemMetrics(SM_CXVIRTUALSCREEN),
            h: GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    }
}

/// Capteur réutilisable : garde le DC mémoire et le bitmap d'une image à l'autre (enregistrements).
pub struct Grabber {
    screen: HDC,
    mem: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    w: i32,
    h: i32,
}

unsafe impl Send for Grabber {}

impl Grabber {
    /// Prépare un capteur qui produit des images de `w`×`h` pixels.
    pub fn new(w: u32, h: u32) -> Option<Grabber> {
        unsafe {
            let screen = GetDC(None);
            let mem = CreateCompatibleDC(Some(screen));
            let bi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w as i32,
                    biHeight: -(h as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let bmp = CreateDIBSection(Some(mem), &bi, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
            let old = SelectObject(mem, bmp.into());
            SetStretchBltMode(mem, HALFTONE);
            let _ = SetBrushOrgEx(mem, 0, 0, None);
            Some(Grabber { screen, mem, bmp, old, bits: bits as *mut u8, w: w as i32, h: h as i32 })
        }
    }

    /// Copie la zone `src` de l'écran (réduite à la taille du capteur si besoin), avec ou sans curseur.
    pub fn grab(&mut self, src: Rect, cursor: bool) -> Frame {
        unsafe {
            if src.w == self.w && src.h == self.h {
                let _ = BitBlt(self.mem, 0, 0, self.w, self.h, Some(self.screen), src.x, src.y, SRCCOPY | CAPTUREBLT);
            } else {
                let _ = StretchBlt(
                    self.mem, 0, 0, self.w, self.h, Some(self.screen), src.x, src.y, src.w, src.h, SRCCOPY | CAPTUREBLT,
                );
            }
            if cursor {
                let sx = self.w as f64 / src.w as f64;
                let sy = self.h as f64 / src.h as f64;
                draw_cursor(self.mem, src.x, src.y, sx, sy);
            }
            let _ = GdiFlush();
            let len = (self.w * self.h * 4) as usize;
            let mut bgra = std::slice::from_raw_parts(self.bits, len).to_vec();
            for p in bgra.chunks_exact_mut(4) {
                p[3] = 255;
            }
            Frame { w: self.w as u32, h: self.h as u32, bgra }
        }
    }
}

impl Drop for Grabber {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.mem, self.old);
            let _ = DeleteObject(self.bmp.into());
            let _ = DeleteDC(self.mem);
            ReleaseDC(None, self.screen);
        }
    }
}

/// Dessine le curseur de la souris dans `hdc`, dont l'origine correspond au point (`ox`, `oy`) de l'écran.
unsafe fn draw_cursor(hdc: HDC, ox: i32, oy: i32, sx: f64, sy: f64) {
    unsafe {
        let mut ci = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
        if GetCursorInfo(&mut ci).is_err() || ci.flags != CURSOR_SHOWING || ci.hCursor.is_invalid() {
            return;
        }
        let icon = HICON(ci.hCursor.0);
        let mut ii = ICONINFO::default();
        let (mut hx, mut hy) = (0i32, 0i32);
        let mut size = GetSystemMetrics(SM_CXCURSOR);
        if GetIconInfo(icon, &mut ii).is_ok() {
            hx = ii.xHotspot as i32;
            hy = ii.yHotspot as i32;
            // Taille réelle du curseur (les curseurs agrandis par l'accessibilité sont plus grands).
            let mut bm = BITMAP::default();
            let src = if !ii.hbmColor.is_invalid() { ii.hbmColor } else { ii.hbmMask };
            if GetObjectW(src.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _)) > 0 {
                size = bm.bmWidth;
            }
            if !ii.hbmColor.is_invalid() {
                let _ = DeleteObject(ii.hbmColor.into());
            }
            if !ii.hbmMask.is_invalid() {
                let _ = DeleteObject(ii.hbmMask.into());
            }
        }
        let x = ((ci.ptScreenPos.x - hx - ox) as f64 * sx) as i32;
        let y = ((ci.ptScreenPos.y - hy - oy) as f64 * sy) as i32;
        let cw = ((size as f64) * sx).round() as i32;
        let ch = ((size as f64) * sy).round() as i32;
        let _ = DrawIconEx(hdc, x, y, icon, cw, ch, 0, None, DI_NORMAL);
    }
}

/// Capture une zone de l'écran à sa taille réelle.
pub fn grab_rect(r: Rect, cursor: bool) -> Option<Frame> {
    Grabber::new(r.w as u32, r.h as u32).map(|mut g| g.grab(r, cursor))
}

// ---------- Fenêtres ----------

#[derive(Serialize, Clone, Debug)]
pub struct WinInfo {
    #[serde(skip)]
    pub hwnd: isize,
    pub rect: Rect,
}

/// Fenêtres visibles de haut en bas (ordre Z), sans celles de QuickSnag.
pub fn list_windows() -> Vec<WinInfo> {
    struct Ctx {
        pid: u32,
        out: Vec<WinInfo>,
    }
    unsafe extern "system" fn cb(hwnd: HWND, lp: LPARAM) -> BOOL {
        unsafe {
            let ctx = &mut *(lp.0 as *mut Ctx);
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return BOOL(1);
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == ctx.pid {
                return BOOL(1);
            }
            let mut cloaked = 0u32;
            let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut _ as *mut _, 4);
            if cloaked != 0 {
                return BOOL(1);
            }
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if ex & WS_EX_TRANSPARENT.0 != 0 && ex & WS_EX_LAYERED.0 != 0 {
                return BOOL(1);
            }
            let mut r = RECT::default();
            if DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut r as *mut _ as *mut _, 16).is_err() {
                let _ = GetWindowRect(hwnd, &mut r);
            }
            let rect = Rect::from_win(r);
            if rect.w < 8 || rect.h < 8 {
                return BOOL(1);
            }
            ctx.out.push(WinInfo { hwnd: hwnd.0 as isize, rect });
            BOOL(1)
        }
    }
    let mut ctx = Ctx { pid: std::process::id(), out: vec![] };
    unsafe {
        let _ = EnumWindows(Some(cb), LPARAM(&mut ctx as *mut _ as isize));
    }
    ctx.out
}

// ---------- Éléments d'interface (UI Automation) ----------

pub mod uia {
    use super::{Rect, WinInfo};
    use std::sync::mpsc::{channel, Receiver, Sender};
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use std::collections::HashMap;
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, TreeScope_Descendants, UIA_BoundingRectanglePropertyId, UIA_ButtonControlTypeId,
        UIA_ControlTypePropertyId, UIA_HyperlinkControlTypeId, UIA_ImageControlTypeId, UIA_IsScrollPatternAvailablePropertyId, UIA_ListItemControlTypeId,
        UIA_ScrollVerticalViewSizePropertyId, UIA_ScrollVerticallyScrollablePropertyId, UIA_StatusBarControlTypeId, UIA_TextControlTypeId,
    };

    pub struct Request {
        pub x: i32,
        pub y: i32,
        pub windows: Vec<WinInfo>,
        /// Capture défilante : on cherche d'abord la zone qui a un ascenseur vertical sous le point.
        pub scroll: bool,
        pub reply: Sender<Vec<Rect>>,
    }

    /// Zones défilantes déjà trouvées, par fenêtre (la recherche est longue dans un navigateur).
    struct ScrollCache {
        hwnds: Vec<isize>,
        made: Instant,
        areas: HashMap<isize, Vec<Rect>>,
    }

    /// Fil dédié à UI Automation (COM). Renvoie le canal où poser les questions.
    pub fn start() -> Sender<Request> {
        let (tx, rx) = channel::<Request>();
        std::thread::spawn(move || worker(rx));
        tx
    }

    fn worker(rx: Receiver<Request>) {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let auto: Option<IUIAutomation> = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
            let mut cache: Option<ScrollCache> = None;
            while let Ok(mut req) = rx.recv() {
                // Seule la dernière question compte : on saute celles déjà dépassées.
                while let Ok(next) = rx.try_recv() {
                    req = next;
                }
                let scrolled = match (&auto, req.scroll) {
                    (Some(a), true) => scroll_chain(a, &mut cache, &req.windows, req.x, req.y),
                    _ => None,
                };
                let chain = match (&auto, scrolled) {
                    (_, Some(c)) => c,
                    (Some(a), None) => chain_at(a, &req.windows, req.x, req.y),
                    (None, None) => window_only(&req.windows, req.x, req.y),
                };
                let _ = req.reply.send(chain);
            }
        }
    }

    /// Fenêtre puis plus petite zone à ascenseur vertical sous le point (None s'il n'y en a pas).
    unsafe fn scroll_chain(a: &IUIAutomation, cache: &mut Option<ScrollCache>, wins: &[WinInfo], x: i32, y: i32) -> Option<Vec<Rect>> {
        unsafe {
            let win = wins.iter().find(|w| w.rect.contains(x, y))?;
            let hwnds: Vec<isize> = wins.iter().map(|w| w.hwnd).collect();
            let stale = cache.as_ref().is_none_or(|c| c.hwnds != hwnds || c.made.elapsed() > Duration::from_secs(15));
            if stale {
                *cache = Some(ScrollCache { hwnds, made: Instant::now(), areas: HashMap::new() });
            }
            let c = cache.as_mut()?;
            let areas = c.areas.entry(win.hwnd).or_insert_with(|| scroll_areas(a, win).unwrap_or_default());
            let best = areas.iter().filter(|r| r.contains(x, y)).min_by_key(|r| r.w as i64 * r.h as i64)?;
            Some(if *best == win.rect { vec![win.rect] } else { vec![win.rect, *best] })
        }
    }

    /// Toutes les zones de la fenêtre qui défilent verticalement (une seule requête, valeurs en cache).
    unsafe fn scroll_areas(a: &IUIAutomation, win: &WinInfo) -> Option<Vec<Rect>> {
        unsafe {
            let root = a.ElementFromHandle(HWND(win.hwnd as *mut _)).ok()?;
            let cond = a.CreatePropertyCondition(UIA_IsScrollPatternAvailablePropertyId, &VARIANT::from(true)).ok()?;
            let req = a.CreateCacheRequest().ok()?;
            req.AddProperty(UIA_BoundingRectanglePropertyId).ok()?;
            req.AddProperty(UIA_ScrollVerticallyScrollablePropertyId).ok()?;
            req.AddProperty(UIA_ScrollVerticalViewSizePropertyId).ok()?;
            req.AddProperty(UIA_ControlTypePropertyId).ok()?;
            // Chrome signale aussi un « ascenseur » sur des textes et des boutons : seuls les conteneurs comptent.
            let not_container = [UIA_TextControlTypeId, UIA_ButtonControlTypeId, UIA_HyperlinkControlTypeId, UIA_ImageControlTypeId, UIA_StatusBarControlTypeId, UIA_ListItemControlTypeId];
            let found = root.FindAllBuildCache(TreeScope_Descendants, &cond, &req).ok()?;
            let mut out = vec![];
            for i in 0..found.Length().unwrap_or(0).min(2000) {
                let Ok(el) = found.GetElement(i) else { continue };
                let vertical = el.GetCachedPropertyValue(UIA_ScrollVerticallyScrollablePropertyId).ok().and_then(|v| bool::try_from(&v).ok()).unwrap_or(false);
                // Part visible du contenu, en % : 100 ou plus veut dire qu'il n'y a rien à faire défiler.
                let view = el.GetCachedPropertyValue(UIA_ScrollVerticalViewSizePropertyId).ok().and_then(|v| f64::try_from(&v).ok()).unwrap_or(0.0);
                let kind = el.GetCachedPropertyValue(UIA_ControlTypePropertyId).ok().and_then(|v| i32::try_from(&v).ok()).unwrap_or(0);
                if !vertical || view >= 100.0 || not_container.iter().any(|c| c.0 == kind) {
                    continue;
                }
                let Ok(r) = el.CachedBoundingRectangle() else { continue };
                // Rognée à la fenêtre ; on ignore les toutes petites zones.
                if let Some(r) = Rect::from_win(r).intersect(&win.rect) {
                    if r.w >= 80 && r.h >= 80 {
                        out.push(r);
                    }
                }
            }
            Some(out)
        }
    }

    fn window_only(wins: &[WinInfo], x: i32, y: i32) -> Vec<Rect> {
        wins.iter().find(|w| w.rect.contains(x, y)).map(|w| vec![w.rect]).unwrap_or_default()
    }

    /// Rectangles du plus grand (la fenêtre) au plus petit (l'élément le plus profond sous le point).
    unsafe fn chain_at(a: &IUIAutomation, wins: &[WinInfo], x: i32, y: i32) -> Vec<Rect> {
        unsafe {
            let Some(win) = wins.iter().find(|w| w.rect.contains(x, y)) else { return vec![] };
            let mut chain = vec![win.rect];
            let Ok(walker) = a.ControlViewWalker() else { return chain };
            let Ok(mut cur) = a.ElementFromHandle(HWND(win.hwnd as *mut _)) else { return chain };
            let deadline = Instant::now() + Duration::from_millis(250);
            let mut last = win.rect;
            for _ in 0..30 {
                if Instant::now() > deadline {
                    break;
                }
                let mut found: Option<(IUIAutomationElement, Rect)> = None;
                let mut child = walker.GetFirstChildElement(&cur).ok();
                let mut n = 0;
                while let Some(c) = child {
                    n += 1;
                    if n > 400 || Instant::now() > deadline {
                        break;
                    }
                    if let Ok(r) = c.CurrentBoundingRectangle() {
                        let rr = Rect::from_win(r);
                        if rr.w > 2 && rr.h > 2 && rr.contains(x, y) {
                            // Le plus petit des enfants qui contiennent le point.
                            if found.as_ref().is_none_or(|(_, f)| rr.w * rr.h < f.w * f.h) {
                                found = Some((c.clone(), rr));
                            }
                        }
                    }
                    child = walker.GetNextSiblingElement(&c).ok();
                }
                let Some((el, r)) = found else { break };
                // Rognée à la fenêtre (les listes défilantes débordent souvent).
                let r = r.intersect(&win.rect).unwrap_or(r);
                if r != last {
                    chain.push(r);
                    last = r;
                }
                cur = el;
            }
            chain
        }
    }
}
