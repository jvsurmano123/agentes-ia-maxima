import { defineConfig } from "@playwright/test";

const base = { baseURL: "http://127.0.0.1:3001", locale: "pt-BR", timezoneId: "America/Sao_Paulo", trace: "off" };
export default defineConfig({
  testDir: ".",
  timeout: 45_000,
  workers: 2,
  retries: 0,
  reporter: [["list"]],
  projects: [
    { name: "celular-390", use: { ...base, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
    { name: "pc-1280", use: { ...base, viewport: { width: 1280, height: 800 } } },
    { name: "minimo-320", use: { ...base, viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true } },
  ],
});
