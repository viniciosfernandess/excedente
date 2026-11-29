import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Stage 06 live runs: the Python server (engine/live/server.py) answers /api in development too.
  server: { proxy: { "/api": "http://localhost:8787" } },
  build: {
    rollupOptions: {
      // Two products: the ONS console (presentation) and the client portal, a separate app.
      input: { main: "index.html", cliente: "cliente.html" },
    },
  },
});
