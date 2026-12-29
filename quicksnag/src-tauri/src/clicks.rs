//! Clics pendant un enregistrement : cercle à l'endroit du clic et zoom qui suit l'action.
//!
//! Les clics sont relevés par un fil à part (un clic peut être plus court qu'une image), puis
//! `Director` décide pour chaque image du cadrage et des cercles, et `render` les dessine.

use crate::capture::{Frame, Rect};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetCursorPos, WindowFromPoint, GA_ROOT};

/// Agrandissement au moment d'un clic, selon la force choisie (1 à 3).
pub fn zoom_of(level: u32) -> f64 {
    [1.12, 1.25, 1.5][level.clamp(1, 3) as usize - 1]
}

/// Le zoom se relâche après ce temps sans clic.
const HOLD: Duration = Duration::from_millis(2500);
/// Vivacité de l'agrandissement, et de la caméra qui suit la souris (plus grand = plus rapide).
const ZOOM_SPEED: f64 = 10.0;
const MOVE_SPEED: f64 = 16.0;
/// Distance entre la souris et le centre de l'image à partir de laquelle la caméra suit
/// (1 = la souris touche le bord).
const REACH: f64 = 0.5;
/// Durée du cercle d'un clic.
const RING: Duration = Duration::from_millis(550);
const COLOR: [f64; 3] = [255.0, 179.0, 0.0];

#[derive(Clone, Copy, PartialEq)]
enum Style {
    /// Disque translucide bordé d'un trait.
    Disc,
    /// Anneau fin, sans fond.
    Ring,
    /// Lueur sans bord net.
    Glow,
}

/// Aspect d'un clic.
#[derive(Clone, Copy)]
pub struct Mark {
    style: Style,
    /// Rayon final, en pixels à 100 %.
    radius: f64,
    /// Opacité, de 0 à 1.
    strength: f64,
}

impl Mark {
    /// `level` : 1 discret, 2 normal, 3 large.
    pub fn new(style: &str, level: u32) -> Mark {
        let style = match style {
            "ring" => Style::Ring,
            "glow" => Style::Glow,
            _ => Style::Disc,
        };
        let (radius, strength) = [(20.0, 0.6), (30.0, 1.0), (48.0, 1.0)][level.clamp(1, 3) as usize - 1];
        // Une lueur paraît plus petite que son rayon.
        Mark { style, radius: if style == Style::Glow { radius * 1.35 } else { radius }, strength }
    }
}

#[derive(Clone, Copy)]
pub struct Options {
    /// Cercle à chaque clic.
    pub mark: Option<Mark>,
    /// Agrandissement au moment d'un clic.
    pub zoom: Option<f64>,
    /// Échelle d'affichage de l'écran (1.5 pour 150 %).
    pub scale: f64,
    /// Fenêtre dont les clics ne comptent pas : la barre d'enregistrement.
    pub ignore: isize,
}

// ---------- Relevé des clics ----------

#[derive(Default)]
struct Seen {
    clicks: Mutex<Vec<(i32, i32)>>,
    held: AtomicBool,
    stop: AtomicBool,
}

pub struct Watcher(Arc<Seen>);

