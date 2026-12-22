/**
 * Central de IA no Admin (ADR-0014) — montada sob `/api/admin` (Bearer).
 *
 * - `GET  /ia`: conexões, uso por função (cadeia efetiva e situação), alertas e variáveis do servidor.
 * - `POST /ia/conexoes` (salva e testa), `PUT /ia/conexoes/:id`, `DELETE /ia/conexoes/:id`,
 *   `POST /ia/conexoes/:id/testar` (lista os modelos sem gastar tokens).
 * - `PUT /ia/funcoes/:funcao` (regra Cross-Model ao salvar), `POST /ia/funcoes/:funcao/testar`
 *   (uma chamada mínima pela cadeia da função).
 * - `GET /organizacoes/:orgId/studio/modelos`: modelos das conexões ativas para o Studio.
 *
 * Escrita e testes só para o Nível 4 da Máxima (fora de produção, o operador local). As chaves
 * da Máxima valem para todas as Organizações. Nenhuma resposta, log ou auditoria leva chave.
 */
import type { Context, Hono } from "hono";
import { WhisperTranscriber } from "@maxima/channel-whatsapp";
import { GovernanceError, type AtorAlteracao, type IaFuncaoRecord, type ProvedorLlmRecord } from "@maxima/governance-db";
import { requireNivel } from "./require-nivel.js";
import {
  CreateConexaoIaRequestSchema,
  IA_FUNCAO_LABELS,
  IA_FUNCOES,
  IA_FUNCOES_DESLIGADAS,
  IaFuncaoSchema,
  LLM_PROVIDER_ENV_KEYS,
  LLM_PROVIDER_LABELS,
  LLM_PROVIDERS,
  UpdateConexaoIaRequestSchema,
  UpdateIaFuncaoRequestSchema,
  endpointDaConexao,
  familiaDoModelo,
  familiaDoValorDeModelo,
  formatarModeloDeConexao,
  modeloServeParaFuncao,
  tiposDeConexaoDaFuncao,
  type CentralIaResponse,
  type ConexaoIa,
  type IaCandidatoOrigem,
  type IaFuncao,
  type IaFuncaoEstado,
  type SalvarConexaoIaResponse,
  type StudioModeloOpcao,
  type StudioModeloPadrao,
  type StudioModelosResponse,
  type TestarConexaoIaResponse,
  type TestarIaFuncaoResponse,
} from "@maxima/shared-types";
import type { z } from "zod";
import { DEFAULT_EXECUTOR_MODEL } from "../config.js";
import { redactSecrets } from "../env.js";
import type { CandidatoIa, CentralIa, FuncaoLlm, SnapshotIa } from "../models/central-ia.js";
import type { MaximaRuntime } from "../runtime.js";
import { probeConexaoIa, type FetchLike, type LookupLike } from "./probes.js";

type BodyReader = <T extends z.ZodType>(c: Context, schema: T) => Promise<z.infer<T>>;

export interface CentralIaRoutesOptions {
  /** Operador logado (`x-operator-id`), lido pelo app. */
  operadorDe: (c: Context) => string | null;
  fetch?: FetchLike;
  lookup?: LookupLike;
  now?: () => Date;
}

/** Tempo máximo de uma chamada de teste de função. */
const TESTE_FUNCAO_TIMEOUT_MS = 25_000;

/** Áudio de amostra para "Testar função" da Transcrição: 1 s de silêncio, WAV PCM 16 kHz mono. */
export function amostraDeAudio(): Buffer {
  const taxa = 16_000;
  const dados = taxa * 2;
  const wav = Buffer.alloc(44 + dados);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dados, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(taxa, 24);
  wav.writeUInt32LE(taxa * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dados, 40);
  return wav;
}

