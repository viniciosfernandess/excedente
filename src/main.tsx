import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./presentation/App";
// Cascade order matters: the stage styles (04-06) adjust the software's.
import "./base.css";
import "./presentation/map.css";
import "./software/software.css";
import "./presentation/stages.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
