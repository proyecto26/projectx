import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["prisma/**/*.test.ts", "test/**/*.test.ts"],
    exclude: ["test/**/*.integration.test.ts"],
  },
});
