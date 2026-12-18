import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Une seule page : chaque fenêtre (historique, sélection, éditeur, barre d'enregistrement)
// choisit son écran d'après le fragment d'URL (#overlay, #editor, #recbar).
export default defineConfig(() => ({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1430,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**"] },
  },
}));
