/** Prova das telas da SAA-257: cada cena do roteiro, com respostas interceptadas e nenhum servidor atrás. */
import { expect, test } from "@playwright/test";
import { ORG } from "./saa-257-dados.mjs";
import { roteiro } from "./saa-257-roteiro.mjs";

const PREFIXO = `/api/admin/organizacoes/${ORG}`;

async function abrir(page, cena) {
  const fora = [];
  await page.route("**/api/studio/**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    let caminho = url.pathname.replace("/api/studio", "");
    if (caminho.startsWith(PREFIXO)) caminho = caminho.slice(PREFIXO.length);
    const resposta = cena.respostas[`${req.method()} ${caminho}${url.search}`] ?? cena.respostas[`${req.method()} ${caminho}`];
    if (resposta === "sem_conexao") return route.abort("connectionrefused");
    if (!resposta) fora.push(`${req.method()} ${caminho}${url.search}`);
    return route.fulfill(resposta ?? { status: 404, json: { error: "NAO_ENCONTRADO", mensagem: "Fora da prova." } });
  });
  await page.goto(cena.url);
  return fora;
}

async function passo(page, p) {
  // Com um diálogo aberto, a página de trás está inerte.
  const dialogos = page.getByRole("dialog");
  const raiz = (await dialogos.count()) > 0 ? dialogos.last() : page;
  if (p.clicar) await raiz.getByRole(p.clicar.papel, { name: p.clicar.nome }).first().click();
  if (p.preencher) await raiz.getByLabel(p.preencher.rotulo).first().fill(p.preencher.texto);
  if (p.escolher) await raiz.getByLabel(p.escolher.rotulo).first().selectOption({ label: p.escolher.opcao });
  if (p.esperar) await expect(page.getByText(p.esperar).filter({ visible: true }).first()).toBeVisible();
}

for (const cena of roteiro()) {
  test(cena.nome, async ({ page }, info) => {
    const errosDaPagina = [];
    page.on("pageerror", (e) => errosDaPagina.push(e.message));
    const fora = await abrir(page, cena);
    for (const p of cena.passos) await passo(page, p);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `capturas/${info.project.name}/${cena.nome}.png` });
    const medidas = await page.evaluate(() => {
      const estouros = [];
      if (document.documentElement.scrollWidth > window.innerWidth) estouros.push("página");
      for (const el of document.querySelectorAll("main.canvas *, [role=dialog], [role=dialog] *")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || el.closest(".sr-only") || el.closest(".toast-region")) continue;
        if (r.right > window.innerWidth + 1 || r.left < -1) estouros.push(`${el.tagName}.${el.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
      }
      const raiz = [...document.querySelectorAll("[role=dialog]")].at(-1) ?? document.querySelector("main.canvas");
      const pequenos = [...raiz.querySelectorAll("button, a[href], select, input:not([type=checkbox]):not([type=radio])")]
        .map((el) => ({ r: el.getBoundingClientRect(), n: el.getAttribute("aria-label") ?? el.textContent }))
        .filter(({ r }) => r.width > 0 && (r.width < 43.5 || r.height < 43.5))
        .map(({ r, n }) => `${n} ${Math.round(r.width)}x${Math.round(r.height)}`);
      return { estouros: estouros.slice(0, 8), pequenos };
    });
    if (fora.length) console.log(`[fora da prova] ${cena.nome}: ${[...new Set(fora)].join(", ")}`);
    // #418 = o React refez a página no navegador; acontece igual na base (job "controle"). Conta, não reprova.
    const refeita = errosDaPagina.filter((e) => e.includes("#418"));
    if (refeita.length) console.log(`[#418] ${cena.nome}`);
    expect.soft(errosDaPagina.filter((e) => !e.includes("#418")), "erro de página").toEqual([]);
    expect.soft(medidas.estouros, "rolagem lateral").toEqual([]);
    if (info.project.name !== "pc-1280") expect.soft(medidas.pequenos, "alvos menores que 44 px").toEqual([]);
  });
}
