/**
 * Uma fazenda fictícia inteira, pelo caminho de produção: webhook da Evolution, rotas do Admin e relógio externo,
 * em duas instâncias do servidor que só dividem o banco e o provedor falso. Nada sai para a rede; telefones
 * fictícios. O provedor anota cada mensagem num livro único.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { MastraModelConfig } from "@mastra/core/llm";
import { EvolutionApiDriver, InMemoryMessageQueue, type FetchLike } from "@maxima/channel-whatsapp";
import type { GovernanceStore } from "@maxima/governance-db";
import { ROTINA_COBRANCA_PLANO_ACAO, type NivelPermissao } from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { criarGuardaMemoria } from "../acoes/guarda.js";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { verificadorDeReserva } from "../liberacao/execucao.js";
import { createScriptedModel, type ScriptedCall, type ScriptedReply } from "../models/scripted-model.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";
import { criarTickHandler, ROTA_TICK } from "../scheduler/tick.js";

const BASE = "https://evolution.test.local";
const SEGREDO = "segredo-webhook-semana";
const SEGREDO_DO_RELOGIO = "segredo-do-agendador-de-teste";
export const SESSAO = "maxima";
const NUMERO = "5500099990000";
export const AGENTE = "fazenda-controladoria-matricial";

/** Relógio da semana, no horário de São Paulo. */
export const relogio = { agora: new Date("2027-02-25T09:00:00-03:00") };
export const now = (): Date => relogio.agora;
export const as = (dia: string, hora: string): Date => (relogio.agora = new Date(`${dia}T${hora}:00-03:00`));

/** O que o transcritor falso ouve em qualquer áudio. */
export const ouvido = { texto: "" };

export interface Pessoa {
  id: string;
  org: string;
  nome: string;
  telefone: string;
}
export interface Saida {
  tipo: "texto" | "documento" | "reacao";
  em: string;
  para: string;
  texto: string;
  id: string;
  /** O que o provedor respondeu a quem enviou. */
  resposta: "aceita" | "recusada" | "sem_resposta";
}

const json = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

/** O provedor de WhatsApp, o mesmo para as duas instâncias. */
export function criarProvedor() {
  const livro: Saida[] = [];
  const midias = new Map<string, Uint8Array>();
  const proibidas: string[] = [];
  let falhas: Array<"recusada" | "sem_resposta"> = [];
  const anotar = (tipo: Saida["tipo"], para: string, texto: string): Response => {
    const resposta = tipo === "reacao" ? "aceita" : (falhas.shift() ?? "aceita");
    const id = `saida_${livro.length + 1}`;
    livro.push({ tipo, em: now().toISOString(), para: para.split("@")[0]!, texto, id, resposta });
    if (resposta === "recusada") return json({ error: "not allowed" }, 403);
    if (resposta === "sem_resposta") throw new Error("conexão encerrada antes da resposta");
    return json({ key: { id } });
  };
  const fetch: FetchLike = async (url, init) => {
    const corpo = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const caminho = url.startsWith(BASE) ? url.slice(BASE.length) : null;
    if (caminho?.startsWith("/message/sendText/")) return anotar("texto", String(corpo.number), String(corpo.text));
    if (caminho?.startsWith("/message/sendMedia/")) return anotar("documento", String(corpo.number), `${String(corpo.fileName)}|${String(corpo.caption ?? "")}`);
    if (caminho?.startsWith("/message/sendReaction/")) return anotar("reacao", String((corpo.key as { remoteJid?: string }).remoteJid), String(corpo.reaction));
    if (caminho?.startsWith("/chat/getBase64FromMediaMessage/")) {
      const id = (corpo.message as { key?: { id?: string } } | undefined)?.key?.id ?? "";
      const bytes = midias.get(id);
      return bytes ? json({ base64: Buffer.from(bytes).toString("base64"), mimetype: "image/jpeg" }) : json({}, 404);
    }
    if (caminho?.startsWith("/chat/") || caminho?.startsWith("/instance/")) return json({ ok: true });
    proibidas.push(url);
    return json({}, 404);
  };
  return {
    fetch,
    livro,
    midias,
    proibidas,
    /** Como o provedor trata as próximas mensagens; depois volta a aceitar. */
    falhar: (...proximas: typeof falhas) => void (falhas = proximas),
  };
}
export type Provedor = ReturnType<typeof criarProvedor>;

