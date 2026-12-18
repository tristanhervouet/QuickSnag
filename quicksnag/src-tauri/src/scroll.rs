//! Capture avec défilement : fait défiler la zone à la molette, capture chaque étape et
//! recolle les morceaux en trouvant le décalage entre deux images (comparaison des lignes).
//! Les bandeaux fixes (en-tête et pied qui ne bougent pas) ne sont gardés qu'une fois.

use crate::capture::{grab_rect, Frame, Rect};
use std::time::Duration;
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, SetCursorPos};

const MAX_HEIGHT: usize = 40_000;
const MAX_STEPS: usize = 200;

/// Signature de chaque ligne : la luminosité d'un pixel sur 6 (comparaison rapide et tolérante).
fn row_sigs(f: &Frame) -> Vec<Vec<u8>> {
    let row = (f.w * 4) as usize;
    f.bgra
        .chunks_exact(row)
        .map(|r| r.chunks_exact(4).step_by(6).map(|p| ((p[0] as u32 * 29 + p[1] as u32 * 150 + p[2] as u32 * 77) >> 8) as u8).collect())
        .collect()
}

fn row_diff(a: &[u8], b: &[u8]) -> u32 {
    a.iter().zip(b).map(|(x, y)| x.abs_diff(*y) as u32).sum()
}