impl Watcher {
    pub fn start(ignore: isize) -> Watcher {
        let seen = Arc::new(Seen::default());
        let s = seen.clone();
        std::thread::spawn(move || {
            let keys = [VK_LBUTTON.0 as i32, VK_RBUTTON.0 as i32];
            let state = |k: i32| unsafe { GetAsyncKeyState(k) } as u16;
            // Oublie les clics d'avant l'enregistrement.
            let mut was = keys.map(|k| state(k) & 0x8000 != 0);
            while !s.stop.load(Ordering::Relaxed) {
                let mut held = false;
                for (i, k) in keys.iter().enumerate() {
                    let v = state(*k);
                    let down = v & 0x8000 != 0;
                    // Bit faible : appuyé puis relâché entre deux relevés.
                    if !was[i] && (down || v & 1 != 0) {
                        let p = cursor();
                        if !over(p, ignore) {
                            s.clicks.lock().unwrap().push((p.x, p.y));
                        }
                    }
                    was[i] = down;
                    held |= down;
                }
                s.held.store(held, Ordering::Relaxed);
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        Watcher(seen)
    }

    /// Clics depuis le dernier appel.
    pub fn take(&self) -> Vec<(i32, i32)> {
        std::mem::take(&mut *self.0.clicks.lock().unwrap())
    }

    pub fn held(&self) -> bool {
        self.0.held.load(Ordering::Relaxed)
    }
}

impl Drop for Watcher {
    fn drop(&mut self) {
        self.0.stop.store(true, Ordering::Relaxed);
    }
}

pub fn cursor() -> POINT {
    let mut p = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut p);
    }
    p
}

fn over(p: POINT, hwnd: isize) -> bool {
    unsafe { GetAncestor(WindowFromPoint(p), GA_ROOT).0 as isize == hwnd }
}

// ---------- Mise en scène ----------

/// Ce qu'il faut appliquer à une image. Positions entre 0 et 1 dans la zone filmée.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Fx {
    /// Partie montrée (x, y, côté), ou None pour toute la zone.
    pub view: Option<(f64, f64, f64)>,
    /// Cercles : centre et avancement de 0 à 1.
    rings: Vec<(f64, f64, f64)>,
}

/// Valeur qui rejoint sa cible en douceur, sans la dépasser (ressort à amortissement critique).
#[derive(Clone, Copy)]
struct Spring {
    x: f64,
    v: f64,
}

impl Spring {
    fn step(&mut self, target: f64, speed: f64, dt: f64) {
        let e = self.x - target;
        let t = (self.v + speed * e) * dt;
        let k = (-speed * dt).exp();
        self.x = target + (e + t) * k;
        self.v = (self.v - speed * t) * k;
    }
}

pub struct Director {
    opts: Options,
    src: Rect,
    zoom: Spring,
    x: Spring,
    y: Spring,
    /// Point visé pendant un zoom.
    target: Option<(f64, f64)>,
    active: Duration,
    /// Bouton encore enfoncé depuis un clic fait dans la zone (on fait glisser quelque chose).
    dragging: bool,
    last: Duration,
    rings: Vec<(f64, f64, Duration)>,
}

impl Director {
    pub fn new(opts: Options, src: Rect) -> Director {
        let mid = Spring { x: 0.5, v: 0.0 };
        Director {
            opts,
            src,
            zoom: Spring { x: 1.0, v: 0.0 },
            x: mid,
            y: mid,
            target: None,
            active: Duration::ZERO,
            dragging: false,
            last: Duration::ZERO,
            rings: vec![],
        }
    }

    /// Image prise à l'instant `at`, souris en `mouse` (écran), `held` : bouton enfoncé.
    pub fn step(&mut self, at: Duration, mouse: (i32, i32), held: bool, clicks: &[(i32, i32)]) -> Fx {
        let src = self.src;
        let local = |p: (i32, i32)| {
            src.contains(p.0, p.1).then(|| ((p.0 - src.x) as f64 / src.w as f64, (p.1 - src.y) as f64 / src.h as f64))
        };
        self.dragging &= held;
        for p in clicks.iter().filter_map(|c| local(*c)) {
            if self.opts.mark.is_some() {
                self.rings.push((p.0, p.1, at));
            }
            if self.opts.zoom.is_some() {
                self.target = Some(p);
                self.active = at;
                self.dragging = held;
            }
        }
        self.rings.retain(|r| at.saturating_sub(r.2) < RING);
        let dt = at.saturating_sub(self.last).as_secs_f64();
        self.last = at;
        Fx {
            view: self.camera(at, dt, local(mouse)),
            rings: self.rings.iter().map(|r| (r.0, r.1, at.saturating_sub(r.2).as_secs_f64() / RING.as_secs_f64())).collect(),
        }
    }

