/** Prova da tela de Rotinas: respostas interceptadas, dados fictícios, nenhum servidor atrás. */
import { expect, test } from "@playwright/test";

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const GRUPO = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const SEGREDO = "TEXTO-SO-DA-PREVIA";
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;

const agente = (agentId, nome) => ({
  id: agentId, nome, tier: 2, front: "cliente", status: "ativo", descricao: "Exemplo",
});
const rotina = (n, extra) => ({
  id: id(n), organizationId: ORG, agentId: "fazenda-pdca-resultado", sopId: null, cronExpr: "0 8 * * 1-5", timezone: "America/Sao_Paulo",
  payload: { rotina: "cobranca_plano_acao" }, ativo: true, modoEnvio: "bloqueada", ultimaExecucaoEm: null, versao: `v1-${n}`, ...extra,
});
const ROTINAS = () => [
  rotina(1),
  rotina(2, { agentId: "fazenda-confinamento", cronExpr: "0 7 * * *", sopId: "leitura-de-cocho", payload: { destino: { tipo: "grupo", grupoId: GRUPO } }, modoEnvio: "simulacao", ultimaExecucaoEm: "2026-12-20T10:00:00.000Z" }),
  rotina(3, { agentId: "fazenda-confinamento", cronExpr: "0 17 * * 5", payload: { destino: { tipo: "grupo_da_area" } }, modoEnvio: "real", ultimaExecucaoEm: "2026-12-18T20:00:00.000Z" }),
  rotina(4, { cronExpr: "0 9 * * 1", modoEnvio: "real", ativo: false }),
];
const PREVIA = {
  ok: true, correlationId: "cron-previa:exemplo", resumo: null,
  mensagens: [
    { para: "***1234", titulo: "Pessoa Exemplo Um", canal: "privado", texto: `Bom dia! Você tem 2 ações do Plano de Ação para hoje:\n\n1. Conferir o estoque de núcleo (venceu ontem)\n2. Pesar o lote 14 (vence hoje)\n\nMe avise quando terminar. ${SEGREDO}` },
    { para: "grupo:***5678", titulo: "Pecuária", canal: "grupo", texto: "Resumo da semana: consumo médio de 9,8 kg de matéria seca por cabeça.\nRelatório: https://exemplo.invalid/relatorios/semana-51/confinamento-lote-14-resumo-completo-com-endereco-bem-comprido" },
    { para: "***9012", titulo: null, canal: "privado", texto: "Bom dia! A ação “Revisar bebedouros do piquete 3” está atrasada há 4 dias." },
  ],
};

/** Servidor falso: guarda cada chamada e devolve o que `respostas` mandar. */
async function abrir(page, respostas = {}) {
  const estado = { rotinas: ROTINAS(), chamadas: [], respostas };
  await page.route("**/api/studio/**", async (route) => {
    const req = route.request();
    const caminho = new URL(req.url()).pathname.replace("/api/studio", "");
    const corpo = req.postData() ? JSON.parse(req.postData()) : undefined;
    const responder = (json, status = 200) => route.fulfill({ status, json });
    const acao = /\/agendamentos\/([^/]+)\/(previa|simular|executar|modo-envio)$/.exec(caminho);
    if (acao) {
      const alvo = estado.rotinas.find((r) => r.id === acao[1]);
      estado.chamadas.push({ acao: acao[2], id: acao[1], corpo });
      const feita = await estado.respostas[acao[2]]?.({ alvo, corpo, estado });
      if (feita) return responder(feita.json, feita.status);
      if (acao[2] === "previa") return responder({ ...PREVIA, versao: alvo.versao });
      if (acao[2] === "simular") return responder({ ok: true, versao: alvo.versao, correlationId: "c", mensagens: 3, caracteres: 1284 });
      if (acao[2] === "modo-envio") {
        alvo.modoEnvio = corpo.modoEnvio;
        return responder(alvo);
      }
      return responder({ ok: true, agendamento: alvo, correlationId: "cron-manual:exemplo", texto: "3 mensagens entregues.", latencyMs: 18400, executadoEm: "2026-12-21T12:00:00.000Z" });
    }
    if (caminho === "/health") return responder({ status: "ok" });
    if (caminho === "/api/admin/organizacoes") return responder({ organizacoes: [{ id: ORG, slug: "fazenda-exemplo", nome: "Fazenda Exemplo", tipo: "cliente", ativa: true, criadoEm: "2026-01-01T00:00:00.000Z" }] });
    if (caminho.endsWith("/agendamentos")) return responder({ agendamentos: estado.rotinas });
    if (caminho.endsWith("/agentes")) return responder({ agentes: [agente("fazenda-pdca-resultado", "PDCA e Resultado"), agente("fazenda-confinamento", "Confinamento")] });
    if (caminho.endsWith("/skills")) return responder({ skills: [] });
    if (caminho.endsWith("/usuarios")) return responder({ usuarios: [] });
    if (caminho.endsWith("/whatsapp/grupos")) return responder({ grupos: [{ id: GRUPO, organizationId: ORG, wahaGroupId: "exemplo", nome: "Pecuária", ativo: true, configurado: true, areas: [], areasNomes: [] }] });
    if (caminho.endsWith("/telas-vermelhas")) return responder({ telas: [] });
    return responder({ error: "NAO_ENCONTRADO", mensagem: "Fora da prova." }, 404);
  });
  await page.goto("/rotinas");
  await expect(page.locator(`[data-agendamento-id="${id(1)}"]`)).toBeVisible();
  return estado;
}

