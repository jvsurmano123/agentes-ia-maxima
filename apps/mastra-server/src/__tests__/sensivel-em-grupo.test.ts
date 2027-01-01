/**
 * Conteúdo sensível não vai a grupo: cada caminho que fala em grupo roda duas vezes, com um texto comum (chega) e
 * com um sensível (não chega). As classes e os tipos de destino da porta estão em `porteiro-porta.test.ts`.
 */
import { randomBytes } from "node:crypto";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { ROTINA_COBRANCA_PLANO_ACAO, type AgendamentoResponse } from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { criarPlano } from "../metodologia/index.js";
import { createScriptedModel } from "../models/scripted-model.js";
import { createMaximaRuntime } from "../runtime.js";
import { FOLLOW_UP_WORKFLOW_ID } from "../scheduler/cron-dispatcher.js";
import { temDadoSensivel } from "../porteiro/sensivel.js";
import { respostaSensivelNoGrupo } from "../whatsapp/grupos.js";
import { criarOperador } from "./autorizacao-harness.js";

const GRUPO = "120363000000000257@g.us";
const SESSAO = "numero-interno";
const TELEFONE = "5500099990257";
const AGENTE = "fazenda-campo-rotina";
const COMUM = "Tratos e leitura de cocho organizados.";
const SENSIVEIS = {
  senha: "A senha: porteira do sistema de balança.",
  telefone: "Ligue para 5500088887777 e confirme.",
  "e-mail": "Mande para pessoa@exemplo.test hoje.",
};

let relogio: Date;
const now = () => relogio;

async function montar() {
  relogio = new Date("2099-12-17T08:00:00-03:00");
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now, cadastroInicial: true });
  const interna = (await store.createOrganizacao({ slug: "equipe", nome: "Equipe", tipo: "interna" })).id;
  const org = (await store.createOrganizacao({ slug: "fazenda", nome: "Fazenda", tipo: "cliente" })).id;
  await store.registrarSessaoWaha(interna, { sessionName: SESSAO, riskProfile: "internal" });
  const operador = await criarOperador(store, interna, 4, { [org]: 4 });
  await store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, operador.id);
  const pessoa = await store.createUsuario(org, { nome: "Ana Exemplo", telefoneWhatsapp: TELEFONE });
  const papel = await store.createPapel(org, { nome: "Gestão", nivelPermissao: 4 });
  await store.atribuirPapel(org, pessoa.id, papel.id);
  const grupo = await store.registrarGrupoWhatsapp(org, { wahaGroupId: GRUPO, nome: "Operação", sessionId: SESSAO, todasAreas: true });
  let doModelo = COMUM;
  const modelo = createScriptedModel({ modelId: "anthropic/claude-scripted", respond: () => ({ text: doModelo }) });
  const driver = new InMemoryChannelDriver({ sessions: { [SESSAO]: "internal" } });
  const fila = new InMemoryMessageQueue();
  const runtime = await createMaximaRuntime({
    config: createTestConfig({ cronTickMs: 0, rotinasModo: "real" }),
    store,
    now,
    modelResolver: { resolve: () => modelo.model, describe: () => ({ modelId: "anthropic/claude-scripted", family: "anthropic" }) },
    toolRegistry: new ToolRegistry(),
    channel: { driver, queue: fila },
    enableMemory: false,
    enableObservability: false,
    env: {},
  });
  await runtime.start();
  const app = createApp(runtime, { now });
  const pedir = async (metodo: string, caminho: string, corpo?: unknown) => {
    const res = await app.request(`/api/admin/organizacoes/${org}${caminho}`, {
      method: metodo,
      headers: { authorization: "Bearer test-admin-token", "x-operator-id": operador.login, "content-type": "application/json" },
      ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
    });
    return { status: res.status, corpo: (await res.json()) as Record<string, unknown> };
  };
  const criarRotina = async (payload = {}) => (await pedir("POST", "/agendamentos", { agentId: AGENTE, cronExpr: "0 9 * * *", payload })).corpo as unknown as AgendamentoResponse;
  return {
    runtime, fila, store, org, interna, grupo, pessoa, operador, pedir, criarRotina,
    escrever: (texto: string) => void (doModelo = texto),
    noGrupo: () => driver.getSentMessages().filter((m) => m.chatId === GRUPO).map((m) => m.text),
    noPrivado: () => driver.getSentMessages().filter((m) => m.chatId.startsWith(TELEFONE)).map((m) => m.text),
  };
}
type Ambiente = Awaited<ReturnType<typeof montar>>;

