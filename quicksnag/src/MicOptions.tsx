import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Mic } from "./api";
import { t } from "./i18n";

/** Micros branchés ; `refresh` relit la liste (un micro a pu être branché depuis). */
export function useMics(): [Mic[] | null, () => void] {
  const [mics, setMics] = useState<Mic[] | null>(null);
  const refresh = useCallback(() => {
    invoke<Mic[]>("audio_mics").then(setMics);
  }, []);
  useEffect(refresh, []);
  return [mics, refresh];
}

/** Choix d'un `<select>` de micro. Celui qui est choisi reste affiché même débranché. */
export function MicOptions({ mics, device }: { mics: Mic[] | null; device: string }) {
  return (
    <>
      <option value="">{t("mic_default")}</option>
      {mics?.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
      {device && mics && !mics.some((m) => m.id === device) && (
        <option value={device} disabled>
          {t("mic_missing")}
        </option>
      )}
    </>
  );
}