/** O sistema financeiro da fazenda, atrás da trava de verdade. */
export function criarErp() {
  const chamadas: Array<Record<string, unknown>> = [];
  const fetch: FetchLike = async (_url, init) => {
    chamadas.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return json({ protocolo: `P-${chamadas.length}` });
  };
  return { fetch, chamadas };
}

const texto = (saida: unknown): string =>
  typeof saida === "string" ? saida : typeof (saida as { text?: unknown } | null)?.text === "string" ? (saida as { text: string }).text : JSON.stringify(saida);

/** O agente entende "pagar o título X de R$ Y para Z" e "avisa o Fulano que ..." e chama a ferramenta; o resto só conversa. */
function responder(chamada: ScriptedCall): ScriptedReply {
  const { system, toolResults, toolNames, lastUserText } = chamada;
  const ultima = toolResults.at(-1);
  const rota = /ROTA SUGERIDA: diretor=(\S+) especialista=(\S+)/.exec(system);
  if (/especialista de Nível 2 "/.test(system)) {
    if (ultima) return { text: "Preparei o pagamento." };
    const pedido = /t[ií]tulo (\S+) de R\$ ([\d.]+),(\d{2}) para ([^.]+)/i.exec(lastUserText);
    const ferramenta = toolNames.find((t) => t.endsWith("pagar_titulo"));
    if (!pedido || !ferramenta) return { text: "Anotado. Sigo acompanhando." };
    const [, titulo, inteiro, centavos, favorecido] = pedido;
    return { toolCalls: [{ toolName: ferramenta, input: { titulo, valor: Number(`${inteiro!.replaceAll(".", "")}.${centavos}`), favorecido: favorecido!.trim() } }] };
  }
  const alvo = /Diretor de Nível 1 "/.test(system) ? rota?.[2] : system.includes("Você é o `orquestrador`") ? rota?.[1] : undefined;
  if (ultima?.toolName === "propor_aviso") {
    const { previa, mensagem } = ultima.output as { previa?: string; mensagem?: string };
    return { text: (lastUserText.includes("resumindo") ? previa?.replace("14h", "15h") : previa) ?? mensagem ?? "" };
  }
  if (ultima) return { text: texto(ultima.output) };
  const aviso = /avisa [oa] (.+?) que (.+)/i.exec(lastUserText);
  if (aviso && toolNames.includes("propor_aviso")) return { toolCalls: [{ toolName: "propor_aviso", input: { para: aviso[1], texto: aviso[2] } }] };
  return alvo && toolNames.includes(`agent-${alvo}`) ? { toolCalls: [{ toolName: `agent-${alvo}`, input: { prompt: lastUserText } }] } : { text: "Certo. Pode detalhar melhor?" };
}

export interface Instancia {
  runtime: MaximaRuntime;
  /** Rota do Admin, com o login do operador. */
  admin(quem: { login: string }, metodo: string, caminho: string, corpo?: unknown): Promise<{ status: number; corpo: Record<string, unknown> }>;
  webhook(payload: unknown): Promise<void>;
  /** O mesmo endereço, com o segredo que quem chama quiser (`null` = nenhum). Devolve o status. */
  bater(payload: unknown, segredo: string | null): Promise<number>;
  tick(): Promise<Record<string, unknown>>;
}

const CHAVE = randomBytes(32).toString("hex");

