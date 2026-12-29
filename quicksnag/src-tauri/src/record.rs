//! Enregistrement d'une zone de l'écran en GIF animé ou en vidéo MP4 (H.264, Media Foundation).
//!
//! Un fil capture les images au rythme demandé ; l'encodage se fait dans d'autres fils pour
//! que la capture reste régulière. Les horodatages réels sont conservés : si la machine ralentit,
//! la durée du GIF ou de la vidéo reste juste.

use crate::audio;
use crate::clicks;
use crate::capture::{Frame, Grabber, Rect};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Gif,
    Video,
}

pub struct Options {
    pub kind: Kind,
    pub src: Rect,
    pub out_w: u32,
    pub out_h: u32,
    pub fps: u32,
    pub cursor: bool,
    pub path: PathBuf,
    /// Facteur de débit vidéo (bits par pixel et par image).
    pub bpp: f64,
    pub max_seconds: u32,
    /// Sons à enregistrer (vidéo seulement).
    pub sounds: Vec<audio::Source>,
    /// Mise en valeur des clics et zoom (None : image telle quelle).
    pub clicks: Option<clicks::Options>,
}

/// Pauses de l'enregistrement. Sous un seul verrou : le son se cale dessus depuis d'autres fils.
#[derive(Default)]
pub struct Pause {
    /// Durée des pauses terminées.
    pub total: Duration,
    /// Début de la pause en cours.
    pub since: Option<Instant>,
}

impl Pause {
    /// Durée enregistrée depuis `start`, pauses exclues.
    fn elapsed(&self, start: Instant) -> Duration {
        self.since.unwrap_or_else(Instant::now).saturating_duration_since(start).saturating_sub(self.total)
    }
}

pub struct Recording {
    pub stop: Arc<AtomicBool>,
    pub cancel: Arc<AtomicBool>,
    pub pause: Arc<AtomicBool>,
    pub started: Instant,
    pub paused: Arc<Mutex<Pause>>,
}

impl Recording {
    /// Durée enregistrée jusqu'ici, pauses exclues.
    pub fn elapsed(&self) -> Duration {
        self.paused.lock().unwrap().elapsed(self.started)
    }
}

/// Démarre l'enregistrement. `done` est appelé à la fin avec le fichier produit (ou une erreur,
/// ou `Ok(None)` si l'enregistrement a été annulé).
pub fn start<F>(opts: Options, done: F) -> Recording
where
    F: FnOnce(Result<Option<PathBuf>, String>) + Send + 'static,
{
    let stop = Arc::new(AtomicBool::new(false));
    let cancel = Arc::new(AtomicBool::new(false));
    let pause = Arc::new(AtomicBool::new(false));
    let paused = Arc::new(Mutex::new(Pause::default()));
    let rec = Recording {
        stop: stop.clone(),
        cancel: cancel.clone(),
        pause: pause.clone(),
        started: Instant::now(),
        paused: paused.clone(),
    };
    std::thread::spawn(move || {
        let res = run(opts, stop, cancel.clone(), pause, paused);
        if cancel.load(Ordering::Relaxed) {
            done(Ok(None));
        } else {
            done(res.map(Some));
        }
    });
    rec
}

/// Une image capturée et son instant (depuis le début, pauses exclues).
struct Shot {
    frame: Frame,
    at: Duration,
}

/// Sortie de la capture : l'encodeur, ou d'abord les effets sur les clics.
enum Out {
    Direct(SyncSender<Shot>),
    Fx(SyncSender<(Shot, clicks::Fx)>),
}

impl Out {
    /// Faux si l'encodeur s'est arrêté.
    fn send(&self, shot: Shot, fx: clicks::Fx) -> bool {
        match self {
            Out::Direct(tx) => tx.send(shot).is_ok(),
            Out::Fx(tx) => tx.send((shot, fx)).is_ok(),
        }
    }
}

