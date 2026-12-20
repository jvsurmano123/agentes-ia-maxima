import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // No CI, lista cada teste no log para provar que os 7 blocos de Postgres rodaram (0 pulados).
    reporters: process.env.CI ? ["verbose"] : ["default"],
  },
});
