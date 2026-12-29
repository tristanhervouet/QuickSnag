//! Écriture dans le presse-papier : image (DIB + PNG) ou fichier (GIF, MP4).

use clipboard_win::{formats, raw, Clipboard};

/// Met une image dans le presse-papier, en bitmap (toutes les applications) et en PNG
/// (applications qui gardent la qualité et la transparence : navigateurs, Office, Slack…).
pub fn set_image(img: &image::RgbaImage) -> Result<(), String> {
    let (w, h) = img.dimensions();
    // DIB 32 bits, rangé de bas en haut, BGRA.
    let mut dib = Vec::with_capacity(40 + (w * h * 4) as usize);
    dib.extend_from_slice(&40u32.to_le_bytes());
    dib.extend_from_slice(&(w as i32).to_le_bytes());
    dib.extend_from_slice(&(h as i32).to_le_bytes());
    dib.extend_from_slice(&1u16.to_le_bytes());
    dib.extend_from_slice(&32u16.to_le_bytes());
    dib.extend_from_slice(&0u32.to_le_bytes());
    dib.extend_from_slice(&(w * h * 4).to_le_bytes());
    dib.extend_from_slice(&[0u8; 16]);
    for y in (0..h).rev() {
        for x in 0..w {
            let p = img.get_pixel(x, y).0;
            dib.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    let mut png = Vec::new();
    image::DynamicImage::ImageRgba8(img.clone())
        .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;

    let _clip = Clipboard::new_attempts(10).map_err(|e| e.to_string())?;
    raw::empty().map_err(|e| e.to_string())?;
    raw::set_without_clear(formats::CF_DIB, &dib).map_err(|e| e.to_string())?;
    if let Some(fmt) = raw::register_format("PNG") {
        let _ = raw::set_without_clear(fmt.get(), &png);
    }
    Ok(())
}

pub fn set_text(text: &str) -> Result<(), String> {
    let _clip = Clipboard::new_attempts(10).map_err(|e| e.to_string())?;
    raw::set_string(text).map_err(|e| e.to_string())
}

/// Met un fichier dans le presse-papier (à coller dans l'Explorateur, Teams, Slack, un e-mail…).
pub fn set_file(path: &str) -> Result<(), String> {
    let _clip = Clipboard::new_attempts(10).map_err(|e| e.to_string())?;
    raw::empty().map_err(|e| e.to_string())?;
    raw::set_file_list(&[path]).map_err(|e| e.to_string())
}
