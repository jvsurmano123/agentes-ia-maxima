/** A base, sem as mudanças da SAA-257, também refaz a página no navegador (#418)? */
import { test } from "@playwright/test";
for (let i = 0; i < 30; i += 1) {
  test(`base ${i}`, async ({ page }) => {
    const erros = [];
    page.on("pageerror", (e) => erros.push(e.message.slice(0, 60)));
    await page.route("**/api/studio/**", (r) => r.fulfill({ status: 200, json: { status: "ok", organizacoes: [], agendamentos: [] } }));
    await page.goto(["/rotinas", "/auditoria", "/"][i % 3]);
    await page.waitForTimeout(700);
    console.log(`[controle] ${["/rotinas", "/auditoria", "/"][i % 3]} ${JSON.stringify(erros)}`);
  });
}