export async function subir(store: GovernanceStore, provedor: Provedor, erp: ReturnType<typeof criarErp>, guarda = criarGuardaMemoria()): Promise<Instancia> {
  const base = createTestConfig();
  const config = createTestConfig({
    cronTickMs: 0,
    rotinasModo: "real",
    encryptionKey: CHAVE,
    waha: { ...base.waha, sessions: { [SESSAO]: "internal" } },
    whatsapp: {
      driver: "evolution",
      evolutionBaseUrl: BASE,
      evolutionApiKey: "chave-de-teste",
      webhookSecret: SEGREDO,
      webhookPublicUrl: "https://max.test/webhooks/whatsapp",
      queueMode: "direct",
      isVercel: false,
    },
  });
  const executor = createScriptedModel({ modelId: "anthropic/claude-scripted", respond: responder });
  const auditor = createScriptedModel({ modelId: "google/gemini-scripted", respond: () => ({ text: '{"veredito":"APROVADO","divergencias":[],"parecer":"ok"}' }) });
  const modelos: Record<"auditor" | "executor", MastraModelConfig> = { auditor: auditor.model, executor: executor.model };
  const modelResolver: ModelResolver = {
    resolve: ({ role }) => modelos[role === "auditor" ? "auditor" : "executor"] as ReturnType<ModelResolver["resolve"]>,
    describe: ({ role }) => (role === "auditor" ? { modelId: "google/gemini-scripted", family: "google" } : { modelId: "anthropic/claude-scripted", family: "anthropic" }),
  };
  const runtime = await createMaximaRuntime({
    config,
    store,
    now,
    env: {},
    modelResolver,
    toolRegistry: new ToolRegistry({ hitlVerifier: verificadorDeReserva(store, now), fetch: erp.fetch as never }),
    channel: {
      driver: new EvolutionApiDriver({
        baseUrl: BASE,
        apiKey: "chave-de-teste",
        webhookSecret: SEGREDO,
        webhookUrl: "https://max.test/webhooks/whatsapp",
        sessions: { [SESSAO]: "internal" },
        fetch: provedor.fetch,
        now: () => now().getTime(),
      }),
      queue: new InMemoryMessageQueue({ autoProcess: true }),
    },
    guardaDeProvas: guarda,
    transcriber: { transcribe: async () => ouvido.texto },
    enableMemory: false,
    enableObservability: false,
    esperaRajadaMs: null,
    espacarEnvios: false,
  });
  await runtime.channel.start();
  const trabalhos: Promise<unknown>[] = [];
  // O que a função publicada termina depois de responder ao provedor.
  const processar = runtime.processWebhookAsync;
  runtime.processWebhookAsync = async (...entrada) => {
    const saida = await processar(...entrada);
    if (saida.backgroundWork) trabalhos.push(saida.backgroundWork);
    return saida;
  };
  const app = createApp(runtime, { now, fetch: provedor.fetch as never, whatsapp: { emSegundoPlano: (t) => void trabalhos.push(t) } });
  const terminar = async () => {
    while (trabalhos.length > 0) await Promise.all(trabalhos.splice(0));
  };
  const relogioExterno = criarTickHandler({
    segredo: () => SEGREDO_DO_RELOGIO,
    config: () => config,
    store: () => store,
    runtime: async () => runtime,
    now,
  });
  return {
    runtime,
    async admin({ login }, metodo, caminho, corpo) {
      const res = await app.request(`/api/admin${caminho}`, {
        method: metodo,
        headers: { authorization: "Bearer test-admin-token", "x-operator-id": login, "content-type": "application/json" },
        ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
      });
      await terminar();
      return { status: res.status, corpo: (await res.json()) as Record<string, unknown> };
    },
    async bater(payload, segredo) {
      const res = await app.request("/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", ...(segredo === null ? {} : { "x-webhook-secret": segredo }) },
        body: JSON.stringify(payload),
      });
      await terminar();
      return res.status;
    },
    async webhook(payload) {
      const res = await app.request("/webhooks/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json", "x-webhook-secret": SEGREDO },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`webhook recusado: ${res.status} ${await res.text()}`);
      await terminar();
    },
    async tick() {
      const res = await relogioExterno(new Request(`https://max.test${ROTA_TICK}`, { headers: { authorization: `Bearer ${SEGREDO_DO_RELOGIO}` } }));
      const corpo = (await res.json()) as Record<string, unknown>;
      if (res.status !== 200) throw new Error(`ciclo do relógio falhou: ${JSON.stringify(corpo)}`);
      return corpo;
    },
  };
}

