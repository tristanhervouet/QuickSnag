import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "@fontsource-variable/plus-jakarta-sans";
import "./styles.css";
import MainWindow from "./MainWindow";
import Overlay from "./Overlay";
import RecBar from "./RecBar";
import RecFrame from "./RecFrame";
import Editor from "./Editor";

// Une seule page pour toutes les fenêtres : l'étiquette de la fenêtre choisit l'écran.
const label = getCurrentWindow().label;
document.body.dataset.window = label;
const screens: Record<string, React.ReactElement> = {
  main: <MainWindow />,
  overlay: <Overlay />,
  recbar: <RecBar />,
  frame: <RecFrame />,
  editor: <Editor />,
};

// Pas de menu contextuel du navigateur (sauf dans les champs de saisie).
window.addEventListener("contextmenu", (e) => {
  const el = e.target as HTMLElement;
  if (!el.closest("input, textarea")) e.preventDefault();
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{screens[label] ?? <MainWindow />}</React.StrictMode>,
);
