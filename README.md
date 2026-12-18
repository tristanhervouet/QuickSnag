# QuickSnag

Capture d'écran pour Windows : images, GIF animés, vidéos MP4 et captures défilantes, avec un éditeur d'annotations.
Même technologie que WinPaste : **Tauri 2 (Rust) + React 19 + TypeScript + Vite**, design « Aurora ».
Interface en français et en anglais (langue de Windows par défaut).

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

- Raccourci par défaut : **Alt+Maj+S** (configurable). Raccourcis séparés optionnels pour Image / GIF / Vidéo.
- À l'appui, l'écran est figé. Survol = fenêtre ou élément sous la souris (molette pour monter/descendre d'un niveau), glisser = zone libre.
  Entrée valide, Échap ou clic droit annule.
- Mode « Demander » : choix Image (I), GIF (G), Vidéo (V), Défilement (S).
- Enregistrement : barre flottante avec pause, annuler, arrêter. Le raccourci global arrête aussi l'enregistrement.
- Défilement : la zone défile toute seule (molette simulée) et les morceaux sont recollés. Échap arrête.
- Icône de la zone de notification : clic gauche = historique.

## Fonctionnalités

- Image PNG ou JPG (qualité réglable), GIF (NeuQuant multithread, images identiques fusionnées), MP4 H.264 (Media Foundation, aucune dépendance).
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
| `scroll.rs` | Capture défilante et recollage |
| `history.rs`, `settings.rs`, `sync.rs`, `clip.rs`, `i18n.rs` | Historique, réglages, synchro, presse-papiers, traductions du menu |
| `src/Overlay.tsx` | Sélection de zone |
| `src/RecBar.tsx` | Barre d'enregistrement et notifications |
| `src/Editor.tsx` | Éditeur Konva |
| `src/History.tsx`, `src/SettingsPanel.tsx`, `src/MainWindow.tsx` | Fenêtre principale |
| `src/i18n.ts` | Textes FR / EN |

Données : `%APPDATA%\com.quicksnag.app` (réglages, styles, historique) ; captures par défaut dans `%LOCALAPPDATA%\com.quicksnag.app\Captures`.

## Limites connues

- Icône provisoire (`quicksnag/design/make_icon.py`).
- Pas de signature de code Authenticode (SmartScreen avertira à l'installation).
- Écrans avec des mises à l'échelle différentes : testé seulement sur 3 écrans à 150 %.
- Capture défilante : difficile sur les pages à fond animé ou translucide, et sur les applications qui ne défilent pas à la molette.