let fala = 0;
export interface OpcoesDaFala {
  /** Reenvio do provedor: a mesma mensagem com o mesmo código. */
  id?: string;
  foto?: Uint8Array;
  audio?: boolean;
  /** Código da mensagem do Max que a pessoa citou. */
  citando?: string;
  /** Grupo em que foi escrita. */
  grupo?: string;
  ha?: number;
}

/** O que a Evolution manda quando alguém escreve. */
export function mensagemDe(p: Pessoa, escrito: string, { id = `entrada_${++fala}`, foto, audio, citando, grupo, ha = 1 }: OpcoesDaFala = {}) {
  const jid = `${p.telefone}@s.whatsapp.net`;
  const contextInfo = citando ? { stanzaId: citando, participant: `${NUMERO}@s.whatsapp.net`, quotedMessage: { conversation: "mensagem citada" } } : undefined;
  return {
    id,
    payload: {
      event: "messages.upsert",
      instance: SESSAO,
      sender: `${NUMERO}@s.whatsapp.net`,
      data: {
        key: { id, fromMe: false, remoteJid: grupo ?? jid, ...(grupo ? { participant: jid } : {}) },
        pushName: "Contato",
        messageTimestamp: Math.floor(now().getTime() / 1000) - ha,
        messageType: audio ? "audioMessage" : foto ? "imageMessage" : contextInfo ? "extendedTextMessage" : "conversation",
        message: audio
          ? { audioMessage: { mimetype: "audio/ogg", seconds: 3, ptt: true } }
          : foto
          ? { imageMessage: { mimetype: "image/jpeg", ...(escrito ? { caption: escrito } : {}), ...(contextInfo ? { contextInfo } : {}) } }
          : contextInfo
            ? { extendedTextMessage: { text: escrito, contextInfo } }
            : { conversation: escrito },
        ...(contextInfo ? { contextInfo } : {}),
      },
    },
  };
}

/** 👍 numa mensagem do Max. */
export const reacao = (p: Pessoa, saida: Saida, emoji: string) => ({
  event: "messages.upsert",
  instance: SESSAO,
  sender: `${NUMERO}@s.whatsapp.net`,
  data: {
    key: { id: `reacao_${++fala}`, fromMe: false, remoteJid: `${p.telefone}@s.whatsapp.net` },
    messageTimestamp: Math.floor(now().getTime() / 1000) - 1,
    messageType: "reactionMessage",
    message: { reactionMessage: { key: { id: saida.id, fromMe: true, remoteJid: `${p.telefone}@s.whatsapp.net` }, text: emoji } },
  },
});

/** Confirmação de entrega ou leitura. */
export const recibo = (saida: Saida, status: "DELIVERY_ACK" | "READ" | "ERROR") => ({
  event: "messages.update",
  instance: SESSAO,
  data: { keyId: saida.id, remoteJid: `${saida.para}@s.whatsapp.net`, fromMe: true, status },
});

