import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.tsx";
import { skin } from "./scene/skin.ts";
import "./styles.css";
import "./desk.css";

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
skin();
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
