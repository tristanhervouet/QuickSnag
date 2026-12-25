//! Son des vidéos : ce que joue l'ordinateur (« loopback ») et le micro, par WASAPI.
//!
//! Chaque source a son fil et date ses échantillons avec l'horloge de Windows, la même que celle des
//! images : le son reste calé même si une source se tait (l'ordinateur n'envoie alors rien), démarre
//! en retard ou change de périphérique. L'encodeur demande le mélange au fur et à mesure.

use crate::record::Pause;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;
use windows::Win32::Media::Audio::*;
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::System::Com::{CLSCTX_ALL, STGM_READ, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::core::{HSTRING, PCWSTR};

pub const RATE: u32 = 48_000;
pub const CHANNELS: usize = 2;
/// Écart toléré (en trames, 30 ms) avant de recaler une source.
const SLACK: i64 = RATE as i64 * 30 / 1000;

#[derive(Clone, PartialEq, Debug)]
pub enum Source {
    System,
    /// Identifiant Windows du micro ; vide : celui par défaut.
    Mic(String),
}

impl Source {
    /// Message montré si la source ne s'ouvre pas.
    fn error(&self) -> String {
        match self {
            Source::System => "E:no_sound",
            Source::Mic(_) => "E:no_mic",
        }
        .into()
    }
}

/// Horloge de Windows, en centaines de nanosecondes (l'unité des horodatages WASAPI).
pub fn now_100ns() -> i64 {
    let (mut t, mut f) = (0i64, 0i64);
    unsafe {
        let _ = QueryPerformanceCounter(&mut t);
        let _ = QueryPerformanceFrequency(&mut f);
    }
    (t as i128 * 10_000_000 / f.max(1) as i128) as i64
}

fn frames(t_100ns: i64) -> i64 {
    (t_100ns as i128 * RATE as i128 / 10_000_000) as i64
}

#[derive(Default)]
struct Lane {
    buf: VecDeque<f32>,
    /// Position (en trames depuis le début) de la fin de `buf`.
    end: i64,
    started: bool,
}

pub struct Mixer {
    /// Position de la prochaine trame à encoder.
    base: i64,
    lanes: Vec<Lane>,
}

impl Mixer {
    fn new(n: usize) -> Self {
        Mixer { base: 0, lanes: (0..n).map(|_| Lane::default()).collect() }
    }

    /// Ajoute des échantillons captés à la position `pos`. Un trou est comblé par du silence ; ce qui
    /// arrive trop tard est ignoré.
    fn push(&mut self, lane: usize, pos: i64, data: &[f32]) {
        let l = &mut self.lanes[lane];
        if l.end < self.base {
            l.end = self.base;
            l.started = false;
        }
        let gap = pos - l.end;
        let mut skip = 0;
        if !l.started || gap.abs() > SLACK {
            if gap > 0 {
                l.buf.extend(std::iter::repeat_n(0.0, gap as usize * CHANNELS));
                l.end += gap;
            } else {
                skip = (-gap) as usize * CHANNELS;
            }
        }
        if skip < data.len() {
            l.buf.extend(&data[skip..]);
            l.end += ((data.len() - skip) / CHANNELS) as i64;
            l.started = true;
        }
    }

    /// Mélange jusqu'à la position `to`. Renvoie la position de départ et le son en 16 bits.
    fn drain(&mut self, to: i64) -> (i64, Vec<i16>) {
        let from = self.base;
        let n = (to - from).max(0) as usize * CHANNELS;
        let mut mix = vec![0f32; n];
        for l in &mut self.lanes {
            let have = l.buf.len().min(n);
            for (m, s) in mix.iter_mut().zip(l.buf.drain(..have)) {
                *m += s;
            }
        }
        self.base = to.max(from);
        (from, mix.iter().map(|s| (s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16).collect())
    }
}

pub struct Capture {
    stop: Arc<AtomicBool>,
    origin: Arc<OnceLock<i64>>,
    mixer: Arc<Mutex<Mixer>>,
    threads: Vec<JoinHandle<()>>,
}

/// Lecture du mélange, pour l'encodeur.
#[derive(Clone)]
pub struct Tap(Arc<Mutex<Mixer>>);

impl Tap {
    /// Son jusqu'à l'instant `at` de la vidéo : instant de départ (100 ns) et échantillons.
    pub fn until(&self, at: Duration) -> (i64, Vec<i16>) {
        let (from, pcm) = self.0.lock().unwrap().drain(frames((at.as_nanos() / 100) as i64));
        (from * 10_000_000 / RATE as i64, pcm)
    }
}

impl Capture {
    /// Ouvre les sources ; échoue si l'une d'elles manque, plutôt que d'enregistrer sans son.
    pub fn open(sources: &[Source], pause: Arc<Mutex<Pause>>) -> Result<Capture, String> {
        let mut c = Capture {
            stop: Arc::new(AtomicBool::new(false)),
            origin: Arc::new(OnceLock::new()),
            mixer: Arc::new(Mutex::new(Mixer::new(sources.len()))),
            threads: vec![],
        };
        for (lane, src) in sources.iter().enumerate() {
            let wanted = src.clone();
            let (tx, rx) = channel();
            let (stop, origin, mixer, pause) = (c.stop.clone(), c.origin.clone(), c.mixer.clone(), pause.clone());
            c.threads.push(std::thread::spawn(move || {
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                let src = wanted;
                let dev = match Device::open(&src) {
                    Ok(d) => d,
                    Err(e) => {
                        eprintln!("Son {src:?} : {e}");
                        let _ = tx.send(false);
                        return;
                    }
                };
                let _ = tx.send(true);
                listen(dev, &src, lane, &stop, &origin, &mixer, &pause);
            }));
            if !rx.recv().unwrap_or(false) {
                return Err(src.error());
            }
        }
        Ok(c)
    }

    /// Instant zéro de la vidéo ; ce qui a été capté avant est jeté.
    pub fn begin(&self) {
        let _ = self.origin.set(now_100ns());
    }

    pub fn tap(&self) -> Tap {
        Tap(self.mixer.clone())
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

/// Vérifie qu'une source s'ouvre (micro branché et autorisé par Windows).
pub fn check(src: Source) -> Result<(), String> {
    Capture::open(&[src], Arc::default()).map(|_| ())
}

struct Device {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    id: String,
}

/// Périphérique à écouter en ce moment.
fn find_device(src: &Source) -> windows::core::Result<(IMMDevice, String)> {
    unsafe {
        let list: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let dev = match src {
            Source::System => list.GetDefaultAudioEndpoint(eRender, eConsole)?,
            Source::Mic(id) if id.is_empty() => list.GetDefaultAudioEndpoint(eCapture, eConsole)?,
            Source::Mic(id) => list.GetDevice(&HSTRING::from(id.as_str()))?,
        };
        let id = device_id(&dev)?;
        Ok((dev, id))
    }
}

fn device_id(dev: &IMMDevice) -> windows::core::Result<String> {
    unsafe {
        let raw = dev.GetId()?;
        let id = raw.to_string().unwrap_or_default();
        CoTaskMemFree(Some(raw.0 as *const _));
        Ok(id)
    }
}

#[derive(serde::Serialize)]
pub struct Mic {
    id: String,
    name: String,
}

/// Micros branchés et activés.
pub fn mics() -> Vec<Mic> {
    let list = || -> windows::core::Result<Vec<Mic>> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let list: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let all = list.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
            let mut out = vec![];
            for i in 0..all.GetCount()? {
                let dev = all.Item(i)?;
                let name = dev.OpenPropertyStore(STGM_READ)?.GetValue(&PKEY_Device_FriendlyName)?.to_string();
                out.push(Mic { id: device_id(&dev)?, name });
            }
            Ok(out)
        }
    };
    // Fil à part : celui de l'appelant garde son propre mode COM.
    std::thread::spawn(move || list().unwrap_or_default()).join().unwrap_or_default()
}

/// Bip discret du compte à rebours. Rend la main aussitôt.
pub fn beep() {
    static WAV: OnceLock<Vec<u8>> = OnceLock::new();
    let wav = WAV.get_or_init(beep_wav);
    unsafe {
        // Le son est lu directement en mémoire : `WAV` vit aussi longtemps que l'application.
        let _ = PlaySoundW(PCWSTR(wav.as_ptr() as *const u16), None, SND_MEMORY | SND_ASYNC | SND_NODEFAULT);
    }
}

/// 120 ms à 880 Hz, avec une attaque et une fin adoucies pour ne pas claquer.
fn beep_wav() -> Vec<u8> {
    let (len, fade) = (RATE as usize * 120 / 1000, RATE as f32 * 0.015);
    let bytes = (len * 2) as u32;
    let mut w = Vec::with_capacity(44 + len * 2);
    w.extend(b"RIFF");
    w.extend((36 + bytes).to_le_bytes());
    w.extend(b"WAVEfmt ");
    w.extend(16u32.to_le_bytes());
    w.extend(1u16.to_le_bytes()); // PCM
    w.extend(1u16.to_le_bytes()); // mono
    w.extend(RATE.to_le_bytes());
    w.extend((RATE * 2).to_le_bytes());
    w.extend(2u16.to_le_bytes());
    w.extend(16u16.to_le_bytes());
    w.extend(b"data");
    w.extend(bytes.to_le_bytes());
    for i in 0..len {
        let env = (i as f32 / fade).min((len - i) as f32 / fade).min(1.0);
        let s = (i as f32 * 880.0 * std::f32::consts::TAU / RATE as f32).sin();
        w.extend(((s * env * 0.25 * i16::MAX as f32) as i16).to_le_bytes());
    }
    w
}

impl Device {
    fn open(src: &Source) -> windows::core::Result<Device> {
        let (dev, id) = find_device(src)?;
        let align = (CHANNELS * 4) as u16;
        let fmt = WAVEFORMATEX {
            wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
            nChannels: CHANNELS as u16,
            nSamplesPerSec: RATE,
            nAvgBytesPerSec: RATE * align as u32,
            nBlockAlign: align,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        // Windows convertit lui-même depuis le format du périphérique.
        let mut flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        if *src == Source::System {
            flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;
        }
        unsafe {
            let client: IAudioClient = dev.Activate(CLSCTX_ALL, None)?;
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 5_000_000, 0, &fmt, None)?;
            let capture = client.GetService()?;
            client.Start()?;
            Ok(Device { client, capture, id })
        }
    }

    /// Transmet tout ce qui attend : horodatage (100 ns) si Windows le connaît, et échantillons.
    fn read(&self, mut out: impl FnMut(Option<i64>, &[f32])) -> windows::core::Result<()> {
        unsafe {
            while self.capture.GetNextPacketSize()? > 0 {
                let (mut p, mut n, mut flags, mut t) = (std::ptr::null_mut(), 0u32, 0u32, 0u64);
                self.capture.GetBuffer(&mut p, &mut n, &mut flags, None, Some(&mut t))?;
                let len = n as usize * CHANNELS;
                let at = (flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0).then_some(t as i64);
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || p.is_null() {
                    out(at, &vec![0.0; len]);
                } else {
                    out(at, std::slice::from_raw_parts(p as *const f32, len));
                }
                self.capture.ReleaseBuffer(n)?;
            }
        }
        Ok(())
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        unsafe {
            let _ = self.client.Stop();
        }
    }
}

fn listen(dev: Device, src: &Source, lane: usize, stop: &AtomicBool, origin: &OnceLock<i64>, mixer: &Mutex<Mixer>, pause: &Mutex<Pause>) {
    let mut dev = Some(dev);
    let mut turn = 0u32;
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(10));
        turn += 1;
        // Casque débranché, autre sortie choisie : on suit. Un micro choisi est repris s'il revient.
        if turn % 50 == 0 {
            let current = find_device(src).map(|(_, id)| id).ok();
            if current.is_some() && dev.as_ref().map(|d| &d.id) != current.as_ref() {
                drop(dev.take());
                dev = Device::open(src).ok();
            }
        }
        let Some(d) = &dev else { continue };
        let res = d.read(|t, data| {
            let Some(origin) = origin.get() else { return };
            // Verrou gardé : la pause et sa durée ne changent pas entre les deux lectures.
            let (paused, total) = {
                let p = pause.lock().unwrap();
                (p.since.is_some(), p.total)
            };
            if paused {
                return;
            }
            let t = t.unwrap_or_else(|| now_100ns() - (data.len() / CHANNELS) as i64 * 10_000_000 / RATE as i64);
            let pos = frames(t - origin - (total.as_nanos() / 100) as i64);
            mixer.lock().unwrap().push(lane, pos, data);
        });
        if res.is_err() {
            dev = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixer_keeps_sources_in_place() {
        let mut m = Mixer::new(2);
        // Commencé avant le début de la vidéo : les 10 premières trames sont jetées.
        m.push(0, -10, &[0.25; 40]);
        // L'autre source se tait 5 trames.
        m.push(1, 5, &[0.5; 10]);
        let (from, pcm) = m.drain(12);
        assert_eq!((from, pcm.len()), (0, 24));
        let at = |i: usize| (pcm[i * 2] as f32 / i16::MAX as f32 * 100.0).round() as i32;
        assert_eq!((at(0), at(4), at(5), at(9), at(10), at(11)), (25, 25, 75, 75, 0, 0));
        // Arrivé après l'encodage de cette partie : ignoré, sans décaler la suite.
        m.push(0, 0, &[0.9; 8]);
        m.push(0, 14, &[0.25; 4]);
        let (from, pcm) = m.drain(17);
        assert_eq!(from, 12);
        assert_eq!(pcm.iter().step_by(2).map(|s| *s > 0).collect::<Vec<_>>(), [false, false, true, true, false]);
    }

    #[test]
    fn mixer_absorbs_small_jitter_and_clips() {
        let mut m = Mixer::new(2);
        m.push(0, 0, &[0.8; 200]);
        m.push(0, 103, &[0.8; 200]); // 3 trames d'écart : pas de trou
        m.push(1, 0, &[0.8; 400]);
        let (_, pcm) = m.drain(200);
        assert!(pcm.iter().all(|s| *s == i16::MAX));
    }
}