/** Cada caminho até o grupo, com o texto recebido. */
const CAMINHOS: Record<string, (t: Ambiente, texto: string) => Promise<unknown>> = {
  "resposta humana pelo Admin": async (t, texto) => {
    const { conversa } = await t.store.registrarMensagemWhatsapp(t.org, { sessionName: SESSAO, chatId: GRUPO, canal: "whatsapp_group", grupoId: t.grupo.id, direcao: "inbound", texto: "oi" });
    return t.pedir("POST", `/whatsapp-conversas/${conversa.id}/responder`, { texto });
  },
  "teste de envio": async (t, texto) => {
    const url = `/api/admin/organizacoes/${t.interna}/sessoes-waha/${SESSAO}/testar-envio`;
    return createApp(t.runtime, { now }).request(url, {
      method: "POST",
      headers: { authorization: "Bearer test-admin-token", "x-operator-id": t.operador.login, "content-type": "application/json" },
      body: JSON.stringify({ destino: GRUPO, texto }),
    });
  },
  "executar agora": async (t, texto) => {
    t.escrever(texto);
    const { id, versao } = await t.criarRotina();
    return t.pedir("POST", `/agendamentos/${id}/executar`, { versao });
  },
  "rotina no horário": async (t, texto) => {
    t.escrever(texto);
    const { id, versao } = await t.criarRotina();
    await t.pedir("PUT", `/agendamentos/${id}/modo-envio`, { modoEnvio: "real", versao });
    relogio = new Date("2099-12-17T09:00:00-03:00");
    return t.runtime.cron.tick();
  },
  "acompanhamento (follow-up)": async (t, texto) => {
    relogio = new Date("2099-12-17T10:00:00-03:00");
    const run = await t.runtime.mastra.getWorkflow(FOLLOW_UP_WORKFLOW_ID).createRun();
    return run.start({
      inputData: { correlationId: "fu-matriz", organizationId: t.org, agentId: AGENTE, sessionId: SESSAO, chatId: GRUPO, mensagem: texto, followUpAt: new Date(Date.now() + 20).toISOString() },
    });
  },
  "aviso de Pedido de Agente": async (t, texto) => {
    relogio = new Date("2099-12-17T10:00:00-03:00");
    const pedido = await t.store.criarPedidoAgente(t.org, { descricao: texto, canal: "whatsapp_group", chatId: GRUPO, solicitanteUsuarioId: t.pessoa.id, solicitanteNome: "Ana", solicitanteTelefone: TELEFONE });
    return t.pedir("PUT", `/pedidos-agente/${pedido.id}`, { status: "recusado", motivo: "Já existe um para isso" });
  },
};

describe("conteúdo sensível em grupo", () => {
  let t: Ambiente;
  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    t = await montar();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.runtime.stop();
  });

  describe.each(Object.entries(CAMINHOS))("%s", (_nome, falar) => {
    it("texto comum chega ao grupo", async () => {
      await falar(t, COMUM);
      expect(t.noGrupo()).toEqual([expect.stringContaining(COMUM)]);
    });
    it.each(Object.entries(SENSIVEIS))("com %s, nada chega ao grupo", async (_tipo, texto) => {
      await falar(t, texto);
      expect(t.noGrupo()).toEqual([]);
    });
  });

  describe("resposta do Max", () => {
    const perguntar = async (senderPhone = TELEFONE) => {
      await t.runtime.handleInboundMessage(
        {
          messageId: `m-${senderPhone}`, sessionId: SESSAO, riskProfile: "internal", chatId: GRUPO, isGroup: true, senderPhone,
          text: "Max, como está a rotina de campo hoje?", mentionsBot: true, isReplyToBot: false, timestamp: now().toISOString(),
        },
        { deliver: true },
      );
      await t.fila.flush();
    };
    it("texto comum chega ao grupo", async () => {
      await perguntar();
      expect(t.noGrupo()).toEqual([expect.stringContaining(COMUM)]);
      expect(t.noPrivado()).toEqual([]);
    });
    it.each(Object.entries(SENSIVEIS))("com %s, vai no privado e o grupo só recebe o aviso", async (_tipo, texto) => {
      t.escrever(texto);
      await perguntar();
      expect(t.noGrupo()).toEqual([respostaSensivelNoGrupo(true)]);
      expect(t.noPrivado()).toEqual([expect.stringContaining(texto)]);
      const { conversas } = await t.store.listWhatsappConversas(t.org);
      const doGrupo = await t.store.getWhatsappConversa(t.org, conversas.find((c) => c.canal === "whatsapp_group")!.id);
      expect(doGrupo!.mensagens.map((m) => m.texto).join()).not.toContain(texto);
    });
    it("de quem não tem cadastro, nada sensível sai", async () => {
      t.escrever(SENSIVEIS.senha);
      await perguntar("5500077770000");
      expect(t.noGrupo()).toEqual([respostaSensivelNoGrupo(false)]);
      expect(t.noPrivado()).toEqual([]);
    });
  });

  it.each(["executar", "relógio"])("cobrança (%s) vai ao privado, mesmo com destino de grupo no cadastro da rotina", async (como) => {
    const acao = { oQue: COMUM, quem: { nome: "Ana Exemplo", usuarioId: t.pessoa.id }, quando: "2099-12-17", prioridade: "media" as const };
    await criarPlano(t.store, t.org, { titulo: "Retiro", problema: "Meta não atingida", acoes: [acao] }, { correlationId: "teste", userId: null, agentId: null, nome: "Teste" }, relogio);
    const { id, versao } = await t.criarRotina({ rotina: ROTINA_COBRANCA_PLANO_ACAO, destino: { tipo: "grupo", grupoId: t.grupo.id } });
    if (como === "executar") await t.pedir("POST", `/agendamentos/${id}/executar`, { versao });
    else {
      await t.pedir("PUT", `/agendamentos/${id}/modo-envio`, { modoEnvio: "real", versao });
      relogio = new Date("2099-12-17T09:00:00-03:00");
      await t.runtime.cron.tick();
    }
    expect(t.noPrivado()).toHaveLength(1);
    expect(t.noGrupo()).toEqual([]);
  });

  it("mídia: a legenda sensível não vai ao grupo", async () => {
    relogio = new Date("2099-12-17T10:00:00-03:00");
    const { porteiro } = t.runtime.operacao;
    const pedido = (sensivel: boolean) => ({
      organizationId: t.org,
      classe: "aviso_sistema" as const,
      destino: { tipo: "grupo" as const, grupoId: t.grupo.id },
      conteudo: { texto: sensivel ? SENSIVEIS.senha : COMUM, mediaUrl: "https://midia.exemplo.com/foto.jpg" },
      sensivel,
      nivelMinimo: 0,
      chaveIdempotencia: `midia:${sensivel}`,
      origem: "aviso:teste",
      correlationId: "midia",
    });
    expect(await porteiro.enviar(pedido(true))).toMatchObject({ tipo: "bloqueado", motivo: "sensivel_em_grupo" });
    expect(t.noGrupo()).toEqual([]);
    expect(await porteiro.enviar(pedido(false))).toMatchObject({ tipo: "enviado" });
  });
});

