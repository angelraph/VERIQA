import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // api.test.ts builds a fresh SQLite database with `prisma db push` first,
    // which can take longer than the 10s default on a slow machine.
    hookTimeout: 120_000,
  },
});
