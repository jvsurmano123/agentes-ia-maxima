import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Os 7 arquivos dividem o mesmo Postgres de serviço no CI e disputam CPU com os demais
    // pacotes do `pnpm -r test`. Em pico de carga no runner, hooks e testes passaram dos
    // limites padrão (10s/5s); rodar um arquivo por vez e dar folga aos limites absorve o
    // pico sem esconder travamento real (o job segue limitado a 15 min).
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // No CI, lista cada teste no log para provar que os 7 blocos de Postgres rodaram (0 pulados).
    reporters: process.env.CI ? ["verbose"] : ["default"],
  },
});