it("data, peso, valor e menção não parecem dado sensível; documento, telefone e conta, sim", () => {
  for (const t of ["Pesagem de 22/12/2026: 1500 kg", "Entre 01/12/2026 31/12/2026", "Conta de 10/12 vence hoje: R$ 1.240.000,00", "@Bento confere o cocho às 9h", "@5500900000257, falta a nota.", "Lote 12: 450, 380, 510 kg",
    "Pesos: 412 398 405 420", "Pesos 1.250 1.310 1.298", "Conta 3.1 Nutrição", "Conta 2.01.03.0004 Insumos", "chave 3 do curral", "2026-12-22 1500 kg",
    "Conta 12500,00 a pagar", "Cochos 1250 1310 1298 1406", "Safra 2026-2027", "A senha mudou, peça ao gerente", "Pix de R$ 12.500.000,00", "Agência de Defesa às 9h", "(@Max) confere"]) {
    expect(temDadoSensivel(t), t).toBe(false);
  }
  for (const t of ["CPF 123.456.789-09", "Fale no (00) 90000-0257, 55 00 90000-0257", "Conta 12345-6", "Pix 00011122233", "Senha abcd1234",
    "CPF 12345678909", "Documento 529 982 247 25", "CNPJ 12.345.678/0001-90", "12.ABC.345/01DE-35", "Cartão 4111 1111 1111 1111", "Cartão 4111111111111111",
    "+55 (00) 90000-0257", "00 90000 0257", "00 3322-1100", "(00) 3322 1100", "90000-0257", "Telefone: 3322-1100", "Conta corrente nº 12.345-6", "conta: 1234567", "Ag. 0001", "agência 1234-5",
    "Pix: 12.345.678", "chave 3f0c6a52-8d1e-4b7a-9c55-0a1b2c3d4e5f", "pix fulano@exemplo.test", "A senha do sistema é porteira", "senha do wifi - boi2026", "*Senha*: porteira", "se\u200bnha: porteira"]) {
    expect(temDadoSensivel(t), t).toBe(true);
  }
});

it.each(["1 ", "412 398 405 420 ", "senha ", "senha a b c d ", "a@", "a.", "conta 1.", "pix 1 ", "55 9", "3", "f0-", "@"])("texto longo de %j não trava a leitura", (pedaco) => {
  const texto = pedaco.repeat(100_000 / pedaco.length);
  const inicio = performance.now();
  temDadoSensivel(texto);
  expect(performance.now() - inicio).toBeLessThan(1_000);
});
