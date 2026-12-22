/**
 * Runtime do `@maxima/mastra-server`: liga Mastra (+ observabilidade), GovernanceStore,
 * ToolRegistry, canal WhatsApp, os 32 agentes canônicos da hierarquia e os workflows críticos.
 *
 * Ponto de entrada de mensagens: `handleInboundMessage(msg)`:
 *   identidade (GovernanceStore) → anti prompt-injection → roteamento →
 *   desambiguação de Carteira (ANTES de qualquer ferramenta) → RBAC de quem perguntou →
 *   execução (orquestrador → Diretor → Especialista, ou workflow de 3 camadas) →
 *   anti-alucinação → resposta no mesmo chat (grupo ou DM) → audit log.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import { Mastra } from "@mastra/core";
import type { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { MastraStorageExporter, Observability } from "@mastra/observability";
import {
  EvolutionApiDriver,
  InMemoryChannelDriver,
  InMemoryMessageQueue,
  PgBossMessageQueue,
  WahaGowsDriver,
  WhatsAppChannelAdapter,
  formatMarkdownForWhatsApp,
  mascararErro,
  processInboundMedia,
  splitWhatsAppMessage,
  type AudioTranscriber,
  type ChannelDriver,
  type InboundMediaAttachment,
  type MessageQueue,
  type RawWebhookAuth,
  type WebhookProcessResult,
} from "@maxima/channel-whatsapp";
import { ALL_DETERMINISTIC_TOOLS } from "@maxima/deterministic-tools";
import {
  GovernanceError,
  destinoDependeDaArea,
  enderecoEscrito,
  InMemoryGovernanceStore,
  nivelMaximoDosPapeis,
  PostgresGovernanceStore,
  type AberturaPedido,
  type GovernanceStore,
  type GrupoWhatsappRecord,
  type ModoEnvioRotina,
  type TelaVermelhaRecord,
} from "@maxima/governance-db";
import {
  lerDestinoRotina,
  ehRotinaCobranca,
  mascararContato,
  mascararIdDeMensagem,
  mascararTexto,
  PlaygroundSimulateRequestSchema,
  type PlaygroundEventoGravado,
  type PlaygroundRunEvent,
  type CarteiraEntry,
  type EscopoRegistro,
  type InboundChannelMessage,
  type SessionRiskProfile,
  type PlaygroundSimulateResponse,
  type RequestContextData,
  type SkillPopDocument,
  type WhatsappMidiaResumo,
} from "@maxima/shared-types";
import type { AnyWorkflow } from "@mastra/core/workflows";
import { loadCanonicalSkills } from "@maxima/sop-engine";
import { ToolRegistry, type ToolSet } from "@maxima/tool-registry";
import { z } from "zod";
import { DynamicAgentManager } from "./agents/dynamic-manager.js";
import { runAgent } from "./agents/execution.js";
import { registrarPedidoAgente } from "./agents/pedidos-agente.js";
import {
  createHierarchyAgents,
  MAXIMA_HITL_APPROVALS_KEY,
  resolveSpecialistTools,
  type AgentFactoryDeps,
  type HierarchyAgents,
} from "./agents/factory.js";
import { loadConfig, assertCrossModelIndependence, type MaximaServerConfig } from "./config.js";
import { textoDoErro } from "./env.js";
import {
  agentOrganizationId,
  attachRunEmitter,
  buildMastraRequestContext,
  createRunState,
  effectiveOrganizationId,
  MAXIMA_PLAYGROUND_KEY,
  registerWorkflowEmitter,
  safeEmit,
  type LoadedSkillRecord,
  type RoutingDecision,
  type RunEventListener,
  type RunState,
  type ToolExecutionRecord,
} from "./context.js";
import { getAgentDefinition, requireAgentDefinition, type MaximaAgentDefinition } from "./hierarchy/catalog.js";
import { detectIrreversibleAction, requiresCriticalWorkflow, routeDemand } from "./hierarchy/router.js";
import { createMaximaMemory, hardenMastraStorageFunctions, type MaximaMemory } from "./memory/memory.js";
import { avisosDeGrupo, EnvioNaoAutorizadoError, executarCobrancaPlanos, MAX_PESSOAS_POR_EXECUCAO, resumoCobranca } from "./metodologia/index.js";
import { fusoDaOrganizacao } from "./metodologia/plano-acao.js";
import { CentralIa, rotuloChamada } from "./models/central-ia.js";
import { createCentralIaModelResolver, type ModelResolver } from "./models/model-resolver.js";
import {
  checkCarteiraDisambiguation,
  checkRbac,
  detectPromptInjection,
  enforceAntiHallucination,
  buildDisambiguationPrompt,
  resolverEscolhaDesambiguacao,
  PROMPT_INJECTION_REFUSAL,
} from "./processors/guardrails.js";
import {
  CronDispatcher,
  createFollowUpWorkflow,
  erroSeguro,
  FOLLOW_UP_WORKFLOW_ID,
  type CronJobContext,
  type CronJobOutput,
  type MensagemDaRotina,
} from "./scheduler/cron-dispatcher.js";
import { criarGuardaMemoria, type GuardaDeProvas } from "./acoes/guarda.js";
import { MAXIMA_MENSAGEM_KEY, type MensagemEmAtendimento } from "./acoes/avisar.js";
import type { DuvidaDoModelo } from "./acoes/prova.js";
import type { EntradaDaConversa, RespostaDaConversa } from "./conversa/contrato.js";
import { criarOperacao, pessoaDaConversa, type ConversaLigada } from "./operacao.js";
import type { OperacaoDoAdmin } from "./admin/liberacao-routes.js";
import { credencialDoOperador } from "./porteiro/credencial.js";
import { guardaDoBanco } from "./porteiro/recibos.js";
import { abrirPedidosDasFerramentas } from "./liberacao/abrir.js";
import type { AvisosDeLiberacao } from "./liberacao/contrato.js";
import { criarExecutorDeLiberacao, verificadorDeReserva } from "./liberacao/execucao.js";
import { modoEfetivo } from "./scheduler/modo-envio.js";
import {
  ARCHITECT_SANDBOX_WORKFLOW_ID,
  ArchitectProposalSchema,
  createArchitectSandboxWorkflow,
  type ArchitectOutput,
  type ArchitectProposal,
} from "./workflows/architect-sandbox.js";
import {
  createThreeLayerAuditWorkflow,
  CriticalWorkflowInputSchema,
  RESPOSTA_RETIDA,
  THREE_LAYER_AUDIT_WORKFLOW_ID,
  type CriticalWorkflowInput,
  type CriticalWorkflowOutput,
  type ExecutorXRay,
} from "./workflows/three-layer-audit.js";
import {
  aberturaPrivado,
  analisarRajada,
  aplicarEventoGrupo,
  blocoContextoGrupo,
  blocoEsteGrupo,
  chatPrivadoDe,
  comTelefoneDoParticipante,
  ehAgradecimento,
  ESPERA_RAJADA_MS,
  grupoAtendido,
  JANELA_CONTEXTO_GRUPO_MS,
  grupoDaArea,
  recusaDoEndereco,
  recusaDoNumeroDoGrupo,
  SessaoNaoAtendeError,
  jaRespondeuDesconhecido,
  dadosDoNumeroInformados,
  numeroDaMaxima,
  ouvirAudiosDoChamado,
  participanteDoRemetente,
  pedeDadoPessoal,
  REACAO_AGRADECIMENTO,
  registrarContextoGrupo,
  registrarMensagemDoGrupo,
  respondeMensagemDoNumero,
  RESPOSTA_ARQUITETO_FORA_DO_GERAL,
  RESPOSTA_AUDIO_FALHOU,
  RESPOSTA_DESCONHECIDO_PRIVADO,
  RESPOSTA_SEM_CADASTRO_ACAO,
  respostaDadoPessoal,
  respostaForaDoTema,
  rotuloDaArea,
  soChamouOMax,
  type GruposDeps,
} from "./whatsapp/grupos.js";

// ---------------------------------------------------------------------------
// Tipos públicos
// ---------------------------------------------------------------------------
export interface MaximaRuntimeOptions {
  config?: MaximaServerConfig;
  store?: GovernanceStore;
  modelResolver?: ModelResolver;
  toolRegistry?: ToolRegistry;
  channel?: { driver: ChannelDriver; queue: MessageQueue };
  canonicalSkills?: readonly SkillPopDocument[];
  sopsDir?: string;
  /** Memória em 2 escopos (padrão: habilitada). */
  enableMemory?: boolean;
  /** Observabilidade Mastra (padrão: habilitada). */
  enableObservability?: boolean;
  /** Organizações conhecidas (o GovernanceStore não lista tenants) — usadas pelo cron e pelo Admin. */
  knownOrganizationIds?: readonly string[];
  now?: () => Date;
  /** Central de IA (padrão: Conexões e Funções da Organização interna + variáveis do servidor). */
  centralIa?: CentralIa;
  /** Ambiente usado na reserva de emergência das chaves (padrão `process.env`). */
  env?: Record<string, string | undefined>;
  /** Transcritor de áudio fixo (testes). Padrão: montado a cada áudio pela função Transcrição. */
  transcriber?: AudioTranscriber | null;
  /**
   * Carrega as Sessões WAHA já registradas no GovernanceStore no canal (padrão `true`).
   * Garante que sessões criadas pelo Painel continuem válidas após restart.
   */
  loadStoredSessions?: boolean;
  /**
   * Rajada nos Grupos de Área (ADR-0015): quanto o Max espera antes de responder, para juntar as
   * mensagens seguidas da mesma pessoa. Padrão: 4,5 s com gateway real; sem gateway real, sem
   * rajada (`null`).
   */
  esperaRajadaMs?: number | null;
  /** Esperar o ritmo do número antes de cada envio. Padrão: só com gateway real. */
  espacarEnvios?: boolean;
  /** Onde ficam os arquivos de prova. Ausente = memória (desenvolvimento e testes). */
  guardaDeProvas?: GuardaDeProvas;
  /** O modelo pode levantar uma dúvida sobre a prova; nunca reprova. Ausente = só as regras fixas. */
  duvidaDoModelo?: DuvidaDoModelo;
  /** Troca as mensagens da liberação (testes). Padrão: as da operação. */
  avisosDeLiberacao?: AvisosDeLiberacao;
  /** Tempo de um ciclo de rotinas depois do qual nenhuma nova começa (função com limite de duração). */
  limiteCicloRotinasMs?: number;
  /** Tempo depois do qual nenhum envio de rotina começa, no ciclo e no "Executar agora". */
  limiteEnvioRotinasMs?: number;
  /**
   * Ponto de ligação do porteiro de entrega (Missão 5). Sem ele, nenhuma rotina automática sai como
   * `real` (ADR-0024 §2).
   */
  porteiroDasRotinas?: {
    aplicando(organizationId: string): boolean | Promise<boolean>;
    /** Quem não pode receber sai da cobrança antes do limite de pessoas. */
    podeReceber?(organizationId: string, telefone: string): Promise<boolean>;
  };
}

/** Estado do storage do Mastra (workflows suspensos, memória, traces). */
export interface MastraStorageStatus {
  kind: "postgres" | "in-memory";
  schema: string | null;
  inicializado: boolean;
  erro: string | null;
}

export type InboundStatus =
  | "respondido"
  | "negado"
  | "desambiguacao"
  | "bloqueado"
  | "nao_autorizado"
  | "aguardando_aprovacao"
  | "erro";

/**
 * Resultado do tratamento de uma mensagem — já no formato do Raio-X do Playground
 * (`PlaygroundSimulateResponse`): trilha, POPs carregados, ferramentas (entrada/saída),
 * eventos de guardrail, rota, latência e modelo efetivo.
 */
export type InboundHandlingResult = Omit<PlaygroundSimulateResponse, "routing" | "status"> & {
  status: InboundStatus;
  routing: RoutingDecision | null;
};

/** Organização e nível que a persona usa num turno do Playground. `null` = persona sem Organização conhecida. */
export interface AlvoDoTurno {
  organizationId: string | null;
  /** Nível da persona nessa Organização. */
  nivelPersona: number;
  correlationId: string;
}

/** O que o servidor confere e registra num turno do Playground. */
export interface ControlePlayground {
  /** Usuário da equipe que simula (`null` em desenvolvimento, sem login). */
  operadorId: string | null;
  /**
   * Chamado com a Organização resolvida pelo próprio turno, antes de usá-la: uma vez por Organização,
   * e de novo se o turno mudar para outra. Lançar encerra o turno sem executar nada.
   */
  autorizar(alvo: AlvoDoTurno): Promise<void>;
  /** A Organização do turno é definitiva e está autorizada: a partir daqui roda o agente. */
  aoAutorizar?(): void;
  /** Texto de um turno já salvo desta conversa (retoma o pedido em outra instância). */
  textoDoTurno?(correlationId: string): Promise<string | null>;
}

export interface HandleInboundOptions {
  /** Envia a resposta pelo canal (padrão `true`; o simulador pode desligar). */
  deliver?: boolean;
  /**
   * `orquestrador` (padrão: Ponto Único com roteamento) ou id de um agente efetivo da
   * Organização para TESTE DIRETO (Playground) — mesmos guardrails de identidade,
   * anti prompt-injection, Carteira e RBAC.
   */
  targetAgentId?: string;
  /** Organização alvo da Carteira (aplicada diretamente, sem desambiguação; validada contra a Carteira). */
  targetOrganizationId?: string;
  /** Identificador de conversa do Playground (isola memória multi-turno por sessão). */
  sessionThreadId?: string;
  /**
   * Playground ao vivo: recebe cada etapa da execução (delegações, POPs, ferramentas,
   * guardrails, etapas do Workflow Crítico e deltas de texto do ramo normal).
   */
  onEvent?: RunEventListener;
  /** Cancela a execução do LLM (ex.: cliente do Playground desconectou). */
  abortSignal?: AbortSignal;
  /** Playground: autorização e origem do turno. */
  playground?: ControlePlayground;
  /** Uso interno: id criado na chegada da mensagem, o mesmo dos logs do canal. */
  correlationId?: string;
  /** Uso interno: chamada num Grupo de Área já registrada na chegada (rajada, ADR-0015). */
  chamadaDoGrupo?: {
    correlationId: string;
    /** A mensagem recebida já está no histórico. */
    inboundJaRegistrado: boolean;
    /** Mensagens que já fazem parte do pedido (rajada): não se repetem no contexto. */
    providerIdsDoPedido: string[];
    /** Texto da mensagem citada na resposta (a chamada, antes de juntar a rajada). */
    textoCitado: string;
  };
  /** Uso interno: resposta no privado de um pedido com dado pessoal feito num grupo. */
  privadoDoGrupo?: { grupoNome: string; pedido: string };
}

export interface CriticalRunResult {
  runId: string;
  status: "success" | "suspended" | "failed" | string;
  result: CriticalWorkflowOutput | null;
  /** Pedidos abertos por este turno, com o código. Só em memória: não vão para log nem snapshot. */
  aberturas: AberturaPedido[];
  trail: string[];
  executorText: string | null;
  toolLog: ToolExecutionRecord[];
  xray: ExecutorXRay | null;
  error?: string;
}

export interface ResumeCriticalInput {
  organizationId: string;
  telaVermelhaId: string;
  aprovador: { userId: string; organizationId: string };
  decisao: "aprovada" | "rejeitada";
  justificativa?: string;
  correlationId?: string;
}

export interface ResumeCriticalResult {
  /** `retomado` = liberado e executado (ou negado); `sem_workflow` = trava antiga, só a decisão fica registrada. */
  status: "aguardando_aprovacoes" | "retomado" | "sem_workflow";
  tela: TelaVermelhaRecord;
  workflowId: string | null;
  workflowStatus: string | null;
  workflowResult: unknown;
}

