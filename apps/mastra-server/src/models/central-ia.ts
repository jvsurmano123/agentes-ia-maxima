/**
 * Central de IA (ADR-0014): qual modelo atende cada Função de IA, decidido a cada chamada.
 *
 * - As Conexões e Funções da Organização interna (Máxima) valem para todas as Organizações.
 * - Cadeia de uma chamada: [modelo escolhido para o agente no Studio] → principal → reserva.
 *   Só entram degraus utilizáveis (conexão ativa, chave legível, endpoint permitido); os
 *   pulados viram alerta. Com menos de 2 degraus, as variáveis do servidor completam a cadeia
 *   (reserva de emergência). No máximo 3 degraus.
 * - Cada degrau é um `ModelRouterLanguageModel` apontado para o endpoint da conexão e
 *   embrulhado por um instrumentador: a falha de um degrau passa na hora ao próximo (sem as
 *   repetições do Mastra), vira alerta (no máximo 1 por função a cada 10 min, gravado na
 *   auditoria da Máxima) e o Raio-X mostra o modelo que respondeu de fato.
 * - Cache de 30 s, invalidado em toda escrita feita pela API.
 * - As chaves só circulam aqui dentro: nunca vão para log, alerta, auditoria ou resposta.
 */
import type { ModelWithRetries } from "@mastra/core/agent";
import { ModelRouterLanguageModel, ModelsDevGateway, type MastraModelConfig } from "@mastra/core/llm";
import { WhisperTranscriber, type AudioTranscriber } from "@maxima/channel-whatsapp";
import type { AuditLogRecord, GovernanceStore, IaFuncaoId, IaFuncaoRecord, ProvedorLlmRecord } from "@maxima/governance-db";
import {
  IA_FUNCAO_LABELS,
  IA_FUNCOES_DESLIGADAS,
  IaAlertaTipoSchema,
  IaFuncaoSchema,
  LLM_PROVIDER_ENV_KEYS,
  LLM_PROVIDERS,
  LLM_PROVIDERS_TRANSCRICAO,
  endpointDaConexao,
  familiaDoModelo,
  familiaDoValorDeModelo,
  lerModeloDeConexao,
  type IaAlerta,
  type IaAlertaTipo,
  type IaCandidato,
  type IaFuncaoEstado,
  type IaFuncaoSituacao,
  type LlmProvider,
} from "@maxima/shared-types";
import { assertSafeProbeUrl, type LookupLike } from "../admin/probes.js";
import type { ModelConfig } from "../config.js";

export type FuncaoLlm = "roteador" | "executor" | "auditor";
export type OrigemCandidato = "agente" | "principal" | "reserva" | "ambiente";

/** Um degrau da cadeia. `apiKey` é de uso interno: nunca sai deste módulo em resposta ou log. */
export interface CandidatoIa {
  origem: OrigemCandidato;
  funcao: IaFuncaoId;
  provider: LlmProvider | null;
  conexaoId: string | null;
  conexaoNome: string | null;
  /** Nome do modelo dentro da conexão (ex.: `llama-3.3-70b-versatile`). */
  modelo: string;
  /** Id no formato do Model Router (`groq/llama-3.3-70b-versatile`). */
  routerId: string;
  familia: string;
  utilizavel: boolean;
  motivo: string | null;
  /** Tipo de problema quando não é utilizável (para o alerta). */
  problema: IaAlertaTipo | null;
  apiKey: string | null;
  endpoint: string | null;
  /** `true` quando a conexão tem endpoint próprio (diferente do padrão do tipo). */
  endpointProprio: boolean;
}

/** Uma chamada de modelo concluída (Raio-X). */
export interface ChamadaModelo {
  funcao: IaFuncaoId;
  origem: OrigemCandidato;
  routerId: string;
  conexaoNome: string | null;
  ok: boolean;
  /** Motivo curto da falha (status HTTP ou classe do erro). Nunca contém a chave. */
  erro: string | null;
  em: string;
}

interface ConexaoViva {
  record: ProvedorLlmRecord;
  apiKey: string | null;
  chaveIlegivel: boolean;
  endpoint: string | null;
  /** Motivo do bloqueio anti-SSRF do endpoint próprio, se houver. */
  bloqueio: string | null;
}

export interface SnapshotIa {
  /** Organização interna (Máxima), dona das conexões. `null` quando ainda não existe. */
  organizationId: string | null;
  conexoes: Map<string, ConexaoViva>;
  funcoes: Map<IaFuncaoId, IaFuncaoRecord>;
  expiraEm: number;
}