let fone = 0;
/** O banco de teste é dividido com outros arquivos, e o telefone é único nele inteiro. */
const FAIXA = `55000${String(randomInt(1e5)).padStart(5, "0")}`;
/** Cadastro inicial da fazenda e da equipe Máxima. O que é da liberação e do envio vai pelas rotas do Admin. */
export async function semear(store: GovernanceStore) {
  const s = randomBytes(4).toString("hex");
  const maxima = (await store.createOrganizacao({ slug: `maxima-${s}`, nome: "Máxima de teste", tipo: "interna" })).id;
  const org = (await store.createOrganizacao({ slug: `fazenda-${s}`, nome: "Fazenda Exemplo", tipo: "cliente" })).id;
  const alheia = (await store.createOrganizacao({ slug: `outra-${s}`, nome: "Outra Fazenda", tipo: "cliente" })).id;
  await store.registrarSessaoWaha(maxima, { sessionName: SESSAO, riskProfile: "internal", driver: "evolution" });
  const papeis = new Map<string, string>();
  const pessoa = async (naOrg: string, nome: string, nivel: NivelPermissao): Promise<Pessoa> => {
    const telefone = `${FAIXA}${String(++fone).padStart(3, "0")}`;
    const { id } = await store.createUsuario(naOrg, { nome, telefoneWhatsapp: telefone });
    const chave = `${naOrg}:${nivel}`;
    const papel = papeis.get(chave) ?? (await store.createPapel(naOrg, { nome: `Nível ${nivel}`, nivelPermissao: nivel })).id;
    papeis.set(chave, papel);
    await store.atribuirPapel(naOrg, id, papel);
    return { id, org: naOrg, nome, telefone };
  };
  const operador = async (nome: string, login: string) => {
    const p = await pessoa(maxima, nome, 4);
    await store.updateUsuario(maxima, p.id, { authUserId: login });
    await store.createCarteira(maxima, { usuarioId: p.id, targetOrganizationId: org, nivelPermissao: 4 });
    return { ...p, login };
  };
  const gente = {
    dono: await pessoa(org, "Otto Prado", 4),
    socia: await pessoa(org, "Sílvia Prado", 4),
    gerente: await pessoa(org, "Carla Souza", 3),
    escritorio: await pessoa(org, "Marta Reis", 3),
    vaqueiro: await pessoa(org, "Bento Lima", 1),
    tratador: await pessoa(org, "Nico Alves", 1),
    operador1: await operador("Operador Um", randomUUID()),
    operador2: await operador("Operador Dois", randomUUID()),
  };
  const linha = (p: Pessoa, cargo: string, reportaA?: string) => ({ nome: p.nome, cargo, usuarioId: p.id, ...(reportaA ? { reportaA } : {}) });
  await store.updateOrganizacao(org, {
    parametrosMetodologia: {
      organograma: [linha(gente.dono, "Dono"), linha(gente.gerente, "Gerente", "Dono"), linha(gente.vaqueiro, "Vaqueiro", "Gerente"), linha(gente.tratador, "Tratador", "Gerente")],
    },
  });
  await store.createConcessao(org, {
    agentId: AGENTE,
    toolKey: "erp",
    nome: "ERP da Fazenda",
    tipo: "rest_api",
    modo: "escrita_hitl",
    capabilities: ["open_finance_iniciacao_pagamento"],
    config: {
      baseUrl: "https://erp.test/api",
      camposDoModelo: ["titulo", "favorecido"],
      operations: [
        {
          id: "pagar_titulo",
          description: "Paga um título",
          method: "POST",
          path: "/titulos",
          acaoIrreversivel: "pagamento_bancario",
          params: { valor: { type: "number", required: true }, titulo: { type: "string" }, favorecido: { type: "string" } },
        },
      ],
      liberacao: { pagar_titulo: { campoValor: "valor", campoReferencia: "titulo", campoDestino: "favorecido" } },
    },
  });
  return { maxima, org, alheia, ...gente };
}
export type Fazenda = Awaited<ReturnType<typeof semear>>;