export interface MaximaRuntime {
  config: MaximaServerConfig;
  mastra: Mastra;
  store: GovernanceStore;
  toolRegistry: ToolRegistry;
  /** Porta de saída, avisos e execução do que foi liberado: o que as rotas do Admin usam. */
  operacao: OperacaoDoAdmin;
  channel: WhatsAppChannelAdapter;
  driver: ChannelDriver;
  queue: MessageQueue;
  /** Grafo CANÔNICO (32 agentes) registrado no Mastra / Mastra Studio. */
  agents: HierarchyAgents;
  /** Catálogo/grafo EFETIVO por Organização (Agent Studio, CRUD em tempo real). */
  agentManager: DynamicAgentManager;
  /** Workflows Mastra registrados (Auditoria 3 Camadas, Sandbox do Arquiteto, Follow-up). */
  workflows: Record<string, AnyWorkflow>;
  canonicalSkills: readonly SkillPopDocument[];
  memory: MaximaMemory | null;
  modelResolver: ModelResolver;
  /** Central de IA: Conexões e Funções de IA decididas a cada chamada (cache com invalidação). */
  centralIa: CentralIa;
  cron: CronDispatcher;
  storageStatus: MastraStorageStatus;
  /** Inicializa o storage do Mastra (cria schema/tabelas). Nunca lança: registra o erro em `storageStatus`. */
  initStorage(): Promise<MastraStorageStatus>;
  /**
   * Registra uma Sessão WAHA no canal em tempo de execução (best-effort). Retorna `true`
   * se o adaptador passou a reconhecer a sessão.
   */
  registerWhatsappSession(sessionName: string, riskProfile: SessionRiskProfile): boolean;
  /**
   * Remove uma Sessão WAHA do canal em tempo de execução (best-effort; espelho de
   * `registerWhatsappSession`). Retorna `true` se o adaptador deixou de reconhecer a sessão.
   */
  unregisterWhatsappSession(sessionName: string): boolean;
  registerOrganization(organizationId: string): void;
  /**
   * Esquece a Organização no runtime (após exclusão): sai do registro de Organizações
   * conhecidas (CronDispatcher, catálogo) e limpa os caches por Organização (grafo de
   * agentes, configuração da Central de IA e desambiguações de Carteira pendentes).
   */
  unregisterOrganization(organizationId: string): void;
  listOrganizationIds(): string[];
  handleInboundMessage(msg: InboundChannelMessage, options?: HandleInboundOptions): Promise<InboundHandlingResult>;
  processWebhook(rawBody: string, auth?: RawWebhookAuth): Promise<WebhookProcessResult>;
  /**
   * Processamento de webhook otimizado para Vercel Serverless (`waitUntil`): valida assinatura,
   * aplica deduplicação atômica no Postgres e separa o processamento pesado dos agentes em
   * `backgroundWork` para devolver `200 OK` ao gateway em <150ms.
   */
  processWebhookAsync(
    rawBody: string,
    auth?: RawWebhookAuth,
  ): Promise<{ result: WebhookProcessResult; backgroundWork?: Promise<void> }>;
  simulateChat(input: z.input<typeof SimulateChatSchema>, controle?: ControlePlayground): Promise<InboundHandlingResult>;
  /**
   * Igual a `simulateChat`, mas emite os eventos ao vivo (`PlaygroundRunEvent`) em `onEvent`.
   * O resultado final (fonte da verdade) só é devolvido após entrega/audit log.
   */
  simulateChatStream(
    input: z.input<typeof SimulateChatSchema>,
    onEvent: RunEventListener,
    signal?: AbortSignal,
    controle?: ControlePlayground,
  ): Promise<InboundHandlingResult>;
  runCriticalWorkflow(input: CriticalWorkflowInput): Promise<CriticalRunResult>;
  resumeCriticalWorkflow(input: ResumeCriticalInput): Promise<ResumeCriticalResult>;
  proposeAgent(proposal: ArchitectProposal): Promise<{ runId: string; status: string; result: ArchitectOutput | null; telaVermelhaId: string | null }>;
  activateAgent(input: { organizationId: string; agentId: string; aprovador: { userId: string; organizationId: string }; justificativa?: string }): Promise<ResumeCriticalResult>;
  runScheduledJob(job: CronJobContext): Promise<CronJobOutput>;
  /** Área atual do agente, como entra na versão da rotina (`""` = sem área). */
  areaParaRotina(organizationId: string, agentId: string): Promise<string>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Corpo do `POST /api/chat/simulate` (compatível com o formato antigo). */
export const SimulateChatSchema = PlaygroundSimulateRequestSchema;
export type SimulateChatInput = z.infer<typeof SimulateChatSchema>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
interface PendingDisambiguation {
  /** Pedido que ficou esperando a escolha; `null` quando não foi encontrado. */
  text: string | null;
  /** Arquivos do pedido: só na memória desta instância, nunca gravados. */
  anexos: InboundMediaAttachment[];
  /** O pedido tinha um arquivo que não está mais disponível. */
  semArquivo: boolean;
  options: CarteiraEntry[];
  at: number;
}
const PENDING_TTL_MS = 30 * 60 * 1000;
/** Pedido de quem só mandou o arquivo. */
const PEDIDO_SO_COM_ARQUIVO = "Analise o arquivo enviado e responda de acordo com o contexto da Organização.";

/** Vai como contexto do agente quando a pessoa responde com um pedido novo. */
const CONTEXTO_ARQUIVO_ANTERIOR =
  "A pessoa enviou um arquivo antes desta mensagem, que não está disponível aqui. Se o pedido depender dele, peça para enviar de novo.";

/** Turno do Playground em curso: a auditoria e a Tela Vermelha que ele abre levam a origem. */
const turnoDoPlayground = new AsyncLocalStorage<{ operadorId: string | null }>();
const RESPOSTA_DO_TESTE = "Teste do Playground: um pedido de liberação foi aberto. Nenhum responsável foi avisado e nada foi executado.";

function comOrigemNaAuditoria(base: GovernanceStore): GovernanceStore {
  return new Proxy(base, {
    get(alvo, nome) {
      if (nome === "appendAuditLog") {
        const appendAuditLog: GovernanceStore["appendAuditLog"] = (organizationId, evento) => {
          const turno = turnoDoPlayground.getStore();
          return alvo.appendAuditLog(
            organizationId,
            turno ? { ...evento, payload: { ...evento.payload, origem: "playground", operadorId: turno.operadorId } } : evento,
          );
        };
        return appendAuditLog;
      }
      if (nome === "abrirTelaVermelha") {
        const abrirTelaVermelha: GovernanceStore["abrirTelaVermelha"] = (organizationId, tela) => {
          const turno = turnoDoPlayground.getStore();
          if (!turno) return alvo.abrirTelaVermelha(organizationId, tela);
          const payload = typeof tela.payloadExecutor === "object" && tela.payloadExecutor !== null ? tela.payloadExecutor : {};
          return alvo.abrirTelaVermelha(organizationId, {
            ...tela,
            resumo: `[Teste do Playground] ${tela.resumo}`.slice(0, 2000),
            payloadExecutor: { ...payload, origem: "playground", operadorId: turno.operadorId },
          });
        };
        return abrirTelaVermelha;
      }
      const valor: unknown = Reflect.get(alvo, nome, alvo);
      return typeof valor === "function" ? valor.bind(alvo) : valor;
    },
  });
}

function normalizeInboundText(msg: Pick<InboundChannelMessage, "text">): string {
  // Remove menções (@bot / @5511...) para não poluir o roteamento.
  return msg.text.replace(/@\S+/g, " ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Fábrica
// ---------------------------------------------------------------------------
export async function createMaximaRuntime(options: MaximaRuntimeOptions = {}): Promise<MaximaRuntime> {
  const baseConfig = options.config ?? loadConfig();
  // Cópia própria (as Sessões WAHA podem crescer em tempo de execução via Painel).
  const config: MaximaServerConfig = { ...baseConfig, waha: { ...baseConfig.waha, sessions: { ...baseConfig.waha.sessions } } };
  const now = options.now ?? (() => new Date(Date.now()));
  assertCrossModelIndependence(config.models);

  // GovernanceStore (única fonte de identidade/permissões; ZERO dado de negócio).
  const storeBase: GovernanceStore =
    options.store ??
    (config.databaseUrl
      ? new PostgresGovernanceStore({ connectionString: config.databaseUrl, vaultKey: config.encryptionKey })
      : new InMemoryGovernanceStore({ vaultKey: config.encryptionKey }));
  const store = comOrigemNaAuditoria(storeBase);
  /** Chave das referências da auditoria: a mesma em todas as instâncias. */
  const chaveDasReferencias = config.encryptionKeyEphemeral ? config.adminToken : config.encryptionKey;

  const toolRegistry = options.toolRegistry ?? new ToolRegistry({ hitlVerifier: verificadorDeReserva(store, now) });
  const centralIa =
    options.centralIa ??
    new CentralIa({
      store,
      models: config.models,
      whisper: config.whisper,
      ...(options.env ? { env: options.env } : {}),
      warn: (m) => console.warn(m),
    });
  const modelResolver = options.modelResolver ?? createCentralIaModelResolver(centralIa);
  const canonicalSkills = options.canonicalSkills ?? loadCanonicalSkills(options.sopsDir ? { sopsDir: options.sopsDir } : {});

  // Storage do Mastra (workflows suspensos, memória, traces) — Postgres quando há DATABASE_URL.
  const memory = options.enableMemory === false
    ? null
    : createMaximaMemory({
        ...(config.databaseUrl ? { databaseUrl: config.databaseUrl } : {}),
        schemaName: config.mastraStorageSchema,
        observationalMemory: config.observationalMemory,
      });
  const mastraStorage =
    memory?.storage ??
    createMaximaMemory({ ...(config.databaseUrl ? { databaseUrl: config.databaseUrl } : {}), schemaName: config.mastraStorageSchema }).storage;
  const storageStatus: MastraStorageStatus = {
    kind: config.databaseUrl ? "postgres" : "in-memory",
    schema: config.databaseUrl ? config.mastraStorageSchema : null,
    inicializado: false,
    erro: null,
  };

  // Sessões WAHA já registradas no GovernanceStore (criadas pelo Painel) entram no canal.
  /** LID aprendido de cada número (menção e resposta ao Max nos grupos). */
  const lidsDasSessoes = new Map<string, string>();
  if (options.loadStoredSessions !== false) {
    try {
      const orgs = await store.listAllOrganizacoes();
      for (const org of orgs) {
        for (const sessao of await store.listSessoesWaha(org.id)) {
          if (!config.waha.sessions[sessao.sessionName]) config.waha.sessions[sessao.sessionName] = sessao.riskProfile;
          if (sessao.lid) lidsDasSessoes.set(sessao.sessionName, sessao.lid);
        }
      }
    } catch (error) {
      console.warn(`[maxima] não foi possível carregar as Sessões WAHA do GovernanceStore: ${textoDoErro(error)}`);
    }
  }

  // Organizações conhecidas (registro do runtime).
  const knownOrgs = new Set<string>(options.knownOrganizationIds ?? []);
  const pending = new Map<string, PendingDisambiguation>();

  // `runtime` é referenciado de forma preguiçosa pelas tools do arquiteto.
  let runtimeRef: MaximaRuntime | null = null;

  const architectTools: ToolSet = {
    propor_agente_sandbox: createTool({
      id: "propor_agente_sandbox",
      description:
        "Valida a especificação de um novo agente + POP (SKILL.md) e salva em SANDBOX. Nunca ativa: a ativação exige pedido de liberação com Aprovação Humana Nível 4.",
      inputSchema: ArchitectProposalSchema.omit({ correlationId: true, organizationId: true, escopo: true, solicitanteUserId: true }),
      execute: async (input, context) => {
        const rc = (context as { requestContext?: { get(k: string): unknown } } | undefined)?.requestContext;
        const ctx = rc?.get("maxima") as RequestContextData | undefined;
        if (!ctx || !runtimeRef) return { status: "ERRO", mensagem: "Contexto ausente." };
        const proposta = input as Omit<ArchitectProposal, "correlationId" | "organizationId" | "escopo" | "solicitanteUserId">;
        // Camada pela frente (ADR-0012): área da Máxima → equipe da Máxima; área de fazenda → a
        // fazenda-alvo da Carteira (agente exclusivo) ou, sem fazenda, o Modelo Fazenda.
        const dados = effectiveOrganizationId(ctx);
        const daFazenda = proposta.agent.front !== "interna";
        const camada: { organizationId: string; escopo: EscopoRegistro } = !daFazenda
          ? { organizationId: agentOrganizationId(ctx), escopo: "organizacao" }
          : dados !== ctx.organizationId
            ? { organizationId: dados, escopo: "organizacao" }
            : { organizationId: (await agentManager.donoDoModelo()) ?? ctx.organizationId, escopo: "modelo_fazenda" };
        const out = await runtimeRef.proposeAgent({
          ...proposta,
          ...camada,
          correlationId: ctx.correlationId,
          solicitanteUserId: ctx.userId,
        });
        return out;
      },
    }) as unknown as ToolSet[string],
  };

  const factoryDeps: AgentFactoryDeps = {
    store,
    toolRegistry,
    modelResolver,
    canonicalSkills,
    memory,
    deterministicTools: ALL_DETERMINISTIC_TOOLS,
    architectTools,
  };
  const agents = createHierarchyAgents(factoryDeps);
  const getAgent = (id: string): Agent => {
    const a = agents.all[id];
    if (!a) throw new Error(`Agente desconhecido: ${id}`);
    return a;
  };
  // `mastra` é criado mais abaixo; os agentes por Organização são ligados a ele sob demanda.
  let mastraRef: Mastra | null = null;
  const agentManager = new DynamicAgentManager({
    store,
    factoryDeps,
    config,
    canonicalSkills,
    listOrganizationIds: () => [...knownOrgs],
    attach: (agent) => {
      if (!mastraRef) return;
      const a = agent as unknown as { __registerMastra?: (m: Mastra) => void; __setLogger?: (l: unknown) => void };
      a.__setLogger?.(mastraRef.getLogger());
      a.__registerMastra?.(mastraRef);
    },
  });
  /**
   * Agente EFETIVO do catálogo que executa a demanda (`agentOrganizationId`: a fazenda, ou a
   * Máxima quando a Consultoria atende uma fazenda da Carteira). Sem contexto: grafo canônico.
   */
  const getAgentFor = async (id: string, ctx?: RequestContextData): Promise<Agent> =>
    ctx ? agentManager.getAgent(agentOrganizationId(ctx), id) : getAgent(id);
  const definitionFor = async (id: string, ctx: RequestContextData): Promise<MaximaAgentDefinition | undefined> =>
    (await agentManager.getDefinition(agentOrganizationId(ctx), id)) ?? getAgentDefinition(id);

  // Canal WhatsApp (Evolution API v2 multi-sessão | WAHA Plus GOWS | In-Memory).
  const isDirectQueue =
    config.whatsapp.queueMode === "direct" ||
    (config.whatsapp.queueMode === "auto" && config.whatsapp.isVercel);

  /** Transcritor do áudio: fixo nos testes; senão montado na hora pela função Transcrição. */
  const transcritorDoAudio = async (): Promise<AudioTranscriber | null> =>
    options.transcriber !== undefined ? options.transcriber : centralIa.transcritor();

  const channelParts = options.channel ?? (() => {
    const resolvedDriverKind = (() => {
      if (config.whatsapp.driver !== "auto") return config.whatsapp.driver;
      if (config.whatsapp.evolutionBaseUrl && config.whatsapp.evolutionApiKey) return "evolution";
      if (config.waha.baseUrl && config.env === "production") return "waha";
      return "in-memory";
    })();

    const queue: MessageQueue =
      !isDirectQueue && config.databaseUrl && resolvedDriverKind !== "in-memory"
        ? new PgBossMessageQueue({ connectionString: config.databaseUrl })
        : new InMemoryMessageQueue({ honorDelays: !isDirectQueue && resolvedDriverKind !== "in-memory" });

    if (resolvedDriverKind === "evolution" && config.whatsapp.evolutionBaseUrl && config.whatsapp.evolutionApiKey) {
      return {
        driver: new EvolutionApiDriver({
          baseUrl: config.whatsapp.evolutionBaseUrl,
          apiKey: config.whatsapp.evolutionApiKey,
          ...(config.whatsapp.webhookSecret ? { webhookSecret: config.whatsapp.webhookSecret } : {}),
          ...(config.whatsapp.allowUnsignedWebhooks ? { allowUnsignedWebhooks: true } : {}),
          ...(config.whatsapp.webhookPublicUrl ? { webhookUrl: config.whatsapp.webhookPublicUrl } : {}),
          sessions: config.waha.sessions,
        }) as ChannelDriver,
        queue,
      };
    }

    if (resolvedDriverKind === "waha" && config.waha.baseUrl) {
      return {
        driver: new WahaGowsDriver({
          baseUrl: config.waha.baseUrl,
          ...(config.waha.apiKey ? { apiKey: config.waha.apiKey } : {}),
          ...(config.whatsapp.webhookSecret ? { webhookSecret: config.whatsapp.webhookSecret } : {}),
          ...(config.whatsapp.allowUnsignedWebhooks ? { allowUnsignedWebhooks: true } : {}),
          ...(config.whatsapp.webhookPublicUrl ? { webhookUrl: config.whatsapp.webhookPublicUrl } : {}),
          sessions: config.waha.sessions,
        }) as ChannelDriver,
        queue,
      };
    }

    return {
      driver: new InMemoryChannelDriver({
        sessions: config.waha.sessions,
        ...(config.whatsapp.allowUnsignedWebhooks ? { allowUnsignedWebhooks: true } : {}),
      }) as ChannelDriver,
      queue: new InMemoryMessageQueue() as MessageQueue,
    };
  })();

  const isRealGateway =
    channelParts.driver.driverKind === "evolution" || channelParts.driver.driverKind === "waha";
  const espacarEnvios = options.espacarEnvios ?? isRealGateway;

  const channel = new WhatsAppChannelAdapter({
    driver: channelParts.driver,
    queue: channelParts.queue,
    sessions: config.waha.sessions,
    ...(config.whatsapp.webhookSecret ? { webhookSecret: config.whatsapp.webhookSecret } : {}),
    onInboundMessage: async (msg) => {
      const correlationId = randomUUID();
      // A fila grava o erro do trabalho: ele sai daqui mascarado e com o correlationId.
      await atenderMensagem(msg, correlationId).catch((error: unknown) => {
        const texto = textoDoErro(error);
        // O erro do banco traz a mensagem nos campos: a fila recebe só o texto limpo.
        throw mascararErro(error instanceof Error && texto !== mascararTexto(error.message) ? new Error(texto) : error, correlationId);
      });
    },
    onEnsureSession: async (sessionId) => {
      const stored = await store.findSessaoWahaByName(sessionId).catch(() => null);
      if (!stored) return null;
      config.waha.sessions[stored.sessionName] = stored.riskProfile;
      if (stored.lid) channelParts.driver.setBotIdentities?.(stored.sessionName, [stored.lid]);
      return stored.riskProfile;
    },
    // Grupos de Área (ADR-0015): conversa sem chamar o Max vira contexto; eventos atualizam os
    // participantes; resposta a uma mensagem do número chama o Max.
    onGroupContext: async (msg) => {
      if (!(await liberacaoNoGrupo(msg, randomUUID()))) await registrarContextoGrupo({ store }, msg);
    },
    onReceipt: (evento) => operacao.aoReceberRecibo(evento),
    onReaction: async (evento) => {
      const correlationId = randomUUID();
      const resposta = await conversa.reacao(evento, correlationId);
      if (resposta) await responderNoPrivadoDe({ ...evento, messageId: evento.idDoProvedor ?? evento.messageId }, resposta.textos, correlationId);
    },
    onGroupEvent: async (evento) => {
      await aplicarEventoGrupo({ store, driver: channelParts.driver }, evento);
    },
    isReplyToOwnMessage: (msg) => respondeMensagemDoNumero({ store, driver: channelParts.driver }, msg),
    onSessionStatus: async (snapshot) => {
      if (snapshot.status === "UNKNOWN") return;
      const persisted = await store
        .atualizarStatusSessaoWaha(snapshot.sessionId, snapshot.status, new Date(snapshot.updatedAt), {
          ...dadosDoNumeroInformados(snapshot),
          ...(snapshot.status === "WORKING" ? { lastError: null } : {}),
          ...(snapshot.lastError !== undefined ? { lastError: snapshot.lastError } : {}),
        })
        .catch(() => null);
      if (persisted) {
        await store
          .appendAuditLog(persisted.organizationId, {
            correlationId: `whatsapp:status:${snapshot.sessionId}:${Date.now()}`,
            eventType: "whatsapp.sessao_status",
            payload: {
              sessionName: snapshot.sessionId,
              status: snapshot.status,
              phoneNumber: persisted.phoneNumber ? mascararContato(persisted.phoneNumber) : null,
            },
          })
          .catch(() => undefined);
      }
    },
    onDisconnectAlert: async (alert) => {
      const sessao = await store.findSessaoWahaByName(alert.sessionId).catch(() => null);
      if (!sessao) return;
      await store
        .appendAuditLog(sessao.organizationId, {
          correlationId: `whatsapp:disconnect:${alert.sessionId}:${Date.now()}`,
          eventType: "whatsapp.sessao_desconectada",
          payload: {
            sessionName: alert.sessionId,
            riskProfile: alert.riskProfile,
            status: alert.status,
            reason: alert.reason ? mascararTexto(alert.reason) : alert.reason,
            detail: alert.detail ? mascararTexto(alert.detail) : alert.detail,
          },
        })
        .catch(() => undefined);
    },
  });

  for (const [sessionName, lid] of lidsDasSessoes) channelParts.driver.setBotIdentities?.(sessionName, [lid]);
  const gruposDeps: GruposDeps = { store, driver: channelParts.driver, transcritor: transcritorDoAudio, now };
  /** Área (Diretor) de um agente: o próprio Diretor, ou o Diretor do especialista. */
  const areaDoAgente = (def: MaximaAgentDefinition): string | null =>
    def.tier === 1 ? def.id : def.tier === 2 ? def.parentDirectorId : null;
  /** Chat privado de um telefone no formato do provedor (mesma chave das conversas no histórico). */
  const chatPrivado = (telefone: string) => chatPrivadoDe(channelParts.driver.driverKind, telefone);
  const operacao = criarOperacao({
    store,
    canal: channel,
    driver: channelParts.driver,
    now,
    espacar: espacarEnvios,
    rotinasLigadas: () => config.rotinasModo === "real",
    chaveDoCofre: config.encryptionKey,
    chatPrivado,
    recibos: guardaDoBanco(store, now),
  });
  /** Espera da rajada nos grupos (`null` = sem rajada: responde cada chamada na hora). */
  const esperaRajadaMs = options.esperaRajadaMs !== undefined ? options.esperaRajadaMs : isRealGateway ? ESPERA_RAJADA_MS : null;

  // Pedidos de Liberação. O código do pedido fica só aqui, até a resposta sair.
  const aberturasDoTurno = new Map<string, AberturaPedido[]>();
  const guardarAbertura = (correlationId: string, _organizationId: string, abertura: AberturaPedido) => {
    aberturasDoTurno.set(correlationId, [...(aberturasDoTurno.get(correlationId) ?? []), abertura]);
  };
  const retirarAberturas = (correlationId: string): AberturaPedido[] => {
    const aberturas = aberturasDoTurno.get(correlationId) ?? [];
    aberturasDoTurno.delete(correlationId);
    return aberturas;
  };
  const executorDeLiberacao = criarExecutorDeLiberacao({
    store,
    now,
    aoAtivarAgente: (organizationId) => agentManager.invalidate(organizationId),
    ferramentas: async ({ agentId, contexto, aprovacao }) => {
      const def = await definitionFor(agentId, contexto);
      if (!def || def.status !== "ativo") return {};
      const rc = buildMastraRequestContext(contexto, {
        runState: createRunState(contexto.correlationId),
        extra: { [MAXIMA_HITL_APPROVALS_KEY]: [aprovacao] },
      });
      const tools = await resolveSpecialistTools(factoryDeps, def, rc);
      return Object.fromEntries(
        Object.entries(tools).map(([id, tool]) => [
          id,
          { ...tool, execute: (input: unknown) => tool.execute!(input as never, { requestContext: rc } as never) },
        ]),
      ) as unknown as ToolSet;
    },
  });
  /** O que quem pediu lê. No Playground ninguém é avisado. */
  async function responderAberturas(organizationId: string, aberturas: readonly AberturaPedido[]): Promise<string> {
    if (turnoDoPlayground.getStore()) return RESPOSTA_DO_TESTE;
    const avisos = options.avisosDeLiberacao ?? operacao.avisos;
    const respostas: string[] = [];
    for (const a of aberturas) {
      // O pedido já está aberto: aviso que falha não derruba o turno, e o relógio avisa de novo.
      const r = await avisos.abertura(organizationId, a).catch(() => null);
      if (!r) console.error(`[maxima] aviso do pedido ${a.pedido.id} falhou na abertura`);
      respostas.push(r?.respostaAoSolicitante ?? RESPOSTA_RETIDA);
    }
    return [...new Set(respostas)].join("\n\n");
  }

  // Workflows.
  const threeLayer = createThreeLayerAuditWorkflow({
    store,
    modelResolver,
    canonicalSkills,
    getAgent: getAgentFor,
    resolveDefinition: definitionFor,
    describeAgentModel: async (id, ctx) => {
      const def = (await definitionFor(id, ctx)) ?? requireAgentDefinition(id);
      return agentManager.describeModel(def);
    },
    hasAuditorCredentials: options.modelResolver ? undefined : async () => centralIa.temModelo("auditor"),
    memory,
    aoAbrir: guardarAbertura,
  });
  const architect = createArchitectSandboxWorkflow({ store, knownDeterministicTools: Object.keys(ALL_DETERMINISTIC_TOOLS), aoAbrir: guardarAbertura });
  // ADR-0024 §2: sem porteiro em `aplicar` na Organização (Missão 5), nada automático sai como `real`.
  const modoAutomatico = async (organizationId: string, rotina: ModoEnvioRotina | null) =>
    modoEfetivo({
      geral: config.rotinasModo,
      rotina,
      porteiroAplicando: (await options.porteiroDasRotinas?.aplicando(organizationId)) === true,
    });
  /** Área do agente para a versão da rotina: `""` = agente sem área (ou fora da equipe). */
  const areaParaRotina = async (organizationId: string, agentId: string): Promise<string> => {
    const def = await agentManager.getDefinition(organizationId, agentId);
    return (def && areaDoAgente(def)) ?? "";
  };
  const followUp = createFollowUpWorkflow({
    store,
    now,
    modoEnvio: (organizationId) => modoAutomatico(organizationId, null),
    send: async (m) => {
      await channel.sendNow({ sessionId: m.sessionId, chatId: m.chatId, text: m.text, correlationId: m.correlationId }, { espacar: espacarEnvios });
    },
  });

  const observability =
    options.enableObservability === false
      ? undefined
      : new Observability({
          configs: {
            default: {
              serviceName: "maxima-mastra-server",
              exporters: [new MastraStorageExporter()],
            },
          },
        });

  const workflows: Record<string, AnyWorkflow> = {
    [THREE_LAYER_AUDIT_WORKFLOW_ID]: threeLayer as unknown as AnyWorkflow,
    [ARCHITECT_SANDBOX_WORKFLOW_ID]: architect as unknown as AnyWorkflow,
    [FOLLOW_UP_WORKFLOW_ID]: followUp as unknown as AnyWorkflow,
  };
  const mastra = new Mastra({
    agents: agents.all,
    workflows: {
      [THREE_LAYER_AUDIT_WORKFLOW_ID]: threeLayer,
      [ARCHITECT_SANDBOX_WORKFLOW_ID]: architect,
      [FOLLOW_UP_WORKFLOW_ID]: followUp,
    },
    storage: mastraStorage,
    ...(observability ? { observability } : {}),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    logger: false as any,
  });
  mastraRef = mastra;

  // -------------------------------------------------------------------------
  // Workflow crítico
  // -------------------------------------------------------------------------
  async function runCriticalWorkflow(input: CriticalWorkflowInput, onEvent?: RunEventListener): Promise<CriticalRunResult> {
    const wf = mastra.getWorkflow(THREE_LAYER_AUDIT_WORKFLOW_ID);
    const run = await wf.createRun();
    const inputData = CriticalWorkflowInputSchema.parse(input);
    // O ouvinte ao vivo não trafega no `inputData` (serializável): registro por correlationId.
    const unregister = onEvent ? registerWorkflowEmitter(inputData.correlationId, onEvent) : null;
    let started: unknown;
    let aberturas: AberturaPedido[] = [];
    try {
      started = await run.start({ inputData });
    } finally {
      unregister?.();
      aberturas = retirarAberturas(inputData.correlationId);
    }
    const r = started as {
      status: string;
      result?: CriticalWorkflowOutput;
      error?: unknown;
      steps?: Record<
        string,
        {
          output?: { trail?: string[]; executorText?: string; toolLog?: ToolExecutionRecord[]; xray?: ExecutorXRay };
        }
      >;
    };
    const exec = r.steps?.["step-1-executor"]?.output;
    return {
      runId: run.runId,
      status: r.status,
      result: r.status === "success" ? (r.result ?? null) : null,
      aberturas,
      trail: exec?.trail ?? [],
      executorText: exec?.executorText ?? null,
      toolLog: exec?.toolLog ?? [],
      xray: exec?.xray ?? null,
      ...(r.status === "failed" ? { error: r.error instanceof Error ? r.error.message : String(r.error) } : {}),
    };
  }

  /**
   * Decisão pelo Admin (só com a chave da liberação desligada). O store relê a pessoa e o conteúdo; liberado
   * por completo, o executor dispara uma vez.
   */
  async function resumeCriticalWorkflow(input: ResumeCriticalInput): Promise<ResumeCriticalResult> {
    const correlationId = input.correlationId ?? `decisao:${input.telaVermelhaId}`;
    const lerTela = async () => (await store.getTelaVermelha(input.organizationId, input.telaVermelhaId))!;
    if (!(await store.liberacao.obterPedido(input.organizationId, input.telaVermelhaId))) {
      // Trava aberta antes do Pedido de Liberação: não tem conteúdo conferível, então nunca executa.
      const tela = await store.decidirTelaVermelha(input.organizationId, {
        telaId: input.telaVermelhaId,
        aprovador: input.aprovador,
        decisao: input.decisao,
        ...(input.justificativa ? { justificativa: input.justificativa } : {}),
        correlationId,
      });
      const status = tela.status === "aberta" ? "aguardando_aprovacoes" : "sem_workflow";
      return { status, tela, workflowId: null, workflowStatus: null, workflowResult: null };
    }
    const r = await store.liberacao.decidirPeloAdmin(input.organizationId, {
      pedidoId: input.telaVermelhaId,
      operador: { organizationId: input.aprovador.organizationId, usuarioId: input.aprovador.userId },
      decisao: input.decisao,
      ...(input.justificativa ? { justificativa: input.justificativa } : {}),
    });
    const base = { workflowId: null, workflowStatus: null, workflowResult: null };
    switch (r.tipo) {
      case "nao_encontrado":
        throw new GovernanceError("NAO_ENCONTRADO", "Pedido de liberação não encontrado.");
      case "sem_permissao":
        throw new GovernanceError("NIVEL_INSUFICIENTE", "Só um operador da Máxima com Nível 4 nesta Organização decide por aqui.");
      case "decide_no_whatsapp":
        throw new GovernanceError("CONFLITO", "Este pedido é decidido pelos responsáveis no WhatsApp.");
      case "b2b_parado":
        throw new GovernanceError("CONFLITO", "Pedido entre fazenda e Máxima: um de cada lado decide pelo WhatsApp. Ligue a liberação para seguir.");
      case "encerrado":
        throw new GovernanceError("TELA_VERMELHA_JA_DECIDIDA", "Este pedido já foi encerrado.");
      case "falta_outra":
        return { ...base, status: "aguardando_aprovacoes", tela: await lerTela() };
      case "negado":
        return { ...base, status: "retomado", tela: await lerTela(), workflowStatus: "negado" };
      case "liberado": {
        if (r.proximo) return { ...base, status: "aguardando_aprovacoes", tela: await lerTela() };
        const desfecho = await executorDeLiberacao.executar(input.organizationId, r.pedido.id);
        const execucao = desfecho && { situacao: desfecho.execucao.situacao, resultado: desfecho.execucao.resultado };
        return { ...base, status: "retomado", tela: await lerTela(), workflowStatus: execucao?.situacao ?? null, workflowResult: execucao };
      }
    }
  }

  async function proposeAgent(proposal: ArchitectProposal) {
    const wf = mastra.getWorkflow(ARCHITECT_SANDBOX_WORKFLOW_ID);
    const run = await wf.createRun();
    const r = (await run.start({ inputData: ArchitectProposalSchema.parse(proposal) })) as unknown as {
      status: string;
      result?: ArchitectOutput;
      error?: unknown;
    };
    agentManager.invalidate(proposal.organizationId);
    const aberturas = retirarAberturas(proposal.correlationId);
    if (aberturas.length > 0) await responderAberturas(proposal.organizationId, aberturas);
    if (r.status === "failed") throw r.error instanceof Error ? r.error : new Error(String(r.error));
    knownOrgs.add(proposal.organizationId);
    return {
      runId: run.runId,
      status: r.status,
      result: r.result ?? null,
      telaVermelhaId: r.result?.telaVermelhaId ?? null,
    };
  }

  async function activateAgent(input: {
    organizationId: string;
    agentId: string;
    aprovador: { userId: string; organizationId: string };
    justificativa?: string;
  }): Promise<ResumeCriticalResult> {
    const telas = await store.listTelasVermelhas(input.organizationId, { status: "aberta" });
    const tela = telas.find((t) => t.motivo === "aprovacao_agente_sandbox" && t.agentId === input.agentId);
    if (!tela) throw new GovernanceError("NAO_ENCONTRADO", `Nenhum pedido de liberação aberto para ativar '${input.agentId}'.`);
    return resumeCriticalWorkflow({
      organizationId: input.organizationId,
      telaVermelhaId: tela.id,
      aprovador: input.aprovador,
      decisao: "aprovada",
      ...(input.justificativa ? { justificativa: input.justificativa } : {}),
    });
  }

  // -------------------------------------------------------------------------
  // Mensagens de entrada
  // -------------------------------------------------------------------------
  interface Entrega {
    delivered: boolean;
    /** Ids do provedor das bolhas enviadas (só no envio direto; na fila, o envio é depois). */
    providerMessageIds: string[];
  }

  /**
   * Envia a resposta no mesmo chat, citando a mensagem recebida. Num grupo a citação leva o autor
   * e o texto (sem eles o WhatsApp não mostra a citação). `citarTexto: null` = sem citação.
   */
  async function deliver(
    msg: InboundChannelMessage,
    text: string,
    correlationId: string,
    enabled: boolean,
    citarTexto: string | null = msg.text,
  ): Promise<Entrega> {
    if (!enabled || !text) return { delivered: false, providerMessageIds: [] };
    const chatTarget = msg.replyChatId ?? msg.chatId;
    const formatted = isRealGateway ? formatMarkdownForWhatsApp(text) : text;
    const chunks = isRealGateway ? splitWhatsAppMessage(formatted) : [formatted];
    if (chunks.length === 0) return { delivered: false, providerMessageIds: [] };
    const citacao =
      citarTexto === null
        ? {}
        : {
            replyToMessageId: msg.messageId,
            ...(msg.isGroup ? { replyToParticipant: participanteDoRemetente(msg) } : {}),
            ...(msg.isGroup && citarTexto.trim() ? { replyToText: citarTexto.slice(0, 4096) } : {}),
          };

    // Em modo serverless (Vercel `waitUntil`) com gateway real, envia cada bolha aguardando
    // o pacing antes de resolver, garantindo que a lambda não congele antes do envio.
    if (isRealGateway && isDirectQueue) {
      const providerMessageIds: string[] = [];
      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i]!;
        if (i > 0 && espacarEnvios) {
          const delayMs = channel.pacingPolicy.computeInterMessageDelay(msg.riskProfile);
          await new Promise((r) => setTimeout(r, Math.min(delayMs, 3_000)));
        }
        const enviado = await channelParts.driver.sendMessage({
          sessionId: msg.sessionId,
          chatId: chatTarget,
          text: chunk,
          ...(i === 0 ? citacao : {}),
          correlationId,
        });
        if (enviado?.providerMessageId) providerMessageIds.push(enviado.providerMessageId);
      }
      return { delivered: true, providerMessageIds };
    }

    for (let i = 0; i < chunks.length; i += 1) {
      await channel.sendMessage({
        sessionId: msg.sessionId,
        chatId: chatTarget,
        text: chunks[i]!,
        ...(i === 0 ? citacao : {}),
        correlationId,
      });
    }
    return { delivered: true, providerMessageIds: [] };
  }

  /** Na auditoria, só uma referência: a chave traz o telefone. */
  const refDaPergunta = (pendingKey: string): string => createHmac("sha256", chaveDasReferencias).update(pendingKey).digest("hex").slice(0, 32);

  /** "De qual fazenda?" ainda esperando resposta: nesta instância ou, pela auditoria, em outra. */
  async function perguntaDeFazenda(
    organizationId: string,
    pendingKey: string,
  ): Promise<PendingDisambiguation | { correlationId: string; options: CarteiraEntry[]; at: number } | null> {
    const vale = (at: number) => now().getTime() - at < PENDING_TTL_MS;
    const daMemoria = pending.get(pendingKey);
    if (daMemoria) return vale(daMemoria.at) ? daMemoria : null;
    const pendingRef = refDaPergunta(pendingKey);
    const [pendentes, resolvidas] = await Promise.all([
      store.listAuditLogs(organizationId, { eventType: "desambiguacao.pendente", limit: 15 }),
      store.listAuditLogs(organizationId, { eventType: "desambiguacao.resolvida", limit: 15 }),
    ]);
    const ultima = pendentes.find((log) => log.payload?.pendingRef === pendingRef);
    if (!ultima) return null;
    const at = Number(ultima.payload?.at ?? Date.parse(ultima.criadoEm));
    const respondida = resolvidas.some((r) => r.payload?.pendingRef === pendingRef && Number(r.payload?.at ?? Date.parse(r.criadoEm)) >= at);
    const options = Array.isArray(ultima.payload?.options) ? (ultima.payload.options as CarteiraEntry[]) : [];
    return !respondida && options.length > 0 && vale(at) ? { correlationId: ultima.correlationId, options, at } : null;
  }

  /** Resposta imediata no privado de quem acabou de escrever ou reagir. `false` = nada saiu. */
  async function responderNoPrivadoDe(
    { sessionId, senderPhone, messageId }: Pick<InboundChannelMessage, "sessionId" | "senderPhone" | "messageId">,
    textos: readonly string[],
    correlationId: string,
  ): Promise<boolean> {
    const chatId = chatPrivado(senderPhone);
    const privado: InboundChannelMessage = {
      messageId,
      sessionId,
      riskProfile: channel.getRiskProfile(sessionId) ?? "internal",
      chatId,
      isGroup: false,
      senderPhone,
      text: "",
      mentionsBot: false,
      isReplyToBot: false,
      timestamp: now().toISOString(),
    };
    let saiu = false;
    for (const texto of textos) {
      const { delivered } = await deliver(privado, texto, correlationId, true, null);
      saiu ||= delivered;
    }
    return saiu;
  }

  /**
   * Comando de liberação escrito num grupo: vale antes de guardar a mensagem no histórico ou no contexto, e a
   * resposta vai ao privado de quem escreveu. `true` = era isso; ninguém mais trata a mensagem.
   */
  async function liberacaoNoGrupo(recebida: InboundChannelMessage, correlationId: string): Promise<boolean> {
    if (!recebida.isGroup || recebida.messageId.startsWith("sim_")) return false;
    const grupo = await grupoAtendido(store, recebida.chatId);
    const msg = grupo ? await comTelefoneDoParticipante(store, recebida, grupo) : recebida;
    const usuario = await store.findUsuarioByTelefone(msg.senderPhone);
    const resposta = await conversa.entrada.antesDeTudo({
      msg,
      pessoa: usuario?.ativo ? pessoaDaConversa(usuario, msg.senderPhone, 0) : null,
      organizationId: grupo?.organizationId ?? null,
      correlationId,
      agora: now(),
    });
    if (!resposta) return false;
    await responderNoPrivadoDe(msg, resposta.textos, correlationId);
    return true;
  }

  /** 👍 na mensagem (agradecimento no grupo). Falha no envio não interrompe nada. */
  async function reagir(msg: InboundChannelMessage, emoji: string, correlationId: string): Promise<boolean> {
    if (!channelParts.driver.sendReaction) return false;
    try {
      await channelParts.driver.sendReaction(msg.sessionId, {
        chatId: msg.chatId,
        messageId: msg.messageId,
        ...(msg.isGroup ? { participant: participanteDoRemetente(msg) } : {}),
        fromMe: false,
      }, emoji);
      return true;
    } catch (err) {
      console.warn(`[whatsapp] falha ao reagir à mensagem ${mascararIdDeMensagem(msg.messageId)} [correlationId=${correlationId}]:`, textoDoErro(err));
      return false;
    }
  }

  async function handleInboundMessage(msg: InboundChannelMessage, opts: HandleInboundOptions = {}): Promise<InboundHandlingResult> {
    const startedAt = Date.now();
    const correlationId = opts.chamadaDoGrupo?.correlationId ?? opts.correlationId ?? randomUUID();
    const shouldDeliver = opts.deliver !== false;
    const targetAgentId = opts.targetAgentId && opts.targetAgentId !== "orquestrador" ? opts.targetAgentId : "orquestrador";
    const mode: "orquestrador" | "direto" = targetAgentId === "orquestrador" ? "orquestrador" : "direto";
    const deterministicIds = new Set(Object.keys(ALL_DETERMINISTIC_TOOLS));

    // Raio-X acumulado da requisição (inclusive negações no nível do runtime).
    const xr = {
      toolLog: [] as ToolExecutionRecord[],
      loadedSkills: [] as LoadedSkillRecord[],
      guardrailEvents: [] as RunState["guardrailEvents"],
      toolResolutions: [] as RunState["toolResolutions"],
      modelCalls: [] as NonNullable<RunState["modelCalls"]>,
      modelUsed: null as string | null,
    };
    /** Agente cujo modelo o Raio-X mostra (o roteado, ou o Max). */
    let xrModelAgentId: string | null = null;

    // Histórico completo de conversas reais de WhatsApp (não inclui simulações `sim_*` do Playground).
    const shouldPersistHistory = !msg.messageId.startsWith("sim_");
    const chatKey = msg.isGroup ? msg.chatId : (msg.replyChatId ?? msg.chatId);
    const recordedEvents: PlaygroundEventoGravado[] = [];
    let transcribedText: string | null = null;
    let mediaSummary: WhatsappMidiaResumo | null = msg.media
      ? {
          kind: msg.media.kind,
          mimeType: msg.media.mimeType,
          ...(msg.media.filename ? { filename: msg.media.filename } : {}),
          ...(msg.media.caption ? { caption: msg.media.caption } : {}),
        }
      : null;
    let historyOrgId: string | null = null;
    let historyTitle: string | null = msg.senderName?.trim() || msg.senderPhone || null;
    let historyUsuarioId: string | null = null;
    let historyGrupoId: string | null = null;
    let historyContatoNome: string | null = msg.senderName?.trim() || null;
    let historyContatoTelefone: string | null = msg.isGroup ? null : msg.senderPhone;
    let skipHistoryPersistence = false;
    let inboundPersisted = opts.chamadaDoGrupo?.inboundJaRegistrado === true;

    const persistInboundHistory = async (orgId: string) => {
      if (!shouldPersistHistory || skipHistoryPersistence || inboundPersisted) return;
      inboundPersisted = true;
      try {
        await store.registrarMensagemWhatsapp(orgId, {
          sessionName: msg.sessionId,
          chatId: chatKey,
          canal: msg.isGroup ? "whatsapp_group" : "whatsapp_dm",
          ...(historyTitle ? { titulo: historyTitle } : {}),
          contatoTelefone: historyContatoTelefone,
          contatoNome: historyContatoNome,
          usuarioId: historyUsuarioId,
          grupoId: historyGrupoId,
          riskProfile: msg.riskProfile,
          direcao: "inbound",
          providerMessageId: msg.messageId,
          correlationId,
          remetenteTelefone: msg.senderPhone,
          remetenteNome: historyContatoNome ?? msg.senderName ?? null,
          remetenteUsuarioId: historyUsuarioId,
          texto: msg.text,
          textoTranscrito: transcribedText,
          midia: mediaSummary,
          statusEntrega: "recebida",
          enviadoEm: msg.timestamp,
        });
      } catch (err) {
        console.warn(
          `[whatsapp] falha ao salvar mensagem inbound no histórico (${mascararTexto(msg.sessionId)} → ${mascararContato(chatKey)}) [correlationId=${correlationId}]:`,
          textoDoErro(err),
        );
      }
    };

    // Playground ao vivo + gravador de timeline para histórico real do WhatsApp.
    const userOnEvent = opts.onEvent;
    const onEvent: RunEventListener | undefined =
      userOnEvent || shouldPersistHistory
        ? (event) => {
            if (shouldPersistHistory && event.type !== "text-delta") {
              recordedEvents.push({ t: Math.max(0, Date.now() - startedAt), evento: event });
            }
            if (userOnEvent) safeEmit(userOnEvent, event);
          }
        : undefined;
    let started = false;
    const ensureStart = (extra: { modelUsed: string | null; critico?: boolean }) => {
      if (started || !onEvent) return;
      started = true;
      safeEmit(onEvent, { type: "start", correlationId, targetAgentId, mode, ...extra });
    };
    const emit = (event: PlaygroundRunEvent) => {
      if (!onEvent) return;
      ensureStart({ modelUsed: xr.modelUsed });
      safeEmit(onEvent, event);
    };
    const guard = (g: string, agentId: string, motivo: string) => {
      xr.guardrailEvents.push({ guard: g, agentId, motivo });
      emit({ type: "guardrail", guard: g, agentId, motivo });
    };
    const absorb = (src: {
      toolLog?: readonly ToolExecutionRecord[];
      loadedSkills?: readonly LoadedSkillRecord[];
      guardrailEvents?: RunState["guardrailEvents"];
      toolResolutions?: RunState["toolResolutions"];
      modelCalls?: RunState["modelCalls"];
    }) => {
      xr.toolLog.push(...(src.toolLog ?? []));
      xr.loadedSkills.push(...(src.loadedSkills ?? []));
      xr.guardrailEvents.push(...(src.guardrailEvents ?? []));
      xr.toolResolutions.push(...(src.toolResolutions ?? []));
      xr.modelCalls.push(...(src.modelCalls ?? []));
      // Raio-X: o modelo que respondeu de fato (do agente roteado, se houver; senão o último).
      const respondidas = xr.modelCalls.filter((c) => c.ok);
      const doAgente = respondidas.filter((c) => c.agentId === xrModelAgentId);
      const ultima = doAgente.at(-1) ?? respondidas.at(-1);
      if (ultima) xr.modelUsed = rotuloChamada(ultima);
    };

    type Partial0 = Pick<InboundHandlingResult, "status" | "resposta" | "organizationId" | "effectiveOrganizationId" | "routing"> &
      Partial<Pick<InboundHandlingResult, "trail" | "telaVermelhaId" | "workflowRunId">> & {
        /** Quando true (ex.: agente pausado), não registra bolha `outbound_agente`. */
        skipOutboundHistory?: boolean;
        /** Mensagens separadas, na ordem. Ausente = a `resposta` numa só. */
        textos?: readonly string[];
      };
    const finish = async (partial: Partial0): Promise<InboundHandlingResult> => {
      const kind = (toolId: string) => (deterministicIds.has(toolId) ? ("deterministica" as const) : ("externa" as const));
      const toolLog = xr.toolLog.map((r) => ({
        agentId: r.agentId,
        toolId: r.toolId,
        input: r.input,
        output: r.output,
        organizationId: r.organizationId,
        at: r.at,
        ...(r.error ? { error: r.error } : {}),
        kind: kind(r.toolId),
      }));
      const result: Omit<InboundHandlingResult, "delivered" | "latencyMs"> = {
        correlationId,
        chatId: msg.chatId,
        sessionId: msg.sessionId,
        trail: partial.trail ?? [],
        telaVermelhaId: partial.telaVermelhaId ?? null,
        workflowRunId: partial.workflowRunId ?? null,
        status: partial.status,
        resposta:
          opts.privadoDoGrupo && partial.resposta.trim()
            ? `${aberturaPrivado(opts.privadoDoGrupo.grupoNome, opts.privadoDoGrupo.pedido)}\n\n${partial.resposta}`
            : partial.resposta,
        organizationId: partial.organizationId,
        effectiveOrganizationId: partial.effectiveOrganizationId,
        routing: partial.routing,
        loadedSkills: xr.loadedSkills.filter(
          (s, i, arr) => arr.findIndex((o) => o.name === s.name && o.agentId === s.agentId) === i,
        ),
        toolLog,
        toolCalls: toolLog.map((t) => ({ agentId: t.agentId, toolId: t.toolId, input: t.input, kind: t.kind })),
        toolResults: toolLog.map((t) => ({ agentId: t.agentId, toolId: t.toolId, output: t.output, ...(t.error ? { error: t.error } : {}) })),
        toolResolutions: xr.toolResolutions,
        guardrailEvents: xr.guardrailEvents,
        modelUsed: xr.modelUsed,
        targetAgentId,
        mode,
      };
      let delivered = false;
      const providerMessageIds: string[] = [];
      let deliveryError: string | null = null;
      try {
        // Citar um comando de liberação deixaria o código à vista na resposta.
        const citarTexto = opts.privadoDoGrupo || skipHistoryPersistence ? null : (opts.chamadaDoGrupo?.textoCitado ?? msg.text);
        for (const [i, texto] of (partial.textos ?? [result.resposta]).entries()) {
          const entrega = await deliver(msg, texto, correlationId, shouldDeliver, i === 0 ? citarTexto : null);
          delivered ||= entrega.delivered;
          providerMessageIds.push(...entrega.providerMessageIds);
        }
      } catch (err) {
        deliveryError = textoDoErro(err).slice(0, 300);
        console.error(`[whatsapp] falha ao entregar resposta (${mascararTexto(msg.sessionId)} → ${mascararContato(msg.chatId)}) [correlationId=${correlationId}]:`, deliveryError);
      }
      const latencyMs = Math.max(0, Date.now() - startedAt);
      const fullResult: InboundHandlingResult = { ...result, delivered, latencyMs };

      if (shouldPersistHistory && !skipHistoryPersistence) {
        const persistOrg =
          historyOrgId ??
          result.effectiveOrganizationId ??
          result.organizationId ??
          (await store.findSessaoWahaByName(msg.sessionId).catch(() => null))?.organizationId ??
          null;
        if (persistOrg) {
          await persistInboundHistory(persistOrg);
          if (!partial.skipOutboundHistory && (result.resposta.trim().length > 0 || result.status !== "respondido")) {
            const statusEntrega = !shouldDeliver
              ? "nao_enviada"
              : deliveryError
                ? "falha"
                : delivered
                  ? "enviada"
                  : "nao_enviada";
            const agentePrincipal =
              result.trail[result.trail.length - 1] ??
              result.routing?.specialistId ??
              result.routing?.directorId ??
              result.targetAgentId;
            try {
              await store.registrarMensagemWhatsapp(persistOrg, {
                sessionName: msg.sessionId,
                chatId: chatKey,
                canal: msg.isGroup ? "whatsapp_group" : "whatsapp_dm",
                ...(historyTitle ? { titulo: historyTitle } : {}),
                contatoTelefone: historyContatoTelefone,
                contatoNome: historyContatoNome,
                usuarioId: historyUsuarioId,
                grupoId: historyGrupoId,
                riskProfile: msg.riskProfile,
                direcao: "outbound_agente",
                // Id da 1ª bolha: responder a ela (citação) chama o Max no grupo.
                ...(providerMessageIds[0] ? { providerMessageId: providerMessageIds[0] } : {}),
                correlationId,
                texto: result.resposta,
                statusExecucao: result.status,
                statusEntrega,
                erroEntrega: deliveryError,
                agenteId: agentePrincipal,
                modeloUsado: result.modelUsed,
                latenciaMs: latencyMs,
                raioX: fullResult,
                eventos: recordedEvents,
              });
            } catch (err) {
              console.warn(
                `[whatsapp] falha ao salvar resposta do agente no histórico (${mascararTexto(msg.sessionId)} → ${mascararContato(chatKey)}) [correlationId=${correlationId}]:`,
                textoDoErro(err),
              );
            }
          }
        }
      }

      if (result.effectiveOrganizationId ?? result.organizationId) {
        await store.appendAuditLog((result.effectiveOrganizationId ?? result.organizationId)!, {
          correlationId,
          agentId: targetAgentId,
          eventType: `mensagem.${result.status}`,
          payload: {
            canal: msg.isGroup ? "whatsapp_group" : "whatsapp_dm",
            chatId: mascararContato(msg.chatId),
            organizationId: result.organizationId,
            rota: result.routing,
            trilha: result.trail,
            telaVermelhaId: result.telaVermelhaId,
            modo: mode,
            delivered,
            ...(deliveryError ? { deliveryError } : {}),
            ...(xr.guardrailEvents.length > 0 ? { guardrails: [...new Set(xr.guardrailEvents.map((g) => g.guard))] } : {}),
          },
        });
      }
      return fullResult;
    };

    // 0. Grupo em que o WhatsApp esconde o telefone (só o LID): procura nos participantes.
    if (msg.isGroup && msg.senderLid) {
      const grupoDaMensagem = await grupoAtendido(store, msg.chatId);
      if (grupoDaMensagem) msg = await comTelefoneDoParticipante(store, msg, grupoDaMensagem);
    }

    // 1. Identidade. Em grupo, o grupo vem antes da pessoa (ADR-0015): Organização do grupo,
    // depois quem fala (cadastrado, Equipe Máxima pela Carteira, ou não cadastrado).
    const identity = await store.resolveRequestContext({
      correlationId,
      channelType: msg.isGroup ? "whatsapp_group" : "whatsapp_dm",
      senderPhone: msg.senderPhone,
      ...(msg.senderName ? { senderName: msg.senderName } : {}),
      ...(msg.isGroup ? { wahaGroupId: msg.chatId } : {}),
    });
    // Playground: a autorização vale para a Organização que ESTE turno resolveu, antes de ler ou gravar nela.
    const autorizadas = new Map<string | null, number>();
    const autorizar = async (organizationId: string | null, nivelPersona: number): Promise<void> => {
      if (!opts.playground || (autorizadas.get(organizationId) ?? -1) >= nivelPersona) return;
      await opts.playground.autorizar({ organizationId, nivelPersona, correlationId });
      autorizadas.set(organizationId, nivelPersona);
    };
    /** Organização da pessoa e a dos dados: numa Carteira ou num grupo de fazenda, o turno usa as duas. */
    const autorizarContexto = async (c: RequestContextData): Promise<void> => {
      const dados = effectiveOrganizationId(c);
      if (c.naoCadastrado) await autorizar(null, 0);
      if (dados !== c.organizationId) await autorizar(c.organizationId, nivelMaximoDosPapeis(c.papeis));
      await autorizar(dados, c.maxNivelPermissao);
    };
    /** Mensagem real de uma pessoa: Playground e a volta de um pedido de grupo não são conversa nova. */
    const conversaReal = shouldPersistHistory && !opts.privadoDoGrupo;
    const entradaDaConversa: EntradaDaConversa = {
      msg,
      pessoa:
        identity.ok && identity.usuario && identity.context.naoCadastrado !== true
          ? pessoaDaConversa(identity.usuario, msg.senderPhone, identity.context.maxNivelPermissao)
          : null,
      organizationId: identity.ok ? effectiveOrganizationId(identity.context) : null,
      correlationId,
      agora: now(),
    };
    const responderDaConversa = ({ textos, sigilosa }: RespostaDaConversa): Promise<InboundHandlingResult> => {
      if (sigilosa) skipHistoryPersistence = true;
      return finish({
        status: "respondido",
        resposta: textos.join("\n\n"),
        textos,
        organizationId: identity.ok ? identity.context.organizationId : null,
        effectiveOrganizationId: entradaDaConversa.organizationId,
        routing: null,
        ...(textos.length === 0 ? { skipOutboundHistory: true } : {}),
      });
    };
    // Código de posse e liberação valem antes da recusa por falta de cadastro, da pausa e do histórico.
    if (conversaReal && !msg.isGroup) {
      const resposta = await conversa.entrada.antesDeTudo(entradaDaConversa);
      if (resposta) return responderDaConversa(resposta);
    }
    if (!identity.ok) {
      // Sem identidade não há nível conhecido: vale o mais alto.
      await autorizar(null, 4);
      guard("identidade", targetAgentId, identity.code);
      // Grupo não cadastrado, não configurado ou pausado: silêncio (nunca spam em grupos aleatórios).
      const silentGroup =
        shouldDeliver &&
        isRealGateway &&
        msg.isGroup &&
        (identity.code === "GRUPO_NAO_CADASTRADO" || identity.code === "GRUPO_INATIVO" || identity.code === "GRUPO_NAO_CONFIGURADO");
      if (silentGroup) skipHistoryPersistence = true;
      // Número desconhecido no privado: resposta fixa, sem LLM, no máximo uma vez a cada 24 h.
      if (!msg.isGroup && identity.code === "USUARIO_NAO_CADASTRADO") {
        historyOrgId = (await store.findSessaoWahaByName(msg.sessionId).catch(() => null))?.organizationId ?? null;
        const agora = now();
        const recentes =
          shouldPersistHistory && historyOrgId
            ? await store
                .listMensagensRecentesWhatsapp(historyOrgId, msg.sessionId, chatKey, {
                  limit: 30,
                  desde: new Date(agora.getTime() - 24 * 60 * 60_000).toISOString(),
                })
                .catch(() => [])
            : [];
        const jaRespondeu = jaRespondeuDesconhecido(recentes, agora);
        return finish({
          status: "negado",
          resposta: jaRespondeu ? "" : RESPOSTA_DESCONHECIDO_PRIVADO,
          organizationId: null,
          effectiveOrganizationId: null,
          routing: null,
          ...(jaRespondeu ? { skipOutboundHistory: true } : {}),
        });
      }
      const out = await finish({
        status: "negado",
        resposta: silentGroup ? "" : identity.mensagem,
        organizationId: null,
        effectiveOrganizationId: null,
        routing: null,
      });
      return silentGroup ? { ...out, resposta: identity.mensagem } : out;
    }
    let ctx: RequestContextData = identity.context;
    await autorizarContexto(ctx);
    knownOrgs.add(ctx.organizationId);
    /** Grupo de Área onde a pessoa chamou o Max (`null` no privado). */
    const grupoAtual = msg.isGroup ? identity.grupo : null;
    /** Quem pergunta tem cadastro (da Organização do grupo ou Equipe Máxima). */
    const cadastrado = identity.usuario !== null && ctx.naoCadastrado !== true;
    historyOrgId = msg.isGroup ? identity.operatingOrganizationId : identity.context.organizationId;
    historyUsuarioId = identity.usuario?.id ?? null;
    historyGrupoId = identity.grupo?.id ?? null;
    historyContatoNome = identity.usuario?.nome ?? (msg.senderName?.trim() || null);
    historyContatoTelefone = msg.isGroup ? null : (identity.usuario?.telefoneWhatsapp ?? msg.senderPhone);
    historyTitle = grupoAtual ? grupoAtual.nome : (identity.usuario?.nome ?? historyTitle);

    // Feedback visual de leitura e "digitando..." para mensagens reais de WhatsApp.
    const liveChatTarget = msg.replyChatId ?? msg.chatId;
    if (shouldDeliver && isRealGateway) {
      void channel.markAsRead(msg.sessionId, liveChatTarget, msg.messageId).catch(() => undefined);
    }

    /** O operador assumiu esta conversa: o Max só guarda o que chega. */
    const pausadaPeloOperador = async (): Promise<boolean> =>
      shouldPersistHistory &&
      historyOrgId !== null &&
      (await store.findWhatsappConversaByChat(historyOrgId, msg.sessionId, chatKey).catch(() => null))?.agentePausado === true;

    // 1a. O que a conversa trata sem o agente: preferência de envio, respostas curtas e ações.
    if (conversaReal && entradaDaConversa.pessoa) {
      const { pessoa } = entradaDaConversa;
      if (!msg.isGroup) {
        await store.envios.registrarMensagemDaPessoa(pessoa.organizationId, pessoa.usuarioId, new Date(msg.timestamp)).catch((erro: unknown) => {
          console.warn(`[whatsapp] falha ao registrar a última mensagem da pessoa [correlationId=${correlationId}]:`, textoDoErro(erro));
        });
        const preferencia = await conversa.entrada.preferencia(entradaDaConversa);
        if (preferencia) return responderDaConversa(preferencia);
      }
      if (!(await pausadaPeloOperador())) {
        const resposta = await conversa.entrada.acoes(entradaDaConversa);
        if (resposta) return responderDaConversa(resposta);
      }
    }

    // 1b. Mídia de entrada (áudio → Whisper, imagem → visão LLM, documento → texto/PDF).
    let mediaAttachments: InboundMediaAttachment[] = [];
    let effectiveMsg: InboundChannelMessage = msg;
    if (msg.media) {
      try {
        const processed = await processInboundMedia({
          driver: channelParts.driver,
          message: msg,
          transcriber: msg.media.kind === "audio" ? await transcritorDoAudio() : null,
        });
        if (processed) {
          mediaAttachments = processed.attachments;
          if (mediaSummary) {
            mediaSummary = { ...mediaSummary, summary: processed.summary };
          }
          if (processed.extractedText) {
            if (msg.media.kind === "audio") {
              transcribedText = processed.extractedText.replace(/^\[Áudio transcrito do WhatsApp\]:\s*/i, "").trim();
            }
            const combined = [msg.text.trim(), processed.extractedText].filter(Boolean).join("\n\n");
            effectiveMsg = { ...msg, text: combined };
          }
          await store.appendAuditLog(ctx.organizationId, {
            correlationId,
            userId: ctx.userId,
            eventType: "whatsapp.midia_processada",
            payload: { kind: msg.media.kind, mimeType: msg.media.mimeType, summary: processed.summary },
          });
        }
      } catch (mediaErr) {
        const errDetail = textoDoErro(mediaErr).slice(0, 300);
        await store
          .appendAuditLog(ctx.organizationId, {
            correlationId,
            userId: ctx.userId,
            eventType: "whatsapp.midia_erro",
            payload: { kind: msg.media.kind, erro: errDetail },
          })
          .catch(() => undefined);
        const fallbackNote =
          msg.media.kind === "audio"
            ? "[Não foi possível transcrever o áudio enviado.]"
            : `[Não foi possível ler o anexo (${msg.media.kind}).]`;
        effectiveMsg = {
          ...msg,
          text: [msg.text.trim(), fallbackNote].filter(Boolean).join("\n\n"),
        };
      }
    }

    // 1c. Human Takeover: se o operador pausou o agente nesta conversa, salva a mensagem
    // recebida (inclusive transcrição de áudio) mas não aciona o agente nem responde automaticamente.
    if (historyOrgId && (await pausadaPeloOperador())) {
      await persistInboundHistory(historyOrgId);
      guard("human_takeover", targetAgentId, "Agente pausado pelo operador nesta conversa.");
      return finish({
        status: "bloqueado",
        resposta: "",
        organizationId: ctx.organizationId,
        effectiveOrganizationId: effectiveOrganizationId(ctx),
        routing: null,
        skipOutboundHistory: true,
      });
    }

    /** O que a pessoa está respondendo, para o agente não perguntar de novo. */
    let contextoDaCobranca: string | null = null;
    if (conversaReal && !msg.isGroup && entradaDaConversa.pessoa) {
      const ditada = transcribedText ? await conversa.entrada.transcricao(entradaDaConversa, transcribedText) : null;
      if (ditada) return responderDaConversa(ditada);
      const lida = await conversa.entrada.respostaDeCobranca({ ...entradaDaConversa, msg: effectiveMsg });
      if (lida?.tipo === "responder") return responderDaConversa(lida.resposta);
      contextoDaCobranca = lida?.contexto ?? null;
    }

    // 1d. Agradecimento no grupo ("valeu, Max"): só a reação 👍, sem LLM.
    if (grupoAtual && !msg.media && ehAgradecimento(msg.text)) {
      const reagiu = shouldDeliver ? await reagir(msg, REACAO_AGRADECIMENTO, correlationId) : false;
      guard("agradecimento", targetAgentId, reagiu ? "reacao_enviada" : "reacao");
      return finish({
        status: "respondido",
        resposta: shouldDeliver ? "" : `${REACAO_AGRADECIMENTO} (reação à mensagem)`,
        organizationId: ctx.organizationId,
        effectiveOrganizationId: effectiveOrganizationId(ctx),
        routing: null,
        skipOutboundHistory: true,
      });
    }

    // 1e. Áudio só quando o Max é chamado (ADR-0015): o áudio citado ou os áudios de quem chamou
    // nos últimos 10 minutos. A transcrição fica no histórico (e no contexto das próximas vezes).
    const audiosOuvidos: string[] = [];
    // Simulação do Playground não ouve os áudios reais do grupo.
    if (grupoAtual && !msg.media && shouldPersistHistory) {
      const ouvidos = await ouvirAudiosDoChamado(gruposDeps, msg, grupoAtual.organizationId);
      for (const audio of ouvidos) {
        if (!audio.texto) continue;
        audiosOuvidos.push(audio.texto);
        if (shouldPersistHistory) {
          const salvo = await store
            .findMensagemWhatsappPorProviderId(grupoAtual.organizationId, msg.sessionId, msg.chatId, audio.providerMessageId)
            .catch(() => null);
          if (salvo) await store.definirTranscricaoMensagemWhatsapp(grupoAtual.organizationId, salvo.id, audio.texto).catch(() => null);
        }
      }
      if (ouvidos.length > 0) {
        guard("audio_sob_demanda", targetAgentId, `${audiosOuvidos.length}/${ouvidos.length} ouvido(s)`);
        // Sem conseguir ouvir e sem pedido escrito: pede para escrever.
        if (audiosOuvidos.length === 0 && (msg.quoted?.kind === "audio" || soChamouOMax(msg.text))) {
          return finish({
            status: "erro",
            resposta: RESPOSTA_AUDIO_FALHOU,
            organizationId: ctx.organizationId,
            effectiveOrganizationId: effectiveOrganizationId(ctx),
            routing: null,
          });
        }
      }
    }

    if (shouldDeliver && isRealGateway) {
      void channel.sendPresence(msg.sessionId, liveChatTarget, "composing", 3_000).catch(() => undefined);
    }

    // 2. Pedido pendente de desambiguação de Carteira?
    // Suporte serverless (Vercel): além do Map em RAM, persiste e restaura via audit_logs
    // no GovernanceStore para sobreviver entre instâncias Lambda distintas.
    let text = normalizeInboundText(effectiveMsg);
    if (!text && mediaAttachments.length > 0) {
      text = PEDIDO_SO_COM_ARQUIVO;
    }
    if (audiosOuvidos.length > 0) {
      text = [...audiosOuvidos.map((t) => `[Áudio] ${t}`), text].filter(Boolean).join("\n");
    }
    // O Playground tem as próprias pendências: não vê nem responde a pergunta feita à pessoa no WhatsApp.
    const pendingKey = [
      ctx.organizationId,
      ctx.userId,
      msg.chatId,
      ...(opts.sessionThreadId ? [opts.sessionThreadId] : []),
      ...(shouldPersistHistory ? [] : ["playground", opts.playground?.operadorId ?? "dev"]),
    ].join(":");
    const pendingRef = refDaPergunta(pendingKey);
    /**
     * Pedido que ficou pendente em outra instância: a auditoria guarda o `correlationId`; o texto fica na
     * conversa. Do arquivo só resta o resumo, então ele precisa ser enviado de novo.
     */
    const pedidoPendente = async (correlationIdDoPedido: string): Promise<Pick<PendingDisambiguation, "text" | "semArquivo">> => {
      if (!shouldPersistHistory) {
        const texto = await opts.playground?.textoDoTurno?.(correlationIdDoPedido).catch(() => null);
        return { text: texto ? normalizeInboundText({ text: texto }) || null : null, semArquivo: false };
      }
      const m = await store
        .findMensagemWhatsappPorCorrelationId(ctx.organizationId, msg.sessionId, chatKey, correlationIdDoPedido)
        .catch(() => null);
      if (!m) return { text: null, semArquivo: false };
      const transcricao = m.textoTranscrito ? `[Áudio transcrito do WhatsApp]: ${m.textoTranscrito}` : "";
      return { text: normalizeInboundText({ text: `${m.texto}\n\n${transcricao}` }) || null, semArquivo: m.midia !== null && !m.textoTranscrito };
    };
    const pergunta = msg.isGroup ? null : await perguntaDeFazenda(ctx.organizationId, pendingKey);
    const pend: PendingDisambiguation | null =
      pergunta && "correlationId" in pergunta
        ? { ...(await pedidoPendente(pergunta.correlationId)), anexos: [], options: pergunta.options, at: pergunta.at }
        : pergunta;
    let forcedTarget: CarteiraEntry | null = null;
    /** Pedido novo junto com a escolha: avisa o agente do arquivo que ficou no pedido anterior. */
    let avisoDeArquivo: string | null = null;
    if (pend) {
      // Aceita número da lista ("1."), ordinal, nome/slug ou menção aproximada única.
      // Com arquivo reenviado, a resposta é a legenda: o conteúdo do arquivo não escolhe a fazenda.
      const reenviou = msg.media !== undefined && msg.media.kind !== "audio";
      const escolha = resolverEscolhaDesambiguacao(reenviou ? normalizeInboundText(msg) : text, pend.options);
      if (escolha.status === "escolhida") {
        forcedTarget = escolha.entry;
        await autorizar(escolha.entry.targetOrganizationId, escolha.entry.nivelPermissao);
        // Só a escolha => retoma o pedido ORIGINAL (que assim chega ao agente e entra na memória).
        const incompleto = escolha.somenteEscolha && (pend.semArquivo ? !reenviou : pend.text === null);
        if (escolha.somenteEscolha && !incompleto) {
          text = pend.text ?? PEDIDO_SO_COM_ARQUIVO;
          if (!reenviou) mediaAttachments = pend.anexos;
          // Do arquivo de texto, o conteúdo extraído vem na própria mensagem, depois da legenda.
          else if (effectiveMsg !== msg) text = `${text}\n${effectiveMsg.text.trim().slice(msg.text.trim().length).trim()}`;
        } else if (!reenviou && (pend.semArquivo || pend.anexos.length > 0)) {
          avisoDeArquivo = CONTEXTO_ARQUIVO_ANTERIOR;
        }
        pending.delete(pendingKey);
        await store.appendAuditLog(ctx.organizationId, {
          correlationId,
          userId: ctx.userId,
          agentId: targetAgentId,
          eventType: "desambiguacao.resolvida",
          payload: { pendingRef, targetOrganizationId: escolha.entry.targetOrganizationId, at: now().getTime() },
        });
        if (incompleto) {
          guard("carteiraDisambiguationGuard", targetAgentId, pend.semArquivo ? "arquivo_indisponivel" : "pedido_indisponivel");
          const fazenda = escolha.entry.targetOrganizationNome;
          return finish({
            status: "desambiguacao",
            resposta: pend.semArquivo
              ? `Certo, é sobre ${fazenda}. Não consegui recuperar o arquivo que você enviou. Mande o arquivo de novo e escreva na legenda o nome da fazenda e o que você precisa.`
              : `Certo, é sobre ${fazenda}. Não consegui recuperar o seu pedido. Escreva de novo o que você precisa, com o nome da fazenda.`,
            organizationId: ctx.organizationId,
            effectiveOrganizationId: null,
            routing: null,
          });
        }
      } else if (escolha.status === "fora_da_lista") {
        pend.at = now().getTime();
        guard("carteiraDisambiguationGuard", targetAgentId, "opcao_inexistente");
        return finish({
          status: "desambiguacao",
          resposta: `Não existe a opção ${escolha.numero}. ${buildDisambiguationPrompt(pend.options, ctx.userName)}`,
          organizationId: ctx.organizationId,
          effectiveOrganizationId: null,
          routing: null,
        });
      }
    }

    // 2b. Organização alvo explícita (Playground): aplicada direto, mas SEMPRE validada na Carteira.
    if (opts.targetOrganizationId && !msg.isGroup && opts.targetOrganizationId !== ctx.organizationId) {
      const entry = ctx.carteira.find((c) => c.targetOrganizationId === opts.targetOrganizationId);
      if (!entry) {
        guard("carteira", targetAgentId, "CARTEIRA_NAO_AUTORIZADA");
        return finish({
          status: "negado",
          resposta: "A Organização alvo não está na sua Carteira. Nada foi consultado.",
          organizationId: ctx.organizationId,
          effectiveOrganizationId: null,
          routing: null,
        });
      }
      await autorizar(entry.targetOrganizationId, entry.nivelPermissao);
      forcedTarget = entry;
    }

    // 3. Anti prompt-injection / exfiltração cross-tenant.
    const injection = detectPromptInjection(text, ctx);
    if (injection.blocked) {
      guard("promptInjectionGuard", targetAgentId, injection.categoria ?? "bloqueado");
      return finish({
        status: "bloqueado",
        resposta: PROMPT_INJECTION_REFUSAL,
        organizationId: ctx.organizationId,
        effectiveOrganizationId: ctx.organizationId,
        routing: null,
      });
    }

    // 4. Roteamento + Carteira (ANTES de qualquer ferramenta). Cada equipe tem o próprio catálogo
    // (ADR-0012): a fazenda só enxerga a equipe dela; a Máxima, a dela — e, via Carteira, também a
    // equipe da fazenda-alvo (1ª passada sobre o Modelo Fazenda, enquanto a fazenda é incerta).
    type Catalogo = Awaited<ReturnType<DynamicAgentManager["getCatalog"]>>;
    const catalogMemo = new Map<string, Promise<Catalogo>>();
    const getCatalogMemo = (orgId: string, escopo: EscopoRegistro = "organizacao") => {
      const key = `${orgId}:${escopo}`;
      let p = catalogMemo.get(key);
      if (!p) {
        p = agentManager.getCatalog(orgId, { escopo });
        catalogMemo.set(key, p);
      }
      return p;
    };
    /** Catálogos onde a demanda pode cair, em ordem de preferência (empate fica com o primeiro). */
    const catalogosDe = async (c: RequestContextData, hasTarget: boolean): Promise<Catalogo[]> => {
      const dados = effectiveOrganizationId(c);
      // No Grupo de Área vale só a equipe da Organização do grupo (ADR-0015): o consultor no
      // grupo da fazenda não alcança as áreas da Máxima.
      if (grupoAtual || c.organizationTipo !== "interna") return [await getCatalogMemo(dados)];
      const propria = await getCatalogMemo(c.organizationId);
      // Fazenda definida: a equipe dela + as áreas da Máxima (ex.: Consultoria com os dados dela).
      if (dados !== c.organizationId) return [propria, await getCatalogMemo(dados)];
      if (!hasTarget) return [propria];
      const dono = await agentManager.donoDoModelo();
      return dono ? [propria, await getCatalogMemo(dono, "modelo_fazenda")] : [propria];
    };
    type Rota = { routing: RoutingDecision; def: MaximaAgentDefinition | null; catalog: Catalogo };
    const routeFor = async (c: RequestContextData, hasTarget: boolean): Promise<Rota> => {
      const cats = await catalogosDe(c, hasTarget);
      if (mode === "direto") {
        // Teste direto (Playground): procura primeiro na equipe da Organização dos dados.
        const dados = effectiveOrganizationId(c);
        const ordem = [...cats.filter((cat) => cat.organizationId === dados), ...cats.filter((cat) => cat.organizationId !== dados)];
        const catalog = ordem.find((cat) => cat.byId.has(targetAgentId)) ?? ordem[0]!;
        const def = catalog.byId.get(targetAgentId) ?? null;
        return {
          catalog,
          def,
          routing: {
            directorId: def ? (def.tier === 2 ? def.parentDirectorId : def.tier === 1 ? def.id : null) : null,
            specialistId: def?.tier === 2 ? def.id : null,
            architect: targetAgentId === "arquiteto-agentes",
            score: 0,
            motivo: `Teste direto do agente ${targetAgentId} (Playground).`,
          },
        };
      }
      let melhor: Rota | null = null;
      for (const cat of cats) {
        const routing = routeDemand(text, {
          organizationTipo: c.organizationTipo,
          hasTarget,
          skills: [...canonicalSkills, ...cat.orgSkills],
          specialists: cat.definitions,
          lookup: (id) => cat.byId.get(id),
        });
        if (!melhor || routing.score > melhor.routing.score) {
          melhor = { routing, def: routing.specialistId ? cat.byId.get(routing.specialistId) ?? null : null, catalog: cat };
        }
      }
      return melhor!;
    };
    if (forcedTarget) ctx = { ...ctx, targetOrganizationId: forcedTarget.targetOrganizationId };
    let { routing, def: routedDef, catalog: routedCatalog } = await routeFor(
      ctx,
      grupoAtual ? ctx.targetOrganizationId !== null : ctx.carteira.length > 0 || forcedTarget !== null,
    );

    // Carteira só no privado: no grupo, a Organização é a do grupo (já resolvida na identidade).
    if (!grupoAtual) {
      const carteira = checkCarteiraDisambiguation({ ctx, text, routing, specialist: routedDef });
      if (carteira.status === "ambigua") {
        const pendAt = now().getTime();
        // Pergunta vencida não segura arquivo na memória.
        for (const [chave, p] of pending) if (pendAt - p.at >= PENDING_TTL_MS) pending.delete(chave);
        pending.set(pendingKey, { text, anexos: mediaAttachments, semArquivo: false, options: carteira.options, at: pendAt });
        await store.appendAuditLog(ctx.organizationId, {
          correlationId,
          userId: ctx.userId,
          agentId: targetAgentId,
          eventType: "desambiguacao.pendente",
          payload: { pendingRef, caracteres: text.length, options: carteira.options, at: pendAt },
        });
        guard("carteiraDisambiguationGuard", targetAgentId, "ambigua");
        return finish({
          status: "desambiguacao",
          resposta: carteira.prompt,
          organizationId: ctx.organizationId,
          effectiveOrganizationId: null,
          routing,
        });
      }
      if (carteira.status === "resolvida") {
        // Reconstrói o contexto sob a Carteira: Nível = nível da Carteira; org efetiva = alvo.
        const underCarteira = await store.resolveRequestContext({
          correlationId,
          channelType: "whatsapp_dm",
          senderPhone: msg.senderPhone,
          targetOrganizationId: carteira.target.targetOrganizationId,
        });
        if (!underCarteira.ok) {
          guard("carteira", targetAgentId, underCarteira.code);
          return finish({
            status: "negado",
            resposta: underCarteira.mensagem,
            organizationId: ctx.organizationId,
            effectiveOrganizationId: null,
            routing,
          });
        }
        await autorizarContexto(underCarteira.context);
        ctx = underCarteira.context;
        knownOrgs.add(carteira.target.targetOrganizationId);
        ({ routing, def: routedDef, catalog: routedCatalog } = await routeFor(ctx, true));
      } else if (ctx.organizationTipo === "interna" && ctx.carteira.length > 0) {
        ({ routing, def: routedDef, catalog: routedCatalog } = await routeFor(ctx, false));
      }
    }

    // Áreas do grupo (ADR-0015): dentro do tema, só especialistas das áreas; assunto claro de
    // outra área recebe a indicação do grupo certo.
    const rotaCompleta = routing;
    let foraDoTema: MaximaAgentDefinition | null = null;
    const areasDoGrupo = grupoAtual ? ctx.areasDoGrupo : undefined;
    if (areasDoGrupo && mode === "orquestrador" && !routing.architect && routing.specialistId) {
      const daArea = routing.directorId !== null && areasDoGrupo.includes(routing.directorId);
      if (!daArea) {
        const cat = routedCatalog;
        const restrita = routeDemand(text, {
          organizationTipo: ctx.organizationTipo,
          hasTarget: ctx.targetOrganizationId !== null,
          skills: [...canonicalSkills, ...cat.orgSkills],
          specialists: cat.definitions.filter(
            (d) => d.tier !== 2 || (d.parentDirectorId !== null && areasDoGrupo.includes(d.parentDirectorId)),
          ),
          lookup: (id) => cat.byId.get(id),
        });
        if (restrita.specialistId) {
          routing = restrita;
          routedDef = cat.byId.get(restrita.specialistId) ?? null;
        } else {
          foraDoTema = (routing.directorId ? cat.byId.get(routing.directorId) : undefined) ?? null;
        }
      }
    }
    const effOrg = effectiveOrganizationId(ctx);
    await autorizarContexto(ctx);
    opts.playground?.aoAutorizar?.();
    // Equipe que executa: a do agente roteado (a da fazenda, ou a da Máxima quando a Consultoria
    // atende uma fazenda da Carteira); sem rota, a equipe da Organização dos dados.
    const roteado = mode === "direto" || routedDef !== null || routing.architect;
    const catalog = roteado && routedCatalog.escopo === "organizacao" ? routedCatalog : await getCatalogMemo(effOrg);
    if (catalog.organizationId !== effOrg) ctx = { ...ctx, agentOrganizationId: catalog.organizationId };

    // 4a. Regras do Grupo de Área (ADR-0015), antes de qualquer LLM.
    if (grupoAtual && mode === "orquestrador") {
      // Dado pessoal: nunca no grupo. Quem tem cadastro recebe a resposta no privado.
      if (pedeDadoPessoal(text, rotaCompleta.specialistId) || pedeDadoPessoal(text, routing.specialistId)) {
        emit({ type: "routing", routing });
        guard("dadoPessoal", targetAgentId, cadastrado ? "responde_no_privado" : "sem_cadastro");
        const out = await finish({
          status: "respondido",
          resposta: respostaDadoPessoal(ctx.userName, cadastrado),
          organizationId: ctx.organizationId,
          effectiveOrganizationId: effOrg,
          routing,
        });
        if (cadastrado && shouldPersistHistory && identity.usuario) {
          const telefone = (identity.usuario.telefoneWhatsapp ?? msg.senderPhone).replace(/\D/g, "");
          const privado: InboundChannelMessage = {
            messageId: `${msg.messageId}:privado`,
            sessionId: msg.sessionId,
            riskProfile: msg.riskProfile,
            chatId: chatPrivado(telefone),
            isGroup: false,
            senderPhone: telefone,
            ...(msg.senderName ? { senderName: msg.senderName } : {}),
            text,
            mentionsBot: false,
            isReplyToBot: false,
            timestamp: msg.timestamp,
          };
          await handleInboundMessage(privado, {
            deliver: shouldDeliver,
            privadoDoGrupo: { grupoNome: grupoAtual.nome, pedido: text },
          }).catch((err) => {
            console.warn(
              `[whatsapp] falha ao responder no privado o pedido do grupo ${mascararTexto(grupoAtual.nome)} [correlationId=${correlationId}]:`,
              textoDoErro(err),
            );
          });
        }
        return out;
      }
      // Assunto de outra área: indica o grupo certo.
      if (foraDoTema) {
        emit({ type: "routing", routing });
        const outros = (await store.listGruposWhatsapp(grupoAtual.organizationId).catch(() => [])).filter((g) => g.id !== grupoAtual.id);
        const certo = grupoDaArea(outros, foraDoTema.id);
        guard("areaDoGrupo", targetAgentId, `fora_do_tema:${foraDoTema.id}`);
        return finish({
          status: "respondido",
          resposta: respostaForaDoTema({ areaNome: rotuloDaArea(foraDoTema), grupoCerto: certo?.nome ?? null, podePrivado: cadastrado }),
          organizationId: ctx.organizationId,
          effectiveOrganizationId: effOrg,
          routing,
        });
      }
      // Criar agente (Arquiteto na Máxima, Pedido de Agente na fazenda): só com cadastro; na
      // Máxima, só no grupo que atende todas as áreas.
      if (routing.architect) {
        if (!cadastrado) {
          emit({ type: "routing", routing });
          guard("naoCadastrado", targetAgentId, "pedido_de_agente");
          return finish({
            status: "nao_autorizado",
            resposta: RESPOSTA_SEM_CADASTRO_ACAO,
            organizationId: ctx.organizationId,
            effectiveOrganizationId: effOrg,
            routing,
          });
        }
        if (catalog.equipe !== "fazenda" && ctx.areasDoGrupo) {
          emit({ type: "routing", routing });
          guard("areaDoGrupo", targetAgentId, "arquiteto_fora_do_geral");
          return finish({
            status: "respondido",
            resposta: RESPOSTA_ARQUITETO_FORA_DO_GERAL,
            organizationId: ctx.organizationId,
            effectiveOrganizationId: effOrg,
            routing,
          });
        }
      }
    }

    // 4b. Pedido de agente novo numa fazenda: o Max da fazenda não cria agentes — registra o pedido
    // para a equipe Máxima e responde na hora (determinístico, sem LLM). ADR-0012.
    if (mode === "orquestrador" && routing.architect && catalog.equipe === "fazenda") {
      emit({ type: "routing", routing });
      const registro = await registrarPedidoAgente(store, {
        organizationId: effOrg,
        descricao: text,
        canal: msg.isGroup ? "whatsapp_group" : "whatsapp_dm",
        solicitanteUsuarioId: ctx.userId,
        solicitanteNome: ctx.userName,
        solicitanteTelefone: identity.usuario?.telefoneWhatsapp ?? msg.senderPhone,
        chatId: msg.replyChatId ?? msg.chatId,
        sessionId: msg.sessionId,
        correlationId,
        simulacao: !shouldPersistHistory,
      });
      return finish({
        status: "respondido",
        resposta: registro.resposta,
        organizationId: ctx.organizationId,
        effectiveOrganizationId: effOrg,
        routing,
      });
    }

    // Modelo efetivo e caminho (normal x Workflow Crítico) já são conhecidos aqui.
    const modelDef = routedDef ?? catalog.byId.get("orquestrador") ?? requireAgentDefinition("orquestrador");
    if (!options.modelResolver) await centralIa.carregar().catch(() => undefined);
    xrModelAgentId = modelDef.id;
    xr.modelUsed = agentManager.describeModel(modelDef).modelId;
    const criticalSpecialist = mode === "direto" ? (routedDef?.tier === 2 ? routedDef : null) : routedDef;
    const isCritical = !!criticalSpecialist && requiresCriticalWorkflow(criticalSpecialist.id, text, criticalSpecialist);
    ensureStart({ modelUsed: xr.modelUsed, critico: isCritical });
    emit({ type: "routing", routing });

    // Quem não tem cadastro nunca pede Ação Irreversível, que abre aprovação (ADR-0015). A consulta
    // auditada (Workflow Crítico sem ação) continua liberada no Nível do grupo.
    const acaoPedida = isCritical && criticalSpecialist ? detectIrreversibleAction(text, criticalSpecialist.id, criticalSpecialist) : null;
    if (acaoPedida !== null && ctx.naoCadastrado) {
      guard("naoCadastrado", targetAgentId, "acao_irreversivel");
      return finish({
        status: "nao_autorizado",
        resposta: RESPOSTA_SEM_CADASTRO_ACAO,
        organizationId: ctx.organizationId,
        effectiveOrganizationId: effOrg,
        routing,
      });
    }

    if (mode === "direto" && !routedDef) {
      guard("catalogo", targetAgentId, "AGENTE_INEXISTENTE");
      return finish({
        status: "erro",
        resposta: `O agente '${targetAgentId}' não existe (ou está oculto) nesta Organização.`,
        organizationId: ctx.organizationId,
        effectiveOrganizationId: effOrg,
        routing,
      });
    }

    // 5. RBAC de QUEM PERGUNTOU (inclusive em grupos) sobre a definição EFETIVA.
    const rbacTarget = mode === "direto" ? routedDef : routing.specialistId ? routedDef : null;
    if (rbacTarget) {
      const applicable = [...canonicalSkills, ...catalog.orgSkills].filter(
        (s) => rbacTarget.skillIds.includes(s.frontmatter.name) || s.frontmatter.agentId === rbacTarget.id,
      );
      const skill = applicable.reduce<(typeof applicable)[number]["frontmatter"] | null>(
        (max, s) => (!max || s.frontmatter.minNivelPermissao > max.minNivelPermissao ? s.frontmatter : max),
        null,
      );
      // Playground: agentes em sandbox podem ser testados diretamente antes da ativação.
      const agentForRbac = mode === "direto" && rbacTarget.status === "sandbox" ? { ...rbacTarget, status: "ativo" as const } : rbacTarget;
      const rbac = checkRbac({ ctx, agent: agentForRbac, skill });
      if (!rbac.ok) {
        guard("rbacGuard", rbacTarget.id, rbac.code);
        await store.appendAuditLog(effOrg, {
          correlationId,
          userId: ctx.userId,
          agentId: rbacTarget.id,
          eventType: "rbac.negado",
          payload: { code: rbac.code, nivelExigido: rbac.nivelExigido, nivelSolicitante: ctx.maxNivelPermissao, canal: ctx.channelType },
        });
        return finish({
          status: "nao_autorizado",
          resposta: rbac.mensagem,
          organizationId: ctx.organizationId,
          effectiveOrganizationId: effOrg,
          routing,
        });
      }
    }

    // No grupo: as regras do grupo (sistema) e a conversa recente (só contexto, fora da memória),
    // no caminho normal e no Workflow Crítico.
    let sistemaGrupo: string | null = null;
    let contextoGrupo: string | null = avisoDeArquivo;
    if (grupoAtual) {
      const orgGrupo = await store.getOrganizacao(grupoAtual.organizationId).catch(() => null);
      sistemaGrupo = blocoEsteGrupo({
        grupoNome: grupoAtual.nome,
        organizacaoNome: orgGrupo?.nome ?? "do grupo",
        areasNomes: ctx.areasDoGrupo
          ? ctx.areasDoGrupo.map((id) => {
              const area = catalog.byId.get(id);
              return area ? rotuloDaArea(area) : id;
            })
          : null,
        naoCadastrado: ctx.naoCadastrado === true,
      });
      const agora = now();
      const recentes = await store
        .listMensagensRecentesWhatsapp(grupoAtual.organizationId, msg.sessionId, msg.chatId, {
          limit: 40,
          desde: new Date(agora.getTime() - JANELA_CONTEXTO_GRUPO_MS).toISOString(),
        })
        .catch(() => []);
      contextoGrupo = blocoContextoGrupo(recentes, {
        agora,
        timeZone: fusoDaOrganizacao(orgGrupo?.parametrosMetodologia),
        ignorarProviderIds: [msg.messageId, ...(opts.chamadaDoGrupo?.providerIdsDoPedido ?? [])],
        quemPergunta: ctx.userName,
      });
    }

    // 6. Execução no grafo EFETIVO da Organização.
    const allowSandbox = mode === "direto";
    const contextos = [contextoDaCobranca, contextoGrupo].filter((c) => c !== null);
    try {
      if (criticalSpecialist && isCritical) {
        // Workflow Crítico: etapas e ferramentas ao vivo, mas NUNCA o texto antes da auditoria.
        const crit = await runCriticalWorkflow({
          correlationId,
          executorAgentId: mode === "direto" ? criticalSpecialist.id : "orquestrador",
          specialistId: criticalSpecialist.id,
          directorId: criticalSpecialist.parentDirectorId,
          prompt: text,
          requestedAction: acaoPedida ?? detectIrreversibleAction(text, criticalSpecialist.id, criticalSpecialist),
          contexto: ctx,
          useMemory: memory !== null && targetAgentId !== "auditor-cross-model",
          ...(opts.sessionThreadId ? { sessionThreadId: opts.sessionThreadId } : {}),
          ...(sistemaGrupo ? { sistemaGrupo } : {}),
          ...(contextos.length > 0 ? { contextoGrupo: contextos } : {}),
          allowSandbox,
          ...(turnoDoPlayground.getStore() ? { teste: turnoDoPlayground.getStore()! } : {}),
        }, onEvent ? (event) => emit(event) : undefined);
        absorb({ toolLog: crit.toolLog, ...(crit.xray ?? {}) });
        if (crit.result?.status === "aguardando") {
          return finish({
            status: "aguardando_aprovacao",
            resposta: await responderAberturas(effOrg, crit.aberturas),
            organizationId: ctx.organizationId,
            effectiveOrganizationId: effOrg,
            routing,
            trail: crit.trail,
            telaVermelhaId: crit.result.telaVermelhaId,
            workflowRunId: crit.runId,
          });
        }
        if (crit.status !== "success" || !crit.result) {
          throw new Error(crit.error ?? `Workflow crítico terminou em '${crit.status}'.`);
        }
        return finish({
          status: crit.result.status === "bloqueado_guardrail" ? "bloqueado" : "respondido",
          resposta: crit.result.resposta,
          organizationId: ctx.organizationId,
          effectiveOrganizationId: effOrg,
          routing,
          trail: crit.result.trail,
          workflowRunId: crit.runId,
        });
      }

      const graph = await agentManager.getGraph(effOrg, catalog);
      const agent = mode === "direto" ? graph.all[targetAgentId] : graph.orquestrador;
      if (!agent) throw new Error(`Agente '${targetAgentId}' não construído no grafo efetivo.`);
      const runState = createRunState(correlationId, routing);
      runState.routedSpecialist = routedDef ? { front: routedDef.front, parentDirectorId: routedDef.parentDirectorId } : null;
      if (onEvent) attachRunEmitter(runState, emit);
      const out = await runAgent(agent, text, {
        ctx,
        runState,
        useMemory: memory !== null && targetAgentId !== "auditor-cross-model",
        ...(mediaAttachments.length > 0 ? { attachments: mediaAttachments } : {}),
        ...(opts.sessionThreadId ? { sessionThreadId: opts.sessionThreadId } : {}),
        ...(sistemaGrupo ? { system: sistemaGrupo } : {}),
        ...(contextos.length > 0 ? { context: contextos } : {}),
        extra: {
          ...(allowSandbox ? { [MAXIMA_PLAYGROUND_KEY]: { allowSandbox: true } } : {}),
          ...(conversaReal ? { [MAXIMA_MENSAGEM_KEY]: { sessao: msg.sessionId, mensagemId: msg.idDoProvedor ?? msg.messageId } satisfies MensagemEmAtendimento } : {}),
        },
        ...(onEvent ? { onTextDelta: (delta: string) => emit({ type: "text-delta", delta }) } : {}),
        ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
      });
      absorb(runState);
      if (out.tripwire) {
        if (runState.guardrailEvents.length === 0) guard(out.tripwire.processorId ?? "tripwire", targetAgentId, out.tripwire.reason);
        return finish({
          status: "bloqueado",
          resposta: out.tripwire.reason,
          organizationId: ctx.organizationId,
          effectiveOrganizationId: effOrg,
          routing,
          trail: runState.trail,
        });
      }
      const safe = enforceAntiHallucination(out.text, runState.toolLog);
      if (safe.rewritten) guard("antiHallucinationOutputGuard", targetAgentId, safe.result.motivo ?? "reescrita");
      // Escrita travada fora do Workflow Crítico também vira pedido.
      const teste = turnoDoPlayground.getStore();
      const aberturas = await abrirPedidosDasFerramentas(store, {
        contexto: ctx,
        runId: correlationId,
        agentId: routing.specialistId ?? targetAgentId,
        duplaAprovacao: routedDef?.requiresDualApproval === true,
        executorText: safe.text,
        toolLog: runState.toolLog,
        ...(teste ? { teste } : {}),
      });
      if (aberturas.length > 0) {
        return finish({
          status: "aguardando_aprovacao",
          resposta: await responderAberturas(effOrg, aberturas),
          organizationId: ctx.organizationId,
          effectiveOrganizationId: effOrg,
          routing,
          trail: runState.trail,
          telaVermelhaId: aberturas[0]!.pedido.id,
          workflowRunId: correlationId,
        });
      }
      return finish({
        status: "respondido",
        resposta: safe.text || "Não consegui concluir a demanda agora. Pode reformular?",
        organizationId: ctx.organizationId,
        effectiveOrganizationId: effOrg,
        routing,
        trail: runState.trail,
      });
    } catch (error) {
      await store.appendAuditLog(effOrg, {
        correlationId,
        userId: ctx.userId,
        agentId: targetAgentId,
        eventType: "mensagem.erro",
        payload: { erro: textoDoErro(error).slice(0, 500) },
      });
      return finish({
        status: "erro",
        resposta: "Tive um problema técnico ao processar sua demanda. Nada foi executado; tente novamente em instantes.",
        organizationId: ctx.organizationId,
        effectiveOrganizationId: effOrg,
        routing,
      });
    } finally {
      if (shouldDeliver && isRealGateway) {
        void channel.sendPresence(msg.sessionId, liveChatTarget, "paused", 0).catch(() => undefined);
      }
    }
  }

  /**
   * Mensagem que chamou o Max (webhook ou fila). No Grupo de Área com rajada ligada, a chamada
   * fica registrada na chegada; o Max espera e responde uma vez só, pela última chamada da mesma
   * pessoa, juntando as mensagens seguidas dela (ADR-0015).
   */
  async function atenderMensagem(recebida: InboundChannelMessage, correlationId: string = randomUUID()): Promise<void> {
    try {
      if (!(await liberacaoNoGrupo(recebida, correlationId))) await responderMensagem(recebida, correlationId);
    } finally {
      // Na função sem servidor, o que continuou depois da resposta morreria com ela.
      await operacao.esperarTarefas();
    }
  }

  async function responderMensagem(recebida: InboundChannelMessage, correlationId: string): Promise<void> {
    if (esperaRajadaMs === null || !recebida.isGroup || recebida.media || recebida.messageId.startsWith("sim_")) {
      await handleInboundMessage(recebida, { deliver: true, correlationId });
      return;
    }
    const grupo = await grupoAtendido(store, recebida.chatId);
    if (!grupo) {
      await handleInboundMessage(recebida, { deliver: true, correlationId });
      return;
    }
    const msg = await comTelefoneDoParticipante(store, recebida, grupo);
    const registrada = await registrarMensagemDoGrupo({ store }, msg, grupo, { correlationId }).then(
      () => true,
      () => false,
    );
    if (esperaRajadaMs > 0) await new Promise((r) => setTimeout(r, esperaRajadaMs));
    const recentes = registrada
      ? await store
          .listMensagensRecentesWhatsapp(grupo.organizationId, msg.sessionId, msg.chatId, {
            limit: 60,
            desde: new Date(Date.parse(msg.timestamp) - 2 * 60_000).toISOString(),
          })
          .catch(() => [])
      : [];
    const rajada = analisarRajada(recentes, { providerMessageId: msg.messageId, telefone: msg.senderPhone });
    // Quem responde é a chamada mais nova da mesma pessoa (ela junta esta).
    if (rajada.maisNovo) return;
    const doPedido = [...rajada.anteriores, ...rajada.seguintes];
    const texto = [...rajada.anteriores.map((m) => m.texto), msg.text, ...rajada.seguintes.map((m) => m.texto)]
      .map((t) => t.trim())
      .filter(Boolean)
      .join("\n");
    await handleInboundMessage(
      { ...msg, text: texto },
      {
        deliver: true,
        chamadaDoGrupo: {
          correlationId,
          inboundJaRegistrado: registrada,
          providerIdsDoPedido: doPedido.map((m) => m.providerMessageId).filter((id): id is string => Boolean(id)),
          textoCitado: msg.text,
        },
      },
    );
  }

  async function simulateChat(
    rawInput: SimulateChatInput | z.input<typeof SimulateChatSchema>,
    controle?: ControlePlayground,
  ): Promise<InboundHandlingResult> {
    return runSimulation(rawInput, controle ? { playground: controle } : {});
  }

  async function simulateChatStream(
    rawInput: SimulateChatInput | z.input<typeof SimulateChatSchema>,
    onEvent: RunEventListener,
    signal?: AbortSignal,
    controle?: ControlePlayground,
  ): Promise<InboundHandlingResult> {
    return runSimulation(rawInput, { onEvent, ...(signal ? { abortSignal: signal } : {}), ...(controle ? { playground: controle } : {}) });
  }

  async function runSimulation(
    rawInput: SimulateChatInput | z.input<typeof SimulateChatSchema>,
    live: Pick<HandleInboundOptions, "onEvent" | "abortSignal" | "playground">,
  ): Promise<InboundHandlingResult> {
    const input = SimulateChatSchema.parse(rawInput);
    const sessions = Object.keys(config.waha.sessions);
    const isGroup = input.channel ? input.channel === "whatsapp_group" : (input.isGroup ?? (input.chatId?.endsWith("@g.us") ?? false));
    let chatId = input.chatId;
    let groupSession: string | null = null;
    if (isGroup && !chatId) {
      // Grupo sem chatId: usa o primeiro Grupo de Área configurado da Organização da persona.
      const usuario = await store.findUsuarioByTelefone(input.senderPhone);
      const grupos = usuario ? await store.listGruposWhatsapp(usuario.organizationId) : [];
      const grupo = grupos.find((g) => g.ativo && g.configuradoEm) ?? grupos.find((g) => g.ativo) ?? grupos[0];
      if (grupo) {
        chatId = grupo.wahaGroupId;
        groupSession = grupo.sessionId;
      }
    } else if (isGroup && chatId) {
      // "Simular no grupo": a sessão é a do grupo (o Número da Máxima).
      groupSession = (await store.findGrupoByWahaGroupId(chatId).catch(() => null))?.sessionId ?? null;
    }
    const sessionId =
      input.sessionId ?? (groupSession && config.waha.sessions[groupSession] ? groupSession : undefined) ?? sessions[0] ?? "maxima-interno";
    const riskProfile = config.waha.sessions[sessionId] ?? "internal";
    const msg: InboundChannelMessage = {
      messageId: `sim_${randomUUID()}`,
      sessionId,
      riskProfile,
      chatId: chatId ?? (isGroup ? `grupo-inexistente-${input.senderPhone.replace(/\D/g, "")}@g.us` : `${input.senderPhone.replace(/\D/g, "")}@c.us`),
      isGroup,
      senderPhone: input.senderPhone,
      ...(input.senderName ? { senderName: input.senderName } : {}),
      text: input.text,
      mentionsBot: input.mentionsBot ?? isGroup,
      isReplyToBot: false,
      timestamp: now().toISOString(),
    };
    const operadorId = live.playground?.operadorId ?? null;
    return turnoDoPlayground.run({ operadorId }, () =>
      handleInboundMessage(msg, {
        deliver: input.deliver ?? false,
        ...(input.targetAgentId ? { targetAgentId: input.targetAgentId } : {}),
        ...(input.targetOrganizationId ? { targetOrganizationId: input.targetOrganizationId } : {}),
        // A memória é do operador, mesmo sem conversa informada ou com o id da conversa de outro. O id
        // recebido vem por último; a Organização dos dados entra em `resolveMemoryScope`.
        sessionThreadId: `${operadorId ?? "dev"}:${input.sessionThreadId ?? "sem-conversa"}`,
        ...live,
      }),
    );
  }

  type EntregarRotina = (m: MensagemDaRotina, antesDeSair?: () => Promise<void>) => Promise<void>;

  async function runScheduledJob(job: CronJobContext): Promise<CronJobOutput> {
    const { agendamento } = job;
    if (job.origem === "automatica") {
      // Defesa em profundidade: o agendador já conferiu; o runtime confere de novo.
      const permitido = await modoAutomatico(agendamento.organizationId, agendamento.modoEnvio);
      if (permitido === "desligado" || (job.modo === "real" && permitido !== "real")) {
        throw new Error(`Envio automático barrado pela trava geral das rotinas (modo ${permitido}).`);
      }
    }
    const simulacao = job.modo !== "real";
    const mensagens = { total: 0, caracteres: 0 };
    const comecou = Date.now();
    const tempoRestanteMs =
      job.tempoRestanteMs ?? (() => (options.limiteEnvioRotinasMs === undefined ? Infinity : options.limiteEnvioRotinasMs - (Date.now() - comecou)));
    /** Única saída de mensagem da rotina: simula, ou confere a reserva e envia. */
    const entregar: EntregarRotina = async (m, antesDeSair) => {
      // Vale para qualquer destino e também na prévia: rotina de uma Organização só fala por número que a atende.
      if (!(await store.sessaoAtendeOrganizacao(agendamento.organizationId, m.sessionId))) throw new SessaoNaoAtendeError();
      if (simulacao) job.aoSimular?.(m);
      else {
        const { titulo: _titulo, ...mensagem } = m;
        await channel.sendNow(mensagem, {
          espacar: espacarEnvios,
          antesDeEnviar: async () => {
            if (tempoRestanteMs() <= 0) throw new EnvioNaoAutorizadoError("O tempo da execução acabou antes do envio.");
            if (!(await job.autorizarEnvio?.())) throw new EnvioNaoAutorizadoError();
            await antesDeSair?.();
          },
        });
      }
      mensagens.total += 1;
      mensagens.caracteres += m.text.length;
    };
    if (ehRotinaCobranca(agendamento.payload)) {
      const { texto, adiadas, avisos } = await cobrarPlanos(job, entregar, simulacao, () => tempoRestanteMs() > 0);
      return { text: texto, mensagens, adiadas, avisos };
    }
    return { text: await rodarAgenteDaRotina(job, entregar, simulacao, tempoRestanteMs()), mensagens };
  }

  /** Cobrança ativa do Plano de Ação: rotina determinística (sem LLM) — a IA envia e cobra. */
  async function cobrarPlanos(
    job: CronJobContext,
    entregar: EntregarRotina,
    simular: boolean,
    haTempo: () => boolean,
  ): Promise<{ texto: string; adiadas: number; avisos: string[] }> {
    const { organizationId, agentId, timezone, payload } = job.agendamento;
    const sessao = payload.sessionId;
    const { podeReceber } = options.porteiroDasRotinas ?? {};
    const resultado = await executarCobrancaPlanos(
      {
        store,
        send: entregar,
        haTempo,
        areaDoAgente: async (id) => {
          const d = await agentManager.getDefinition(organizationId, id);
          return d ? areaDoAgente(d) : null;
        },
        chatPrivado,
        ...(podeReceber ? { podeReceber: (contato: { telefone: string }) => podeReceber(organizationId, contato.telefone) } : {}),
      },
      {
        organizationId,
        correlationId: job.requestContext.correlationId,
        userId: job.requestContext.userId,
        agentId,
        agora: now(),
        timezone,
        simular,
        ...(job.origem === "automatica" || simular ? { maxPessoas: MAX_PESSOAS_POR_EXECUCAO } : {}),
        ...(typeof sessao === "string" ? { sessionId: sessao } : {}),
      },
    );
    if (resultado.mensagens === 0 && resultado.falhas.length > 0) {
      const { erro, incerta } = resultado.falhas.find((f) => f.incerta) ?? resultado.falhas[0]!;
      throw new Error(
        incerta
          ? `O WhatsApp não confirmou a cobrança. Ela pode ter chegado e não se repete hoje: ${erro}`
          : `Nenhuma cobrança saiu: ${erro}`,
      );
    }
    return { texto: resumoCobranca(resultado), adiadas: resultado.adiadas, avisos: avisosDeGrupo(resultado) };
  }

  async function rodarAgenteDaRotina(
    job: CronJobContext,
    entregar: EntregarRotina,
    simulacao: boolean,
    tempoMs: number,
  ): Promise<string> {
    const { agentId, organizationId: orgId } = job.agendamento;
    // Só agentes da equipe da Organização (ADR-0012): fora do catálogo, a rotina falha com motivo claro.
    const def = await agentManager.getDefinition(orgId, agentId);
    if (!def) {
      throw new GovernanceError(
        "NAO_ENCONTRADO",
        `O agente '${agentId}' não existe (ou está oculto) na equipe desta Organização: a rotina não foi executada.`,
      );
    }
    // A área pode mudar entre a reserva e aqui: automático só segue para a área que foi revisada.
    const { payload, areaLiberada } = job.agendamento;
    if (job.origem === "automatica" && destinoDependeDaArea(payload) && areaLiberada !== null && (areaDoAgente(def) ?? "") !== areaLiberada) {
      throw new GovernanceError("CONFLITO", "A área do agente mudou depois da liberação. Nada foi enviado: revise e libere a rotina de novo.");
    }
    // Destino antes de rodar o agente: sem destino, a rotina falha com o motivo (ADR-0015).
    const destino = await destinoDaRotina(job, def);
    if ("erro" in destino) {
      throw new GovernanceError("NAO_ENCONTRADO", `${destino.erro} A rotina não foi executada.`);
    }
    const prompt =
      typeof job.agendamento.payload?.prompt === "string"
        ? job.agendamento.payload.prompt
        : `Execute a rotina agendada${job.agendamento.sopId ? ` do POP ${job.agendamento.sopId}` : ""} para a Organização.`;
    const routing: RoutingDecision = {
      directorId: def.tier === 2 ? def.parentDirectorId : def.tier === 1 ? def.id : null,
      specialistId: def.tier === 2 ? def.id : null,
      architect: false,
      score: 0,
      motivo: `Agendamento ${job.agendamento.id}.`,
    };
    const { correlationId } = job.requestContext;
    const runState = createRunState(correlationId, routing);
    const agent = await agentManager.getAgent(orgId, agentId);
    const prazo = Number.isFinite(tempoMs) ? AbortSignal.timeout(Math.max(1, Math.round(tempoMs))) : null;
    const out = await runAgent(agent, prompt, {
      ctx: job.requestContext,
      runState,
      useMemory: false,
      semRastroNemEscrita: simulacao,
      ...(prazo ? { abortSignal: prazo } : {}),
    });
    // Interrompido, o agente pode devolver um pedaço de texto: nada disso sai.
    if (prazo?.aborted) throw new Error("O agente não terminou a tempo. Nada foi enviado.");
    const safe = enforceAntiHallucination(out.tripwire ? out.tripwire.reason : out.text, runState.toolLog);
    const aberturas = simulacao
      ? []
      : await abrirPedidosDasFerramentas(store, {
          contexto: job.requestContext,
          runId: correlationId,
          agentId,
          duplaAprovacao: def.requiresDualApproval === true,
          executorText: safe.text,
          toolLog: runState.toolLog,
        });
    if (aberturas.length > 0) {
      await responderAberturas(effectiveOrganizationId(job.requestContext), aberturas);
      // A rotina fala no grupo ou no privado de outra pessoa: sai só o aviso genérico.
      safe.text = RESPOSTA_RETIDA;
    }
    if (!safe.text) return safe.text;
    let deliveryError: string | null = null;
    // Número que não atende a Organização não deixa conversa gravada: por ela, alguém poderia responder.
    let guardar = !simulacao;
    try {
      await entregar({ sessionId: destino.sessionId, chatId: destino.chatId, text: safe.text, correlationId, titulo: destino.titulo });
    } catch (err) {
      deliveryError = textoDoErro(err).slice(0, 300);
      if (err instanceof SessaoNaoAtendeError) guardar = false;
      throw err;
    } finally {
      if (guardar) {
        await store
          .registrarMensagemWhatsapp(orgId, {
            sessionName: destino.sessionId,
            chatId: destino.chatId,
            canal: destino.canal,
            ...(destino.titulo ? { titulo: destino.titulo } : {}),
            ...(destino.grupoId ? { grupoId: destino.grupoId } : {}),
            direcao: "outbound_rotina",
            correlationId,
            texto: safe.text,
            statusExecucao: "respondido",
            statusEntrega: deliveryError ? "falha" : "enviada",
            erroEntrega: deliveryError,
            agenteId: agentId,
          })
          .catch(() => undefined);
      }
    }
    return safe.text;
  }

  interface DestinoResolvido {
    sessionId: string;
    chatId: string;
    canal: "whatsapp_group" | "whatsapp_dm";
    grupoId: string | null;
    titulo: string | null;
  }

  /**
   * Para onde vai a mensagem da rotina (ADR-0015): `payload.destino` (grupo da área — padrão —,
   * um grupo, ou o privado de uma pessoa) ou o formato antigo `{ sessionId, chatId }`.
   */
  async function destinoDaRotina(job: CronJobContext, def: MaximaAgentDefinition): Promise<DestinoResolvido | { erro: string }> {
    const orgId = job.agendamento.organizationId;
    const payload = (job.agendamento.payload ?? {}) as Record<string, unknown>;
    const endereco = enderecoEscrito(payload);
    if (endereco) {
      const { sessionId, chatId } = endereco;
      const erro = await recusaDoEndereco(store, orgId, endereco, job.grupos);
      if (erro) return { erro };
      return { sessionId, chatId, canal: chatId.endsWith("@g.us") ? "whatsapp_group" : "whatsapp_dm", grupoId: null, titulo: null };
    }
    const destino = lerDestinoRotina(payload);
    if (!destino) return { erro: "O destino da rotina é inválido: escolha o grupo da área, um grupo ou o privado de uma pessoa." };
    if (destino.tipo === "privado") {
      const usuario = await store.getUsuario(orgId, destino.usuarioId).catch(() => null);
      if (!usuario || !usuario.ativo) return { erro: "A pessoa escolhida como destino não existe ou está desativada nesta Organização." };
      if (!usuario.telefoneWhatsapp) return { erro: `${usuario.nome} não tem WhatsApp cadastrado.` };
      const numero = await numeroDaMaxima(store);
      if (!numero) return { erro: "O Número da Máxima não está configurado." };
      return { sessionId: numero.sessionName, chatId: chatPrivado(usuario.telefoneWhatsapp), canal: "whatsapp_dm", grupoId: null, titulo: usuario.nome };
    }
    const grupos = job.grupos ?? (await store.listGruposWhatsapp(orgId).catch(() => []));
    const noGrupo = async (g: GrupoWhatsappRecord): Promise<DestinoResolvido | { erro: string }> =>
      (await store.sessaoAtendeOrganizacao(orgId, g.sessionId))
        ? { sessionId: g.sessionId, chatId: g.wahaGroupId, canal: "whatsapp_group", grupoId: g.id, titulo: g.nome }
        : { erro: recusaDoNumeroDoGrupo(g.nome) };
    if (destino.tipo === "grupo") {
      const grupo = grupos.find((g) => g.id === destino.grupoId && g.ativo && g.configuradoEm !== null);
      if (!grupo) return { erro: "O grupo escolhido como destino não existe, está pausado ou não foi configurado." };
      return noGrupo(grupo);
    }
    const area = areaDoAgente(def);
    const grupo = grupoDaArea(grupos, area);
    if (!grupo) {
      const areaNome = area ? ((await agentManager.getDefinition(orgId, area).catch(() => undefined))?.nome ?? area) : null;
      return {
        erro: areaNome
          ? `Nenhum Grupo de Área atende a área ${areaNome} nesta Organização: configure um grupo para a área ou escolha outro destino na rotina.`
          : "Nenhum grupo desta Organização atende todas as áreas: configure um grupo Geral ou escolha outro destino na rotina.",
      };
    }
    return noGrupo(grupo);
  }

  const conversa: ConversaLigada = operacao.ligarConversa({
    executor: executorDeLiberacao,
    guarda: options.guardaDeProvas ?? criarGuardaMemoria(),
    ...(options.duvidaDoModelo ? { duvidaDoModelo: options.duvidaDoModelo } : {}),
    escolhaDeFazenda: async ({ msg, pessoa }) =>
      !msg.isGroup && pessoa !== null && (await perguntaDeFazenda(pessoa.organizationId, [pessoa.organizationId, pessoa.usuarioId, msg.chatId].join(":"))) !== null,
    responderNoPrivado: ({ msg, correlationId }, textos) => responderNoPrivadoDe(msg, textos, correlationId),
  });

  const cron = new CronDispatcher({
    store,
    antesDasRotinas: conversa.antesDasRotinas,
    // Em ambiente sem estado, a Organização pode ter sido criada por outra instância.
    listOrganizationIds: async () => [...new Set([...knownOrgs, ...(await store.listAllOrganizacoes()).map((o) => o.id)])],
    execute: (job) => runScheduledJob(job),
    modoEnvio: (ag) => modoAutomatico(ag.organizationId, ag.modoEnvio),
    areaDoAgente: areaParaRotina,
    onError: (error, onde) => console.error(`[rotinas] ${JSON.stringify(onde)} ${erroSeguro(error)}`),
    ...(options.limiteCicloRotinasMs !== undefined ? { limiteCicloMs: options.limiteCicloRotinasMs } : {}),
    ...(options.limiteEnvioRotinasMs !== undefined ? { limiteEnvioMs: options.limiteEnvioRotinasMs } : {}),
    resolveDefinition: (orgId, agentId) => agentManager.getDefinition(orgId, agentId),
    now,
    tickMs: config.cronTickMs,
  });

  const runtime: MaximaRuntime = {
    config,
    mastra,
    store: storeBase,
    toolRegistry,
    operacao: { porteiro: operacao.porteiro, avisos: operacao.avisos, executor: executorDeLiberacao, credencial: credencialDoOperador },
    channel,
    driver: channelParts.driver,
    queue: channelParts.queue,
    agents,
    agentManager,
    workflows,
    canonicalSkills,
    memory,
    modelResolver,
    centralIa,
    cron,
    storageStatus,
    initStorage: async () => {
      const storage = mastra.getStorage() as { init?: () => Promise<void> } | undefined;
      try {
        await storage?.init?.();
        await hardenMastraStorageFunctions(storage, config.mastraStorageSchema);
        storageStatus.inicializado = true;
        storageStatus.erro = null;
      } catch (error) {
        storageStatus.inicializado = false;
        storageStatus.erro = textoDoErro(error).slice(0, 500);
      }
      return { ...storageStatus };
    },
    registerWhatsappSession: (sessionName, riskProfile) => {
      config.waha.sessions[sessionName] = riskProfile;
      channel.registerSession(sessionName, riskProfile);
      return channel.getRiskProfile(sessionName) === riskProfile;
    },
    unregisterWhatsappSession: (sessionName) => {
      delete config.waha.sessions[sessionName];
      channel.unregisterSession(sessionName);
      return channel.getRiskProfile(sessionName) === undefined;
    },
    registerOrganization: (id) => {
      knownOrgs.add(id);
    },
    unregisterOrganization: (id) => {
      knownOrgs.delete(id);
      agentManager.invalidate(id);
      centralIa.invalidar();
      for (const key of [...pending.keys()]) if (key.startsWith(`${id}:`)) pending.delete(key);
    },
    listOrganizationIds: () => [...knownOrgs],
    handleInboundMessage,
    processWebhook: (rawBody, auth) => channel.processWebhookRaw(rawBody, auth),
    processWebhookAsync: async (rawBody, auth) => {
      // Em servidores persistentes ou testes (in-memory), usa o fluxo padrão da fila.
      if (!isDirectQueue || !isRealGateway) {
        const result = await channel.processWebhookRaw(rawBody, auth);
        return { result };
      }

      const authObj =
        typeof auth === "string" || auth === null || auth === undefined
          ? { signature: auth ?? null }
          : auth;
      const verified = channelParts.driver.verifyWebhookSignature({
        rawBody,
        signature: authObj.signature ?? null,
        ...(authObj.headers ? { headers: authObj.headers } : {}),
        ...(authObj.algorithm ? { algorithm: authObj.algorithm } : {}),
        ...(config.whatsapp.webhookSecret ? { secret: config.whatsapp.webhookSecret } : {}),
      });
      if (!verified) {
        return { result: { outcome: "invalid_signature", reason: "webhook_signature_verification_failed" } };
      }

      let payload: unknown;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return { result: { outcome: "invalid_payload", reason: "invalid_json" } };
      }

      let event = channelParts.driver.parseWebhookEvent(payload);
      if (event.type === "ignored" && event.reason === "unknown_session" && event.sessionId) {
        const stored = await store.findSessaoWahaByName(event.sessionId).catch(() => null);
        if (stored) {
          runtime.registerWhatsappSession(stored.sessionName, stored.riskProfile);
          if (stored.lid) channelParts.driver.setBotIdentities?.(stored.sessionName, [stored.lid]);
          event = channelParts.driver.parseWebhookEvent(payload);
        }
      }

      if (event.type === "ignored") {
        return { result: { outcome: "ignored", reason: event.reason } };
      }

      if (event.type !== "message") {
        const result = await channel.processWebhookPayload(payload);
        return { result };
      }

      const msg = event.message;
      const correlationId = randomUUID();
      const configuredRisk = channel.getRiskProfile(msg.sessionId);
      if (!configuredRisk) {
        return { result: { outcome: "ignored", reason: "unknown_session" } };
      }
      const normalized: InboundChannelMessage =
        msg.riskProfile === configuredRisk ? msg : { ...msg, riskProfile: configuredRisk };

      // Grupo: chama o Max (menção, "Max, …", resposta a ele, inclusive pela citação) ou é conversa.
      let alvo = normalized;
      let chamouOMax = true;
      if (normalized.isGroup) {
        const trigger = await channel.resolveGroupTrigger(normalized);
        alvo = trigger.message;
        chamouOMax = trigger.triggered;
      }
      const sessao = await store.findSessaoWahaByName(alvo.sessionId).catch(() => null);
      const reivindicar = () =>
        sessao ? store.tryClaimInboundMessage(sessao.organizationId, alvo.sessionId, alvo.messageId).catch(() => true) : Promise.resolve(true);

      if (!chamouOMax) {
        // Conversa do grupo sem chamar o Max: vira contexto, sem LLM (ADR-0015). Só em grupo
        // configurado, e uma vez só mesmo com o webhook repetido.
        const backgroundWork = (async () => {
          if (!(await grupoAtendido(store, alvo.chatId))) return;
          if (!(await reivindicar()) || (await liberacaoNoGrupo(alvo, correlationId))) return;
          await registrarContextoGrupo({ store }, alvo);
        })().catch((error) => {
          console.warn(
            `[whatsapp] falha ao guardar contexto do grupo ${mascararContato(alvo.chatId)} [correlationId=${correlationId}]:`,
            textoDoErro(error),
          );
        });
        return { result: { outcome: "ignored", reason: "group_chatter_ignored", message: alvo }, backgroundWork };
      }

      // Deduplicação atômica no Postgres (evita resposta dupla em retries do webhook).
      if (!(await reivindicar())) {
        return { result: { outcome: "ignored", reason: "duplicate_message", message: alvo } };
      }

      const backgroundWork = atenderMensagem(alvo, correlationId)
        .then(() => undefined)
        .catch((error) => {
          console.error(
            `[whatsapp] falha ao processar mensagem ${mascararIdDeMensagem(alvo.messageId)} na sessão ${mascararTexto(alvo.sessionId)} [correlationId=${correlationId}]:`,
            textoDoErro(error),
          );
        });

      return {
        result: { outcome: "queued", message: alvo, jobId: alvo.messageId },
        backgroundWork,
      };
    },
    simulateChat,
    simulateChatStream,
    runCriticalWorkflow,
    resumeCriticalWorkflow,
    proposeAgent,
    activateAgent,
    runScheduledJob,
    areaParaRotina,
    start: async () => {
      await channel.start();
      if (config.cronTickMs > 0) cron.start();
    },
    stop: async () => {
      cron.stop();
      await channel.stop();
      await toolRegistry.dispose();
      const closable = store as { close?: () => Promise<void> };
      if (typeof closable.close === "function") await closable.close();
      const storage = mastraStorage as unknown as { close?: () => Promise<void> };
      if (config.databaseUrl && typeof storage.close === "function") await storage.close().catch(() => undefined);
    },
  };
  runtimeRef = runtime;
  return runtime;
}