    fn camera(&mut self, at: Duration, dt: f64, mouse: Option<(f64, f64)>) -> Option<(f64, f64, f64)> {
        let zoom = self.opts.zoom?;
        if let Some(t) = self.target.as_mut() {
            if self.dragging {
                self.active = at;
            }
            // La souris s'éloigne du centre de l'image : la caméra la suit.
            if let Some(m) = mouse {
                let reach = 0.5 / zoom * REACH;
                t.0 = t.0.clamp(m.0 - reach, m.0 + reach);
                t.1 = t.1.clamp(m.1 - reach, m.1 + reach);
            }
            if at.saturating_sub(self.active) > HOLD {
                self.target = None;
            }
        }
        let half = 0.5 / zoom;
        let (z, x, y) = match self.target {
            Some((x, y)) => (zoom, x.clamp(half, 1.0 - half), y.clamp(half, 1.0 - half)),
            None => (1.0, 0.5, 0.5),
        };
        self.zoom.step(z, ZOOM_SPEED, dt);
        self.x.step(x, MOVE_SPEED, dt);
        self.y.step(y, MOVE_SPEED, dt);
        if self.target.is_none() && self.zoom.x < 1.002 {
            self.zoom = Spring { x: 1.0, v: 0.0 };
            return None;
        }
        let side = 1.0 / self.zoom.x.max(1.0);
        let start = |c: f64| (c - side / 2.0).clamp(0.0, 1.0 - side);
        Some((start(self.x.x), start(self.y.x), side))
    }
}

// ---------- Dessin ----------

/// Recadre puis dessine les cercles. `f` peut être plus grande que le résultat : le zoom y gagne en netteté.
pub fn render(f: Frame, fx: &Fx, out_w: u32, out_h: u32, src: Rect, o: Options) -> Frame {
    let (vx, vy, side) = fx.view.unwrap_or((0.0, 0.0, 1.0));
    let mut out = if fx.view.is_none() && (f.w, f.h) == (out_w, out_h) { f } else { resample(&f, (vx, vy, side), out_w, out_h) };
    let k = out_w as f64 / src.w as f64 / side;
    if let Some(m) = o.mark {
        for &(x, y, t) in &fx.rings {
            let c = ((x - vx) / side * out_w as f64, (y - vy) / side * out_h as f64);
            ring(&mut out, c, m, m.radius * o.scale * k, t);
        }
    }
    out
}

/// Marque d'un clic : elle s'agrandit et s'efface.
fn ring(f: &mut Frame, (cx, cy): (f64, f64), m: Mark, radius: f64, t: f64) {
    let ease = 1.0 - (1.0 - t).powi(3);
    let r = radius * (0.35 + 0.65 * ease);
    let fade = (1.0 - t * t) * m.strength;
    let line = (radius * 0.13).max(1.5);
    let range = |c: f64, max: u32| ((c - r - 1.0).floor().clamp(0.0, max as f64) as u32, (c + r + 2.0).ceil().clamp(0.0, max as f64) as u32);
    let (x0, x1) = range(cx, f.w);
    let (y0, y1) = range(cy, f.h);
    for y in y0..y1 {
        for x in x0..x1 {
            let d = ((x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2)).sqrt();
            let inside = (r + 0.5 - d).clamp(0.0, 1.0);
            let edge = (d - (r - line) + 0.5).clamp(0.0, 1.0);
            let shape = match m.style {
                Style::Disc => 0.28 + 0.62 * edge,
                Style::Ring => 0.95 * edge,
                Style::Glow => 0.85 * (1.0 - (d / r).min(1.0).powi(2)).powi(2),
            };
            let a = inside * shape * fade;
            if a <= 0.0 {
                continue;
            }
            let i = ((y * f.w + x) * 4) as usize;
            for (j, c) in [COLOR[2], COLOR[1], COLOR[0]].iter().enumerate() {
                f.bgra[i + j] = (f.bgra[i + j] as f64 * (1.0 - a) + c * a) as u8;
            }
        }
    }
}

