import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/replay/",
  plugins: [react()],
  worker: { format: "es" },
  build: {
    target: "es2022",
    outDir: "../ui/replay",
    emptyOutDir: true,
  },
});
