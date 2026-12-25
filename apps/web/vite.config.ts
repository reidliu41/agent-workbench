import path from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const serverHost = process.env.AGENT_WORKBENCH_SERVER_HOST ?? "127.0.0.1";
const serverPort = process.env.AGENT_WORKBENCH_SERVER_PORT ?? "3031";

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
    dedupe: ["react", "react-dom"],
  },
  server: {
    host: process.env.AGENT_WORKBENCH_WEB_HOST ?? "127.0.0.1",
    port: Number(process.env.AGENT_WORKBENCH_WEB_PORT ?? "5173"),
    proxy: {
      "/api": `http://${serverHost}:${serverPort}`,
      "/ws": {
        target: `ws://${serverHost}:${serverPort}`,
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("@xterm/")) return "vendor-xterm";
          if (
            id.includes("@madronis/") ||
            id.includes("@radix-ui/") ||
            id.includes("lucide-react")
          ) {
            return "vendor-ui";
          }
          return undefined;
        },
      },
    },
  },
});
