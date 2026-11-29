import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ClientApp } from "./ClientApp";
import "./client.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <ClientApp />
  </StrictMode>,
);