/** Mensagem de erro segura: sem a chave (nem parecida) e curta. */
export function mensagemSegura(error: unknown, segredos: readonly (string | null | undefined)[] = []): string {
  const e = error as { statusCode?: unknown; status?: unknown; message?: unknown } | null;
  const status = typeof e?.statusCode === "number" ? e.statusCode : typeof e?.status === "number" ? e.status : null;
  let texto = typeof e?.message === "string" ? e.message : String(error ?? "erro");
  for (const s of segredos) if (s && s.length >= 4) texto = texto.split(s).join("***");
  texto = redactSecrets(texto).replace(/\s+/g, " ").trim().slice(0, 200);
  return status && !texto.includes(String(status)) ? `HTTP ${status}: ${texto}` : texto || "falha";
}

function origemParaTela(origem: CandidatoIa["origem"]): IaCandidatoOrigem {
  return origem === "agente" ? "principal" : origem;
}

/** Onde cada conexão é usada (ex.: "Executor (principal)"), na ordem das funções da tela. */
function usosPorConexao(funcoes: Iterable<IaFuncaoRecord>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (id: string, rotulo: string) => out.set(id, [...(out.get(id) ?? []), rotulo]);
  const ordem = (f: IaFuncaoRecord) => IA_FUNCOES.indexOf(f.funcao);
  for (const f of [...funcoes].sort((a, b) => ordem(a) - ordem(b))) {
    if (f.principal) add(f.principal.conexaoId, `${IA_FUNCAO_LABELS[f.funcao]} (principal)`);
    if (f.reserva) add(f.reserva.conexaoId, `${IA_FUNCAO_LABELS[f.funcao]} (reserva)`);
  }
  return out;
}

function toConexao(r: ProvedorLlmRecord, emUso: readonly string[]): ConexaoIa {
  return {
    id: r.id,
    organizationId: r.organizationId,
    provider: r.provider,
    nome: r.nome,
    baseUrl: r.baseUrl,
    endpoint: endpointDaConexao(r.provider, r.baseUrl),
    ativo: r.ativo,
    hasKey: r.hasKey,
    keyHint: r.keyHint,
    modelos: [...r.modelos],
    ultimoTesteEm: r.ultimoTesteEm,
    ultimoTesteStatus: r.ultimoTesteStatus === "ok" || r.ultimoTesteStatus === "falha" ? r.ultimoTesteStatus : null,
    ultimoTesteMensagem: r.ultimoTesteMensagem,
    emUso: [...emUso],
    criadoEm: r.criadoEm,
    atualizadoEm: r.atualizadoEm,
  };
}

/** Texto de um `doGenerate` do Mastra (conteúdo direto ou stream), lançando os erros do stream. */
async function textoDaResposta(resultado: unknown): Promise<string> {
  const r = resultado as { content?: Array<{ type?: string; text?: string }>; stream?: ReadableStream<unknown> } | null;
  if (Array.isArray(r?.content)) return r.content.map((p) => (p.type === "text" || p.text ? (p.text ?? "") : "")).join("");
  if (r?.stream instanceof ReadableStream) {
    let texto = "";
    const reader = r.stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as { type?: string; delta?: string; textDelta?: string; error?: unknown };
      if (chunk.type === "error") throw chunk.error ?? new Error("erro no stream");
      if (chunk.type === "text-delta") texto += chunk.delta ?? chunk.textDelta ?? "";
    }
    return texto;
  }
  return "";
}

