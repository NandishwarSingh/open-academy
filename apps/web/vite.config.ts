import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the app runs on Vite's port and talks to the API through this proxy;
// start the server with OPEN_ACADEMY_DEV_ORIGIN=http://127.0.0.1:5173 so it lets the page in.
export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, proxy: { "/api": "http://127.0.0.1:4800" } },
  build: { outDir: "dist", emptyOutDir: true },
});
