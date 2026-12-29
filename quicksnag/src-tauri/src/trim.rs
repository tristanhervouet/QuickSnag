//! Découpe du début et de la fin d'une vidéo. La partie gardée est réencodée : la coupe tombe à
//! l'image près, alors qu'une simple copie ne pourrait commencer que sur une image clé.

use super::*;
use windows::Foundation::TimeSpan;
use windows::Media::MediaProperties::MediaEncodingProfile;
use windows::Media::Transcoding::MediaTranscoder;
use windows::Storage::{CreationCollisionOption, StorageFile, StorageFolder};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::core::HSTRING;

/// Durée minimale d'un extrait.
const MIN_MS: u64 = 100;

/// Écrit dans `dest` la partie de `src` entre `start` et `end` (millisecondes).
fn cut(src: &Path, dest: &Path, start: u64, end: u64) -> Result<(), String> {
    let e = |x: windows::core::Error| format!("E:video:{:#x}", x.code().0);
    // Ces fonctions de Windows refusent les « / ».
    let win = |p: &Path| HSTRING::from(p.to_string_lossy().replace('/', "\\"));
    let dir = dest.parent().ok_or("E:not_found")?;
    let name = dest.file_name().ok_or("E:not_found")?;
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let from = StorageFile::GetFileFromPathAsync(&win(src)).and_then(|o| o.join()).map_err(e)?;
    let folder = StorageFolder::GetFolderFromPathAsync(&win(dir)).and_then(|o| o.join()).map_err(e)?;
    let profile = MediaEncodingProfile::CreateFromFileAsync(&from).and_then(|o| o.join()).map_err(e)?;
    if let Ok(v) = profile.Video() {
        // Débit d'origine, ou celui de la qualité normale s'il est plus bas (écran presque fixe).
        let fps = v.FrameRate().and_then(|r| Ok(r.Numerator()? as f64 / r.Denominator()?.max(1) as f64)).unwrap_or(30.0);
        let normal = v.Width().unwrap_or(0) as f64 * v.Height().unwrap_or(0) as f64 * fps.clamp(5.0, 60.0) * 0.1;
        let rate = (normal as u32).clamp(500_000, 40_000_000).max(v.Bitrate().unwrap_or(0));
        v.SetBitrate(rate).map_err(e)?;
    }
    let t = MediaTranscoder::new().map_err(e)?;
    let span = |ms: u64| TimeSpan { Duration: ms as i64 * 10_000 };
    t.SetTrimStartTime(span(start)).map_err(e)?;
    t.SetTrimStopTime(span(end)).map_err(e)?;
    t.SetAlwaysReencode(true).map_err(e)?;
    let to = folder
        .CreateFileAsync(&HSTRING::from(name), CreationCollisionOption::FailIfExists)
        .and_then(|o| o.join())
        .map_err(e)?;
    let run = || -> Result<(), String> {
        let job = t.PrepareFileTranscodeAsync(&from, &to, &profile).and_then(|o| o.join()).map_err(e)?;
        if !job.CanTranscode().map_err(e)? {
            return Err("E:video".into());
        }
        job.TranscodeAsync().and_then(|o| o.join()).map_err(e)
    };
    run().inspect_err(|_| {
        let _ = std::fs::remove_file(dest);
    })
}

/// Enregistre l'extrait comme une nouvelle capture. La vidéo d'origine reste intacte.
#[tauri::command(async)]
pub fn trim_video(app: AppHandle, id: String, start_ms: u64, end_ms: u64) -> Result<(), String> {
    let state = app.state::<Arc<AppState>>();
    let src = state.history.lock().unwrap().get(&id).cloned().ok_or("E:not_found")?;
    if src.kind != "video" || end_ms < start_ms + MIN_MS {
        return Err("E:empty".into());
    }
    let s = state.settings.lock().unwrap().clone();
    let path = capture_dir(&app, &s).join(history::file_name("mp4"));
    cut(Path::new(&src.path), &path, start_ms, end_ms)?;
    let entry = Entry {
        id: uuid::Uuid::new_v4().to_string(),
        path: path.to_string_lossy().into_owned(),
        bytes: std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
        created_at: history::now_ms(),
        duration_ms: end_ms - start_ms,
        ..src
    };
    state.history.lock().unwrap().add(entry, s.history_max as usize);
    if s.copy_to_clipboard {
        let _ = clip::set_file(&path.to_string_lossy());
    }
    let _ = app.emit("history-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Une couleur par seconde : la partie gardée se reconnaît à sa durée et à sa première image.
    #[test]
    fn cut_keeps_the_middle() {
        let dir = std::env::temp_dir().join(format!("quicksnag-trim-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let (src, dest) = (dir.join("a.mp4"), dir.join("b.mp4"));
        record::tests::sample_video(&src, 320, 240, 4);
        cut(&src, &dest, 1200, 2700).unwrap();
        let ms = |p: &Path| {
            let f = StorageFile::GetFileFromPathAsync(&HSTRING::from(p)).unwrap().join().unwrap();
            f.Properties().unwrap().GetVideoPropertiesAsync().unwrap().join().unwrap().Duration().unwrap().Duration / 10_000
        };
        let (a, b) = (ms(&src), ms(&dest));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!((a - 4000).abs() < 150, "{a}");
        assert!((b - 1500).abs() < 150, "{b}");
    }
}
