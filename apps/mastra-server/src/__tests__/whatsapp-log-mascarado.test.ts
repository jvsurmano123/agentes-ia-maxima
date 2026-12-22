/**
 * Log e erro do canal sem telefone, conversa nem id de mensagem inteiros, com o `correlationId` do
 * atendimento. Pelo caminho de produção (webhook, fila direta), nos dois provedores.
 */
import { EvolutionApiDriver, InMemoryMessageQueue, WahaGowsDriver, type ChannelDriver, type FetchLike } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { ToolRegistry } from "@maxima/tool-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestConfig } from "../config.js";
import { redactSecrets } from "../env.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createScriptedModel } from "../models/scripted-model.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

const BASE = "https://provedor.exemplo.com";
const PESSOA = "5565999990003";
const GRUPO = "120363000000000111@g.us";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const METODOS = ["log", "info", "warn", "error", "debug"] as const;

type Provedor = "evolution" | "waha";
const sufixo = { evolution: "s.whatsapp.net", waha: "c.us" } as const;
const idDaMensagem = (p: Provedor, chat: string) => (p === "waha" ? `false_${chat}_3EB0C0FFEE_${PESSOA}@c.us` : "3EB0C767D097B7C7C5A1");

function webhook(p: Provedor, emGrupo: boolean, texto: string) {
  const pessoa = `${PESSOA}@${sufixo[p]}`;
  const chat = emGrupo ? GRUPO : pessoa;
  const id = idDaMensagem(p, chat);
  const timestamp = Math.floor(Date.now() / 1000);
  return p === "evolution"
    ? {
        event: "messages.upsert", instance: "maxima", sender: "5562999990000@s.whatsapp.net",
        data: { key: { id, fromMe: false, remoteJid: chat, ...(emGrupo ? { participant: pessoa } : {}) }, pushName: "Contato", messageTimestamp: timestamp, message: { conversation: texto } },
      }
    : { event: "message", session: "maxima", payload: { id, from: chat, ...(emGrupo ? { participant: pessoa } : {}), body: texto, timestamp } };
}