fn wheel(notches: i32) {
    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { mouseData: (-120 * notches) as u32, dwFlags: MOUSEEVENTF_WHEEL, ..Default::default() },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

fn escape_pressed() -> bool {
    unsafe { (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0 }
}

/// Écart moyen par pixel échantillonné entre les lignes `y` de `new` et `y + d` de `old`, sur [top, bottom - d).
/// Les 20 % de lignes les plus différentes sont ignorées : ombre sous un en-tête fixe, en-tête qui change
/// d'apparence, animation… ne doivent pas faire rejeter le bon décalage.
fn shift_score(old: &[Vec<u8>], new: &[Vec<u8>], top: usize, bottom: usize, d: usize, buf: &mut Vec<u32>) -> f64 {
    buf.clear();
    buf.extend((top..bottom.saturating_sub(d)).step_by(2).map(|y| row_diff(&new[y], &old[y + d])));
    if buf.is_empty() {
        return f64::MAX;
    }
    let keep = (buf.len() * 4 / 5).max(1);
    if keep < buf.len() {
        buf.select_nth_unstable(keep - 1);
    }
    let cols = old.first().map(|r| r.len()).unwrap_or(0).max(1) as f64;
    buf[..keep].iter().map(|&v| v as u64).sum::<u64>() as f64 / keep as f64 / cols
}

/// Décalage vertical `d` tel que la ligne `y` de `new` ressemble le plus à la ligne `y + d` de `old`,
/// dans la zone [top, bottom). Renvoie (d, écart moyen par pixel échantillonné, de 0 à 255).
fn find_shift(old: &[Vec<u8>], new: &[Vec<u8>], top: usize, bottom: usize) -> Option<(usize, f64)> {
    let span = bottom.saturating_sub(top);
    if span < 16 {
        return None;
    }
    let mut buf = Vec::with_capacity(span / 2 + 1);
    let mut best: Option<(usize, f64)> = None;
    // Au moins 15 % de recouvrement entre deux images.
    for d in 1..(span * 85 / 100) {
        let mean = shift_score(old, new, top, bottom, d, &mut buf);
        if best.is_none_or(|(_, b)| mean < b) {
            best = Some((d, mean));
        }
    }
    best
}

/// Capture `r` en faisant défiler son contenu jusqu'en bas (ou jusqu'à Échap).
pub fn capture(r: Rect) -> Option<Frame> {
    let mut saved = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut saved);
        let _ = SetCursorPos(r.x + r.w / 2, r.y + r.h / 2);
    }
    std::thread::sleep(Duration::from_millis(120));
    let first = grab_rect(r, false)?;
    let w = first.w as usize;
    let h = first.h as usize;
    let row = w * 4;
    let mut out: Vec<u8> = first.bgra.clone();
    let mut prev = first;
    let mut prev_h = row_sigs(&prev);
    // Un seul cran au départ : certaines pages défilent de presque un écran par cran.
    let mut notches = 1;
    let mut footer: Option<Vec<u8>> = None;
    let mut footer_rows = 0usize;

    for _ in 0..MAX_STEPS {
        if escape_pressed() || out.len() / row >= MAX_HEIGHT {
            break;
        }
        wheel(notches);
        std::thread::sleep(Duration::from_millis(260));
        let Some(mut cur) = grab_rect(r, false) else { break };
        let mut cur_h = row_sigs(&cur);
        if cur_h == prev_h {
            // Rien n'a bougé : l'application est peut-être juste lente à défiler. On revérifie.
            std::thread::sleep(Duration::from_millis(400));
            let Some(again) = grab_rect(r, false) else { break };
            cur_h = row_sigs(&again);
            cur = again;
            if cur_h == prev_h {
                // Toujours rien : bas de la page atteint.
                break;
            }
        }
        // Bandeaux fixes : lignes identiques à la même place en haut et en bas.
        let top = (0..h).take_while(|&y| cur_h[y] == prev_h[y]).count();
        let bottom_fixed = (0..h).rev().take_while(|&y| cur_h[y] == prev_h[y]).count();
        let bottom = h - bottom_fixed;
        let found = find_shift(&prev_h, &cur_h, top, bottom);
        let Some((d, score)) = found else {
            break;
        };
        // Écart de référence sans décalage : le décalage trouvé doit être nettement meilleur.
        let baseline = shift_score(&prev_h, &cur_h, top, bottom, 0, &mut Vec::new());
        if d == 0 || score > 20.0 || score * 2.0 > baseline {
            break;
        }
        // Au premier défilement, on retire le pied fixe de l'image accumulée (remis à la fin).
        if footer.is_none() {
            footer_rows = bottom_fixed;
            let keep = out.len() - footer_rows * row;
            footer = Some(out[keep..].to_vec());
            out.truncate(keep);
        }
        // Les `d` nouvelles lignes sont juste au-dessus du pied fixe de la nouvelle image.
        let start = bottom.saturating_sub(d).max(top);
        out.extend_from_slice(&cur.bgra[start * row..bottom * row]);
        // Ajuste la vitesse pour défiler d'environ 60 % de la hauteur visible à chaque pas.
        let span = (bottom - top) as f64;
        let per_notch = d as f64 / notches as f64;
        if per_notch > 0.0 {
            notches = ((span * 0.6) / per_notch).floor().clamp(1.0, 15.0) as i32;
        }
        prev = cur;
        prev_h = cur_h;
    }
    if let Some(f) = footer {
        // Le pied de la dernière image (identique au premier).
        let _ = footer_rows;
        out.extend_from_slice(&f);
    }
    let _ = prev;
    unsafe {
        let _ = SetCursorPos(saved.x, saved.y);
    }
    let total_h = out.len() / row;
    Some(Frame { w: w as u32, h: total_h as u32, bgra: out })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shift_is_found() {
        // Lignes toutes différentes ; défilement de 30 lignes avec un léger bruit, en-tête fixe de 5 lignes.
        let line = |v: usize| -> Vec<u8> { (0..20).map(|i| ((v * 2654435761 + i * 40503) >> 7 & 0xff) as u8).collect() };
        let old: Vec<Vec<u8>> = (0..100).map(line).collect();
        let mut new: Vec<Vec<u8>> = (30..130).map(|v| line(v).iter().map(|x| x.saturating_add(1)).collect()).collect();
        for y in 0..5 {
            new[y] = old[y].clone();
        }
        let (d, score) = find_shift(&old, &new, 5, 100).unwrap();
        assert_eq!(d, 30);
        assert!(score < 2.0);
    }
}