/** Duas instâncias no ar sobre o mesmo banco, com o mesmo provedor e o mesmo armazenamento de provas. */
export async function montarSemana(stores: readonly [GovernanceStore, GovernanceStore]) {
  const [store] = stores;
  const f = await semear(store);
  const provedor = criarProvedor();
  const erp = criarErp();
  const guarda = criarGuardaMemoria();
  const a = await subir(stores[0], provedor, erp, guarda);
  const b = await subir(stores[1], provedor, erp, guarda);
  const { livro } = provedor;

  /** A pessoa escreve; volta o que saiu do Max até ele terminar. */
  const diz = async (p: Pessoa, escrito: string, { em = a, ...opcoes }: OpcoesDaFala & { em?: Instancia } = {}): Promise<Saida[]> => {
    const antes = livro.length;
    const { id, payload } = mensagemDe(p, escrito, opcoes);
    if (opcoes.audio) provedor.midias.set(id, new TextEncoder().encode("OggS audio de teste"));
    if (opcoes.foto) provedor.midias.set(id, opcoes.foto);
    await em.webhook(payload);
    return livro.slice(antes);
  };
  const ok = async (resposta: ReturnType<Instancia["admin"]>): Promise<Record<string, unknown>> => {
    const { status, corpo } = await resposta;
    if (status >= 300) throw new Error(`Admin recusou (${status}): ${JSON.stringify(corpo)}`);
    return corpo;
  };
  const naOrg = (caminho: string) => `/organizacoes/${f.org}${caminho}`;

  /** Dois operadores, um propõe e o outro confirma. */
  async function mudar(orgDaPessoa: string, mudanca: Record<string, unknown>): Promise<Record<string, unknown>> {
    const caminho = `/organizacoes/${orgDaPessoa}/mudancas`;
    const { id } = await ok(a.admin(f.operador1, "POST", caminho, { justificativa: "cadastro da semana de teste", ...mudanca }));
    return ok(b.admin(f.operador2, "POST", `${caminho}/${String(id)}/confirmar`));
  }
  /** Número verificado: mudança com dois operadores e o código mandado pela própria pessoa. */
  async function verificar(p: Pessoa): Promise<void> {
    const { codigoDePosse } = await mudar(p.org, { tipo: "telefone", usuarioId: p.id, telefoneNovo: p.telefone });
    await diz(p, String(codigoDePosse));
  }
  const configurarResponsaveis = () =>
    mudar(f.org, {
      tipo: "configuracao",
      responsaveis: Object.fromEntries(
        Object.entries({ dono: f.dono, segunda_pessoa: f.socia, gerente: f.gerente, equipe_maxima: f.operador1 }).map(([papel, p]) => [
          papel,
          [{ organizationId: p.org, usuarioId: p.id }],
        ]),
      ),
    });
  const ligarLiberacao = (ligada = true) => ok(a.admin(f.operador1, "PUT", naOrg("/liberacao/chave"), { ligada }));
  const ligarEnvio = () => ok(a.admin(f.operador1, "PUT", naOrg("/envio/configuracao"), { modo: "aplicar" }));
  /** Cobrança todo dia às 7h, cadastrada, revisada e liberada no Admin. */
  async function ligarCobranca(): Promise<string> {
    const rotina = await ok(
      a.admin(f.operador1, "POST", naOrg("/agendamentos"), { agentId: AGENTE, cronExpr: "0 7 * * *", payload: { rotina: ROTINA_COBRANCA_PLANO_ACAO } }),
    );
    await ok(a.admin(f.operador1, "PUT", naOrg(`/agendamentos/${String(rotina.id)}/modo-envio`), { modoEnvio: "real", versao: rotina.versao }));
    return String(rotina.id);
  }

  return {
    ...f,
    store,
    a,
    b,
    provedor,
    erp,
    livro,
    diz,
    ok,
    naOrg,
    mudar,
    verificar,
    configurarResponsaveis,
    ligarLiberacao,
    ligarEnvio,
    ligarCobranca,
    ticks: () => Promise.all([a.tick(), b.tick()]),
    parar: () => Promise.all([a.runtime.stop(), b.runtime.stop()]),
  };
}
export type Semana = Awaited<ReturnType<typeof montarSemana>>;

/** `K7M2` no texto do pedido. */
export function codigoEm(saida: Saida | undefined): string {
  const codigo = /LIBERA ([2-9A-Z]{4})/.exec(saida?.texto ?? "")?.[1];
  if (!codigo) throw new Error(`Sem código de pedido em: ${saida?.texto ?? "(nada saiu)"}`);
  return codigo;
}