describe.each<[Provedor, string, boolean]>([
  ["evolution", "no privado", false], ["evolution", "em grupo", true], ["waha", "no privado", false], ["waha", "em grupo", true],
])("log do canal: %s %s", (provedor, _onde, emGrupo) => {
  let saida: string[];
  let runtime: MaximaRuntime;
  let store: InMemoryGovernanceStore;
  let organizationId: string;
  /** Como o provedor responde aos envios. */
  let envio: "ok" | "recusa" | "rede";

  beforeEach(async () => {
    saida = [];
    envio = "ok";
    for (const metodo of METODOS) {
      vi.spyOn(console, metodo).mockImplementation((...args: unknown[]) => {
        saida.push(args.map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      });
    }
    const fetch: FetchLike = async (url) => {
      if (/message\/send|api\/send(Text|Image)/.test(url)) {
        if (envio === "rede") throw new Error(`socket fechado ao enviar para ${PESSOA}@${sufixo[provedor]} (${GRUPO})`);
        if (envio === "recusa") return new Response(JSON.stringify({ erro: `${PESSOA} fora do ar`, jid: GRUPO }), { status: 500 });
      }
      return new Response(JSON.stringify({ key: { id: "OUT" }, id: "OUT" }), { headers: { "content-type": "application/json" } });
    };
    const sessions = { maxima: "internal" } as const;
    const opcoes = { baseUrl: BASE, apiKey: "k", sessions, allowUnsignedWebhooks: true, fetch };
    const driver: ChannelDriver = provedor === "evolution" ? new EvolutionApiDriver(opcoes) : new WahaGowsDriver(opcoes);
    const base = createTestConfig();
    const config = createTestConfig({
      cronTickMs: 0,
      waha: { ...base.waha, sessions: { ...sessions } },
      whatsapp: { ...base.whatsapp, driver: provedor, queueMode: "direct", allowUnsignedWebhooks: true },
    });
    store = new InMemoryGovernanceStore({ vaultKey: config.encryptionKey });
    const org = await store.createOrganizacao({ slug: "maxima", nome: "Máxima", tipo: "interna" });
    organizationId = org.id;
    const pessoa = await store.createUsuario(org.id, { nome: "Bruno", telefoneWhatsapp: PESSOA });
    await store.atribuirPapel(org.id, pessoa.id, (await store.createPapel(org.id, { nome: "Diretoria", nivelPermissao: 4 })).id);
    await store.registrarSessaoWaha(org.id, { sessionName: "maxima", riskProfile: "internal", driver: provedor });
    await store.registrarGrupoWhatsapp(org.id, { wahaGroupId: GRUPO, nome: "Geral 65 99999-0003", sessionId: "maxima", todasAreas: true });
    const { model } = createScriptedModel({ modelId: "anthropic/roteirizado", respond: () => ({ text: "Tudo certo por aqui." }) });
    const modelResolver: ModelResolver = {
      resolve: () => model as ReturnType<ModelResolver["resolve"]>,
      describe: ({ role }) => ({ modelId: `${role}/roteirizado`, family: role === "auditor" ? "google" : "anthropic" }),
    };
    runtime = await createMaximaRuntime({
      config, store, modelResolver, toolRegistry: new ToolRegistry({ fetch: async () => new Response("{}") }),
      channel: { driver, queue: new InMemoryMessageQueue() }, enableMemory: false, enableObservability: false, esperaRajadaMs: null,
    });
    await runtime.channel.start();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await runtime.stop();
  });

  const receber = async (texto: string) => {
    const { backgroundWork } = await runtime.processWebhookAsync(JSON.stringify(webhook(provedor, emGrupo, texto)));
    await backgroundWork;
  };
  const chat = emGrupo ? GRUPO : `${PESSOA}@${sufixo[provedor]}`;
  const chatMascarado = emGrupo ? "grupo:***0111" : "***0003";
  const historico = () => store.listMensagensRecentesWhatsapp(organizationId, "maxima", chat, { limit: 20 });

  /** A linha existe, traz o `correlationId` e nada da saída inteira traz número completo. */
  function conferir(trecho: string): string {
    const linha = saida.find((l) => l.includes(trecho));
    expect(linha, saida.join("\n")).toBeDefined();
    const id = /\[correlationId=([^\]]+)\]/.exec(linha!)?.[1] ?? "";
    expect(id).toMatch(new RegExp(`^${UUID.source}$`, "i"));
    semNumero(saida.join("\n"));
    return id;
  }
  function semNumero(texto: string): void {
    const semIds = texto.replace(UUID, "<uuid>");
    expect(semIds).not.toMatch(/\d{10,}/);
    expect(semIds).not.toMatch(/@(c\.us|s\.whatsapp\.net|lid|g\.us)/);
    expect(semIds).not.toContain("99999-0003");
    expect(semIds).not.toContain("3EB0C");
  }

  it.each(["recusa", "rede"] as const)("falha de entrega (%s): log e erroEntrega mascarados, no mesmo correlationId", async (falha) => {
    envio = falha;
    await receber("Max, bom dia, tudo certo?");
    const id = conferir("falha ao entregar resposta");
    expect(saida.join("\n")).toContain(chatMascarado);
    const resposta = (await historico()).find((m) => m.statusEntrega === "falha");
    expect(resposta?.erroEntrega).toBeTruthy();
    semNumero(resposta!.erroEntrega!);
    expect(resposta?.correlationId).toBe(id);
  });

  it("falha ao salvar o histórico, da entrada e da resposta", async () => {
    vi.spyOn(store, "registrarMensagemWhatsapp").mockRejectedValue(new Error(`Key (chat_id)=(${chat}) de ${PESSOA} já existe`));
    await receber("Max, bom dia, tudo certo?");
    const entrada = conferir("falha ao salvar mensagem inbound no histórico");
    expect(conferir("falha ao salvar resposta do agente no histórico")).toBe(entrada);
  });

  it("falha no processamento", async () => {
    vi.spyOn(store, "resolveRequestContext").mockRejectedValue(new Error(`consulta falhou para ${PESSOA} em ${chat}`));
    await receber("Max, bom dia, tudo certo?");
    conferir("falha ao processar mensagem");
  });

  it("falha no trabalho da fila: o erro sai mascarado e com correlationId", async () => {
    vi.spyOn(store, "resolveRequestContext").mockRejectedValue(new Error(`consulta falhou para ${PESSOA} em ${chat}`));
    const erro = await runtime.processWebhook(JSON.stringify(webhook(provedor, emGrupo, "Max, bom dia"))).then(() => null, (e: Error) => e);
    expect(erro).toBeInstanceOf(Error);
    semNumero(`${erro!.message} ${erro!.stack} ${JSON.stringify(erro)}`);
    expect((erro as unknown as { correlationId: string }).correlationId).toMatch(UUID);
  });

  it.runIf(emGrupo)("falha ao guardar o contexto do grupo", async () => {
    vi.spyOn(store, "registrarMensagemWhatsapp").mockRejectedValue(new Error(`Key (chat_id)=(${chat}) já existe`));
    await receber("bom dia pessoal, choveu no curral 3");
    conferir("falha ao guardar contexto do grupo");
  });

  it.runIf(emGrupo)("falha ao responder no privado um pedido do grupo", async () => {
    const original = store.resolveRequestContext.bind(store);
    vi.spyOn(store, "resolveRequestContext").mockImplementation(async (input) => {
      if (input.channelType === "whatsapp_dm") throw new Error(`consulta falhou para ${PESSOA}`);
      return original(input);
    });
    await receber("Max, qual o salário do Carlos?");
    conferir("falha ao responder no privado");
  });

  // O driver do WAHA ainda não envia reação.
  it.runIf(emGrupo && provedor === "evolution")("falha na reação", async () => {
    envio = "recusa";
    await receber("Max, valeu!");
    conferir("falha ao reagir à mensagem");
  });
});

it("redactSecrets tira contato sem partir uma chave no meio", () => {
  expect(redactSecrets(`falhou em ${GRUPO} de ${PESSOA}`)).toBe("falhou em grupo:***0111 de ***0003");
  expect(redactSecrets("Bearer abc1234567890xyz e sk-abc1234567890xyz")).toBe("Bearer *** e ***");
});
