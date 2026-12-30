import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  test: {
    environment: "jsdom",
    // Component/axe rendering and temp-directory teardown in upstream-sync-security.test.ts can exceed default 5s/10s timeouts on 2-vCPU CI runners.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globals: false,
    setupFiles: ["./src/testing/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