/// Agrandit la partie `view` de l'image (interpolation bilinéaire, sur plusieurs fils).
fn resample(f: &Frame, (vx, vy, side): (f64, f64, f64), w: u32, h: u32) -> Frame {
    // Pour chaque pixel de sortie : les deux pixels d'origine et le dosage du second (sur 256).
    let axis = |start: f64, src: u32, n: u32| -> Vec<(usize, usize, u32)> {
        let step = side * src as f64 / n as f64;
        (0..n)
            .map(|i| {
                let p = (start * src as f64 + (i as f64 + 0.5) * step - 0.5).clamp(0.0, (src - 1) as f64);
                let a = p as usize;
                (a, (a + 1).min(src as usize - 1), ((p - a as f64) * 256.0) as u32)
            })
            .collect()
    };
    let xs = axis(vx, f.w, w);
    let ys = axis(vy, f.h, h);
    let (line, row) = (f.w as usize * 4, w as usize * 4);
    let mut bgra = vec![255u8; row * h as usize];
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8);
    let part = (h as usize).div_ceil(threads).max(1);
    std::thread::scope(|s| {
        for (out, ys) in bgra.chunks_mut(row * part).zip(ys.chunks(part)) {
            let xs = &xs;
            s.spawn(move || {
                for (o, &(y0, y1, fy)) in out.chunks_exact_mut(row).zip(ys) {
                    let (top, bottom) = (&f.bgra[y0 * line..(y0 + 1) * line], &f.bgra[y1 * line..(y1 + 1) * line]);
                    for (px, &(x0, x1, fx)) in o.chunks_exact_mut(4).zip(xs) {
                        for c in 0..3 {
                            let mix = |r: &[u8]| r[x0 * 4 + c] as u32 * (256 - fx) + r[x1 * 4 + c] as u32 * fx;
                            px[c] = ((mix(top) * (256 - fy) + mix(bottom) * fy) >> 16) as u8;
                        }
                    }
                }
            });
        }
    });
    Frame { w, h, bgra }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SRC: Rect = Rect { x: 100, y: 50, w: 1000, h: 500 };
    const ZOOM: f64 = 1.8;
    const DISC: Mark = Mark { style: Style::Disc, radius: 30.0, strength: 1.0 };
    const ON: Options = Options { mark: Some(DISC), zoom: Some(ZOOM), scale: 1.0, ignore: 0 };

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn zoom_reaches_the_click_then_releases() {
        let mut d = Director::new(ON, SRC);
        assert_eq!(d.step(ms(0), (600, 300), false, &[]), Fx::default());
        d.step(ms(33), (600, 300), false, &[(600, 300)]);
        let mut prev = 1.0;
        for i in 2..60 {
            let (x, y, side) = d.step(ms(i * 33), (600, 300), false, &[]).view.unwrap();
            assert!(side <= prev + 1e-9, "le zoom avance sans à-coup");
            assert!(x >= 0.0 && y >= 0.0 && x + side <= 1.0 + 1e-9 && y + side <= 1.0 + 1e-9);
            prev = side;
        }
        assert!((prev - 1.0 / ZOOM).abs() < 0.01);
        // Plus de clic : retour à l'image entière.
        let end = (60..200).map(|i| d.step(ms(i * 33), (600, 300), false, &[])).last().unwrap();
        assert_eq!(end, Fx::default());
    }

    #[test]
    fn camera_follows_the_mouse_and_stays_inside() {
        let mut d = Director::new(ON, SRC);
        d.step(ms(0), (110, 60), false, &[(110, 60)]);
        let far = (1090, 540);
        let v = (1..60).map(|i| d.step(ms(i * 33), far, false, &[])).last().unwrap().view.unwrap();
        assert!(v.0 + v.2 > 0.98 && v.0 + v.2 <= 1.0 + 1e-9, "{v:?}");
    }

    #[test]
    fn camera_keeps_up_with_a_moving_mouse() {
        // La souris traverse la zone en une seconde : elle ne sort jamais de l'image et n'en touche pas le bord.
        for zoom in [zoom_of(1), zoom_of(2), zoom_of(3)] {
            let mut d = Director::new(Options { zoom: Some(zoom), ..ON }, SRC);
            d.step(ms(0), (200, 300), false, &[(200, 300)]);
            for i in 1..=30 {
                d.step(ms(i * 33), (200, 300), false, &[]);
            }
            for i in 1..=30 {
                let x = 200 + i as i32 * 800 / 30;
                let (vx, _, side) = d.step(ms(990 + i * 33), (x, 300), false, &[]).view.unwrap();
                let at = ((x - SRC.x) as f64 / SRC.w as f64 - vx) / side;
                assert!((0.0..=1.0).contains(&at) && (at < 0.95 || vx + side > 0.97), "zoom {zoom}, image {i} : {at}");
            }
        }
    }

    #[test]
    fn only_a_drag_started_inside_keeps_the_zoom() {
        let mouse = (600, 300);
        let run = |held_after: &dyn Fn(u64) -> bool| {
            let mut d = Director::new(ON, SRC);
            d.step(ms(0), mouse, true, &[mouse]);
            (1..200).map(|i| d.step(ms(i * 33), mouse, held_after(i), &[])).last().unwrap()
        };
        // Glisser depuis le clic : le zoom tient.
        assert!(run(&|_| true).view.is_some());
        // Bouton relâché, puis enfoncé ailleurs (aucun clic dans la zone) : il se relâche.
        assert_eq!(run(&|i| i > 5), Fx::default());
    }

    #[test]
    fn styles_and_levels_differ() {
        let r = Rect { x: 0, y: 0, w: 200, h: 200 };
        let draw = |style: &str, level: u32| {
            let f = Frame { w: 200, h: 200, bgra: vec![0; 200 * 200 * 4] };
            let o = Options { mark: Some(Mark::new(style, level)), ..ON };
            let out = render(f, &Fx { view: None, rings: vec![(0.5, 0.5, 0.5)] }, 200, 200, r, o);
            let red = |x: usize| out.bgra[(100 * 200 + x) * 4 + 2];
            // Centre, et nombre de pixels colorés.
            (red(100), out.bgra.chunks(4).filter(|p| p[2] > 8).count())
        };
        assert_eq!(draw("ring", 2).0, 0, "l'anneau est vide au centre");
        assert!(draw("glow", 2).0 > draw("disc", 2).0);
        for s in ["disc", "ring", "glow"] {
            assert!(draw(s, 1).1 < draw(s, 2).1 && draw(s, 2).1 < draw(s, 3).1, "{s}");
        }
        assert!(zoom_of(1) < zoom_of(2) && zoom_of(2) < zoom_of(3));
    }

    #[test]
    fn clicks_outside_are_ignored() {
        let mut d = Director::new(ON, SRC);
        assert_eq!(d.step(ms(10), (0, 0), false, &[(5, 5)]), Fx::default());
    }

    #[test]
    fn render_enlarges_the_right_part() {
        // Quart bas droit blanc, le reste noir.
        let (w, h) = (64u32, 64u32);
        let mut bgra = vec![0u8; (w * h * 4) as usize];
        for y in 32..64 {
            for x in 32..64 {
                let i = ((y * w + x) * 4) as usize;
                bgra[i..i + 4].fill(255);
            }
        }
        let f = Frame { w, h, bgra };
        let r = Rect { x: 0, y: 0, w: 64, h: 64 };
        let out = render(f.clone(), &Fx { view: Some((0.5, 0.5, 0.5)), rings: vec![] }, 64, 64, r, ON);
        assert!(out.bgra[((20 * w + 20) * 4) as usize] == 255);
        // Sans effet, l'image passe telle quelle.
        assert_eq!(render(f.clone(), &Fx::default(), 64, 64, r, ON).bgra, f.bgra);
        // Un cercle colore le centre et laisse le coin opposé.
        let out = render(f, &Fx { view: None, rings: vec![(0.25, 0.25, 0.2)] }, 64, 64, r, Options { scale: 0.3, ..ON });
        assert!(out.bgra[((16 * w + 16) * 4 + 2) as usize] > 40);
        assert_eq!(out.bgra[((60 * w + 4) * 4 + 2) as usize], 0);
    }
}