fn run(
    opts: Options,
    stop: Arc<AtomicBool>,
    cancel: Arc<AtomicBool>,
    pause: Arc<AtomicBool>,
    paused: Arc<Mutex<Pause>>,
) -> Result<PathBuf, String> {
    // Ouvert avant tout le reste : cela peut prendre un moment, et peut échouer.
    let sound = if opts.sounds.is_empty() { None } else { Some(audio::Capture::open(&opts.sounds, paused.clone())?) };
    let (tx, rx) = sync_channel::<Shot>(90);
    let path = opts.path.clone();
    let enc = {
        let (kind, w, h, fps, bpp, path) = (opts.kind, opts.out_w, opts.out_h, opts.fps, opts.bpp, path.clone());
        let cancel = cancel.clone();
        let tap = sound.as_ref().map(|s| s.tap());
        std::thread::spawn(move || match kind {
            Kind::Gif => encode_gif(rx, w, h, &path, &cancel),
            Kind::Video => encode_mp4(rx, w, h, fps, bpp, tap, &path),
        })
    };

    // Effets sur les clics : dessinés dans un fil à part, pour ne pas ralentir la capture.
    let (tx, fx_thread) = match opts.clicks {
        None => (Out::Direct(tx), None),
        Some(o) => {
            let (fx_tx, fx_rx) = sync_channel::<(Shot, clicks::Fx)>(30);
            let (w, h, src) = (opts.out_w, opts.out_h, opts.src);
            let thread = std::thread::spawn(move || {
                for (shot, fx) in fx_rx.iter() {
                    let frame = clicks::render(shot.frame, &fx, w, h, src, o);
                    if tx.send(Shot { frame, at: shot.at }).is_err() {
                        break;
                    }
                }
            });
            (Out::Fx(fx_tx), Some(thread))
        }
    };
    let watch = opts.clicks.map(|o| (clicks::Watcher::start(o.ignore), o));
    let mut director = opts.clicks.map(|o| clicks::Director::new(o, opts.src));

    let mut g = Grabber::new(opts.out_w, opts.out_h).ok_or("E:capture")?;
    // Zoom sur une capture réduite : on repart de l'image à taille réelle, plus nette.
    let mut full = None;
    if opts.clicks.is_some_and(|o| o.zoom.is_some()) && (opts.src.w as u32, opts.src.h as u32) != (opts.out_w, opts.out_h) {
        full = Some(Grabber::new(opts.src.w as u32, opts.src.h as u32).ok_or("E:capture")?);
    }
    let mut shoot = |at: Duration| -> (Frame, clicks::Fx) {
        let fx = match (&watch, director.as_mut()) {
            (Some((w, _)), Some(d)) => {
                let p = clicks::cursor();
                d.step(at, (p.x, p.y), w.held(), &w.take())
            }
            _ => clicks::Fx::default(),
        };
        let g = full.as_mut().filter(|_| fx.view.is_some()).unwrap_or(&mut g);
        (g.grab(opts.src, opts.cursor), fx)
    };
    let interval = Duration::from_secs_f64(1.0 / opts.fps.max(1) as f64);
    let start = Instant::now();
    if let Some(s) = &sound {
        s.begin();
    }
    let mut next = start;
    let mut prev: Option<(Vec<u8>, clicks::Fx)> = None;
    while !stop.load(Ordering::Relaxed) {
        if pause.load(Ordering::Relaxed) {
            paused.lock().unwrap().since.get_or_insert_with(Instant::now);
            std::thread::sleep(Duration::from_millis(20));
            continue;
        }
        let at = {
            let mut p = paused.lock().unwrap();
            if let Some(since) = p.since.take() {
                // Les clics faits pendant la pause ne sont pas filmés.
                if let Some((w, _)) = &watch {
                    w.take();
                }
                p.total += since.elapsed();
                next = Instant::now();
            }
            p.elapsed(start)
        };
        if opts.max_seconds > 0 && at.as_secs() >= opts.max_seconds as u64 {
            break;
        }
        let (frame, fx) = shoot(at);
        // Une image identique à la précédente prolonge simplement celle-ci (GIF plus léger).
        let same = opts.kind == Kind::Gif && prev.as_ref().is_some_and(|(b, f)| *f == fx && *b == frame.bgra);
        if !same {
            if opts.kind == Kind::Gif {
                prev = Some((frame.bgra.clone(), fx.clone()));
            }
            if !tx.send(Shot { frame, at }, fx) {
                break;
            }
        }
        next += interval;
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        } else if now - next > interval * 4 {
            // Trop en retard (machine chargée) : on repart de maintenant plutôt que de rattraper.
            next = now;
        }
    }
    // Dernier instant : sert à fixer la durée de la dernière image.
    let end = paused.lock().unwrap().elapsed(start);
    let (last, fx) = shoot(end);
    tx.send(Shot { frame: last, at: end }, fx);
    if sound.is_some() {
        // Laisse arriver les derniers sons captés avant l'arrêt.
        std::thread::sleep(Duration::from_millis(80));
    }
    drop(sound);
    drop(tx);
    if let Some(t) = fx_thread {
        let _ = t.join();
    }
    let res = enc.join().map_err(|_| "E:encode".to_string())?;
    if cancel.load(Ordering::Relaxed) {
        let _ = std::fs::remove_file(&path);
        return Err("cancelled".into());
    }
    res.map(|_| path)
}