export interface CentralIaOptions {
  store: Pick<
    GovernanceStore,
    "listAllOrganizacoes" | "listProvedoresLlm" | "listIaFuncoes" | "getConexaoIaSecret" | "appendAuditLog" | "listAuditLogs"
  >;
  /** Modelos das variáveis do servidor (`DEFAULT_*_MODEL`): reserva de emergência. */
  models: ModelConfig;
  /** Transcrição pelas variáveis do servidor (`WHISPER_*`/`OPENAI_API_KEY`): reserva de emergência. */
  whisper?: { baseUrl: string | undefined; apiKey: string | undefined; model: string };
  env?: Record<string, string | undefined>;
  ttlMs?: number;
  now?: () => number;
  lookup?: LookupLike;
  /** `fetch` da transcrição (injetável nos testes). */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  warn?: (message: string) => void;
}

export const ALERTA_INTERVALO_MS = 10 * 60_000;
export const ALERTA_EVENT_TYPE = "ia.alerta";
const MAX_DEGRAUS = 3;

/** Cadeia de emergência das variáveis do servidor, por função. */
function cadeiaDoAmbiente(models: ModelConfig, funcao: FuncaoLlm): string[] {
  switch (funcao) {
    case "auditor":
      return [models.auditor, models.auditorFallback];
    case "roteador":
      return [models.router, models.executor];
    default:
      return [models.executor, models.executorFallback];
  }
}

/** Variáveis aceitas para cada tipo (a primeira é a documentada). */
const VARIAVEIS_DO_TIPO: Partial<Record<LlmProvider, readonly string[]>> = {
  google: ["GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY"],
};

function isLlmProvider(value: string): value is LlmProvider {
  return (LLM_PROVIDERS as readonly string[]).includes(value);
}

/** Tipo de conexão de um id do Model Router (`gemini/...` conta como Google). */
export function tipoDoRouterId(routerId: string): LlmProvider | null {
  const tipo = routerId.trim().toLowerCase().split("/")[0] ?? "";
  if (tipo === "gemini") return "google";
  return isLlmProvider(tipo) && tipo !== "openai_compativel" ? tipo : null;
}

function rotuloOrigem(origem: OrigemCandidato): string {
  return origem === "agente" ? "modelo do agente" : origem === "ambiente" ? "variável do servidor" : origem;
}

/** Descrição curta de uma falha de modelo, sem dados sensíveis. */
function motivoDaFalha(error: unknown): string {
  const e = error as { statusCode?: unknown; status?: unknown; name?: unknown; message?: unknown } | null;
  const status = typeof e?.statusCode === "number" ? e.statusCode : typeof e?.status === "number" ? e.status : null;
  if (status) return `HTTP ${status}`;
  const nome = typeof e?.name === "string" ? e.name : "";
  if (/timeout|abort/i.test(nome)) return "tempo esgotado";
  if (nome === "AI_APICallError") return "falha de conexão";
  if (nome && nome !== "Error") return nome.slice(0, 60);
  return "falha na chamada";
}

/**
 * Faz o Mastra desistir na hora deste degrau e passar ao próximo. Sem isso, ele repete o
 * mesmo modelo (2 vezes, ~3 s cada) antes de chegar ao reserva.
 */
function semRepetir(error: unknown): void {
  if (error && typeof error === "object") {
    try {
      Object.defineProperty(error, "isRetryable", { value: false, configurable: true, writable: true });
    } catch {
      // Erro congelado: o Mastra repete, mas o reserva ainda entra depois.
    }
  }
}

// ---------------------------------------------------------------------------
// Endpoint próprio: gateway models.dev com a URL da conexão
// ---------------------------------------------------------------------------
class EndpointGateway extends ModelsDevGateway {
  constructor(private readonly endpoint: string) {
    super({});
  }
  override buildUrl(): string {
    return this.endpoint;
  }
}

// ---------------------------------------------------------------------------
// Instrumentador: registra quem respondeu e quem falhou, sem tocar no conteúdo
// ---------------------------------------------------------------------------
type ResultadoInterno = Awaited<ReturnType<ModelRouterLanguageModel["doStream"]>>;
type OpcoesChamada = Parameters<ModelRouterLanguageModel["doStream"]>[0];

class ModeloInstrumentado {
  readonly specificationVersion = "v2" as const;

  /**
   * @param temProximo há outro degrau depois deste: a falha passa a ele na hora (sem repetir).
   * @param aoTerminar chamado uma vez por tentativa, com o resultado.
   */
  constructor(
    private readonly inner: ModelRouterLanguageModel,
    private readonly temProximo: boolean,
    private readonly aoTerminar: (ok: boolean, erro: string | null) => void,
  ) {}

