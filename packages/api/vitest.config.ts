import { defineConfig } from "vitest/config";

// Unit tests only. The database tests (*.db.test.ts) run with the ones of packages/db, on the same
// throwaway database (`npm run test:db`, packages/db/vitest.db.config.ts).
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.db.test.ts", "**/node_modules/**"],
  },
});