// ---------- GIF ----------

/// Partie modifiée d'une image par rapport à la précédente (x, y, w, h), ou None si identique.
fn diff_box(a: &[u8], b: &[u8], w: u32, h: u32) -> Option<(u32, u32, u32, u32)> {
    let (w, h) = (w as usize, h as usize);
    let row = w * 4;
    let mut top = None;
    for y in 0..h {
        if a[y * row..(y + 1) * row] != b[y * row..(y + 1) * row] {
            top = Some(y);
            break;
        }
    }
    let top = top?;
    let mut bottom = top;
    for y in (top..h).rev() {
        if a[y * row..(y + 1) * row] != b[y * row..(y + 1) * row] {
            bottom = y;
            break;
        }
    }
    let (mut left, mut right) = (w, 0);
    for y in top..=bottom {
        let ra = &a[y * row..(y + 1) * row];
        let rb = &b[y * row..(y + 1) * row];
        for x in 0..left {
            if ra[x * 4..x * 4 + 4] != rb[x * 4..x * 4 + 4] {
                left = x;
                break;
            }
        }
        for x in (right..w).rev() {
            if ra[x * 4..x * 4 + 4] != rb[x * 4..x * 4 + 4] {
                right = x;
                break;
            }
        }
    }
    Some((left as u32, top as u32, (right - left + 1) as u32, (bottom - top + 1) as u32))
}

struct GifJob {
    idx: usize,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    rgba: Vec<u8>,
}

