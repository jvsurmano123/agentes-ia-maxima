// @vitest-environment jsdom
/** PROVA QA (SAA-237), NÃO MERGEAR. A página real de Rotinas, o cliente real da API e só a rede trocada. */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgendamentoResponse } from "@maxima/shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RotinasPage from "../app/rotinas/page";
import { OrgContext, type OrgContextValue } from "../components/OrgContext";
import { ProvedorNavegacaoMovel } from "../components/NavegacaoMovel";
import { ToastProvider } from "../components/Toast";
import { formDeAgendamento, montarCorpoRotina } from "../lib/rotinas";

const ORG = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const MENSAGEM = "Esta ação exige Nível de Permissão 4 nesta Organização; o seu é 3.";
const ROTINA = {
  id: ID, organizationId: ORG, agentId: "fazenda-campo-rotina", sopId: null, cronExpr: "0 7 * * *", timezone: "America/Sao_Paulo",
  payload: { destino: { tipo: "grupo_da_area" } }, ativo: false, modoEnvio: "real", modoAlteradoPor: null, modoAlteradoEm: null,
  ultimaExecucaoEm: null, criadoEm: "2026-12-01T00:00:00.000Z",
} as unknown as AgendamentoResponse;

(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let raiz: Root;
let escritas: Array<{ metodo: string; url: string; corpo: unknown }>;

const responder = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
const assentar = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));
const el = <T extends Element = HTMLElement>(seletor: string) => {
  const achado = document.querySelector<T>(seletor);
  if (!achado) throw new Error(`QA: não achei ${seletor} em ${document.body.textContent}`);
  return achado;
};
const botao = (texto: string) => {
  const achado = [...document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim().startsWith(texto)).at(-1);
  if (!achado) throw new Error(`QA: não achei o botão ${texto}`);
  return achado;
};
const clicar = async (alvo: HTMLElement) => {
  await act(async () => alvo.click());
  await assentar();
};
const alertas = () => [...document.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? "");

beforeEach(async () => {
  escritas = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const metodo = init?.method ?? "GET";
    if (metodo !== "GET") {
      escritas.push({ metodo, url: String(url), corpo: init?.body ? JSON.parse(String(init.body)) : undefined });
      return responder({ error: "NIVEL_INSUFICIENTE", mensagem: MENSAGEM }, 403);
    }
    if (String(url).endsWith("/agendamentos")) return responder({ agendamentos: [ROTINA] });
    return responder({ error: "NAO_ENCONTRADO", mensagem: "sem dado de teste" }, 404);
  });
  document.body.innerHTML = '<div id="raiz"></div>';
  raiz = createRoot(el("#raiz"));
  const org = { activeOrg: { id: ORG, slug: "org-teste", nome: "Org de teste", tipo: "cliente", ativa: true }, activeOrgId: ORG, organizacoes: [], source: "live", healthSource: "live" };
  await act(async () => raiz.render(createElement(OrgContext.Provider, { value: org as unknown as OrgContextValue }, createElement(ProvedorNavegacaoMovel, null, createElement(ToastProvider, null, createElement(RotinasPage))))));
  await assentar();
});
afterEach(async () => {
  await act(async () => raiz.unmount());
  vi.unstubAllGlobals();
});

/** A tela segue de pé, com a rotina intacta, e mostra o texto do servidor. */
function telaInteira() {
  expect(alertas().some((a) => a.includes(MENSAGEM) && a.includes("NIVEL_INSUFICIENTE") && a.includes("403"))).toBe(true);
  expect(el(`[data-agendamento-id="${ID}"]`).className).toContain("is-dim");
  expect(botao("Nova rotina").disabled).toBe(false);
}

describe("QA SAA-237 · tela de Rotinas com 403", () => {
  it("SAA-237 QA-W1: religar", async () => {
    const chave = el<HTMLButtonElement>(`[data-agendamento-id="${ID}"] [role="switch"]`);
    await clicar(chave);
    expect(escritas).toMatchObject([{ metodo: "PUT", corpo: { ativo: true } }]);
    telaInteira();
    expect(chave.getAttribute("aria-checked")).toBe("false");
    expect(chave.disabled).toBe(false);
  });

  it("SAA-237 QA-W2: executar", async () => {
    await clicar(botao("Executar"));
    expect(escritas).toMatchObject([{ metodo: "POST", url: expect.stringMatching(/\/executar$/) }]);
    telaInteira();
    expect(document.body.textContent).toContain("A execução falhou");
  });

  it("SAA-237 QA-W3: apagar mantém a linha e o diálogo", async () => {
    await clicar(botao("Apagar Rotina"));
    await clicar(botao("Apagar rotina"));
    expect(escritas).toMatchObject([{ metodo: "DELETE" }]);
    telaInteira();
    expect(botao("Cancelar").disabled).toBe(false);
  });

  it("SAA-237 QA-W4: editar mantém o formulário aberto", async () => {
    await clicar(botao("Editar Rotina"));
    await clicar(botao("Salvar alterações"));
    expect(escritas).toMatchObject([{ metodo: "PUT", corpo: { cronExpr: "0 7 * * *" } }]);
    telaInteira();
    expect(botao("Salvar alterações").disabled).toBe(false);
  });

  it("SAA-237 QA-W5: criar mantém o formulário aberto", async () => {
    await clicar(botao("Nova rotina"));
    const agente = el<HTMLSelectElement>("#rotina-agente");
    const opcao = [...agente.options].find((o) => o.value)!;
    await act(async () => {
      agente.value = opcao.value;
      agente.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await clicar(botao("Criar rotina"));
    expect(escritas).toMatchObject([{ metodo: "POST", url: expect.stringMatching(/\/agendamentos$/), corpo: { agentId: opcao.value } }]);
    telaInteira();
    expect(botao("Criar rotina").disabled).toBe(false);
  });
});

describe("QA SAA-237 · salvar o formulário sem mudar nada", () => {
  it.each([
    ["destino do contrato", { payload: { foco: "sal", destino: { tipo: "grupo_da_area" } } }, true],
    ["formato antigo sessionId + chatId", { payload: { sessionId: "s", chatId: "c@g.us" } }, true],
    ["cobrança", { payload: { rotina: "cobranca_plano_acao", sessionId: "s" } }, true],
    ["payload sem destino", { payload: { foco: "sal" } }, false],
    ["cobrança com POP gravado", { sopId: "pop-a", payload: { rotina: "cobranca_plano_acao" } }, false],
  ] as Array<[string, Partial<AgendamentoResponse>, boolean]>)("SAA-237 QA-W6: %s", (_n, parte, igual) => {
    const gravada = { ...ROTINA, ...parte };
    const r = montarCorpoRotina(formDeAgendamento(gravada), gravada);
    if (!r.ok) throw new Error(r.erro);
    const { agentId, sopId, cronExpr, timezone, payload } = gravada;
    const { ativo: _ativo, ...corpo } = r.corpo;
    if (igual) expect(corpo).toEqual({ agentId, sopId, cronExpr, timezone, payload });
    else expect(corpo).not.toEqual({ agentId, sopId, cronExpr, timezone, payload });
  });
});
