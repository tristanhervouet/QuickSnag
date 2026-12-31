import { invoke } from "@tauri-apps/api/core";
import { setLang } from "./i18n";

export type Rect = { x: number; y: number; w: number; h: number };

export type Settings = {
  language: string;
  appearance: string;
  shortcut: string;
  shortcut_image: string;
  shortcut_gif: string;
  shortcut_video: string;
  shortcut_scroll: string;
  shortcut_text: string;
  shortcut_pin: string;
  default_mode: string;
  image_format: string;
  jpg_quality: number;
  copy_to_clipboard: boolean;
  open_editor: boolean;
  open_history_after_record: boolean;
  hide_on_capture: boolean;
  cursor_image: boolean;
  cursor_video: boolean;
  record_sound: boolean;
  record_mic: boolean;
  mic_device: string;
  countdown_beep: boolean;
  click_highlight: boolean;
  click_zoom: boolean;
  click_style: string;
  click_level: number;
  click_zoom_level: number;
  max_width: number;
  max_height: number;
  scale_width: number;
  scale_height: number;
  history_max: number;
  capture_dir: string;
  save_dir: string;
  gif_fps: number;
  video_fps: number;
  video_quality: string;
  max_record_seconds: number;
  autostart: boolean;
  device_id: string;
  sync_enabled: boolean;
  sync_dir: string;
  settings_updated_at: number;
};

export type Mic = { id: string; name: string };

export type SettingsView = {
  settings: Settings;
  lang: string;
  default_capture_dir: string;
  default_save_dir: string;
  failed_shortcuts: string[];
};

export type Entry = {
  id: string;
  kind: "image" | "gif" | "video";
  path: string;
  width: number;
  height: number;
  bytes: number;
  created_at: number;
  duration_ms: number;
  edited: boolean;
};

export type Style = {
  id: string;
  name: string;
  tool: string;
  props: Record<string, unknown>;
  created_at: number;
  updated_at: number;
  deleted: boolean;
};

/** Charge les réglages et applique la langue et l'apparence à la fenêtre. */
export async function loadSettings(): Promise<SettingsView> {
  const v = await invoke<SettingsView>("get_settings");
  setLang(v.lang);
  applyTheme(v.settings.appearance);
  return v;
}

export function applyTheme(appearance: string) {
  const root = document.documentElement;
  if (appearance === "light" || appearance === "dark") root.dataset.theme = appearance;
  else delete root.dataset.theme;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} o`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} Ko`;
  return `${(n / 1024 / 1024).toFixed(1)} Mo`;
}

export function fmtDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