  get provider(): string {
    return this.inner.provider;
  }
  get modelId(): string {
    return this.inner.modelId;
  }
  get supportedUrls(): ModelRouterLanguageModel["supportedUrls"] {
    return this.inner.supportedUrls;
  }

  async doGenerate(options: OpcoesChamada): Promise<ResultadoInterno> {
    return this.acompanhar(() => this.inner.doGenerate(options), "generate");
  }

  async doStream(options: OpcoesChamada): Promise<ResultadoInterno> {
    return this.acompanhar(() => this.inner.doStream(options), "stream");
  }

  private async acompanhar(chamar: () => Promise<ResultadoInterno>, modo: "generate" | "stream"): Promise<ResultadoInterno> {
    let resultado: ResultadoInterno;
    try {
      resultado = await chamar();
    } catch (error) {
      this.aoTerminar(false, motivoDaFalha(error));
      if (this.temProximo) semRepetir(error);
      throw error;
    }
    // `doGenerate` já traz a resposta inteira (o Mastra junta um stream que ninguém precisa ler).
    if (modo === "generate" && Array.isArray((resultado as { content?: unknown }).content)) {
      this.aoTerminar(true, null);
      return resultado;
    }
    const stream = (resultado as { stream?: unknown }).stream;
    if (!(stream instanceof ReadableStream)) {
      this.aoTerminar(true, null);
      return resultado;
    }
    // Stream: o resultado sai no primeiro `error` ou no `finish` (ou no fim, se não vier `finish`).
    let concluido = false;
    const { aoTerminar, temProximo } = this;
    const concluir = (ok: boolean, erro: string | null) => {
      if (concluido) return;
      concluido = true;
      aoTerminar(ok, erro);
    };
    const acompanhado = stream.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          const parte = chunk as { type?: unknown; error?: unknown } | null;
          if (parte?.type === "error") {
            concluir(false, motivoDaFalha(parte.error));
            if (temProximo) semRepetir(parte.error);
          } else if (parte?.type === "finish") {
            concluir(true, null);
          }
          controller.enqueue(chunk);
        },
        flush() {
          concluir(true, null);
        },
      }),
    );
    return { ...resultado, stream: acompanhado } as ResultadoInterno;
  }
}

