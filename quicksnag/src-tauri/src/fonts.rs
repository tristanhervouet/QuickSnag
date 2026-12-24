//! Polices installées sur ce PC, proposées par l'outil texte de l'éditeur.

use windows::Win32::Foundation::LPARAM;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DEFAULT_CHARSET, DeleteDC, EnumFontFamiliesExW, LOGFONTW, SYMBOL_CHARSET, TEXTMETRICW,
};

unsafe extern "system" fn collect(lf: *const LOGFONTW, _: *const TEXTMETRICW, _: u32, out: LPARAM) -> i32 {
    // SAFETY : Windows fournit une police valide, et `out` désigne la liste de `list`, vivante pendant l'appel.
    let (lf, out) = unsafe { (&*lf, &mut *(out.0 as *mut Vec<String>)) };
    let len = lf.lfFaceName.iter().position(|&c| c == 0).unwrap_or(lf.lfFaceName.len());
    let name = String::from_utf16_lossy(&lf.lfFaceName[..len]);
    // « @ » : variantes verticales. Les polices de symboles n'affichent pas de texte lisible.
    if !name.is_empty() && !name.starts_with('@') && lf.lfCharSet != SYMBOL_CHARSET {
        out.push(name);
    }
    1
}

/// Noms des familles de polices, triés et sans doublons.
pub fn list() -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let lf = LOGFONTW { lfCharSet: DEFAULT_CHARSET, ..Default::default() };
    unsafe {
        let dc = CreateCompatibleDC(None);
        EnumFontFamiliesExW(dc, &lf, Some(collect), LPARAM(&mut out as *mut Vec<String> as isize), 0);
        let _ = DeleteDC(dc);
    }
    out.sort_by_key(|n| n.to_lowercase());
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn lists_installed_fonts_once() {
        let l = super::list();
        assert_eq!(l.iter().filter(|n| *n == "Segoe UI").count(), 1);
        assert!(l.iter().all(|n| !n.starts_with('@')));
    }
}
