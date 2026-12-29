# QuickSnag

Capture d'écran pour Windows : images, GIF animés, vidéos MP4 et captures défilantes, avec un éditeur d'annotations.
Pensé pour remplacer Snagit au quotidien : un raccourci, une sélection, et la capture est copiée, annotée et rangée dans l'historique.

Construit avec [Tauri 2](https://tauri.app) (Rust + WebView2), React 19 et TypeScript. L'interface est en français et en anglais et suit la langue de Windows.

<p align="center">
  <img src="docs/images/history.png" alt="Historique de QuickSnag avec les boutons Image, Défilement, GIF et Vidéo" width="720">
</p>

<p align="center">
  <a href="../../releases/latest/download/QuickSnag-setup.exe">
    <img src="docs/images/download-button.svg" alt="Télécharger QuickSnag pour Windows" width="360">
  </a>
</p>

## En bref

- **Image, défilement, GIF ou vidéo** : sélection d'une zone, d'une fenêtre ou d'un élément sous la souris.
- **Capture défilante** : la zone qui a un ascenseur est détectée, elle défile toute seule et les morceaux sont recollés.
- **Texte (OCR)** : copie le texte d'une zone ou d'une capture, hors ligne, avec le moteur de Windows. Dans l'éditeur, l'outil Sélection montre le texte de l'image, ou celui d'un cadre tracé dessus.
- **Épinglage** : une capture reste affichée au-dessus des autres fenêtres.
- **Clics et découpe** : zoom et cercles sur les clics pendant un enregistrement, découpe du début et de la fin des vidéos.
- **Éditeur d'annotations** : flèches, formes, textes, bulles, numéros d'étape, flou, surligneur, recadrage, quatre niveaux d'ombre, styles enregistrables. Les captures ouvertes s'affichent en vignettes.
- **Historique** des captures (50 par défaut), copie automatique dans le presse-papiers, dossier au choix.
- **Raccourcis** configurables, mise à l'échelle et taille maximale, curseur inclus ou non.
- **Synchronisation** des réglages et des styles entre PC via OneDrive, Google Drive ou Dropbox.
- **Mises à jour intégrées** depuis les versions GitHub.

## Captures d'écran

| Éditeur d'annotations | Réglages |
|---|---|
| <img src="docs/images/editor.png" alt="Éditeur avec numéros d'étape, rectangle, texte, flèche et flou" width="420"> | <img src="docs/images/settings.png" alt="Réglages de capture" width="420"> |

Les captures d'écran utilisent une page et un historique d'exemple.

## Lancer / compiler

```powershell
cd quicksnag
npm install
npm run tauri dev      # développement
npm run tauri build    # installateur NSIS dans src-tauri/target/release/bundle/nsis/
```

Tests : `cd quicksnag/src-tauri; cargo test` et `cd quicksnag; npx tsc --noEmit`.

Pour compiler l'installateur en local, la clé de signature des mises à jour doit être fournie :
`$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw $HOME\.tauri\quicksnag.key; $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""`.

## Publier une version

Les versions sont compilées par GitHub Actions et signées pour que la mise à jour intégrée puisse les vérifier.

1. Changer la version dans `quicksnag/src-tauri/tauri.conf.json`, `quicksnag/src-tauri/Cargo.toml` et `quicksnag/package.json`.
2. Valider, puis pousser une étiquette : `git tag v0.1.1; git push origin v0.1.1`.
3. Le workflow `.github/workflows/release.yml` compile l'installateur et publie la release avec `latest.json`.

L'application vérifie les mises à jour 15 s après le démarrage puis toutes les heures : un bandeau apparaît dans la fenêtre,
une entrée « Mettre à jour vers la version X » s'ajoute au menu de la zone de notification, et Réglages > Mises à jour permet
de vérifier à la main. Le dépôt doit contenir les secrets `TAURI_SIGNING_PRIVATE_KEY` (contenu de `~/.tauri/quicksnag.key`)
et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (un espace : pas de mot de passe). La clé privée ne doit jamais être dans le dépôt.

## Utilisation

- Raccourci par défaut : **Alt+Maj+S** (configurable). Raccourcis séparés optionnels pour Image / GIF / Vidéo / Défilement.
- À l'appui, l'écran est figé. Survol = fenêtre ou élément sous la souris (molette pour monter/descendre d'un niveau), glisser = zone libre.
  Entrée valide, Échap ou clic droit annule.
- Mode « Demander » : choix Image (I), GIF (G), Vidéo (V), Défilement (S), Texte (T), Épingler (P).
- Enregistrement : barre flottante avec pause, annuler, arrêter. Le raccourci global arrête aussi l'enregistrement.
- Défilement : la zone défile toute seule (molette simulée) et les morceaux sont recollés. Échap arrête.
- Icône de la zone de notification : clic gauche = historique.

## Fonctionnalités

- Image PNG ou JPG (qualité réglable), GIF (NeuQuant multithread, images identiques fusionnées), MP4 H.264 (Media Foundation, aucune dépendance).
- GIF et vidéo : tailles prédéfinies (HD, Full HD, QHD, 4K, carré, vertical), cadre à déplacer et redimensionner, puis compte à rebours 3, 2, 1 (avec bips, désactivables) avant l'enregistrement. Une fois l'enregistrement terminé, le cadre reste prêt pour une nouvelle séquence. La dernière zone enregistrée est reproposée, au même endroit et sur le même écran.
- Vidéo : son de l'ordinateur et du micro, au choix depuis la barre d'enregistrement ou les réglages, avec choix du micro (WASAPI, AAC stéréo, calé sur l'image).
- Clics : cercle, anneau ou halo à chaque clic (3 intensités) et zoom (×1,12, ×1,25 ou ×1,5) qui suit la souris puis se relâche après 2,5 s, au choix depuis la barre d'enregistrement ou les réglages (GIF et vidéo).
- Découpe d'une vidéo depuis l'historique : l'extrait est réencodé et enregistré comme nouvelle capture, l'original est gardé.
- Capture épinglée : glisser pour déplacer, molette pour la taille, Ctrl + molette pour l'opacité, double-clic pour fermer, clic droit pour le menu.
- Curseur inclus ou non (séparément pour images et vidéos).
- Mise à l'échelle en % (largeur/hauteur, liées ou non) puis taille maximale qui garde les proportions.
- Copie automatique dans le presse-papiers (image, ou fichier pour GIF/MP4), ouverture automatique dans l'éditeur.
- Historique (50 éléments par défaut, les plus anciens sont supprimés du disque), dossier de capture au choix.
- Éditeur : flèche, ligne, rectangle, ellipse, texte, bulle, surligneur, numéro d'étape, flou (pixellisation), crayon, recadrage.
  Annuler/rétablir, zoom, styles personnalisés enregistrables. L'original est conservé (`*.original.png`) et les annotations restent modifiables (`*.annotations.json`).
- Synchronisation des réglages et styles via un dossier OneDrive / Google Drive / Dropbox, comme WinPaste :
  chaque PC écrit son propre fichier `QuickSnag-Sync/devices/<id>.json`, les réglages les plus récents gagnent, les styles sont fusionnés.

## Organisation du code

| Fichier | Rôle |
|---|---|
| `src-tauri/src/lib.rs` | État, commandes Tauri, fenêtres, raccourcis, zone de notification, protocole `snap://` |
| `capture.rs` | Capture GDI, curseur, liste des fenêtres, éléments UI Automation |
| `record.rs` | Enregistrement GIF / MP4 |
| `clicks.rs` | Relevé des clics, zoom et cercles pendant un enregistrement |
| `trim.rs` | Découpe des vidéos |
| `ocr.rs`, `pin.rs` | Lecture du texte, captures épinglées |
| `scroll.rs` | Capture défilante et recollage |
| `history.rs`, `settings.rs`, `sync.rs`, `clip.rs`, `i18n.rs` | Historique, réglages, synchro, presse-papiers, traductions du menu |
| `src/Overlay.tsx` | Sélection de zone |
| `src/RecBar.tsx` | Barre d'enregistrement et notifications |
| `src/Pin.tsx`, `src/Trim.tsx` | Capture épinglée, découpe d'une vidéo |
| `src/Editor.tsx` | Éditeur Konva |
| `src/History.tsx`, `src/SettingsPanel.tsx`, `src/MainWindow.tsx` | Fenêtre principale |
| `src/i18n.ts` | Textes FR / EN |

Icône : `quicksnag/src-tauri/icon-src/icon.svg`, à convertir avec `npx tauri icon` ; images de l'installateur : `icon-src/installer-art.ps1`.

Données : `%APPDATA%\com.quicksnag.app` (réglages, styles, historique) ; captures par défaut dans `%LOCALAPPDATA%\com.quicksnag.app\Captures`.

## Limites connues

- Pas de signature de code Authenticode (SmartScreen avertira à l'installation).
- Écrans avec des mises à l'échelle différentes : testé seulement sur 3 écrans à 150 %.
- Capture défilante : difficile sur les pages à fond animé ou translucide, et sur les applications qui ne défilent pas à la molette.
