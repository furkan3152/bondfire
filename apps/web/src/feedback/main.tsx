import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { Feedback } from "./Feedback.tsx";
import "../styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
  <StrictMode>
    <Feedback />
  </StrictMode>,
);
