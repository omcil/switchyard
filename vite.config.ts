import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5199, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  // WebView2 updates itself, so there is no old browser to support.
  build: { target: "chrome120", modulePreload: { polyfill: false }, reportCompressedSize: false },
});