// ---------------------------------------------------------------------------
// Central de IA
// ---------------------------------------------------------------------------
export class CentralIa {
  private atual: SnapshotIa | null = null;
  private carregando: Promise<SnapshotIa> | null = null;
  private readonly ultimosAlertas = new Map<string, number>();
  private readonly gateways = new Map<string, EndpointGateway>();
  private readonly env: Record<string, string | undefined>;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(private readonly options: CentralIaOptions) {
    this.env = options.env ?? process.env;
    this.ttlMs = options.ttlMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  get models(): ModelConfig {
    return this.options.models;
  }

  /** Configuração atual (cache de 30 s, uma carga por vez). */
  async carregar(): Promise<SnapshotIa> {
    if (this.atual && this.atual.expiraEm > this.now()) return this.atual;
    if (this.carregando) return this.carregando;
    this.carregando = this.montar()
      .then((s) => {
        this.atual = s;
        return s;
      })
      .finally(() => {
        this.carregando = null;
      });
    return this.carregando;
  }

  /** Última configuração carregada (síncrona; `null` antes da primeira carga). */
  ultimo(): SnapshotIa | null {
    return this.atual;
  }

  /** Descarta o cache: a próxima chamada lê o banco de novo. */
  invalidar(): void {
    this.atual = null;
  }

  /** Organização interna (Máxima): a mais antiga ativa. */
  async organizacaoInterna(): Promise<string | null> {
    const orgs = await this.options.store.listAllOrganizacoes();
    const internas = orgs.filter((o) => o.tipo === "interna" && o.ativa).sort((a, b) => a.criadoEm.localeCompare(b.criadoEm));
    return internas[0]?.id ?? null;
  }

  private vazio(organizationId: string | null, ttlMs = this.ttlMs): SnapshotIa {
    return { organizationId, conexoes: new Map(), funcoes: new Map(), expiraEm: this.now() + ttlMs };
  }

  private async montar(): Promise<SnapshotIa> {
    let organizationId: string | null = null;
    try {
      organizationId = await this.organizacaoInterna();
      if (!organizationId) return this.vazio(null);
      const [registros, funcoes] = await Promise.all([
        this.options.store.listProvedoresLlm(organizationId),
        this.options.store.listIaFuncoes(organizationId),
      ]);
      const conexoes = new Map<string, ConexaoViva>();
      for (const record of registros) {
        let apiKey: string | null = null;
        let chaveIlegivel = false;
        if (record.hasKey) {
          try {
            apiKey = (await this.options.store.getConexaoIaSecret(organizationId, record.id))?.apiKey ?? null;
          } catch {
            chaveIlegivel = true;
          }
        }
        const endpoint = endpointDaConexao(record.provider, record.baseUrl);
        let bloqueio: string | null = null;
        if (record.baseUrl && endpoint) {
          try {
            await assertSafeProbeUrl(endpoint, this.options.lookup);
          } catch (error) {
            bloqueio = error instanceof Error ? error.message : "Endpoint bloqueado.";
          }
        }
        conexoes.set(record.id, { record, apiKey, chaveIlegivel, endpoint, bloqueio });
      }
      return {
        organizationId,
        conexoes,
        funcoes: new Map(funcoes.map((f) => [f.funcao, f] as const)),
        expiraEm: this.now() + this.ttlMs,
      };
    } catch (error) {
      // Banco indisponível: mantém a última configuração por mais um ciclo curto; sem ela, só o ambiente.
      this.options.warn?.(`[central-ia] não foi possível ler a Central de IA: ${error instanceof Error ? error.name : "erro"}.`);
      if (this.atual) return { ...this.atual, expiraEm: this.now() + 5_000 };
      return this.vazio(organizationId, 5_000);
    }
  }

  // -------------------------------------------------------------------------
  // Degraus
  // -------------------------------------------------------------------------
  /** O servidor tem a variável de ambiente do tipo (reserva de emergência)? */
  temChaveNoAmbiente(provider: LlmProvider): boolean {
    return this.chaveDoAmbiente(provider) !== null;
  }

  private chaveDoAmbiente(provider: LlmProvider): string | null {
    const variaveis = VARIAVEIS_DO_TIPO[provider] ?? (LLM_PROVIDER_ENV_KEYS[provider] ? [LLM_PROVIDER_ENV_KEYS[provider]!] : []);
    for (const nome of variaveis) {
      const v = this.env[nome]?.trim();
      if (v) return v;
    }
    return null;
  }

  private degrauDeConexao(
    s: SnapshotIa,
    origem: OrigemCandidato,
    funcao: IaFuncaoId,
    ref: { conexaoId: string; modelo: string },
  ): CandidatoIa {
    const c = s.conexoes.get(ref.conexaoId);
    if (!c) {
      return {
        origem,
        funcao,
        provider: null,
        conexaoId: ref.conexaoId,
        conexaoNome: null,
        modelo: ref.modelo,
        routerId: ref.modelo,
        familia: familiaDoModelo("", ref.modelo, ref.conexaoId),
        utilizavel: false,
        motivo: "A conexão escolhida não existe mais.",
        problema: origem === "agente" ? "modelo_do_agente_indisponivel" : "sem_modelo",
        apiKey: null,
        endpoint: null,
        endpointProprio: false,
      };
    }
    const { record } = c;
    const [motivo, problema]: [string | null, IaAlertaTipo | null] = !record.ativo
      ? ["Conexão desativada.", "conexao_desativada"]
      : c.chaveIlegivel
        ? ["A chave salva não pôde ser lida (a chave-mestra do cofre mudou). Troque a chave da conexão.", "chave_ilegivel"]
        : !c.apiKey
          ? ["Conexão sem chave.", "sem_modelo"]
          : c.bloqueio
            ? [c.bloqueio, "sem_modelo"]
            : !c.endpoint
              ? ["Conexão sem endpoint.", "sem_modelo"]
              : [null, null];
    return {
      origem,
      funcao,
      provider: record.provider,
      conexaoId: record.id,
      conexaoNome: record.nome,
      modelo: ref.modelo,
      routerId: `${record.provider}/${ref.modelo}`,
      familia: familiaDoModelo(record.provider, ref.modelo, record.id),
      utilizavel: motivo === null,
      motivo,
      problema: motivo === null ? null : origem === "agente" ? "modelo_do_agente_indisponivel" : problema,
      apiKey: motivo === null ? c.apiKey : null,
      endpoint: c.endpoint,
      endpointProprio: !!record.baseUrl,
    };
  }

  /** Degrau por id do Model Router: usa a conexão ativa mais antiga do tipo, senão a variável do servidor. */
  private degrauDeRouterId(s: SnapshotIa, origem: OrigemCandidato, funcao: IaFuncaoId, routerId: string): CandidatoIa {
    const id = routerId.trim();
    const provider = tipoDoRouterId(id);
    const modelo = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
    if (provider && origem !== "ambiente") {
      const conexao = [...s.conexoes.values()]
        .filter((c) => c.record.provider === provider && c.record.ativo && c.apiKey && !c.bloqueio && c.endpoint)
        .sort((a, b) => a.record.criadoEm.localeCompare(b.record.criadoEm))[0];
      if (conexao) return this.degrauDeConexao(s, origem, funcao, { conexaoId: conexao.record.id, modelo });
    }
    const familia = familiaDoValorDeModelo(id);
    if (!provider) {
      // Gateways e fornecedores fora da Central: o próprio Mastra lê a variável do servidor.
      return {
        origem,
        funcao,
        provider: null,
        conexaoId: null,
        conexaoNome: null,
        modelo,
        routerId: id,
        familia,
        utilizavel: true,
        motivo: null,
        problema: null,
        apiKey: null,
        endpoint: null,
        endpointProprio: false,
      };
    }
    const apiKey = this.chaveDoAmbiente(provider);
    const variavel = LLM_PROVIDER_ENV_KEYS[provider];
    return {
      origem,
      funcao,
      provider,
      conexaoId: null,
      conexaoNome: null,
      modelo,
      routerId: id,
      familia,
      utilizavel: !!apiKey,
      motivo: apiKey ? null : `Sem conexão de ${provider} na Central de IA e sem a variável ${variavel ?? "de ambiente"} no servidor.`,
      problema: apiKey ? null : origem === "agente" ? "modelo_do_agente_indisponivel" : "sem_modelo",
      apiKey,
      endpoint: null,
      endpointProprio: false,
    };
  }

  private degrauDoAgente(s: SnapshotIa, funcao: FuncaoLlm, valor: string): CandidatoIa {
    const ref = lerModeloDeConexao(valor);
    return ref ? this.degrauDeConexao(s, "agente", funcao, ref) : this.degrauDeRouterId(s, "agente", funcao, valor);
  }

  /** Degraus configurados na Central para a função (principal, reserva), utilizáveis ou não. */
  degrausDaFuncao(s: SnapshotIa, funcao: IaFuncaoId): CandidatoIa[] {
    const cfg = s.funcoes.get(funcao);
    const out: CandidatoIa[] = [];
    if (cfg?.principal) out.push(this.degrauDeConexao(s, "principal", funcao, cfg.principal));
    if (cfg?.reserva) out.push(this.degrauDeConexao(s, "reserva", funcao, cfg.reserva));
    return out;
  }

  /**
   * Cadeia de uma função de linguagem: `utilizaveis` (na ordem) e `pulados` (com o motivo).
   * O ambiente só entra para completar uma cadeia com menos de 2 degraus.
   */
  cadeiaLlm(s: SnapshotIa, funcao: FuncaoLlm, modeloDoAgente?: string | null): { utilizaveis: CandidatoIa[]; pulados: CandidatoIa[] } {
    const todos: CandidatoIa[] = [];
    if (modeloDoAgente?.trim()) todos.push(this.degrauDoAgente(s, funcao, modeloDoAgente));
    todos.push(...this.degrausDaFuncao(s, funcao));
    const utilizaveis: CandidatoIa[] = [];
    const chave = (c: CandidatoIa) => `${c.conexaoId ?? "ambiente"}|${c.routerId}`;
    const vistos = new Set<string>();
    for (const c of todos) {
      if (!c.utilizavel || vistos.has(chave(c))) continue;
      vistos.add(chave(c));
      utilizaveis.push(c);
    }
    if (utilizaveis.length < 2) {
      // A reserva de emergência do Auditor nunca é da família do Executor (ADR-0007).
      const familiaDoExecutor = funcao === "auditor" ? this.cadeiaLlm(s, "executor").utilizaveis[0]?.familia : undefined;
      for (const id of cadeiaDoAmbiente(this.options.models, funcao)) {
        const c = this.degrauDeRouterId(s, "ambiente", funcao, id);
        if (!c.utilizavel || vistos.has(chave(c)) || c.familia === familiaDoExecutor) continue;
        vistos.add(chave(c));
        utilizaveis.push(c);
      }
    }
    return { utilizaveis: utilizaveis.slice(0, MAX_DEGRAUS), pulados: todos.filter((c) => !c.utilizavel) };
  }

  /** Degrau que responde primeiro (descrição síncrona para a regra Cross-Model e o Raio-X). */
  primeiroDegrau(funcao: FuncaoLlm, modeloDoAgente?: string | null): CandidatoIa {
    const s = this.atual ?? this.vazio(null);
    const { utilizaveis } = this.cadeiaLlm(s, funcao, modeloDoAgente);
    return utilizaveis[0] ?? this.degrauDeRouterId(s, "ambiente", funcao, cadeiaDoAmbiente(this.options.models, funcao)[0]!);
  }

  /** Há algum degrau utilizável para a função? */
  async temModelo(funcao: FuncaoLlm): Promise<boolean> {
    return this.cadeiaLlm(await this.carregar(), funcao).utilizaveis.length > 0;
  }

  // -------------------------------------------------------------------------
  // Modelos para o Mastra
  // -------------------------------------------------------------------------
  private gatewayPara(endpoint: string): EndpointGateway {
    let gw = this.gateways.get(endpoint);
    if (!gw) {
      gw = new EndpointGateway(endpoint);
      this.gateways.set(endpoint, gw);
    }
    return gw;
  }

  /** Modelo de linguagem do degrau (o chamador garante que é utilizável). */
  modeloDoDegrau(c: CandidatoIa): ModelRouterLanguageModel {
    if (c.provider === "openai_compativel" && c.endpoint && c.apiKey) {
      return new ModelRouterLanguageModel({ id: `openai-compatible/${c.modelo}`, url: c.endpoint, apiKey: c.apiKey } as never);
    }
    if (c.provider && c.apiKey) {
      const gateways = c.endpointProprio && c.endpoint ? [this.gatewayPara(c.endpoint)] : undefined;
      return new ModelRouterLanguageModel({ id: c.routerId as `${string}/${string}`, apiKey: c.apiKey }, gateways);
    }
    return new ModelRouterLanguageModel(c.routerId as `${string}/${string}`);
  }

  /**
   * Cadeia pronta para o `Agent` do Mastra. Avisa (com limite) os degraus pulados e a falha
   * do principal; `aoChamar` recebe cada chamada concluída (Raio-X).
   */
  async modelosPara(
    funcao: FuncaoLlm,
    modeloDoAgente: string | null | undefined,
    aoChamar?: (chamada: ChamadaModelo) => void,
  ): Promise<ModelWithRetries[]> {
    const s = await this.carregar();
    const { utilizaveis, pulados } = this.cadeiaLlm(s, funcao, modeloDoAgente);
    for (const p of pulados) this.alertarDegrau(p);
    if (utilizaveis.length === 0) {
      this.alertar({
        funcao,
        tipo: "sem_modelo",
        mensagem: `${IA_FUNCAO_LABELS[funcao]}: nenhum modelo utilizável na Central de IA nem nas variáveis do servidor.`,
      });
      // O próprio Mastra explica a falta de chave na resposta de erro.
      return [{ model: cadeiaDoAmbiente(this.options.models, funcao)[0]! as MastraModelConfig, maxRetries: 0 }];
    }
    return utilizaveis.map((c, i): ModelWithRetries => {
      const ultimo = i === utilizaveis.length - 1;
      const proximo = utilizaveis[i + 1];
      const modelo = new ModeloInstrumentado(this.modeloDoDegrau(c), !!proximo, (ok, erro) => {
        aoChamar?.({
          funcao,
          origem: c.origem,
          routerId: c.routerId,
          conexaoNome: c.conexaoNome,
          ok,
          erro,
          em: new Date(this.now()).toISOString(),
        });
        if (!ok && proximo) {
          this.alertar({
            funcao,
            tipo: "principal_falhou",
            mensagem:
              `${IA_FUNCAO_LABELS[funcao]}: ${c.routerId} (${rotuloOrigem(c.origem)}) falhou (${erro ?? "erro"}); ` +
              `a plataforma passou para ${proximo.routerId} (${rotuloOrigem(proximo.origem)}).`,
          });
        }
      });
      return {
        id: `${c.origem}:${c.routerId}`,
        model: { id: c.routerId, model: modelo } as unknown as MastraModelConfig,
        // A falha passa na hora ao próximo degrau (ver `semRepetir`); o último tenta mais uma vez.
        maxRetries: ultimo ? 1 : 0,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Transcrição
  // -------------------------------------------------------------------------
  /** Degraus de transcrição: principal, reserva e, por fim, as variáveis `WHISPER_*` do servidor. */
  cadeiaTranscricao(s: SnapshotIa): { utilizaveis: CandidatoIa[]; pulados: CandidatoIa[] } {
    const todos = this.degrausDaFuncao(s, "transcricao").map((c) =>
      c.provider && !LLM_PROVIDERS_TRANSCRICAO.includes(c.provider)
        ? { ...c, utilizavel: false, motivo: "Este tipo de conexão não faz transcrição.", problema: "sem_modelo" as const }
        : c,
    );
    const utilizaveis = todos.filter((c) => c.utilizavel);
    const w = this.options.whisper;
    if (w?.baseUrl && utilizaveis.length < 2) {
      utilizaveis.push({
        origem: "ambiente",
        funcao: "transcricao",
        provider: null,
        conexaoId: null,
        conexaoNome: null,
        modelo: w.model,
        routerId: `whisper/${w.model}`,
        familia: familiaDoValorDeModelo(w.model),
        utilizavel: true,
        motivo: null,
        problema: null,
        apiKey: w.apiKey ?? null,
        endpoint: w.baseUrl,
        endpointProprio: true,
      });
    }
    return { utilizaveis: utilizaveis.slice(0, MAX_DEGRAUS), pulados: todos.filter((c) => !c.utilizavel) };
  }

  /** Transcritor montado na hora, pela função Transcrição; `null` quando nada está configurado. */
  async transcritor(): Promise<AudioTranscriber | null> {
    const s = await this.carregar();
    const { utilizaveis, pulados } = this.cadeiaTranscricao(s);
    for (const p of pulados) this.alertarDegrau(p);
    if (utilizaveis.length === 0) return null;
    const idioma = typeof s.funcoes.get("transcricao")?.parametros?.idioma === "string"
      ? String(s.funcoes.get("transcricao")!.parametros.idioma)
      : "pt";
    return {
      transcribe: async (audio) => {
        let ultimoErro: unknown = null;
        for (const [i, c] of utilizaveis.entries()) {
          const t = new WhisperTranscriber({
            baseUrl: c.endpoint!,
            ...(c.apiKey ? { apiKey: c.apiKey } : {}),
            model: c.modelo,
            language: idioma,
            ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
          });
          try {
            return await t.transcribe(audio);
          } catch (error) {
            ultimoErro = error;
            const proximo = utilizaveis[i + 1];
            if (proximo) {
              this.alertar({
                funcao: "transcricao",
                tipo: "principal_falhou",
                mensagem:
                  `Transcrição: ${c.modelo} (${rotuloOrigem(c.origem)}) falhou (${motivoDaFalha(error)}); ` +
                  `a plataforma passou para ${proximo.modelo} (${rotuloOrigem(proximo.origem)}).`,
              });
            }
          }
        }
        throw ultimoErro instanceof Error ? ultimoErro : new Error("Falha na transcrição.");
      },
    };
  }

  // -------------------------------------------------------------------------
  // Alertas
  // -------------------------------------------------------------------------
  private alertarDegrau(c: CandidatoIa): void {
    if (!c.problema) return;
    const quem = c.conexaoNome ? `${c.modelo} em ${c.conexaoNome}` : c.routerId;
    this.alertar({
      funcao: c.funcao,
      tipo: c.problema,
      mensagem: `${IA_FUNCAO_LABELS[c.funcao]}: ${quem} (${rotuloOrigem(c.origem)}) foi pulado — ${c.motivo ?? "indisponível"}`,
    });
  }

  /** Registra um alerta: no máximo 1 por função e tipo a cada 10 min (por instância do servidor). */
  alertar(alerta: { funcao: IaFuncaoId | null; tipo: IaAlertaTipo; mensagem: string }): void {
    const chave = `${alerta.funcao ?? "-"}:${alerta.tipo}`;
    const agora = this.now();
    const anterior = this.ultimosAlertas.get(chave);
    if (anterior !== undefined && agora - anterior < ALERTA_INTERVALO_MS) return;
    this.ultimosAlertas.set(chave, agora);
    this.options.warn?.(`[central-ia] ${alerta.mensagem}`);
    const orgId = this.atual?.organizationId;
    if (!orgId) return;
    void this.options.store
      .appendAuditLog(orgId, {
        correlationId: `central-ia:alerta:${chave}:${agora}`,
        eventType: ALERTA_EVENT_TYPE,
        payload: { funcao: alerta.funcao, tipo: alerta.tipo, mensagem: alerta.mensagem },
      })
      .catch(() => undefined);
  }

  /** Alertas recentes gravados na auditoria da Máxima (mais novo primeiro). */
  async alertasRecentes(limite = 20, janelaMs = 24 * 60 * 60_000): Promise<IaAlerta[]> {
    const s = await this.carregar();
    if (!s.organizationId) return [];
    let logs: AuditLogRecord[] = [];
    try {
      logs = await this.options.store.listAuditLogs(s.organizationId, { eventType: ALERTA_EVENT_TYPE, limit: limite });
    } catch {
      return [];
    }
    const desde = this.now() - janelaMs;
    return logs
      .filter((l) => Date.parse(l.criadoEm) >= desde)
      .map((l): IaAlerta | null => {
        const funcao = IaFuncaoSchema.safeParse(l.payload.funcao);
        const tipo = IaAlertaTipoSchema.safeParse(l.payload.tipo);
        if (!tipo.success || typeof l.payload.mensagem !== "string") return null;
        return { funcao: funcao.success ? funcao.data : null, tipo: tipo.data, mensagem: l.payload.mensagem, em: l.criadoEm };
      })
      .filter((a): a is IaAlerta => a !== null);
  }

  // -------------------------------------------------------------------------
  // Estado para o Admin
  // -------------------------------------------------------------------------
  /** Estado de cada função: cadeia efetiva e situação (sem chave nenhuma). */
  estadoDasFuncoes(s: SnapshotIa, alertas: readonly IaAlerta[]): IaFuncaoEstado[] {
    const agora = this.now();
    const funcoes: IaFuncaoId[] = ["roteador", "executor", "auditor", "transcricao", "fala"];
    return funcoes.map((funcao): IaFuncaoEstado => {
      const cfg = s.funcoes.get(funcao) ?? null;
      const base = {
        funcao,
        principal: cfg?.principal ?? null,
        reserva: cfg?.reserva ?? null,
        parametros: cfg?.parametros ?? {},
        atualizadoPor: cfg?.atualizadoPor ?? null,
        atualizadoEm: cfg?.atualizadoEm ?? null,
      };
      if (IA_FUNCOES_DESLIGADAS.includes(funcao)) {
        return { ...base, cadeia: [], situacao: "desligada", mensagem: "Ainda não está disponível na plataforma." };
      }
      const { utilizaveis, pulados } =
        funcao === "transcricao" ? this.cadeiaTranscricao(s) : this.cadeiaLlm(s, funcao as FuncaoLlm);
      const configurados = this.degrausDaFuncao(s, funcao);
      const cadeia: IaCandidato[] = [
        ...configurados.map((c) => paraTela(funcao === "transcricao" ? (pulados.find((p) => p.origem === c.origem) ?? c) : c)),
        ...utilizaveis.filter((c) => c.origem === "ambiente").map(paraTela),
      ];
      const primeiro = utilizaveis[0];
      const recente = alertas.find(
        (a) => a.funcao === funcao && a.tipo === "principal_falhou" && agora - Date.parse(a.em) < ALERTA_INTERVALO_MS,
      );
      let situacao: IaFuncaoSituacao;
      let mensagem: string;
      if (!primeiro) {
        situacao = "sem_modelo";
        mensagem =
          funcao === "transcricao"
            ? "Sem transcrição: os áudios do WhatsApp não serão entendidos. Escolha um modelo de transcrição."
            : "Nenhum modelo utilizável: escolha um principal numa conexão ativa.";
      } else if (primeiro.origem === "ambiente") {
        situacao = "ambiente";
        mensagem = `Usando a variável do servidor (${primeiro.routerId}). Escolha um principal na Central de IA.`;
      } else if (primeiro.origem === "reserva" || recente) {
        situacao = "reserva";
        mensagem = recente
          ? recente.mensagem
          : `O principal está indisponível (${configurados[0]?.motivo ?? "sem motivo"}); quem responde é o reserva.`;
      } else {
        situacao = "ok";
        mensagem = `Usa ${primeiro.modelo}${primeiro.conexaoNome ? ` (${primeiro.conexaoNome})` : ""}.`;
      }
      return { ...base, cadeia, situacao, mensagem };
    });
  }
}

/** Degrau sem segredo, para a tela. */
function paraTela(c: CandidatoIa): IaCandidato {
  return {
    origem: c.origem === "agente" ? "principal" : c.origem,
    provider: c.provider,
    conexaoId: c.conexaoId,
    conexaoNome: c.conexaoNome,
    modelo: c.modelo,
    familia: c.familia,
    utilizavel: c.utilizavel,
    motivo: c.motivo,
  };
}

/** Rótulo de quem respondeu, para o Raio-X: `groq/llama-3.3-70b-versatile (reserva)`. */
export function rotuloChamada(chamada: Pick<ChamadaModelo, "routerId" | "origem">): string {
  return chamada.origem === "reserva" || chamada.origem === "ambiente"
    ? `${chamada.routerId} (${rotuloOrigem(chamada.origem)})`
    : chamada.routerId;
}