export function registerCentralIaRoutes(admin: Hono, runtime: MaximaRuntime, body: BodyReader, options: CentralIaRoutesOptions): void {
  const { store } = runtime;
  const central: CentralIa = runtime.centralIa;
  const now = options.now ?? (() => new Date());
  const probeDeps = {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.lookup ? { lookup: options.lookup } : {}),
    now,
  };

  /** Só o Nível 4 da Máxima mexe na Central de IA (fora de produção, o operador local). */
  async function exigirNivel4(c: Context): Promise<AtorAlteracao> {
    const operador = await runtime.agentManager.resolverOperador(options.operadorDe(c));
    if (operador.tipo === "dev") return { nome: "Operador local (desenvolvimento)" };
    if (operador.nivelInterno < 4) {
      throw new GovernanceError(
        "NIVEL_INSUFICIENTE",
        `A Central de IA é exclusiva do Nível 4 da Máxima (você tem Nível ${operador.nivelInterno}).`,
      );
    }
    return { nome: operador.nome, usuarioId: operador.ref.userId };
  }

  /** Ator da escrita já autorizada pelo `requireNivel` (operador resolvido no contexto). */
  async function atorAtual(c: Context): Promise<AtorAlteracao> {
    const operador = c.get("operadorResolvido") ?? (await runtime.agentManager.resolverOperador(options.operadorDe(c)));
    return operador.tipo === "dev" ? { nome: "Operador local (desenvolvimento)" } : { nome: operador.nome, usuarioId: operador.ref.userId };
  }

  async function interna(): Promise<string> {
    const id = await central.organizacaoInterna();
    if (!id) throw new GovernanceError("NAO_ENCONTRADO", "Cadastre a Organização interna (Máxima) antes de configurar a IA.");
    return id;
  }

  /** Recusa gravar chave quando a chave-mestra do cofre é efêmera e o banco é persistente. */
  function exigirCofrePersistente(): void {
    if (runtime.config.encryptionKeyEphemeral && store.kind === "postgres") {
      throw new GovernanceError(
        "COFRE_SEM_CHAVE_MESTRA",
        "O servidor está sem a chave-mestra do cofre (CREDENTIALS_ENCRYPTION_KEY): uma chave salva agora ficaria ilegível depois de reiniciar.",
      );
    }
  }

  async function estadoAtual(): Promise<{ orgId: string; s: SnapshotIa }> {
    const orgId = await interna();
    central.invalidar();
    return { orgId, s: await central.carregar() };
  }

  async function conexaoNaTela(orgId: string, conexaoId: string): Promise<ConexaoIa> {
    const [registros, funcoes] = await Promise.all([store.listProvedoresLlm(orgId), store.listIaFuncoes(orgId)]);
    const r = registros.find((x) => x.id === conexaoId);
    if (!r) throw new GovernanceError("NAO_ENCONTRADO", "Conexão de IA não encontrada.");
    return toConexao(r, usosPorConexao(funcoes).get(r.id) ?? []);
  }

  /** Testa a conexão (lista os modelos) e grava o resultado nela. */
  async function testarConexao(orgId: string, conexaoId: string): Promise<TestarConexaoIaResponse> {
    let segredo: Awaited<ReturnType<typeof store.getConexaoIaSecret>>;
    try {
      segredo = await store.getConexaoIaSecret(orgId, conexaoId);
    } catch {
      const mensagem = "A chave salva não pôde ser lida (a chave-mestra do cofre mudou). Troque a chave da conexão.";
      const r = await store.registrarTesteConexaoIa(orgId, conexaoId, { status: "falha", mensagem, em: now() });
      central.invalidar();
      return { ok: false, conexaoId, provider: r.provider, latencyMs: 0, statusCode: null, modelos: [], mensagem, testadoEm: now().toISOString() };
    }
    if (!segredo) throw new GovernanceError("NAO_ENCONTRADO", "Conexão de IA não encontrada.");
    const endpoint = endpointDaConexao(segredo.provider, segredo.baseUrl);
    const probe = endpoint
      ? await probeConexaoIa({ provider: segredo.provider, apiKey: segredo.apiKey, endpoint }, probeDeps)
      : {
          ok: false,
          latencyMs: 0,
          statusCode: null,
          modelos: [],
          mensagem: "Informe o endpoint da conexão.",
          testadoEm: now().toISOString(),
        };
    await store.registrarTesteConexaoIa(orgId, conexaoId, {
      status: probe.ok ? "ok" : "falha",
      mensagem: probe.mensagem,
      ...(probe.ok ? { modelos: probe.modelos } : {}),
      em: new Date(probe.testadoEm),
    });
    central.invalidar();
    return { conexaoId, provider: segredo.provider, ...probe };
  }

  /** Estado das funções com os alertas recentes. */
  async function funcoesNaTela(s: SnapshotIa): Promise<IaFuncaoEstado[]> {
    return central.estadoDasFuncoes(s, await central.alertasRecentes());
  }

  /**
   * Regra Cross-Model ao salvar (ADR-0007): o Auditor (principal e reserva) não pode ser da família
   * do principal do Executor. Sem principal configurado, vale o modelo da variável do servidor.
   */
  function validarCrossModel(s: SnapshotIa): void {
    const exec = central.degrausDaFuncao(s, "executor");
    const aud = central.degrausDaFuncao(s, "auditor");
    const famExec = exec[0]?.familia ?? familiaDoValorDeModelo(central.models.executor);
    const rotuloExec = exec[0] ? exec[0].modelo : central.models.executor;
    const auditores = aud.length
      ? aud.map((d) => ({ familia: d.familia, rotulo: `${d.modelo} (${d.origem})` }))
      : [{ familia: familiaDoValorDeModelo(central.models.auditor), rotulo: `${central.models.auditor} (variável do servidor)` }];
    const conflito = auditores.find((a) => a.familia === famExec);
    if (conflito) {
      throw new GovernanceError(
        "INDEPENDENCIA_CROSS_MODEL",
        `O Auditor (${conflito.rotulo}) não pode ser da mesma família do Executor (${rotuloExec}, família ${famExec}). ` +
          "Escolha para o Auditor um modelo de outro fabricante.",
      );
    }
  }

  // -------------------------------------------------------------------------
  // Leitura
  // -------------------------------------------------------------------------
  admin.get("/ia", async (c) => {
    await exigirNivel4(c);
    const { orgId, s } = await estadoAtual();
    const usos = usosPorConexao(s.funcoes.values());
    const conexoes = [...s.conexoes.values()]
      .map((v) => toConexao(v.record, usos.get(v.record.id) ?? []))
      .sort((a, b) => a.provider.localeCompare(b.provider) || a.criadoEm.localeCompare(b.criadoEm) || a.nome.localeCompare(b.nome));
    const alertas = await central.alertasRecentes();
    const funcoes = central.estadoDasFuncoes(s, alertas);
    const exec = central.cadeiaLlm(s, "executor").utilizaveis[0];
    const aud = central.cadeiaLlm(s, "auditor").utilizaveis[0];
    const crossModel =
      exec && aud
        ? exec.familia !== aud.familia
          ? { ok: true, mensagem: `Executor (${exec.familia}) e Auditor (${aud.familia}) são de famílias diferentes.` }
          : { ok: false, mensagem: `Executor e Auditor estão na mesma família (${exec.familia}): a auditoria não é independente.` }
        : { ok: false, mensagem: aud ? "O Executor está sem modelo utilizável." : "O Auditor está sem modelo utilizável: a auditoria fica só conceitual." };
    const ambiente = LLM_PROVIDERS.flatMap((provider) => {
      const variavel = LLM_PROVIDER_ENV_KEYS[provider];
      return variavel ? [{ provider, variavel, configurada: central.temChaveNoAmbiente(provider) }] : [];
    });
    const resposta: CentralIaResponse = {
      organizationId: orgId,
      conexoes,
      funcoes,
      alertas,
      ambiente,
      crossModel,
      cofreEfemero: runtime.config.encryptionKeyEphemeral && store.kind === "postgres",
    };
    return c.json(resposta);
  });

  // -------------------------------------------------------------------------
  // Conexões
  // -------------------------------------------------------------------------
  admin.post("/ia/conexoes", requireNivel(4, { store, manager: runtime.agentManager }, { acao: "Salvar conexão de IA" }), async (c) => {
    const ator = await atorAtual(c);
    const input = await body(c, CreateConexaoIaRequestSchema);
    exigirCofrePersistente();
    const orgId = await interna();
    const criada = await store.createConexaoIa(orgId, input, ator);
    central.invalidar();
    const teste = await testarConexao(orgId, criada.id);
    const resposta: SalvarConexaoIaResponse = { conexao: await conexaoNaTela(orgId, criada.id), teste };
    return c.json(resposta, 201);
  });

  admin.put("/ia/conexoes/:id", requireNivel(4, { store, manager: runtime.agentManager }, { acao: "Atualizar conexão de IA" }), async (c) => {
    const ator = await atorAtual(c);
    const patch = await body(c, UpdateConexaoIaRequestSchema);
    if (patch.apiKey !== undefined) exigirCofrePersistente();
    const orgId = await interna();
    const conexaoId = c.req.param("id");
    await store.updateConexaoIa(orgId, conexaoId, patch, ator);
    central.invalidar();
    // Chave ou endpoint novos (ou conexão reativada): testa na hora.
    const testar = patch.apiKey !== undefined || patch.baseUrl !== undefined || patch.ativo === true;
    const teste = testar ? await testarConexao(orgId, conexaoId) : null;
    const resposta: SalvarConexaoIaResponse = { conexao: await conexaoNaTela(orgId, conexaoId), teste };
    return c.json(resposta);
  });

  admin.delete("/ia/conexoes/:id", requireNivel(4, { store, manager: runtime.agentManager }, { acao: "Excluir conexão de IA" }), async (c) => {
    const ator = await atorAtual(c);
    const orgId = await interna();
    const conexaoId = c.req.param("id");
    // Agentes que escolheram um modelo desta conexão no Studio (em qualquer Organização).
    const prefixo = formatarModeloDeConexao({ conexaoId, modelo: "" });
    const usam: string[] = [];
    for (const org of await store.listAllOrganizacoes()) {
      const escopos = org.id === orgId ? (["organizacao", "modelo_fazenda"] as const) : (["organizacao"] as const);
      for (const escopo of escopos) {
        for (const a of await store.listAgentesDinamicos(org.id, { escopo })) {
          const d = a.definition;
          if (a.deletedAt) continue;
          if ([d.defaultModel, d.auditorModel].some((m) => typeof m === "string" && m.startsWith(prefixo))) {
            usam.push(`${a.nome} (${escopo === "modelo_fazenda" ? "Modelo Fazenda" : org.nome})`);
          }
        }
      }
    }
    if (usam.length > 0) {
      throw new GovernanceError(
        "CONFLITO",
        `A conexão é o modelo escolhido para ${usam.length === 1 ? "o agente" : "os agentes"} ${usam.slice(0, 5).join(", ")}` +
          `${usam.length > 5 ? ` e mais ${usam.length - 5}` : ""}. Troque o modelo deles no Studio antes de remover.`,
      );
    }
    await store.deleteConexaoIa(orgId, conexaoId, ator);
    central.invalidar();
    return c.json({ ok: true });
  });

  admin.post("/ia/conexoes/:id/testar", requireNivel(4, { store, manager: runtime.agentManager }, { acao: "Testar conexão de IA" }), async (c) => {
    const orgId = await interna();
    return c.json(await testarConexao(orgId, c.req.param("id")));
  });

  // -------------------------------------------------------------------------
  // Funções
  // -------------------------------------------------------------------------
  const parseFuncao = (raw: string): IaFuncao => {
    const parsed = IaFuncaoSchema.safeParse(raw);
    if (!parsed.success) throw new GovernanceError("NAO_ENCONTRADO", `Função de IA desconhecida: '${raw}'.`);
    return parsed.data;
  };

  admin.put("/ia/funcoes/:funcao", requireNivel(4, { store, manager: runtime.agentManager }, { acao: "Editar função de IA" }), async (c) => {
    const ator = await atorAtual(c);
    const funcao = parseFuncao(c.req.param("funcao"));
    const input = await body(c, UpdateIaFuncaoRequestSchema);
    if (IA_FUNCOES_DESLIGADAS.includes(funcao)) {
      throw new GovernanceError("ENTRADA_INVALIDA", `${IA_FUNCAO_LABELS[funcao]} ainda não está disponível na plataforma.`);
    }
    const { orgId, s } = await estadoAtual();
    const permitidos = tiposDeConexaoDaFuncao(funcao);
    for (const [papel, ref] of [["principal", input.principal], ["reserva", input.reserva ?? null]] as const) {
      if (!ref) continue;
      const conexao = s.conexoes.get(ref.conexaoId);
      if (!conexao) throw new GovernanceError("NAO_ENCONTRADO", `A conexão escolhida para o ${papel} não existe.`);
      if (!permitidos.includes(conexao.record.provider)) {
        throw new GovernanceError(
          "ENTRADA_INVALIDA",
          `${IA_FUNCAO_LABELS[funcao]} não funciona com conexões ${LLM_PROVIDER_LABELS[conexao.record.provider]}: ` +
            `use ${permitidos.map((p) => LLM_PROVIDER_LABELS[p]).join(", ")}.`,
        );
      }
    }
    const proposta: IaFuncaoRecord = {
      organizationId: orgId,
      funcao,
      principal: input.principal,
      reserva: input.reserva ?? null,
      parametros: input.parametros ?? s.funcoes.get(funcao)?.parametros ?? {},
      atualizadoPor: ator.nome,
      atualizadoEm: now().toISOString(),
    };
    if (funcao === "executor" || funcao === "auditor") {
      validarCrossModel({ ...s, funcoes: new Map(s.funcoes).set(funcao, proposta) });
    }
    await store.upsertIaFuncao(
      orgId,
      funcao,
      { principal: proposta.principal, reserva: proposta.reserva, parametros: proposta.parametros },
      ator,
    );
    const depois = (await estadoAtual()).s;
    const estado = (await funcoesNaTela(depois)).find((f) => f.funcao === funcao)!;
    return c.json(estado);
  });

  admin.post("/ia/funcoes/:funcao/testar", requireNivel(4, { store, manager: runtime.agentManager }, { acao: "Testar função de IA" }), async (c) => {
    const funcao = parseFuncao(c.req.param("funcao"));
    const { s } = await estadoAtual();
    const testadoEm = now().toISOString();
    if (IA_FUNCOES_DESLIGADAS.includes(funcao)) {
      const r: TestarIaFuncaoResponse = {
        ok: false,
        funcao,
        respondeu: null,
        modelo: null,
        latencyMs: 0,
        amostra: null,
        tentativas: [],
        mensagem: `${IA_FUNCAO_LABELS[funcao]} ainda não está disponível na plataforma.`,
        testadoEm,
      };
      return c.json(r);
    }
    const { utilizaveis } = funcao === "transcricao" ? central.cadeiaTranscricao(s) : central.cadeiaLlm(s, funcao as FuncaoLlm);
    const tentativas: TestarIaFuncaoResponse["tentativas"] = [];
    const inicioTotal = performance.now();
    for (const d of utilizaveis) {
      const inicio = performance.now();
      try {
        let amostra: string;
        if (funcao === "transcricao") {
          const t = new WhisperTranscriber({
            baseUrl: d.endpoint!,
            ...(d.apiKey ? { apiKey: d.apiKey } : {}),
            model: d.modelo,
            language: "pt",
            timeoutMs: TESTE_FUNCAO_TIMEOUT_MS,
            ...(options.fetch ? { fetch: options.fetch } : {}),
          });
          amostra = await t.transcribe({ buffer: amostraDeAudio(), mimeType: "audio/wav", filename: "teste.wav" });
        } else {
          const modelo = central.modeloDoDegrau(d);
          const resultado = await modelo.doGenerate({
            prompt: [{ role: "user", content: [{ type: "text", text: "Responda apenas com a palavra: ok" }] }],
            maxOutputTokens: 16,
            abortSignal: AbortSignal.timeout(TESTE_FUNCAO_TIMEOUT_MS),
          } as Parameters<typeof modelo.doGenerate>[0]);
          amostra = await textoDaResposta(resultado);
        }
        const latencyMs = Math.max(0, Math.round(performance.now() - inicio));
        tentativas.push({ origem: origemParaTela(d.origem), modelo: d.routerId, ok: true, mensagem: "Respondeu.", latencyMs });
        const r: TestarIaFuncaoResponse = {
          ok: true,
          funcao,
          respondeu: origemParaTela(d.origem),
          modelo: d.routerId,
          latencyMs: Math.max(0, Math.round(performance.now() - inicioTotal)),
          amostra: amostra.trim().slice(0, 200) || null,
          tentativas,
          mensagem:
            tentativas.length > 1
              ? `O principal falhou; respondeu ${d.routerId} (${origemParaTela(d.origem) === "ambiente" ? "variável do servidor" : origemParaTela(d.origem)}).`
              : `${d.routerId} respondeu.`,
          testadoEm,
        };
        return c.json(r);
      } catch (error) {
        tentativas.push({
          origem: origemParaTela(d.origem),
          modelo: d.routerId,
          ok: false,
          mensagem: mensagemSegura(error, [d.apiKey]),
          latencyMs: Math.max(0, Math.round(performance.now() - inicio)),
        });
      }
    }
    const r: TestarIaFuncaoResponse = {
      ok: false,
      funcao,
      respondeu: null,
      modelo: null,
      latencyMs: Math.max(0, Math.round(performance.now() - inicioTotal)),
      amostra: null,
      tentativas,
      mensagem: utilizaveis.length
        ? "Nenhum modelo da cadeia respondeu. Veja cada tentativa abaixo."
        : `${IA_FUNCAO_LABELS[funcao]} está sem modelo utilizável: escolha um principal numa conexão ativa.`,
      testadoEm,
    };
    return c.json(r);
  });

  // -------------------------------------------------------------------------
  // Studio: modelos das conexões ativas (sem chave nenhuma)
  // -------------------------------------------------------------------------
  admin.get("/organizacoes/:orgId/studio/modelos", async (c) => {
    const orgId = c.req.param("orgId");
    const org = await store.getOrganizacao(orgId).catch(() => null);
    if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    const s = await central.carregar();
    const padraoDa = (funcao: FuncaoLlm): StudioModeloPadrao => {
      const d = central.primeiroDegrau(funcao);
      const rotulo = !d.utilizavel
        ? "sem modelo utilizável"
        : d.conexaoNome
          ? `${d.modelo} · ${d.conexaoNome}`
          : `${d.routerId} · variável do servidor`;
      return { rotulo, familia: d.familia };
    };
    const opcoes: StudioModeloOpcao[] = [];
    const vistos = new Set<string>();
    const ativas = [...s.conexoes.values()].filter((v) => v.record.ativo && v.record.hasKey);
    const emUso = new Map<string, Set<string>>();
    for (const f of s.funcoes.values()) {
      for (const ref of [f.principal, f.reserva]) {
        if (ref) emUso.set(ref.conexaoId, (emUso.get(ref.conexaoId) ?? new Set()).add(ref.modelo));
      }
    }
    for (const v of ativas.sort((a, b) => a.record.nome.localeCompare(b.record.nome))) {
      const modelos = [...new Set([...(emUso.get(v.record.id) ?? []), ...v.record.modelos])].filter((m) => modeloServeParaFuncao("executor", m));
      for (const modelo of modelos) {
        const valor = formatarModeloDeConexao({ conexaoId: v.record.id, modelo });
        if (vistos.has(valor)) continue;
        vistos.add(valor);
        opcoes.push({
          valor,
          modelo,
          conexaoId: v.record.id,
          conexaoNome: v.record.nome,
          provider: v.record.provider,
          familia: familiaDoModelo(v.record.provider, modelo, v.record.id),
        });
      }
    }
    const resposta: StudioModelosResponse = {
      padrao: { roteador: padraoDa("roteador"), executor: padraoDa("executor"), auditor: padraoDa("auditor") },
      padraoAgenteNovo: DEFAULT_EXECUTOR_MODEL,
      opcoes,
    };
    return c.json(resposta);
  });
}
