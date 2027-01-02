import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
// Explicit extensions: Vite's native config loader (its future default) needs them.
import { resolveTestDatabase } from "./test/support/database.ts";

// `npm run test:db`: a throwaway database `<DATABASE_URL db>_test` is recreated, migrated and seeded
// by the global setup, and `<…>_test_empty` and `<…>_test_restore` are recreated and migrated only
// (the setup wizard tests start from an empty book; the backup test restores into the other one).
// Without DATABASE_URL every database test is skipped. The ones of the API run here too: they use the
// same database, one file at a time.
const database = resolveTestDatabase();

// An app of one feature has no API tests.
const files = ["test", "../api/test", "../../apps/api/test"]
  .filter((dir) => existsSync(resolve(import.meta.dirname, dir)))
  .flatMap((dir) =>
    readdirSync(resolve(import.meta.dirname, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".db.test.ts"))
      .map((file) => dir + "/" + file),
  );
// Loading the modules again for each file took longer than the tests. Only the files that replace
// modules need their own copy.
const mocking = files.filter((file) =>
  /\bvi\.(mock|doMock)\(/.test(readFileSync(resolve(import.meta.dirname, file), "utf8")),
);
const project = (name: string, include: string[], isolate: boolean, groupOrder: number) => ({
  test: {
    name,
    include,
    isolate,
    setupFiles: ["test/support/fresh-database.ts"],
    sequence: { groupOrder },
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    env: database
      ? {
          DATABASE_URL: database.testUrl,
          NIHO_FINANCE_MAIN_DATABASE_URL: database.mainUrl,
          NIHO_FINANCE_EMPTY_DATABASE_URL: database.emptyUrl,
          NIHO_FINANCE_RESTORE_DATABASE_URL: database.restoreUrl,
        }
      : {},
  },
});

export default defineConfig({
  test: {
    globalSetup: ["test/support/global-setup.ts"],
    fileParallelism: false,
    projects: [
      project(
        "db",
        files.filter((file) => !mocking.includes(file)),
        false,
        0,
      ),
      project("db-mock", mocking, true, 1),
    ].filter(({ test }) => test.include.length > 0),
  },
});
