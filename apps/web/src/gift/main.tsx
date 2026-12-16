import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { Gift } from "./Gift.tsx";
import "../styles.css";
import { installTextures } from "../scene/art.ts";

installTextures();
const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
  <StrictMode>
    <Gift />
  </StrictMode>,
);
