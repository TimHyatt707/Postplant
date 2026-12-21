import { defineConfig } from "vitest/config";

// The service's tests only: match-bot/ (a submodule) runs its own with node --test.
export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
