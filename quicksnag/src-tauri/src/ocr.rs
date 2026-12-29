//! Lecture du texte d'une image avec le moteur intégré à Windows, hors ligne.

use image::{imageops, Rgba, RgbaImage};
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::DataWriter;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::core::HSTRING;

/// Marge ajoutée autour de l'image : le moteur lit mal les textes collés au bord.
const PAD: u32 = 24;

/// Un mot et sa place dans l'image, en pixels.
#[derive(serde::Serialize)]
pub struct Word {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(serde::Serialize)]
pub struct Page {
    /// Écriture sans espace entre les mots (chinois, japonais).
    pub tight: bool,
    pub lines: Vec<Vec<Word>>,
}

impl Page {
    pub fn text(&self) -> String {
        let sep = if self.tight { "" } else { " " };
        let line = |l: &Vec<Word>| l.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(sep);
        self.lines.iter().map(line).collect::<Vec<_>>().join("\r\n")
    }
}

/// Texte lu, ligne par ligne (aucune s'il n'y en a pas). `lang` : langue de l'application, utilisée
/// quand aucune langue de Windows ne sait lire du texte.
pub fn read(img: &RgbaImage, lang: &str) -> Result<Page, String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let engine = engine(lang).ok_or("E:no_ocr")?;
    let max = OcrEngine::MaxImageDimension().unwrap_or(2600);
    let (img, k) = prepare(img, max);
    let read = || -> windows::core::Result<Page> {
        let (w, h) = img.dimensions();
        let mut bgra = img.into_raw();
        for p in bgra.chunks_exact_mut(4) {
            p.swap(0, 2);
            p[3] = 255;
        }
        let writer = DataWriter::new()?;
        writer.WriteBytes(&bgra)?;
        let bmp = SoftwareBitmap::CreateCopyFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Bgra8, w as i32, h as i32)?;
        let res = engine.RecognizeAsync(&bmp)?.join()?;
        let tag = engine.RecognizerLanguage()?.LanguageTag()?.to_string();
        // Le moteur sépare chaque caractère chinois ou japonais par une espace.
        let tight = tag.starts_with("zh") || tag.starts_with("ja");
        let mut lines = vec![];
        for l in res.Lines()? {
            let mut words = vec![];
            for w in l.Words()? {
                let r = w.BoundingRect()?;
                let at = |v: f32| (v as f64 - PAD as f64) / k;
                words.push(Word { text: w.Text()?.to_string(), x: at(r.X), y: at(r.Y), w: r.Width as f64 / k, h: r.Height as f64 / k });
            }
            lines.push(words);
        }
        Ok(Page { tight, lines })
    };
    read().map_err(|e| format!("E:ocr:{:#x}", e.code().0))
}

fn engine(lang: &str) -> Option<OcrEngine> {
    if let Ok(e) = OcrEngine::TryCreateFromUserProfileLanguages() {
        return Some(e);
    }
    let wanted = Language::CreateLanguage(&HSTRING::from(lang)).and_then(|l| OcrEngine::TryCreateFromLanguage(&l));
    if let Ok(e) = wanted {
        return Some(e);
    }
    let any = OcrEngine::AvailableRecognizerLanguages().ok()?.into_iter().next()?;
    OcrEngine::TryCreateFromLanguage(&any).ok()
}

/// Agrandit deux fois (les textes d'interface sont petits pour le moteur) si la limite le permet,
/// réduit si l'image la dépasse, et ajoute une marge de la couleur du coin. Renvoie aussi l'échelle.
fn prepare(img: &RgbaImage, max: u32) -> (RgbaImage, f64) {
    let room = max.saturating_sub(2 * PAD).max(1);
    let (w, h) = img.dimensions();
    let long = w.max(h).max(1);
    let k = (room as f64 / long as f64).min(2.0);
    let size = |v: u32| ((v as f64 * k) as u32).max(1);
    let scaled = if k == 1.0 { img.clone() } else { imageops::resize(img, size(w), size(h), imageops::FilterType::CatmullRom) };
    let corner = img.get_pixel_checked(0, 0).copied().unwrap_or(Rgba([255; 4]));
    let mut out = RgbaImage::from_pixel(scaled.width() + 2 * PAD, scaled.height() + 2 * PAD, corner);
    imageops::replace(&mut out, &scaled, PAD as i64, PAD as i64);
    (out, k)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_enlarges_small_and_limits_big() {
        assert_eq!(prepare(&RgbaImage::new(100, 40), 10_000).0.dimensions(), (248, 128));
        assert_eq!(prepare(&RgbaImage::new(4000, 40), 10_000).0.dimensions(), (8048, 128));
        assert!(prepare(&RgbaImage::new(5000, 40), 2600).0.width() <= 2600);
    }
}