fn encode_gif(rx: Receiver<Shot>, w: u32, h: u32, path: &PathBuf, cancel: &AtomicBool) -> Result<(), String> {
    let file = std::fs::File::create(path).map_err(|e| e.to_string())?;
    let mut enc = gif::Encoder::new(std::io::BufWriter::new(file), w as u16, h as u16, &[]).map_err(|e| e.to_string())?;
    enc.set_repeat(gif::Repeat::Infinite).map_err(|e| e.to_string())?;

    // Plusieurs fils réduisent les couleurs (l'étape lente) ; l'écriture garde l'ordre.
    let (job_tx, job_rx) = channel::<GifJob>();
    let job_rx = Arc::new(Mutex::new(job_rx));
    let (out_tx, out_rx) = channel::<(usize, gif::Frame<'static>)>();
    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 6);
    let mut handles = vec![];
    for _ in 0..workers {
        let job_rx = job_rx.clone();
        let out_tx = out_tx.clone();
        handles.push(std::thread::spawn(move || {
            loop {
                let job = { job_rx.lock().unwrap().recv() };
                let Ok(mut job) = job else { break };
                let mut f = gif::Frame::from_rgba_speed(job.w as u16, job.h as u16, &mut job.rgba, 10);
                f.left = job.x as u16;
                f.top = job.y as u16;
                let _ = out_tx.send((job.idx, f));
            }
        }));
    }
    drop(out_tx);

    // Durées : connues seulement à l'arrivée de l'image suivante.
    let mut times: Vec<Duration> = vec![];
    let mut prev: Option<Vec<u8>> = None;
    let mut idx = 0usize;
    // Instant de la dernière image reçue, même identique : fixe la durée de la dernière image du GIF.
    let mut end_at = Duration::ZERO;
    for shot in rx.iter() {
        if cancel.load(Ordering::Relaxed) {
            continue;
        }
        end_at = shot.at;
        let bgra = &shot.frame.bgra;
        let (x, y, bw, bh) = match &prev {
            None => (0, 0, w, h),
            Some(p) => match diff_box(p, bgra, w, h) {
                Some(b) => b,
                None => {
                    continue;
                }
            },
        };
        let mut rgba = Vec::with_capacity((bw * bh * 4) as usize);
        for row in y..y + bh {
            let s = ((row * w + x) * 4) as usize;
            for px in bgra[s..s + (bw * 4) as usize].chunks_exact(4) {
                rgba.extend_from_slice(&[px[2], px[1], px[0], 255]);
            }
        }
        times.push(shot.at);
        let _ = job_tx.send(GifJob { idx, x, y, w: bw, h: bh, rgba });
        idx += 1;
        prev = Some(shot.frame.bgra);
    }
    drop(job_tx);
    let total = idx;
    // La dernière image reçue ne sert qu'à dater la fin : sa durée est celle d'un pas normal.
    let mut pending = std::collections::BTreeMap::new();
    let mut next = 0usize;
    let mut err = None;
    for (i, f) in out_rx.iter() {
        pending.insert(i, f);
        while let Some(mut f) = pending.remove(&next) {
            let end = times.get(next + 1).copied().unwrap_or(if end_at > times[next] { end_at } else { times[next] + Duration::from_millis(100) });
            let cs = ((end.saturating_sub(times[next])).as_millis() / 10).max(2) as u16;
            f.delay = cs;
            if err.is_none() {
                if let Err(e) = enc.write_frame(&f) {
                    err = Some(e.to_string());
                }
            }
            next += 1;
        }
    }
    for h in handles {
        let _ = h.join();
    }
    if let Some(e) = err {
        return Err(e);
    }
    if next < total {
        return Err("E:encode".into());
    }
    drop(enc);
    Ok(())
}

// ---------- MP4 (Media Foundation) ----------

/// Avance laissée au son pour arriver avant d'être mélangé.
const SOUND_DELAY: Duration = Duration::from_millis(300);