const linha = (page, n) => page.locator(`[data-agendamento-id="${id(n)}"]`);
const verPrevia = (page, n) => linha(page, n).getByRole("button", { name: /^Ver prévia/ });
const dialogo = (page, name) => page.getByRole("dialog", name ? { name } : undefined);
const ehCelular = (page) => page.viewportSize().width < 821;

/** Captura + checagens que valem para toda tela: sem rolagem lateral e alvos de 44 px no celular. */
async function foto(page, info, nome) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path: `capturas/${info.project.name}/${nome}.png` });
  const estouros = await page.evaluate(() => {
    const ruins = [];
    if (document.documentElement.scrollWidth > window.innerWidth) ruins.push("página");
    for (const el of document.querySelectorAll("main.canvas *, [role=dialog], [role=dialog] *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || el.closest(".sr-only") || el.closest(".toast-region")) continue;
      if (r.right > window.innerWidth + 1 || r.left < -1) ruins.push(`${el.tagName}.${el.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1) ruins.push(`rola: ${el.tagName}.${el.className}`);
    }
    return ruins;
  });
  expect(estouros, `${nome}: rolagem lateral`).toEqual([]);
  const barra = await page.evaluate(() => {
    const b = document.querySelector(".view-bar");
    const cortado = [...document.querySelectorAll(".topbar [aria-current=page]")].some((el) => el.scrollWidth > el.clientWidth + 1);
    return { passa: b.scrollHeight - b.clientHeight, cortado };
  });
  expect(barra, `${nome}: barra e título inteiros`).toEqual({ passa: 0, cortado: false });
  if (!ehCelular(page)) return;
  const pequenos = await page.evaluate(() => {
    const raiz = document.querySelector("[role=dialog]") ?? document.querySelector("main.canvas");
    return [...raiz.querySelectorAll("button, a[href], select, input")]
      .map((el) => ({ r: el.getBoundingClientRect(), n: el.getAttribute("aria-label") ?? el.textContent }))
      .filter(({ r }) => r.width > 0 && (r.width < 43.5 || r.height < 43.5))
      .map(({ r, n }) => `${n} ${r.width}x${r.height}`);
  });
  expect(pequenos, `${nome}: alvos menores que 44 px`).toEqual([]);
}

const focoDentro = (page) => page.evaluate(() => [...document.querySelectorAll("[role=dialog]")].at(-1)?.contains(document.activeElement) ?? false);

test("lista com os três estados de envio", async ({ page }, info) => {
  await abrir(page);
  await expect(linha(page, 1).getByText("Envio bloqueado")).toBeVisible();
  await expect(linha(page, 2).getByText("Só simulação")).toBeVisible();
  await expect(linha(page, 3).getByText("Envio liberado")).toBeVisible();
  await expect(linha(page, 4).getByText("Rotina pausada: não roda no horário.")).toBeVisible();
  await expect(linha(page, 1).getByRole("button", { name: /^Bloquear/ })).toHaveCount(0);
  await foto(page, info, "01-lista");
  await linha(page, 4).scrollIntoViewIfNeeded();
  await foto(page, info, "01b-lista-fim");
  await page.setViewportSize({ width: 320, height: 640 });
  await foto(page, info, "01c-lista-320");
});

test("tema escuro", async ({ page }, info) => {
  await page.addInitScript(() => {
    for (const chave of ["maxima.admin.theme"]) localStorage.setItem(chave, "dark");
  });
  await abrir(page);
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await foto(page, info, "02-lista-escuro");
  await verPrevia(page, 1).click();
  await expect(dialogo(page).getByText(SEGREDO)).toBeVisible();
  await foto(page, info, "02b-previa-escuro");
});

test("prévia: carregando, mensagens, foco, Tab, Esc e texto que some", async ({ page }, info) => {
  let soltar;
  const espera = new Promise((r) => { soltar = r; });
  await abrir(page, { previa: () => espera });
  await verPrevia(page, 1).click();
  await expect(dialogo(page).getByText("Montando a prévia…")).toBeVisible();
  expect(await focoDentro(page)).toBe(true);
  await foto(page, info, "03-previa-carregando");
  soltar();
  await expect(dialogo(page).getByText(SEGREDO)).toBeVisible();
  await expect(dialogo(page).getByText("Grupo com final 5678")).toBeVisible();
  await expect(dialogo(page).getByText("Privado com final 1234")).toBeVisible();
  await expect(dialogo(page).getByRole("status")).toHaveText("Prévia pronta. 3 mensagens.");
  await foto(page, info, "04-previa-mensagens");
  for (const tecla of ["Tab", "Shift+Tab"]) for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press(tecla);
    expect(await focoDentro(page), `${tecla} ${i}`).toBe(true);
  }
  const guardado = () => page.evaluate(async () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, "caches" in window ? await caches.keys() : [], indexedDB.databases ? await indexedDB.databases() : []]));
  expect(await guardado()).not.toContain(SEGREDO);
  await page.keyboard.press("Escape");
  await expect(dialogo(page)).toHaveCount(0);
  await expect(verPrevia(page, 1)).toBeFocused();
  expect(await guardado()).not.toContain(SEGREDO);
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain(SEGREDO);
});

test("prévia vazia avisa na confirmação", async ({ page }, info) => {
  await abrir(page, { previa: ({ alvo }) => ({ json: { ...PREVIA, versao: alvo.versao, mensagens: [], resumo: "Nenhuma ação vence hoje." } }) });
  await verPrevia(page, 1).click();
  await expect(dialogo(page).getByText("Nada a enviar agora")).toBeVisible();
  await foto(page, info, "05-previa-vazia");
  await dialogo(page).getByRole("button", { name: "Liberar envio" }).click();
  await expect(dialogo(page).getByText(/ainda não viu um exemplo/)).toBeVisible();
  await foto(page, info, "05b-previa-vazia-confirmacao");
});

test("prévia com erro não oferece liberar", async ({ page }, info) => {
  await abrir(page, { previa: ({ alvo }) => ({ json: { ok: false, versao: alvo.versao, correlationId: "c", mensagens: [], resumo: null, erro: "Nenhum grupo ativo atende a área deste agente." } }) });
  await verPrevia(page, 1).click();
  await expect(dialogo(page).getByText("Nenhum grupo ativo atende a área deste agente.")).toBeVisible();
  await expect(dialogo(page).getByRole("button", { name: /Liberar|Só simular/ })).toHaveCount(0);
  await foto(page, info, "06-previa-erro");
});

test("liberar manda a versão da prévia", async ({ page }, info) => {
  const estado = await abrir(page);
  await verPrevia(page, 1).click();
  await dialogo(page).getByRole("button", { name: "Liberar envio" }).click();
  await expect(dialogo(page, "Liberar o envio desta rotina?")).toBeVisible();
  await expect(dialogo(page).getByText(SEGREDO)).toHaveCount(0);
  expect(await focoDentro(page)).toBe(true);
  expect(estado.chamadas.filter((c) => c.acao === "modo-envio")).toEqual([]);
  await foto(page, info, "07-confirmar-liberacao");
  await dialogo(page).getByRole("button", { name: "Liberar envio" }).click();
  await expect(linha(page, 1).getByText("Envio liberado")).toBeVisible();
  expect(estado.chamadas.at(-1)).toEqual({ acao: "modo-envio", id: id(1), corpo: { modoEnvio: "real", versao: "v1-1" } });
  await expect(verPrevia(page, 1)).toBeFocused();
  await foto(page, info, "07b-liberada");
});

test("409 não libera e pede outra prévia, que leva a versão nova", async ({ page }, info) => {
  let recusas = 0;
  const estado = await abrir(page, {
    "modo-envio": ({ alvo }) => {
      if (recusas > 0) return undefined;
      recusas += 1;
      alvo.versao = "v2-1";
      alvo.cronExpr = "0 9 * * 1";
      return { status: 409, json: { error: "CONFLITO", mensagem: "A rotina mudou." } };
    },
  });
  await verPrevia(page, 1).click();
  await dialogo(page).getByRole("button", { name: "Liberar envio" }).click();
  await dialogo(page).getByRole("button", { name: "Liberar envio" }).click();
  await expect(dialogo(page).getByText("A rotina mudou depois da sua revisão")).toBeVisible();
  await expect(dialogo(page).getByRole("button", { name: "Liberar envio" })).toHaveCount(0);
  await expect(dialogo(page).getByText(/passam a sair sozinhas/)).toHaveCount(0);
  await foto(page, info, "08-mudou-409");
  await dialogo(page).getByRole("button", { name: "Gerar outra prévia" }).click();
  await dialogo(page).getByRole("button", { name: "Liberar envio" }).click();
  await dialogo(page).getByRole("button", { name: "Liberar envio" }).click();
  await expect(linha(page, 1).getByText("Envio liberado")).toBeVisible();
  expect(estado.chamadas.filter((c) => c.acao === "modo-envio").map((c) => c.corpo.versao)).toEqual(["v1-1", "v2-1"]);
});

test("só simular no horário também leva a versão da prévia", async ({ page }, info) => {
  const estado = await abrir(page);
  await verPrevia(page, 3).click();
  await dialogo(page).getByRole("button", { name: "Só simular no horário" }).click();
  await foto(page, info, "11-confirmar-simulacao");
  await dialogo(page).getByRole("button", { name: "Deixar só em simulação" }).click();
  await expect(linha(page, 3).getByText("Só simulação")).toBeVisible();
  expect(estado.chamadas.at(-1).corpo).toEqual({ modoEnvio: "simulacao", versao: "v1-3" });
});

test("bloquear é um clique e não pede versão", async ({ page }) => {
  const estado = await abrir(page);
  await linha(page, 3).getByRole("button", { name: /^Bloquear/ }).click();
  await expect(linha(page, 3).getByText("Envio bloqueado")).toBeVisible();
  expect(estado.chamadas).toEqual([{ acao: "modo-envio", id: id(3), corpo: { modoEnvio: "bloqueada" } }]);
  await expect(verPrevia(page, 3)).toBeFocused();
});

test("executar agora: confirma, foco em Cancelar e 409 com a mensagem do servidor", async ({ page }, info) => {
  const mensagem = "Esta rotina já está em execução. Espere terminar antes de executar de novo.";
  const estado = await abrir(page, { executar: () => ({ status: 409, json: { error: "CONFLITO", mensagem } }) });
  const botao = linha(page, 2).getByRole("button", { name: /^Executar agora/ });
  await botao.click();
  await expect(dialogo(page).getByRole("button", { name: "Cancelar" })).toBeFocused();
  await foto(page, info, "09-executar-confirmar");
  await page.keyboard.press("Escape");
  await expect(botao).toBeFocused();
  expect(estado.chamadas).toEqual([]);
  await botao.click();
  await dialogo(page).getByRole("button", { name: "Executar e enviar" }).click();
  await expect(dialogo(page).getByText(mensagem)).toBeVisible();
  await foto(page, info, "09b-executar-409");
});

test("Esc fecha só o diálogo de cima", async ({ page }) => {
  let soltar;
  const espera = new Promise((r) => { soltar = r; });
  await abrir(page, { executar: () => espera });
  await linha(page, 2).getByRole("button", { name: /^Executar agora/ }).click();
  await dialogo(page).getByRole("button", { name: "Executar e enviar" }).click();
  await verPrevia(page, 1).click();
  await expect(dialogo(page).getByText(SEGREDO)).toBeVisible();
  soltar();
  await expect(dialogo(page)).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(dialogo(page)).toHaveCount(1);
  await expect(dialogo(page, "Prévia da rotina")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialogo(page)).toHaveCount(0);
});

test("simulação mostra só contagens", async ({ page }, info) => {
  await abrir(page);
  await linha(page, 1).getByRole("button", { name: /^Simular/ }).click();
  await expect(dialogo(page, "Resultado da simulação")).toContainText("3 mensagens");
  await expect(dialogo(page)).toContainText("1.284 caracteres");
  await foto(page, info, "10-simulacao");
});