fn encode_mp4(rx: Receiver<Shot>, w: u32, h: u32, fps: u32, bpp: f64, sound: Option<audio::Tap>, path: &PathBuf) -> Result<(), String> {
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::core::HSTRING;
    let e = |x: windows::core::Error| format!("E:video:{:#x}", x.code().0);
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        MFStartup(MF_VERSION, MFSTARTUP_FULL).map_err(e)?;
        let result = (|| -> Result<(), String> {
            let mut attrs: Option<IMFAttributes> = None;
            MFCreateAttributes(&mut attrs, 2).map_err(e)?;
            let attrs = attrs.ok_or("E:video")?;
            attrs.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1).map_err(e)?;
            attrs.SetUINT32(&MF_SINK_WRITER_DISABLE_THROTTLING, 1).map_err(e)?;
            let url = HSTRING::from(path.as_os_str());
            let writer = MFCreateSinkWriterFromURL(&url, None, &attrs).map_err(e)?;

            let size = ((w as u64) << 32) | h as u64;
            let rate = ((fps as u64) << 32) | 1;
            let bitrate = ((w * h) as f64 * fps as f64 * bpp).clamp(500_000.0, 40_000_000.0) as u32;

            let out = MFCreateMediaType().map_err(e)?;
            out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(e)?;
            out.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264).map_err(e)?;
            out.SetUINT32(&MF_MT_AVG_BITRATE, bitrate).map_err(e)?;
            out.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(e)?;
            out.SetUINT64(&MF_MT_FRAME_SIZE, size).map_err(e)?;
            out.SetUINT64(&MF_MT_FRAME_RATE, rate).map_err(e)?;
            out.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, (1u64 << 32) | 1).map_err(e)?;
            let stream = writer.AddStream(&out).map_err(e)?;

            let inp = MFCreateMediaType().map_err(e)?;
            inp.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(e)?;
            inp.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32).map_err(e)?;
            inp.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32).map_err(e)?;
            inp.SetUINT64(&MF_MT_FRAME_SIZE, size).map_err(e)?;
            inp.SetUINT64(&MF_MT_FRAME_RATE, rate).map_err(e)?;
            inp.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, (1u64 << 32) | 1).map_err(e)?;
            // Pas positif : image rangée de haut en bas, comme nos captures.
            inp.SetUINT32(&MF_MT_DEFAULT_STRIDE, w * 4).map_err(e)?;
            writer.SetInputMediaType(stream, &inp, None).map_err(e)?;
            // Son : AAC stéréo à 192 kbit/s.
            let sound = match sound {
                None => None,
                Some(tap) => {
                    let kind = |sub: &windows::core::GUID, block: u32, rate: u32| -> windows::core::Result<IMFMediaType> {
                        let t = MFCreateMediaType()?;
                        t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
                        t.SetGUID(&MF_MT_SUBTYPE, sub)?;
                        t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
                        t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, audio::RATE)?;
                        t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, audio::CHANNELS as u32)?;
                        t.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, rate)?;
                        t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, block)?;
                        Ok(t)
                    };
                    let block = audio::CHANNELS as u32 * 2;
                    let id = writer.AddStream(&kind(&MFAudioFormat_AAC, 1, 24_000).map_err(e)?).map_err(e)?;
                    let pcm = kind(&MFAudioFormat_PCM, block, block * audio::RATE).map_err(e)?;
                    writer.SetInputMediaType(id, &pcm, None).map_err(e)?;
                    Some((tap, id))
                }
            };
            writer.BeginWriting().map_err(e)?;
            let write_sound = |to: Duration| -> Result<(), String> {
                let Some((tap, id)) = &sound else { return Ok(()) };
                let (at, pcm) = tap.until(to);
                if pcm.is_empty() {
                    return Ok(());
                }
                let len = (pcm.len() * 2) as u32;
                let buf = MFCreateMemoryBuffer(len).map_err(e)?;
                let mut p: *mut u8 = std::ptr::null_mut();
                buf.Lock(&mut p, None, None).map_err(e)?;
                std::ptr::copy_nonoverlapping(pcm.as_ptr() as *const u8, p, len as usize);
                buf.Unlock().map_err(e)?;
                buf.SetCurrentLength(len).map_err(e)?;
                let sample = MFCreateSample().map_err(e)?;
                sample.AddBuffer(&buf).map_err(e)?;
                sample.SetSampleTime(at).map_err(e)?;
                sample.SetSampleDuration((pcm.len() / audio::CHANNELS) as i64 * 10_000_000 / audio::RATE as i64).map_err(e)?;
                writer.WriteSample(*id, &sample).map_err(e)
            };

            let len = w * h * 4;
            let mut pending: Option<Shot> = None;
            let write = |shot: &Shot, dur: i64| -> Result<(), String> {
                let buf = MFCreateMemoryBuffer(len).map_err(e)?;
                let mut p: *mut u8 = std::ptr::null_mut();
                buf.Lock(&mut p, None, None).map_err(e)?;
                std::ptr::copy_nonoverlapping(shot.frame.bgra.as_ptr(), p, len as usize);
                buf.Unlock().map_err(e)?;
                buf.SetCurrentLength(len).map_err(e)?;
                let sample = MFCreateSample().map_err(e)?;
                sample.AddBuffer(&buf).map_err(e)?;
                sample.SetSampleTime((shot.at.as_nanos() / 100) as i64).map_err(e)?;
                sample.SetSampleDuration(dur.max(1)).map_err(e)?;
                writer.WriteSample(stream, &sample).map_err(e)
            };
            let step = 10_000_000i64 / fps.max(1) as i64;
            for shot in rx.iter() {
                if let Some(p) = pending.take() {
                    let dur = ((shot.at.saturating_sub(p.at)).as_nanos() / 100) as i64;
                    write(&p, dur)?;
                }
                write_sound(shot.at.saturating_sub(SOUND_DELAY))?;
                pending = Some(shot);
            }
            if let Some(p) = pending.take() {
                write(&p, step)?;
                write_sound(p.at)?;
            }
            writer.Finalize().map_err(e)?;
            Ok(())
        })();
        let _ = MFShutdown();
        result
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// Vidéo d'essai : `seconds` secondes à 30 images par seconde, d'une couleur différente chaque seconde.
    pub fn sample_video(path: &PathBuf, w: u32, h: u32, seconds: u32) {
        let (tx, rx) = sync_channel(4);
        let path = path.clone();
        let enc = std::thread::spawn(move || encode_mp4(rx, w, h, 30, 0.1, None, &path));
        for i in 0..seconds * 30 {
            let c = (i / 30 * 60) as u8;
            let bgra = [c, 255 - c, 128, 255].repeat((w * h) as usize);
            tx.send(Shot { frame: Frame { w, h, bgra }, at: Duration::from_secs_f64(i as f64 / 30.0) }).unwrap();
        }
        drop(tx);
        enc.join().unwrap().unwrap();
    }

    /// Enregistre vraiment un coin de l'écran : à lancer à la main (`cargo test -- --ignored`).
    #[test]
    #[ignore]
    fn gif_with_click_effects() {
        let path = std::env::temp_dir().join(format!("quicksnag-{}.gif", uuid::Uuid::new_v4()));
        let (tx, rx) = channel();
        let opts = Options {
            kind: Kind::Gif,
            src: Rect { x: 0, y: 0, w: 200, h: 100 },
            out_w: 100,
            out_h: 50,
            fps: 15,
            cursor: true,
            path: path.clone(),
            bpp: 0.1,
            max_seconds: 1,
            sounds: vec![],
            clicks: Some(clicks::Options { mark: Some(clicks::Mark::new("ring", 2)), zoom: Some(1.5), scale: 1.0, ignore: 0 }),
        };
        let _rec = start(opts, move |r| tx.send(r).unwrap());
        rx.recv_timeout(Duration::from_secs(10)).unwrap().unwrap();
        let mut d = gif::DecodeOptions::new().read_info(std::fs::File::open(&path).unwrap()).unwrap();
        assert_eq!((d.width(), d.height()), (100, 50));
        assert!(d.read_next_frame().unwrap().is_some());
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn diff_box_finds_changed_area() {
        let (w, h) = (10u32, 8u32);
        let a = vec![0u8; (w * h * 4) as usize];
        let mut b = a.clone();
        assert_eq!(diff_box(&a, &b, w, h), None);
        // Pixels (3, 2) et (6, 5) modifiés.
        b[((2 * w + 3) * 4) as usize] = 9;
        b[((5 * w + 6) * 4 + 1) as usize] = 9;
        assert_eq!(diff_box(&a, &b, w, h), Some((3, 2, 4, 4)));
    }
}
