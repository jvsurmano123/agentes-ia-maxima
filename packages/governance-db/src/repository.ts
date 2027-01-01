/**
 * Repositório de governança: interface `GovernanceStore` + duas implementações com
 * a MESMA semântica de isolamento multi-tenant:
 *
 * - `PostgresGovernanceStore`: Drizzle + transação por operação com
 *   `SET LOCAL ROLE maxima_app` (sem BYPASSRLS) e
 *   `set_config('app.current_organization_id', $1, true)` (equivalente parametrizado de
 *   `SET LOCAL app.current_organization_id`), de modo que o RLS do Postgres é a última
 *   barreira mesmo se um filtro `organization_id` for esquecido no código.
 * - `InMemoryGovernanceStore`: dados particionados fisicamente por Organização
 *   (um "bucket" por tenant), com os mesmos índices únicos globais e as mesmas
 *   exceções de lookup de identidade que as políticas RLS permitem.
 *
 * Regras de negócio (resolução de identidade, nível efetivo, decisão de Tela Vermelha,
 * ativação de sandbox) são implementadas UMA vez e compartilhadas pelos dois stores.
 */
import { criarAcoesMemoria, criarAcoesPostgres, type AcoesStore } from "./acoes/index.js";
import {
  EVENTOS_DE_RETIRADA,
  ehNivel4Pleno,
  ehPrimeiroNivel4,
  ehResponsavel,
  erroDecisaoDePedido,
  erroLoginJaVinculado,
  erroNivel4,
  erroReativarNivel4,
  erroTelefoneEmUso,
  erroTrocaDeLogin,
  erroTrocaDeNumero,
  identidadeLiberada,
  mudaIdentidade,
  viraNivel4,
} from "./cadastro.js";
import { donosDoTelefone } from "./liberacao/postgres.js";
import { telefoneCanonico } from "./liberacao/regras.js";
import { preservarChavesReservadas, type ContextoMemoria, type ContextoPostgres, type GovernanceDb, type GovernanceTx } from "./contexto.js";
import { criarEnviosMemoria, criarEnviosPostgres, type EnviosStore } from "./envios/index.js";
import { criarLiberacaoMemoria, criarLiberacaoPostgres, type LiberacaoStore, type RefPessoa } from "./liberacao/index.js";
import { mudancasCadastro } from "./liberacao/schema.js";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, asc, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgTable } from "drizzle-orm/pg-core";
import pg from "pg";
import {
  AgentDefinitionSchema,
  AgentIdSlugSchema,
  AgentOriginSchema,
  AgentTrainingConfigSchema,
  AjusteInvalidoError,
  CANONICAL_AGENT_IDS,
  ConcessaoFerramentaSchema,
  EscopoRegistroSchema,
  KitItemSchema,
  KitStatusSchema,
  LLM_PROVIDERS,
  PedidoAgenteStatusSchema,
  PedidoAvisoStatusSchema,
  RequestContextDataSchema,
  SkillPopFrontmatterSchema,
  camposDoAjuste,
  ehOrigemDeAjuste,
  emptyTrainingConfig,
  isCanonicalAgentId,
  isCrossModelIndependent,
  isStructuralAgentId,
  secoesDoAjuste,
  mascararContato,
  transicaoPedidoPermitida,
  treinamentoLegadoVazio,
  validarAjusteDefinicao,
  validarAjusteTreinamento,
  type AgentDefinition,
  type AgentOrigin,
  type AgentTrainingConfig,
  type CarteiraEntry,
  type EscopoRegistro,
  type KitItem,
  type NivelPermissao,
  type PapelAtribuicao,
  type PlaygroundEventoGravado,
  type PlaygroundTurnoSalvo,
  type TelaVermelhaStatus,
} from "@maxima/shared-types";
import {
  GovernanceError,
  aplicarDecisaoTelaVermelha,
  assertCronExpr,
  assertNivel,
  assertSlug,
  assertTexto,
  assertTimezone,
  assertUuid,
  assertWahaGroupId,
  gerarVariantesTelefoneBr,
  isUuid,
  maxNivelDosPapeis,
  nivelMaximoDosPapeis,
  normalizarTelefone,
  type EscopoNivel,
  prepararNovaTelaVermelha,
  secretAad,
  uniao,
} from "./rules.js";
import {
  agendamentosOrg,
  agentesDinamicos,
  auditLogs,
  carteiras,
  concessoesFerramenta,
  governanceSchema,
  gruposWhatsapp,
  organizacoes,
  papeis,
  playgroundConversas,
  playgroundTurnos,
  iaFuncoes,
  provedoresLlm,
  sessoesWaha,
  skillsDinamicas,
  solicitacoesAgente,
  telasVermelhas,
  unidades,
  usuarioPapeis,
  usuarios,
  whatsappConversas,
  whatsappInboundDedup,
  whatsappKits,
  whatsappMensagens,
  whatsappParticipantes,
  execucoesRotina,
  type AgendamentoOrgRow,
  type ExecucaoRotinaRow,
  type AgenteDinamicoRow,
  type AuditLogRow,
  type CarteiraRow,
  type ConcessaoFerramentaRow,
  type GrupoWhatsappRow,
  type IaFuncaoRow,
  type OrganizacaoRow,
  type PapelRow,
  type PlaygroundConversaRow,
  type PlaygroundTurnoRow,
  type ProvedorLlmRow,
  type SessaoWahaRow,
  type SkillDinamicaRow,
  type SolicitacaoAgenteRow,
  type TelaVermelhaRow,
  type UnidadeRow,
  type UsuarioRow,
  type WhatsappConversaRow,
  type WhatsappKitRow,
  type WhatsappMensagemRow,
  type WhatsappParticipanteRow,
} from "./schema.js";
import {
  RESERVA_ROTINA_MS,
  auditDaExecucao,
  auditDaPerda,
  cliquePulaOcorrencia,
  destinoDependeDaArea,
  ehCobrancaDePlanos,
  envioAindaVale,
  liberacaoVigente,
  motivoParaNaoReservar,
  problemaDoDestino,
  rotinaValeDepoisDe,
  sessaoDoDestino,
  versaoDaExecucao,
  versaoDaRotina,
  type EstadoDestinoRotina,
  type OcorrenciasPerdidas,
} from "./rotinas.js";
import type {
  AbrirTelaVermelhaInput,
  AgendamentoOrgRecord,
  AlterarModoEnvioOpcoes,
  ExecucaoRotinaRecord,
  ReservaExecucaoRotina,
  ReservarExecucaoInput,
  StatusExecucaoRotina,
  AgenteDinamicoRecord,
  AppendAuditLogInput,
  AprovadorRef,
  AtendimentoWhatsappRecord,
  AtualizarStatusSessaoExtra,
  AuditLogRecord,
  CarteiraRecord,
  CarteiraDetalhadaRecord,
  AtorAlteracao,
  CreateConexaoIaInput,
  IaFuncaoId,
  IaFuncaoRecord,
  LlmProviderId,
  ModeloRefRecord,
  ModoEnvioRotina,
  ProvedorLlmRecord,
  ResultadoTesteConexaoInput,
  UpdateConexaoIaPatch,
  UpsertIaFuncaoInput,
  UpdateAgendamentoPatch,
  UpdateConcessaoPatch,
  UpdateUsuarioPatch,
  UpdateOrganizacaoPatch,
  UpdateUnidadePatch,
  UpdatePapelPatch,
  UpdateGrupoWhatsappPatch,
  UpdateSessaoWahaPatch,
  DeleteOrganizacaoResult,
  ConcessaoFerramentaRecord,
  CreateAgendamentoInput,
  CreateAgenteDinamicoInput,
  AgentesEfetivosStore,
  AtualizarPedidoAgentePatch,
  CloneAgenteInput,
  CriarPedidoAgenteInput,
  DefinicaoRegistro,
  DeleteAgenteOptions,
  DeleteAgenteResult,
  EscopoOpcao,
  IdentidadeAgente,
  ListPedidosAgenteFiltro,
  PedidoAgenteRecord,
  RestaurarAgenteResult,
  UpdateAgentePatch,
  UpdateSkillDinamicaInput,
  UpsertAgenteInput,
  CreateCarteiraInput,
  CreateConcessaoInput,
  CreateOrganizacaoInput,
  CreatePapelInput,
  CreateSkillDinamicaInput,
  CreateUnidadeInput,
  CreateUsuarioInput,
  DecidirTelaVermelhaInput,
  GrupoWhatsappRecord,
  IdentityDenialCode,
  ListAuditLogsFiltro,
  ListConcessoesFiltro,
  ListWhatsappConversasFiltro,
  ListWhatsappConversasResult,
  OrganizacaoRecord,
  PapelRecord,
  PlaygroundConversaDetalheRecord,
  PlaygroundConversaRecord,
  RegistrarGrupoWhatsappInput,
  RegistrarMensagemWhatsappInput,
  RegistrarTurnoPlaygroundInput,
  RegistrarSessaoWahaInput,
  ResolveRequestContextInput,
  ResolveRequestContextResult,
  SessaoWahaRecord,
  SessaoWahaStatus,
  SkillDinamicaRecord,
  StatusDinamico,
  TelaVermelhaRecord,
  UnidadeRecord,
  UpdateWhatsappConversaPatch,
  UsuarioPapelRecord,
  UsuarioRecord,
  WhatsappConversaDetalheRecord,
  WhatsappConversaRecord,
  WhatsappMensagemRecord,
  AcaoParticipantesWhatsapp,
  AtividadeGrupoWhatsapp,
  AtualizarKitWhatsappPatch,
  CriarKitWhatsappInput,
  KitWhatsappRecord,
  PapelParticipanteWhatsapp,
  ParticipanteWhatsappInput,
  ParticipanteWhatsappRecord,
} from "./types.js";
import { PREFIXO_CORRELACAO_APRESENTACAO } from "./types.js";
import { decryptSecret, encryptSecret, parseVaultKey, type VaultKeyInput } from "./vault.js";

// ===========================================================================
// Interface
// ===========================================================================
export interface GovernanceStore {
  readonly kind: "postgres" | "in-memory";

  /** Porta única de saída e preferências de envio (ADR-0020). */
  readonly envios: EnviosStore;
  /** Pedidos de liberação (ADR-0019). */
  readonly liberacao: LiberacaoStore;
  /** Ações combinadas, provas, pedidos ao gestor e cobranças. */
  readonly acoes: AcoesStore;

  // Organizações e estrutura
  createOrganizacao(input: CreateOrganizacaoInput): Promise<OrganizacaoRecord>;
  getOrganizacao(organizationId: string): Promise<OrganizacaoRecord | null>;
  createUnidade(organizationId: string, input: CreateUnidadeInput): Promise<UnidadeRecord>;
  listUnidades(organizationId: string): Promise<UnidadeRecord[]>;

  // Usuários e RBAC
  createUsuario(organizationId: string, input: CreateUsuarioInput): Promise<UsuarioRecord>;
  getUsuario(organizationId: string, usuarioId: string): Promise<UsuarioRecord | null>;
  listUsuarios(organizationId: string): Promise<UsuarioRecord[]>;
  /** Lookup cross-tenant EXATO por telefone (exceção controlada do RLS para identificar quem escreveu). */
  findUsuarioByTelefone(telefone: string): Promise<UsuarioRecord | null>;
  createPapel(organizationId: string, input: CreatePapelInput): Promise<PapelRecord>;
  atribuirPapel(organizationId: string, usuarioId: string, papelId: string): Promise<UsuarioPapelRecord>;
  listPapeisDoUsuario(organizationId: string, usuarioId: string): Promise<PapelRecord[]>;

  // Carteiras (organizationId = Organização interna)
  createCarteira(organizationId: string, input: CreateCarteiraInput): Promise<CarteiraRecord>;
  listCarteiraDoUsuario(organizationId: string, usuarioId: string): Promise<CarteiraEntry[]>;

  // WAHA / WhatsApp
  registrarSessaoWaha(organizationId: string, input: RegistrarSessaoWahaInput): Promise<SessaoWahaRecord>;
  findSessaoWahaByName(sessionName: string): Promise<SessaoWahaRecord | null>;
  /**
   * A sessão pode falar em nome desta Organização? Só a dela ou um número da Organização interna (o
   * Número da Máxima atende todas). Sessão não registrada = `false`.
   */
  sessaoAtendeOrganizacao(organizationId: string, sessionName: string): Promise<boolean>;
  atualizarStatusSessaoWaha(
    sessionName: string,
    status: SessaoWahaStatus,
    em?: Date,
    extra?: AtualizarStatusSessaoExtra,
  ): Promise<SessaoWahaRecord | null>;
  /**
   * Deduplicação atômica de webhooks inbound (serverless/retries).
   * Retorna `true` na primeira vez que `(sessionName, messageId)` é visto; `false` se duplicado.
   */
  tryClaimInboundMessage(organizationId: string, sessionName: string, messageId: string): Promise<boolean>;
  registrarGrupoWhatsapp(organizationId: string, input: RegistrarGrupoWhatsappInput): Promise<GrupoWhatsappRecord>;
  findGrupoByWahaGroupId(wahaGroupId: string): Promise<GrupoWhatsappRecord | null>;
  listGruposWhatsapp(organizationId: string): Promise<GrupoWhatsappRecord[]>;

  // Grupos de Área (migration 0011, ADR-0015)
  /** Grupos de todas as Organizações atendidos pela sessão (lookup pelo nome da sessão). */
  listGruposDaSessaoWhatsapp(sessionName: string): Promise<GrupoWhatsappRecord[]>;
  /** Guarda o LID aprendido do número da sessão (`null` apaga). Sessão inexistente => `null`. */
  definirLidSessaoWaha(sessionName: string, lid: string | null): Promise<SessaoWahaRecord | null>;
  /** Mensagem da conversa `(sessionName, chatId)` pelo id do provedor (ex.: a citada numa resposta). */
  findMensagemWhatsappPorProviderId(
    organizationId: string,
    sessionName: string,
    chatId: string,
    providerMessageId: string,
  ): Promise<WhatsappMensagemRecord | null>;
  /** Mensagem recebida na conversa `(sessionName, chatId)` no atendimento `correlationId`. */
  findMensagemWhatsappPorCorrelationId(
    organizationId: string,
    sessionName: string,
    chatId: string,
    correlationId: string,
  ): Promise<WhatsappMensagemRecord | null>;
  /**
   * Grava a transcrição de um áudio já salvo (o Max ouve o áudio do grupo só quando é chamado).
   * Mensagem de outra Organização ou inexistente => `null`.
   */
  definirTranscricaoMensagemWhatsapp(
    organizationId: string,
    mensagemId: string,
    textoTranscrito: string,
  ): Promise<WhatsappMensagemRecord | null>;
  /**
   * Grava, na mensagem recebida do atendimento, o que os agentes já fizeram (`[]` apaga). É o que deixa o
   * Escritório 3D acompanhar ao vivo; a resposta do Max guarda a lista definitiva. Devolve se achou a mensagem.
   */
  definirAndamentoWhatsapp(
    organizationId: string,
    correlationId: string,
    eventos: readonly PlaygroundEventoGravado[],
  ): Promise<boolean>;
  /**
   * Atendimentos respondidos desde `desde` e os que ainda estão em andamento, do mais antigo ao mais novo.
   * Mensagem de grupo que não chamou o Max não entra.
   */
  listAtendimentosWhatsapp(
    organizationId: string,
    filtro: { desde: string; limit?: number },
  ): Promise<AtendimentoWhatsappRecord[]>;
  /** Execuções de rotina reservadas desde `desde`, da mais antiga à mais nova. */
  listExecucoesRotina(organizationId: string, filtro: { desde: string; limit?: number }): Promise<ExecucaoRotinaRecord[]>;
  /** Troca a lista de participantes do grupo pela lida do WhatsApp e marca a hora da leitura. */
  substituirParticipantesGrupo(
    organizationId: string,
    grupoId: string,
    participantes: readonly ParticipanteWhatsappInput[],
  ): Promise<ParticipanteWhatsappRecord[]>;
  /** Aplica um evento de participantes (entrou, saiu, virou ou deixou de ser administrador). */
  aplicarParticipantesGrupo(
    organizationId: string,
    grupoId: string,
    acao: AcaoParticipantesWhatsapp,
    participantes: readonly ParticipanteWhatsappInput[],
  ): Promise<void>;
  listParticipantesGrupo(organizationId: string, grupoId: string): Promise<ParticipanteWhatsappRecord[]>;
  /** Em quais grupos da Organização o telefone (dígitos E.164) está. */
  listParticipacoesPorTelefone(organizationId: string, telefone: string): Promise<ParticipanteWhatsappRecord[]>;
  /** Últimas mensagens da conversa (ordem cronológica), opcionalmente só as enviadas desde `desde`. */
  listMensagensRecentesWhatsapp(
    organizationId: string,
    sessionName: string,
    chatId: string,
    opcoes?: { limit?: number; desde?: string },
  ): Promise<WhatsappMensagemRecord[]>;
  /** Última mensagem e respostas do Max desde `desde`, por conversa de grupo. */
  listAtividadeGruposWhatsapp(organizationId: string, desde: string): Promise<AtividadeGrupoWhatsapp[]>;
  criarKitWhatsapp(organizationId: string, input: CriarKitWhatsappInput): Promise<KitWhatsappRecord>;
  getKitWhatsapp(organizationId: string, kitId: string): Promise<KitWhatsappRecord | null>;
  listKitsWhatsapp(organizationId: string, limit?: number): Promise<KitWhatsappRecord[]>;
  /**
   * Reserva o kit para processamento até `ate` (ISO). Devolve `null` se ele já terminou ou se
   * outra execução o reservou e a reserva ainda vale.
   */
  reivindicarKitWhatsapp(organizationId: string, kitId: string, ate: string): Promise<KitWhatsappRecord | null>;
  atualizarKitWhatsapp(organizationId: string, kitId: string, patch: AtualizarKitWhatsappPatch): Promise<KitWhatsappRecord>;

  // Identidade
  resolveRequestContext(input: ResolveRequestContextInput): Promise<ResolveRequestContextResult>;
  /** Nível efetivo de uma pessoa na Organização alvo (papéis próprios com recorte de escopo ou Carteira). null = sem vínculo. */
  resolverNivelEfetivo(aprovador: AprovadorRef, targetOrganizationId: string, escopo?: EscopoNivel): Promise<NivelPermissao | null>;

  // Concessões de Ferramenta + cofre
  createConcessao(organizationId: string, input: CreateConcessaoInput): Promise<ConcessaoFerramentaRecord>;
  listConcessoes(organizationId: string, filtro?: ListConcessoesFiltro): Promise<ConcessaoFerramentaRecord[]>;
  getConcessaoSecret(organizationId: string, concessaoId: string): Promise<string | null>;
  rotacionarSegredoConcessao(organizationId: string, concessaoId: string, secret: string): Promise<void>;

  // Agentes e Skills dinâmicos (arquiteto-agentes). Sem `escopo`, valem os registros da própria Organização.
  createAgenteDinamico(organizationId: string, input: CreateAgenteDinamicoInput): Promise<AgenteDinamicoRecord>;
  listAgentesDinamicos(
    organizationId: string,
    filtro?: { status?: StatusDinamico; escopo?: EscopoRegistro },
  ): Promise<AgenteDinamicoRecord[]>;
  definirStatusAgenteDinamico(
    organizationId: string,
    agentId: string,
    status: StatusDinamico,
    aprovador?: AprovadorRef,
    opts?: EscopoOpcao,
  ): Promise<AgenteDinamicoRecord>;
  createSkillDinamica(organizationId: string, input: CreateSkillDinamicaInput): Promise<SkillDinamicaRecord>;
  listSkillsDinamicas(
    organizationId: string,
    filtro?: { agentId?: string; status?: StatusDinamico; escopo?: EscopoRegistro },
  ): Promise<SkillDinamicaRecord[]>;
  definirStatusSkillDinamica(
    organizationId: string,
    skillId: string,
    status: StatusDinamico,
    aprovador?: AprovadorRef,
  ): Promise<SkillDinamicaRecord>;

  // Agent Studio — CRUD em tempo real (migrations 0002 e 0008). Cada (Organização, escopo) é uma camada.
  /** Cria ou substitui o registro (reativa um tombstone). Bloqueia `custom` com id canônico e tier 0. */
  upsertAgente(organizationId: string, input: UpsertAgenteInput): Promise<AgenteDinamicoRecord>;
  /** Registro vigente (sem tombstone, salvo `incluirExcluidos`). */
  getAgente(
    organizationId: string,
    agentId: string,
    opts?: { incluirExcluidos?: boolean; escopo?: EscopoRegistro },
  ): Promise<AgenteDinamicoRecord | null>;
  /** Aplica patch em registro existente (NAO_ENCONTRADO se não houver). Valida independência cross-model. */
  updateAgente(organizationId: string, agentId: string, patch: UpdateAgentePatch): Promise<AgenteDinamicoRecord>;
  /** Clona para um novo id (`origin: custom`, padrão `sandbox`). */
  cloneAgente(organizationId: string, input: CloneAgenteInput): Promise<AgenteDinamicoRecord>;
  /**
   * Nível 0 (`orquestrador`, `auditor-cross-model`, `arquiteto-agentes`) => `AGENTE_ESTRUTURAL_PROTEGIDO`.
   * Agente herdado (canônico ou do Modelo) => tombstone (`deleted_at`). Custom/arquiteto => hard delete.
   */
  deleteAgente(organizationId: string, agentId: string, opts?: DeleteAgenteOptions): Promise<DeleteAgenteResult>;
  /** Desfaz o tombstone desta camada: o ajuste volta a valer (status herdado) ou o registro some. */
  restaurarAgente(
    organizationId: string,
    agentId: string,
    opts?: { escopo?: EscopoRegistro; atorUserId?: string | null },
  ): Promise<RestaurarAgenteResult>;
  /**
   * Apaga o AJUSTE vigente desta camada (`canonical_override`/`modelo_override`): o agente volta a
   * herdar tudo. Sem ajuste vigente => `removido: false` (tombstones e agentes criados aqui não são tocados).
   */
  apagarAjusteAgente(
    organizationId: string,
    agentId: string,
    opts?: { escopo?: EscopoRegistro; atorUserId?: string | null },
  ): Promise<{ agentId: string; removido: boolean }>;
  listAgentesEfetivos(organizationId: string, opts?: EscopoOpcao): Promise<AgentesEfetivosStore>;
  /** Gera NOVA versão (snapshot imutável) a partir da vigente. NAO_ENCONTRADO se o POP não existir na camada. */
  updateSkillDinamica(organizationId: string, skillName: string, input: UpdateSkillDinamicaInput): Promise<SkillDinamicaRecord>;
  /** Soft-delete de todas as versões do POP na camada. */
  deleteSkillDinamica(
    organizationId: string,
    skillName: string,
    opts?: { atorUserId?: string | null; escopo?: EscopoRegistro },
  ): Promise<{ skillName: string; versoesAfetadas: number }>;
  /** Histórico completo (inclusive excluídas), versão mais recente primeiro. */
  listSkillVersions(organizationId: string, skillName: string, opts?: EscopoOpcao): Promise<SkillDinamicaRecord[]>;

  // Pedidos de Agente das fazendas (migration 0008 — tabela `solicitacoes_agente`)
  /** Só em Organização `cliente`. */
  criarPedidoAgente(organizationId: string, input: CriarPedidoAgenteInput): Promise<PedidoAgenteRecord>;
  /** Mais recentes primeiro. */
  listPedidosAgente(organizationId: string, filtro?: ListPedidosAgenteFiltro): Promise<PedidoAgenteRecord[]>;
  getPedidoAgente(organizationId: string, pedidoId: string): Promise<PedidoAgenteRecord | null>;
  /** Novo → Em análise → Atendido | Recusado (recusa exige motivo); também registra o aviso ao solicitante. */
  atualizarPedidoAgente(
    organizationId: string,
    pedidoId: string,
    patch: AtualizarPedidoAgentePatch,
  ): Promise<PedidoAgenteRecord>;

  // Telas Vermelhas & Aprovações Humanas
  abrirTelaVermelha(organizationId: string, input: AbrirTelaVermelhaInput): Promise<TelaVermelhaRecord>;
  getTelaVermelha(organizationId: string, telaId: string): Promise<TelaVermelhaRecord | null>;
  listTelasVermelhas(organizationId: string, filtro?: { status?: TelaVermelhaStatus }): Promise<TelaVermelhaRecord[]>;
  decidirTelaVermelha(organizationId: string, input: DecidirTelaVermelhaInput): Promise<TelaVermelhaRecord>;

  // Agendamentos
  createAgendamento(organizationId: string, input: CreateAgendamentoInput): Promise<AgendamentoOrgRecord>;
  listAgendamentos(organizationId: string, filtro?: { somenteAtivos?: boolean }): Promise<AgendamentoOrgRecord[]>;
  /** Avança a última execução para `em`; horário anterior ao já gravado não altera nada. */
  registrarExecucaoAgendamento(organizationId: string, agendamentoId: string, em?: Date): Promise<void>;
  /**
   * Reivindica o minuto de `at` de forma atômica: `true` para uma única chamada por minuto, mesmo entre
   * instâncias. `false` = minuto já reivindicado (ou mais novo), agendamento pausado, fora do modo `real` ou
   * inexistente na Organização. O modo é relido aqui: vale o gravado agora, não o da listagem.
   */
  reivindicarExecucaoAgendamento(organizationId: string, agendamentoId: string, at: Date): Promise<boolean>;
  /**
   * Reserva uma execução (ADR-0024 §3): no máximo uma em curso por rotina e uma por ocorrência, com a
   * versão liberada conferida na mesma transação. Rotina que mudou desde a liberação volta a `bloqueada`.
   */
  reservarExecucaoRotina(organizationId: string, agendamentoId: string, input: ReservarExecucaoInput): Promise<ReservaExecucaoRotina>;
  /** Confere de novo, logo antes de cada envio, e renova a reserva. `false` = não envie. */
  autorizarEnvioRotina(organizationId: string, execucaoId: string, agora: Date): Promise<boolean>;
  /** `false` = a execução já não estava em curso (vencida ou encerrada por outro processo). */
  finalizarExecucaoRotina(
    organizationId: string,
    execucaoId: string,
    status: Exclude<StatusExecucaoRotina, "reservada" | "interrompida">,
    agora: Date,
  ): Promise<boolean>;
  /** Reservas vencidas (processo caiu) viram `interrompida`, com `rotina.interrompida`. Devolve quantas. */
  interromperExecucoesVencidas(organizationId: string, agora: Date): Promise<number>;
  /** Escreve e apaga uma linha na mesma transação: uso mínimo para o plano gratuito do Supabase não pausar o banco. Nada fica gravado. */
  pingBanco(organizationId: string): Promise<void>;
  /** Marca ocorrências que não vão mais sair e grava um único `rotina.perdida`. `false` = já tratadas. */
  registrarOcorrenciasPerdidas(organizationId: string, agendamentoId: string, perdidas: OcorrenciasPerdidas): Promise<boolean>;

  // Audit log (append-only)
  appendAuditLog(organizationId: string, input: AppendAuditLogInput): Promise<AuditLogRecord>;
  listAuditLogs(organizationId: string, filtro?: ListAuditLogsFiltro): Promise<AuditLogRecord[]>;

  // -------------------------------------------------------------------------
  // Migration 0003 — produto completo
  // -------------------------------------------------------------------------
  /** Lista TODAS as Organizações (bootstrap do servidor / Admin). Postgres: GUC controlado `app.admin_list_orgs = 'on'`. */
  listAllOrganizacoes(): Promise<OrganizacaoRecord[]>;
  /** Lookup cross-tenant EXATO por `auth_user_id` (Supabase Auth). Postgres: GUC `app.lookup_auth_user_id`. */
  findUsuarioByAuthUserId(authUserId: string): Promise<UsuarioRecord | null>;
  /** `primeiroAcesso`: vínculo feito pelo próprio login, com e-mail confirmado. Nunca substitui um login existente. */
  updateUsuario(organizationId: string, usuarioId: string, patch: UpdateUsuarioPatch, opcoes?: { primeiroAcesso?: boolean }): Promise<UsuarioRecord>;
  listPapeis(organizationId: string): Promise<PapelRecord[]>;
  revogarPapel(organizationId: string, usuarioId: string, papelId: string): Promise<void>;
  deleteCarteira(organizationId: string, carteiraId: string): Promise<void>;
  /** Carteiras da Organização interna com nomes do usuário e da Organização alvo. */
  listCarteirasDaOrg(organizationId: string): Promise<CarteiraDetalhadaRecord[]>;
  deleteGrupoWhatsapp(organizationId: string, grupoId: string): Promise<void>;
  listSessoesWaha(organizationId: string): Promise<SessaoWahaRecord[]>;
  updateConcessao(organizationId: string, concessaoId: string, patch: UpdateConcessaoPatch): Promise<ConcessaoFerramentaRecord>;
  deleteConcessao(organizationId: string, concessaoId: string): Promise<void>;
  /** Mudar agente, POP, horário, fuso ou payload (que inclui o destinatário) devolve a rotina a `bloqueada`. */
  updateAgendamento(
    organizationId: string,
    agendamentoId: string,
    patch: UpdateAgendamentoPatch,
    autorId?: string | null,
  ): Promise<AgendamentoOrgRecord>;
  /** Único caminho que muda o modo de envio; grava autor (`null` = operador dev, sem login), horário e auditoria. */
  alterarModoEnvioAgendamento(
    organizationId: string,
    agendamentoId: string,
    modo: ModoEnvioRotina,
    autorId: string | null,
    opcoes?: AlterarModoEnvioOpcoes,
  ): Promise<AgendamentoOrgRecord>;
  deleteAgendamento(organizationId: string, agendamentoId: string): Promise<void>;
  getAgendamento(organizationId: string, agendamentoId: string): Promise<AgendamentoOrgRecord | null>;
  // Conexões e Funções de IA (migrations 0003 e 0010, ADR-0014) -------------
  /** Conexões de IA da Organização. Nunca retorna a chave — apenas `hasKey` + `keyHint` mascarado. */
  listProvedoresLlm(organizationId: string): Promise<ProvedorLlmRecord[]>;
  /** Nome único na Organização; `openai_compativel` exige endpoint. Audita sem a chave. */
  createConexaoIa(organizationId: string, input: CreateConexaoIaInput, ator?: AtorAlteracao): Promise<ProvedorLlmRecord>;
  /** O tipo não muda. `apiKey` presente troca a chave. Audita antes/depois (sem a chave). */
  updateConexaoIa(
    organizationId: string,
    conexaoId: string,
    patch: UpdateConexaoIaPatch,
    ator?: AtorAlteracao,
  ): Promise<ProvedorLlmRecord>;
  /** Recusa (CONFLITO) enquanto alguma Função de IA usar a conexão. */
  deleteConexaoIa(organizationId: string, conexaoId: string, ator?: AtorAlteracao): Promise<void>;
  /**
   * Chave decifrada da conexão (uso EXCLUSIVO server-side). `null` se a conexão não existe.
   * Conexão desativada também é devolvida (`ativo: false`): quem chama decide e alerta.
   * Lança se o envelope não decifra (chave-mestra trocada).
   */
  getConexaoIaSecret(
    organizationId: string,
    conexaoId: string,
  ): Promise<{ provider: LlmProviderId; nome: string; apiKey: string; baseUrl: string | null; ativo: boolean } | null>;
  /** Chave da conexão ATIVA mais antiga do tipo (modelos `tipo/modelo` sem conexão escolhida). */
  getProvedorLlmSecret(organizationId: string, provider: LlmProviderId): Promise<{ apiKey: string; baseUrl: string | null } | null>;
  /** Grava o último teste (status, mensagem e, quando listados, os modelos). */
  registrarTesteConexaoIa(organizationId: string, conexaoId: string, resultado: ResultadoTesteConexaoInput): Promise<ProvedorLlmRecord>;
  listIaFuncoes(organizationId: string): Promise<IaFuncaoRecord[]>;
  /** Principal e reserva precisam ser conexões ATIVAS da mesma Organização. Audita antes/depois. */
  upsertIaFuncao(
    organizationId: string,
    funcao: IaFuncaoId,
    input: UpsertIaFuncaoInput,
    ator?: AtorAlteracao,
  ): Promise<IaFuncaoRecord>;

  // -------------------------------------------------------------------------
  // Migration 0004 — CRUD completo (edição/exclusão de estrutura e canal)
  // -------------------------------------------------------------------------
  /**
   * Edita `nome`, `ativa` e `parametrosMetodologia` (slug/tipo imutáveis).
   * Desativar a Organização `interna` => `ORGANIZACAO_INTERNA_PROTEGIDA`.
   */
  updateOrganizacao(organizationId: string, patch: UpdateOrganizacaoPatch): Promise<OrganizacaoRecord>;
  /**
   * Hard delete de Organização `cliente` com cascata (unidades, papéis, concessões, provedores,
   * Exclui permanentemente uma Organização `cliente` com cascata de todos os registros
   * operacionais (unidades, usuários, papéis, carteiras que apontam para ela, grupos WhatsApp,
   * sessões WAHA, concessões, provedores LLM, agendamentos, Telas Vermelhas e agentes/skills
   * dinâmicos). O histórico de auditoria (`audit_logs`) permanece preservado e imutável.
   * - `interna` => `ORGANIZACAO_INTERNA_PROTEGIDA` (também barrado pela policy RLS de DELETE).
   */
  deleteOrganizacao(organizationId: string): Promise<DeleteOrganizacaoResult>;
  updateUnidade(organizationId: string, unidadeId: string, patch: UpdateUnidadePatch): Promise<UnidadeRecord>;
  /** Referenciada por grupos WhatsApp ou por escopo de Papel (`unidadeIds`) => `CONFLITO`. */
  deleteUnidade(organizationId: string, unidadeId: string): Promise<void>;
  /** Remove o usuário com cascata de `usuario_papeis` e `carteiras` dele. */
  deleteUsuario(organizationId: string, usuarioId: string): Promise<void>;
  updatePapel(organizationId: string, papelId: string, patch: UpdatePapelPatch): Promise<PapelRecord>;
  /** Remove o Papel com cascata de `usuario_papeis`. */
  deletePapel(organizationId: string, papelId: string): Promise<void>;
  updateCarteira(organizationId: string, carteiraId: string, nivelPermissao: NivelPermissao): Promise<CarteiraRecord>;
  updateGrupoWhatsapp(organizationId: string, grupoId: string, patch: UpdateGrupoWhatsappPatch): Promise<GrupoWhatsappRecord>;
  /** Edita `riskProfile`/`status` da sessão `sessionName` DESTA Organização (outra Organização => NAO_ENCONTRADO). */
  updateSessaoWaha(organizationId: string, sessionName: string, patch: UpdateSessaoWahaPatch): Promise<SessaoWahaRecord>;
  /** Sessão ainda usada por grupos WhatsApp (`session_id`) => `CONFLITO`. */
  deleteSessaoWaha(organizationId: string, sessionName: string): Promise<void>;

  // -------------------------------------------------------------------------
  // Migration 0006 — Conversas do Playground (sempre filtradas pelo operador dono)
  // -------------------------------------------------------------------------
  /** Conversas do operador na Organização, mais recentes primeiro. */
  listConversasPlayground(organizationId: string, operadorId: string, filtro?: { limit?: number }): Promise<PlaygroundConversaRecord[]>;
  /** Conversa com todos os turnos em ordem; de outro operador (ou inexistente) => `null`. */
  getConversaPlayground(organizationId: string, operadorId: string, conversaId: string): Promise<PlaygroundConversaDetalheRecord | null>;
  /**
   * Acrescenta um turno: cria a conversa no primeiro turno (título = primeira mensagem),
   * atualiza a configuração (persona/canal/alvo/Organização alvo), mescla as sessões e
   * toca `atualizadoEm`. Conversa existente de outro operador/Organização => `CONFLITO`.
   */
  registrarTurnoPlayground(
    organizationId: string,
    input: RegistrarTurnoPlaygroundInput,
  ): Promise<{ conversa: PlaygroundConversaRecord; turno: PlaygroundTurnoSalvo }>;
  renomearConversaPlayground(
    organizationId: string,
    operadorId: string,
    conversaId: string,
    titulo: string,
  ): Promise<PlaygroundConversaRecord>;
  /** Remove a conversa e os turnos (cascata). De outro operador => `NAO_ENCONTRADO`. */
  deleteConversaPlayground(organizationId: string, operadorId: string, conversaId: string): Promise<void>;

  // -------------------------------------------------------------------------
  // Migration 0009 — Histórico completo de conversas reais de WhatsApp
  // -------------------------------------------------------------------------
  /**
   * Persiste uma mensagem real de WhatsApp (inbound, outbound_agente, outbound_operador ou
   * outbound_rotina), criando ou atualizando a thread `(organizationId, sessionName, chatId)`
   * e incrementando os contadores de observabilidade.
   */
  registrarMensagemWhatsapp(
    organizationId: string,
    input: RegistrarMensagemWhatsappInput,
  ): Promise<{ conversa: WhatsappConversaRecord; mensagem: WhatsappMensagemRecord }>;
  /** Busca uma conversa WhatsApp pela chave natural `(sessionName, chatId)`. */
  findWhatsappConversaByChat(
    organizationId: string,
    sessionName: string,
    chatId: string,
  ): Promise<WhatsappConversaRecord | null>;
  /** Lista conversas WhatsApp da Organização com filtros, paginação e KPIs agregados. */
  listWhatsappConversas(
    organizationId: string,
    filtro?: ListWhatsappConversasFiltro,
  ): Promise<ListWhatsappConversasResult>;
  /** Retorna a conversa WhatsApp e suas mensagens em ordem cronológica (`ordem ASC`). */
  getWhatsappConversa(
    organizationId: string,
    conversaId: string,
    opts?: { limit?: number },
  ): Promise<WhatsappConversaDetalheRecord | null>;
  /** Atualiza controles operacionais (`agentePausado`, `observacoesOperador`) e audita. */
  updateWhatsappConversa(
    organizationId: string,
    conversaId: string,
    patch: UpdateWhatsappConversaPatch,
  ): Promise<WhatsappConversaRecord>;
}

// ===========================================================================
// Lógica compartilhada (mesma semântica nos dois stores)
// ===========================================================================
const NIVEL_APROVACAO_SANDBOX: NivelPermissao = 4;
const CANONICAL_IDS = new Set<string>(Object.values(CANONICAL_AGENT_IDS));
const AUDIT_LIMIT_DEFAULT = 100;
const AUDIT_LIMIT_MAX = 1000;

const MENSAGENS_NEGACAO: Record<IdentityDenialCode, string> = {
  IDENTIFICACAO_AUSENTE: "Não consegui identificar quem enviou a mensagem.",
  USUARIO_NAO_CADASTRADO:
    "Seu número não está cadastrado na plataforma. Peça ao administrador da sua Organização para liberar o acesso.",
  USUARIO_INATIVO: "Seu acesso está desativado. Procure o administrador da sua Organização.",
  ORGANIZACAO_INATIVA: "A Organização vinculada a este atendimento está desativada.",
  GRUPO_NAO_CADASTRADO: "Este grupo ainda não está vinculado a nenhuma Organização na plataforma.",
  GRUPO_INATIVO: "Este grupo está desativado na plataforma.",
  GRUPO_NAO_CONFIGURADO: "Este grupo ainda não foi configurado na plataforma.",
  CARTEIRA_NAO_AUTORIZADA: "Esta Organização não faz parte da sua Carteira de atendimento.",
};

function negar(code: IdentityDenialCode): ResolveRequestContextResult {
  return { ok: false, code, mensagem: MENSAGENS_NEGACAO[code] };
}

/**
 * `userId` de quem fala sem cadastro num Grupo de Área (ADR-0015): estável por Organização e
 * telefone (UUID derivado, versão 5), para memória e auditoria sem criar usuário.
 */
export function usuarioSintetico(organizationId: string, telefone: string): string {
  const h = createHash("sha256").update(`nao-cadastrado:${organizationId}:${telefone}`).digest();
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const hex = h.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Grupo de Área (ADR-0015): o grupo é resolvido ANTES da pessoa. Grupo não vinculado, pausado ou
 * não configurado nega (o runtime silencia). Quem fala:
 *  - pessoa da Organização do grupo: os próprios Papéis;
 *  - Equipe Máxima: o Nível da Carteira para a Organização do grupo; sem Carteira, Nível 4 interno
 *    vale como Nível 4;
 *  - qualquer outra pessoa: não cadastrada, no Nível definido no grupo, sem Papéis.
 */
async function resolverContextoGrupo(
  store: GovernanceStore,
  input: ResolveRequestContextInput,
): Promise<ResolveRequestContextResult> {
  if (!input.wahaGroupId) return negar("IDENTIFICACAO_AUSENTE");
  const grupo = await store.findGrupoByWahaGroupId(input.wahaGroupId);
  if (!grupo) return negar("GRUPO_NAO_CADASTRADO");
  if (!grupo.ativo) return negar("GRUPO_INATIVO");
  if (!grupo.configuradoEm) return negar("GRUPO_NAO_CONFIGURADO");
  const orgGrupo = await store.getOrganizacao(grupo.organizationId);
  if (!orgGrupo || !orgGrupo.ativa) return negar("ORGANIZACAO_INATIVA");
  if (!input.senderPhone) return negar("IDENTIFICACAO_AUSENTE");
  let telefone: string;
  try {
    telefone = normalizarTelefone(input.senderPhone);
  } catch {
    return negar("IDENTIFICACAO_AUSENTE");
  }

  const base = {
    correlationId: input.correlationId,
    channelType: "whatsapp_group" as const,
    groupId: grupo.wahaGroupId,
    unitId: grupo.unidadeId,
    activeAgentId: input.activeAgentId,
    activeSopId: input.activeSopId,
    ...(grupo.todasAreas ? {} : { areasDoGrupo: [...grupo.areas] }),
  };
  const papeisDe = (papeis: readonly PapelRecord[]): PapelAtribuicao[] =>
    papeis.map((p) => ({
      papelId: p.id,
      nome: p.nome,
      nivelPermissao: p.nivelPermissao,
      unidadeIds: p.unidadeIds,
      centroCustoIds: p.centroCustoIds,
    }));

  const usuario = await store.findUsuarioByTelefone(telefone);
  if (usuario && usuario.ativo) {
    const org = await store.getOrganizacao(usuario.organizationId);
    if (org && org.ativa) {
      const papeis = await store.listPapeisDoUsuario(org.id, usuario.id);
      const carteira = org.tipo === "interna" ? await store.listCarteiraDoUsuario(org.id, usuario.id) : [];
      const pessoa = { userId: usuario.id, userName: usuario.nome, userPhone: usuario.telefoneWhatsapp, carteira };
      if (org.id === grupo.organizationId) {
        const context = RequestContextDataSchema.parse({
          ...base,
          ...pessoa,
          organizationId: org.id,
          organizationSlug: org.slug,
          organizationTipo: org.tipo,
          targetOrganizationId: null,
          papeis: papeisDe(papeis),
          maxNivelPermissao: nivelMaximoDosPapeis(papeis),
          unitScopes: uniao(papeis.map((p) => p.unidadeIds)),
          costCenterScopes: uniao(papeis.map((p) => p.centroCustoIds)),
        });
        return { ok: true, context, usuario, grupo, operatingOrganizationId: org.id };
      }
      if (org.tipo === "interna") {
        const entrada = carteira.find((c) => c.targetOrganizationId === grupo.organizationId);
        const nivel = entrada ? entrada.nivelPermissao : maxNivelDosPapeis(papeis) === 4 ? 4 : null;
        if (nivel !== null) {
          const context = RequestContextDataSchema.parse({
            ...base,
            ...pessoa,
            organizationId: org.id,
            organizationSlug: org.slug,
            organizationTipo: org.tipo,
            targetOrganizationId: grupo.organizationId,
            papeis: papeisDe(papeis),
            maxNivelPermissao: nivel,
            unitScopes: [],
            costCenterScopes: [],
          });
          return { ok: true, context, usuario, grupo, operatingOrganizationId: grupo.organizationId };
        }
      }
    }
  }

  const context = RequestContextDataSchema.parse({
    ...base,
    organizationId: grupo.organizationId,
    organizationSlug: orgGrupo.slug,
    organizationTipo: orgGrupo.tipo,
    targetOrganizationId: null,
    userId: usuarioSintetico(grupo.organizationId, telefone),
    userName: input.senderName?.trim().slice(0, 80) || "Participante sem cadastro",
    userPhone: telefone,
    papeis: [],
    maxNivelPermissao: grupo.nivelNaoCadastrado,
    unitScopes: grupo.unidadeId ? [grupo.unidadeId] : [],
    costCenterScopes: [],
    carteira: [],
    naoCadastrado: true,
  });
  return { ok: true, context, usuario: null, grupo, operatingOrganizationId: grupo.organizationId };
}

/** Resolução de identidade -> `RequestContextData` (1:1, grupo e Carteira cross-tenant). */
export async function resolverRequestContext(
  store: GovernanceStore,
  input: ResolveRequestContextInput,
): Promise<ResolveRequestContextResult> {
  assertTexto(input.correlationId, "correlationId");
  if (input.channelType === "whatsapp_group") return resolverContextoGrupo(store, input);
  const viaWhatsapp = input.channelType === "whatsapp_dm";

  let usuario: UsuarioRecord | null;
  if (viaWhatsapp) {
    if (!input.senderPhone) return negar("IDENTIFICACAO_AUSENTE");
    let telefone: string;
    try {
      telefone = normalizarTelefone(input.senderPhone);
    } catch {
      return negar("IDENTIFICACAO_AUSENTE");
    }
    usuario = await store.findUsuarioByTelefone(telefone);
  } else {
    if (!input.userRef || !isUuid(input.userRef.organizationId) || !isUuid(input.userRef.userId)) {
      return negar("IDENTIFICACAO_AUSENTE");
    }
    usuario = await store.getUsuario(input.userRef.organizationId, input.userRef.userId);
  }
  if (!usuario) return negar("USUARIO_NAO_CADASTRADO");
  if (!usuario.ativo) return negar("USUARIO_INATIVO");

  const org = await store.getOrganizacao(usuario.organizationId);
  if (!org || !org.ativa) return negar("ORGANIZACAO_INATIVA");

  const papeisUsuario = await store.listPapeisDoUsuario(org.id, usuario.id);
  const carteira = org.tipo === "interna" ? await store.listCarteiraDoUsuario(org.id, usuario.id) : [];

  let alvo: string | null = input.targetOrganizationId ?? null;
  if (alvo === org.id) alvo = null;

  let entradaCarteira: CarteiraEntry | undefined;
  if (alvo !== null) {
    if (!isUuid(alvo)) return negar("CARTEIRA_NAO_AUTORIZADA");
    entradaCarteira = carteira.find((c) => c.targetOrganizationId === alvo);
    if (!entradaCarteira) return negar("CARTEIRA_NAO_AUTORIZADA");
    const orgAlvo = await store.getOrganizacao(alvo);
    if (!orgAlvo || !orgAlvo.ativa) return negar("ORGANIZACAO_INATIVA");
  }

  const papeisCtx: PapelAtribuicao[] = papeisUsuario.map((p) => ({
    papelId: p.id,
    nome: p.nome,
    nivelPermissao: p.nivelPermissao,
    unidadeIds: p.unidadeIds,
    centroCustoIds: p.centroCustoIds,
  }));

  const context = RequestContextDataSchema.parse({
    correlationId: input.correlationId,
    organizationId: org.id,
    organizationSlug: org.slug,
    organizationTipo: org.tipo,
    targetOrganizationId: alvo,
    userId: usuario.id,
    userName: usuario.nome,
    userPhone: usuario.telefoneWhatsapp,
    channelType: input.channelType,
    groupId: null,
    unitId: null,
    papeis: papeisCtx,
    // Sob Carteira, a autoridade é a da Carteira (escopo = Organização alvo inteira).
    maxNivelPermissao: entradaCarteira ? entradaCarteira.nivelPermissao : nivelMaximoDosPapeis(papeisUsuario),
    unitScopes: entradaCarteira ? [] : uniao(papeisUsuario.map((p) => p.unidadeIds)),
    costCenterScopes: entradaCarteira ? [] : uniao(papeisUsuario.map((p) => p.centroCustoIds)),
    carteira,
    activeAgentId: input.activeAgentId,
    activeSopId: input.activeSopId,
  });

  return { ok: true, context, usuario, grupo: null, operatingOrganizationId: alvo ?? org.id };
}

export async function resolverNivelEfetivoCom(
  store: GovernanceStore,
  aprovador: AprovadorRef,
  targetOrganizationId: string,
  escopo?: EscopoNivel,
): Promise<NivelPermissao | null> {
  assertUuid(aprovador.userId, "aprovador.userId");
  assertUuid(aprovador.organizationId, "aprovador.organizationId");
  assertUuid(targetOrganizationId, "targetOrganizationId");
  const usuario = await store.getUsuario(aprovador.organizationId, aprovador.userId);
  if (!usuario || !usuario.ativo) return null;
  const orgAprovador = await store.getOrganizacao(aprovador.organizationId);
  if (!orgAprovador || !orgAprovador.ativa) return null;
  if (aprovador.organizationId === targetOrganizationId) {
    return maxNivelDosPapeis(await store.listPapeisDoUsuario(aprovador.organizationId, aprovador.userId), escopo);
  }
  if (orgAprovador.tipo !== "interna") return null;
  const carteira = await store.listCarteiraDoUsuario(aprovador.organizationId, aprovador.userId);
  return carteira.find((c) => c.targetOrganizationId === targetOrganizationId)?.nivelPermissao ?? null;
}

async function exigirNivelEfetivo(
  store: GovernanceStore,
  aprovador: AprovadorRef | undefined,
  organizationId: string,
  minimo: NivelPermissao,
): Promise<NivelPermissao> {
  if (!aprovador) {
    throw new GovernanceError("NAO_AUTORIZADO", "Esta operação exige Aprovação Humana identificada.");
  }
  const nivel = await store.resolverNivelEfetivo(aprovador, organizationId);
  if (nivel === null) {
    throw new GovernanceError("NAO_AUTORIZADO", "Aprovador sem vínculo com esta Organização.");
  }
  if (nivel < minimo) {
    throw new GovernanceError("NIVEL_INSUFICIENTE", `Nível de Permissão ${nivel} insuficiente: exige ${minimo}.`);
  }
  return nivel;
}

// ---- normalização/validação de inputs (compartilhada) ----------------------
function validarOrganizacao(input: CreateOrganizacaoInput): OrganizacaoRecord {
  assertSlug(input.slug);
  assertTexto(input.nome, "nome", 2);
  if (input.tipo !== "interna" && input.tipo !== "cliente") {
    throw new GovernanceError("ENTRADA_INVALIDA", "tipo deve ser 'interna' ou 'cliente'.");
  }
  const id = input.id ?? randomUUID();
  assertUuid(id, "id");
  return {
    id,
    slug: input.slug,
    nome: input.nome.trim(),
    tipo: input.tipo,
    ativa: input.ativa ?? true,
    parametrosMetodologia: preservarChavesReservadas(input.parametrosMetodologia ?? {}, null),
    criadoEm: "",
  };
}

function validarUsuario(input: CreateUsuarioInput) {
  assertTexto(input.nome, "nome", 2);
  return {
    nome: input.nome.trim(),
    telefoneWhatsapp: normalizarTelefone(input.telefoneWhatsapp),
    email: input.email?.trim() || null,
    ativo: input.ativo ?? true,
  };
}

function validarPapel(input: CreatePapelInput) {
  assertTexto(input.nome, "nome", 2);
  assertNivel(input.nivelPermissao, "nivelPermissao");
  const unidadeIds = input.unidadeIds ?? [];
  const centroCustoIds = input.centroCustoIds ?? [];
  unidadeIds.forEach((u) => assertUuid(u, "unidadeIds[]"));
  centroCustoIds.forEach((c) => assertUuid(c, "centroCustoIds[]"));
  return { nome: input.nome.trim(), nivelPermissao: input.nivelPermissao, unidadeIds, centroCustoIds };
}

function validarConcessao(organizationId: string, id: string, input: CreateConcessaoInput): ConcessaoFerramentaRecord {
  const parsed = ConcessaoFerramentaSchema.safeParse({
    id,
    organizationId,
    agentId: input.agentId ?? null,
    toolKey: input.toolKey,
    nome: input.nome,
    tipo: input.tipo,
    modo: input.modo,
    minNivelPermissao: input.minNivelPermissao ?? 0,
    endpointUrl: input.endpointUrl,
    capabilities: input.capabilities ?? [],
    config: input.config ?? {},
    ativa: input.ativa ?? true,
  });
  if (!parsed.success) {
    throw new GovernanceError("ENTRADA_INVALIDA", `Concessão inválida: ${parsed.error.issues[0]?.message ?? ""}`);
  }
  if (input.secret !== undefined) assertTexto(input.secret, "secret");
  return { ...parsed.data, hasSecret: input.secret !== undefined };
}

function validarAgenteDinamico(input: CreateAgenteDinamicoInput) {
  const parsed = AgentDefinitionSchema.safeParse(input.definition);
  if (!parsed.success) {
    throw new GovernanceError("ENTRADA_INVALIDA", `Definição de agente inválida: ${parsed.error.issues[0]?.message ?? ""}`);
  }
  if (CANONICAL_IDS.has(parsed.data.id)) {
    throw new GovernanceError("CONFLITO", `O id '${parsed.data.id}' pertence a um agente canônico.`);
  }
  if (input.criadoPor != null) assertUuid(input.criadoPor, "criadoPor");
  // Todo agente gerado pelo arquiteto-agentes nasce em sandbox (ADR-0010).
  return { ...parsed.data, status: "sandbox" as const };
}

const NOTA_VERSAO_MAX = 500;

function validarSkillDinamica(input: CreateSkillDinamicaInput) {
  const parsed = SkillPopFrontmatterSchema.safeParse(input.frontmatter);
  if (!parsed.success) {
    throw new GovernanceError("ENTRADA_INVALIDA", `Frontmatter inválido: ${parsed.error.issues[0]?.message ?? ""}`);
  }
  assertTexto(input.instructions, "instructions", 20);
  const references = input.references ?? {};
  if (
    typeof references !== "object" ||
    references === null ||
    Array.isArray(references) ||
    Object.values(references).some((v) => typeof v !== "string")
  ) {
    throw new GovernanceError("ENTRADA_INVALIDA", "references deve ser um mapa de nome de arquivo para texto.");
  }
  const status = input.status ?? "sandbox";
  assertStatusDinamico(status);
  const criadoPor = assertAtor(input.criadoPor, "criadoPor");
  let notaVersao: string | null = null;
  if (input.notaVersao != null) {
    if (typeof input.notaVersao !== "string" || input.notaVersao.length > NOTA_VERSAO_MAX) {
      throw new GovernanceError("ENTRADA_INVALIDA", `notaVersao deve ser texto de até ${NOTA_VERSAO_MAX} caracteres.`);
    }
    notaVersao = input.notaVersao.trim() || null;
  }
  return {
    frontmatter: parsed.data,
    instructions: input.instructions,
    references: { ...references },
    status,
    criadoPor,
    notaVersao,
    escopo: lerEscopo(input.escopo),
  };
}

// ---- Agent Studio: validação compartilhada ---------------------------------
interface AgentePreparado {
  /** O que é gravado: definição completa ou, num ajuste, só os campos ajustados. */
  definition: DefinicaoRegistro;
  /** Colunas nome/tier/front/parent_director_id. */
  identidade: IdentidadeAgente;
  trainingConfig: Partial<AgentTrainingConfig>;
  origin: AgentOrigin;
  /** `null` = herda o status (só em ajustes). */
  status: StatusDinamico | null;
  ator: string | null;
  escopo: EscopoRegistro;
}

function assertAtor(value: unknown, campo = "atorUserId"): string | null {
  if (value == null) return null;
  assertUuid(value, campo);
  return value;
}

/** Escopo do registro (padrão: a própria Organização). */
function lerEscopo(value: unknown): EscopoRegistro {
  if (value === undefined || value === null) return "organizacao";
  const parsed = EscopoRegistroSchema.safeParse(value);
  if (!parsed.success) throw new GovernanceError("ENTRADA_INVALIDA", "escopo deve ser 'organizacao' ou 'modelo_fazenda'.");
  return parsed.data;
}

/**
 * Regras da camada (ADR-0012): o Modelo Fazenda vive só na Organização interna; `modelo_override`
 * (ajuste, numa fazenda, de um agente criado no Modelo) só existe numa Organização cliente.
 */
async function validarCamada(
  store: GovernanceStore,
  organizationId: string,
  escopo: EscopoRegistro,
  origin?: AgentOrigin,
): Promise<void> {
  const exigeInterna = escopo === "modelo_fazenda";
  const exigeCliente = origin === "modelo_override";
  if (!exigeInterna && !exigeCliente) return;
  const org = await store.getOrganizacao(organizationId);
  if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
  if (exigeInterna && org.tipo !== "interna") {
    throw new GovernanceError("ENTRADA_INVALIDA", "O Modelo Fazenda pertence à Organização interna (Máxima).");
  }
  if (exigeCliente && (org.tipo !== "cliente" || escopo !== "organizacao")) {
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      "origin 'modelo_override' é o ajuste de um agente do Modelo Fazenda dentro de uma fazenda (Organização cliente).",
    );
  }
}

function validarTreinamento(cfg: unknown): AgentTrainingConfig {
  const parsed = AgentTrainingConfigSchema.safeParse(cfg ?? {});
  if (!parsed.success) {
    throw new GovernanceError("ENTRADA_INVALIDA", `Treinamento inválido: ${parsed.error.issues[0]?.message ?? ""}`);
  }
  return structuredClone(parsed.data);
}

/** Ajuste de treinamento: só as seções presentes (ausente = herda). */
function validarTreinamentoAjuste(cfg: unknown): Partial<AgentTrainingConfig> {
  try {
    return structuredClone(validarAjusteTreinamento(cfg));
  } catch (err) {
    if (err instanceof AjusteInvalidoError) throw new GovernanceError("ENTRADA_INVALIDA", `Treinamento inválido: ${err.message}`);
    throw err;
  }
}

/**
 * Normaliza o `training_config` persistido. Agente criado na camada: completo (linhas antigas têm
 * `{}`). Ajuste: preserva só as seções gravadas — preencher o resto quebraria a herança por seção.
 */
function lerTreinamento(cfg: unknown, origin: AgentOrigin = "custom"): Partial<AgentTrainingConfig> {
  if (ehOrigemDeAjuste(origin)) {
    try {
      return validarAjusteTreinamento(cfg);
    } catch {
      return {};
    }
  }
  const parsed = AgentTrainingConfigSchema.safeParse(cfg ?? {});
  return parsed.success ? parsed.data : emptyTrainingConfig();
}

/** Treinamento a gravar conforme a origem: ajuste por seção ou completo. */
function treinamentoParaGravar(cfg: unknown, origin: AgentOrigin): Partial<AgentTrainingConfig> {
  return ehOrigemDeAjuste(origin) ? validarTreinamentoAjuste(cfg) : validarTreinamento(cfg);
}

/**
 * Valida a forma determinística da definição COMPLETA de um agente do Studio.
 * O store não conhece o catálogo canônico do Git: apenas ids, tiers, origem, hierarquia e
 * independência cross-model (ADR-0007/ADR-0010).
 */
function validarDefinicaoStudio(definition: unknown, origin: AgentOrigin): AgentDefinition {
  if (!AgentOriginSchema.safeParse(origin).success) {
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      "origin deve ser canonical_override, modelo_override, custom ou architect_sandbox.",
    );
  }
  const parsed = AgentDefinitionSchema.safeParse(definition);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      `Definição de agente inválida: ${issue ? `${issue.path.join(".")} ${issue.message}`.trim() : ""}`,
    );
  }
  const def = parsed.data;
  if (origin === "canonical_override") {
    if (!isCanonicalAgentId(def.id)) {
      throw new GovernanceError(
        "ENTRADA_INVALIDA",
        `origin 'canonical_override' exige um id de agente canônico ('${def.id}' não é canônico).`,
      );
    }
    if ((def.tier === 0) !== isStructuralAgentId(def.id)) {
      throw new GovernanceError("ENTRADA_INVALIDA", `Nível ${def.tier} incompatível com o agente canônico '${def.id}'.`);
    }
  } else {
    if (isCanonicalAgentId(def.id)) {
      throw new GovernanceError(
        "CONFLITO",
        `O id '${def.id}' pertence a um agente canônico; ajuste-o como 'canonical_override'.`,
      );
    }
    if (!AgentIdSlugSchema.safeParse(def.id).success) {
      throw new GovernanceError("ENTRADA_INVALIDA", "id do agente: use apenas letras minúsculas, números e hífens (3 a 64).");
    }
    if (def.tier === 0) {
      throw new GovernanceError(
        "ENTRADA_INVALIDA",
        "Agentes customizados só podem ser Nível 1 (Diretor) ou Nível 2 (Especialista); o Nível 0 é estrutural.",
      );
    }
    if (def.front === "estrutural") {
      throw new GovernanceError("ENTRADA_INVALIDA", "A frente 'estrutural' é exclusiva dos agentes de Nível 0.");
    }
  }
  if (def.parentDirectorId !== null && def.parentDirectorId === def.id) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Um agente não pode ser o próprio Diretor (parentDirectorId).");
  }
  if (def.auditorModel && !isCrossModelIndependent(def.defaultModel, def.auditorModel)) {
    throw new GovernanceError(
      "INDEPENDENCIA_CROSS_MODEL",
      `O auditor (${def.auditorModel}) deve ser de outra família de modelo que o executor (${def.defaultModel}).`,
    );
  }
  return def;
}

function identidadeDe(def: AgentDefinition): IdentidadeAgente {
  return { nome: def.nome, tier: def.tier, front: def.front, parentDirectorId: def.parentDirectorId };
}

const IdentidadeAgenteSchema = AgentDefinitionSchema.pick({ nome: true, tier: true, front: true, parentDirectorId: true });

/**
 * Valida um AJUSTE (`canonical_override` / `modelo_override`): só os campos presentes, com as
 * regras de identidade do agente (id × origem, Nível 0 estrutural, Diretor ≠ ele mesmo,
 * independência cross-model quando os dois modelos vêm no ajuste). Uma definição completa também
 * é aceita (todos os campos ficam ajustados). A coerência da definição EFETIVA (mesclada com a
 * camada de cima) é responsabilidade do servidor, que conhece o catálogo e o Modelo.
 */
function prepararAjuste(
  definition: unknown,
  origin: AgentOrigin,
  identidadeInformada: unknown,
): { definition: DefinicaoRegistro; identidade: IdentidadeAgente; status: StatusDinamico | null } {
  if (!definition || typeof definition !== "object" || Array.isArray(definition)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "definition deve ser um objeto.");
  }
  const id = (definition as { id?: unknown }).id;
  if (typeof id !== "string" || id.length < 2) throw new GovernanceError("ENTRADA_INVALIDA", "definition.id é obrigatório.");
  if (origin === "canonical_override" && !isCanonicalAgentId(id)) {
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      `origin 'canonical_override' exige um id de agente canônico ('${id}' não é canônico).`,
    );
  }
  if (origin === "modelo_override") {
    if (isCanonicalAgentId(id)) {
      throw new GovernanceError("CONFLITO", `O id '${id}' pertence a um agente canônico; ajuste-o como 'canonical_override'.`);
    }
    if (!AgentIdSlugSchema.safeParse(id).success) {
      throw new GovernanceError("ENTRADA_INVALIDA", "id do agente: use apenas letras minúsculas, números e hífens (3 a 64).");
    }
  }
  let ajuste: DefinicaoRegistro;
  try {
    ajuste = structuredClone(validarAjusteDefinicao(definition, id));
  } catch (err) {
    if (err instanceof AjusteInvalidoError) throw new GovernanceError("ENTRADA_INVALIDA", `Definição de agente inválida: ${err.message}`);
    throw err;
  }
  let identidade: IdentidadeAgente;
  if (identidadeInformada !== undefined && identidadeInformada !== null) {
    const parsed = IdentidadeAgenteSchema.safeParse(identidadeInformada);
    if (!parsed.success) {
      throw new GovernanceError("ENTRADA_INVALIDA", `identidade inválida: ${parsed.error.issues[0]?.message ?? ""}`);
    }
    identidade = parsed.data;
  } else {
    if (ajuste.nome === undefined || ajuste.tier === undefined || ajuste.front === undefined) {
      throw new GovernanceError(
        "ENTRADA_INVALIDA",
        "Informe a identidade efetiva do agente (nome, nível, frente e Diretor) para gravar o ajuste.",
      );
    }
    identidade = {
      nome: ajuste.nome,
      tier: ajuste.tier,
      front: ajuste.front,
      parentDirectorId: ajuste.parentDirectorId ?? null,
    };
  }
  // Os campos ajustados prevalecem sobre a identidade informada.
  if (ajuste.nome !== undefined) identidade.nome = ajuste.nome;
  if (ajuste.front !== undefined) identidade.front = ajuste.front;
  if (ajuste.parentDirectorId !== undefined) identidade.parentDirectorId = ajuste.parentDirectorId;
  const tier = ajuste.tier ?? identidade.tier;
  const estrutural = isStructuralAgentId(id);
  if ((tier === 0) !== estrutural) {
    throw new GovernanceError("ENTRADA_INVALIDA", `Nível ${tier} incompatível com o agente '${id}'.`);
  }
  identidade.tier = tier;
  if ((identidade.front === "estrutural") !== estrutural) {
    throw new GovernanceError("ENTRADA_INVALIDA", "A frente 'estrutural' é exclusiva dos agentes de Nível 0.");
  }
  if (identidade.parentDirectorId !== null && identidade.parentDirectorId === id) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Um agente não pode ser o próprio Diretor (parentDirectorId).");
  }
  if (ajuste.defaultModel && ajuste.auditorModel && !isCrossModelIndependent(ajuste.defaultModel, ajuste.auditorModel)) {
    throw new GovernanceError(
      "INDEPENDENCIA_CROSS_MODEL",
      `O auditor (${ajuste.auditorModel}) deve ser de outra família de modelo que o executor (${ajuste.defaultModel}).`,
    );
  }
  // O nível não é ajustável: fica só na coluna.
  delete ajuste.tier;
  const status = ajuste.status ?? null;
  if (status !== null) assertStatusDinamico(status);
  return { definition: ajuste, identidade, status };
}

function prepararUpsertAgente(input: UpsertAgenteInput): AgentePreparado {
  if (!input || typeof input !== "object") throw new GovernanceError("ENTRADA_INVALIDA", "Entrada ausente.");
  const escopo = lerEscopo(input.escopo);
  const ator = assertAtor(input.atorUserId);
  if (ehOrigemDeAjuste(input.origin)) {
    const ajuste = prepararAjuste(input.definition, input.origin, input.identidade);
    return {
      ...ajuste,
      trainingConfig: validarTreinamentoAjuste(input.trainingConfig),
      origin: input.origin,
      ator,
      escopo,
    };
  }
  const definition = validarDefinicaoStudio(input.definition, input.origin);
  assertStatusDinamico(definition.status);
  return {
    definition,
    identidade: identidadeDe(definition),
    trainingConfig: validarTreinamento(input.trainingConfig),
    origin: input.origin,
    status: definition.status,
    ator,
    escopo,
  };
}

function prepararUpdateAgente(atual: AgenteDinamicoRecord, patch: UpdateAgentePatch): AgentePreparado {
  if (!patch || typeof patch !== "object") throw new GovernanceError("ENTRADA_INVALIDA", "Patch ausente.");
  const parcial: Record<string, unknown> = patch.definition ?? {};
  if (typeof parcial !== "object" || parcial === null || Array.isArray(parcial)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "definition deve ser um objeto.");
  }
  const ator = assertAtor(patch.atorUserId);
  if (ehOrigemDeAjuste(atual.origin)) {
    // Ajuste: mescla os campos do patch nos campos já ajustados; `status: null` volta a herdar.
    const merged: Record<string, unknown> = { ...clone(atual.definition), ...clone(parcial), id: atual.agentId };
    delete merged.tier;
    if (patch.status === null) delete merged.status;
    else if (patch.status !== undefined) merged.status = patch.status;
    const ajuste = prepararAjuste(merged, atual.origin, {
      nome: atual.nome,
      tier: atual.tier,
      front: atual.front,
      parentDirectorId: atual.parentDirectorId,
    });
    return {
      ...ajuste,
      trainingConfig:
        patch.trainingConfig !== undefined ? validarTreinamentoAjuste(patch.trainingConfig) : clone(atual.trainingConfig),
      origin: atual.origin,
      ator,
      escopo: atual.escopo,
    };
  }
  if (patch.status === null) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Só um ajuste pode herdar o status; informe sandbox, ativo ou inativo.");
  }
  const status = patch.status ?? (parcial.status as StatusDinamico | undefined) ?? atual.status;
  assertStatusDinamico(status);
  // id e tier são imutáveis: sempre os do registro existente.
  const merged = { ...clone(atual.definition), ...clone(parcial), id: atual.agentId, tier: atual.tier, status };
  const definition = validarDefinicaoStudio(merged, atual.origin);
  return {
    definition,
    identidade: identidadeDe(definition),
    trainingConfig: patch.trainingConfig !== undefined ? validarTreinamento(patch.trainingConfig) : clone(atual.trainingConfig),
    origin: atual.origin,
    status,
    ator,
    escopo: atual.escopo,
  };
}

function validarCloneInput(input: CloneAgenteInput): StatusDinamico {
  if (!input || typeof input !== "object") throw new GovernanceError("ENTRADA_INVALIDA", "Entrada ausente.");
  assertTexto(input.sourceAgentId, "sourceAgentId", 2);
  if (!AgentIdSlugSchema.safeParse(input.novoAgentId).success) {
    throw new GovernanceError("ENTRADA_INVALIDA", "novoAgentId: use apenas letras minúsculas, números e hífens (3 a 64).");
  }
  assertTexto(input.novoNome, "novoNome", 2);
  const status = input.status ?? "sandbox";
  assertStatusDinamico(status);
  assertAtor(input.atorUserId);
  if (isStructuralAgentId(input.sourceAgentId)) {
    throw new GovernanceError("ENTRADA_INVALIDA", `O agente estrutural '${input.sourceAgentId}' (Nível 0) não pode ser clonado.`);
  }
  if (isCanonicalAgentId(input.novoAgentId) || input.novoAgentId === input.sourceAgentId) {
    throw new GovernanceError("CONFLITO", `O id '${input.novoAgentId}' já pertence a outro agente.`);
  }
  return status;
}

/** Definição completa reconstruída de um registro (ajuste antigo gravado por inteiro); null se parcial. */
function definicaoCompletaDoRegistro(r: AgenteDinamicoRecord): AgentDefinition | null {
  const d = r.definition;
  const parsed = AgentDefinitionSchema.safeParse({
    ...d,
    id: r.agentId,
    nome: d.nome ?? r.nome,
    tier: r.tier,
    front: d.front ?? r.front,
    parentDirectorId: d.parentDirectorId !== undefined ? d.parentDirectorId : r.parentDirectorId,
    status: d.status ?? r.status ?? undefined,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Origem do clone: a definição EFETIVA informada (`sourceDefinition` — catálogo + camadas), senão o
 * registro vigente do store quando ele é completo. Um ajuste parcial sem `sourceDefinition` não basta.
 */
function resolverFonteClone(
  input: CloneAgenteInput,
  registro: AgenteDinamicoRecord | undefined,
): { definition: AgentDefinition; trainingConfig: AgentTrainingConfig } {
  if (input.sourceDefinition !== undefined) {
    const parsed = AgentDefinitionSchema.safeParse(input.sourceDefinition);
    if (!parsed.success) {
      throw new GovernanceError("ENTRADA_INVALIDA", `sourceDefinition inválida: ${parsed.error.issues[0]?.message ?? ""}`);
    }
    if (parsed.data.id !== input.sourceAgentId) {
      throw new GovernanceError("ENTRADA_INVALIDA", "sourceDefinition.id deve ser igual a sourceAgentId.");
    }
    const treino = input.sourceTrainingConfig ?? registro?.trainingConfig;
    return { definition: clone(parsed.data), trainingConfig: validarTreinamento(treino) };
  }
  if (!registro) throw new GovernanceError("NAO_ENCONTRADO", `Agente de origem '${input.sourceAgentId}' não encontrado.`);
  const definition = definicaoCompletaDoRegistro(registro);
  if (!definition) {
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      `O registro de '${input.sourceAgentId}' guarda só um ajuste; informe sourceDefinition (definição efetiva).`,
    );
  }
  return {
    definition,
    trainingConfig: validarTreinamento(input.sourceTrainingConfig ?? registro.trainingConfig),
  };
}

function prepararCloneAgente(
  input: CloneAgenteInput,
  status: StatusDinamico,
  fonte: { definition: AgentDefinition; trainingConfig: AgentTrainingConfig },
): AgentePreparado {
  if (fonte.definition.tier === 0 || isStructuralAgentId(fonte.definition.id)) {
    throw new GovernanceError("ENTRADA_INVALIDA", `O agente estrutural '${fonte.definition.id}' (Nível 0) não pode ser clonado.`);
  }
  const parentDirectorId =
    input.parentDirectorId !== undefined ? input.parentDirectorId : fonte.definition.parentDirectorId;
  const definition = validarDefinicaoStudio(
    {
      ...fonte.definition,
      id: input.novoAgentId,
      nome: input.novoNome.trim(),
      parentDirectorId,
      subordinateIds: [],
      status,
    },
    "custom",
  );
  return {
    definition,
    identidade: identidadeDe(definition),
    trainingConfig: validarTreinamento(fonte.trainingConfig),
    origin: "custom",
    status,
    ator: assertAtor(input.atorUserId),
    escopo: lerEscopo(input.escopo),
  };
}

/**
 * Tombstone de um agente HERDADO (template canônico ou agente do Modelo) que ainda não tinha ajuste
 * nesta camada: grava só `{ id, status: 'inativo' }`; a identidade (colunas) vem do snapshot.
 */
function prepararSnapshotTombstone(
  agentId: string,
  snapshot: AgentDefinition | undefined,
): { definition: DefinicaoRegistro; identidade: IdentidadeAgente; origin: AgentOrigin } {
  if (snapshot === undefined) {
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      `Informe canonicalSnapshot (definição herdada) para ocultar o agente '${agentId}' nesta camada.`,
    );
  }
  const parsed = AgentDefinitionSchema.safeParse(snapshot);
  if (!parsed.success) {
    throw new GovernanceError("ENTRADA_INVALIDA", `canonicalSnapshot inválido: ${parsed.error.issues[0]?.message ?? ""}`);
  }
  if (parsed.data.id !== agentId) {
    throw new GovernanceError("ENTRADA_INVALIDA", "canonicalSnapshot.id deve ser igual ao agentId.");
  }
  return {
    definition: { id: agentId, status: "inativo" },
    identidade: identidadeDe(parsed.data),
    origin: isCanonicalAgentId(agentId) ? "canonical_override" : "modelo_override",
  };
}

/** Restaurar um tombstone: o ajuste volta a valer com status herdado; sem ajuste, o registro some. */
function prepararRestauracao(atual: AgenteDinamicoRecord): { definition: DefinicaoRegistro; remover: boolean } {
  const definition: DefinicaoRegistro = { ...clone(atual.definition), id: atual.agentId };
  delete definition.status;
  const semAjuste =
    camposDoAjuste(definition).length === 0 &&
    (secoesDoAjuste(atual.trainingConfig).length === 0 || treinamentoLegadoVazio(atual.trainingConfig));
  return { definition, remover: semAjuste };
}

// ---- Pedidos de Agente: validação compartilhada ----------------------------
const PEDIDO_DESCRICAO_MAX = 2000;
const PEDIDO_MOTIVO_MAX = 1000;
const PEDIDOS_LIMIT_DEFAULT = 100;
const PEDIDOS_LIMIT_MAX = 500;
const PEDIDO_CANAIS = new Set(["whatsapp_dm", "whatsapp_group", "admin_web"]);

function textoOpcional(value: unknown, campo: string, max = NOME_MAX): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > max) {
    throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser texto de até ${max} caracteres.`);
  }
  return value.trim() || null;
}

function validarNovoPedido(input: CriarPedidoAgenteInput) {
  if (!input || typeof input !== "object") throw new GovernanceError("ENTRADA_INVALIDA", "Entrada ausente.");
  const descricao = typeof input.descricao === "string" ? input.descricao.trim() : "";
  if (descricao.length < 3 || descricao.length > PEDIDO_DESCRICAO_MAX) {
    throw new GovernanceError("ENTRADA_INVALIDA", `descricao deve ter entre 3 e ${PEDIDO_DESCRICAO_MAX} caracteres.`);
  }
  if (!PEDIDO_CANAIS.has(input.canal)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "canal deve ser whatsapp_dm, whatsapp_group ou admin_web.");
  }
  return {
    descricao,
    canal: input.canal,
    solicitanteUsuarioId: assertAtor(input.solicitanteUsuarioId, "solicitanteUsuarioId"),
    solicitanteNome: textoOpcional(input.solicitanteNome, "solicitanteNome"),
    solicitanteTelefone: textoOpcional(input.solicitanteTelefone, "solicitanteTelefone", 40),
    chatId: textoOpcional(input.chatId, "chatId", 200),
    sessionId: textoOpcional(input.sessionId, "sessionId", 200),
    correlationId: textoOpcional(input.correlationId, "correlationId", 200),
  };
}

/** Patch de atendimento de um pedido; valida a transição de status e o motivo da recusa. */
function prepararAtualizacaoPedido(atual: PedidoAgenteRecord, patch: AtualizarPedidoAgentePatch) {
  if (!patch || typeof patch !== "object") throw new GovernanceError("ENTRADA_INVALIDA", "Patch ausente.");
  const para = patch.status ?? atual.status;
  if (!PedidoAgenteStatusSchema.safeParse(para).success) {
    throw new GovernanceError("ENTRADA_INVALIDA", "status deve ser novo, em_analise, atendido ou recusado.");
  }
  if (!transicaoPedidoPermitida(atual.status, para)) {
    throw new GovernanceError("CONFLITO", `O pedido já está '${atual.status}' e não pode voltar para '${para}'.`);
  }
  const motivo = patch.motivo !== undefined ? textoOpcional(patch.motivo, "motivo", PEDIDO_MOTIVO_MAX) : atual.motivo;
  if (para === "recusado" && (motivo ?? "").length < 3) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Recusar um pedido exige o motivo.");
  }
  const agenteId = patch.agenteId !== undefined ? textoOpcional(patch.agenteId, "agenteId", 64) : atual.agenteId;
  const agenteEscopo = patch.agenteEscopo !== undefined ? (patch.agenteEscopo === null ? null : lerEscopo(patch.agenteEscopo)) : atual.agenteEscopo;
  let avisoStatus = atual.avisoStatus;
  if (patch.avisoStatus !== undefined) {
    if (patch.avisoStatus !== null && !PedidoAvisoStatusSchema.safeParse(patch.avisoStatus).success) {
      throw new GovernanceError("ENTRADA_INVALIDA", "avisoStatus deve ser enviado ou pendente.");
    }
    avisoStatus = patch.avisoStatus;
  }
  let avisoEm = atual.avisoEm;
  if (patch.avisoEm !== undefined) {
    if (patch.avisoEm !== null && Number.isNaN(Date.parse(patch.avisoEm))) {
      throw new GovernanceError("ENTRADA_INVALIDA", "avisoEm deve ser uma data ISO-8601.");
    }
    avisoEm = patch.avisoEm === null ? null : new Date(patch.avisoEm).toISOString();
  }
  return {
    status: para,
    motivo,
    agenteId,
    agenteEscopo,
    avisoStatus,
    avisoEm,
    ator: assertAtor(patch.atorUserId),
  };
}

function limitePedidos(limit: number | undefined): number {
  const n = limit ?? PEDIDOS_LIMIT_DEFAULT;
  return Math.max(1, Math.min(PEDIDOS_LIMIT_MAX, Math.trunc(n)));
}

function assertExclusaoPermitida(agentId: string): void {
  assertTexto(agentId, "agentId", 2);
  if (isStructuralAgentId(agentId)) {
    throw new GovernanceError(
      "AGENTE_ESTRUTURAL_PROTEGIDO",
      `O agente '${agentId}' é estrutural (Nível 0) e não pode ser apagado. Você pode ajustar apenas o treinamento dele.`,
    );
  }
}

function erroDiretorComSubordinados(agentId: string, subordinados: string[]): GovernanceError {
  return new GovernanceError(
    "CONFLITO",
    `O Diretor '${agentId}' ainda tem subagentes vigentes (${subordinados.join(", ")}). Mova ou apague-os antes.`,
  );
}

/** Nova versão de POP = versão vigente mais recente ⊕ alterações. */
function prepararNovaVersaoSkill(skillName: string, base: SkillDinamicaRecord, input: UpdateSkillDinamicaInput) {
  if (!input || typeof input !== "object") throw new GovernanceError("ENTRADA_INVALIDA", "Entrada ausente.");
  if (input.frontmatter !== undefined && input.frontmatter?.name !== skillName) {
    throw new GovernanceError("ENTRADA_INVALIDA", `frontmatter.name deve permanecer '${skillName}'.`);
  }
  const dados = validarSkillDinamica({
    frontmatter: input.frontmatter ?? clone(base.frontmatter),
    instructions: input.instructions ?? base.instructions,
    references: input.references ?? clone(base.referencesJson),
    status: input.status ?? base.status,
    criadoPor: input.criadoPor,
    notaVersao: input.notaVersao,
    escopo: base.escopo,
  });
  if (dados.frontmatter.name !== skillName) {
    throw new GovernanceError("ENTRADA_INVALIDA", `frontmatter.name deve permanecer '${skillName}'.`);
  }
  return dados;
}

/** `ativo` exige aprovador identificado com Nível 4 efetivo (recalculado, nunca confiado). */
async function aprovarSeAtivo(
  store: GovernanceStore,
  status: StatusDinamico | null,
  aprovador: AprovadorRef | undefined,
  organizationId: string,
): Promise<string | null> {
  if (status !== "ativo") return null;
  if (!aprovador) {
    throw new GovernanceError(
      "NIVEL_INSUFICIENTE",
      `Publicar como 'ativo' exige Aprovação Humana de Nível de Permissão ${NIVEL_APROVACAO_SANDBOX}.`,
    );
  }
  await exigirNivelEfetivo(store, aprovador, organizationId, NIVEL_APROVACAO_SANDBOX);
  return aprovador.userId;
}

function erroCorrida(): GovernanceError {
  return new GovernanceError("CONFLITO", "O registro mudou durante a operação; tente novamente.");
}

function validarAgendamento(input: CreateAgendamentoInput) {
  assertTexto(input.agentId, "agentId", 2);
  assertCronExpr(input.cronExpr);
  const timezone = input.timezone ?? "America/Sao_Paulo";
  assertTimezone(timezone);
  return {
    agentId: input.agentId,
    sopId: input.sopId ?? null,
    cronExpr: input.cronExpr.trim(),
    timezone,
    payload: input.payload ?? {},
    ativo: input.ativo ?? true,
  };
}

/** Só rotina liberada tem ocorrência a perder, e cada ocorrência é tratada uma vez. */
function aindaNaoTratada(rotina: AgendamentoOrgRecord, ocorrencia: Date): boolean {
  const base = rotinaValeDepoisDe(rotina);
  return rotina.modoEnvio !== "bloqueada" && base !== null && ocorrencia.getTime() > Date.parse(base);
}

/** Início (UTC) do minuto de `at`: fronteira da deduplicação do agendador. */
function inicioDoMinuto(at: Date): Date {
  return new Date(Math.floor(at.getTime() / 60_000) * 60_000);
}

function validarAudit(input: AppendAuditLogInput) {
  assertTexto(input.correlationId, "correlationId");
  assertTexto(input.eventType, "eventType", 3);
  if (input.userId != null) assertUuid(input.userId, "userId");
  return {
    correlationId: input.correlationId,
    userId: input.userId ?? null,
    agentId: input.agentId ?? null,
    sopId: input.sopId ?? null,
    eventType: input.eventType,
    payload: input.payload ?? {},
  };
}

function limiteAudit(limit: number | undefined): number {
  const n = limit ?? AUDIT_LIMIT_DEFAULT;
  return Math.max(1, Math.min(AUDIT_LIMIT_MAX, Math.trunc(n)));
}

const SESSAO_STATUS = new Set<SessaoWahaStatus>(["STOPPED", "STARTING", "SCAN_QR_CODE", "WORKING", "FAILED"]);
function assertSessaoStatus(status: unknown): asserts status is SessaoWahaStatus {
  if (!SESSAO_STATUS.has(status as SessaoWahaStatus)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "status de sessão WAHA inválido.");
  }
}

function assertStatusDinamico(status: unknown): asserts status is StatusDinamico {
  if (status !== "sandbox" && status !== "ativo" && status !== "inativo") {
    throw new GovernanceError("ENTRADA_INVALIDA", "status deve ser sandbox, ativo ou inativo.");
  }
}

const clone = <T>(v: T): T => structuredClone(v);

// ---- Conversas do Playground (regras compartilhadas) -----------------------
const LIMITE_EVENTOS_TURNO = 2_000;
const LIMITE_TITULO_AUTOMATICO = 80;

function assertOperador(operadorId: unknown): asserts operadorId is string {
  if (typeof operadorId !== "string" || operadorId.length < 1 || operadorId.length > 128) {
    throw new GovernanceError("ENTRADA_INVALIDA", "operadorId inválido.");
  }
}

function validarTituloConversa(titulo: unknown): string {
  if (typeof titulo !== "string" || titulo.trim().length < 1 || titulo.trim().length > 120) {
    throw new GovernanceError("ENTRADA_INVALIDA", "titulo deve ter entre 1 e 120 caracteres.");
  }
  return titulo.trim();
}

/** Primeira linha da primeira mensagem, truncada — título automático da conversa. */
export function tituloAutomaticoConversa(texto: string): string {
  const linha = texto.replace(/\s+/g, " ").trim() || "Conversa sem título";
  return linha.length > LIMITE_TITULO_AUTOMATICO ? `${linha.slice(0, LIMITE_TITULO_AUTOMATICO - 1).trimEnd()}…` : linha;
}

function validarTurnoPlayground(input: RegistrarTurnoPlaygroundInput): RegistrarTurnoPlaygroundInput {
  assertUuid(input.conversaId, "conversaId");
  assertOperador(input.operadorId);
  if (input.personaUserId !== null) assertUuid(input.personaUserId, "personaUserId");
  if (input.targetOrganizationId !== null) assertUuid(input.targetOrganizationId, "targetOrganizationId");
  assertTexto(input.texto, "texto");
  assertTexto(input.alvo, "alvo");
  if (!["whatsapp_dm", "whatsapp_group"].includes(input.canal)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "canal inválido.");
  }
  if (!["ok", "erro", "interrompido"].includes(input.estado)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "estado do turno inválido.");
  }
  if (Number.isNaN(new Date(input.enviadoEm).getTime())) {
    throw new GovernanceError("ENTRADA_INVALIDA", "enviadoEm inválido.");
  }
  const sessoes: Record<string, string> = {};
  for (const [chave, valor] of Object.entries(input.sessoes ?? {})) {
    if (typeof valor === "string" && valor.length > 0) sessoes[chave] = valor;
  }
  return {
    ...input,
    personaNome: input.personaNome.trim() || "Persona",
    sessoes,
    eventos: input.eventos.slice(0, LIMITE_EVENTOS_TURNO),
    duracaoMs: input.duracaoMs === null ? null : Math.max(0, Math.round(input.duracaoMs)),
  };
}

function erroConversaNaoEncontrada(): GovernanceError {
  return new GovernanceError("NAO_ENCONTRADO", "Conversa do Playground não encontrada.");
}

function limiteConversas(limit: number | undefined): number {
  return Math.min(Math.max(Math.trunc(limit ?? 100), 1), 500);
}

// ---- Migration 0003: validação compartilhada ---------------------------------
type UsuarioPatchNormalizado = {
  nome?: string;
  telefoneWhatsapp?: string;
  email?: string | null;
  ativo?: boolean;
  authUserId?: string | null;
};

function assertObjeto(value: unknown, campo: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser um objeto.`);
  }
}

function assertBooleano(value: unknown, campo: string): asserts value is boolean {
  if (typeof value !== "boolean") throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser booleano.`);
}

/** `auth_user_id` sempre em minúsculas (forma canônica do tipo uuid no Postgres). */
function normalizarAuthUserId(value: unknown): string {
  assertUuid(value, "authUserId");
  return value.toLowerCase();
}

/** Campos presentes no patch (`undefined` = não alterar). */
function camposDoPatch(patch: object): string[] {
  return Object.entries(patch)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k)
    .sort();
}

function validarPatchUsuario(patch: UpdateUsuarioPatch): UsuarioPatchNormalizado {
  assertObjeto(patch as unknown, "patch");
  const out: UsuarioPatchNormalizado = {};
  if (patch.nome !== undefined) {
    assertTexto(patch.nome, "nome", 2);
    out.nome = patch.nome.trim();
  }
  if (patch.telefoneWhatsapp !== undefined) {
    if (typeof patch.telefoneWhatsapp !== "string") {
      throw new GovernanceError("ENTRADA_INVALIDA", "Telefone WhatsApp inválido (esperado 10 a 15 dígitos).");
    }
    out.telefoneWhatsapp = normalizarTelefone(patch.telefoneWhatsapp);
  }
  if (patch.email !== undefined) {
    if (patch.email !== null && typeof patch.email !== "string") {
      throw new GovernanceError("ENTRADA_INVALIDA", "email deve ser texto ou null.");
    }
    out.email = patch.email?.trim() || null;
  }
  if (patch.ativo !== undefined) {
    assertBooleano(patch.ativo, "ativo");
    out.ativo = patch.ativo;
  }
  if (patch.authUserId !== undefined) {
    out.authUserId = patch.authUserId === null ? null : normalizarAuthUserId(patch.authUserId);
  }
  return out;
}

/** Mescla o patch na Concessão atual e revalida a forma completa (mesmo schema da criação). */
function prepararPatchConcessao(
  atual: ConcessaoFerramentaRecord,
  patch: UpdateConcessaoPatch,
): { record: ConcessaoFerramentaRecord; campos: string[] } {
  assertObjeto(patch as unknown, "patch");
  if (patch.secret !== undefined) assertTexto(patch.secret, "secret");
  // endpointUrl: undefined mantém; null limpa; string substitui.
  const endpointUrl = patch.endpointUrl === undefined ? atual.endpointUrl : (patch.endpointUrl ?? undefined);
  const parsed = ConcessaoFerramentaSchema.safeParse({
    id: atual.id,
    organizationId: atual.organizationId,
    agentId: patch.agentId !== undefined ? patch.agentId : atual.agentId,
    toolKey: atual.toolKey,
    nome: typeof patch.nome === "string" ? patch.nome.trim() : (patch.nome ?? atual.nome),
    tipo: patch.tipo ?? atual.tipo,
    modo: patch.modo ?? atual.modo,
    minNivelPermissao: patch.minNivelPermissao ?? atual.minNivelPermissao,
    ...(endpointUrl !== undefined ? { endpointUrl } : {}),
    capabilities: patch.capabilities ?? atual.capabilities,
    config: patch.config ?? atual.config,
    ativa: patch.ativa ?? atual.ativa,
  });
  if (!parsed.success) {
    throw new GovernanceError("ENTRADA_INVALIDA", `Concessão inválida: ${parsed.error.issues[0]?.message ?? ""}`);
  }
  return {
    record: { ...parsed.data, hasSecret: atual.hasSecret || patch.secret !== undefined },
    campos: camposDoPatch(patch),
  };
}

const MODOS_ENVIO_ROTINA: readonly ModoEnvioRotina[] = ["bloqueada", "simulacao", "real"];

function prepararModoEnvio(modo: ModoEnvioRotina, autorId: string | null) {
  if (!MODOS_ENVIO_ROTINA.includes(modo)) throw new GovernanceError("ENTRADA_INVALIDA", "Modo de envio da rotina inválido.");
  return { modoEnvio: modo, modoAlteradoPor: autorId ?? "dev" };
}

const SEM_LIBERACAO = { versaoLiberada: null, areaLiberada: null } as const;

/** Versão e área gravadas na liberação; recusa se a pessoa revisou outra versão. */
function prepararLiberacao(
  rotina: AgendamentoOrgRecord,
  modo: ModoEnvioRotina,
  estado: EstadoDestinoRotina,
  opcoes: AlterarModoEnvioOpcoes,
  sessaoDaOrganizacao: boolean,
): { versaoLiberada: string | null; areaLiberada: string | null } {
  if (modo === "bloqueada") return SEM_LIBERACAO;
  const areaLiberada = opcoes.area ?? null;
  const versaoLiberada = versaoDaRotina(rotina, estado, areaLiberada);
  if (opcoes.versao !== undefined && opcoes.versao !== versaoLiberada) {
    throw new GovernanceError("CONFLITO", "A rotina ou o destino dela mudou depois da sua revisão. Confira de novo antes de liberar.");
  }
  const problema = problemaDoDestino(rotina.payload, estado, sessaoDaOrganizacao);
  if (problema) throw new GovernanceError("ENTRADA_INVALIDA", problema);
  return { versaoLiberada, areaLiberada };
}

/** Volta para `bloqueada` sem ação direta de uma pessoa na rotina. */
function prepararRebaixamento(atual: AgendamentoOrgRecord, detalhe: Record<string, unknown>) {
  const audit = auditModoEnvio(atual, "bloqueada", null);
  return {
    mudanca: { modoEnvio: "bloqueada" as const, modoAlteradoPor: "sistema", ...SEM_LIBERACAO },
    audit: { ...audit, payload: { ...audit.payload, autor: "sistema", ...detalhe } },
  };
}

/** Recusa da reserva que também devolve a rotina para `bloqueada`. O clique só é recusado. */
function rebaixaNaReserva(origem: ReservarExecucaoInput["origem"], motivo: string | null): Record<string, unknown> | null {
  if (origem !== "automatica") return null;
  if (motivo === "desatualizada") return { motivo: "liberacao_desatualizada" };
  return motivo === "destino_invalido" ? { motivo } : null;
}

/** Campos do grupo que mudam quem recebe ou por qual número. O nome não muda o destino. */
const CAMPOS_DESTINO_GRUPO = ["sessionId", "ativo", "areas", "todasAreas"] as const;
const mudaDestino = (dados: UpdateGrupoWhatsappPatch): boolean => CAMPOS_DESTINO_GRUPO.some((c) => dados[c] !== undefined);

const mudaDestinoPrivado = (dados: UpdateUsuarioPatch): boolean => dados.telefoneWhatsapp !== undefined || dados.ativo !== undefined;

/** Área gravada no registro do agente, na mesma regra do servidor (Diretor = a própria área). */
const areaDoRegistro = (a: Pick<AgenteDinamicoRecord, "agentId" | "tier" | "parentDirectorId">): string =>
  (a.tier === 1 ? a.agentId : a.parentDirectorId) ?? "";

function auditModoEnvio(anterior: AgendamentoOrgRecord, novo: ModoEnvioRotina, autorId: string | null): AppendAuditLogInput {
  return {
    correlationId: `governance:${anterior.id}`,
    userId: autorId,
    eventType: "agendamento.modo_alterado",
    agentId: anterior.agentId,
    sopId: anterior.sopId,
    payload: { agendamentoId: anterior.id, autor: autorId ?? "dev", anterior: anterior.modoEnvio, novo },
  };
}

/** Área revisada na liberação, enquanto o agente for o mesmo. `null` = o banco não sabe a área aqui. */
const areaConhecida = (atual: AgendamentoOrgRecord, dados: { agentId: string }): string | null => (dados.agentId === atual.agentId ? atual.areaLiberada : null);

/** Recusa rotina que aponta para fora da Organização. Pausar uma antiga continua permitido. */
function assertDestinoDaOrganizacao(
  atual: AgendamentoOrgRecord | null,
  dados: { ativo: boolean; payload: Record<string, unknown> },
  estado: EstadoDestinoRotina,
  sessaoDaOrganizacao: boolean,
): void {
  if (atual && !dados.ativo && isDeepStrictEqual(atual.payload ?? {}, dados.payload)) return;
  const problema = problemaDoDestino(dados.payload, estado, sessaoDaOrganizacao);
  if (problema) throw new GovernanceError("ENTRADA_INVALIDA", problema);
}

const CAMPOS_SENSIVEIS_ROTINA = ["agentId", "sopId", "cronExpr", "timezone", "payload"] as const;

/** Compara valores, não presença: o formulário reenvia todos os campos. `null` = o modo de envio não muda. */
function prepararBloqueioPorEdicao(
  atual: AgendamentoOrgRecord,
  dados: ReturnType<typeof prepararPatchAgendamento>,
  autorId: string | null,
) {
  const campos = CAMPOS_SENSIVEIS_ROTINA.filter((campo) => !isDeepStrictEqual(atual[campo], dados[campo]));
  if (atual.modoEnvio === "bloqueada" || campos.length === 0) return null;
  const audit = auditModoEnvio(atual, "bloqueada", autorId);
  return { mudanca: { ...prepararModoEnvio("bloqueada", autorId), ...SEM_LIBERACAO }, audit: { ...audit, payload: { ...audit.payload, campos } } };
}

function prepararPatchAgendamento(atual: AgendamentoOrgRecord, patch: UpdateAgendamentoPatch) {
  assertObjeto(patch as unknown, "patch");
  if (patch.payload !== undefined) assertObjeto(patch.payload as unknown, "payload");
  if (patch.ativo !== undefined) assertBooleano(patch.ativo, "ativo");
  return validarAgendamento({
    agentId: patch.agentId ?? atual.agentId,
    sopId: patch.sopId !== undefined ? patch.sopId : atual.sopId,
    cronExpr: patch.cronExpr ?? atual.cronExpr,
    timezone: patch.timezone ?? atual.timezone,
    payload: patch.payload ?? atual.payload,
    ativo: patch.ativo ?? atual.ativo,
  });
}

// ---- Migration 0004: CRUD completo (validação compartilhada) ------------------
const NOME_MAX = 160;
const UNIDADE_TIPOS = new Set<string>(["fazenda", "fabrica", "filial", "holding"]);
const RISK_PROFILES = new Set<string>(["internal", "farm", "commercial"]);
/** Status de Tela Vermelha ainda pendente de decisão (`TelaVermelhaStatus`). */
const TELA_VERMELHA_PENDENTE: TelaVermelhaStatus = "aberta";

function assertNome(value: unknown, campo = "nome", max = NOME_MAX): asserts value is string {
  if (typeof value !== "string" || value.trim().length < 2 || value.trim().length > max) {
    throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ter de 2 a ${max} caracteres.`);
  }
}

/** Objeto JSON "plano" (literal), nunca array, null, Date, Map etc. */
function assertObjetoPlano(value: unknown, campo: string): asserts value is Record<string, unknown> {
  assertObjeto(value, campo);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser um objeto simples (JSON).`);
  }
}

/** Campos imutáveis informados no patch => ENTRADA_INVALIDA (defesa além do Zod `.strict()` do servidor). */
function rejeitarImutaveis(patch: object, imutaveis: readonly string[]): void {
  for (const campo of imutaveis) {
    if ((patch as Record<string, unknown>)[campo] !== undefined) {
      throw new GovernanceError("ENTRADA_INVALIDA", `${campo} é imutável.`);
    }
  }
}

/** Patch sem nenhum campo => ENTRADA_INVALIDA. Devolve os campos alterados (ordenados). */
function exigirCampos(dados: object): string[] {
  const campos = camposDoPatch(dados);
  if (campos.length === 0) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Informe ao menos um campo para atualizar.");
  }
  return campos;
}

function validarPatchOrganizacao(patch: UpdateOrganizacaoPatch): { dados: UpdateOrganizacaoPatch; campos: string[] } {
  assertObjeto(patch as unknown, "patch");
  rejeitarImutaveis(patch, ["id", "slug", "tipo"]);
  const dados: UpdateOrganizacaoPatch = {};
  if (patch.nome !== undefined) {
    assertNome(patch.nome);
    dados.nome = patch.nome.trim();
  }
  if (patch.ativa !== undefined) {
    assertBooleano(patch.ativa, "ativa");
    dados.ativa = patch.ativa;
  }
  if (patch.parametrosMetodologia !== undefined) {
    assertObjetoPlano(patch.parametrosMetodologia as unknown, "parametrosMetodologia");
    dados.parametrosMetodologia = clone(patch.parametrosMetodologia);
  }
  return { dados, campos: exigirCampos(dados) };
}

/** Desativar a Organização `interna` (raiz das Carteiras) trancaria toda a plataforma. */
function assertOrganizacaoEditavel(org: Pick<OrganizacaoRecord, "tipo">, dados: UpdateOrganizacaoPatch): void {
  if (org.tipo === "interna" && dados.ativa === false) {
    throw new GovernanceError(
      "ORGANIZACAO_INTERNA_PROTEGIDA",
      "A Organização interna não pode ser desativada: ela é a raiz das Carteiras e do acesso à plataforma.",
    );
  }
}

/** Payload de auditoria da Organização: de `parametrosMetodologia`, apenas as chaves. */
function auditPatchOrganizacao(organizationId: string, dados: UpdateOrganizacaoPatch, campos: string[]) {
  return {
    organizationId,
    campos,
    ...(dados.nome !== undefined ? { nome: dados.nome } : {}),
    ...(dados.ativa !== undefined ? { ativa: dados.ativa } : {}),
    ...(dados.parametrosMetodologia !== undefined
      ? { parametrosMetodologiaChaves: Object.keys(dados.parametrosMetodologia).sort() }
      : {}),
  };
}

function erroInternaProtegida(): GovernanceError {
  return new GovernanceError(
    "ORGANIZACAO_INTERNA_PROTEGIDA",
    "A Organização interna não pode ser apagada: ela é a raiz das Carteiras e do acesso à plataforma.",
  );
}

function validarPatchUnidade(patch: UpdateUnidadePatch): { dados: UpdateUnidadePatch; campos: string[] } {
  assertObjeto(patch as unknown, "patch");
  const dados: UpdateUnidadePatch = {};
  if (patch.nome !== undefined) {
    assertNome(patch.nome);
    dados.nome = patch.nome.trim();
  }
  if (patch.tipo !== undefined) {
    if (!UNIDADE_TIPOS.has(patch.tipo as string)) {
      throw new GovernanceError("ENTRADA_INVALIDA", "tipo de Unidade inválido.");
    }
    dados.tipo = patch.tipo;
  }
  if (patch.ativa !== undefined) {
    assertBooleano(patch.ativa, "ativa");
    dados.ativa = patch.ativa;
  }
  return { dados, campos: exigirCampos(dados) };
}

/** Escopo de Papel contém a Unidade (comparação sem diferenciar maiúsculas, como o tipo uuid). */
function papelReferenciaUnidade(p: Pick<PapelRecord, "unidadeIds">, unidadeId: string): boolean {
  const alvo = unidadeId.toLowerCase();
  return p.unidadeIds.some((u) => u.toLowerCase() === alvo);
}

function erroUnidadeReferenciada(grupos: number, papeisComEscopo: number): GovernanceError {
  const itens = [
    grupos > 0 ? `${grupos} grupo(s) WhatsApp` : null,
    papeisComEscopo > 0 ? `${papeisComEscopo} Papel(is) com escopo nesta Unidade` : null,
  ].filter((x): x is string => x !== null);
  return new GovernanceError(
    "CONFLITO",
    `A Unidade ainda é referenciada por ${itens.join(" e ")}. Remova as referências (ou desative a Unidade) antes de apagar.`,
  );
}

function assertListaUuid(value: unknown, campo: string): asserts value is string[] {
  if (!Array.isArray(value)) throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser uma lista.`);
  value.forEach((v) => assertUuid(v, `${campo}[]`));
}

function validarPatchPapel(patch: UpdatePapelPatch): { dados: UpdatePapelPatch; campos: string[] } {
  assertObjeto(patch as unknown, "patch");
  const dados: UpdatePapelPatch = {};
  if (patch.nome !== undefined) {
    // Mesma regra de `validarPapel` (criação).
    assertTexto(patch.nome, "nome", 2);
    dados.nome = patch.nome.trim();
  }
  if (patch.nivelPermissao !== undefined) {
    assertNivel(patch.nivelPermissao, "nivelPermissao");
    dados.nivelPermissao = patch.nivelPermissao;
  }
  if (patch.unidadeIds !== undefined) {
    assertListaUuid(patch.unidadeIds, "unidadeIds");
    dados.unidadeIds = [...patch.unidadeIds];
  }
  if (patch.centroCustoIds !== undefined) {
    assertListaUuid(patch.centroCustoIds, "centroCustoIds");
    dados.centroCustoIds = [...patch.centroCustoIds];
  }
  return { dados, campos: exigirCampos(dados) };
}

function erroPapelDuplicado(nome: string): GovernanceError {
  return new GovernanceError("CONFLITO", `Papel '${nome}' já existe nesta Organização.`);
}

function validarPatchGrupo(patch: UpdateGrupoWhatsappPatch): { dados: UpdateGrupoWhatsappPatch; campos: string[] } {
  assertObjeto(patch as unknown, "patch");
  rejeitarImutaveis(patch, ["wahaGroupId"]);
  const dados: UpdateGrupoWhatsappPatch = {};
  if (patch.nome !== undefined) {
    assertNome(patch.nome);
    dados.nome = patch.nome.trim();
  }
  if (patch.unidadeId !== undefined) {
    if (patch.unidadeId !== null) assertUuid(patch.unidadeId, "unidadeId");
    dados.unidadeId = patch.unidadeId;
  }
  if (patch.sessionId !== undefined) {
    // Mesma regra de `registrarGrupoWhatsapp` (criação).
    assertTexto(patch.sessionId, "sessionId", 2);
    dados.sessionId = patch.sessionId;
  }
  if (patch.ativo !== undefined) {
    assertBooleano(patch.ativo, "ativo");
    dados.ativo = patch.ativo;
  }
  Object.assign(dados, validarConfiguracaoGrupo(patch));
  if (patch.numeroEAdmin !== undefined) {
    assertBooleano(patch.numeroEAdmin, "numeroEAdmin");
    dados.numeroEAdmin = patch.numeroEAdmin;
  }
  if (patch.configuradoPor !== undefined) {
    dados.configuradoPor = textoOpcional(patch.configuradoPor, "configuradoPor", 200);
  }
  if (patch.apresentacaoEnviadaEm !== undefined) {
    if (patch.apresentacaoEnviadaEm !== null && Number.isNaN(Date.parse(patch.apresentacaoEnviadaEm))) {
      throw new GovernanceError("ENTRADA_INVALIDA", "apresentacaoEnviadaEm deve ser uma data ISO-8601.");
    }
    dados.apresentacaoEnviadaEm = patch.apresentacaoEnviadaEm;
  }
  return { dados, campos: exigirCampos(dados) };
}

// ---- Grupos de Área (migration 0011, ADR-0015) --------------------------------
const AREA_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;
const PARTICIPANTE_RE = /^[^@\s]{3,64}@(s\.whatsapp\.net|lid|c\.us)$/;
const PAPEIS_PARTICIPANTE: readonly PapelParticipanteWhatsapp[] = ["membro", "admin", "superadmin"];

/** Áreas (ids de Diretores), "todas" e o Nível de quem não está cadastrado (0 a 2). */
function validarConfiguracaoGrupo(input: {
  areas?: unknown;
  todasAreas?: unknown;
  nivelNaoCadastrado?: unknown;
}): { areas?: string[]; todasAreas?: boolean; nivelNaoCadastrado?: number } {
  const out: { areas?: string[]; todasAreas?: boolean; nivelNaoCadastrado?: number } = {};
  if (input.areas !== undefined) {
    if (!Array.isArray(input.areas)) throw new GovernanceError("ENTRADA_INVALIDA", "areas deve ser uma lista.");
    const areas: string[] = [];
    for (const a of input.areas) {
      const id = typeof a === "string" ? a.trim() : "";
      if (!AREA_ID_RE.test(id)) throw new GovernanceError("ENTRADA_INVALIDA", "Área inválida.");
      if (!areas.includes(id)) areas.push(id);
    }
    if (areas.length > 50) throw new GovernanceError("ENTRADA_INVALIDA", "Um grupo atende no máximo 50 Áreas.");
    out.areas = areas;
  }
  if (input.todasAreas !== undefined) {
    assertBooleano(input.todasAreas, "todasAreas");
    out.todasAreas = input.todasAreas;
  }
  if (input.nivelNaoCadastrado !== undefined) {
    const n = input.nivelNaoCadastrado;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 2) {
      throw new GovernanceError("ENTRADA_INVALIDA", "O Nível de quem não está cadastrado vai de 0 a 2.");
    }
    out.nivelNaoCadastrado = n;
  }
  return out;
}

/** Configurado = ao menos uma Área, ou todas (espelha `grupos_whatsapp_configuracao_check`). */
function assertGrupoConfiguravel(areas: readonly string[], todasAreas: boolean): void {
  if (!todasAreas && areas.length === 0) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Escolha ao menos uma Área ou marque Todas.");
  }
}

function normalizarParticipante(
  input: ParticipanteWhatsappInput,
): Pick<ParticipanteWhatsappRecord, "participante" | "telefone" | "nome" | "papel"> {
  assertObjeto(input as unknown, "participante");
  const participante = typeof input.participante === "string" ? input.participante.trim() : "";
  if (!PARTICIPANTE_RE.test(participante)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Participante inválido (use o JID ou o LID do WhatsApp).");
  }
  const bruto =
    typeof input.telefone === "string" && input.telefone.trim()
      ? input.telefone
      : participante.endsWith("@s.whatsapp.net") || participante.endsWith("@c.us")
        ? participante.split("@")[0]!
        : "";
  const digitos = bruto.replace(/\D/g, "");
  const telefone = /^[0-9]{8,15}$/.test(digitos) ? digitos : null;
  const nome = typeof input.nome === "string" && input.nome.trim() ? input.nome.trim().slice(0, 120) : null;
  const papel = input.papel ?? "membro";
  if (!PAPEIS_PARTICIPANTE.includes(papel)) throw new GovernanceError("ENTRADA_INVALIDA", "Papel no grupo inválido.");
  return { participante, telefone, nome, papel };
}

function normalizarParticipantes(
  lista: readonly ParticipanteWhatsappInput[],
): Pick<ParticipanteWhatsappRecord, "participante" | "telefone" | "nome" | "papel">[] {
  if (!Array.isArray(lista)) throw new GovernanceError("ENTRADA_INVALIDA", "participantes deve ser uma lista.");
  if (lista.length > 1100) throw new GovernanceError("ENTRADA_INVALIDA", "Grupo com participantes demais.");
  const porId = new Map<string, Pick<ParticipanteWhatsappRecord, "participante" | "telefone" | "nome" | "papel">>();
  for (const item of lista) {
    const p = normalizarParticipante(item);
    porId.set(p.participante, p);
  }
  return [...porId.values()];
}

function validarKitItens(itens: unknown): KitItem[] {
  const r = KitItemSchema.array().max(12).safeParse(itens);
  if (!r.success) throw new GovernanceError("ENTRADA_INVALIDA", "Itens do kit inválidos.");
  return r.data;
}

function validarKitPatch(patch: AtualizarKitWhatsappPatch): AtualizarKitWhatsappPatch {
  assertObjeto(patch as unknown, "patch");
  const dados: AtualizarKitWhatsappPatch = {};
  if (patch.status !== undefined) {
    if (!KitStatusSchema.safeParse(patch.status).success) throw new GovernanceError("ENTRADA_INVALIDA", "Status do kit inválido.");
    dados.status = patch.status;
  }
  if (patch.itens !== undefined) dados.itens = validarKitItens(patch.itens);
  for (const campo of ["proximoEm", "processandoAte"] as const) {
    const v = patch[campo];
    if (v === undefined) continue;
    if (v !== null && Number.isNaN(Date.parse(v))) throw new GovernanceError("ENTRADA_INVALIDA", `${campo} deve ser uma data ISO-8601.`);
    dados[campo] = v;
  }
  return dados;
}

function prepararConfiguracaoNovoGrupo(input: RegistrarGrupoWhatsappInput): {
  campos: Pick<GrupoWhatsappRecord, "areas" | "todasAreas" | "nivelNaoCadastrado" | "numeroEAdmin" | "configuradoPor">;
  configurado: boolean;
} {
  const cfg = validarConfiguracaoGrupo(input);
  const areas = cfg.areas ?? [];
  const todasAreas = cfg.todasAreas ?? false;
  const configurado = todasAreas || areas.length > 0;
  if (input.numeroEAdmin !== undefined) assertBooleano(input.numeroEAdmin, "numeroEAdmin");
  return {
    campos: {
      areas,
      todasAreas,
      nivelNaoCadastrado: cfg.nivelNaoCadastrado ?? 0,
      numeroEAdmin: input.numeroEAdmin ?? false,
      configuradoPor: configurado ? textoOpcional(input.configuradoPor ?? null, "configuradoPor", 200) : null,
    },
    configurado,
  };
}

/** `123456789012345@lid` (sem o sufixo de aparelho `:12`), ou `null`. */
function normalizarLid(value: string | null): string | null {
  if (value === null) return null;
  const lid = String(value).trim().replace(/:\d+(?=@)/, "");
  if (!/^[0-9]{5,25}@lid$/.test(lid)) throw new GovernanceError("ENTRADA_INVALIDA", "LID inválido.");
  return lid;
}

function digitosTelefone(value: unknown): string {
  const digitos = typeof value === "string" ? value.replace(/\D/g, "") : "";
  if (!/^[0-9]{8,15}$/.test(digitos)) throw new GovernanceError("ENTRADA_INVALIDA", "Telefone inválido.");
  return digitos;
}

const PESO_PAPEL_PARTICIPANTE: Record<PapelParticipanteWhatsapp, number> = { superadmin: 0, admin: 1, membro: 2 };

function ordemParticipantes(a: ParticipanteWhatsappRecord, b: ParticipanteWhatsappRecord): number {
  const nome = (p: ParticipanteWhatsappRecord) => p.nome ?? p.telefone ?? p.participante;
  return PESO_PAPEL_PARTICIPANTE[a.papel] - PESO_PAPEL_PARTICIPANTE[b.papel] || nome(a).localeCompare(nome(b), "pt-BR");
}

function assertAcaoParticipantes(acao: unknown): asserts acao is AcaoParticipantesWhatsapp {
  if (acao !== "add" && acao !== "remove" && acao !== "promote" && acao !== "demote") {
    throw new GovernanceError("ENTRADA_INVALIDA", "Ação de participantes inválida.");
  }
}

function prepararNovoKit(
  input: CriarKitWhatsappInput,
): Pick<KitWhatsappRecord, "unidadeId" | "nivelNaoCadastrado" | "administradores" | "solicitadoPor" | "itens"> {
  assertObjeto(input as unknown, "kit");
  const unidadeId = input.unidadeId ?? null;
  if (unidadeId !== null) assertUuid(unidadeId, "unidadeId");
  const nivelNaoCadastrado = validarConfiguracaoGrupo({ nivelNaoCadastrado: input.nivelNaoCadastrado ?? 0 }).nivelNaoCadastrado ?? 0;
  const administradores = [...new Set((input.administradores ?? []).map(digitosTelefone))];
  if (administradores.length > 10) throw new GovernanceError("ENTRADA_INVALIDA", "No máximo 10 administradores.");
  const itens = validarKitItens(input.itens);
  if (itens.length === 0) throw new GovernanceError("ENTRADA_INVALIDA", "O kit precisa de ao menos um grupo.");
  return {
    unidadeId,
    nivelNaoCadastrado,
    administradores,
    solicitadoPor: textoOpcional(input.solicitadoPor ?? null, "solicitadoPor", 200),
    itens,
  };
}

function erroGrupoNaoEncontrado(): GovernanceError {
  return new GovernanceError("NAO_ENCONTRADO", "Grupo WhatsApp não encontrado.");
}

function erroKitNaoEncontrado(): GovernanceError {
  return new GovernanceError("NAO_ENCONTRADO", "Kit de grupos não encontrado.");
}

/** Atendimento parado há mais que isto caiu no meio: não conta como em andamento. */
const MAX_ATENDIMENTO_EM_ANDAMENTO_MS = 10 * 60_000;

function prepararFiltroAtendimentos(filtro: { desde: string; limit?: number }, agora: Date) {
  const desde = new Date(filtro.desde);
  if (Number.isNaN(desde.getTime())) throw new GovernanceError("ENTRADA_INVALIDA", "desde deve ser uma data ISO-8601.");
  const limit = Math.min(Math.max(Math.trunc(filtro.limit ?? 50) || 1, 1), 200);
  return {
    desde,
    emAndamentoDesde: new Date(agora.getTime() - MAX_ATENDIMENTO_EM_ANDAMENTO_MS),
    limit,
  };
}

type LinhaAtendimento = Pick<
  WhatsappMensagemRecord,
  | "correlationId"
  | "remetenteNome"
  | "texto"
  | "textoTranscrito"
  | "statusExecucao"
  | "agenteId"
  | "latenciaMs"
  | "eventos"
  | "enviadoEm"
> & { direcao: string };

/** Junta pedido e resposta pelo `correlationId`. A resposta gravada vale mais que o andamento que ela substitui. */
function montarAtendimentosWhatsapp(
  achadas: ReadonlyArray<{
    m: LinhaAtendimento;
    canal: AtendimentoWhatsappRecord["canal"];
    titulo: string;
  }>,
  pedidos: readonly LinhaAtendimento[],
): AtendimentoWhatsappRecord[] {
  const respondidos = new Set(achadas.filter(({ m }) => m.direcao === "outbound_agente").map(({ m }) => m.correlationId));
  return achadas
    .filter(({ m }) => m.direcao === "outbound_agente" || !respondidos.has(m.correlationId))
    .map(({ m, canal, titulo }) => {
      const pedido = pedidos.find((p) => p.correlationId === m.correlationId);
      const respondido = m.direcao === "outbound_agente";
      return {
        correlationId: m.correlationId!,
        canal,
        solicitante: pedido?.remetenteNome ?? (canal === "whatsapp_dm" ? titulo : null),
        pedido: pedido?.textoTranscrito ?? pedido?.texto ?? "",
        resposta: respondido ? m.texto : null,
        statusExecucao: m.statusExecucao,
        agenteId: m.agenteId,
        latenciaMs: m.latenciaMs,
        eventos: m.eventos,
        em: m.enviadoEm,
      };
    })
    .sort((a, b) => Date.parse(a.em) - Date.parse(b.em));
}

function limiteMensagensRecentes(limit: number | undefined): number {
  if (limit === undefined) return 20;
  if (!Number.isInteger(limit) || limit < 1) throw new GovernanceError("ENTRADA_INVALIDA", "limit inválido.");
  return Math.min(limit, 200);
}

function erroUnidadeNaoEncontrada(): GovernanceError {
  return new GovernanceError("NAO_ENCONTRADO", "Unidade não encontrada nesta Organização.");
}

function validarPatchSessao(patch: UpdateSessaoWahaPatch): { dados: UpdateSessaoWahaPatch; campos: string[] } {
  assertObjeto(patch as unknown, "patch");
  rejeitarImutaveis(patch, ["sessionName"]);
  const dados: UpdateSessaoWahaPatch = {};
  if (patch.riskProfile !== undefined) {
    if (!RISK_PROFILES.has(patch.riskProfile as string)) {
      throw new GovernanceError("ENTRADA_INVALIDA", "riskProfile deve ser internal, farm ou commercial.");
    }
    dados.riskProfile = patch.riskProfile;
  }
  if (patch.status !== undefined) {
    assertSessaoStatus(patch.status);
    dados.status = patch.status;
  }
  return { dados, campos: exigirCampos(dados) };
}

function erroSessaoNaoEncontrada(): GovernanceError {
  return new GovernanceError("NAO_ENCONTRADO", "Sessão WAHA não encontrada nesta Organização.");
}

function erroSessaoEmUso(grupos: number): GovernanceError {
  return new GovernanceError(
    "CONFLITO",
    `A sessão WAHA ainda é usada por ${grupos} grupo(s) WhatsApp. Mova ou apague os grupos antes de apagar a sessão.`,
  );
}

// ---- Provedores de IA (cofre) -------------------------------------------------
const LLM_PROVIDER_SET = new Set<string>(LLM_PROVIDERS);
const API_KEY_MIN = 8;
const API_KEY_MAX = 512;

function assertProvider(value: unknown): asserts value is LlmProviderId {
  if (typeof value !== "string" || !LLM_PROVIDER_SET.has(value)) {
    throw new GovernanceError("ENTRADA_INVALIDA", `provider deve ser um de: ${LLM_PROVIDERS.join(", ")}.`);
  }
}

/** AAD que vincula a chave cifrada à Organização e ao provedor (envelope não pode migrar de linha). */
function llmAad(organizationId: string, provider: LlmProviderId): string {
  return `llm:${organizationId}:${provider}`;
}

/**
 * Dica mascarada da chave: no máximo 6 caracteres iniciais + `…` + 4 finais, e nunca mais
 * que 1/6 da chave em cada ponta (chaves curtas revelam proporcionalmente menos).
 * Ex.: `sk-ant-api03-…-a1b2` -> `sk-ant…a1b2`.
 */
export function mascararChaveApi(apiKey: string): string {
  const k = apiKey.trim();
  const fatia = Math.floor(k.length / 6);
  const inicio = Math.min(6, fatia);
  const fim = Math.min(4, fatia);
  return `${k.slice(0, inicio)}…${fim > 0 ? k.slice(-fim) : ""}`;
}

const NOME_CONEXAO_MIN = 2;
const NOME_CONEXAO_MAX = 120;
const TESTE_MENSAGEM_MAX = 300;
const MODELOS_MAX = 500;
const MODELO_ID_MAX = 200;
const PARAMETROS_FUNCAO_MAX_BYTES = 4_096;
const ATOR_MAX = 200;
const IA_FUNCAO_SET = new Set<string>(["roteador", "executor", "auditor", "transcricao", "fala"]);

/** Rótulos das Funções de IA nas mensagens de conflito. */
const ROTULO_FUNCAO_IA: Record<IaFuncaoId, string> = {
  roteador: "Roteador",
  executor: "Executor",
  auditor: "Auditor",
  transcricao: "Transcrição",
  fala: "Fala",
};

function validarNomeConexao(nome: unknown): string {
  const n = typeof nome === "string" ? nome.trim() : "";
  if (n.length < NOME_CONEXAO_MIN || n.length > NOME_CONEXAO_MAX) {
    throw new GovernanceError(
      "ENTRADA_INVALIDA",
      `O nome da conexão deve ter de ${NOME_CONEXAO_MIN} a ${NOME_CONEXAO_MAX} caracteres.`,
    );
  }
  return n;
}

function validarApiKey(apiKey: unknown): string {
  const k = typeof apiKey === "string" ? apiKey.trim() : "";
  if (k.length < API_KEY_MIN || k.length > API_KEY_MAX || /\s/.test(k)) {
    throw new GovernanceError("ENTRADA_INVALIDA", `A chave deve ter de ${API_KEY_MIN} a ${API_KEY_MAX} caracteres, sem espaços.`);
  }
  return k;
}

/** Endpoint http(s) sem barra final; vazio/`null` = endpoint oficial do tipo. */
function validarBaseUrl(valor: unknown): string | null {
  if (valor === null || valor === undefined || (typeof valor === "string" && valor.trim() === "")) return null;
  let ok = false;
  let normalizado = "";
  try {
    const u = new URL(String(valor).trim());
    ok = (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password;
    normalizado = String(valor).trim().replace(/\/+$/, "");
  } catch {
    ok = false;
  }
  if (!ok || normalizado.length > 500) {
    throw new GovernanceError("ENTRADA_INVALIDA", "O endpoint deve ser uma URL http(s) válida, sem usuário e senha na URL.");
  }
  return normalizado;
}

function erroEndpointObrigatorio(): GovernanceError {
  return new GovernanceError("ENTRADA_INVALIDA", "Conexões \"Compatível com OpenAI\" precisam de endpoint.");
}

interface ConexaoPreparada {
  provider: LlmProviderId;
  nome: string;
  apiKey: string;
  baseUrl: string | null;
  ativo: boolean;
}

function validarCriacaoConexao(input: CreateConexaoIaInput): ConexaoPreparada {
  assertObjeto(input as unknown, "input");
  assertProvider(input.provider);
  const baseUrl = validarBaseUrl(input.baseUrl);
  if (input.provider === "openai_compativel" && !baseUrl) throw erroEndpointObrigatorio();
  if (input.ativo !== undefined) assertBooleano(input.ativo, "ativo");
  return {
    provider: input.provider,
    nome: validarNomeConexao(input.nome),
    apiKey: validarApiKey(input.apiKey),
    baseUrl,
    ativo: input.ativo ?? true,
  };
}

interface PatchConexaoPreparado {
  nome?: string;
  apiKey?: string;
  baseUrl?: string | null;
  ativo?: boolean;
}

function validarPatchConexao(patch: UpdateConexaoIaPatch, provider: LlmProviderId): PatchConexaoPreparado {
  assertObjeto(patch as unknown, "patch");
  const out: PatchConexaoPreparado = {};
  if (patch.nome !== undefined) out.nome = validarNomeConexao(patch.nome);
  if (patch.apiKey !== undefined) out.apiKey = validarApiKey(patch.apiKey);
  if (patch.baseUrl !== undefined) {
    out.baseUrl = validarBaseUrl(patch.baseUrl);
    if (provider === "openai_compativel" && !out.baseUrl) throw erroEndpointObrigatorio();
  }
  if (patch.ativo !== undefined) {
    assertBooleano(patch.ativo, "ativo");
    out.ativo = patch.ativo;
  }
  if (Object.keys(out).length === 0) throw new GovernanceError("ENTRADA_INVALIDA", "Nada para alterar na conexão.");
  return out;
}

function validarResultadoTeste(input: ResultadoTesteConexaoInput): {
  status: "ok" | "falha";
  mensagem: string;
  modelos?: string[];
} {
  assertObjeto(input as unknown, "resultado");
  if (input.status !== "ok" && input.status !== "falha") {
    throw new GovernanceError("ENTRADA_INVALIDA", "status do teste deve ser 'ok' ou 'falha'.");
  }
  const mensagem = typeof input.mensagem === "string" ? input.mensagem.trim().slice(0, TESTE_MENSAGEM_MAX) : "";
  if (!mensagem) throw new GovernanceError("ENTRADA_INVALIDA", "Informe a mensagem do teste.");
  if (input.modelos === undefined) return { status: input.status, mensagem };
  if (!Array.isArray(input.modelos)) throw new GovernanceError("ENTRADA_INVALIDA", "modelos deve ser uma lista.");
  const modelos = [
    ...new Set(
      input.modelos
        .filter((m): m is string => typeof m === "string")
        .map((m) => m.trim())
        .filter((m) => m.length > 0 && m.length <= MODELO_ID_MAX),
    ),
  ]
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MODELOS_MAX);
  return { status: input.status, mensagem, modelos };
}

function validarAtor(ator: AtorAlteracao | undefined): { nome: string | null; usuarioId: string | null } {
  if (!ator) return { nome: null, usuarioId: null };
  const nome = typeof ator.nome === "string" ? ator.nome.trim().slice(0, ATOR_MAX) : "";
  const usuarioId = ator.usuarioId && isUuid(ator.usuarioId) ? ator.usuarioId : null;
  return { nome: nome || null, usuarioId };
}

function assertIaFuncao(value: unknown): asserts value is IaFuncaoId {
  if (typeof value !== "string" || !IA_FUNCAO_SET.has(value)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Função de IA desconhecida.");
  }
}

function validarModeloRef(ref: unknown, campo: string): ModeloRefRecord | null {
  if (ref === null || ref === undefined) return null;
  assertObjeto(ref, campo);
  const r = ref as Record<string, unknown>;
  assertUuid(r.conexaoId, `${campo}.conexaoId`);
  const modelo = typeof r.modelo === "string" ? r.modelo.trim() : "";
  if (!modelo || modelo.length > MODELO_ID_MAX) {
    throw new GovernanceError("ENTRADA_INVALIDA", `Informe o modelo (${campo}) com até ${MODELO_ID_MAX} caracteres.`);
  }
  return { conexaoId: r.conexaoId as string, modelo };
}

function validarUpsertIaFuncao(input: UpsertIaFuncaoInput): Required<UpsertIaFuncaoInput> {
  assertObjeto(input as unknown, "input");
  const principal = validarModeloRef(input.principal, "principal");
  const reserva = validarModeloRef(input.reserva, "reserva");
  if (!principal && reserva) throw new GovernanceError("ENTRADA_INVALIDA", "Escolha o principal antes do reserva.");
  if (principal && reserva && principal.conexaoId === reserva.conexaoId && principal.modelo === reserva.modelo) {
    throw new GovernanceError("ENTRADA_INVALIDA", "O reserva precisa ser diferente do principal.");
  }
  const parametros = input.parametros ?? {};
  assertObjetoPlano(parametros as unknown, "parametros");
  if (Buffer.byteLength(JSON.stringify(parametros), "utf8") > PARAMETROS_FUNCAO_MAX_BYTES) {
    throw new GovernanceError("ENTRADA_INVALIDA", `parametros excede ${PARAMETROS_FUNCAO_MAX_BYTES} bytes.`);
  }
  return { principal, reserva, parametros: clone(parametros) };
}

function erroConexaoNaoEncontrada(): GovernanceError {
  return new GovernanceError("NAO_ENCONTRADO", "Conexão de IA não encontrada nesta Organização.");
}

function erroNomeConexaoDuplicado(nome: string): GovernanceError {
  return new GovernanceError("CONFLITO", `Já existe uma conexão com o nome '${nome}'.`);
}

/** Usos de uma conexão pelas Funções de IA (ex.: "Executor (principal)"). */
function usosDaConexao(conexaoId: string, funcoes: readonly IaFuncaoRecord[]): string[] {
  const usos: string[] = [];
  for (const f of funcoes) {
    if (f.principal?.conexaoId === conexaoId) usos.push(`${ROTULO_FUNCAO_IA[f.funcao]} (principal)`);
    if (f.reserva?.conexaoId === conexaoId) usos.push(`${ROTULO_FUNCAO_IA[f.funcao]} (reserva)`);
  }
  return usos;
}

function erroConexaoEmUso(nome: string, usos: readonly string[]): GovernanceError {
  return new GovernanceError(
    "CONFLITO",
    `A conexão '${nome}' está em uso por: ${usos.join(", ")}. Troque essas funções antes de remover.`,
  );
}

function erroConexaoDesativada(nome: string): GovernanceError {
  return new GovernanceError("ENTRADA_INVALIDA", `A conexão '${nome}' está desativada: reative-a ou escolha outra.`);
}

/** Payload de auditoria de conexão: NUNCA inclui chave, envelope ou dica. */
function auditConexao(
  r: Pick<ProvedorLlmRecord, "id" | "provider" | "nome" | "ativo" | "baseUrl">,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return { conexaoId: r.id, provider: r.provider, nome: r.nome, ativo: r.ativo, baseUrl: r.baseUrl, ...extra };
}

/** Antes/depois dos campos alterados de uma conexão (a chave aparece só como "trocada"). */
function mudancasConexao(antes: ProvedorLlmRecord, depois: ProvedorLlmRecord, chaveTrocada: boolean): Record<string, unknown> {
  const mudancas: Record<string, unknown> = {};
  for (const campo of ["nome", "baseUrl", "ativo"] as const) {
    if (antes[campo] !== depois[campo]) mudancas[campo] = { antes: antes[campo], depois: depois[campo] };
  }
  if (chaveTrocada) mudancas.chave = "trocada";
  return mudancas;
}

function descreverRef(ref: ModeloRefRecord | null): Record<string, unknown> | null {
  return ref ? { conexaoId: ref.conexaoId, modelo: ref.modelo } : null;
}

function auditFuncao(
  antes: IaFuncaoRecord | null,
  depois: IaFuncaoRecord,
  ator: { nome: string | null },
): Record<string, unknown> {
  return {
    funcao: depois.funcao,
    ator: ator.nome,
    antes: antes
      ? { principal: descreverRef(antes.principal), reserva: descreverRef(antes.reserva), parametros: antes.parametros }
      : null,
    depois: { principal: descreverRef(depois.principal), reserva: descreverRef(depois.reserva), parametros: depois.parametros },
  };
}

function ordenarOrganizacoes(a: OrganizacaoRecord, b: OrganizacaoRecord): number {
  return a.criadoEm.localeCompare(b.criadoEm) || a.slug.localeCompare(b.slug);
}

// ---- Migration 0009 — Conversas reais de WhatsApp (validação compartilhada) --
const WHATSAPP_DIRECOES = new Set<string>(["inbound", "outbound_agente", "outbound_operador", "outbound_rotina"]);
const WHATSAPP_ENTREGAS = new Set<string>(["recebida", "enviada", "falha", "nao_enviada"]);
const WHATSAPP_STATUS_ALERTA = new Set<string>([
  "erro",
  "bloqueado",
  "negado",
  "nao_autorizado",
  "aguardando_aprovacao",
]);
const WHATSAPP_GUARDRAIL_STATUS = new Set<string>([
  "bloqueado",
  "negado",
  "nao_autorizado",
  "aguardando_aprovacao",
]);
const WHATSAPP_CONVERSAS_LIMIT_DEFAULT = 50;
const WHATSAPP_CONVERSAS_LIMIT_MAX = 200;
const WHATSAPP_MENSAGENS_LIMIT_DEFAULT = 500;
const WHATSAPP_MENSAGENS_LIMIT_MAX = 2000;
const WHATSAPP_OBS_MAX = 4000;

function erroWhatsappConversaNaoEncontrada(): GovernanceError {
  return new GovernanceError("NAO_ENCONTRADO", "Conversa WhatsApp não encontrada nesta Organização.");
}

function previewMensagemWhatsapp(input: Pick<RegistrarMensagemWhatsappInput, "texto" | "textoTranscrito" | "midia">): string | null {
  const base =
    input.texto.trim() ||
    (input.textoTranscrito?.trim() ? `[Áudio] ${input.textoTranscrito.trim()}` : "") ||
    (input.midia ? `[${input.midia.kind}${input.midia.filename ? `: ${input.midia.filename}` : ""}]` : "");
  const limpo = base.replace(/\s+/g, " ").trim();
  if (!limpo) return null;
  return limpo.length > 180 ? `${limpo.slice(0, 177)}...` : limpo;
}

function tituloWhatsappConversa(input: RegistrarMensagemWhatsappInput): string {
  const bruto =
    input.titulo?.trim() ||
    input.contatoNome?.trim() ||
    input.contatoTelefone?.trim() ||
    input.chatId.trim();
  return bruto.slice(0, 160) || "Conversa WhatsApp";
}

function validarRegistrarMensagemWhatsapp(input: RegistrarMensagemWhatsappInput) {
  assertObjeto(input as unknown, "input");
  assertTexto(input.sessionName, "sessionName", 1);
  assertTexto(input.chatId, "chatId", 1);
  if (input.canal !== "whatsapp_dm" && input.canal !== "whatsapp_group") {
    throw new GovernanceError("ENTRADA_INVALIDA", "canal deve ser whatsapp_dm ou whatsapp_group.");
  }
  if (!WHATSAPP_DIRECOES.has(input.direcao)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "direcao inválida para mensagem WhatsApp.");
  }
  const riskProfile = input.riskProfile ?? "internal";
  if (!RISK_PROFILES.has(riskProfile)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "riskProfile inválido.");
  }
  if (input.statusEntrega !== undefined && input.statusEntrega !== null && !WHATSAPP_ENTREGAS.has(input.statusEntrega)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "statusEntrega inválido.");
  }
  if (input.usuarioId != null) assertUuid(input.usuarioId, "usuarioId");
  if (input.grupoId != null) assertUuid(input.grupoId, "grupoId");
  if (input.remetenteUsuarioId != null) assertUuid(input.remetenteUsuarioId, "remetenteUsuarioId");
  const texto = typeof input.texto === "string" ? input.texto : "";
  const eventos = Array.isArray(input.eventos) ? clone(input.eventos) : [];
  const enviadoDate =
    input.enviadoEm && !Number.isNaN(Date.parse(input.enviadoEm)) ? new Date(input.enviadoEm) : null;
  const isTurnAgente = input.direcao === "outbound_agente";
  const isErro = input.statusExecucao === "erro" || input.statusEntrega === "falha";
  const isGuardrail =
    (input.statusExecucao != null && WHATSAPP_GUARDRAIL_STATUS.has(input.statusExecucao)) ||
    (Array.isArray(input.raioX?.guardrailEvents) && input.raioX.guardrailEvents.length > 0);
  // Conversa do grupo sem chamar o Max (ADR-0015) não muda a situação da conversa.
  const ultimoStatus =
    input.statusExecucao === "sem_acionamento"
      ? null
      : input.statusExecucao ??
    (input.direcao === "outbound_operador"
      ? "operador"
      : input.direcao === "outbound_rotina"
        ? "rotina"
        : null);

  return {
    sessionName: input.sessionName.trim(),
    chatId: input.chatId.trim(),
    canal: input.canal,
    tituloExplicit: input.titulo?.trim() ? input.titulo.trim().slice(0, 160) : null,
    tituloFallback: tituloWhatsappConversa(input),
    contatoTelefone: input.contatoTelefone?.trim() || null,
    contatoNome: input.contatoNome?.trim() || null,
    usuarioId: input.usuarioId ?? null,
    grupoId: input.grupoId ?? null,
    riskProfile,
    direcao: input.direcao,
    providerMessageId: input.providerMessageId?.trim() || null,
    correlationId: input.correlationId?.trim() || null,
    remetenteTelefone: input.remetenteTelefone?.trim() || null,
    remetenteNome: input.remetenteNome?.trim() || null,
    remetenteUsuarioId: input.remetenteUsuarioId ?? null,
    texto,
    textoTranscrito: input.textoTranscrito?.trim() || null,
    midia: input.midia ? clone(input.midia) : null,
    statusExecucao: input.statusExecucao ?? null,
    statusEntrega: input.statusEntrega ?? null,
    erroEntrega: input.erroEntrega ? input.erroEntrega.slice(0, 1000) : null,
    agenteId: input.agenteId?.trim() || null,
    modeloUsado: input.modeloUsado?.trim() || null,
    latenciaMs:
      typeof input.latenciaMs === "number" && Number.isFinite(input.latenciaMs) && input.latenciaMs >= 0
        ? Math.trunc(input.latenciaMs)
        : null,
    raioX: input.raioX ? clone(input.raioX) : null,
    eventos,
    enviadoDate,
    preview: previewMensagemWhatsapp({ texto, textoTranscrito: input.textoTranscrito, midia: input.midia }),
    incTurnos: isTurnAgente ? 1 : 0,
    incErros: isErro ? 1 : 0,
    incGuardrails: isGuardrail ? 1 : 0,
    ultimoStatus,
  };
}

function validarPatchWhatsappConversa(patch: UpdateWhatsappConversaPatch): {
  dados: UpdateWhatsappConversaPatch;
  campos: string[];
} {
  assertObjeto(patch as unknown, "patch");
  const dados: UpdateWhatsappConversaPatch = {};
  if (patch.agentePausado !== undefined) {
    assertBooleano(patch.agentePausado, "agentePausado");
    dados.agentePausado = patch.agentePausado;
  }
  if (patch.observacoesOperador !== undefined) {
    if (patch.observacoesOperador === null) {
      dados.observacoesOperador = null;
    } else if (typeof patch.observacoesOperador !== "string") {
      throw new GovernanceError("ENTRADA_INVALIDA", "observacoesOperador deve ser texto ou null.");
    } else {
      const limpo = patch.observacoesOperador.trim();
      if (limpo.length > WHATSAPP_OBS_MAX) {
        throw new GovernanceError("ENTRADA_INVALIDA", `observacoesOperador deve ter no máximo ${WHATSAPP_OBS_MAX} caracteres.`);
      }
      dados.observacoesOperador = limpo.length > 0 ? limpo : null;
    }
  }
  return { dados, campos: exigirCampos(dados) };
}

function limiteWhatsappConversas(limit: number | undefined): number {
  const n = limit ?? WHATSAPP_CONVERSAS_LIMIT_DEFAULT;
  return Math.max(1, Math.min(WHATSAPP_CONVERSAS_LIMIT_MAX, Math.trunc(n)));
}

function offsetWhatsappConversas(offset: number | undefined): number {
  const n = offset ?? 0;
  return Math.max(0, Math.trunc(n));
}

function limiteWhatsappMensagens(limit: number | undefined): number {
  const n = limit ?? WHATSAPP_MENSAGENS_LIMIT_DEFAULT;
  return Math.max(1, Math.min(WHATSAPP_MENSAGENS_LIMIT_MAX, Math.trunc(n)));
}

function conversaTemAlerta(c: Pick<WhatsappConversaRecord, "totalErros" | "totalGuardrails" | "ultimoStatus">): boolean {
  return c.totalErros > 0 || c.totalGuardrails > 0 || (c.ultimoStatus != null && WHATSAPP_STATUS_ALERTA.has(c.ultimoStatus));
}

// ===========================================================================
// InMemoryGovernanceStore
// ===========================================================================
interface ConcessaoInterna {
  record: ConcessaoFerramentaRecord;
  encryptedSecret: string | null;
}

interface ProvedorInterno {
  record: ProvedorLlmRecord;
  encryptedApiKey: string;
}

export interface TenantBucket {
  unidades: Map<string, UnidadeRecord>;
  usuarios: Map<string, UsuarioRecord>;
  papeis: Map<string, PapelRecord>;
  usuarioPapeis: Map<string, UsuarioPapelRecord>;
  carteiras: Map<string, CarteiraRecord>;
  sessoes: Map<string, SessaoWahaRecord>;
  grupos: Map<string, GrupoWhatsappRecord>;
  concessoes: Map<string, ConcessaoInterna>;
  agentes: Map<string, AgenteDinamicoRecord>;
  skills: Map<string, SkillDinamicaRecord>;
  telas: Map<string, TelaVermelhaRecord>;
  agendamentos: Map<string, AgendamentoOrgRecord>;
  /** Execuções de rotina (migration 0013). */
  execucoes: Map<string, ExecucaoRotinaRecord>;
  /** Pedidos de Agente da fazenda (migration 0008). */
  pedidos: Map<string, PedidoAgenteRecord>;
  /** Conversas do Playground (com os turnos em ordem). */
  conversas: Map<string, { record: PlaygroundConversaRecord; turnos: PlaygroundTurnoSalvo[] }>;
  /** Conversas reais de WhatsApp (migration 0009, com mensagens em ordem). */
  whatsappConversas: Map<string, { record: WhatsappConversaRecord; mensagens: WhatsappMensagemRecord[] }>;
  /** Conexões de IA (por id): a chave fica SOMENTE cifrada (envelope do cofre), nunca em texto puro. */
  provedores: Map<string, ProvedorInterno>;
  /** Funções de IA (migration 0010). */
  iaFuncoes: Map<IaFuncaoId, IaFuncaoRecord>;
  /** Participantes por grupo (migration 0011): grupoId → participante → registro. */
  participantes: Map<string, Map<string, ParticipanteWhatsappRecord>>;
  /** Kits sugeridos de Grupos de Área (migration 0011). */
  kits: Map<string, KitWhatsappRecord>;
  /** Append-only: nenhuma API remove ou altera entradas. */
  audit: AuditLogRecord[];
}

function novoBucket(): TenantBucket {
  return {
    unidades: new Map(),
    usuarios: new Map(),
    papeis: new Map(),
    usuarioPapeis: new Map(),
    carteiras: new Map(),
    sessoes: new Map(),
    grupos: new Map(),
    concessoes: new Map(),
    agentes: new Map(),
    skills: new Map(),
    telas: new Map(),
    agendamentos: new Map(),
    execucoes: new Map(),
    pedidos: new Map(),
    conversas: new Map(),
    whatsappConversas: new Map(),
    provedores: new Map(),
    iaFuncoes: new Map(),
    participantes: new Map(),
    kits: new Map(),
    audit: [],
  };
}

const BUCKET_VAZIO: TenantBucket = Object.freeze(novoBucket()) as TenantBucket;

export interface InMemoryGovernanceStoreOptions {
  vaultKey: VaultKeyInput;
  /** Limite máximo de conexões no pool criado internamente (padrão: 3, seguro para serverless/Supavisor). */
  poolMax?: number;
  now?: () => Date;
  /** Só semente e script de implantação: grava número e Nível 4 sem os dois operadores. O servidor nunca liga. */
  cadastroInicial?: boolean;
}

interface Ref {
  organizationId: string;
  id: string;
}

export class InMemoryGovernanceStore implements GovernanceStore {
  readonly kind = "in-memory" as const;
  private readonly vaultKey: Buffer;
  private readonly now: () => Date;
  private readonly cadastroInicial: boolean;
  private readonly orgs = new Map<string, OrganizacaoRecord>();
  private readonly buckets = new Map<string, TenantBucket>();
  // Índices únicos globais (espelham as UNIQUE constraints e os lookups permitidos pelo RLS).
  private readonly slugIndex = new Map<string, string>();
  private readonly wahaGroupIndex = new Map<string, Ref>();
  private readonly sessionIndex = new Map<string, Ref>();
  private readonly authUserIndex = new Map<string, Ref>();
  private readonly inboundDedup = new Map<string, number>();
  readonly envios: EnviosStore;
  readonly liberacao: LiberacaoStore;
  readonly acoes: AcoesStore;

  constructor(options: InMemoryGovernanceStoreOptions) {
    this.vaultKey = parseVaultKey(options.vaultKey);
    this.now = options.now ?? (() => new Date());
    this.cadastroInicial = options.cadastroInicial ?? false;
    const ctx: ContextoMemoria = {
      ler: (org) => this.ler(org),
      escrever: (org) => this.escrever(org),
      organizacao: (org) => this.orgs.get(org) ?? null,
      organizacoes: () => [...this.orgs.values()],
      audit: (org, input) => this.registrarAudit(org, input),
      gravarChaveDaFicha: (org, chave, valor) => {
        this.escrever(org);
        const atual = this.orgs.get(org)!;
        this.orgs.set(org, clone({ ...atual, parametrosMetodologia: { ...atual.parametrosMetodologia, [chave]: valor } }));
      },
      now: () => this.now(),
    };
    this.envios = criarEnviosMemoria(ctx);
    this.liberacao = criarLiberacaoMemoria(ctx);
    this.acoes = criarAcoesMemoria(ctx);
  }

  /** Leitura: Organização inexistente => conjunto vazio (como RLS + WHERE). */
  private ler(organizationId: string): TenantBucket {
    assertUuid(organizationId, "organizationId");
    return this.buckets.get(organizationId) ?? BUCKET_VAZIO;
  }

  /** Escrita: Organização inexistente => erro (como a FK para organizacoes). */
  private escrever(organizationId: string): TenantBucket {
    assertUuid(organizationId, "organizationId");
    const bucket = this.buckets.get(organizationId);
    if (!bucket) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    return bucket;
  }

  private iso(): string {
    return this.now().toISOString();
  }

  private registrarAudit(organizationId: string, input: AppendAuditLogInput): AuditLogRecord {
    const bucket = this.escrever(organizationId);
    const dados = validarAudit(input);
    const record: AuditLogRecord = { id: randomUUID(), organizationId, ...dados, criadoEm: this.iso() };
    bucket.audit.push(clone(record));
    return record;
  }

  // ---- Organizações & estrutura ------------------------------------------
  async createOrganizacao(input: CreateOrganizacaoInput): Promise<OrganizacaoRecord> {
    const org = validarOrganizacao(input);
    if (this.orgs.has(org.id)) throw new GovernanceError("CONFLITO", "Organização já existe.");
    if (this.slugIndex.has(org.slug)) throw new GovernanceError("CONFLITO", `slug '${org.slug}' já está em uso.`);
    const record = { ...org, criadoEm: this.iso() };
    this.orgs.set(record.id, clone(record));
    this.slugIndex.set(record.slug, record.id);
    this.buckets.set(record.id, novoBucket());
    return record;
  }

  async getOrganizacao(organizationId: string): Promise<OrganizacaoRecord | null> {
    assertUuid(organizationId, "organizationId");
    const org = this.orgs.get(organizationId);
    return org ? clone(org) : null;
  }

  async createUnidade(organizationId: string, input: CreateUnidadeInput): Promise<UnidadeRecord> {
    const bucket = this.escrever(organizationId);
    assertTexto(input.nome, "nome", 2);
    if (!["fazenda", "fabrica", "filial", "holding"].includes(input.tipo)) {
      throw new GovernanceError("ENTRADA_INVALIDA", "tipo de Unidade inválido.");
    }
    const record: UnidadeRecord = {
      id: randomUUID(),
      organizationId,
      nome: input.nome.trim(),
      tipo: input.tipo,
      ativa: input.ativa ?? true,
      criadoEm: this.iso(),
    };
    bucket.unidades.set(record.id, clone(record));
    return record;
  }

  async listUnidades(organizationId: string): Promise<UnidadeRecord[]> {
    return [...this.ler(organizationId).unidades.values()].map(clone);
  }

  // ---- Usuários & RBAC ----------------------------------------------------
  /** Quem usa o número, com ou sem o 9º dígito, em qualquer Organização. */
  private donosDoTelefone(telefone: string): UsuarioRecord[] {
    const alvo = telefoneCanonico(telefone);
    return [...this.buckets.values()].flatMap((b) => [...b.usuarios.values()].filter((u) => telefoneCanonico(u.telefoneWhatsapp) === alvo));
  }

  /** Quem tem o Papel e o Nível de cada um agora. */
  private niveisDe(organizationId: string, papelId: string): Map<string, number> {
    const donos = [...this.ler(organizationId).usuarioPapeis.values()].filter((up) => up.papelId === papelId).map((up) => up.usuarioId);
    return new Map(donos.map((id) => [id, maxNivelDosPapeis(this.papeisDe(organizationId, id))]));
  }

  /** Quem perdeu Nível deixa de responder pelos pedidos abertos desta Organização. */
  private async invalidarRebaixados(organizationId: string, antes: Map<string, number>): Promise<void> {
    for (const [usuarioId, nivel] of antes) {
      if (maxNivelDosPapeis(this.papeisDe(organizationId, usuarioId)) >= nivel) continue;
      await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId }, [organizationId], true);
    }
  }

  private papeisDe(organizationId: string, usuarioId: string): PapelRecord[] {
    const bucket = this.ler(organizationId);
    return [...bucket.usuarioPapeis.values()].filter((up) => up.usuarioId === usuarioId).map((up) => bucket.papeis.get(up.papelId)!);
  }

  /** Há quem opere o Admin com Nível 4, por Papel ou Carteira: ver `cadastro.ts`. */
  private cadastroProtegido(): boolean {
    if (this.cadastroInicial) return false;
    return [...this.orgs.values()].some(
      (o) =>
        o.tipo === "interna" &&
        o.ativa &&
        [...this.ler(o.id).usuarios.values()].some(
          (u) =>
            u.ativo &&
            u.authUserId !== null &&
            (ehNivel4Pleno(this.papeisDe(o.id, u.id)) ||
              [...this.ler(o.id).carteiras.values()].some((c) => c.usuarioId === u.id && c.nivelPermissao === 4)),
        ),
    );
  }

  /** O Nível 4 desta pessoa foi pedido e ainda não valeu, ou ela responde por liberações de alguma Organização. */
  private async decideOuVaiDecidir(ref: RefPessoa): Promise<boolean> {
    if (ehResponsavel([...this.orgs.values()].map((o) => o.parametrosMetodologia), ref)) return true;
    const mudancas = await this.liberacao.listarMudancas(ref.organizationId);
    return mudancas.some((m) => m.tipo === "nivel4" && m.usuarioId === ref.usuarioId && !m.encerradaEm);
  }

  private primeiroNivel4(organizationId: string, usuario: UsuarioRecord): boolean {
    const bucket = this.ler(organizationId);
    return ehPrimeiroNivel4({
      cliente: this.orgs.get(organizationId)?.tipo === "cliente",
      jaTemNivel4: [...bucket.usuarioPapeis.values()].some((up) => bucket.papeis.get(up.papelId)?.nivelPermissao === 4),
      houveRetirada: bucket.audit.some((a) => (EVENTOS_DE_RETIRADA as readonly string[]).includes(a.eventType)),
      numeroVerificado: Boolean(usuario.telefoneVerificado),
    });
  }

  async createUsuario(organizationId: string, input: CreateUsuarioInput): Promise<UsuarioRecord> {
    const bucket = this.escrever(organizationId);
    const dados = validarUsuario(input);
    if (this.donosDoTelefone(dados.telefoneWhatsapp).length > 0) throw erroTelefoneEmUso();
    const record: UsuarioRecord = { id: randomUUID(), organizationId, ...dados, authUserId: null, criadoEm: this.iso() };
    bucket.usuarios.set(record.id, clone(record));
    return record;
  }

  async getUsuario(organizationId: string, usuarioId: string): Promise<UsuarioRecord | null> {
    assertUuid(usuarioId, "usuarioId");
    const u = this.ler(organizationId).usuarios.get(usuarioId);
    return u ? clone(u) : null;
  }

  async listUsuarios(organizationId: string): Promise<UsuarioRecord[]> {
    return [...this.ler(organizationId).usuarios.values()].map(clone);
  }

  async findUsuarioByTelefone(telefone: string): Promise<UsuarioRecord | null> {
    // Duas pessoas com o mesmo número: não dá para saber quem é, então não é ninguém (A16).
    const donos = this.donosDoTelefone(telefone);
    return donos.length === 1 ? clone(donos[0]!) : null;
  }

  async createPapel(organizationId: string, input: CreatePapelInput): Promise<PapelRecord> {
    const bucket = this.escrever(organizationId);
    const dados = validarPapel(input);
    if ([...bucket.papeis.values()].some((p) => p.nome === dados.nome)) {
      throw new GovernanceError("CONFLITO", `Papel '${dados.nome}' já existe nesta Organização.`);
    }
    if (dados.nivelPermissao === 4 && [...bucket.papeis.values()].some((p) => p.nivelPermissao === 4) && this.cadastroProtegido()) throw erroNivel4();
    const record: PapelRecord = { id: randomUUID(), organizationId, ...dados };
    bucket.papeis.set(record.id, clone(record));
    return record;
  }

  async atribuirPapel(organizationId: string, usuarioId: string, papelId: string): Promise<UsuarioPapelRecord> {
    const bucket = this.escrever(organizationId);
    assertUuid(usuarioId, "usuarioId");
    assertUuid(papelId, "papelId");
    // FK composta (organization_id, id): usuário e papel devem pertencer à MESMA Organização.
    if (!bucket.usuarios.has(usuarioId) || !bucket.papeis.has(papelId)) {
      throw new GovernanceError("NAO_ENCONTRADO", "Usuário ou Papel não encontrado nesta Organização.");
    }
    if ([...bucket.usuarioPapeis.values()].some((up) => up.usuarioId === usuarioId && up.papelId === papelId)) {
      throw new GovernanceError("CONFLITO", "Papel já atribuído a este usuário.");
    }
    if (
      bucket.papeis.get(papelId)!.nivelPermissao === 4 &&
      this.cadastroProtegido() &&
      !this.primeiroNivel4(organizationId, bucket.usuarios.get(usuarioId)!)
    ) {
      throw erroNivel4();
    }
    const record: UsuarioPapelRecord = { id: randomUUID(), organizationId, usuarioId, papelId };
    bucket.usuarioPapeis.set(record.id, clone(record));
    return record;
  }

  async listPapeisDoUsuario(organizationId: string, usuarioId: string): Promise<PapelRecord[]> {
    assertUuid(usuarioId, "usuarioId");
    const bucket = this.ler(organizationId);
    return [...bucket.usuarioPapeis.values()]
      .filter((up) => up.usuarioId === usuarioId)
      .map((up) => bucket.papeis.get(up.papelId))
      .filter((p): p is PapelRecord => p !== undefined)
      .map(clone);
  }

  // ---- Carteiras ----------------------------------------------------------
  async createCarteira(organizationId: string, input: CreateCarteiraInput): Promise<CarteiraRecord> {
    const bucket = this.escrever(organizationId);
    assertUuid(input.usuarioId, "usuarioId");
    assertUuid(input.targetOrganizationId, "targetOrganizationId");
    assertNivel(input.nivelPermissao, "nivelPermissao");
    const org = this.orgs.get(organizationId);
    if (org?.tipo !== "interna") {
      throw new GovernanceError("ORGANIZACAO_NAO_INTERNA", "Carteiras só existem na Organização interna.");
    }
    if (input.targetOrganizationId === organizationId) {
      throw new GovernanceError("ENTRADA_INVALIDA", "A Carteira deve apontar para outra Organização.");
    }
    if (!this.orgs.has(input.targetOrganizationId) || !bucket.usuarios.has(input.usuarioId)) {
      throw new GovernanceError("NAO_ENCONTRADO", "Usuário ou Organização alvo não encontrado.");
    }
    if (
      [...bucket.carteiras.values()].some(
        (c) => c.usuarioId === input.usuarioId && c.targetOrganizationId === input.targetOrganizationId,
      )
    ) {
      throw new GovernanceError("CONFLITO", "Organização já está na Carteira deste usuário.");
    }
    if (input.nivelPermissao === 4 && this.cadastroProtegido()) throw erroNivel4();
    const record: CarteiraRecord = { id: randomUUID(), organizationId, ...input };
    bucket.carteiras.set(record.id, clone(record));
    return record;
  }

  async listCarteiraDoUsuario(organizationId: string, usuarioId: string): Promise<CarteiraEntry[]> {
    assertUuid(usuarioId, "usuarioId");
    return [...this.ler(organizationId).carteiras.values()]
      .filter((c) => c.usuarioId === usuarioId)
      .flatMap((c) => {
        const alvo = this.orgs.get(c.targetOrganizationId);
        return alvo
          ? [
              {
                targetOrganizationId: alvo.id,
                targetOrganizationSlug: alvo.slug,
                targetOrganizationNome: alvo.nome,
                nivelPermissao: c.nivelPermissao,
              },
            ]
          : [];
      })
      .sort((a, b) => a.targetOrganizationSlug.localeCompare(b.targetOrganizationSlug));
  }

  // ---- WAHA ---------------------------------------------------------------
  async registrarSessaoWaha(organizationId: string, input: RegistrarSessaoWahaInput): Promise<SessaoWahaRecord> {
    const bucket = this.escrever(organizationId);
    assertTexto(input.sessionName, "sessionName", 2);
    const status = input.status ?? "STOPPED";
    assertSessaoStatus(status);
    if (this.sessionIndex.has(input.sessionName)) {
      throw new GovernanceError("CONFLITO", "Sessão WAHA já registrada.");
    }
    const record: SessaoWahaRecord = {
      id: randomUUID(),
      organizationId,
      sessionName: input.sessionName,
      riskProfile: input.riskProfile,
      status,
      ultimoEventoEm: null,
      phoneNumber: null,
      pushName: null,
      driver: input.driver ?? "evolution",
      lastError: null,
      lid: null,
    };
    bucket.sessoes.set(record.id, clone(record));
    this.sessionIndex.set(record.sessionName, { organizationId, id: record.id });
    return record;
  }

  async findSessaoWahaByName(sessionName: string): Promise<SessaoWahaRecord | null> {
    const ref = this.sessionIndex.get(sessionName);
    const s = ref ? this.ler(ref.organizationId).sessoes.get(ref.id) : undefined;
    return s ? clone(s) : null;
  }

  private sessaoAtende(organizationId: string, sessionName: string): boolean {
    const dona = this.sessionIndex.get(sessionName)?.organizationId;
    return dona !== undefined && (dona === organizationId || this.orgs.get(dona)?.tipo === "interna");
  }

  async sessaoAtendeOrganizacao(organizationId: string, sessionName: string): Promise<boolean> {
    return this.sessaoAtende(organizationId, sessionName);
  }

  async atualizarStatusSessaoWaha(
    sessionName: string,
    status: SessaoWahaStatus,
    em?: Date,
    extra?: AtualizarStatusSessaoExtra,
  ): Promise<SessaoWahaRecord | null> {
    assertSessaoStatus(status);
    const ref = this.sessionIndex.get(sessionName);
    if (!ref) return null;
    const bucket = this.escrever(ref.organizationId);
    const atual = bucket.sessoes.get(ref.id);
    if (!atual) return null;
    const record: SessaoWahaRecord = {
      ...atual,
      status,
      ultimoEventoEm: (em ?? this.now()).toISOString(),
      ...(extra?.phoneNumber !== undefined ? { phoneNumber: extra.phoneNumber } : {}),
      ...(extra?.pushName !== undefined ? { pushName: extra.pushName } : {}),
      ...(extra?.driver !== undefined ? { driver: extra.driver } : {}),
      ...(extra?.lastError !== undefined ? { lastError: extra.lastError ? extra.lastError.slice(0, 500) : null } : {}),
      ...(extra?.lid !== undefined ? { lid: normalizarLid(extra.lid) } : {}),
    };
    bucket.sessoes.set(ref.id, clone(record));
    return record;
  }

  async tryClaimInboundMessage(organizationId: string, sessionName: string, messageId: string): Promise<boolean> {
    if (!organizationId || !sessionName || !messageId) return false;
    const key = `${organizationId}:${sessionName}:${messageId}`;
    const agoraMs = this.now().getTime();
    if (this.inboundDedup.has(key)) return false;
    this.inboundDedup.set(key, agoraMs);
    if (this.inboundDedup.size > 2_000) {
      const limite = agoraMs - 7 * 86_400_000;
      for (const [k, ts] of this.inboundDedup) {
        if (ts < limite) this.inboundDedup.delete(k);
      }
    }
    return true;
  }

  async registrarGrupoWhatsapp(
    organizationId: string,
    input: RegistrarGrupoWhatsappInput,
  ): Promise<GrupoWhatsappRecord> {
    const bucket = this.escrever(organizationId);
    assertWahaGroupId(input.wahaGroupId);
    assertTexto(input.nome, "nome", 2);
    assertTexto(input.sessionId, "sessionId", 2);
    const unidadeId = input.unidadeId ?? null;
    if (unidadeId !== null) {
      assertUuid(unidadeId, "unidadeId");
      if (!bucket.unidades.has(unidadeId)) {
        throw new GovernanceError("NAO_ENCONTRADO", "Unidade não encontrada nesta Organização.");
      }
    }
    if (this.wahaGroupIndex.has(input.wahaGroupId)) {
      throw new GovernanceError("CONFLITO", "Grupo WhatsApp já vinculado a uma Organização.");
    }
    const { campos, configurado } = prepararConfiguracaoNovoGrupo(input);
    const agora = this.iso();
    const record: GrupoWhatsappRecord = {
      id: randomUUID(),
      organizationId,
      unidadeId,
      wahaGroupId: input.wahaGroupId,
      nome: input.nome.trim(),
      sessionId: input.sessionId,
      ativo: input.ativo ?? true,
      ...campos,
      configuradoEm: configurado ? agora : null,
      apresentacaoEnviadaEm: null,
      participantesAtualizadosEm: null,
      criadoEm: agora,
    };
    bucket.grupos.set(record.id, clone(record));
    this.wahaGroupIndex.set(record.wahaGroupId, { organizationId, id: record.id });
    if (record.ativo) this.rebaixarDesatualizadas(organizationId, { motivo: "grupo_criado", grupoId: record.id });
    return clone(record);
  }

  async definirLidSessaoWaha(sessionName: string, lid: string | null): Promise<SessaoWahaRecord | null> {
    const lidNormalizado = normalizarLid(lid);
    const ref = this.sessionIndex.get(sessionName);
    if (!ref) return null;
    const bucket = this.escrever(ref.organizationId);
    const atual = bucket.sessoes.get(ref.id);
    if (!atual) return null;
    const record: SessaoWahaRecord = { ...atual, lid: lidNormalizado };
    bucket.sessoes.set(ref.id, clone(record));
    return clone(record);
  }

  async findMensagemWhatsappPorProviderId(
    organizationId: string,
    sessionName: string,
    chatId: string,
    providerMessageId: string,
  ): Promise<WhatsappMensagemRecord | null> {
    if (!providerMessageId) return null;
    const entrada = [...this.ler(organizationId).whatsappConversas.values()].find(
      (e) => e.record.sessionName === sessionName && e.record.chatId === chatId,
    );
    const m = entrada?.mensagens.find((x) => x.providerMessageId === providerMessageId);
    return m ? clone(m) : null;
  }

  async findMensagemWhatsappPorCorrelationId(
    organizationId: string,
    sessionName: string,
    chatId: string,
    correlationId: string,
  ): Promise<WhatsappMensagemRecord | null> {
    if (!correlationId) return null;
    const entrada = [...this.ler(organizationId).whatsappConversas.values()].find(
      (e) => e.record.sessionName === sessionName && e.record.chatId === chatId,
    );
    const m = entrada?.mensagens.find((x) => x.direcao === "inbound" && x.correlationId === correlationId);
    return m ? clone(m) : null;
  }

  async definirTranscricaoMensagemWhatsapp(
    organizationId: string,
    mensagemId: string,
    textoTranscrito: string,
  ): Promise<WhatsappMensagemRecord | null> {
    if (!isUuid(mensagemId)) return null;
    const texto = textoTranscrito.trim();
    if (!texto) throw new GovernanceError("ENTRADA_INVALIDA", "A transcrição está vazia.");
    for (const entrada of this.escrever(organizationId).whatsappConversas.values()) {
      const m = entrada.mensagens.find((x) => x.id === mensagemId);
      if (m) {
        m.textoTranscrito = texto;
        return clone(m);
      }
    }
    return null;
  }

  async definirAndamentoWhatsapp(
    organizationId: string,
    correlationId: string,
    eventos: readonly PlaygroundEventoGravado[],
  ): Promise<boolean> {
    for (const entrada of this.escrever(organizationId).whatsappConversas.values()) {
      const m = entrada.mensagens.find((x) => x.direcao === "inbound" && x.correlationId === correlationId);
      if (m) {
        m.eventos = clone([...eventos]);
        return true;
      }
    }
    return false;
  }

  async listAtendimentosWhatsapp(
    organizationId: string,
    filtro: { desde: string; limit?: number },
  ): Promise<AtendimentoWhatsappRecord[]> {
    const { desde, emAndamentoDesde, limit } = prepararFiltroAtendimentos(filtro, new Date(this.iso()));
    const linhas = [...this.ler(organizationId).whatsappConversas.values()].flatMap((e) =>
      e.mensagens.map((m) => ({
        m,
        canal: e.record.canal,
        titulo: e.record.titulo,
      })),
    );
    const achadas = linhas
      .filter(({ m }) =>
        m.direcao === "outbound_agente"
          ? Date.parse(m.enviadoEm) >= desde.getTime() &&
            !!m.correlationId &&
            !m.correlationId.startsWith(PREFIXO_CORRELACAO_APRESENTACAO)
          : m.direcao === "inbound" &&
            !!m.correlationId &&
            m.eventos.length > 0 &&
            Date.parse(m.enviadoEm) >= emAndamentoDesde.getTime(),
      )
      .sort((a, b) => Date.parse(b.m.enviadoEm) - Date.parse(a.m.enviadoEm))
      .slice(0, limit);
    const ids = new Set(achadas.map(({ m }) => m.correlationId));
    const pedidos = linhas.filter(({ m }) => m.direcao === "inbound" && ids.has(m.correlationId)).map(({ m }) => m);
    return montarAtendimentosWhatsapp(achadas, pedidos).map(clone);
  }

  async listExecucoesRotina(organizationId: string, filtro: { desde: string; limit?: number }): Promise<ExecucaoRotinaRecord[]> {
    const { desde, limit } = prepararFiltroAtendimentos(filtro, new Date(this.iso()));
    return [...this.ler(organizationId).execucoes.values()]
      .filter((e) => Date.parse(e.reservadaEm) >= desde.getTime())
      .sort((a, b) => Date.parse(a.reservadaEm) - Date.parse(b.reservadaEm))
      .slice(-limit)
      .map(clone);
  }

  async listGruposDaSessaoWhatsapp(sessionName: string): Promise<GrupoWhatsappRecord[]> {
    assertTexto(sessionName, "sessionName");
    const out: GrupoWhatsappRecord[] = [];
    for (const b of this.buckets.values()) for (const g of b.grupos.values()) if (g.sessionId === sessionName) out.push(clone(g));
    return out.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }

  async substituirParticipantesGrupo(
    organizationId: string,
    grupoId: string,
    participantes: readonly ParticipanteWhatsappInput[],
  ): Promise<ParticipanteWhatsappRecord[]> {
    assertUuid(grupoId, "grupoId");
    const lista = normalizarParticipantes(participantes);
    const bucket = this.escrever(organizationId);
    const grupo = bucket.grupos.get(grupoId);
    if (!grupo) throw erroGrupoNaoEncontrado();
    const agora = this.iso();
    const mapa = new Map<string, ParticipanteWhatsappRecord>();
    for (const p of lista) mapa.set(p.participante, { organizationId, grupoId, ...p, atualizadoEm: agora });
    bucket.participantes.set(grupoId, mapa);
    bucket.grupos.set(grupoId, { ...grupo, participantesAtualizadosEm: agora });
    return [...mapa.values()].sort(ordemParticipantes).map(clone);
  }

  async aplicarParticipantesGrupo(
    organizationId: string,
    grupoId: string,
    acao: AcaoParticipantesWhatsapp,
    participantes: readonly ParticipanteWhatsappInput[],
  ): Promise<void> {
    assertUuid(grupoId, "grupoId");
    assertAcaoParticipantes(acao);
    const lista = normalizarParticipantes(participantes);
    const bucket = this.escrever(organizationId);
    if (!bucket.grupos.has(grupoId)) throw erroGrupoNaoEncontrado();
    const mapa = bucket.participantes.get(grupoId) ?? new Map<string, ParticipanteWhatsappRecord>();
    const agora = this.iso();
    for (const p of lista) {
      const atual = mapa.get(p.participante);
      if (acao === "remove") {
        mapa.delete(p.participante);
        continue;
      }
      const papel: PapelParticipanteWhatsapp =
        acao === "promote" ? "admin" : acao === "demote" ? "membro" : (atual?.papel ?? p.papel);
      mapa.set(p.participante, {
        organizationId,
        grupoId,
        participante: p.participante,
        telefone: p.telefone ?? atual?.telefone ?? null,
        nome: p.nome ?? atual?.nome ?? null,
        papel,
        atualizadoEm: agora,
      });
    }
    bucket.participantes.set(grupoId, mapa);
  }

  async listParticipantesGrupo(organizationId: string, grupoId: string): Promise<ParticipanteWhatsappRecord[]> {
    assertUuid(grupoId, "grupoId");
    return [...(this.ler(organizationId).participantes.get(grupoId)?.values() ?? [])].sort(ordemParticipantes).map(clone);
  }

  async listParticipacoesPorTelefone(organizationId: string, telefone: string): Promise<ParticipanteWhatsappRecord[]> {
    // Com e sem o 9º dígito: o WhatsApp costuma mandar o celular brasileiro sem ele.
    const variantes = new Set(gerarVariantesTelefoneBr(digitosTelefone(telefone)));
    const out: ParticipanteWhatsappRecord[] = [];
    for (const mapa of this.ler(organizationId).participantes.values()) {
      for (const p of mapa.values()) if (p.telefone && variantes.has(p.telefone)) out.push(clone(p));
    }
    return out;
  }

  async listMensagensRecentesWhatsapp(
    organizationId: string,
    sessionName: string,
    chatId: string,
    opcoes: { limit?: number; desde?: string } = {},
  ): Promise<WhatsappMensagemRecord[]> {
    const limit = limiteMensagensRecentes(opcoes.limit);
    const desde = opcoes.desde !== undefined ? Date.parse(opcoes.desde) : null;
    if (desde !== null && Number.isNaN(desde)) throw new GovernanceError("ENTRADA_INVALIDA", "desde deve ser uma data ISO-8601.");
    const entrada = [...this.ler(organizationId).whatsappConversas.values()].find(
      (e) => e.record.sessionName === sessionName && e.record.chatId === chatId,
    );
    if (!entrada) return [];
    const filtradas = entrada.mensagens.filter((m) => desde === null || Date.parse(m.enviadoEm) >= desde);
    return filtradas.slice(-limit).map(clone);
  }

  async listAtividadeGruposWhatsapp(organizationId: string, desde: string): Promise<AtividadeGrupoWhatsapp[]> {
    const desdeMs = Date.parse(desde);
    if (Number.isNaN(desdeMs)) throw new GovernanceError("ENTRADA_INVALIDA", "desde deve ser uma data ISO-8601.");
    return [...this.ler(organizationId).whatsappConversas.values()]
      .filter((e) => e.record.canal === "whatsapp_group")
      .map((e) => ({
        chatId: e.record.chatId,
        conversaId: e.record.id,
        ultimaMensagemEm: e.mensagens.at(-1)?.enviadoEm ?? null,
        chamadas: e.mensagens.filter(
          (m) =>
            m.direcao === "outbound_agente" &&
            !m.correlationId?.startsWith(PREFIXO_CORRELACAO_APRESENTACAO) &&
            Date.parse(m.enviadoEm) >= desdeMs,
        ).length,
      }));
  }

  async criarKitWhatsapp(organizationId: string, input: CriarKitWhatsappInput): Promise<KitWhatsappRecord> {
    const bucket = this.escrever(organizationId);
    const dados = prepararNovoKit(input);
    if (dados.unidadeId !== null && !bucket.unidades.has(dados.unidadeId)) throw erroUnidadeNaoEncontrada();
    const agora = this.iso();
    const record: KitWhatsappRecord = {
      id: randomUUID(),
      organizationId,
      ...dados,
      status: "em_andamento",
      proximoEm: null,
      processandoAte: null,
      criadoEm: agora,
      atualizadoEm: agora,
    };
    bucket.kits.set(record.id, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `whatsapp:kit:${record.id}`,
      eventType: "whatsapp.kit_solicitado",
      payload: { kitId: record.id, grupos: record.itens.map((i) => i.nome), solicitadoPor: record.solicitadoPor },
    });
    return clone(record);
  }

  async getKitWhatsapp(organizationId: string, kitId: string): Promise<KitWhatsappRecord | null> {
    assertUuid(kitId, "kitId");
    const k = this.ler(organizationId).kits.get(kitId);
    return k ? clone(k) : null;
  }

  async listKitsWhatsapp(organizationId: string, limit = 10): Promise<KitWhatsappRecord[]> {
    return [...this.ler(organizationId).kits.values()]
      .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm))
      .slice(0, Math.max(1, Math.min(limit, 50)))
      .map(clone);
  }

  async reivindicarKitWhatsapp(organizationId: string, kitId: string, ate: string): Promise<KitWhatsappRecord | null> {
    assertUuid(kitId, "kitId");
    if (Number.isNaN(Date.parse(ate))) throw new GovernanceError("ENTRADA_INVALIDA", "ate deve ser uma data ISO-8601.");
    const bucket = this.escrever(organizationId);
    const atual = bucket.kits.get(kitId);
    if (!atual) throw erroKitNaoEncontrado();
    const agora = this.now().getTime();
    if (atual.status !== "em_andamento") return null;
    if (atual.processandoAte && Date.parse(atual.processandoAte) > agora) return null;
    const record: KitWhatsappRecord = { ...atual, processandoAte: ate, atualizadoEm: this.iso() };
    bucket.kits.set(kitId, clone(record));
    return clone(record);
  }

  async atualizarKitWhatsapp(
    organizationId: string,
    kitId: string,
    patch: AtualizarKitWhatsappPatch,
  ): Promise<KitWhatsappRecord> {
    assertUuid(kitId, "kitId");
    const dados = validarKitPatch(patch);
    const bucket = this.escrever(organizationId);
    const atual = bucket.kits.get(kitId);
    if (!atual) throw erroKitNaoEncontrado();
    const record: KitWhatsappRecord = { ...atual, ...dados, atualizadoEm: this.iso() };
    bucket.kits.set(kitId, clone(record));
    if (dados.status && dados.status !== atual.status) {
      this.registrarAudit(organizationId, {
        correlationId: `whatsapp:kit:${kitId}`,
        eventType: "whatsapp.kit_concluido",
        payload: { kitId, status: dados.status, itens: record.itens.map((i) => ({ nome: i.nome, status: i.status })) },
      });
    }
    return clone(record);
  }

  async findGrupoByWahaGroupId(wahaGroupId: string): Promise<GrupoWhatsappRecord | null> {
    const ref = this.wahaGroupIndex.get(wahaGroupId);
    const g = ref ? this.ler(ref.organizationId).grupos.get(ref.id) : undefined;
    return g ? clone(g) : null;
  }

  async listGruposWhatsapp(organizationId: string): Promise<GrupoWhatsappRecord[]> {
    return [...this.ler(organizationId).grupos.values()].map(clone);
  }

  // ---- Identidade -----------------------------------------------------------
  resolveRequestContext(input: ResolveRequestContextInput): Promise<ResolveRequestContextResult> {
    return resolverRequestContext(this, input);
  }

  resolverNivelEfetivo(aprovador: AprovadorRef, targetOrganizationId: string, escopo?: EscopoNivel): Promise<NivelPermissao | null> {
    return resolverNivelEfetivoCom(this, aprovador, targetOrganizationId, escopo);
  }

  // ---- Concessões + cofre -------------------------------------------------
  async createConcessao(organizationId: string, input: CreateConcessaoInput): Promise<ConcessaoFerramentaRecord> {
    const bucket = this.escrever(organizationId);
    const id = randomUUID();
    const record = validarConcessao(organizationId, id, input);
    if (
      [...bucket.concessoes.values()].some(
        (c) => c.record.toolKey === record.toolKey && c.record.agentId === record.agentId,
      )
    ) {
      throw new GovernanceError("CONFLITO", "Concessão já existe para esta ferramenta/agente.");
    }
    const encryptedSecret =
      input.secret !== undefined ? encryptSecret(input.secret, this.vaultKey, { aad: secretAad(organizationId, id) }) : null;
    bucket.concessoes.set(id, { record: clone(record), encryptedSecret });
    this.registrarAudit(organizationId, {
      correlationId: `governance:${id}`,
      eventType: "concessao.criada",
      agentId: record.agentId,
      payload: { concessaoId: id, toolKey: record.toolKey, modo: record.modo, hasSecret: record.hasSecret },
    });
    return record;
  }

  async listConcessoes(organizationId: string, filtro: ListConcessoesFiltro = {}): Promise<ConcessaoFerramentaRecord[]> {
    const somenteAtivas = filtro.somenteAtivas ?? true;
    return [...this.ler(organizationId).concessoes.values()]
      .map((c) => c.record)
      .filter((c) => !somenteAtivas || c.ativa)
      .filter((c) => filtro.agentId === undefined || c.agentId === null || c.agentId === filtro.agentId)
      .filter((c) => filtro.nivelPermissao === undefined || c.minNivelPermissao <= filtro.nivelPermissao)
      .sort((a, b) => a.toolKey.localeCompare(b.toolKey))
      .map(clone);
  }

  async getConcessaoSecret(organizationId: string, concessaoId: string): Promise<string | null> {
    assertUuid(concessaoId, "concessaoId");
    const c = this.ler(organizationId).concessoes.get(concessaoId);
    if (!c) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
    if (!c.encryptedSecret) return null;
    return decryptSecret(c.encryptedSecret, this.vaultKey, { aad: secretAad(organizationId, concessaoId) });
  }

  async rotacionarSegredoConcessao(organizationId: string, concessaoId: string, secret: string): Promise<void> {
    const bucket = this.escrever(organizationId);
    assertUuid(concessaoId, "concessaoId");
    assertTexto(secret, "secret");
    const c = bucket.concessoes.get(concessaoId);
    if (!c) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
    c.encryptedSecret = encryptSecret(secret, this.vaultKey, { aad: secretAad(organizationId, concessaoId) });
    c.record.hasSecret = true;
    this.registrarAudit(organizationId, {
      correlationId: `governance:${concessaoId}`,
      eventType: "concessao.segredo_rotacionado",
      payload: { concessaoId },
    });
  }

  /** Apenas para testes/diagnóstico: envelope cifrado bruto (nunca texto puro). */
  peekEncryptedSecret(organizationId: string, concessaoId: string): string | null {
    return this.ler(organizationId).concessoes.get(concessaoId)?.encryptedSecret ?? null;
  }

  // ---- Agentes & Skills dinâmicos ----------------------------------------
  private agentePorId(
    bucket: TenantBucket,
    agentId: string,
    escopo: EscopoRegistro = "organizacao",
  ): AgenteDinamicoRecord | undefined {
    for (const a of bucket.agentes.values()) if (a.agentId === agentId && a.escopo === escopo) return a;
    return undefined;
  }

  async createAgenteDinamico(organizationId: string, input: CreateAgenteDinamicoInput): Promise<AgenteDinamicoRecord> {
    const bucket = this.escrever(organizationId);
    const definition = validarAgenteDinamico(input);
    const escopo = lerEscopo(input.escopo);
    await validarCamada(this, organizationId, escopo);
    if (this.agentePorId(bucket, definition.id, escopo)) {
      throw new GovernanceError("CONFLITO", `Agente '${definition.id}' já existe nesta Organização.`);
    }
    const agora = this.iso();
    const record: AgenteDinamicoRecord = {
      id: randomUUID(),
      organizationId,
      agentId: definition.id,
      nome: definition.nome,
      tier: definition.tier,
      front: definition.front,
      parentDirectorId: definition.parentDirectorId,
      definition,
      status: "sandbox",
      criadoPor: input.criadoPor ?? null,
      aprovadoPor: null,
      criadoEm: agora,
      trainingConfig: emptyTrainingConfig(),
      origin: "architect_sandbox",
      deletedAt: null,
      atualizadoEm: agora,
      atualizadoPor: input.criadoPor ?? null,
      escopo,
    };
    bucket.agentes.set(record.id, clone(record));
    this.rebaixarPorAreaDoAgente(organizationId, record);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      eventType: "agente_dinamico.criado",
      userId: record.criadoPor,
      agentId: record.agentId,
      payload: { status: "sandbox", origin: record.origin, escopo },
    });
    return record;
  }

  async listAgentesDinamicos(
    organizationId: string,
    filtro: { status?: StatusDinamico; escopo?: EscopoRegistro } = {},
  ): Promise<AgenteDinamicoRecord[]> {
    const escopo = lerEscopo(filtro.escopo);
    return [...this.ler(organizationId).agentes.values()]
      .filter((a) => a.deletedAt === null && a.escopo === escopo)
      .filter((a) => !filtro.status || a.status === filtro.status)
      .sort((a, b) => a.agentId.localeCompare(b.agentId))
      .map(clone);
  }

  async definirStatusAgenteDinamico(
    organizationId: string,
    agentId: string,
    status: StatusDinamico,
    aprovador?: AprovadorRef,
    opts: EscopoOpcao = {},
  ): Promise<AgenteDinamicoRecord> {
    assertStatusDinamico(status);
    const escopo = lerEscopo(opts.escopo);
    if (status === "ativo") await exigirNivelEfetivo(this, aprovador, organizationId, NIVEL_APROVACAO_SANDBOX);
    const bucket = this.escrever(organizationId);
    const atual = this.agentePorId(bucket, agentId, escopo);
    if (!atual || atual.deletedAt !== null) throw new GovernanceError("NAO_ENCONTRADO", "Agente dinâmico não encontrado.");
    const record: AgenteDinamicoRecord = {
      ...atual,
      status,
      aprovadoPor: status === "ativo" ? aprovador!.userId : atual.aprovadoPor,
      definition: { ...atual.definition, status },
      atualizadoEm: this.iso(),
      atualizadoPor: aprovador?.userId ?? atual.atualizadoPor,
    };
    bucket.agentes.set(record.id, clone(record));
    this.rebaixarPorAreaDoAgente(organizationId, record);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      eventType: "agente_dinamico.status",
      userId: aprovador?.userId ?? null,
      agentId,
      payload: { de: atual.status, para: status, escopo },
    });
    return clone(record);
  }

  // ---- Agent Studio: Agentes ------------------------------------------------
  async upsertAgente(organizationId: string, input: UpsertAgenteInput): Promise<AgenteDinamicoRecord> {
    assertUuid(organizationId, "organizationId");
    const prep = prepararUpsertAgente(input);
    await validarCamada(this, organizationId, prep.escopo, prep.origin);
    const aprovadoPor = await aprovarSeAtivo(this, prep.status, input.aprovador, organizationId);
    const bucket = this.escrever(organizationId);
    const atual = this.agentePorId(bucket, prep.definition.id, prep.escopo);
    const agora = this.iso();
    const record: AgenteDinamicoRecord = {
      id: atual?.id ?? randomUUID(),
      organizationId,
      agentId: prep.definition.id,
      ...prep.identidade,
      definition: prep.definition,
      status: prep.status,
      criadoPor: atual ? atual.criadoPor : prep.ator,
      aprovadoPor: aprovadoPor ?? atual?.aprovadoPor ?? null,
      criadoEm: atual?.criadoEm ?? agora,
      trainingConfig: prep.trainingConfig,
      origin: prep.origin,
      deletedAt: null,
      atualizadoEm: agora,
      atualizadoPor: prep.ator,
      escopo: prep.escopo,
    };
    bucket.agentes.set(record.id, clone(record));
    this.rebaixarPorAreaDoAgente(organizationId, record);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      eventType: atual ? "agente.atualizado" : "agente.criado",
      userId: prep.ator,
      agentId: record.agentId,
      payload: {
        operacao: "upsert",
        origin: record.origin,
        escopo: record.escopo,
        status: record.status,
        campos: camposDoAjuste(record.definition),
        secoes: secoesDoAjuste(record.trainingConfig),
        restaurado: atual?.deletedAt != null,
        aprovadoPor,
      },
    });
    return clone(record);
  }

  async getAgente(
    organizationId: string,
    agentId: string,
    opts: { incluirExcluidos?: boolean; escopo?: EscopoRegistro } = {},
  ): Promise<AgenteDinamicoRecord | null> {
    const a = this.agentePorId(this.ler(organizationId), agentId, lerEscopo(opts.escopo));
    if (!a || (a.deletedAt !== null && !opts.incluirExcluidos)) return null;
    return clone(a);
  }

  async updateAgente(organizationId: string, agentId: string, patch: UpdateAgentePatch): Promise<AgenteDinamicoRecord> {
    const escopo = lerEscopo(patch?.escopo);
    const vigente = (b: TenantBucket) => {
      const a = this.agentePorId(b, agentId, escopo);
      if (!a || a.deletedAt !== null) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não encontrado.`);
      return a;
    };
    const previa = prepararUpdateAgente(vigente(this.ler(organizationId)), patch);
    const aprovadoPor = await aprovarSeAtivo(this, previa.status, patch.aprovador, organizationId);
    const bucket = this.escrever(organizationId);
    const atual = vigente(bucket);
    const prep = prepararUpdateAgente(atual, patch);
    if (prep.status === "ativo" && aprovadoPor === null) throw erroCorrida();
    const record: AgenteDinamicoRecord = {
      ...atual,
      nome: prep.identidade.nome,
      front: prep.identidade.front,
      parentDirectorId: prep.identidade.parentDirectorId,
      definition: prep.definition,
      status: prep.status,
      aprovadoPor: aprovadoPor ?? atual.aprovadoPor,
      trainingConfig: prep.trainingConfig,
      atualizadoEm: this.iso(),
      atualizadoPor: prep.ator,
    };
    bucket.agentes.set(record.id, clone(record));
    this.rebaixarPorAreaDoAgente(organizationId, record);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      eventType: "agente.atualizado",
      userId: prep.ator,
      agentId,
      payload: {
        operacao: "update",
        origin: record.origin,
        escopo: record.escopo,
        de: atual.status,
        para: record.status,
        campos: Object.keys(patch.definition ?? {}).sort(),
        treinamentoAlterado: patch.trainingConfig !== undefined,
        aprovadoPor,
      },
    });
    return clone(record);
  }

  async cloneAgente(organizationId: string, input: CloneAgenteInput): Promise<AgenteDinamicoRecord> {
    assertUuid(organizationId, "organizationId");
    const status = validarCloneInput(input);
    const escopo = lerEscopo(input.escopo);
    const montar = (b: TenantBucket) => {
      if (this.agentePorId(b, input.novoAgentId, escopo)) {
        throw new GovernanceError("CONFLITO", `Agente '${input.novoAgentId}' já existe nesta Organização.`);
      }
      const origem = this.agentePorId(b, input.sourceAgentId, escopo);
      return prepararCloneAgente(input, status, resolverFonteClone(input, origem?.deletedAt === null ? origem : undefined));
    };
    montar(this.ler(organizationId));
    await validarCamada(this, organizationId, escopo);
    const aprovadoPor = await aprovarSeAtivo(this, status, input.aprovador, organizationId);
    const bucket = this.escrever(organizationId);
    const prep = montar(bucket);
    const agora = this.iso();
    const record: AgenteDinamicoRecord = {
      id: randomUUID(),
      organizationId,
      agentId: prep.definition.id,
      ...prep.identidade,
      definition: prep.definition,
      status: prep.status,
      criadoPor: prep.ator,
      aprovadoPor,
      criadoEm: agora,
      trainingConfig: prep.trainingConfig,
      origin: "custom",
      deletedAt: null,
      atualizadoEm: agora,
      atualizadoPor: prep.ator,
      escopo,
    };
    bucket.agentes.set(record.id, clone(record));
    this.rebaixarPorAreaDoAgente(organizationId, record);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      eventType: "agente.clonado",
      userId: prep.ator,
      agentId: record.agentId,
      payload: { origemAgentId: input.sourceAgentId, origin: "custom", escopo, status: record.status, aprovadoPor },
    });
    return clone(record);
  }

  async deleteAgente(organizationId: string, agentId: string, opts: DeleteAgenteOptions = {}): Promise<DeleteAgenteResult> {
    assertExclusaoPermitida(agentId);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    const bucket = this.escrever(organizationId);
    const subordinados = [...bucket.agentes.values()]
      .filter(
        (a) => a.escopo === escopo && a.deletedAt === null && a.parentDirectorId === agentId && a.agentId !== agentId,
      )
      .map((a) => a.agentId)
      .sort();
    if (subordinados.length > 0) throw erroDiretorComSubordinados(agentId, subordinados);
    const atual = this.agentePorId(bucket, agentId, escopo);
    if (atual?.deletedAt != null) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' já está oculto.`);
    const agora = this.iso();
    let resultado: DeleteAgenteResult;
    let recordId: string;
    let origin: AgentOrigin;
    if (atual && !ehOrigemDeAjuste(atual.origin)) {
      // Criado nesta camada (custom/arquiteto): exclusão definitiva.
      bucket.agentes.delete(atual.id);
      resultado = { agentId, modo: "hard_delete" };
      recordId = atual.id;
      origin = atual.origin;
    } else {
      // Herdado: tombstone nesta camada (preserva os ajustes para uma restauração futura).
      let record: AgenteDinamicoRecord;
      if (atual) {
        record = {
          ...atual,
          status: "inativo",
          definition: { ...atual.definition, status: "inativo" },
          deletedAt: agora,
          atualizadoEm: agora,
          atualizadoPor: ator,
        };
      } else {
        if (!isCanonicalAgentId(agentId) && opts.canonicalSnapshot === undefined) {
          throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não encontrado.`);
        }
        const t = prepararSnapshotTombstone(agentId, opts.canonicalSnapshot);
        await validarCamada(this, organizationId, escopo, t.origin);
        record = {
          id: randomUUID(),
          organizationId,
          agentId,
          ...t.identidade,
          definition: t.definition,
          status: "inativo",
          criadoPor: ator,
          aprovadoPor: null,
          criadoEm: agora,
          trainingConfig: {},
          origin: t.origin,
          deletedAt: agora,
          atualizadoEm: agora,
          atualizadoPor: ator,
          escopo,
        };
      }
      bucket.agentes.set(record.id, clone(record));
      resultado = { agentId, modo: "tombstone" };
      recordId = record.id;
      origin = record.origin;
    }
    this.registrarAudit(organizationId, {
      correlationId: `governance:${recordId}`,
      eventType: "agente.excluido",
      userId: ator,
      agentId,
      payload: { modo: resultado.modo, origin, escopo },
    });
    this.rebaixarDoAgente(organizationId, agentId, escopo, "agente_excluido");
    return resultado;
  }

  async restaurarAgente(
    organizationId: string,
    agentId: string,
    opts: { escopo?: EscopoRegistro; atorUserId?: string | null } = {},
  ): Promise<RestaurarAgenteResult> {
    assertTexto(agentId, "agentId", 2);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    const bucket = this.escrever(organizationId);
    const atual = this.agentePorId(bucket, agentId, escopo);
    if (!atual || atual.deletedAt === null) {
      throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não está oculto nesta camada.`);
    }
    const { definition, remover } = prepararRestauracao(atual);
    const resultado: RestaurarAgenteResult = { agentId, modo: remover ? "removido" : "restaurado" };
    if (remover) {
      bucket.agentes.delete(atual.id);
    } else {
      bucket.agentes.set(
        atual.id,
        clone({ ...atual, definition, status: null, deletedAt: null, atualizadoEm: this.iso(), atualizadoPor: ator }),
      );
    }
    this.registrarAudit(organizationId, {
      correlationId: `governance:${atual.id}`,
      eventType: "agente.restaurado",
      userId: ator,
      agentId,
      payload: { modo: resultado.modo, origin: atual.origin, escopo },
    });
    this.rebaixarDoAgente(organizationId, agentId, escopo, "agente_restaurado");
    return resultado;
  }

  async apagarAjusteAgente(
    organizationId: string,
    agentId: string,
    opts: { escopo?: EscopoRegistro; atorUserId?: string | null } = {},
  ): Promise<{ agentId: string; removido: boolean }> {
    assertTexto(agentId, "agentId", 2);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    const bucket = this.escrever(organizationId);
    const atual = this.agentePorId(bucket, agentId, escopo);
    if (!atual || atual.deletedAt !== null || !ehOrigemDeAjuste(atual.origin)) return { agentId, removido: false };
    bucket.agentes.delete(atual.id);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${atual.id}`,
      eventType: "agente.ajuste_removido",
      userId: ator,
      agentId,
      payload: { origin: atual.origin, escopo, campos: camposDoAjuste(atual.definition) },
    });
    this.rebaixarDoAgente(organizationId, agentId, escopo, "ajuste_removido");
    return { agentId, removido: true };
  }

  async listAgentesEfetivos(organizationId: string, opts: EscopoOpcao = {}): Promise<AgentesEfetivosStore> {
    const escopo = lerEscopo(opts.escopo);
    const todos = [...this.ler(organizationId).agentes.values()]
      .filter((a) => a.escopo === escopo)
      .sort((a, b) => a.agentId.localeCompare(b.agentId));
    return {
      registros: todos.filter((a) => a.deletedAt === null).map(clone),
      ocultos: todos.filter((a) => a.deletedAt !== null).map((a) => a.agentId),
    };
  }

  // ---- Skills (POPs) ---------------------------------------------------------
  private versoesSkill(bucket: TenantBucket, skillName: string, escopo: EscopoRegistro): SkillDinamicaRecord[] {
    return [...bucket.skills.values()].filter((s) => s.skillName === skillName && s.escopo === escopo);
  }

  /** Grava uma nova versão (snapshot imutável); `ativo` desativa a versão ativa anterior. */
  private gravarVersaoSkill(
    organizationId: string,
    bucket: TenantBucket,
    dados: ReturnType<typeof validarSkillDinamica>,
  ): SkillDinamicaRecord {
    const versoes = this.versoesSkill(bucket, dados.frontmatter.name, dados.escopo);
    const versao = versoes.reduce((m, s) => Math.max(m, s.versao), 0) + 1;
    if (dados.status === "ativo") {
      for (const s of versoes) if (s.status === "ativo") bucket.skills.set(s.id, { ...s, status: "inativo" });
    }
    const record: SkillDinamicaRecord = {
      id: randomUUID(),
      organizationId,
      skillName: dados.frontmatter.name,
      agentId: dados.frontmatter.agentId,
      frontmatter: dados.frontmatter,
      instructions: dados.instructions,
      referencesJson: dados.references,
      status: dados.status,
      versao,
      criadoEm: this.iso(),
      criadoPor: dados.criadoPor,
      notaVersao: dados.notaVersao,
      deletedAt: null,
      escopo: dados.escopo,
    };
    bucket.skills.set(record.id, clone(record));
    return record;
  }

  async createSkillDinamica(organizationId: string, input: CreateSkillDinamicaInput): Promise<SkillDinamicaRecord> {
    assertUuid(organizationId, "organizationId");
    const dados = validarSkillDinamica(input);
    await validarCamada(this, organizationId, dados.escopo);
    const aprovadoPor = await aprovarSeAtivo(this, dados.status, input.aprovador, organizationId);
    const bucket = this.escrever(organizationId);
    const record = this.gravarVersaoSkill(organizationId, bucket, dados);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      eventType: "skill_dinamica.criada",
      userId: record.criadoPor,
      agentId: record.agentId,
      payload: { skillName: record.skillName, versao: record.versao, status: record.status, escopo: record.escopo, aprovadoPor },
    });
    return clone(record);
  }

  async updateSkillDinamica(
    organizationId: string,
    skillName: string,
    input: UpdateSkillDinamicaInput,
  ): Promise<SkillDinamicaRecord> {
    assertTexto(skillName, "skillName", 2);
    const escopo = lerEscopo(input?.escopo);
    const vigente = (b: TenantBucket) => {
      const base = this.versoesSkill(b, skillName, escopo)
        .filter((s) => s.deletedAt === null)
        .sort((a, c) => c.versao - a.versao)[0];
      if (!base) throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta Organização.`);
      return base;
    };
    const previa = prepararNovaVersaoSkill(skillName, vigente(this.ler(organizationId)), input);
    const aprovadoPor = await aprovarSeAtivo(this, previa.status, input.aprovador, organizationId);
    const bucket = this.escrever(organizationId);
    const dados = prepararNovaVersaoSkill(skillName, vigente(bucket), input);
    if (dados.status === "ativo" && aprovadoPor === null) throw erroCorrida();
    const record = this.gravarVersaoSkill(organizationId, bucket, dados);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      eventType: "skill_dinamica.versionada",
      userId: record.criadoPor,
      agentId: record.agentId,
      payload: { skillName, versao: record.versao, status: record.status, escopo, aprovadoPor },
    });
    return clone(record);
  }

  async deleteSkillDinamica(
    organizationId: string,
    skillName: string,
    opts: { atorUserId?: string | null; escopo?: EscopoRegistro } = {},
  ): Promise<{ skillName: string; versoesAfetadas: number }> {
    assertTexto(skillName, "skillName", 2);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    const bucket = this.escrever(organizationId);
    const vigentes = this.versoesSkill(bucket, skillName, escopo).filter((s) => s.deletedAt === null);
    if (vigentes.length === 0) {
      throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta Organização.`);
    }
    const agora = this.iso();
    for (const s of vigentes) bucket.skills.set(s.id, { ...s, status: "inativo", deletedAt: agora });
    this.registrarAudit(organizationId, {
      correlationId: `governance:skill:${skillName}`,
      eventType: "skill_dinamica.excluida",
      userId: ator,
      agentId: vigentes[0]!.agentId,
      payload: { skillName, versoesAfetadas: vigentes.length, escopo },
    });
    return { skillName, versoesAfetadas: vigentes.length };
  }

  async listSkillVersions(organizationId: string, skillName: string, opts: EscopoOpcao = {}): Promise<SkillDinamicaRecord[]> {
    assertTexto(skillName, "skillName", 2);
    return this.versoesSkill(this.ler(organizationId), skillName, lerEscopo(opts.escopo))
      .sort((a, b) => b.versao - a.versao)
      .map(clone);
  }

  async listSkillsDinamicas(
    organizationId: string,
    filtro: { agentId?: string; status?: StatusDinamico; escopo?: EscopoRegistro } = {},
  ): Promise<SkillDinamicaRecord[]> {
    const escopo = lerEscopo(filtro.escopo);
    return [...this.ler(organizationId).skills.values()]
      .filter((s) => s.deletedAt === null && s.escopo === escopo)
      .filter((s) => !filtro.agentId || s.agentId === filtro.agentId)
      .filter((s) => !filtro.status || s.status === filtro.status)
      .sort((a, b) => a.skillName.localeCompare(b.skillName) || a.versao - b.versao)
      .map(clone);
  }

  async definirStatusSkillDinamica(
    organizationId: string,
    skillId: string,
    status: StatusDinamico,
    aprovador?: AprovadorRef,
  ): Promise<SkillDinamicaRecord> {
    assertStatusDinamico(status);
    assertUuid(skillId, "skillId");
    if (status === "ativo") await exigirNivelEfetivo(this, aprovador, organizationId, NIVEL_APROVACAO_SANDBOX);
    const bucket = this.escrever(organizationId);
    const atual = bucket.skills.get(skillId);
    if (!atual || atual.deletedAt !== null) throw new GovernanceError("NAO_ENCONTRADO", "Skill dinâmica não encontrada.");
    if (status === "ativo") {
      // Apenas uma versão ativa por skill (na mesma camada).
      for (const s of bucket.skills.values()) {
        if (s.skillName === atual.skillName && s.escopo === atual.escopo && s.id !== skillId && s.status === "ativo") {
          s.status = "inativo";
        }
      }
    }
    const record = { ...atual, status };
    bucket.skills.set(skillId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${skillId}`,
      eventType: "skill_dinamica.status",
      userId: aprovador?.userId ?? null,
      agentId: atual.agentId,
      payload: { skillName: atual.skillName, versao: atual.versao, de: atual.status, para: status, escopo: atual.escopo },
    });
    return clone(record);
  }

  // ---- Pedidos de Agente (fazenda → Máxima) ------------------------------------
  async criarPedidoAgente(organizationId: string, input: CriarPedidoAgenteInput): Promise<PedidoAgenteRecord> {
    const bucket = this.escrever(organizationId);
    const dados = validarNovoPedido(input);
    if (this.orgs.get(organizationId)?.tipo !== "cliente") {
      throw new GovernanceError("ENTRADA_INVALIDA", "Pedidos de Agente são feitos por fazendas (Organização cliente).");
    }
    const agora = this.iso();
    const record: PedidoAgenteRecord = {
      id: randomUUID(),
      organizationId,
      ...dados,
      status: "novo",
      motivo: null,
      agenteId: null,
      agenteEscopo: null,
      avisoStatus: null,
      avisoEm: null,
      criadoEm: agora,
      atualizadoEm: agora,
      atualizadoPor: null,
    };
    bucket.pedidos.set(record.id, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: dados.correlationId ?? `governance:${record.id}`,
      eventType: "pedido_agente.criado",
      userId: dados.solicitanteUsuarioId,
      payload: { pedidoId: record.id, canal: record.canal },
    });
    return clone(record);
  }

  async listPedidosAgente(organizationId: string, filtro: ListPedidosAgenteFiltro = {}): Promise<PedidoAgenteRecord[]> {
    return [...this.ler(organizationId).pedidos.values()]
      .filter((p) => !filtro.status || p.status === filtro.status)
      .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm) || b.id.localeCompare(a.id))
      .slice(0, limitePedidos(filtro.limit))
      .map(clone);
  }

  async getPedidoAgente(organizationId: string, pedidoId: string): Promise<PedidoAgenteRecord | null> {
    if (!isUuid(pedidoId)) return null;
    const p = this.ler(organizationId).pedidos.get(pedidoId);
    return p ? clone(p) : null;
  }

  async atualizarPedidoAgente(
    organizationId: string,
    pedidoId: string,
    patch: AtualizarPedidoAgentePatch,
  ): Promise<PedidoAgenteRecord> {
    assertUuid(pedidoId, "pedidoId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.pedidos.get(pedidoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Pedido de agente não encontrado.");
    const { ator, ...dados } = prepararAtualizacaoPedido(atual, patch);
    const record: PedidoAgenteRecord = { ...atual, ...dados, atualizadoEm: this.iso(), atualizadoPor: ator };
    bucket.pedidos.set(pedidoId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${pedidoId}`,
      eventType: "pedido_agente.atualizado",
      userId: ator,
      agentId: record.agenteId,
      payload: { pedidoId, de: atual.status, para: record.status, avisoStatus: record.avisoStatus, agenteEscopo: record.agenteEscopo },
    });
    return clone(record);
  }

  // ---- Telas Vermelhas ----------------------------------------------------
  async abrirTelaVermelha(organizationId: string, input: AbrirTelaVermelhaInput): Promise<TelaVermelhaRecord> {
    const bucket = this.escrever(organizationId);
    const tela = prepararNovaTelaVermelha(organizationId, randomUUID(), input, this.now());
    bucket.telas.set(tela.id, clone(tela));
    this.registrarAudit(organizationId, {
      correlationId: input.correlationId ?? tela.workflowRunId,
      eventType: "tela_vermelha.aberta",
      agentId: tela.agentId,
      sopId: tela.sopId,
      payload: { telaId: tela.id, motivo: tela.motivo, acaoIrreversivel: tela.acaoIrreversivel },
    });
    return tela;
  }

  async getTelaVermelha(organizationId: string, telaId: string): Promise<TelaVermelhaRecord | null> {
    assertUuid(telaId, "telaId");
    const t = this.ler(organizationId).telas.get(telaId);
    return t ? clone(t) : null;
  }

  async listTelasVermelhas(
    organizationId: string,
    filtro: { status?: TelaVermelhaStatus } = {},
  ): Promise<TelaVermelhaRecord[]> {
    return [...this.ler(organizationId).telas.values()]
      .filter((t) => !filtro.status || t.status === filtro.status)
      .reverse()
      .map(clone);
  }

  async decidirTelaVermelha(organizationId: string, input: DecidirTelaVermelhaInput): Promise<TelaVermelhaRecord> {
    assertUuid(input.telaId, "telaId");
    if (!this.ler(organizationId).telas.has(input.telaId)) {
      throw new GovernanceError("NAO_ENCONTRADO", "Pedido de liberação não encontrado.");
    }
    const nivel = await this.resolverNivelEfetivo(input.aprovador, organizationId);
    if (nivel === null) throw new GovernanceError("NAO_AUTORIZADO", "Aprovador sem vínculo com esta Organização.");
    const bucket = this.escrever(organizationId);
    const atual = bucket.telas.get(input.telaId)!;
    if (atual.payloadHash) throw erroDecisaoDePedido();
    const atualizada = aplicarDecisaoTelaVermelha(
      atual,
      { ...input.aprovador, nivelPermissaoEfetivo: nivel, decisao: input.decisao, justificativa: input.justificativa },
      this.now(),
    );
    bucket.telas.set(atualizada.id, clone(atualizada));
    this.registrarAudit(organizationId, {
      correlationId: input.correlationId ?? atual.workflowRunId,
      eventType: "tela_vermelha.decisao",
      userId: input.aprovador.userId,
      agentId: atual.agentId,
      sopId: atual.sopId,
      payload: {
        telaId: atual.id,
        decisao: input.decisao,
        aprovadorOrganizationId: input.aprovador.organizationId,
        nivelPermissaoEfetivo: nivel,
        statusResultante: atualizada.status,
      },
    });
    return atualizada;
  }

  // ---- Agendamentos -------------------------------------------------------
  async createAgendamento(organizationId: string, input: CreateAgendamentoInput): Promise<AgendamentoOrgRecord> {
    const bucket = this.escrever(organizationId);
    const dados = validarAgendamento(input);
    const estado = this.estadoDestino(bucket);
    assertDestinoDaOrganizacao(null, dados, estado, this.sessaoDaRotina(organizationId, dados.payload, estado, null));
    const record: AgendamentoOrgRecord = {
      id: randomUUID(),
      organizationId,
      ...dados,
      ultimaExecucaoEm: null,
      modoEnvio: "bloqueada",
      modoAlteradoEm: null,
      modoAlteradoPor: null,
      versaoLiberada: null,
      areaLiberada: null,
      religadaEm: null,
      ocorrenciasAte: null,
    };
    bucket.agendamentos.set(record.id, clone(record));
    return record;
  }

  async listAgendamentos(
    organizationId: string,
    filtro: { somenteAtivos?: boolean } = {},
  ): Promise<AgendamentoOrgRecord[]> {
    return [...this.ler(organizationId).agendamentos.values()]
      .filter((a) => !filtro.somenteAtivos || a.ativo)
      .map(clone);
  }

  async registrarExecucaoAgendamento(organizationId: string, agendamentoId: string, em?: Date): Promise<void> {
    assertUuid(agendamentoId, "agendamentoId");
    const bucket = this.escrever(organizationId);
    const a = bucket.agendamentos.get(agendamentoId);
    if (!a) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
    const at = em ?? this.now();
    if (!a.ultimaExecucaoEm || new Date(a.ultimaExecucaoEm) < at) a.ultimaExecucaoEm = at.toISOString();
  }

  async reivindicarExecucaoAgendamento(organizationId: string, agendamentoId: string, at: Date): Promise<boolean> {
    assertUuid(agendamentoId, "agendamentoId");
    const a = this.ler(organizationId).agendamentos.get(agendamentoId);
    if (!a?.ativo || a.modoEnvio !== "real" || (a.ultimaExecucaoEm && new Date(a.ultimaExecucaoEm) >= inicioDoMinuto(at))) return false;
    a.ultimaExecucaoEm = at.toISOString();
    return true;
  }

  /** O número por onde a rotina sairia atende a Organização? Sem número conhecido não há o que conferir. */
  private sessaoDaRotina(organizationId: string, payload: Record<string, unknown> | null, estado: EstadoDestinoRotina, area: string | null): boolean {
    const nome = sessaoDoDestino(payload, estado.grupos, area);
    return nome === null || this.sessaoAtende(organizationId, nome);
  }

  private estadoDestino(bucket: TenantBucket): EstadoDestinoRotina {
    return { grupos: [...bucket.grupos.values()], usuarios: [...bucket.usuarios.values()] };
  }

  private rebaixarRotina(organizationId: string, atual: AgendamentoOrgRecord, detalhe: Record<string, unknown>): void {
    const { mudanca, audit } = prepararRebaixamento(atual, detalhe);
    Object.assign(atual, mudanca, { modoAlteradoEm: this.iso() });
    this.registrarAudit(organizationId, audit);
  }

  /** Devolve a `bloqueada` toda rotina liberada cujo destino deixou de ser o revisado. */
  private rebaixarDesatualizadas(organizationId: string, detalhe: Record<string, unknown>): void {
    const bucket = this.escrever(organizationId);
    const estado = this.estadoDestino(bucket);
    for (const a of bucket.agendamentos.values()) {
      if (a.modoEnvio !== "bloqueada" && !liberacaoVigente(a, estado)) this.rebaixarRotina(organizationId, a, detalhe);
    }
  }

  private rebaixarPorAreaDoAgente(organizationId: string, agente: AgenteDinamicoRecord): void {
    if (agente.escopo !== "organizacao") return;
    for (const a of this.escrever(organizationId).agendamentos.values()) {
      if (a.agentId !== agente.agentId || a.modoEnvio === "bloqueada" || a.areaLiberada === null) continue;
      if (destinoDependeDaArea(a.payload) && a.areaLiberada !== areaDoRegistro(agente)) {
        this.rebaixarRotina(organizationId, a, { motivo: "area_do_agente" });
      }
    }
  }

  /** O agente saiu da equipe ou voltou como era: o que foi revisado não é mais o que roda. */
  private rebaixarDoAgente(organizationId: string, agentId: string, escopo: EscopoRegistro, motivo: string): void {
    if (escopo !== "organizacao") return;
    for (const a of this.escrever(organizationId).agendamentos.values()) {
      if (a.agentId === agentId && a.modoEnvio !== "bloqueada") this.rebaixarRotina(organizationId, a, { motivo });
    }
  }

  private interromperVencidas(organizationId: string, agora: Date, agendamentoId?: string): number {
    const bucket = this.escrever(organizationId);
    let total = 0;
    for (const e of bucket.execucoes.values()) {
      if (e.status !== "reservada" || Date.parse(e.expiraEm) > agora.getTime()) continue;
      if (agendamentoId !== undefined && e.agendamentoId !== agendamentoId) continue;
      Object.assign(e, { status: "interrompida", finalizadaEm: agora.toISOString() });
      this.registrarAudit(organizationId, auditDaExecucao(bucket.agendamentos.get(e.agendamentoId) ?? null, e, "rotina.interrompida"));
      total += 1;
    }
    return total;
  }

  private outraCobrancaEmCurso(bucket: TenantBucket, rotina: AgendamentoOrgRecord): boolean {
    if (!ehCobrancaDePlanos(rotina.payload)) return false;
    return [...bucket.execucoes.values()].some((e) => e.status === "reservada" && ehCobrancaDePlanos(bucket.agendamentos.get(e.agendamentoId)?.payload));
  }

  async reservarExecucaoRotina(
    organizationId: string,
    agendamentoId: string,
    input: ReservarExecucaoInput,
  ): Promise<ReservaExecucaoRotina> {
    assertUuid(agendamentoId, "agendamentoId");
    const bucket = this.escrever(organizationId);
    const rotina = bucket.agendamentos.get(agendamentoId);
    if (!rotina) return { ok: false, motivo: "inexistente" };
    // Cobranças esperam umas pelas outras: a vencida de outra rotina também precisa sair do caminho.
    this.interromperVencidas(organizationId, input.agora, ehCobrancaDePlanos(rotina.payload) ? undefined : agendamentoId);
    const daRotina = [...bucket.execucoes.values()].filter((e) => e.agendamentoId === agendamentoId);
    const encerradas = daRotina.filter((e) => e.envios > 0 && (e.status === "concluida" || e.status === "falhou")).map((e) => e.finalizadaEm!);
    const estado = this.estadoDestino(bucket);
    const motivo = motivoParaNaoReservar(
      rotina,
      { emCurso: daRotina.some((e) => e.status === "reservada") || this.outraCobrancaEmCurso(bucket, rotina), ultimoEnvioEncerradoEm: encerradas.sort().at(-1) ?? null },
      input,
      estado,
      this.sessaoDaRotina(organizationId, rotina.payload, estado, input.area ?? rotina.areaLiberada),
    );
    const detalhe = rebaixaNaReserva(input.origem, motivo);
    if (detalhe) this.rebaixarRotina(organizationId, rotina, detalhe);
    if (motivo) return { ok: false, motivo };
    const agora = input.agora.toISOString();
    const execucao: ExecucaoRotinaRecord = {
      id: randomUUID(),
      organizationId,
      agendamentoId,
      origem: input.origem,
      modo: input.modo,
      previstaEm: input.previstaEm?.toISOString() ?? null,
      status: "reservada",
      envios: 0,
      correlationId: input.correlationId,
      versao: versaoDaExecucao(rotina, estado),
      reservadaEm: agora,
      expiraEm: new Date(input.agora.getTime() + RESERVA_ROTINA_MS).toISOString(),
      finalizadaEm: null,
    };
    bucket.execucoes.set(execucao.id, execucao);
    if (input.origem === "automatica") rotina.ocorrenciasAte = execucao.previstaEm;
    if (!rotina.ultimaExecucaoEm || Date.parse(rotina.ultimaExecucaoEm) < input.agora.getTime()) rotina.ultimaExecucaoEm = agora;
    return { ok: true, execucao: clone(execucao), rotina: clone(rotina), grupos: estado.grupos.map(clone) };
  }

  async autorizarEnvioRotina(organizationId: string, execucaoId: string, agora: Date): Promise<boolean> {
    assertUuid(execucaoId, "execucaoId");
    const bucket = this.escrever(organizationId);
    const execucao = bucket.execucoes.get(execucaoId);
    if (!execucao) return false;
    const rotina = bucket.agendamentos.get(execucao.agendamentoId) ?? null;
    const estado = this.estadoDestino(bucket);
    const sessaoOk = this.sessaoDaRotina(organizationId, rotina?.payload ?? null, estado, rotina?.areaLiberada ?? null);
    if (!envioAindaVale(execucao, rotina, estado, agora, sessaoOk)) return false;
    if (cliquePulaOcorrencia(execucao, rotina)) {
      rotina.ocorrenciasAte = execucao.previstaEm;
      this.registrarAudit(organizationId, auditDaExecucao(rotina, execucao, "rotina.pulada"));
    }
    execucao.envios += 1;
    execucao.expiraEm = new Date(agora.getTime() + RESERVA_ROTINA_MS).toISOString();
    return true;
  }

  async finalizarExecucaoRotina(
    organizationId: string,
    execucaoId: string,
    status: Exclude<StatusExecucaoRotina, "reservada" | "interrompida">,
    agora: Date,
  ): Promise<boolean> {
    assertUuid(execucaoId, "execucaoId");
    const execucao = this.escrever(organizationId).execucoes.get(execucaoId);
    if (execucao?.status !== "reservada") return false;
    Object.assign(execucao, { status, finalizadaEm: agora.toISOString() });
    return true;
  }

  async interromperExecucoesVencidas(organizationId: string, agora: Date): Promise<number> {
    return this.interromperVencidas(organizationId, agora);
  }

  async pingBanco(organizationId: string): Promise<void> {
    this.ler(organizationId);
  }

  async registrarOcorrenciasPerdidas(organizationId: string, agendamentoId: string, perdidas: OcorrenciasPerdidas): Promise<boolean> {
    assertUuid(agendamentoId, "agendamentoId");
    const rotina = this.escrever(organizationId).agendamentos.get(agendamentoId);
    if (!rotina || !aindaNaoTratada(rotina, perdidas.ultima)) return false;
    rotina.ocorrenciasAte = perdidas.ultima.toISOString();
    this.registrarAudit(organizationId, auditDaPerda(rotina, perdidas));
    return true;
  }

  // ---- Audit log ------------------------------------------------------------
  async appendAuditLog(organizationId: string, input: AppendAuditLogInput): Promise<AuditLogRecord> {
    return this.registrarAudit(organizationId, input);
  }

  async listAuditLogs(organizationId: string, filtro: ListAuditLogsFiltro = {}): Promise<AuditLogRecord[]> {
    return [...this.ler(organizationId).audit]
      .filter((a) => !filtro.correlationId || a.correlationId === filtro.correlationId)
      .filter((a) => !filtro.eventType || a.eventType === filtro.eventType)
      .reverse()
      .slice(0, limiteAudit(filtro.limit))
      .map(clone);
  }

  // ---- Conversas do Playground (0006) --------------------------------------
  async listConversasPlayground(
    organizationId: string,
    operadorId: string,
    filtro: { limit?: number } = {},
  ): Promise<PlaygroundConversaRecord[]> {
    assertOperador(operadorId);
    return [...this.ler(organizationId).conversas.values()]
      .map((c) => c.record)
      .filter((c) => c.operadorId === operadorId)
      .sort((a, b) => b.atualizadoEm.localeCompare(a.atualizadoEm))
      .slice(0, limiteConversas(filtro.limit))
      .map(clone);
  }

  async getConversaPlayground(
    organizationId: string,
    operadorId: string,
    conversaId: string,
  ): Promise<PlaygroundConversaDetalheRecord | null> {
    assertOperador(operadorId);
    assertUuid(conversaId, "conversaId");
    const c = this.ler(organizationId).conversas.get(conversaId);
    if (!c || c.record.operadorId !== operadorId) return null;
    return clone({ ...c.record, turnos: c.turnos });
  }

  async registrarTurnoPlayground(
    organizationId: string,
    input: RegistrarTurnoPlaygroundInput,
  ): Promise<{ conversa: PlaygroundConversaRecord; turno: PlaygroundTurnoSalvo }> {
    const dados = validarTurnoPlayground(input);
    const bucket = this.escrever(organizationId);
    const agora = this.iso();
    let entrada = bucket.conversas.get(dados.conversaId);
    if (!entrada) {
      // Espelha a PK global: o mesmo id em outra Organização é conflito.
      for (const [orgId, outro] of this.buckets) {
        if (orgId !== organizationId && outro.conversas.has(dados.conversaId)) {
          throw new GovernanceError("CONFLITO", "Conversa pertence a outra Organização.");
        }
      }
      entrada = {
        record: {
          id: dados.conversaId,
          organizationId,
          operadorId: dados.operadorId,
          titulo: tituloAutomaticoConversa(dados.texto),
          personaUserId: dados.personaUserId,
          personaNome: dados.personaNome,
          canal: dados.canal,
          alvo: dados.alvo,
          targetOrganizationId: dados.targetOrganizationId,
          sessoes: {},
          totalTurnos: 0,
          criadoEm: agora,
          atualizadoEm: agora,
        },
        turnos: [],
      };
      bucket.conversas.set(dados.conversaId, entrada);
    } else if (entrada.record.operadorId !== dados.operadorId) {
      throw new GovernanceError("CONFLITO", "Conversa pertence a outro operador.");
    }
    const turno: PlaygroundTurnoSalvo = {
      id: randomUUID(),
      ordem: entrada.record.totalTurnos,
      personaNome: dados.personaNome,
      canal: dados.canal,
      alvo: dados.alvo,
      texto: dados.texto,
      enviadoEm: new Date(dados.enviadoEm).toISOString(),
      estado: dados.estado,
      resposta: dados.resposta,
      erro: dados.erro,
      eventos: dados.eventos,
      duracaoMs: dados.duracaoMs,
    };
    entrada.turnos.push(clone(turno));
    entrada.record = {
      ...entrada.record,
      personaUserId: dados.personaUserId,
      personaNome: dados.personaNome,
      canal: dados.canal,
      alvo: dados.alvo,
      targetOrganizationId: dados.targetOrganizationId,
      sessoes: { ...entrada.record.sessoes, ...dados.sessoes },
      totalTurnos: entrada.record.totalTurnos + 1,
      atualizadoEm: agora,
    };
    return { conversa: clone(entrada.record), turno };
  }

  async renomearConversaPlayground(
    organizationId: string,
    operadorId: string,
    conversaId: string,
    titulo: string,
  ): Promise<PlaygroundConversaRecord> {
    assertOperador(operadorId);
    assertUuid(conversaId, "conversaId");
    const novo = validarTituloConversa(titulo);
    const entrada = this.escrever(organizationId).conversas.get(conversaId);
    if (!entrada || entrada.record.operadorId !== operadorId) throw erroConversaNaoEncontrada();
    entrada.record = { ...entrada.record, titulo: novo, atualizadoEm: this.iso() };
    return clone(entrada.record);
  }

  async deleteConversaPlayground(organizationId: string, operadorId: string, conversaId: string): Promise<void> {
    assertOperador(operadorId);
    assertUuid(conversaId, "conversaId");
    const bucket = this.escrever(organizationId);
    const entrada = bucket.conversas.get(conversaId);
    if (!entrada || entrada.record.operadorId !== operadorId) throw erroConversaNaoEncontrada();
    bucket.conversas.delete(conversaId);
  }

  // ---- Migration 0009 — Conversas reais de WhatsApp -------------------------
  async registrarMensagemWhatsapp(
    organizationId: string,
    input: RegistrarMensagemWhatsappInput,
  ): Promise<{ conversa: WhatsappConversaRecord; mensagem: WhatsappMensagemRecord }> {
    const dados = validarRegistrarMensagemWhatsapp(input);
    const bucket = this.escrever(organizationId);
    const agoraIso = (dados.enviadoDate ?? this.now()).toISOString();
    let entrada = [...bucket.whatsappConversas.values()].find(
      (c) => c.record.sessionName === dados.sessionName && c.record.chatId === dados.chatId,
    );
    if (!entrada) {
      const id = randomUUID();
      entrada = {
        record: {
          id,
          organizationId,
          sessionName: dados.sessionName,
          chatId: dados.chatId,
          canal: dados.canal,
          titulo: dados.tituloFallback,
          contatoTelefone: dados.contatoTelefone,
          contatoNome: dados.contatoNome,
          usuarioId: dados.usuarioId,
          grupoId: dados.grupoId,
          riskProfile: dados.riskProfile,
          totalMensagens: 0,
          totalTurnosAgente: 0,
          totalErros: 0,
          totalGuardrails: 0,
          ultimaMensagemPreview: null,
          ultimoStatus: null,
          ultimoAgenteId: null,
          agentePausado: false,
          observacoesOperador: null,
          criadoEm: agoraIso,
          atualizadoEm: agoraIso,
        },
        mensagens: [],
      };
      bucket.whatsappConversas.set(id, entrada);
    }

    const ordem = entrada.record.totalMensagens + 1;
    const mensagem: WhatsappMensagemRecord = {
      id: randomUUID(),
      conversaId: entrada.record.id,
      ordem,
      direcao: dados.direcao,
      providerMessageId: dados.providerMessageId,
      correlationId: dados.correlationId,
      remetenteTelefone: dados.remetenteTelefone,
      remetenteNome: dados.remetenteNome,
      remetenteUsuarioId: dados.remetenteUsuarioId,
      texto: dados.texto,
      textoTranscrito: dados.textoTranscrito,
      midia: dados.midia,
      statusExecucao: dados.statusExecucao,
      statusEntrega: dados.statusEntrega,
      erroEntrega: dados.erroEntrega,
      agenteId: dados.agenteId,
      modeloUsado: dados.modeloUsado,
      latenciaMs: dados.latenciaMs,
      raioX: dados.raioX,
      eventos: dados.eventos,
      enviadoEm: agoraIso,
    };
    entrada.mensagens.push(clone(mensagem));
    entrada.record = {
      ...entrada.record,
      titulo: dados.tituloExplicit ?? entrada.record.titulo,
      contatoTelefone: dados.contatoTelefone ?? entrada.record.contatoTelefone,
      contatoNome: dados.contatoNome ?? entrada.record.contatoNome,
      usuarioId: dados.usuarioId ?? entrada.record.usuarioId,
      grupoId: dados.grupoId ?? entrada.record.grupoId,
      riskProfile: dados.riskProfile,
      totalMensagens: ordem,
      totalTurnosAgente: entrada.record.totalTurnosAgente + dados.incTurnos,
      totalErros: entrada.record.totalErros + dados.incErros,
      totalGuardrails: entrada.record.totalGuardrails + dados.incGuardrails,
      ultimaMensagemPreview: dados.preview ?? entrada.record.ultimaMensagemPreview,
      ultimoStatus: dados.ultimoStatus ?? entrada.record.ultimoStatus,
      ultimoAgenteId: dados.agenteId ?? entrada.record.ultimoAgenteId,
      atualizadoEm: agoraIso,
    };
    return { conversa: clone(entrada.record), mensagem: clone(mensagem) };
  }

  async findWhatsappConversaByChat(
    organizationId: string,
    sessionName: string,
    chatId: string,
  ): Promise<WhatsappConversaRecord | null> {
    assertTexto(sessionName, "sessionName", 1);
    assertTexto(chatId, "chatId", 1);
    const entrada = [...this.ler(organizationId).whatsappConversas.values()].find(
      (c) => c.record.sessionName === sessionName.trim() && c.record.chatId === chatId.trim(),
    );
    return entrada ? clone(entrada.record) : null;
  }

  async listWhatsappConversas(
    organizationId: string,
    filtro: ListWhatsappConversasFiltro = {},
  ): Promise<ListWhatsappConversasResult> {
    const todasEntradas = [...this.ler(organizationId).whatsappConversas.values()];
    const q = filtro.q?.trim().toLowerCase() || "";
    const filtradas = todasEntradas
      .map((e) => e.record)
      .filter((c) => {
        if (filtro.canal && c.canal !== filtro.canal) return false;
        if (filtro.sessionName && c.sessionName !== filtro.sessionName) return false;
        if (filtro.status && c.ultimoStatus !== filtro.status) return false;
        if (filtro.agenteId && c.ultimoAgenteId !== filtro.agenteId) return false;
        if (filtro.somenteComAlerta && !conversaTemAlerta(c)) return false;
        if (filtro.somentePausadas && !c.agentePausado) return false;
        if (q) {
          const hay = [
            c.titulo,
            c.contatoNome ?? "",
            c.contatoTelefone ?? "",
            c.chatId,
            c.sessionName,
            c.ultimaMensagemPreview ?? "",
            c.observacoesOperador ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.atualizadoEm.localeCompare(a.atualizadoEm) || b.id.localeCompare(a.id));

    const offset = offsetWhatsappConversas(filtro.offset);
    const limit = limiteWhatsappConversas(filtro.limit);
    const conversas = filtradas.slice(offset, offset + limit).map(clone);

    let totalMensagens = 0;
    let totalTurnosAgente = 0;
    let totalErros = 0;
    let totalGuardrails = 0;
    let totalPausadas = 0;
    let somaLatencia = 0;
    let countLatencia = 0;
    let enviadas = 0;
    let falhasEntrega = 0;
    for (const e of todasEntradas) {
      totalMensagens += e.record.totalMensagens;
      totalTurnosAgente += e.record.totalTurnosAgente;
      totalErros += e.record.totalErros;
      totalGuardrails += e.record.totalGuardrails;
      if (e.record.agentePausado) totalPausadas += 1;
      for (const m of e.mensagens) {
        if (m.direcao === "outbound_agente" && m.latenciaMs !== null) {
          somaLatencia += m.latenciaMs;
          countLatencia += 1;
        }
        if (m.statusEntrega === "enviada") enviadas += 1;
        else if (m.statusEntrega === "falha") falhasEntrega += 1;
      }
    }
    const tentativasEntrega = enviadas + falhasEntrega;
    return {
      conversas,
      total: filtradas.length,
      metricas: {
        totalConversas: todasEntradas.length,
        totalMensagens,
        totalTurnosAgente,
        totalErros,
        totalGuardrails,
        totalPausadas,
        latenciaMediaMs: countLatencia > 0 ? Math.round(somaLatencia / countLatencia) : null,
        taxaEntregaPct:
          tentativasEntrega > 0 ? Math.round((enviadas / tentativasEntrega) * 1000) / 10 : null,
      },
    };
  }

  async getWhatsappConversa(
    organizationId: string,
    conversaId: string,
    opts: { limit?: number } = {},
  ): Promise<WhatsappConversaDetalheRecord | null> {
    assertUuid(conversaId, "conversaId");
    const entrada = this.ler(organizationId).whatsappConversas.get(conversaId);
    if (!entrada) return null;
    const lim = limiteWhatsappMensagens(opts.limit);
    const mensagens = entrada.mensagens.slice(-lim).map(clone);
    return clone({ ...entrada.record, mensagens });
  }

  async updateWhatsappConversa(
    organizationId: string,
    conversaId: string,
    patch: UpdateWhatsappConversaPatch,
  ): Promise<WhatsappConversaRecord> {
    assertUuid(conversaId, "conversaId");
    const { dados, campos } = validarPatchWhatsappConversa(patch);
    const bucket = this.escrever(organizationId);
    const entrada = bucket.whatsappConversas.get(conversaId);
    if (!entrada) throw erroWhatsappConversaNaoEncontrada();
    entrada.record = {
      ...entrada.record,
      ...(dados.agentePausado !== undefined ? { agentePausado: dados.agentePausado } : {}),
      ...(dados.observacoesOperador !== undefined ? { observacoesOperador: dados.observacoesOperador } : {}),
      atualizadoEm: this.iso(),
    };
    this.registrarAudit(organizationId, {
      correlationId: `governance:${conversaId}`,
      eventType: "whatsapp_conversa.atualizada",
      payload: {
        conversaId,
        sessionName: entrada.record.sessionName,
        chatId: mascararContato(entrada.record.chatId),
        campos,
        agentePausado: entrada.record.agentePausado,
      },
    });
    return clone(entrada.record);
  }

  // ---- Migration 0003 — produto completo ------------------------------------
  async listAllOrganizacoes(): Promise<OrganizacaoRecord[]> {
    return [...this.orgs.values()].map(clone).sort(ordenarOrganizacoes);
  }

  async findUsuarioByAuthUserId(authUserId: string): Promise<UsuarioRecord | null> {
    const ref = this.authUserIndex.get(normalizarAuthUserId(authUserId));
    const u = ref ? this.ler(ref.organizationId).usuarios.get(ref.id) : undefined;
    return u ? clone(u) : null;
  }

  async updateUsuario(
    organizationId: string,
    usuarioId: string,
    patch: UpdateUsuarioPatch,
    { primeiroAcesso = false }: { primeiroAcesso?: boolean } = {},
  ): Promise<UsuarioRecord> {
    assertUuid(usuarioId, "usuarioId");
    const dados = validarPatchUsuario(patch);
    // Lido antes da linha: daqui até gravar nada espera.
    const decide = (dados.email !== undefined || dados.authUserId !== undefined) && (await this.decideOuVaiDecidir({ organizationId, usuarioId }));
    const bucket = this.escrever(organizationId);
    const atual = bucket.usuarios.get(usuarioId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
    const record: UsuarioRecord = { ...atual, ...dados };
    const trocaNumero = telefoneCanonico(record.telefoneWhatsapp) !== telefoneCanonico(atual.telefoneWhatsapp);
    if (trocaNumero && this.donosDoTelefone(record.telefoneWhatsapp).length > 0) throw erroTelefoneEmUso();
    if (trocaNumero && this.cadastroProtegido()) throw erroTrocaDeNumero();
    const temNivel4 = () =>
      this.papeisDe(organizationId, usuarioId).some((p) => p.nivelPermissao === 4) ||
      [...bucket.carteiras.values()].some((c) => c.usuarioId === usuarioId && c.nivelPermissao === 4);
    if (record.ativo && !atual.ativo && temNivel4() && this.cadastroProtegido()) throw erroReativarNivel4();
    if (primeiroAcesso && atual.authUserId !== null) throw erroLoginJaVinculado();
    const interna = this.orgs.get(organizationId)?.tipo === "interna";
    if (
      mudaIdentidade(atual, record) &&
      !identidadeLiberada(atual, record, { interna, primeiroAcesso }) &&
      ((interna && temNivel4()) || decide) &&
      this.cadastroProtegido()
    ) {
      throw erroTrocaDeLogin();
    }
    if (record.authUserId !== null && record.authUserId !== atual.authUserId) {
      const dono = this.authUserIndex.get(record.authUserId);
      if (dono && dono.id !== usuarioId) {
        throw new GovernanceError("CONFLITO", "Este usuário do Supabase Auth já está vinculado a outro usuário.");
      }
    }
    // Índice único global acompanha a mudança (mesma semântica da UNIQUE constraint).
    if (record.authUserId !== atual.authUserId) {
      if (atual.authUserId !== null) this.authUserIndex.delete(atual.authUserId);
      if (record.authUserId !== null) this.authUserIndex.set(record.authUserId, { organizationId, id: usuarioId });
    }
    bucket.usuarios.set(usuarioId, clone(record));
    const campos = camposDoPatch(dados);
    if (mudaDestinoPrivado(dados)) this.rebaixarDesatualizadas(organizationId, { motivo: "pessoa_alterada", usuarioId });
    if (campos.length > 0) {
      this.registrarAudit(organizationId, {
        correlationId: `governance:${usuarioId}`,
        eventType: "usuario.atualizado",
        payload: { usuarioId, campos },
      });
    }
    if (trocaNumero || (atual.ativo && !record.ativo)) await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId });
    return clone(record);
  }

  async listPapeis(organizationId: string): Promise<PapelRecord[]> {
    return [...this.ler(organizationId).papeis.values()].sort((a, b) => a.nome.localeCompare(b.nome)).map(clone);
  }

  async revogarPapel(organizationId: string, usuarioId: string, papelId: string): Promise<void> {
    assertUuid(usuarioId, "usuarioId");
    assertUuid(papelId, "papelId");
    const bucket = this.escrever(organizationId);
    const vinculo = [...bucket.usuarioPapeis.values()].find((up) => up.usuarioId === usuarioId && up.papelId === papelId);
    if (!vinculo) throw new GovernanceError("NAO_ENCONTRADO", "Este Papel não está atribuído a este usuário.");
    const niveis = this.niveisDe(organizationId, papelId);
    bucket.usuarioPapeis.delete(vinculo.id);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${usuarioId}`,
      eventType: "papel.revogado",
      payload: { usuarioId, papelId },
    });
    await this.invalidarRebaixados(organizationId, niveis);
  }

  async deleteCarteira(organizationId: string, carteiraId: string): Promise<void> {
    assertUuid(carteiraId, "carteiraId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.carteiras.get(carteiraId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Carteira não encontrada.");
    bucket.carteiras.delete(carteiraId);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${carteiraId}`,
      eventType: "carteira.excluida",
      payload: { carteiraId, usuarioId: atual.usuarioId, targetOrganizationId: atual.targetOrganizationId },
    });
    await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId: atual.usuarioId }, [atual.targetOrganizationId], true);
  }

  async listCarteirasDaOrg(organizationId: string): Promise<CarteiraDetalhadaRecord[]> {
    const bucket = this.ler(organizationId);
    return [...bucket.carteiras.values()]
      .flatMap((c): CarteiraDetalhadaRecord[] => {
        const usuario = bucket.usuarios.get(c.usuarioId);
        const alvo = this.orgs.get(c.targetOrganizationId);
        if (!usuario || !alvo) return [];
        return [
          {
            ...clone(c),
            usuarioNome: usuario.nome,
            targetOrganizationNome: alvo.nome,
            targetOrganizationSlug: alvo.slug,
          },
        ];
      })
      .sort(
        (a, b) =>
          a.usuarioNome.localeCompare(b.usuarioNome) || a.targetOrganizationSlug.localeCompare(b.targetOrganizationSlug),
      );
  }

  async deleteGrupoWhatsapp(organizationId: string, grupoId: string): Promise<void> {
    assertUuid(grupoId, "grupoId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.grupos.get(grupoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Grupo WhatsApp não encontrado.");
    bucket.grupos.delete(grupoId);
    bucket.participantes.delete(grupoId);
    this.wahaGroupIndex.delete(atual.wahaGroupId);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${grupoId}`,
      eventType: "grupo_whatsapp.excluido",
      payload: { grupoId, wahaGroupId: mascararContato(atual.wahaGroupId) },
    });
    this.rebaixarDesatualizadas(organizationId, { motivo: "grupo_excluido", grupoId });
  }

  async listSessoesWaha(organizationId: string): Promise<SessaoWahaRecord[]> {
    return [...this.ler(organizationId).sessoes.values()]
      .sort((a, b) => a.sessionName.localeCompare(b.sessionName))
      .map(clone);
  }

  async updateConcessao(
    organizationId: string,
    concessaoId: string,
    patch: UpdateConcessaoPatch,
  ): Promise<ConcessaoFerramentaRecord> {
    assertUuid(concessaoId, "concessaoId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.concessoes.get(concessaoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
    const { record, campos } = prepararPatchConcessao(atual.record, patch);
    if (
      [...bucket.concessoes.values()].some(
        (c) => c.record.id !== concessaoId && c.record.toolKey === record.toolKey && c.record.agentId === record.agentId,
      )
    ) {
      throw new GovernanceError("CONFLITO", "Concessão já existe para esta ferramenta/agente.");
    }
    const encryptedSecret =
      patch.secret !== undefined
        ? encryptSecret(patch.secret, this.vaultKey, { aad: secretAad(organizationId, concessaoId) })
        : atual.encryptedSecret;
    bucket.concessoes.set(concessaoId, { record: clone(record), encryptedSecret });
    this.registrarAudit(organizationId, {
      correlationId: `governance:${concessaoId}`,
      eventType: "concessao.atualizada",
      agentId: record.agentId,
      payload: { concessaoId, toolKey: record.toolKey, campos, hasSecret: record.hasSecret },
    });
    return clone(record);
  }

  async deleteConcessao(organizationId: string, concessaoId: string): Promise<void> {
    assertUuid(concessaoId, "concessaoId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.concessoes.get(concessaoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
    bucket.concessoes.delete(concessaoId);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${concessaoId}`,
      eventType: "concessao.excluida",
      agentId: atual.record.agentId,
      payload: { concessaoId, toolKey: atual.record.toolKey },
    });
  }

  async updateAgendamento(
    organizationId: string,
    agendamentoId: string,
    patch: UpdateAgendamentoPatch,
    autorId: string | null = null,
  ): Promise<AgendamentoOrgRecord> {
    assertUuid(agendamentoId, "agendamentoId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.agendamentos.get(agendamentoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
    const dados = prepararPatchAgendamento(atual, patch);
    const estado = this.estadoDestino(bucket);
    assertDestinoDaOrganizacao(atual, dados, estado, this.sessaoDaRotina(organizationId, dados.payload, estado, areaConhecida(atual, dados)));
    const bloqueio = prepararBloqueioPorEdicao(atual, dados, autorId);
    const record: AgendamentoOrgRecord = {
      ...atual,
      ...dados,
      ...(bloqueio && { ...bloqueio.mudanca, modoAlteradoEm: this.now().toISOString() }),
      ...(dados.ativo && !atual.ativo ? { religadaEm: this.iso() } : {}),
      ...(atual.cronExpr !== dados.cronExpr || atual.timezone !== dados.timezone ? { ocorrenciasAte: null } : {}),
    };
    bucket.agendamentos.set(agendamentoId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${agendamentoId}`,
      userId: autorId,
      eventType: "agendamento.atualizado",
      agentId: record.agentId,
      sopId: record.sopId,
      payload: { agendamentoId, campos: camposDoPatch(patch), ativo: record.ativo, cronExpr: record.cronExpr },
    });
    if (bloqueio) this.registrarAudit(organizationId, bloqueio.audit);
    return clone(record);
  }

  async alterarModoEnvioAgendamento(
    organizationId: string,
    agendamentoId: string,
    modo: ModoEnvioRotina,
    autorId: string | null,
    opcoes: AlterarModoEnvioOpcoes = {},
  ): Promise<AgendamentoOrgRecord> {
    assertUuid(agendamentoId, "agendamentoId");
    const mudanca = prepararModoEnvio(modo, autorId);
    const bucket = this.escrever(organizationId);
    const atual = bucket.agendamentos.get(agendamentoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
    const estado = this.estadoDestino(bucket);
    const liberacao = prepararLiberacao(atual, modo, estado, opcoes, this.sessaoDaRotina(organizationId, atual.payload, estado, opcoes.area ?? null));
    const audit = auditModoEnvio(atual, modo, autorId);
    Object.assign(atual, mudanca, liberacao, { modoAlteradoEm: this.now().toISOString() });
    this.registrarAudit(organizationId, audit);
    return clone(atual);
  }

  async deleteAgendamento(organizationId: string, agendamentoId: string): Promise<void> {
    assertUuid(agendamentoId, "agendamentoId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.agendamentos.get(agendamentoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
    bucket.agendamentos.delete(agendamentoId);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${agendamentoId}`,
      eventType: "agendamento.excluido",
      agentId: atual.agentId,
      sopId: atual.sopId,
      payload: { agendamentoId },
    });
  }

  async getAgendamento(organizationId: string, agendamentoId: string): Promise<AgendamentoOrgRecord | null> {
    assertUuid(agendamentoId, "agendamentoId");
    const a = this.ler(organizationId).agendamentos.get(agendamentoId);
    return a ? clone(a) : null;
  }

  // ---- Conexões e Funções de IA (migration 0010) ------------------------------
  private conexaoInterna(organizationId: string, conexaoId: string): ProvedorInterno {
    assertUuid(conexaoId, "conexaoId");
    const p = this.ler(organizationId).provedores.get(conexaoId);
    if (!p) throw erroConexaoNaoEncontrada();
    return p;
  }

  private assertNomeConexaoLivre(organizationId: string, nome: string, exceto?: string): void {
    for (const p of this.ler(organizationId).provedores.values()) {
      if (p.record.nome === nome && p.record.id !== exceto) throw erroNomeConexaoDuplicado(nome);
    }
  }

  async createConexaoIa(organizationId: string, input: CreateConexaoIaInput, ator?: AtorAlteracao): Promise<ProvedorLlmRecord> {
    const prep = validarCriacaoConexao(input);
    const quem = validarAtor(ator);
    const bucket = this.escrever(organizationId);
    this.assertNomeConexaoLivre(organizationId, prep.nome);
    const agora = this.iso();
    const record: ProvedorLlmRecord = {
      id: randomUUID(),
      organizationId,
      provider: prep.provider,
      nome: prep.nome,
      baseUrl: prep.baseUrl,
      ativo: prep.ativo,
      hasKey: true,
      keyHint: mascararChaveApi(prep.apiKey),
      ultimoTesteEm: null,
      ultimoTesteStatus: null,
      ultimoTesteMensagem: null,
      modelos: [],
      criadoEm: agora,
      atualizadoEm: agora,
    };
    const encryptedApiKey = encryptSecret(prep.apiKey, this.vaultKey, { aad: llmAad(organizationId, prep.provider) });
    bucket.provedores.set(record.id, { record: clone(record), encryptedApiKey });
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      userId: quem.usuarioId,
      eventType: "conexao_ia.criada",
      payload: auditConexao(record, { ator: quem.nome }),
    });
    return clone(record);
  }

  async updateConexaoIa(
    organizationId: string,
    conexaoId: string,
    patch: UpdateConexaoIaPatch,
    ator?: AtorAlteracao,
  ): Promise<ProvedorLlmRecord> {
    const atual = this.conexaoInterna(organizationId, conexaoId);
    const prep = validarPatchConexao(patch, atual.record.provider);
    const quem = validarAtor(ator);
    this.escrever(organizationId);
    if (prep.nome !== undefined) this.assertNomeConexaoLivre(organizationId, prep.nome, conexaoId);
    const record: ProvedorLlmRecord = {
      ...atual.record,
      ...(prep.nome !== undefined ? { nome: prep.nome } : {}),
      ...(prep.baseUrl !== undefined ? { baseUrl: prep.baseUrl } : {}),
      ...(prep.ativo !== undefined ? { ativo: prep.ativo } : {}),
      ...(prep.apiKey !== undefined ? { keyHint: mascararChaveApi(prep.apiKey) } : {}),
      atualizadoEm: this.iso(),
    };
    const encryptedApiKey =
      prep.apiKey !== undefined
        ? encryptSecret(prep.apiKey, this.vaultKey, { aad: llmAad(organizationId, record.provider) })
        : atual.encryptedApiKey;
    const antes = clone(atual.record);
    atual.record = clone(record);
    atual.encryptedApiKey = encryptedApiKey;
    this.registrarAudit(organizationId, {
      correlationId: `governance:${record.id}`,
      userId: quem.usuarioId,
      eventType: "conexao_ia.atualizada",
      payload: auditConexao(record, { ator: quem.nome, mudancas: mudancasConexao(antes, record, prep.apiKey !== undefined) }),
    });
    return clone(record);
  }

  async deleteConexaoIa(organizationId: string, conexaoId: string, ator?: AtorAlteracao): Promise<void> {
    const atual = this.conexaoInterna(organizationId, conexaoId);
    const quem = validarAtor(ator);
    const bucket = this.escrever(organizationId);
    const usos = usosDaConexao(conexaoId, [...bucket.iaFuncoes.values()]);
    if (usos.length > 0) throw erroConexaoEmUso(atual.record.nome, usos);
    bucket.provedores.delete(conexaoId);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${conexaoId}`,
      userId: quem.usuarioId,
      eventType: "conexao_ia.excluida",
      payload: auditConexao(atual.record, { ator: quem.nome }),
    });
  }

  async listProvedoresLlm(organizationId: string): Promise<ProvedorLlmRecord[]> {
    return [...this.ler(organizationId).provedores.values()]
      .map((p) => clone(p.record))
      .sort((a, b) => a.provider.localeCompare(b.provider) || a.criadoEm.localeCompare(b.criadoEm) || a.nome.localeCompare(b.nome));
  }

  async getConexaoIaSecret(
    organizationId: string,
    conexaoId: string,
  ): Promise<{ provider: LlmProviderId; nome: string; apiKey: string; baseUrl: string | null; ativo: boolean } | null> {
    assertUuid(conexaoId, "conexaoId");
    const p = this.ler(organizationId).provedores.get(conexaoId);
    if (!p) return null;
    const apiKey = decryptSecret(p.encryptedApiKey, this.vaultKey, { aad: llmAad(organizationId, p.record.provider) });
    return { provider: p.record.provider, nome: p.record.nome, apiKey, baseUrl: p.record.baseUrl, ativo: p.record.ativo };
  }

  async getProvedorLlmSecret(
    organizationId: string,
    provider: LlmProviderId,
  ): Promise<{ apiKey: string; baseUrl: string | null } | null> {
    assertProvider(provider);
    const p = [...this.ler(organizationId).provedores.values()]
      .filter((x) => x.record.provider === provider && x.record.ativo)
      .sort((a, b) => a.record.criadoEm.localeCompare(b.record.criadoEm))[0];
    if (!p) return null;
    const apiKey = decryptSecret(p.encryptedApiKey, this.vaultKey, { aad: llmAad(organizationId, provider) });
    return { apiKey, baseUrl: p.record.baseUrl };
  }

  async registrarTesteConexaoIa(
    organizationId: string,
    conexaoId: string,
    resultado: ResultadoTesteConexaoInput,
  ): Promise<ProvedorLlmRecord> {
    const p = this.conexaoInterna(organizationId, conexaoId);
    const teste = validarResultadoTeste(resultado);
    this.escrever(organizationId);
    p.record = {
      ...p.record,
      ultimoTesteEm: (resultado.em ?? this.now()).toISOString(),
      ultimoTesteStatus: teste.status,
      ultimoTesteMensagem: teste.mensagem,
      ...(teste.modelos ? { modelos: teste.modelos } : {}),
      atualizadoEm: this.iso(),
    };
    this.registrarAudit(organizationId, {
      correlationId: `governance:${p.record.id}`,
      eventType: "conexao_ia.testada",
      payload: auditConexao(p.record, { status: teste.status, mensagem: teste.mensagem }),
    });
    return clone(p.record);
  }

  async listIaFuncoes(organizationId: string): Promise<IaFuncaoRecord[]> {
    return [...this.ler(organizationId).iaFuncoes.values()].map((f) => clone(f)).sort((a, b) => a.funcao.localeCompare(b.funcao));
  }

  async upsertIaFuncao(
    organizationId: string,
    funcao: IaFuncaoId,
    input: UpsertIaFuncaoInput,
    ator?: AtorAlteracao,
  ): Promise<IaFuncaoRecord> {
    assertIaFuncao(funcao);
    const dados = validarUpsertIaFuncao(input);
    const quem = validarAtor(ator);
    const bucket = this.escrever(organizationId);
    for (const ref of [dados.principal, dados.reserva]) {
      if (!ref) continue;
      const conexao = bucket.provedores.get(ref.conexaoId);
      if (!conexao) throw erroConexaoNaoEncontrada();
      if (!conexao.record.ativo) throw erroConexaoDesativada(conexao.record.nome);
    }
    const antes = bucket.iaFuncoes.get(funcao) ?? null;
    const record: IaFuncaoRecord = {
      organizationId,
      funcao,
      principal: dados.principal,
      reserva: dados.reserva,
      parametros: dados.parametros,
      atualizadoPor: quem.nome,
      atualizadoEm: this.iso(),
    };
    bucket.iaFuncoes.set(funcao, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:ia-funcao:${funcao}`,
      userId: quem.usuarioId,
      eventType: "ia_funcao.atualizada",
      payload: auditFuncao(antes, record, quem),
    });
    return clone(record);
  }

  /** Apenas para testes/diagnóstico: envelope cifrado bruto da chave da conexão (nunca texto puro). */
  peekEncryptedApiKey(organizationId: string, conexaoId: string): string | null {
    return this.ler(organizationId).provedores.get(conexaoId)?.encryptedApiKey ?? null;
  }

  // ---- Migration 0004 — CRUD completo ---------------------------------------
  async updateOrganizacao(organizationId: string, patch: UpdateOrganizacaoPatch): Promise<OrganizacaoRecord> {
    assertUuid(organizationId, "organizationId");
    const { dados, campos } = validarPatchOrganizacao(patch);
    const atual = this.orgs.get(organizationId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    assertOrganizacaoEditavel(atual, dados);
    if (dados.parametrosMetodologia) dados.parametrosMetodologia = preservarChavesReservadas(dados.parametrosMetodologia, atual.parametrosMetodologia);
    const record: OrganizacaoRecord = { ...atual, ...dados };
    this.orgs.set(organizationId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${organizationId}`,
      eventType: "organizacao.atualizada",
      payload: auditPatchOrganizacao(organizationId, dados, campos),
    });
    return clone(record);
  }

  async deleteOrganizacao(organizationId: string): Promise<DeleteOrganizacaoResult> {
    assertUuid(organizationId, "organizationId");
    const org = this.orgs.get(organizationId);
    if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    if (org.tipo === "interna") throw erroInternaProtegida();
    const bucket = this.escrever(organizationId);
    const result: DeleteOrganizacaoResult = {
      organizationId,
      slug: org.slug,
      removidos: {
        unidades: bucket.unidades.size,
        papeis: bucket.papeis.size,
        concessoes: bucket.concessoes.size,
        provedoresLlm: bucket.provedores.size,
        agendamentos: bucket.agendamentos.size,
        agentesDinamicos: bucket.agentes.size,
        skillsDinamicas: bucket.skills.size,
      },
    };
    // Cascata (espelha os FKs ON DELETE CASCADE): Carteiras de OUTRAS Organizações que apontam para ela.
    for (const outro of this.buckets.values()) {
      for (const [id, c] of outro.carteiras) if (c.targetOrganizationId === organizationId) outro.carteiras.delete(id);
    }
    // Libera imediatamente grupos, sessões WAHA e authUserIds vinculados à Organização removida.
    for (const indice of [this.wahaGroupIndex, this.sessionIndex, this.authUserIndex]) {
      for (const [chave, ref] of indice) if (ref.organizationId === organizationId) indice.delete(chave);
    }
    this.buckets.delete(organizationId);
    this.slugIndex.delete(org.slug);
    this.orgs.delete(organizationId);
    return result;
  }

  async updateUnidade(organizationId: string, unidadeId: string, patch: UpdateUnidadePatch): Promise<UnidadeRecord> {
    assertUuid(unidadeId, "unidadeId");
    const { dados, campos } = validarPatchUnidade(patch);
    const bucket = this.escrever(organizationId);
    const atual = bucket.unidades.get(unidadeId);
    if (!atual) throw erroUnidadeNaoEncontrada();
    const record: UnidadeRecord = { ...atual, ...dados };
    bucket.unidades.set(unidadeId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${unidadeId}`,
      eventType: "unidade.atualizada",
      payload: { unidadeId, campos },
    });
    return clone(record);
  }

  async deleteUnidade(organizationId: string, unidadeId: string): Promise<void> {
    assertUuid(unidadeId, "unidadeId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.unidades.get(unidadeId);
    if (!atual) throw erroUnidadeNaoEncontrada();
    const grupos = [...bucket.grupos.values()].filter((g) => g.unidadeId === unidadeId).length;
    const papeisComEscopo = [...bucket.papeis.values()].filter((p) => papelReferenciaUnidade(p, unidadeId)).length;
    if (grupos > 0 || papeisComEscopo > 0) throw erroUnidadeReferenciada(grupos, papeisComEscopo);
    bucket.unidades.delete(unidadeId);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${unidadeId}`,
      eventType: "unidade.excluida",
      payload: { unidadeId, nome: atual.nome, tipo: atual.tipo },
    });
  }

  async deleteUsuario(organizationId: string, usuarioId: string): Promise<void> {
    assertUuid(usuarioId, "usuarioId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.usuarios.get(usuarioId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
    // Cascata (FKs compostas ON DELETE CASCADE): papéis atribuídos e Carteiras do usuário.
    let papeisRemovidos = 0;
    for (const [id, up] of bucket.usuarioPapeis) {
      if (up.usuarioId === usuarioId) {
        bucket.usuarioPapeis.delete(id);
        papeisRemovidos++;
      }
    }
    let carteirasRemovidas = 0;
    const daCarteira: string[] = [];
    for (const [id, c] of bucket.carteiras) {
      if (c.usuarioId === usuarioId) {
        bucket.carteiras.delete(id);
        daCarteira.push(c.targetOrganizationId);
        carteirasRemovidas++;
      }
    }
    bucket.usuarios.delete(usuarioId);
    if (atual.authUserId !== null) this.authUserIndex.delete(atual.authUserId);
    // Sem telefone/e-mail no payload (PII).
    this.registrarAudit(organizationId, {
      correlationId: `governance:${usuarioId}`,
      eventType: "usuario.excluido",
      payload: { usuarioId, papeisRemovidos, carteirasRemovidas },
    });
    this.rebaixarDesatualizadas(organizationId, { motivo: "pessoa_excluida", usuarioId });
    await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId }, daCarteira);
  }

  async updatePapel(organizationId: string, papelId: string, patch: UpdatePapelPatch): Promise<PapelRecord> {
    assertUuid(papelId, "papelId");
    const { dados, campos } = validarPatchPapel(patch);
    const bucket = this.escrever(organizationId);
    const atual = bucket.papeis.get(papelId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Papel não encontrado nesta Organização.");
    if (dados.nome !== undefined && [...bucket.papeis.values()].some((p) => p.id !== papelId && p.nome === dados.nome)) {
      throw erroPapelDuplicado(dados.nome);
    }
    const record: PapelRecord = { ...atual, ...dados };
    const livre = () =>
      ![...bucket.papeis.values()].some((p) => p.id !== papelId && p.nivelPermissao === 4) &&
      ![...bucket.usuarioPapeis.values()].some((up) => up.papelId === papelId);
    if (viraNivel4(atual, record) && this.cadastroProtegido() && !livre()) throw erroNivel4();
    const niveis = this.niveisDe(organizationId, papelId);
    bucket.papeis.set(papelId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${papelId}`,
      eventType: "papel.atualizado",
      payload: { papelId, campos, nivelPermissao: record.nivelPermissao },
    });
    await this.invalidarRebaixados(organizationId, niveis);
    return clone(record);
  }

  async deletePapel(organizationId: string, papelId: string): Promise<void> {
    assertUuid(papelId, "papelId");
    const bucket = this.escrever(organizationId);
    const atual = bucket.papeis.get(papelId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Papel não encontrado nesta Organização.");
    const niveis = this.niveisDe(organizationId, papelId);
    let atribuicoesRemovidas = 0;
    for (const [id, up] of bucket.usuarioPapeis) {
      if (up.papelId === papelId) {
        bucket.usuarioPapeis.delete(id);
        atribuicoesRemovidas++;
      }
    }
    bucket.papeis.delete(papelId);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${papelId}`,
      eventType: "papel.excluido",
      payload: { papelId, nome: atual.nome, atribuicoesRemovidas },
    });
    await this.invalidarRebaixados(organizationId, niveis);
  }

  async updateCarteira(organizationId: string, carteiraId: string, nivelPermissao: NivelPermissao): Promise<CarteiraRecord> {
    assertUuid(carteiraId, "carteiraId");
    assertNivel(nivelPermissao, "nivelPermissao");
    const bucket = this.escrever(organizationId);
    const atual = bucket.carteiras.get(carteiraId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Carteira não encontrada.");
    if (nivelPermissao === 4 && atual.nivelPermissao !== 4 && this.cadastroProtegido()) throw erroNivel4();
    const record: CarteiraRecord = { ...atual, nivelPermissao };
    bucket.carteiras.set(carteiraId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${carteiraId}`,
      eventType: "carteira.atualizada",
      payload: {
        carteiraId,
        usuarioId: record.usuarioId,
        targetOrganizationId: record.targetOrganizationId,
        nivelAnterior: atual.nivelPermissao,
        nivelPermissao,
      },
    });
    if (nivelPermissao < atual.nivelPermissao) {
      await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId: atual.usuarioId }, [atual.targetOrganizationId], true);
    }
    return clone(record);
  }

  async updateGrupoWhatsapp(
    organizationId: string,
    grupoId: string,
    patch: UpdateGrupoWhatsappPatch,
  ): Promise<GrupoWhatsappRecord> {
    assertUuid(grupoId, "grupoId");
    const { dados, campos } = validarPatchGrupo(patch);
    const bucket = this.escrever(organizationId);
    const atual = bucket.grupos.get(grupoId);
    if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Grupo WhatsApp não encontrado.");
    // FK composta (organization_id, unidade_id): a Unidade precisa ser DESTA Organização.
    if (dados.unidadeId != null && !bucket.unidades.has(dados.unidadeId)) throw erroUnidadeNaoEncontrada();
    const record: GrupoWhatsappRecord = { ...atual, ...dados };
    if (dados.areas !== undefined || dados.todasAreas !== undefined) {
      assertGrupoConfiguravel(record.areas, record.todasAreas);
      record.configuradoEm = this.iso();
    }
    bucket.grupos.set(grupoId, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${grupoId}`,
      eventType: "grupo_whatsapp.atualizado",
      payload: { grupoId, wahaGroupId: mascararContato(record.wahaGroupId), campos },
    });
    if (mudaDestino(dados)) this.rebaixarDesatualizadas(organizationId, { motivo: "grupo_alterado", grupoId, campos });
    return clone(record);
  }

  /** Sessão pelo nome DENTRO do bucket da Organização (nunca pelo índice cross-tenant). */
  private sessaoDaOrg(bucket: TenantBucket, sessionName: string): SessaoWahaRecord | undefined {
    return [...bucket.sessoes.values()].find((s) => s.sessionName === sessionName);
  }

  async updateSessaoWaha(
    organizationId: string,
    sessionName: string,
    patch: UpdateSessaoWahaPatch,
  ): Promise<SessaoWahaRecord> {
    assertTexto(sessionName, "sessionName");
    const { dados, campos } = validarPatchSessao(patch);
    const bucket = this.escrever(organizationId);
    const atual = this.sessaoDaOrg(bucket, sessionName);
    if (!atual) throw erroSessaoNaoEncontrada();
    const record: SessaoWahaRecord = { ...atual, ...dados };
    bucket.sessoes.set(atual.id, clone(record));
    this.registrarAudit(organizationId, {
      correlationId: `governance:${atual.id}`,
      eventType: "sessao_waha.atualizada",
      payload: { sessionName, campos, riskProfile: record.riskProfile, status: record.status },
    });
    return clone(record);
  }

  async deleteSessaoWaha(organizationId: string, sessionName: string): Promise<void> {
    assertTexto(sessionName, "sessionName");
    const bucket = this.escrever(organizationId);
    const atual = this.sessaoDaOrg(bucket, sessionName);
    if (!atual) throw erroSessaoNaoEncontrada();
    // O Número da Máxima atende grupos de todas as Organizações (ADR-0015).
    const grupos = (await this.listGruposDaSessaoWhatsapp(sessionName)).length;
    if (grupos > 0) throw erroSessaoEmUso(grupos);
    bucket.sessoes.delete(atual.id);
    this.sessionIndex.delete(sessionName);
    this.registrarAudit(organizationId, {
      correlationId: `governance:${atual.id}`,
      eventType: "sessao_waha.excluida",
      payload: { sessionName, riskProfile: atual.riskProfile },
    });
  }
}

// ===========================================================================
// PostgresGovernanceStore
// ===========================================================================

export interface PostgresGovernanceStoreOptions {
  /** Pool existente (recomendado). Se omitido, usa `connectionString`. */
  pool?: pg.Pool;
  connectionString?: string;
  vaultKey: VaultKeyInput;
  /**
   * Papel NOBYPASSRLS assumido em cada transação via `SET LOCAL ROLE`.
   * Padrão `maxima_app` (criado pela migration). `null` desativa (a conexão já usa um papel sem BYPASSRLS).
   */
  runtimeRole?: string | null;
  /** Limite máximo de conexões no pool criado internamente (padrão: 3, seguro para serverless/Supavisor). */
  poolMax?: number;
  now?: () => Date;
  /** Só semente e script de implantação: ver `cadastro.ts`. O servidor nunca liga. */
  cadastroInicial?: boolean;
}

type LookupSetting =
  | "app.lookup_telefone_whatsapp"
  | "app.lookup_waha_group_id"
  | "app.lookup_session_name"
  | "app.lookup_auth_user_id";

const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null);

const toOrganizacao = (r: OrganizacaoRow): OrganizacaoRecord => ({
  id: r.id,
  slug: r.slug,
  nome: r.nome,
  tipo: r.tipo,
  ativa: r.ativa,
  parametrosMetodologia: r.parametrosMetodologia,
  criadoEm: iso(r.criadoEm),
});
const toUnidade = (r: UnidadeRow): UnidadeRecord => ({ ...r, criadoEm: iso(r.criadoEm) });
const toUsuario = (r: UsuarioRow): UsuarioRecord => ({
  ...r,
  telefoneVerificadoEm: isoOrNull(r.telefoneVerificadoEm),
  elegivelEm: isoOrNull(r.elegivelEm),
  criadoEm: iso(r.criadoEm),
});
const toPapel = (r: PapelRow): PapelRecord => ({ ...r, nivelPermissao: r.nivelPermissao as NivelPermissao });
const toCarteira = (r: CarteiraRow): CarteiraRecord => ({ ...r, nivelPermissao: r.nivelPermissao as NivelPermissao });
const toSessao = (r: SessaoWahaRow): SessaoWahaRecord => ({
  ...r,
  ultimoEventoEm: isoOrNull(r.ultimoEventoEm),
  phoneNumber: r.phoneNumber ?? null,
  pushName: r.pushName ?? null,
  driver: r.driver === "waha" ? "waha" : "evolution",
  lastError: r.lastError ?? null,
  lid: r.lid ?? null,
});
const toGrupo = (r: GrupoWhatsappRow): GrupoWhatsappRecord => ({
  ...r,
  areas: [...r.areas],
  configuradoEm: isoOrNull(r.configuradoEm),
  apresentacaoEnviadaEm: isoOrNull(r.apresentacaoEnviadaEm),
  participantesAtualizadosEm: isoOrNull(r.participantesAtualizadosEm),
  criadoEm: iso(r.criadoEm),
});
const toParticipante = (r: WhatsappParticipanteRow): ParticipanteWhatsappRecord => ({
  ...r,
  papel: r.papel as PapelParticipanteWhatsapp,
  atualizadoEm: iso(r.atualizadoEm),
});
const toKit = (r: WhatsappKitRow): KitWhatsappRecord => ({
  id: r.id,
  organizationId: r.organizationId,
  unidadeId: r.unidadeId,
  nivelNaoCadastrado: r.nivelNaoCadastrado,
  administradores: [...r.administradores],
  status: r.status,
  solicitadoPor: r.solicitadoPor,
  itens: r.itens,
  proximoEm: isoOrNull(r.proximoEm),
  processandoAte: isoOrNull(r.processandoAte),
  criadoEm: iso(r.criadoEm),
  atualizadoEm: iso(r.atualizadoEm),
});
const toConcessao = (r: ConcessaoFerramentaRow): ConcessaoFerramentaRecord => ({
  id: r.id,
  organizationId: r.organizationId,
  agentId: r.agentId,
  toolKey: r.toolKey,
  nome: r.nome,
  tipo: r.tipo,
  modo: r.modo,
  minNivelPermissao: r.minNivelPermissao as NivelPermissao,
  ...(r.endpointUrl ? { endpointUrl: r.endpointUrl } : {}),
  capabilities: r.capabilities,
  config: r.config,
  ativa: r.ativa,
  hasSecret: r.encryptedSecret !== null,
});
const toAgente = (r: AgenteDinamicoRow): AgenteDinamicoRecord => ({
  ...r,
  tier: r.tier as AgenteDinamicoRecord["tier"],
  criadoEm: iso(r.criadoEm),
  trainingConfig: lerTreinamento(r.trainingConfig, r.origin),
  deletedAt: isoOrNull(r.deletedAt),
  atualizadoEm: iso(r.atualizadoEm),
});
const toSkill = (r: SkillDinamicaRow): SkillDinamicaRecord => ({
  ...r,
  criadoEm: iso(r.criadoEm),
  deletedAt: isoOrNull(r.deletedAt),
});
const toPedido = (r: SolicitacaoAgenteRow): PedidoAgenteRecord => ({
  ...r,
  avisoEm: isoOrNull(r.avisoEm),
  criadoEm: iso(r.criadoEm),
  atualizadoEm: iso(r.atualizadoEm),
});
/** Código, responsáveis e apresentação do Pedido de Liberação só saem por `store.liberacao`. */
const toTela = (r: TelaVermelhaRow): TelaVermelhaRecord => ({
  id: r.id,
  organizationId: r.organizationId,
  workflowRunId: r.workflowRunId,
  agentId: r.agentId,
  sopId: r.sopId,
  motivo: r.motivo,
  resumo: r.resumo,
  payloadExecutor: r.payloadExecutor,
  parecerAuditor: r.parecerAuditor,
  status: r.status,
  requiredApprovers: r.requiredApprovers,
  payloadHash: r.payloadHash,
  acaoIrreversivel: r.acaoIrreversivel as TelaVermelhaRecord["acaoIrreversivel"],
  minNivelAprovador: r.minNivelAprovador as NivelPermissao,
  aprovacoes: r.aprovacoes as TelaVermelhaRecord["aprovacoes"],
  criadoEm: iso(r.criadoEm),
  atualizadoEm: iso(r.atualizadoEm),
});
const toAgendamento = (r: AgendamentoOrgRow): AgendamentoOrgRecord => ({
  ...r,
  ultimaExecucaoEm: isoOrNull(r.ultimaExecucaoEm),
  modoAlteradoEm: isoOrNull(r.modoAlteradoEm),
  religadaEm: isoOrNull(r.religadaEm),
  ocorrenciasAte: isoOrNull(r.ocorrenciasAte),
});
const toExecucao = (r: ExecucaoRotinaRow): ExecucaoRotinaRecord => ({
  ...r,
  previstaEm: isoOrNull(r.previstaEm),
  reservadaEm: iso(r.reservadaEm),
  expiraEm: iso(r.expiraEm),
  finalizadaEm: isoOrNull(r.finalizadaEm),
});
const toAudit = (r: AuditLogRow): AuditLogRecord => ({ ...r, criadoEm: iso(r.criadoEm) });
const toConversaPlayground = (r: PlaygroundConversaRow): PlaygroundConversaRecord => ({
  id: r.id,
  organizationId: r.organizationId,
  operadorId: r.operadorId,
  titulo: r.titulo,
  personaUserId: r.personaUserId,
  personaNome: r.personaNome,
  canal: r.canal,
  alvo: r.alvo,
  targetOrganizationId: r.targetOrganizationId,
  sessoes: r.sessoes,
  totalTurnos: r.totalTurnos,
  criadoEm: iso(r.criadoEm),
  atualizadoEm: iso(r.atualizadoEm),
});
const toTurnoPlayground = (r: PlaygroundTurnoRow): PlaygroundTurnoSalvo => ({
  id: r.id,
  ordem: r.ordem,
  personaNome: r.personaNome,
  canal: r.canal,
  alvo: r.alvo,
  texto: r.texto,
  enviadoEm: iso(r.enviadoEm),
  estado: r.estado,
  resposta: r.resposta ?? null,
  erro: r.erro ?? null,
  eventos: r.eventos,
  duracaoMs: r.duracaoMs,
});
const toWhatsappConversa = (r: WhatsappConversaRow): WhatsappConversaRecord => ({
  id: r.id,
  organizationId: r.organizationId,
  sessionName: r.sessionName,
  chatId: r.chatId,
  canal: r.canal,
  titulo: r.titulo,
  contatoTelefone: r.contatoTelefone,
  contatoNome: r.contatoNome,
  usuarioId: r.usuarioId,
  grupoId: r.grupoId,
  riskProfile: r.riskProfile,
  totalMensagens: r.totalMensagens,
  totalTurnosAgente: r.totalTurnosAgente,
  totalErros: r.totalErros,
  totalGuardrails: r.totalGuardrails,
  ultimaMensagemPreview: r.ultimaMensagemPreview,
  ultimoStatus: r.ultimoStatus,
  ultimoAgenteId: r.ultimoAgenteId,
  agentePausado: r.agentePausado,
  observacoesOperador: r.observacoesOperador,
  criadoEm: iso(r.criadoEm),
  atualizadoEm: iso(r.atualizadoEm),
});
const toWhatsappMensagem = (r: WhatsappMensagemRow): WhatsappMensagemRecord => ({
  id: r.id,
  conversaId: r.conversaId,
  ordem: r.ordem,
  direcao: r.direcao,
  providerMessageId: r.providerMessageId,
  correlationId: r.correlationId,
  remetenteTelefone: r.remetenteTelefone,
  remetenteNome: r.remetenteNome,
  remetenteUsuarioId: r.remetenteUsuarioId,
  texto: r.texto,
  textoTranscrito: r.textoTranscrito,
  midia: r.midia ?? null,
  statusExecucao: r.statusExecucao,
  statusEntrega: r.statusEntrega ?? null,
  erroEntrega: r.erroEntrega,
  agenteId: r.agenteId,
  modeloUsado: r.modeloUsado,
  latenciaMs: r.latenciaMs,
  raioX: r.raioX ?? null,
  eventos: r.eventos,
  enviadoEm: iso(r.enviadoEm),
});
/** Nunca copia `encryptedApiKey`: a chave só sai decifrada por `getProvedorLlmSecret`. */
const toProvedorLlm = (r: ProvedorLlmRow): ProvedorLlmRecord => ({
  id: r.id,
  organizationId: r.organizationId,
  provider: r.provider,
  nome: r.nome,
  baseUrl: r.baseUrl,
  ativo: r.ativo,
  hasKey: typeof r.encryptedApiKey === "string" && r.encryptedApiKey.length > 0,
  keyHint: r.keyHint,
  ultimoTesteEm: isoOrNull(r.ultimoTesteEm),
  ultimoTesteStatus: r.ultimoTesteStatus,
  ultimoTesteMensagem: r.ultimoTesteMensagem ?? null,
  modelos: [...(r.modelos ?? [])],
  criadoEm: iso(r.criadoEm),
  atualizadoEm: iso(r.atualizadoEm),
});

const toIaFuncao = (r: IaFuncaoRow): IaFuncaoRecord => ({
  organizationId: r.organizationId,
  funcao: r.funcao,
  principal: r.principalConexaoId && r.principalModelo ? { conexaoId: r.principalConexaoId, modelo: r.principalModelo } : null,
  reserva: r.reservaConexaoId && r.reservaModelo ? { conexaoId: r.reservaConexaoId, modelo: r.reservaModelo } : null,
  parametros: { ...(r.parametros ?? {}) },
  atualizadoPor: r.atualizadoPor,
  atualizadoEm: iso(r.atualizadoEm),
});

function pgErrorCode(err: unknown): string | undefined {
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur && typeof cur === "object"; i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

function traduzirErroPg(err: unknown): never {
  if (err instanceof GovernanceError) throw err;
  switch (pgErrorCode(err)) {
    case "23505":
      throw new GovernanceError("CONFLITO", "Registro duplicado (violação de unicidade).");
    case "23503":
      throw new GovernanceError("NAO_ENCONTRADO", "Referência inexistente nesta Organização.");
    case "23514":
    case "22P02":
    case "23502":
      throw new GovernanceError("ENTRADA_INVALIDA", "Dados rejeitados pelas restrições do banco.");
    case "42501":
      throw new GovernanceError("NAO_AUTORIZADO", "Operação bloqueada pela política de isolamento (RLS).");
    default:
      throw err;
  }
}

export class PostgresGovernanceStore implements GovernanceStore {
  readonly kind = "postgres" as const;
  readonly db: GovernanceDb;
  readonly envios: EnviosStore;
  readonly liberacao: LiberacaoStore;
  readonly acoes: AcoesStore;
  private readonly pool: pg.Pool;
  private readonly ownsPool: boolean;
  private readonly vaultKey: Buffer;
  private readonly runtimeRole: string | null;
  private readonly now: () => Date;
  private readonly cadastroInicial: boolean;

  constructor(options: PostgresGovernanceStoreOptions) {
    if (options.pool) {
      this.pool = options.pool;
      this.ownsPool = false;
    } else if (options.connectionString) {
      this.pool = new pg.Pool({
        connectionString: options.connectionString,
        max: options.poolMax ?? 3,
        idleTimeoutMillis: 3_000,
        allowExitOnIdle: true,
      });
      this.ownsPool = true;
    } else {
      throw new GovernanceError("ENTRADA_INVALIDA", "Informe `pool` ou `connectionString`.");
    }
    const role = options.runtimeRole === undefined ? "maxima_app" : options.runtimeRole;
    if (role !== null && !/^[a-z_][a-z0-9_]{0,62}$/.test(role)) {
      throw new GovernanceError("ENTRADA_INVALIDA", "runtimeRole inválido.");
    }
    this.runtimeRole = role;
    this.vaultKey = parseVaultKey(options.vaultKey);
    this.now = options.now ?? (() => new Date());
    this.cadastroInicial = options.cadastroInicial ?? false;
    this.db = drizzle(this.pool, { schema: governanceSchema });
    const ctx: ContextoPostgres = {
      withTenant: (org, fn) => this.withTenant(org, fn),
      audit: (tx, org, input) => this.audit(tx, org, input),
      gravarChaveDaFicha: async (tx, org, chave, valor) => {
        const where = eq(organizacoes.id, org);
        const [atual] = await tx.select({ ficha: organizacoes.parametrosMetodologia }).from(organizacoes).where(where).for("update");
        if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
        await tx.update(organizacoes).set({ parametrosMetodologia: { ...atual.ficha, [chave]: valor } }).where(where);
      },
      now: () => this.now(),
    };
    this.envios = criarEnviosPostgres(ctx);
    this.liberacao = criarLiberacaoPostgres(ctx);
    this.acoes = criarAcoesPostgres(ctx);
  }

  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }

  private async assumirPapel(tx: GovernanceTx): Promise<void> {
    // Identificador validado por regex no construtor (SET ROLE não aceita bind parameter).
    if (this.runtimeRole) await tx.execute(sql.raw(`set local role "${this.runtimeRole}"`));
  }

  /**
   * Executa `fn` numa transação com `app.current_organization_id` = organizationId.
   * `set_config(..., true)` tem escopo de transação (equivalente a SET LOCAL), parametrizado.
   */
  async withTenant<T>(organizationId: string, fn: (tx: GovernanceTx) => Promise<T>): Promise<T> {
    assertUuid(organizationId, "organizationId");
    try {
      return await this.db.transaction(async (tx) => {
        await this.assumirPapel(tx);
        await tx.execute(sql`select set_config('app.current_organization_id', ${organizationId}, true)`);
        return fn(tx);
      });
    } catch (err) {
      traduzirErroPg(err);
    }
  }

  /** Lookup cross-tenant por chave exata, permitido apenas pelas policies `*_identity_lookup`. */
  private async withLookup<T>(setting: LookupSetting, value: string, fn: (tx: GovernanceTx) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction(async (tx) => {
        await this.assumirPapel(tx);
        await tx.execute(sql`select set_config(${setting}, ${value}, true)`);
        return fn(tx);
      });
    } catch (err) {
      traduzirErroPg(err);
    }
  }

  private async audit(tx: GovernanceTx, organizationId: string, input: AppendAuditLogInput): Promise<AuditLogRecord> {
    const dados = validarAudit(input);
    const [row] = await tx
      .insert(auditLogs)
      .values({ organizationId, ...dados, criadoEm: this.now() })
      .returning();
    return toAudit(row!);
  }

  // ---- Organizações & estrutura ------------------------------------------
  async createOrganizacao(input: CreateOrganizacaoInput): Promise<OrganizacaoRecord> {
    const org = validarOrganizacao(input);
    // A policy de INSERT exige id = app.current_organization_id(): a Organização "nasce" no próprio contexto.
    return this.withTenant(org.id, async (tx) => {
      const [row] = await tx
        .insert(organizacoes)
        .values({
          id: org.id,
          slug: org.slug,
          nome: org.nome,
          tipo: org.tipo,
          ativa: org.ativa,
          parametrosMetodologia: org.parametrosMetodologia,
          criadoEm: this.now(),
        })
        .returning();
      return toOrganizacao(row!);
    });
  }

  async getOrganizacao(organizationId: string): Promise<OrganizacaoRecord | null> {
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx.select().from(organizacoes).where(eq(organizacoes.id, organizationId));
      return row ? toOrganizacao(row) : null;
    });
  }

  async createUnidade(organizationId: string, input: CreateUnidadeInput): Promise<UnidadeRecord> {
    assertTexto(input.nome, "nome", 2);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .insert(unidades)
        .values({ organizationId, nome: input.nome.trim(), tipo: input.tipo, ativa: input.ativa ?? true, criadoEm: this.now() })
        .returning();
      return toUnidade(row!);
    });
  }

  async listUnidades(organizationId: string): Promise<UnidadeRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(unidades).where(eq(unidades.organizationId, organizationId)).orderBy(unidades.criadoEm)).map(
        toUnidade,
      ),
    );
  }

  // ---- Usuários & RBAC ----------------------------------------------------
  /** Há quem opere o Admin com Nível 4, por Papel ou Carteira: ver `cadastro.ts`. Troca a Organização do contexto e volta. */
  private async cadastroProtegido(tx: GovernanceTx, organizationId: string): Promise<boolean> {
    if (this.cadastroInicial) return false;
    const contexto = (org: string) => tx.execute(sql`select set_config('app.current_organization_id', ${org}, true)`);
    await tx.execute(sql`select set_config('app.admin_list_orgs', 'on', true)`);
    const internas = await tx.select({ id: organizacoes.id }).from(organizacoes).where(and(eq(organizacoes.tipo, "interna"), eq(organizacoes.ativa, true)));
    await tx.execute(sql`select set_config('app.admin_list_orgs', 'off', true)`);
    let protegido = false;
    for (const { id } of internas) {
      await contexto(id);
      const comLogin = and(eq(usuarios.organizationId, id), eq(usuarios.ativo, true), isNotNull(usuarios.authUserId));
      const linhas = await tx
        .select({ papel: papeis })
        .from(usuarioPapeis)
        .innerJoin(papeis, and(eq(papeis.id, usuarioPapeis.papelId), eq(papeis.organizationId, usuarioPapeis.organizationId)))
        .innerJoin(usuarios, and(eq(usuarios.id, usuarioPapeis.usuarioId), eq(usuarios.organizationId, usuarioPapeis.organizationId)))
        .where(and(comLogin, eq(papeis.nivelPermissao, 4)));
      const daCarteira = await tx
        .select({ id: carteiras.id })
        .from(carteiras)
        .innerJoin(usuarios, and(eq(usuarios.id, carteiras.usuarioId), eq(usuarios.organizationId, carteiras.organizationId)))
        .where(and(comLogin, eq(carteiras.nivelPermissao, 4)))
        .limit(1);
      protegido ||= daCarteira.length > 0 || linhas.some((l) => ehNivel4Pleno([toPapel(l.papel)]));
    }
    await contexto(organizationId);
    return protegido;
  }

  /** O Nível 4 desta pessoa foi pedido e ainda não valeu, ou ela responde por liberações de alguma Organização. */
  private async decideOuVaiDecidir(tx: GovernanceTx, ref: RefPessoa): Promise<boolean> {
    const pendente = and(
      eq(mudancasCadastro.organizationId, ref.organizationId),
      eq(mudancasCadastro.usuarioId, ref.usuarioId),
      eq(mudancasCadastro.tipo, "nivel4"),
      isNull(mudancasCadastro.encerradaEm),
    );
    if ((await contar(tx, mudancasCadastro, pendente!)) > 0) return true;
    await tx.execute(sql`select set_config('app.admin_list_orgs', 'on', true)`);
    const fichas = await tx.select({ ficha: organizacoes.parametrosMetodologia }).from(organizacoes);
    await tx.execute(sql`select set_config('app.admin_list_orgs', 'off', true)`);
    return ehResponsavel(fichas.map((f) => f.ficha), ref);
  }

  private async primeiroNivel4(tx: GovernanceTx, organizationId: string, usuarioId: string): Promise<boolean> {
    // Dois pedidos ao mesmo tempo não dão dois "primeiros".
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cadastro:${organizationId}`}, 0))`);
    const [org] = await tx.select({ tipo: organizacoes.tipo }).from(organizacoes).where(eq(organizacoes.id, organizationId));
    const [usuario] = await tx
      .select({ verificado: usuarios.telefoneVerificado })
      .from(usuarios)
      .where(and(eq(usuarios.organizationId, organizationId), eq(usuarios.id, usuarioId)));
    const comNivel4 = await tx
      .select({ id: usuarioPapeis.id })
      .from(usuarioPapeis)
      .innerJoin(papeis, and(eq(papeis.id, usuarioPapeis.papelId), eq(papeis.organizationId, usuarioPapeis.organizationId)))
      .where(and(eq(usuarioPapeis.organizationId, organizationId), eq(papeis.nivelPermissao, 4)))
      .limit(1);
    const retiradas = await tx
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(and(eq(auditLogs.organizationId, organizationId), inArray(auditLogs.eventType, [...EVENTOS_DE_RETIRADA])))
      .limit(1);
    return ehPrimeiroNivel4({
      cliente: org?.tipo === "cliente",
      jaTemNivel4: comNivel4.length > 0,
      houveRetirada: retiradas.length > 0,
      numeroVerificado: Boolean(usuario?.verificado),
    });
  }

  /** Nível de cada pessoa agora, pelos Papéis dela. */
  private async niveisDe(tx: GovernanceTx, organizationId: string, usuarioIds: string[]): Promise<Map<string, number>> {
    if (usuarioIds.length === 0) return new Map();
    const linhas = await tx
      .select({ usuarioId: usuarioPapeis.usuarioId, papel: papeis })
      .from(usuarioPapeis)
      .innerJoin(papeis, and(eq(papeis.id, usuarioPapeis.papelId), eq(papeis.organizationId, usuarioPapeis.organizationId)))
      .where(and(eq(usuarioPapeis.organizationId, organizationId), inArray(usuarioPapeis.usuarioId, usuarioIds)));
    return new Map(usuarioIds.map((id) => [id, maxNivelDosPapeis(linhas.filter((l) => l.usuarioId === id).map((l) => toPapel(l.papel)))]));
  }

  private async donosDoPapel(tx: GovernanceTx, organizationId: string, papelId: string): Promise<string[]> {
    const linhas = await tx
      .select({ id: usuarioPapeis.usuarioId })
      .from(usuarioPapeis)
      .where(and(eq(usuarioPapeis.organizationId, organizationId), eq(usuarioPapeis.papelId, papelId)));
    return linhas.map((l) => l.id);
  }

  /** Roda a mudança e, já gravada, derruba os pedidos abertos de quem perdeu Nível nesta Organização. */
  private async rebaixando<T>(
    organizationId: string,
    alvos: (tx: GovernanceTx) => Promise<string[]>,
    mudar: (tx: GovernanceTx) => Promise<T>,
  ): Promise<T> {
    const { saida, rebaixados } = await this.withTenant(organizationId, async (tx) => {
      const pessoas = await alvos(tx);
      const antes = await this.niveisDe(tx, organizationId, pessoas);
      const saida = await mudar(tx);
      const depois = await this.niveisDe(tx, organizationId, pessoas);
      return { saida, rebaixados: pessoas.filter((id) => depois.get(id)! < antes.get(id)!) };
    });
    for (const usuarioId of rebaixados) await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId }, [organizationId], true);
    return saida;
  }

  private async temPapelNivel4(tx: GovernanceTx, organizationId: string, exceto?: string): Promise<boolean> {
    const onde = and(eq(papeis.organizationId, organizationId), eq(papeis.nivelPermissao, 4), exceto ? ne(papeis.id, exceto) : undefined);
    return (await contar(tx, papeis, onde!)) > 0;
  }

  async createUsuario(organizationId: string, input: CreateUsuarioInput): Promise<UsuarioRecord> {
    const dados = validarUsuario(input);
    return this.withTenant(organizationId, async (tx) => {
      if ((await donosDoTelefone(tx, dados.telefoneWhatsapp)).length > 0) throw erroTelefoneEmUso();
      const [row] = await tx.insert(usuarios).values({ organizationId, ...dados, criadoEm: this.now() }).returning();
      return toUsuario(row!);
    });
  }

  async getUsuario(organizationId: string, usuarioId: string): Promise<UsuarioRecord | null> {
    assertUuid(usuarioId, "usuarioId");
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(usuarios)
        .where(and(eq(usuarios.organizationId, organizationId), eq(usuarios.id, usuarioId)));
      return row ? toUsuario(row) : null;
    });
  }

  async listUsuarios(organizationId: string): Promise<UsuarioRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(usuarios).where(eq(usuarios.organizationId, organizationId)).orderBy(usuarios.nome)).map(
        toUsuario,
      ),
    );
  }

  async findUsuarioByTelefone(telefone: string): Promise<UsuarioRecord | null> {
    const donos: UsuarioRecord[] = [];
    for (const candidato of gerarVariantesTelefoneBr(normalizarTelefone(telefone))) {
      const encontrado = await this.withLookup("app.lookup_telefone_whatsapp", candidato, async (tx) => {
        const [row] = await tx.select().from(usuarios).where(eq(usuarios.telefoneWhatsapp, candidato));
        return row ? toUsuario(row) : null;
      });
      if (encontrado) donos.push(encontrado);
    }
    // Duas pessoas com o mesmo número: não dá para saber quem é, então não é ninguém (A16).
    return donos.length === 1 ? donos[0]! : null;
  }

  async createPapel(organizationId: string, input: CreatePapelInput): Promise<PapelRecord> {
    const dados = validarPapel(input);
    return this.withTenant(organizationId, async (tx) => {
      if (dados.nivelPermissao === 4 && (await this.temPapelNivel4(tx, organizationId)) && (await this.cadastroProtegido(tx, organizationId))) {
        throw erroNivel4();
      }
      const [row] = await tx.insert(papeis).values({ organizationId, ...dados }).returning();
      return toPapel(row!);
    });
  }

  async atribuirPapel(organizationId: string, usuarioId: string, papelId: string): Promise<UsuarioPapelRecord> {
    assertUuid(usuarioId, "usuarioId");
    assertUuid(papelId, "papelId");
    return this.withTenant(organizationId, async (tx) => {
      const [papel] = await tx
        .select({ nivel: papeis.nivelPermissao })
        .from(papeis)
        .where(and(eq(papeis.organizationId, organizationId), eq(papeis.id, papelId)))
        .for("share");
      if (papel?.nivel === 4 && (await this.cadastroProtegido(tx, organizationId)) && !(await this.primeiroNivel4(tx, organizationId, usuarioId))) {
        throw erroNivel4();
      }
      const [row] = await tx.insert(usuarioPapeis).values({ organizationId, usuarioId, papelId }).returning();
      return row!;
    });
  }

  async listPapeisDoUsuario(organizationId: string, usuarioId: string): Promise<PapelRecord[]> {
    assertUuid(usuarioId, "usuarioId");
    return this.withTenant(organizationId, async (tx) => {
      const rows = await tx
        .select({ papel: papeis })
        .from(usuarioPapeis)
        .innerJoin(papeis, and(eq(papeis.id, usuarioPapeis.papelId), eq(papeis.organizationId, usuarioPapeis.organizationId)))
        .where(and(eq(usuarioPapeis.organizationId, organizationId), eq(usuarioPapeis.usuarioId, usuarioId)));
      return rows.map((r) => toPapel(r.papel));
    });
  }

  // ---- Carteiras ----------------------------------------------------------
  async createCarteira(organizationId: string, input: CreateCarteiraInput): Promise<CarteiraRecord> {
    assertUuid(input.usuarioId, "usuarioId");
    assertUuid(input.targetOrganizationId, "targetOrganizationId");
    assertNivel(input.nivelPermissao, "nivelPermissao");
    if (input.targetOrganizationId === organizationId) {
      throw new GovernanceError("ENTRADA_INVALIDA", "A Carteira deve apontar para outra Organização.");
    }
    return this.withTenant(organizationId, async (tx) => {
      const [org] = await tx.select({ tipo: organizacoes.tipo }).from(organizacoes).where(eq(organizacoes.id, organizationId));
      if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
      if (org.tipo !== "interna") {
        throw new GovernanceError("ORGANIZACAO_NAO_INTERNA", "Carteiras só existem na Organização interna.");
      }
      if (input.nivelPermissao === 4 && (await this.cadastroProtegido(tx, organizationId))) throw erroNivel4();
      const [row] = await tx.insert(carteiras).values({ organizationId, ...input }).returning();
      return toCarteira(row!);
    });
  }

  async listCarteiraDoUsuario(organizationId: string, usuarioId: string): Promise<CarteiraEntry[]> {
    assertUuid(usuarioId, "usuarioId");
    return this.withTenant(organizationId, async (tx) => {
      // A policy de SELECT de `organizacoes` libera apenas a própria Organização e os alvos da Carteira.
      const rows = await tx
        .select({
          targetOrganizationId: organizacoes.id,
          targetOrganizationSlug: organizacoes.slug,
          targetOrganizationNome: organizacoes.nome,
          nivelPermissao: carteiras.nivelPermissao,
        })
        .from(carteiras)
        .innerJoin(organizacoes, eq(organizacoes.id, carteiras.targetOrganizationId))
        .where(and(eq(carteiras.organizationId, organizationId), eq(carteiras.usuarioId, usuarioId)))
        .orderBy(organizacoes.slug);
      return rows.map((r) => ({ ...r, nivelPermissao: r.nivelPermissao as NivelPermissao }));
    });
  }

  // ---- WAHA / WhatsApp ----------------------------------------------------
  async registrarSessaoWaha(organizationId: string, input: RegistrarSessaoWahaInput): Promise<SessaoWahaRecord> {
    assertTexto(input.sessionName, "sessionName", 2);
    const status = input.status ?? "STOPPED";
    assertSessaoStatus(status);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .insert(sessoesWaha)
        .values({
          organizationId,
          sessionName: input.sessionName,
          riskProfile: input.riskProfile,
          status,
          driver: input.driver ?? "evolution",
        })
        .returning();
      return toSessao(row!);
    });
  }

  async sessaoAtendeOrganizacao(organizationId: string, sessionName: string): Promise<boolean> {
    if (!sessionName.trim()) return false;
    return this.withTenant(organizationId, (tx) => this.sessaoAtende(tx, organizationId, sessionName));
  }

  async findSessaoWahaByName(sessionName: string): Promise<SessaoWahaRecord | null> {
    assertTexto(sessionName, "sessionName");
    return this.withLookup("app.lookup_session_name", sessionName, async (tx) => {
      const [row] = await tx.select().from(sessoesWaha).where(eq(sessoesWaha.sessionName, sessionName));
      return row ? toSessao(row) : null;
    });
  }

  async atualizarStatusSessaoWaha(
    sessionName: string,
    status: SessaoWahaStatus,
    em?: Date,
    extra?: AtualizarStatusSessaoExtra,
  ): Promise<SessaoWahaRecord | null> {
    assertSessaoStatus(status);
    const sessao = await this.findSessaoWahaByName(sessionName);
    if (!sessao) return null;
    const patch: Partial<typeof sessoesWaha.$inferInsert> = {
      status,
      ultimoEventoEm: em ?? this.now(),
      ...(extra?.phoneNumber !== undefined ? { phoneNumber: extra.phoneNumber } : {}),
      ...(extra?.pushName !== undefined ? { pushName: extra.pushName } : {}),
      ...(extra?.driver !== undefined ? { driver: extra.driver } : {}),
      ...(extra?.lastError !== undefined ? { lastError: extra.lastError ? extra.lastError.slice(0, 500) : null } : {}),
      ...(extra?.lid !== undefined ? { lid: normalizarLid(extra.lid) } : {}),
    };
    return this.withTenant(sessao.organizationId, async (tx) => {
      const [row] = await tx
        .update(sessoesWaha)
        .set(patch)
        .where(and(eq(sessoesWaha.organizationId, sessao.organizationId), eq(sessoesWaha.id, sessao.id)))
        .returning();
      return row ? toSessao(row) : null;
    });
  }

  async tryClaimInboundMessage(organizationId: string, sessionName: string, messageId: string): Promise<boolean> {
    if (!organizationId || !sessionName || !messageId) return false;
    return this.withTenant(organizationId, async (tx) => {
      const inserted = await tx
        .insert(whatsappInboundDedup)
        .values({ organizationId, sessionName, messageId, receivedAt: this.now() })
        .onConflictDoNothing()
        .returning({ messageId: whatsappInboundDedup.messageId });
      if (inserted.length > 0 && Math.random() < 0.05) {
        const cutoff = new Date(this.now().getTime() - 7 * 86_400_000);
        await tx
          .delete(whatsappInboundDedup)
          .where(and(eq(whatsappInboundDedup.organizationId, organizationId), lt(whatsappInboundDedup.receivedAt, cutoff)));
      }
      return inserted.length > 0;
    });
  }

  async registrarGrupoWhatsapp(
    organizationId: string,
    input: RegistrarGrupoWhatsappInput,
  ): Promise<GrupoWhatsappRecord> {
    assertWahaGroupId(input.wahaGroupId);
    assertTexto(input.nome, "nome", 2);
    assertTexto(input.sessionId, "sessionId", 2);
    if (input.unidadeId != null) assertUuid(input.unidadeId, "unidadeId");
    const { campos, configurado } = prepararConfiguracaoNovoGrupo(input);
    return this.withTenant(organizationId, async (tx) => {
      await this.travarRotinas(tx, organizationId);
      const [row] = await tx
        .insert(gruposWhatsapp)
        .values({
          organizationId,
          unidadeId: input.unidadeId ?? null,
          wahaGroupId: input.wahaGroupId,
          nome: input.nome.trim(),
          sessionId: input.sessionId,
          ativo: input.ativo ?? true,
          ...campos,
          configuradoEm: configurado ? this.now() : null,
          criadoEm: this.now(),
        })
        .returning();
      if (row!.ativo) await this.rebaixarDesatualizadas(tx, organizationId, { motivo: "grupo_criado", grupoId: row!.id });
      return toGrupo(row!);
    });
  }

  async definirLidSessaoWaha(sessionName: string, lid: string | null): Promise<SessaoWahaRecord | null> {
    const lidNormalizado = normalizarLid(lid);
    const sessao = await this.findSessaoWahaByName(sessionName);
    if (!sessao) return null;
    return this.withTenant(sessao.organizationId, async (tx) => {
      const [row] = await tx
        .update(sessoesWaha)
        .set({ lid: lidNormalizado })
        .where(and(eq(sessoesWaha.organizationId, sessao.organizationId), eq(sessoesWaha.id, sessao.id)))
        .returning();
      return row ? toSessao(row) : null;
    });
  }

  async findMensagemWhatsappPorProviderId(
    organizationId: string,
    sessionName: string,
    chatId: string,
    providerMessageId: string,
  ): Promise<WhatsappMensagemRecord | null> {
    if (!providerMessageId) return null;
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select({ m: whatsappMensagens })
        .from(whatsappMensagens)
        .innerJoin(
          whatsappConversas,
          and(
            eq(whatsappConversas.organizationId, whatsappMensagens.organizationId),
            eq(whatsappConversas.id, whatsappMensagens.conversaId),
          ),
        )
        .where(
          and(
            eq(whatsappMensagens.organizationId, organizationId),
            eq(whatsappConversas.sessionName, sessionName),
            eq(whatsappConversas.chatId, chatId),
            eq(whatsappMensagens.providerMessageId, providerMessageId),
          ),
        )
        .limit(1);
      return row ? toWhatsappMensagem(row.m) : null;
    });
  }

  async findMensagemWhatsappPorCorrelationId(
    organizationId: string,
    sessionName: string,
    chatId: string,
    correlationId: string,
  ): Promise<WhatsappMensagemRecord | null> {
    if (!correlationId) return null;
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select({ m: whatsappMensagens })
        .from(whatsappMensagens)
        .innerJoin(
          whatsappConversas,
          and(
            eq(whatsappConversas.organizationId, whatsappMensagens.organizationId),
            eq(whatsappConversas.id, whatsappMensagens.conversaId),
          ),
        )
        .where(
          and(
            eq(whatsappMensagens.organizationId, organizationId),
            eq(whatsappConversas.sessionName, sessionName),
            eq(whatsappConversas.chatId, chatId),
            eq(whatsappMensagens.correlationId, correlationId),
            eq(whatsappMensagens.direcao, "inbound"),
          ),
        )
        .limit(1);
      return row ? toWhatsappMensagem(row.m) : null;
    });
  }

  async definirTranscricaoMensagemWhatsapp(
    organizationId: string,
    mensagemId: string,
    textoTranscrito: string,
  ): Promise<WhatsappMensagemRecord | null> {
    if (!isUuid(mensagemId)) return null;
    const texto = textoTranscrito.trim();
    if (!texto) throw new GovernanceError("ENTRADA_INVALIDA", "A transcrição está vazia.");
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .update(whatsappMensagens)
        .set({ textoTranscrito: texto })
        .where(and(eq(whatsappMensagens.organizationId, organizationId), eq(whatsappMensagens.id, mensagemId)))
        .returning();
      return row ? toWhatsappMensagem(row) : null;
    });
  }

  async definirAndamentoWhatsapp(
    organizationId: string,
    correlationId: string,
    eventos: readonly PlaygroundEventoGravado[],
  ): Promise<boolean> {
    return this.withTenant(organizationId, async (tx) => {
      const rows = await tx
        .update(whatsappMensagens)
        .set({ eventos: [...eventos] })
        .where(
          and(
            eq(whatsappMensagens.organizationId, organizationId),
            eq(whatsappMensagens.correlationId, correlationId),
            eq(whatsappMensagens.direcao, "inbound"),
          ),
        )
        .returning({ id: whatsappMensagens.id });
      return rows.length > 0;
    });
  }

  async listAtendimentosWhatsapp(
    organizationId: string,
    filtro: { desde: string; limit?: number },
  ): Promise<AtendimentoWhatsappRecord[]> {
    const { desde, emAndamentoDesde, limit } = prepararFiltroAtendimentos(filtro, this.now());
    // Sem o Raio-X, que é grande e a tela repete esta consulta a cada poucos segundos.
    const campos = {
      direcao: whatsappMensagens.direcao,
      correlationId: whatsappMensagens.correlationId,
      remetenteNome: whatsappMensagens.remetenteNome,
      texto: whatsappMensagens.texto,
      textoTranscrito: whatsappMensagens.textoTranscrito,
      statusExecucao: whatsappMensagens.statusExecucao,
      agenteId: whatsappMensagens.agenteId,
      latenciaMs: whatsappMensagens.latenciaMs,
      eventos: whatsappMensagens.eventos,
      enviadoEm: whatsappMensagens.enviadoEm,
    };
    const comIso = <T extends { enviadoEm: Date }>(m: T) => ({
      ...m,
      enviadoEm: m.enviadoEm.toISOString(),
    });
    return this.withTenant(organizationId, async (tx) => {
      const achadas = await tx
        .select({
          m: campos,
          canal: whatsappConversas.canal,
          titulo: whatsappConversas.titulo,
        })
        .from(whatsappMensagens)
        .innerJoin(
          whatsappConversas,
          and(
            eq(whatsappConversas.organizationId, whatsappMensagens.organizationId),
            eq(whatsappConversas.id, whatsappMensagens.conversaId),
          ),
        )
        .where(
          and(
            eq(whatsappMensagens.organizationId, organizationId),
            isNotNull(whatsappMensagens.correlationId),
            or(
              and(
                eq(whatsappMensagens.direcao, "outbound_agente"),
                gte(whatsappMensagens.enviadoEm, desde),
                sql`${whatsappMensagens.correlationId} not like ${`${PREFIXO_CORRELACAO_APRESENTACAO}%`}`,
              ),
              and(
                eq(whatsappMensagens.direcao, "inbound"),
                gte(whatsappMensagens.enviadoEm, emAndamentoDesde),
                sql`${whatsappMensagens.eventos} <> '[]'::jsonb`,
              ),
            ),
          ),
        )
        .orderBy(desc(whatsappMensagens.enviadoEm))
        .limit(limit);
      const ids = [...new Set(achadas.flatMap(({ m }) => (m.correlationId ? [m.correlationId] : [])))];
      const pedidos = ids.length
        ? await tx
            .select(campos)
            .from(whatsappMensagens)
            .where(
              and(
                eq(whatsappMensagens.organizationId, organizationId),
                eq(whatsappMensagens.direcao, "inbound"),
                inArray(whatsappMensagens.correlationId, ids),
              ),
            )
        : [];
      return montarAtendimentosWhatsapp(
        achadas.map((a) => ({ ...a, m: comIso(a.m) })),
        pedidos.map(comIso),
      );
    });
  }

  async listExecucoesRotina(organizationId: string, filtro: { desde: string; limit?: number }): Promise<ExecucaoRotinaRecord[]> {
    const { desde, limit } = prepararFiltroAtendimentos(filtro, this.now());
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(execucoesRotina)
          .where(and(eq(execucoesRotina.organizationId, organizationId), gte(execucoesRotina.reservadaEm, desde)))
          .orderBy(desc(execucoesRotina.reservadaEm))
          .limit(limit)
      )
        .map(toExecucao)
        .reverse(),
    );
  }

  async listGruposDaSessaoWhatsapp(sessionName: string): Promise<GrupoWhatsappRecord[]> {
    assertTexto(sessionName, "sessionName");
    return this.withLookup("app.lookup_session_name", sessionName, async (tx) =>
      (await tx.select().from(gruposWhatsapp).where(eq(gruposWhatsapp.sessionId, sessionName)))
        .map(toGrupo)
        .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")),
    );
  }

  async substituirParticipantesGrupo(
    organizationId: string,
    grupoId: string,
    participantes: readonly ParticipanteWhatsappInput[],
  ): Promise<ParticipanteWhatsappRecord[]> {
    assertUuid(grupoId, "grupoId");
    const lista = normalizarParticipantes(participantes);
    return this.withTenant(organizationId, async (tx) => {
      const whereGrupo = and(eq(gruposWhatsapp.organizationId, organizationId), eq(gruposWhatsapp.id, grupoId));
      const [grupo] = await tx.select({ id: gruposWhatsapp.id }).from(gruposWhatsapp).where(whereGrupo).for("update");
      if (!grupo) throw erroGrupoNaoEncontrado();
      const agora = this.now();
      await tx
        .delete(whatsappParticipantes)
        .where(and(eq(whatsappParticipantes.organizationId, organizationId), eq(whatsappParticipantes.grupoId, grupoId)));
      const rows =
        lista.length > 0
          ? await tx
              .insert(whatsappParticipantes)
              .values(lista.map((p) => ({ organizationId, grupoId, ...p, atualizadoEm: agora })))
              .returning()
          : [];
      await tx.update(gruposWhatsapp).set({ participantesAtualizadosEm: agora }).where(whereGrupo);
      return rows.map(toParticipante).sort(ordemParticipantes);
    });
  }

  async aplicarParticipantesGrupo(
    organizationId: string,
    grupoId: string,
    acao: AcaoParticipantesWhatsapp,
    participantes: readonly ParticipanteWhatsappInput[],
  ): Promise<void> {
    assertUuid(grupoId, "grupoId");
    assertAcaoParticipantes(acao);
    const lista = normalizarParticipantes(participantes);
    if (lista.length === 0) return;
    await this.withTenant(organizationId, async (tx) => {
      const [grupo] = await tx
        .select({ id: gruposWhatsapp.id })
        .from(gruposWhatsapp)
        .where(and(eq(gruposWhatsapp.organizationId, organizationId), eq(gruposWhatsapp.id, grupoId)));
      if (!grupo) throw erroGrupoNaoEncontrado();
      const doGrupo = and(eq(whatsappParticipantes.organizationId, organizationId), eq(whatsappParticipantes.grupoId, grupoId));
      if (acao === "remove") {
        await tx.delete(whatsappParticipantes).where(and(doGrupo, inArray(whatsappParticipantes.participante, lista.map((p) => p.participante))));
        return;
      }
      const agora = this.now();
      for (const p of lista) {
        const papelForcado: PapelParticipanteWhatsapp | null = acao === "promote" ? "admin" : acao === "demote" ? "membro" : null;
        await tx
          .insert(whatsappParticipantes)
          .values({ organizationId, grupoId, ...p, papel: papelForcado ?? p.papel, atualizadoEm: agora })
          .onConflictDoUpdate({
            target: [whatsappParticipantes.organizationId, whatsappParticipantes.grupoId, whatsappParticipantes.participante],
            set: {
              telefone: sql`coalesce(excluded.telefone, ${whatsappParticipantes.telefone})`,
              nome: sql`coalesce(excluded.nome, ${whatsappParticipantes.nome})`,
              ...(papelForcado ? { papel: papelForcado } : {}),
              atualizadoEm: agora,
            },
          });
      }
    });
  }

  async listParticipantesGrupo(organizationId: string, grupoId: string): Promise<ParticipanteWhatsappRecord[]> {
    assertUuid(grupoId, "grupoId");
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(whatsappParticipantes)
          .where(and(eq(whatsappParticipantes.organizationId, organizationId), eq(whatsappParticipantes.grupoId, grupoId)))
      )
        .map(toParticipante)
        .sort(ordemParticipantes),
    );
  }

  async listParticipacoesPorTelefone(organizationId: string, telefone: string): Promise<ParticipanteWhatsappRecord[]> {
    // Com e sem o 9º dígito: o WhatsApp costuma mandar o celular brasileiro sem ele.
    const variantes = gerarVariantesTelefoneBr(digitosTelefone(telefone));
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(whatsappParticipantes)
          .where(and(eq(whatsappParticipantes.organizationId, organizationId), inArray(whatsappParticipantes.telefone, variantes)))
      ).map(toParticipante),
    );
  }

  async listMensagensRecentesWhatsapp(
    organizationId: string,
    sessionName: string,
    chatId: string,
    opcoes: { limit?: number; desde?: string } = {},
  ): Promise<WhatsappMensagemRecord[]> {
    const limit = limiteMensagensRecentes(opcoes.limit);
    if (opcoes.desde !== undefined && Number.isNaN(Date.parse(opcoes.desde))) {
      throw new GovernanceError("ENTRADA_INVALIDA", "desde deve ser uma data ISO-8601.");
    }
    return this.withTenant(organizationId, async (tx) => {
      const [conversa] = await tx
        .select({ id: whatsappConversas.id })
        .from(whatsappConversas)
        .where(
          and(
            eq(whatsappConversas.organizationId, organizationId),
            eq(whatsappConversas.sessionName, sessionName),
            eq(whatsappConversas.chatId, chatId),
          ),
        );
      if (!conversa) return [];
      const rows = await tx
        .select()
        .from(whatsappMensagens)
        .where(
          and(
            eq(whatsappMensagens.organizationId, organizationId),
            eq(whatsappMensagens.conversaId, conversa.id),
            opcoes.desde !== undefined ? gte(whatsappMensagens.enviadoEm, new Date(opcoes.desde)) : undefined,
          ),
        )
        .orderBy(desc(whatsappMensagens.ordem))
        .limit(limit);
      return rows.reverse().map(toWhatsappMensagem);
    });
  }

  async listAtividadeGruposWhatsapp(organizationId: string, desde: string): Promise<AtividadeGrupoWhatsapp[]> {
    const desdeData = new Date(desde);
    if (Number.isNaN(desdeData.getTime())) throw new GovernanceError("ENTRADA_INVALIDA", "desde deve ser uma data ISO-8601.");
    return this.withTenant(organizationId, async (tx) => {
      const rows = await tx
        .select({
          chatId: whatsappConversas.chatId,
          conversaId: whatsappConversas.id,
          ultima: sql<Date | string | null>`max(${whatsappMensagens.enviadoEm})`,
          chamadas: sql<number>`count(${whatsappMensagens.id}) filter (where ${whatsappMensagens.direcao} = 'outbound_agente' and (${whatsappMensagens.correlationId} is null or ${whatsappMensagens.correlationId} not like ${`${PREFIXO_CORRELACAO_APRESENTACAO}%`}) and ${whatsappMensagens.enviadoEm} >= ${desdeData.toISOString()}::timestamptz)`.mapWith(Number),
        })
        .from(whatsappConversas)
        .leftJoin(
          whatsappMensagens,
          and(eq(whatsappMensagens.organizationId, whatsappConversas.organizationId), eq(whatsappMensagens.conversaId, whatsappConversas.id)),
        )
        .where(and(eq(whatsappConversas.organizationId, organizationId), eq(whatsappConversas.canal, "whatsapp_group")))
        .groupBy(whatsappConversas.chatId, whatsappConversas.id);
      return rows.map((r) => ({
        chatId: r.chatId,
        conversaId: r.conversaId,
        ultimaMensagemEm: r.ultima ? new Date(r.ultima).toISOString() : null,
        chamadas: r.chamadas,
      }));
    });
  }

  async criarKitWhatsapp(organizationId: string, input: CriarKitWhatsappInput): Promise<KitWhatsappRecord> {
    const dados = prepararNovoKit(input);
    return this.withTenant(organizationId, async (tx) => {
      if (dados.unidadeId !== null) {
        const existe = await contar(tx, unidades, and(eq(unidades.organizationId, organizationId), eq(unidades.id, dados.unidadeId)));
        if (existe === 0) throw erroUnidadeNaoEncontrada();
      }
      const agora = this.now();
      const [row] = await tx
        .insert(whatsappKits)
        .values({ organizationId, ...dados, status: "em_andamento", criadoEm: agora, atualizadoEm: agora })
        .returning();
      const kit = toKit(row!);
      await this.audit(tx, organizationId, {
        correlationId: `whatsapp:kit:${kit.id}`,
        eventType: "whatsapp.kit_solicitado",
        payload: { kitId: kit.id, grupos: kit.itens.map((i) => i.nome), solicitadoPor: kit.solicitadoPor },
      });
      return kit;
    });
  }

  async getKitWhatsapp(organizationId: string, kitId: string): Promise<KitWhatsappRecord | null> {
    assertUuid(kitId, "kitId");
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(whatsappKits)
        .where(and(eq(whatsappKits.organizationId, organizationId), eq(whatsappKits.id, kitId)));
      return row ? toKit(row) : null;
    });
  }

  async listKitsWhatsapp(organizationId: string, limit = 10): Promise<KitWhatsappRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(whatsappKits)
          .where(eq(whatsappKits.organizationId, organizationId))
          .orderBy(desc(whatsappKits.criadoEm))
          .limit(Math.max(1, Math.min(limit, 50)))
      ).map(toKit),
    );
  }

  async reivindicarKitWhatsapp(organizationId: string, kitId: string, ate: string): Promise<KitWhatsappRecord | null> {
    assertUuid(kitId, "kitId");
    const ateData = new Date(ate);
    if (Number.isNaN(ateData.getTime())) throw new GovernanceError("ENTRADA_INVALIDA", "ate deve ser uma data ISO-8601.");
    return this.withTenant(organizationId, async (tx) => {
      const doKit = and(eq(whatsappKits.organizationId, organizationId), eq(whatsappKits.id, kitId));
      const [row] = await tx
        .update(whatsappKits)
        .set({ processandoAte: ateData, atualizadoEm: this.now() })
        .where(
          and(
            doKit,
            eq(whatsappKits.status, "em_andamento"),
            or(isNull(whatsappKits.processandoAte), lte(whatsappKits.processandoAte, this.now())),
          ),
        )
        .returning();
      if (row) return toKit(row);
      const existe = await contar(tx, whatsappKits, doKit);
      if (existe === 0) throw erroKitNaoEncontrado();
      return null;
    });
  }

  async atualizarKitWhatsapp(
    organizationId: string,
    kitId: string,
    patch: AtualizarKitWhatsappPatch,
  ): Promise<KitWhatsappRecord> {
    assertUuid(kitId, "kitId");
    const dados = validarKitPatch(patch);
    return this.withTenant(organizationId, async (tx) => {
      const doKit = and(eq(whatsappKits.organizationId, organizationId), eq(whatsappKits.id, kitId));
      const [atual] = await tx.select({ status: whatsappKits.status }).from(whatsappKits).where(doKit).for("update");
      if (!atual) throw erroKitNaoEncontrado();
      const [row] = await tx
        .update(whatsappKits)
        .set({
          ...(dados.status !== undefined ? { status: dados.status } : {}),
          ...(dados.itens !== undefined ? { itens: dados.itens } : {}),
          ...(dados.proximoEm !== undefined ? { proximoEm: dados.proximoEm ? new Date(dados.proximoEm) : null } : {}),
          ...(dados.processandoAte !== undefined
            ? { processandoAte: dados.processandoAte ? new Date(dados.processandoAte) : null }
            : {}),
          atualizadoEm: this.now(),
        })
        .where(doKit)
        .returning();
      const kit = toKit(row!);
      if (dados.status && dados.status !== atual.status) {
        await this.audit(tx, organizationId, {
          correlationId: `whatsapp:kit:${kitId}`,
          eventType: "whatsapp.kit_concluido",
          payload: { kitId, status: dados.status, itens: kit.itens.map((i) => ({ nome: i.nome, status: i.status })) },
        });
      }
      return kit;
    });
  }

  async findGrupoByWahaGroupId(wahaGroupId: string): Promise<GrupoWhatsappRecord | null> {
    assertTexto(wahaGroupId, "wahaGroupId");
    return this.withLookup("app.lookup_waha_group_id", wahaGroupId, async (tx) => {
      const [row] = await tx.select().from(gruposWhatsapp).where(eq(gruposWhatsapp.wahaGroupId, wahaGroupId));
      return row ? toGrupo(row) : null;
    });
  }

  async listGruposWhatsapp(organizationId: string): Promise<GrupoWhatsappRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(gruposWhatsapp).where(eq(gruposWhatsapp.organizationId, organizationId))).map(toGrupo),
    );
  }

  // ---- Identidade -----------------------------------------------------------
  resolveRequestContext(input: ResolveRequestContextInput): Promise<ResolveRequestContextResult> {
    return resolverRequestContext(this, input);
  }

  resolverNivelEfetivo(aprovador: AprovadorRef, targetOrganizationId: string, escopo?: EscopoNivel): Promise<NivelPermissao | null> {
    return resolverNivelEfetivoCom(this, aprovador, targetOrganizationId, escopo);
  }

  // ---- Concessões + cofre -------------------------------------------------
  async createConcessao(organizationId: string, input: CreateConcessaoInput): Promise<ConcessaoFerramentaRecord> {
    assertUuid(organizationId, "organizationId");
    const id = randomUUID();
    const record = validarConcessao(organizationId, id, input);
    const encryptedSecret =
      input.secret !== undefined ? encryptSecret(input.secret, this.vaultKey, { aad: secretAad(organizationId, id) }) : null;
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .insert(concessoesFerramenta)
        .values({
          id,
          organizationId,
          agentId: record.agentId,
          toolKey: record.toolKey,
          nome: record.nome,
          tipo: record.tipo,
          modo: record.modo,
          minNivelPermissao: record.minNivelPermissao,
          endpointUrl: record.endpointUrl ?? null,
          capabilities: record.capabilities,
          config: record.config,
          encryptedSecret,
          ativa: record.ativa,
        })
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${id}`,
        eventType: "concessao.criada",
        agentId: record.agentId,
        payload: { concessaoId: id, toolKey: record.toolKey, modo: record.modo, hasSecret: record.hasSecret },
      });
      return toConcessao(row!);
    });
  }

  async listConcessoes(organizationId: string, filtro: ListConcessoesFiltro = {}): Promise<ConcessaoFerramentaRecord[]> {
    const conds: SQL[] = [eq(concessoesFerramenta.organizationId, organizationId)];
    if (filtro.somenteAtivas ?? true) conds.push(eq(concessoesFerramenta.ativa, true));
    if (filtro.agentId !== undefined) {
      conds.push(or(isNull(concessoesFerramenta.agentId), eq(concessoesFerramenta.agentId, filtro.agentId))!);
    }
    if (filtro.nivelPermissao !== undefined) {
      assertNivel(filtro.nivelPermissao, "nivelPermissao");
      conds.push(lte(concessoesFerramenta.minNivelPermissao, filtro.nivelPermissao));
    }
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(concessoesFerramenta).where(and(...conds)).orderBy(concessoesFerramenta.toolKey)).map(
        toConcessao,
      ),
    );
  }

  async getConcessaoSecret(organizationId: string, concessaoId: string): Promise<string | null> {
    assertUuid(concessaoId, "concessaoId");
    const envelope = await this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select({ encryptedSecret: concessoesFerramenta.encryptedSecret })
        .from(concessoesFerramenta)
        .where(and(eq(concessoesFerramenta.organizationId, organizationId), eq(concessoesFerramenta.id, concessaoId)));
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
      return row.encryptedSecret;
    });
    if (!envelope) return null;
    return decryptSecret(envelope, this.vaultKey, { aad: secretAad(organizationId, concessaoId) });
  }

  async rotacionarSegredoConcessao(organizationId: string, concessaoId: string, secret: string): Promise<void> {
    assertUuid(concessaoId, "concessaoId");
    assertTexto(secret, "secret");
    assertUuid(organizationId, "organizationId");
    const encryptedSecret = encryptSecret(secret, this.vaultKey, { aad: secretAad(organizationId, concessaoId) });
    await this.withTenant(organizationId, async (tx) => {
      const rows = await tx
        .update(concessoesFerramenta)
        .set({ encryptedSecret })
        .where(and(eq(concessoesFerramenta.organizationId, organizationId), eq(concessoesFerramenta.id, concessaoId)))
        .returning({ id: concessoesFerramenta.id });
      if (rows.length === 0) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
      await this.audit(tx, organizationId, {
        correlationId: `governance:${concessaoId}`,
        eventType: "concessao.segredo_rotacionado",
        payload: { concessaoId },
      });
    });
  }

  // ---- Agentes & Skills dinâmicos ----------------------------------------
  async createAgenteDinamico(organizationId: string, input: CreateAgenteDinamicoInput): Promise<AgenteDinamicoRecord> {
    const definition = validarAgenteDinamico(input);
    const escopo = lerEscopo(input.escopo);
    await validarCamada(this, organizationId, escopo);
    return this.withTenant(organizationId, async (tx) => {
      const agora = this.now();
      const [row] = await tx
        .insert(agentesDinamicos)
        .values({
          organizationId,
          agentId: definition.id,
          nome: definition.nome,
          tier: definition.tier,
          front: definition.front,
          parentDirectorId: definition.parentDirectorId,
          definition,
          status: "sandbox",
          criadoPor: input.criadoPor ?? null,
          criadoEm: agora,
          trainingConfig: emptyTrainingConfig(),
          origin: "architect_sandbox",
          deletedAt: null,
          atualizadoEm: agora,
          atualizadoPor: input.criadoPor ?? null,
          escopo,
        })
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${row!.id}`,
        eventType: "agente_dinamico.criado",
        userId: input.criadoPor ?? null,
        agentId: definition.id,
        payload: { status: "sandbox", origin: "architect_sandbox", escopo },
      });
      const agente = toAgente(row!);
      await this.rebaixarPorAreaDoAgente(tx, organizationId, agente);
      return agente;
    });
  }

  async listAgentesDinamicos(
    organizationId: string,
    filtro: { status?: StatusDinamico; escopo?: EscopoRegistro } = {},
  ): Promise<AgenteDinamicoRecord[]> {
    const conds: SQL[] = [
      eq(agentesDinamicos.organizationId, organizationId),
      eq(agentesDinamicos.escopo, lerEscopo(filtro.escopo)),
      isNull(agentesDinamicos.deletedAt),
    ];
    if (filtro.status) conds.push(eq(agentesDinamicos.status, filtro.status));
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(agentesDinamicos).where(and(...conds)).orderBy(agentesDinamicos.agentId)).map(toAgente),
    );
  }

  async definirStatusAgenteDinamico(
    organizationId: string,
    agentId: string,
    status: StatusDinamico,
    aprovador?: AprovadorRef,
    opts: EscopoOpcao = {},
  ): Promise<AgenteDinamicoRecord> {
    assertStatusDinamico(status);
    const escopo = lerEscopo(opts.escopo);
    if (status === "ativo") await exigirNivelEfetivo(this, aprovador, organizationId, NIVEL_APROVACAO_SANDBOX);
    return this.withTenant(organizationId, async (tx) => {
      const where = this.whereAgente(organizationId, agentId, true, escopo);
      const [atual] = await tx.select().from(agentesDinamicos).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Agente dinâmico não encontrado.");
      const [row] = await tx
        .update(agentesDinamicos)
        .set({
          status,
          aprovadoPor: status === "ativo" ? aprovador!.userId : atual.aprovadoPor,
          definition: { ...atual.definition, status },
          atualizadoEm: this.now(),
          atualizadoPor: aprovador?.userId ?? atual.atualizadoPor,
        })
        .where(where)
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${atual.id}`,
        eventType: "agente_dinamico.status",
        userId: aprovador?.userId ?? null,
        agentId,
        payload: { de: atual.status, para: status, escopo },
      });
      const agente = toAgente(row!);
      await this.rebaixarPorAreaDoAgente(tx, organizationId, agente);
      return agente;
    });
  }

  // ---- Agent Studio: Agentes ------------------------------------------------
  private whereAgente(
    organizationId: string,
    agentId: string,
    somenteVigente = false,
    escopo: EscopoRegistro = "organizacao",
  ): SQL {
    const conds: SQL[] = [
      eq(agentesDinamicos.organizationId, organizationId),
      eq(agentesDinamicos.escopo, escopo),
      eq(agentesDinamicos.agentId, agentId),
    ];
    if (somenteVigente) conds.push(isNull(agentesDinamicos.deletedAt));
    return and(...conds)!;
  }

  async upsertAgente(organizationId: string, input: UpsertAgenteInput): Promise<AgenteDinamicoRecord> {
    assertUuid(organizationId, "organizationId");
    const prep = prepararUpsertAgente(input);
    await validarCamada(this, organizationId, prep.escopo, prep.origin);
    const aprovadoPor = await aprovarSeAtivo(this, prep.status, input.aprovador, organizationId);
    return this.withTenant(organizationId, async (tx) => {
      const where = this.whereAgente(organizationId, prep.definition.id, false, prep.escopo);
      const [atual] = await tx.select().from(agentesDinamicos).where(where).for("update");
      const agora = this.now();
      const valores = {
        ...prep.identidade,
        definition: prep.definition,
        status: prep.status,
        trainingConfig: prep.trainingConfig,
        origin: prep.origin,
        deletedAt: null,
        atualizadoEm: agora,
        atualizadoPor: prep.ator,
      };
      const [row] = atual
        ? await tx
            .update(agentesDinamicos)
            .set({ ...valores, aprovadoPor: aprovadoPor ?? atual.aprovadoPor })
            .where(where)
            .returning()
        : await tx
            .insert(agentesDinamicos)
            .values({
              organizationId,
              agentId: prep.definition.id,
              escopo: prep.escopo,
              ...valores,
              aprovadoPor,
              criadoPor: prep.ator,
              criadoEm: agora,
            })
            .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${row!.id}`,
        eventType: atual ? "agente.atualizado" : "agente.criado",
        userId: prep.ator,
        agentId: prep.definition.id,
        payload: {
          operacao: "upsert",
          origin: prep.origin,
          escopo: prep.escopo,
          status: prep.status,
          campos: camposDoAjuste(prep.definition),
          secoes: secoesDoAjuste(prep.trainingConfig),
          restaurado: atual?.deletedAt != null,
          aprovadoPor,
        },
      });
      const agente = toAgente(row!);
      await this.rebaixarPorAreaDoAgente(tx, organizationId, agente);
      return agente;
    });
  }

  async getAgente(
    organizationId: string,
    agentId: string,
    opts: { incluirExcluidos?: boolean; escopo?: EscopoRegistro } = {},
  ): Promise<AgenteDinamicoRecord | null> {
    const escopo = lerEscopo(opts.escopo);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(agentesDinamicos)
        .where(this.whereAgente(organizationId, agentId, !opts.incluirExcluidos, escopo));
      return row ? toAgente(row) : null;
    });
  }

  async updateAgente(organizationId: string, agentId: string, patch: UpdateAgentePatch): Promise<AgenteDinamicoRecord> {
    const escopo = lerEscopo(patch?.escopo);
    const antes = await this.getAgente(organizationId, agentId, { escopo });
    if (!antes) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não encontrado.`);
    const previa = prepararUpdateAgente(antes, patch);
    const aprovadoPor = await aprovarSeAtivo(this, previa.status, patch.aprovador, organizationId);
    return this.withTenant(organizationId, async (tx) => {
      const where = this.whereAgente(organizationId, agentId, true, escopo);
      const [row0] = await tx.select().from(agentesDinamicos).where(where).for("update");
      if (!row0) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não encontrado.`);
      const atual = toAgente(row0);
      const prep = prepararUpdateAgente(atual, patch);
      if (prep.status === "ativo" && aprovadoPor === null) throw erroCorrida();
      const [row] = await tx
        .update(agentesDinamicos)
        .set({
          nome: prep.identidade.nome,
          front: prep.identidade.front,
          parentDirectorId: prep.identidade.parentDirectorId,
          definition: prep.definition,
          status: prep.status,
          aprovadoPor: aprovadoPor ?? atual.aprovadoPor,
          trainingConfig: prep.trainingConfig,
          atualizadoEm: this.now(),
          atualizadoPor: prep.ator,
        })
        .where(where)
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${atual.id}`,
        eventType: "agente.atualizado",
        userId: prep.ator,
        agentId,
        payload: {
          operacao: "update",
          origin: atual.origin,
          escopo,
          de: atual.status,
          para: prep.status,
          campos: Object.keys(patch.definition ?? {}).sort(),
          treinamentoAlterado: patch.trainingConfig !== undefined,
          aprovadoPor,
        },
      });
      const agente = toAgente(row!);
      await this.rebaixarPorAreaDoAgente(tx, organizationId, agente);
      return agente;
    });
  }

  async cloneAgente(organizationId: string, input: CloneAgenteInput): Promise<AgenteDinamicoRecord> {
    assertUuid(organizationId, "organizationId");
    const status = validarCloneInput(input);
    const escopo = lerEscopo(input.escopo);
    const montar = async (tx: GovernanceTx) => {
      const [existente] = await tx
        .select({ id: agentesDinamicos.id })
        .from(agentesDinamicos)
        .where(this.whereAgente(organizationId, input.novoAgentId, false, escopo));
      if (existente) throw new GovernanceError("CONFLITO", `Agente '${input.novoAgentId}' já existe nesta Organização.`);
      const [origem] = await tx
        .select()
        .from(agentesDinamicos)
        .where(this.whereAgente(organizationId, input.sourceAgentId, true, escopo));
      return prepararCloneAgente(input, status, resolverFonteClone(input, origem ? toAgente(origem) : undefined));
    };
    await this.withTenant(organizationId, montar); // falha rápido antes de consultar o aprovador
    await validarCamada(this, organizationId, escopo);
    const aprovadoPor = await aprovarSeAtivo(this, status, input.aprovador, organizationId);
    return this.withTenant(organizationId, async (tx) => {
      const prep = await montar(tx);
      const agora = this.now();
      const [row] = await tx
        .insert(agentesDinamicos)
        .values({
          organizationId,
          agentId: prep.definition.id,
          escopo,
          ...prep.identidade,
          definition: prep.definition,
          status: prep.status,
          criadoPor: prep.ator,
          aprovadoPor,
          criadoEm: agora,
          trainingConfig: prep.trainingConfig,
          origin: "custom",
          deletedAt: null,
          atualizadoEm: agora,
          atualizadoPor: prep.ator,
        })
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${row!.id}`,
        eventType: "agente.clonado",
        userId: prep.ator,
        agentId: prep.definition.id,
        payload: { origemAgentId: input.sourceAgentId, origin: "custom", escopo, status: prep.status, aprovadoPor },
      });
      const agente = toAgente(row!);
      await this.rebaixarPorAreaDoAgente(tx, organizationId, agente);
      return agente;
    });
  }

  async deleteAgente(organizationId: string, agentId: string, opts: DeleteAgenteOptions = {}): Promise<DeleteAgenteResult> {
    assertExclusaoPermitida(agentId);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    // Tombstone de agente herdado sem ajuste: prepara e valida a camada antes da transação; o erro só
    // vale depois das checagens de subordinados e de registro (mesma precedência do store em memória).
    let tombstoneNovo: ReturnType<typeof prepararSnapshotTombstone> | null = null;
    let erroTombstone: unknown = null;
    if (opts.canonicalSnapshot !== undefined || isCanonicalAgentId(agentId)) {
      const existente = await this.getAgente(organizationId, agentId, { escopo, incluirExcluidos: true });
      if (!existente) {
        try {
          tombstoneNovo = prepararSnapshotTombstone(agentId, opts.canonicalSnapshot);
          await validarCamada(this, organizationId, escopo, tombstoneNovo.origin);
        } catch (err) {
          tombstoneNovo = null;
          erroTombstone = err;
        }
      }
    }
    return this.withTenant(organizationId, async (tx) => {
      const subordinados = await tx
        .select({ agentId: agentesDinamicos.agentId })
        .from(agentesDinamicos)
        .where(
          and(
            eq(agentesDinamicos.organizationId, organizationId),
            eq(agentesDinamicos.escopo, escopo),
            eq(agentesDinamicos.parentDirectorId, agentId),
            ne(agentesDinamicos.agentId, agentId),
            isNull(agentesDinamicos.deletedAt),
          ),
        )
        .orderBy(agentesDinamicos.agentId);
      if (subordinados.length > 0) throw erroDiretorComSubordinados(agentId, subordinados.map((s) => s.agentId));
      const where = this.whereAgente(organizationId, agentId, false, escopo);
      const [atual] = await tx.select().from(agentesDinamicos).where(where).for("update");
      if (atual?.deletedAt != null) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' já está oculto.`);
      const agora = this.now();
      let resultado: DeleteAgenteResult;
      let recordId: string;
      let origin: AgentOrigin;
      if (atual && !ehOrigemDeAjuste(atual.origin)) {
        // Criado nesta camada (custom/arquiteto): exclusão definitiva.
        await tx.delete(agentesDinamicos).where(where);
        resultado = { agentId, modo: "hard_delete" };
        recordId = atual.id;
        origin = atual.origin;
      } else {
        // Herdado: tombstone nesta camada (preserva os ajustes para uma restauração futura).
        let row: AgenteDinamicoRow | undefined;
        if (atual) {
          [row] = await tx
            .update(agentesDinamicos)
            .set({
              status: "inativo",
              definition: { ...atual.definition, status: "inativo" },
              deletedAt: agora,
              atualizadoEm: agora,
              atualizadoPor: ator,
            })
            .where(where)
            .returning();
        } else {
          if (erroTombstone) throw erroTombstone;
          if (!tombstoneNovo) throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não encontrado.`);
          [row] = await tx
            .insert(agentesDinamicos)
            .values({
              organizationId,
              agentId,
              escopo,
              ...tombstoneNovo.identidade,
              definition: tombstoneNovo.definition,
              status: "inativo",
              criadoPor: ator,
              aprovadoPor: null,
              criadoEm: agora,
              trainingConfig: {},
              origin: tombstoneNovo.origin,
              deletedAt: agora,
              atualizadoEm: agora,
              atualizadoPor: ator,
            })
            .returning();
        }
        resultado = { agentId, modo: "tombstone" };
        recordId = row!.id;
        origin = row!.origin;
      }
      await this.audit(tx, organizationId, {
        correlationId: `governance:${recordId}`,
        eventType: "agente.excluido",
        userId: ator,
        agentId,
        payload: { modo: resultado.modo, origin, escopo },
      });
      await this.rebaixarDoAgente(tx, organizationId, agentId, escopo, "agente_excluido");
      return resultado;
    });
  }

  async restaurarAgente(
    organizationId: string,
    agentId: string,
    opts: { escopo?: EscopoRegistro; atorUserId?: string | null } = {},
  ): Promise<RestaurarAgenteResult> {
    assertTexto(agentId, "agentId", 2);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    return this.withTenant(organizationId, async (tx) => {
      const where = this.whereAgente(organizationId, agentId, false, escopo);
      const [row0] = await tx.select().from(agentesDinamicos).where(where).for("update");
      if (!row0 || row0.deletedAt === null) {
        throw new GovernanceError("NAO_ENCONTRADO", `Agente '${agentId}' não está oculto nesta camada.`);
      }
      const atual = toAgente(row0);
      const { definition, remover } = prepararRestauracao(atual);
      if (remover) {
        await tx.delete(agentesDinamicos).where(where);
      } else {
        await tx
          .update(agentesDinamicos)
          .set({ definition, status: null, deletedAt: null, atualizadoEm: this.now(), atualizadoPor: ator })
          .where(where);
      }
      const resultado: RestaurarAgenteResult = { agentId, modo: remover ? "removido" : "restaurado" };
      await this.audit(tx, organizationId, {
        correlationId: `governance:${atual.id}`,
        eventType: "agente.restaurado",
        userId: ator,
        agentId,
        payload: { modo: resultado.modo, origin: atual.origin, escopo },
      });
      await this.rebaixarDoAgente(tx, organizationId, agentId, escopo, "agente_restaurado");
      return resultado;
    });
  }

  async apagarAjusteAgente(
    organizationId: string,
    agentId: string,
    opts: { escopo?: EscopoRegistro; atorUserId?: string | null } = {},
  ): Promise<{ agentId: string; removido: boolean }> {
    assertTexto(agentId, "agentId", 2);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    return this.withTenant(organizationId, async (tx) => {
      const where = and(
        this.whereAgente(organizationId, agentId, true, escopo),
        or(eq(agentesDinamicos.origin, "canonical_override"), eq(agentesDinamicos.origin, "modelo_override")),
      );
      const [apagado] = await tx.delete(agentesDinamicos).where(where).returning();
      if (!apagado) return { agentId, removido: false };
      await this.audit(tx, organizationId, {
        correlationId: `governance:${apagado.id}`,
        eventType: "agente.ajuste_removido",
        userId: ator,
        agentId,
        payload: { origin: apagado.origin, escopo, campos: camposDoAjuste(apagado.definition) },
      });
      await this.rebaixarDoAgente(tx, organizationId, agentId, escopo, "ajuste_removido");
      return { agentId, removido: true };
    });
  }

  async listAgentesEfetivos(organizationId: string, opts: EscopoOpcao = {}): Promise<AgentesEfetivosStore> {
    const escopo = lerEscopo(opts.escopo);
    return this.withTenant(organizationId, async (tx) => {
      const todos = (
        await tx
          .select()
          .from(agentesDinamicos)
          .where(and(eq(agentesDinamicos.organizationId, organizationId), eq(agentesDinamicos.escopo, escopo)))
          .orderBy(agentesDinamicos.agentId)
      ).map(toAgente);
      return {
        registros: todos.filter((a) => a.deletedAt === null),
        ocultos: todos.filter((a) => a.deletedAt !== null).map((a) => a.agentId),
      };
    });
  }

  // ---- Skills (POPs) ---------------------------------------------------------
  private doPop(organizationId: string, skillName: string, escopo: EscopoRegistro): SQL {
    return and(
      eq(skillsDinamicas.organizationId, organizationId),
      eq(skillsDinamicas.escopo, escopo),
      eq(skillsDinamicas.skillName, skillName),
    )!;
  }

  /** Grava uma nova versão (snapshot imutável); `ativo` desativa a versão ativa anterior. */
  private async gravarVersaoSkill(
    tx: GovernanceTx,
    organizationId: string,
    dados: ReturnType<typeof validarSkillDinamica>,
  ): Promise<SkillDinamicaRow> {
    const doPop = this.doPop(organizationId, dados.frontmatter.name, dados.escopo);
    const [max] = await tx
      .select({ v: sql<number>`coalesce(max(${skillsDinamicas.versao}), 0)::int` })
      .from(skillsDinamicas)
      .where(doPop);
    const versao = (max?.v ?? 0) + 1;
    if (dados.status === "ativo") {
      await tx
        .update(skillsDinamicas)
        .set({ status: "inativo" })
        .where(and(doPop, eq(skillsDinamicas.status, "ativo")));
    }
    const [row] = await tx
      .insert(skillsDinamicas)
      .values({
        organizationId,
        escopo: dados.escopo,
        skillName: dados.frontmatter.name,
        agentId: dados.frontmatter.agentId,
        frontmatter: dados.frontmatter,
        instructions: dados.instructions,
        referencesJson: dados.references,
        status: dados.status,
        versao,
        criadoEm: this.now(),
        criadoPor: dados.criadoPor,
        notaVersao: dados.notaVersao,
        deletedAt: null,
      })
      .returning();
    return row!;
  }

  async createSkillDinamica(organizationId: string, input: CreateSkillDinamicaInput): Promise<SkillDinamicaRecord> {
    assertUuid(organizationId, "organizationId");
    const dados = validarSkillDinamica(input);
    await validarCamada(this, organizationId, dados.escopo);
    const aprovadoPor = await aprovarSeAtivo(this, dados.status, input.aprovador, organizationId);
    return this.withTenant(organizationId, async (tx) => {
      const row = await this.gravarVersaoSkill(tx, organizationId, dados);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${row.id}`,
        eventType: "skill_dinamica.criada",
        userId: dados.criadoPor,
        agentId: dados.frontmatter.agentId,
        payload: { skillName: row.skillName, versao: row.versao, status: row.status, escopo: row.escopo, aprovadoPor },
      });
      return toSkill(row);
    });
  }

  async updateSkillDinamica(
    organizationId: string,
    skillName: string,
    input: UpdateSkillDinamicaInput,
  ): Promise<SkillDinamicaRecord> {
    assertTexto(skillName, "skillName", 2);
    const escopo = lerEscopo(input?.escopo);
    const vigente = async (tx: GovernanceTx) => {
      const [row] = await tx
        .select()
        .from(skillsDinamicas)
        .where(and(this.doPop(organizationId, skillName, escopo), isNull(skillsDinamicas.deletedAt)))
        .orderBy(desc(skillsDinamicas.versao))
        .limit(1);
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta Organização.`);
      return toSkill(row);
    };
    const previa = prepararNovaVersaoSkill(skillName, await this.withTenant(organizationId, vigente), input);
    const aprovadoPor = await aprovarSeAtivo(this, previa.status, input.aprovador, organizationId);
    return this.withTenant(organizationId, async (tx) => {
      // Serializa versões concorrentes do mesmo POP.
      await tx
        .select({ id: skillsDinamicas.id })
        .from(skillsDinamicas)
        .where(this.doPop(organizationId, skillName, escopo))
        .for("update");
      const dados = prepararNovaVersaoSkill(skillName, await vigente(tx), input);
      if (dados.status === "ativo" && aprovadoPor === null) throw erroCorrida();
      const row = await this.gravarVersaoSkill(tx, organizationId, dados);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${row.id}`,
        eventType: "skill_dinamica.versionada",
        userId: dados.criadoPor,
        agentId: row.agentId,
        payload: { skillName, versao: row.versao, status: row.status, escopo, aprovadoPor },
      });
      return toSkill(row);
    });
  }

  async deleteSkillDinamica(
    organizationId: string,
    skillName: string,
    opts: { atorUserId?: string | null; escopo?: EscopoRegistro } = {},
  ): Promise<{ skillName: string; versoesAfetadas: number }> {
    assertTexto(skillName, "skillName", 2);
    const ator = assertAtor(opts.atorUserId);
    const escopo = lerEscopo(opts.escopo);
    return this.withTenant(organizationId, async (tx) => {
      const rows = await tx
        .update(skillsDinamicas)
        .set({ status: "inativo", deletedAt: this.now() })
        .where(and(this.doPop(organizationId, skillName, escopo), isNull(skillsDinamicas.deletedAt)))
        .returning({ id: skillsDinamicas.id, agentId: skillsDinamicas.agentId });
      if (rows.length === 0) {
        throw new GovernanceError("NAO_ENCONTRADO", `POP '${skillName}' não encontrado nesta Organização.`);
      }
      await this.audit(tx, organizationId, {
        correlationId: `governance:skill:${skillName}`,
        eventType: "skill_dinamica.excluida",
        userId: ator,
        agentId: rows[0]!.agentId,
        payload: { skillName, versoesAfetadas: rows.length, escopo },
      });
      return { skillName, versoesAfetadas: rows.length };
    });
  }

  async listSkillVersions(organizationId: string, skillName: string, opts: EscopoOpcao = {}): Promise<SkillDinamicaRecord[]> {
    assertTexto(skillName, "skillName", 2);
    const escopo = lerEscopo(opts.escopo);
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(skillsDinamicas)
          .where(this.doPop(organizationId, skillName, escopo))
          .orderBy(desc(skillsDinamicas.versao))
      ).map(toSkill),
    );
  }

  async listSkillsDinamicas(
    organizationId: string,
    filtro: { agentId?: string; status?: StatusDinamico; escopo?: EscopoRegistro } = {},
  ): Promise<SkillDinamicaRecord[]> {
    const conds: SQL[] = [
      eq(skillsDinamicas.organizationId, organizationId),
      eq(skillsDinamicas.escopo, lerEscopo(filtro.escopo)),
      isNull(skillsDinamicas.deletedAt),
    ];
    if (filtro.agentId) conds.push(eq(skillsDinamicas.agentId, filtro.agentId));
    if (filtro.status) conds.push(eq(skillsDinamicas.status, filtro.status));
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(skillsDinamicas)
          .where(and(...conds))
          .orderBy(skillsDinamicas.skillName, skillsDinamicas.versao)
      ).map(toSkill),
    );
  }

  async definirStatusSkillDinamica(
    organizationId: string,
    skillId: string,
    status: StatusDinamico,
    aprovador?: AprovadorRef,
  ): Promise<SkillDinamicaRecord> {
    assertStatusDinamico(status);
    assertUuid(skillId, "skillId");
    if (status === "ativo") await exigirNivelEfetivo(this, aprovador, organizationId, NIVEL_APROVACAO_SANDBOX);
    return this.withTenant(organizationId, async (tx) => {
      const where = and(
        eq(skillsDinamicas.organizationId, organizationId),
        eq(skillsDinamicas.id, skillId),
        isNull(skillsDinamicas.deletedAt),
      );
      const [atual] = await tx.select().from(skillsDinamicas).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Skill dinâmica não encontrada.");
      if (status === "ativo") {
        await tx
          .update(skillsDinamicas)
          .set({ status: "inativo" })
          .where(and(this.doPop(organizationId, atual.skillName, atual.escopo), eq(skillsDinamicas.status, "ativo")));
      }
      const [row] = await tx.update(skillsDinamicas).set({ status }).where(where).returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${skillId}`,
        eventType: "skill_dinamica.status",
        userId: aprovador?.userId ?? null,
        agentId: atual.agentId,
        payload: { skillName: atual.skillName, versao: atual.versao, de: atual.status, para: status, escopo: atual.escopo },
      });
      return toSkill(row!);
    });
  }

  // ---- Pedidos de Agente (fazenda → Máxima) ------------------------------------
  async criarPedidoAgente(organizationId: string, input: CriarPedidoAgenteInput): Promise<PedidoAgenteRecord> {
    assertUuid(organizationId, "organizationId");
    const dados = validarNovoPedido(input);
    const org = await this.getOrganizacao(organizationId);
    if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
    if (org.tipo !== "cliente") {
      throw new GovernanceError("ENTRADA_INVALIDA", "Pedidos de Agente são feitos por fazendas (Organização cliente).");
    }
    return this.withTenant(organizationId, async (tx) => {
      const agora = this.now();
      const [row] = await tx
        .insert(solicitacoesAgente)
        .values({ organizationId, ...dados, status: "novo", criadoEm: agora, atualizadoEm: agora })
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: dados.correlationId ?? `governance:${row!.id}`,
        eventType: "pedido_agente.criado",
        userId: dados.solicitanteUsuarioId,
        payload: { pedidoId: row!.id, canal: row!.canal },
      });
      return toPedido(row!);
    });
  }

  async listPedidosAgente(organizationId: string, filtro: ListPedidosAgenteFiltro = {}): Promise<PedidoAgenteRecord[]> {
    const conds: SQL[] = [eq(solicitacoesAgente.organizationId, organizationId)];
    if (filtro.status) conds.push(eq(solicitacoesAgente.status, filtro.status));
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(solicitacoesAgente)
          .where(and(...conds))
          .orderBy(desc(solicitacoesAgente.criadoEm), desc(solicitacoesAgente.id))
          .limit(limitePedidos(filtro.limit))
      ).map(toPedido),
    );
  }

  async getPedidoAgente(organizationId: string, pedidoId: string): Promise<PedidoAgenteRecord | null> {
    if (!isUuid(pedidoId)) return null;
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(solicitacoesAgente)
        .where(and(eq(solicitacoesAgente.organizationId, organizationId), eq(solicitacoesAgente.id, pedidoId)));
      return row ? toPedido(row) : null;
    });
  }

  async atualizarPedidoAgente(
    organizationId: string,
    pedidoId: string,
    patch: AtualizarPedidoAgentePatch,
  ): Promise<PedidoAgenteRecord> {
    assertUuid(pedidoId, "pedidoId");
    return this.withTenant(organizationId, async (tx) => {
      const where = and(eq(solicitacoesAgente.organizationId, organizationId), eq(solicitacoesAgente.id, pedidoId));
      const [row0] = await tx.select().from(solicitacoesAgente).where(where).for("update");
      if (!row0) throw new GovernanceError("NAO_ENCONTRADO", "Pedido de agente não encontrado.");
      const atual = toPedido(row0);
      const { ator, avisoEm, ...dados } = prepararAtualizacaoPedido(atual, patch);
      const [row] = await tx
        .update(solicitacoesAgente)
        .set({
          ...dados,
          avisoEm: avisoEm === null ? null : new Date(avisoEm),
          atualizadoEm: this.now(),
          atualizadoPor: ator,
        })
        .where(where)
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${pedidoId}`,
        eventType: "pedido_agente.atualizado",
        userId: ator,
        agentId: row!.agenteId,
        payload: {
          pedidoId,
          de: atual.status,
          para: row!.status,
          avisoStatus: row!.avisoStatus,
          agenteEscopo: row!.agenteEscopo,
        },
      });
      return toPedido(row!);
    });
  }

  // ---- Telas Vermelhas ----------------------------------------------------
  async abrirTelaVermelha(organizationId: string, input: AbrirTelaVermelhaInput): Promise<TelaVermelhaRecord> {
    const tela = prepararNovaTelaVermelha(organizationId, randomUUID(), input, this.now());
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .insert(telasVermelhas)
        .values({
          id: tela.id,
          organizationId,
          workflowRunId: tela.workflowRunId,
          agentId: tela.agentId,
          sopId: tela.sopId,
          motivo: tela.motivo,
          acaoIrreversivel: tela.acaoIrreversivel,
          resumo: tela.resumo,
          payloadExecutor: tela.payloadExecutor,
          parecerAuditor: tela.parecerAuditor,
          status: tela.status,
          requiredApprovers: tela.requiredApprovers,
          minNivelAprovador: tela.minNivelAprovador,
          aprovacoes: [],
          criadoEm: new Date(tela.criadoEm),
          atualizadoEm: new Date(tela.atualizadoEm),
        })
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: input.correlationId ?? tela.workflowRunId,
        eventType: "tela_vermelha.aberta",
        agentId: tela.agentId,
        sopId: tela.sopId,
        payload: { telaId: tela.id, motivo: tela.motivo, acaoIrreversivel: tela.acaoIrreversivel },
      });
      return toTela(row!);
    });
  }

  async getTelaVermelha(organizationId: string, telaId: string): Promise<TelaVermelhaRecord | null> {
    assertUuid(telaId, "telaId");
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(telasVermelhas)
        .where(and(eq(telasVermelhas.organizationId, organizationId), eq(telasVermelhas.id, telaId)));
      return row ? toTela(row) : null;
    });
  }

  async listTelasVermelhas(
    organizationId: string,
    filtro: { status?: TelaVermelhaStatus } = {},
  ): Promise<TelaVermelhaRecord[]> {
    const conds: SQL[] = [eq(telasVermelhas.organizationId, organizationId)];
    if (filtro.status) conds.push(eq(telasVermelhas.status, filtro.status));
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(telasVermelhas).where(and(...conds)).orderBy(desc(telasVermelhas.criadoEm))).map(toTela),
    );
  }

  async decidirTelaVermelha(organizationId: string, input: DecidirTelaVermelhaInput): Promise<TelaVermelhaRecord> {
    assertUuid(input.telaId, "telaId");
    const existe = await this.getTelaVermelha(organizationId, input.telaId);
    if (!existe) throw new GovernanceError("NAO_ENCONTRADO", "Pedido de liberação não encontrado.");
    const nivel = await this.resolverNivelEfetivo(input.aprovador, organizationId);
    if (nivel === null) throw new GovernanceError("NAO_AUTORIZADO", "Aprovador sem vínculo com esta Organização.");
    return this.withTenant(organizationId, async (tx) => {
      const where = and(eq(telasVermelhas.organizationId, organizationId), eq(telasVermelhas.id, input.telaId));
      // FOR UPDATE serializa decisões concorrentes (dupla aprovação B2B).
      const [row] = await tx.select().from(telasVermelhas).where(where).for("update");
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Pedido de liberação não encontrado.");
      const atual = toTela(row);
      if (atual.payloadHash) throw erroDecisaoDePedido();
      const atualizada = aplicarDecisaoTelaVermelha(
        atual,
        { ...input.aprovador, nivelPermissaoEfetivo: nivel, decisao: input.decisao, justificativa: input.justificativa },
        this.now(),
      );
      const [salva] = await tx
        .update(telasVermelhas)
        .set({
          status: atualizada.status,
          aprovacoes: atualizada.aprovacoes,
          atualizadoEm: new Date(atualizada.atualizadoEm),
        })
        .where(where)
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: input.correlationId ?? atual.workflowRunId,
        eventType: "tela_vermelha.decisao",
        userId: input.aprovador.userId,
        agentId: atual.agentId,
        sopId: atual.sopId,
        payload: {
          telaId: atual.id,
          decisao: input.decisao,
          aprovadorOrganizationId: input.aprovador.organizationId,
          nivelPermissaoEfetivo: nivel,
          statusResultante: atualizada.status,
        },
      });
      return toTela(salva!);
    });
  }

  // ---- Agendamentos -------------------------------------------------------
  async createAgendamento(organizationId: string, input: CreateAgendamentoInput): Promise<AgendamentoOrgRecord> {
    const dados = validarAgendamento(input);
    return this.withTenant(organizationId, async (tx) => {
      const estado = await this.estadoDestino(tx, organizationId);
      assertDestinoDaOrganizacao(null, dados, estado, await this.sessaoDaRotina(tx, organizationId, dados.payload, estado, null));
      const [row] = await tx.insert(agendamentosOrg).values({ organizationId, ...dados }).returning();
      return toAgendamento(row!);
    });
  }

  async listAgendamentos(
    organizationId: string,
    filtro: { somenteAtivos?: boolean } = {},
  ): Promise<AgendamentoOrgRecord[]> {
    const conds: SQL[] = [eq(agendamentosOrg.organizationId, organizationId)];
    if (filtro.somenteAtivos) conds.push(eq(agendamentosOrg.ativo, true));
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(agendamentosOrg).where(and(...conds))).map(toAgendamento),
    );
  }

  async registrarExecucaoAgendamento(organizationId: string, agendamentoId: string, em?: Date): Promise<void> {
    assertUuid(agendamentoId, "agendamentoId");
    const at = em ?? this.now();
    await this.withTenant(organizationId, async (tx) => {
      const alvo = and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId));
      const gravadas = await tx
        .update(agendamentosOrg)
        .set({ ultimaExecucaoEm: at })
        .where(and(alvo, or(isNull(agendamentosOrg.ultimaExecucaoEm), lt(agendamentosOrg.ultimaExecucaoEm, at))))
        .returning({ id: agendamentosOrg.id });
      if (gravadas.length > 0) return;
      // Nada gravado: horário que não avança (ignora) ou agendamento inexistente (erro).
      const existentes = await tx.select({ id: agendamentosOrg.id }).from(agendamentosOrg).where(alvo);
      if (existentes.length === 0) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
    });
  }

  async reivindicarExecucaoAgendamento(organizationId: string, agendamentoId: string, at: Date): Promise<boolean> {
    assertUuid(agendamentoId, "agendamentoId");
    return this.withTenant(organizationId, async (tx) => {
      // UPDATE condicional: a trava de linha serializa as instâncias e a segunda relê a condição já falsa.
      const rows = await tx
        .update(agendamentosOrg)
        .set({ ultimaExecucaoEm: at })
        .where(
          and(
            eq(agendamentosOrg.organizationId, organizationId),
            eq(agendamentosOrg.id, agendamentoId),
            eq(agendamentosOrg.ativo, true),
            eq(agendamentosOrg.modoEnvio, "real"),
            or(isNull(agendamentosOrg.ultimaExecucaoEm), lt(agendamentosOrg.ultimaExecucaoEm, inicioDoMinuto(at))),
          ),
        )
        .returning({ id: agendamentosOrg.id });
      return rows.length > 0;
    });
  }

  /**
   * Trava da Organização para o que decide envio: liberar, reservar, autorizar e mudar destino nunca se
   * cruzam. Sempre a PRIMEIRA trava da transação, para não haver espera circular com as linhas.
   */
  private async travarRotinas(tx: GovernanceTx, organizationId: string): Promise<void> {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rotinas:${organizationId}`}, 0))`);
  }

  /** Lê a sessão pelo nome exato, mesmo de outra Organização, sem sair da transação nem da trava. */
  private async sessaoAtende(tx: GovernanceTx, organizationId: string, sessionName: string): Promise<boolean> {
    await tx.execute(sql`select set_config('app.lookup_session_name', ${sessionName}, true), set_config('app.admin_list_orgs', 'on', true)`);
    const [dona] = await tx
      .select({ id: organizacoes.id, tipo: organizacoes.tipo })
      .from(sessoesWaha)
      .innerJoin(organizacoes, eq(organizacoes.id, sessoesWaha.organizationId))
      .where(eq(sessoesWaha.sessionName, sessionName));
    await tx.execute(sql`select set_config('app.lookup_session_name', '', true), set_config('app.admin_list_orgs', '', true)`);
    return dona !== undefined && (dona.id === organizationId || dona.tipo === "interna");
  }

  /** O número por onde a rotina sairia atende a Organização? Sem número conhecido não há o que conferir. */
  private async sessaoDaRotina(
    tx: GovernanceTx,
    organizationId: string,
    payload: Record<string, unknown> | null,
    estado: EstadoDestinoRotina,
    area: string | null,
  ): Promise<boolean> {
    const nome = sessaoDoDestino(payload, estado.grupos, area);
    return nome === null || (await this.sessaoAtende(tx, organizationId, nome));
  }

  private async estadoDestino(tx: GovernanceTx, organizationId: string): Promise<EstadoDestinoRotina> {
    const grupos = await tx.select().from(gruposWhatsapp).where(eq(gruposWhatsapp.organizationId, organizationId));
    const pessoas = await tx
      .select({ id: usuarios.id, ativo: usuarios.ativo, telefoneWhatsapp: usuarios.telefoneWhatsapp })
      .from(usuarios)
      .where(eq(usuarios.organizationId, organizationId));
    return { grupos: grupos.map(toGrupo), usuarios: pessoas };
  }

  private async rebaixarRotina(
    tx: GovernanceTx,
    organizationId: string,
    atual: AgendamentoOrgRecord,
    detalhe: Record<string, unknown>,
  ): Promise<void> {
    const { mudanca, audit } = prepararRebaixamento(atual, detalhe);
    await tx
      .update(agendamentosOrg)
      .set({ ...mudanca, modoAlteradoEm: this.now() })
      .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, atual.id)));
    await this.audit(tx, organizationId, audit);
  }

  private async rotinasLiberadas(tx: GovernanceTx, organizationId: string, agentId?: string): Promise<AgendamentoOrgRecord[]> {
    const conds = [eq(agendamentosOrg.organizationId, organizationId), ne(agendamentosOrg.modoEnvio, "bloqueada")];
    if (agentId !== undefined) conds.push(eq(agendamentosOrg.agentId, agentId));
    const rows = await tx.select().from(agendamentosOrg).where(and(...conds)).orderBy(agendamentosOrg.id).for("update");
    return rows.map(toAgendamento);
  }

  /** Devolve a `bloqueada` toda rotina liberada cujo destino deixou de ser o revisado. Exige `travarRotinas`. */
  private async rebaixarDesatualizadas(tx: GovernanceTx, organizationId: string, detalhe: Record<string, unknown>): Promise<void> {
    const liberadas = await this.rotinasLiberadas(tx, organizationId);
    if (liberadas.length === 0) return;
    const estado = await this.estadoDestino(tx, organizationId);
    for (const a of liberadas) if (!liberacaoVigente(a, estado)) await this.rebaixarRotina(tx, organizationId, a, detalhe);
  }

  /** Mudança de agente não toma a trava da Organização: a reserva confere a área outra vez. */
  private async rebaixarPorAreaDoAgente(tx: GovernanceTx, organizationId: string, agente: AgenteDinamicoRecord): Promise<void> {
    if (agente.escopo !== "organizacao") return;
    for (const a of await this.rotinasLiberadas(tx, organizationId, agente.agentId)) {
      if (a.areaLiberada === null || !destinoDependeDaArea(a.payload) || a.areaLiberada === areaDoRegistro(agente)) continue;
      await this.rebaixarRotina(tx, organizationId, a, { motivo: "area_do_agente" });
    }
  }

  /** O agente saiu da equipe ou voltou como era: o que foi revisado não é mais o que roda. */
  private async rebaixarDoAgente(tx: GovernanceTx, organizationId: string, agentId: string, escopo: EscopoRegistro, motivo: string): Promise<void> {
    if (escopo !== "organizacao") return;
    for (const a of await this.rotinasLiberadas(tx, organizationId, agentId)) await this.rebaixarRotina(tx, organizationId, a, { motivo });
  }

  private async interromperVencidas(tx: GovernanceTx, organizationId: string, agora: Date, agendamentoId?: string): Promise<number> {
    const conds = [
      eq(execucoesRotina.organizationId, organizationId),
      eq(execucoesRotina.status, "reservada"),
      lte(execucoesRotina.expiraEm, agora),
    ];
    if (agendamentoId !== undefined) conds.push(eq(execucoesRotina.agendamentoId, agendamentoId));
    const rows = await tx
      .update(execucoesRotina)
      .set({ status: "interrompida", finalizadaEm: agora })
      .where(and(...conds))
      .returning();
    for (const row of rows) {
      const [rotina] = await tx
        .select({ agentId: agendamentosOrg.agentId, sopId: agendamentosOrg.sopId })
        .from(agendamentosOrg)
        .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, row.agendamentoId)));
      await this.audit(tx, organizationId, auditDaExecucao(rotina ?? null, toExecucao(row), "rotina.interrompida"));
    }
    return rows.length;
  }

  private async travarAgendamento(tx: GovernanceTx, organizationId: string, agendamentoId: string): Promise<AgendamentoOrgRecord | null> {
    const [row] = await tx
      .select()
      .from(agendamentosOrg)
      .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId)))
      .for("update");
    return row ? toAgendamento(row) : null;
  }

  async reservarExecucaoRotina(
    organizationId: string,
    agendamentoId: string,
    input: ReservarExecucaoInput,
  ): Promise<ReservaExecucaoRotina> {
    assertUuid(agendamentoId, "agendamentoId");
    return this.withTenant(organizationId, async (tx): Promise<ReservaExecucaoRotina> => {
      await this.travarRotinas(tx, organizationId);
      const rotina = await this.travarAgendamento(tx, organizationId, agendamentoId);
      if (!rotina) return { ok: false, motivo: "inexistente" };
      // Cobranças esperam umas pelas outras: a vencida de outra rotina também precisa sair do caminho.
      const cobranca = ehCobrancaDePlanos(rotina.payload);
      await this.interromperVencidas(tx, organizationId, input.agora, cobranca ? undefined : agendamentoId);
      const daRotina = and(eq(execucoesRotina.organizationId, organizationId), eq(execucoesRotina.agendamentoId, agendamentoId));
      const emCursoNaOrg = await tx
        .select({ agendamentoId: execucoesRotina.agendamentoId, payload: agendamentosOrg.payload })
        .from(execucoesRotina)
        .innerJoin(agendamentosOrg, eq(agendamentosOrg.id, execucoesRotina.agendamentoId))
        .where(and(eq(execucoesRotina.organizationId, organizationId), eq(execucoesRotina.status, "reservada")));
      const emCurso = emCursoNaOrg.some((e) => e.agendamentoId === agendamentoId || (cobranca && ehCobrancaDePlanos(e.payload)));
      const [ultima] = await tx
        .select({ em: execucoesRotina.finalizadaEm })
        .from(execucoesRotina)
        .where(and(daRotina, gt(execucoesRotina.envios, 0), inArray(execucoesRotina.status, ["concluida", "falhou"])))
        .orderBy(desc(execucoesRotina.finalizadaEm))
        .limit(1);
      const estado = await this.estadoDestino(tx, organizationId);
      const sessaoOk = await this.sessaoDaRotina(tx, organizationId, rotina.payload, estado, input.area ?? rotina.areaLiberada);
      const motivo = motivoParaNaoReservar(rotina, { emCurso, ultimoEnvioEncerradoEm: isoOrNull(ultima?.em ?? null) }, input, estado, sessaoOk);
      const detalhe = rebaixaNaReserva(input.origem, motivo);
      if (detalhe) await this.rebaixarRotina(tx, organizationId, rotina, detalhe);
      if (motivo) return { ok: false, motivo };
      const [row] = await tx
        .insert(execucoesRotina)
        .values({
          organizationId,
          agendamentoId,
          origem: input.origem,
          modo: input.modo,
          previstaEm: input.previstaEm,
          correlationId: input.correlationId,
          versao: versaoDaExecucao(rotina, estado),
          reservadaEm: input.agora,
          expiraEm: new Date(input.agora.getTime() + RESERVA_ROTINA_MS),
        })
        .returning();
      const ultimaExecucaoEm =
        rotina.ultimaExecucaoEm && Date.parse(rotina.ultimaExecucaoEm) >= input.agora.getTime() ? new Date(rotina.ultimaExecucaoEm) : input.agora;
      const [salva] = await tx
        .update(agendamentosOrg)
        .set({ ultimaExecucaoEm, ...(input.origem === "automatica" ? { ocorrenciasAte: input.previstaEm } : {}) })
        .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId)))
        .returning();
      return { ok: true, execucao: toExecucao(row!), rotina: toAgendamento(salva!), grupos: [...estado.grupos] };
    });
  }

  async autorizarEnvioRotina(organizationId: string, execucaoId: string, agora: Date): Promise<boolean> {
    assertUuid(execucaoId, "execucaoId");
    return this.withTenant(organizationId, async (tx) => {
      await this.travarRotinas(tx, organizationId);
      const alvo = and(eq(execucoesRotina.organizationId, organizationId), eq(execucoesRotina.id, execucaoId));
      const [lida] = await tx.select().from(execucoesRotina).where(alvo);
      if (!lida) return false;
      const rotina = await this.travarAgendamento(tx, organizationId, lida.agendamentoId);
      const [row] = await tx.select().from(execucoesRotina).where(alvo).for("update");
      if (!row) return false;
      const execucao = toExecucao(row);
      const estado = await this.estadoDestino(tx, organizationId);
      const sessaoOk = await this.sessaoDaRotina(tx, organizationId, rotina?.payload ?? null, estado, rotina?.areaLiberada ?? null);
      if (!envioAindaVale(execucao, rotina, estado, agora, sessaoOk)) return false;
      if (cliquePulaOcorrencia(execucao, rotina)) {
        await tx
          .update(agendamentosOrg)
          .set({ ocorrenciasAte: row.previstaEm })
          .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, rotina.id)));
        await this.audit(tx, organizationId, auditDaExecucao(rotina, execucao, "rotina.pulada"));
      }
      await tx
        .update(execucoesRotina)
        .set({ envios: row.envios + 1, expiraEm: new Date(agora.getTime() + RESERVA_ROTINA_MS) })
        .where(alvo);
      return true;
    });
  }

  async finalizarExecucaoRotina(
    organizationId: string,
    execucaoId: string,
    status: Exclude<StatusExecucaoRotina, "reservada" | "interrompida">,
    agora: Date,
  ): Promise<boolean> {
    assertUuid(execucaoId, "execucaoId");
    return this.withTenant(organizationId, async (tx) => {
      const rows = await tx
        .update(execucoesRotina)
        .set({ status, finalizadaEm: agora })
        .where(
          and(eq(execucoesRotina.organizationId, organizationId), eq(execucoesRotina.id, execucaoId), eq(execucoesRotina.status, "reservada")),
        )
        .returning({ id: execucoesRotina.id });
      return rows.length > 0;
    });
  }

  async interromperExecucoesVencidas(organizationId: string, agora: Date): Promise<number> {
    return this.withTenant(organizationId, async (tx) => {
      await this.travarRotinas(tx, organizationId);
      return this.interromperVencidas(tx, organizationId, agora);
    });
  }

  async pingBanco(organizationId: string): Promise<void> {
    // `whatsapp_inbound_dedup` já aceita INSERT e DELETE de `maxima_app`; a chave aleatória não colide com mensagem real.
    const messageId = `ping-${randomUUID()}`;
    await this.withTenant(organizationId, async (tx) => {
      await tx.insert(whatsappInboundDedup).values({ organizationId, sessionName: "ping-banco", messageId });
      await tx
        .delete(whatsappInboundDedup)
        .where(and(eq(whatsappInboundDedup.organizationId, organizationId), eq(whatsappInboundDedup.messageId, messageId)));
    });
  }

  async registrarOcorrenciasPerdidas(organizationId: string, agendamentoId: string, perdidas: OcorrenciasPerdidas): Promise<boolean> {
    assertUuid(agendamentoId, "agendamentoId");
    return this.withTenant(organizationId, async (tx) => {
      const rotina = await this.travarAgendamento(tx, organizationId, agendamentoId);
      if (!rotina || !aindaNaoTratada(rotina, perdidas.ultima)) return false;
      await tx
        .update(agendamentosOrg)
        .set({ ocorrenciasAte: perdidas.ultima })
        .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId)));
      await this.audit(tx, organizationId, auditDaPerda(rotina, perdidas));
      return true;
    });
  }

  // ---- Audit log ------------------------------------------------------------
  async appendAuditLog(organizationId: string, input: AppendAuditLogInput): Promise<AuditLogRecord> {
    return this.withTenant(organizationId, (tx) => this.audit(tx, organizationId, input));
  }

  async listAuditLogs(organizationId: string, filtro: ListAuditLogsFiltro = {}): Promise<AuditLogRecord[]> {
    const conds: SQL[] = [eq(auditLogs.organizationId, organizationId)];
    if (filtro.correlationId) conds.push(eq(auditLogs.correlationId, filtro.correlationId));
    if (filtro.eventType) conds.push(eq(auditLogs.eventType, filtro.eventType));
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(auditLogs)
          .where(and(...conds))
          .orderBy(desc(auditLogs.criadoEm), desc(auditLogs.id))
          .limit(limiteAudit(filtro.limit))
      ).map(toAudit),
    );
  }

  // ---- Conversas do Playground (0006) --------------------------------------
  async listConversasPlayground(
    organizationId: string,
    operadorId: string,
    filtro: { limit?: number } = {},
  ): Promise<PlaygroundConversaRecord[]> {
    assertOperador(operadorId);
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(playgroundConversas)
          .where(and(eq(playgroundConversas.organizationId, organizationId), eq(playgroundConversas.operadorId, operadorId)))
          .orderBy(desc(playgroundConversas.atualizadoEm))
          .limit(limiteConversas(filtro.limit))
      ).map(toConversaPlayground),
    );
  }

  async getConversaPlayground(
    organizationId: string,
    operadorId: string,
    conversaId: string,
  ): Promise<PlaygroundConversaDetalheRecord | null> {
    assertOperador(operadorId);
    assertUuid(conversaId, "conversaId");
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(playgroundConversas)
        .where(
          and(
            eq(playgroundConversas.organizationId, organizationId),
            eq(playgroundConversas.id, conversaId),
            eq(playgroundConversas.operadorId, operadorId),
          ),
        );
      if (!row) return null;
      const turnos = await tx
        .select()
        .from(playgroundTurnos)
        .where(and(eq(playgroundTurnos.organizationId, organizationId), eq(playgroundTurnos.conversaId, conversaId)))
        .orderBy(playgroundTurnos.ordem);
      return { ...toConversaPlayground(row), turnos: turnos.map(toTurnoPlayground) };
    });
  }

  async registrarTurnoPlayground(
    organizationId: string,
    input: RegistrarTurnoPlaygroundInput,
  ): Promise<{ conversa: PlaygroundConversaRecord; turno: PlaygroundTurnoSalvo }> {
    const dados = validarTurnoPlayground(input);
    return this.withTenant(organizationId, async (tx) => {
      const agora = this.now();
      await tx
        .insert(playgroundConversas)
        .values({
          id: dados.conversaId,
          organizationId,
          operadorId: dados.operadorId,
          titulo: tituloAutomaticoConversa(dados.texto),
          personaUserId: dados.personaUserId,
          personaNome: dados.personaNome,
          canal: dados.canal,
          alvo: dados.alvo,
          targetOrganizationId: dados.targetOrganizationId,
          criadoEm: agora,
          atualizadoEm: agora,
        })
        .onConflictDoNothing({ target: playgroundConversas.id });
      // Trava a linha para serializar a `ordem` entre turnos concorrentes da mesma conversa.
      const [atual] = await tx
        .select()
        .from(playgroundConversas)
        .where(and(eq(playgroundConversas.organizationId, organizationId), eq(playgroundConversas.id, dados.conversaId)))
        .for("update");
      // Invisível pelo RLS => o id existe em outra Organização.
      if (!atual) throw new GovernanceError("CONFLITO", "Conversa pertence a outra Organização.");
      if (atual.operadorId !== dados.operadorId) throw new GovernanceError("CONFLITO", "Conversa pertence a outro operador.");
      const [turnoRow] = await tx
        .insert(playgroundTurnos)
        .values({
          organizationId,
          conversaId: dados.conversaId,
          ordem: atual.totalTurnos,
          personaNome: dados.personaNome,
          canal: dados.canal,
          alvo: dados.alvo,
          texto: dados.texto,
          enviadoEm: new Date(dados.enviadoEm),
          estado: dados.estado,
          resposta: dados.resposta,
          erro: dados.erro,
          eventos: dados.eventos,
          duracaoMs: dados.duracaoMs,
          criadoEm: agora,
        })
        .returning();
      const [conversaRow] = await tx
        .update(playgroundConversas)
        .set({
          personaUserId: dados.personaUserId,
          personaNome: dados.personaNome,
          canal: dados.canal,
          alvo: dados.alvo,
          targetOrganizationId: dados.targetOrganizationId,
          sessoes: { ...atual.sessoes, ...dados.sessoes },
          totalTurnos: atual.totalTurnos + 1,
          atualizadoEm: agora,
        })
        .where(and(eq(playgroundConversas.organizationId, organizationId), eq(playgroundConversas.id, dados.conversaId)))
        .returning();
      return { conversa: toConversaPlayground(conversaRow!), turno: toTurnoPlayground(turnoRow!) };
    });
  }

  async renomearConversaPlayground(
    organizationId: string,
    operadorId: string,
    conversaId: string,
    titulo: string,
  ): Promise<PlaygroundConversaRecord> {
    assertOperador(operadorId);
    assertUuid(conversaId, "conversaId");
    const novo = validarTituloConversa(titulo);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .update(playgroundConversas)
        .set({ titulo: novo, atualizadoEm: this.now() })
        .where(
          and(
            eq(playgroundConversas.organizationId, organizationId),
            eq(playgroundConversas.id, conversaId),
            eq(playgroundConversas.operadorId, operadorId),
          ),
        )
        .returning();
      if (!row) throw erroConversaNaoEncontrada();
      return toConversaPlayground(row);
    });
  }

  async deleteConversaPlayground(organizationId: string, operadorId: string, conversaId: string): Promise<void> {
    assertOperador(operadorId);
    assertUuid(conversaId, "conversaId");
    await this.withTenant(organizationId, async (tx) => {
      const apagadas = await tx
        .delete(playgroundConversas)
        .where(
          and(
            eq(playgroundConversas.organizationId, organizationId),
            eq(playgroundConversas.id, conversaId),
            eq(playgroundConversas.operadorId, operadorId),
          ),
        )
        .returning({ id: playgroundConversas.id });
      if (apagadas.length === 0) throw erroConversaNaoEncontrada();
    });
  }

  // ---- Migration 0003 — produto completo ------------------------------------
  /**
   * Lista TODAS as Organizações. Única leitura cross-tenant de `organizacoes`: a policy
   * `organizacoes_admin_list` só libera SELECT com `app.admin_list_orgs = 'on'` nesta transação.
   */
  async listAllOrganizacoes(): Promise<OrganizacaoRecord[]> {
    try {
      return await this.db.transaction(async (tx) => {
        await this.assumirPapel(tx);
        await tx.execute(sql`select set_config('app.admin_list_orgs', 'on', true)`);
        const rows = await tx.select().from(organizacoes).orderBy(organizacoes.criadoEm, organizacoes.slug);
        return rows.map(toOrganizacao);
      });
    } catch (err) {
      traduzirErroPg(err);
    }
  }

  async findUsuarioByAuthUserId(authUserId: string): Promise<UsuarioRecord | null> {
    const id = normalizarAuthUserId(authUserId);
    return this.withLookup("app.lookup_auth_user_id", id, async (tx) => {
      const [row] = await tx.select().from(usuarios).where(eq(usuarios.authUserId, id));
      return row ? toUsuario(row) : null;
    });
  }

  async updateUsuario(
    organizationId: string,
    usuarioId: string,
    patch: UpdateUsuarioPatch,
    { primeiroAcesso = false }: { primeiroAcesso?: boolean } = {},
  ): Promise<UsuarioRecord> {
    assertUuid(usuarioId, "usuarioId");
    const dados = validarPatchUsuario(patch);
    const campos = camposDoPatch(dados);
    const { usuario, perdeu } = await this.withTenant(organizationId, async (tx) => {
      if (mudaDestinoPrivado(dados)) await this.travarRotinas(tx, organizationId);
      const where = and(eq(usuarios.organizationId, organizationId), eq(usuarios.id, usuarioId));
      // O número é travado antes da linha: mesma ordem de quem propõe ou prova uma troca.
      const donos = dados.telefoneWhatsapp !== undefined ? await donosDoTelefone(tx, dados.telefoneWhatsapp) : [];
      const [atual] = await tx.select().from(usuarios).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
      const trocaNumero = dados.telefoneWhatsapp !== undefined && telefoneCanonico(dados.telefoneWhatsapp) !== telefoneCanonico(atual.telefoneWhatsapp);
      if (trocaNumero && donos.length > 0) throw erroTelefoneEmUso();
      const temNivel4 = async () =>
        (await contar(tx, carteiras, and(eq(carteiras.organizationId, organizationId), eq(carteiras.usuarioId, usuarioId), eq(carteiras.nivelPermissao, 4))!)) > 0 ||
        (
          await tx
            .select({ id: papeis.id })
            .from(usuarioPapeis)
            .innerJoin(papeis, and(eq(papeis.id, usuarioPapeis.papelId), eq(papeis.organizationId, usuarioPapeis.organizationId)))
            .where(and(eq(usuarioPapeis.organizationId, organizationId), eq(usuarioPapeis.usuarioId, usuarioId), eq(papeis.nivelPermissao, 4)))
        ).length > 0;
      const reativaNivel4 = dados.ativo === true && !atual.ativo && (await temNivel4());
      if ((trocaNumero || reativaNivel4) && (await this.cadastroProtegido(tx, organizationId))) {
        throw trocaNumero ? erroTrocaDeNumero() : erroReativarNivel4();
      }
      if (primeiroAcesso && atual.authUserId !== null) throw erroLoginJaVinculado();
      const depois = { ...atual, ...dados };
      if (mudaIdentidade(atual, depois)) {
        const [org] = await tx.select({ tipo: organizacoes.tipo }).from(organizacoes).where(eq(organizacoes.id, organizationId));
        const interna = org?.tipo === "interna";
        if (
          !identidadeLiberada(atual, depois, { interna, primeiroAcesso }) &&
          ((interna && (await temNivel4())) || (await this.decideOuVaiDecidir(tx, { organizationId, usuarioId }))) &&
          (await this.cadastroProtegido(tx, organizationId))
        ) {
          throw erroTrocaDeLogin();
        }
      }
      const [row] =
        campos.length > 0
          ? await tx.update(usuarios).set(dados).where(where).returning()
          : await tx.select().from(usuarios).where(where);
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
      if (campos.length > 0) {
        await this.audit(tx, organizationId, {
          correlationId: `governance:${usuarioId}`,
          eventType: "usuario.atualizado",
          payload: { usuarioId, campos },
        });
      }
      if (mudaDestinoPrivado(dados)) await this.rebaixarDesatualizadas(tx, organizationId, { motivo: "pessoa_alterada", usuarioId });
      return { usuario: toUsuario(row), perdeu: trocaNumero || (atual.ativo && !row.ativo) };
    });
    if (perdeu) await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId });
    return usuario;
  }

  async listPapeis(organizationId: string): Promise<PapelRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(papeis).where(eq(papeis.organizationId, organizationId)).orderBy(papeis.nome)).map(toPapel),
    );
  }

  async revogarPapel(organizationId: string, usuarioId: string, papelId: string): Promise<void> {
    assertUuid(usuarioId, "usuarioId");
    assertUuid(papelId, "papelId");
    await this.rebaixando(organizationId, async () => [usuarioId], async (tx) => {
      const rows = await tx
        .delete(usuarioPapeis)
        .where(
          and(
            eq(usuarioPapeis.organizationId, organizationId),
            eq(usuarioPapeis.usuarioId, usuarioId),
            eq(usuarioPapeis.papelId, papelId),
          ),
        )
        .returning({ id: usuarioPapeis.id });
      if (rows.length === 0) throw new GovernanceError("NAO_ENCONTRADO", "Este Papel não está atribuído a este usuário.");
      await this.audit(tx, organizationId, {
        correlationId: `governance:${usuarioId}`,
        eventType: "papel.revogado",
        payload: { usuarioId, papelId },
      });
    });
  }

  async deleteCarteira(organizationId: string, carteiraId: string): Promise<void> {
    assertUuid(carteiraId, "carteiraId");
    const removida = await this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .delete(carteiras)
        .where(and(eq(carteiras.organizationId, organizationId), eq(carteiras.id, carteiraId)))
        .returning();
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Carteira não encontrada.");
      await this.audit(tx, organizationId, {
        correlationId: `governance:${carteiraId}`,
        eventType: "carteira.excluida",
        payload: { carteiraId, usuarioId: row.usuarioId, targetOrganizationId: row.targetOrganizationId },
      });
      return row;
    });
    await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId: removida.usuarioId }, [removida.targetOrganizationId], true);
  }

  async listCarteirasDaOrg(organizationId: string): Promise<CarteiraDetalhadaRecord[]> {
    // `organizacoes_select` (0001) já libera, no contexto da Organização interna, exatamente as
    // Organizações alvo das suas Carteiras — nenhum GUC administrativo é necessário.
    return this.withTenant(organizationId, async (tx) => {
      const rows = await tx
        .select({
          carteira: carteiras,
          usuarioNome: usuarios.nome,
          targetOrganizationNome: organizacoes.nome,
          targetOrganizationSlug: organizacoes.slug,
        })
        .from(carteiras)
        .innerJoin(
          usuarios,
          and(eq(usuarios.organizationId, carteiras.organizationId), eq(usuarios.id, carteiras.usuarioId)),
        )
        .innerJoin(organizacoes, eq(organizacoes.id, carteiras.targetOrganizationId))
        .where(eq(carteiras.organizationId, organizationId))
        .orderBy(usuarios.nome, organizacoes.slug);
      return rows.map((r) => ({
        ...toCarteira(r.carteira),
        usuarioNome: r.usuarioNome,
        targetOrganizationNome: r.targetOrganizationNome,
        targetOrganizationSlug: r.targetOrganizationSlug,
      }));
    });
  }

  async deleteGrupoWhatsapp(organizationId: string, grupoId: string): Promise<void> {
    assertUuid(grupoId, "grupoId");
    await this.withTenant(organizationId, async (tx) => {
      await this.travarRotinas(tx, organizationId);
      const [row] = await tx
        .delete(gruposWhatsapp)
        .where(and(eq(gruposWhatsapp.organizationId, organizationId), eq(gruposWhatsapp.id, grupoId)))
        .returning();
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Grupo WhatsApp não encontrado.");
      await this.audit(tx, organizationId, {
        correlationId: `governance:${grupoId}`,
        eventType: "grupo_whatsapp.excluido",
        payload: { grupoId, wahaGroupId: mascararContato(row.wahaGroupId) },
      });
      await this.rebaixarDesatualizadas(tx, organizationId, { motivo: "grupo_excluido", grupoId });
    });
  }

  async listSessoesWaha(organizationId: string): Promise<SessaoWahaRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx.select().from(sessoesWaha).where(eq(sessoesWaha.organizationId, organizationId)).orderBy(sessoesWaha.sessionName)
      ).map(toSessao),
    );
  }

  async updateConcessao(
    organizationId: string,
    concessaoId: string,
    patch: UpdateConcessaoPatch,
  ): Promise<ConcessaoFerramentaRecord> {
    assertUuid(organizationId, "organizationId");
    assertUuid(concessaoId, "concessaoId");
    assertObjeto(patch as unknown, "patch");
    if (patch.secret !== undefined) assertTexto(patch.secret, "secret");
    const encryptedSecret =
      patch.secret !== undefined
        ? encryptSecret(patch.secret, this.vaultKey, { aad: secretAad(organizationId, concessaoId) })
        : undefined;
    return this.withTenant(organizationId, async (tx) => {
      const where = and(eq(concessoesFerramenta.organizationId, organizationId), eq(concessoesFerramenta.id, concessaoId));
      const [row] = await tx.select().from(concessoesFerramenta).where(where).for("update");
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
      const { record, campos } = prepararPatchConcessao(toConcessao(row), patch);
      const [salva] = await tx
        .update(concessoesFerramenta)
        .set({
          agentId: record.agentId,
          nome: record.nome,
          tipo: record.tipo,
          modo: record.modo,
          minNivelPermissao: record.minNivelPermissao,
          endpointUrl: record.endpointUrl ?? null,
          capabilities: record.capabilities,
          config: record.config,
          ativa: record.ativa,
          ...(encryptedSecret !== undefined ? { encryptedSecret } : {}),
        })
        .where(where)
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${concessaoId}`,
        eventType: "concessao.atualizada",
        agentId: record.agentId,
        payload: { concessaoId, toolKey: record.toolKey, campos, hasSecret: record.hasSecret },
      });
      return toConcessao(salva!);
    });
  }

  async deleteConcessao(organizationId: string, concessaoId: string): Promise<void> {
    assertUuid(concessaoId, "concessaoId");
    await this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .delete(concessoesFerramenta)
        .where(and(eq(concessoesFerramenta.organizationId, organizationId), eq(concessoesFerramenta.id, concessaoId)))
        .returning({ agentId: concessoesFerramenta.agentId, toolKey: concessoesFerramenta.toolKey });
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Concessão não encontrada.");
      await this.audit(tx, organizationId, {
        correlationId: `governance:${concessaoId}`,
        eventType: "concessao.excluida",
        agentId: row.agentId,
        payload: { concessaoId, toolKey: row.toolKey },
      });
    });
  }

  async updateAgendamento(
    organizationId: string,
    agendamentoId: string,
    patch: UpdateAgendamentoPatch,
    autorId: string | null = null,
  ): Promise<AgendamentoOrgRecord> {
    assertUuid(agendamentoId, "agendamentoId");
    assertObjeto(patch as unknown, "patch");
    return this.withTenant(organizationId, async (tx) => {
      const where = and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId));
      const [row] = await tx.select().from(agendamentosOrg).where(where).for("update");
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
      const atual = toAgendamento(row);
      const dados = prepararPatchAgendamento(atual, patch);
      const estado = await this.estadoDestino(tx, organizationId);
      assertDestinoDaOrganizacao(atual, dados, estado, await this.sessaoDaRotina(tx, organizationId, dados.payload, estado, areaConhecida(atual, dados)));
      const bloqueio = prepararBloqueioPorEdicao(atual, dados, autorId);
      const [salvo] = await tx
        .update(agendamentosOrg)
        .set({
          ...dados,
          ...(bloqueio && { ...bloqueio.mudanca, modoAlteradoEm: this.now() }),
          ...(dados.ativo && !atual.ativo ? { religadaEm: this.now() } : {}),
          ...(atual.cronExpr !== dados.cronExpr || atual.timezone !== dados.timezone ? { ocorrenciasAte: null } : {}),
        })
        .where(where)
        .returning();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${agendamentoId}`,
        userId: autorId,
        eventType: "agendamento.atualizado",
        agentId: dados.agentId,
        sopId: dados.sopId,
        payload: { agendamentoId, campos: camposDoPatch(patch), ativo: dados.ativo, cronExpr: dados.cronExpr },
      });
      if (bloqueio) await this.audit(tx, organizationId, bloqueio.audit);
      return toAgendamento(salvo!);
    });
  }

  async alterarModoEnvioAgendamento(
    organizationId: string,
    agendamentoId: string,
    modo: ModoEnvioRotina,
    autorId: string | null,
    opcoes: AlterarModoEnvioOpcoes = {},
  ): Promise<AgendamentoOrgRecord> {
    assertUuid(agendamentoId, "agendamentoId");
    const mudanca = prepararModoEnvio(modo, autorId);
    return this.withTenant(organizationId, async (tx) => {
      await this.travarRotinas(tx, organizationId);
      const where = and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId));
      const [row] = await tx.select().from(agendamentosOrg).where(where).for("update");
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
      const atual = toAgendamento(row);
      const estado = await this.estadoDestino(tx, organizationId);
      const sessaoOk = await this.sessaoDaRotina(tx, organizationId, atual.payload, estado, opcoes.area ?? null);
      const liberacao = prepararLiberacao(atual, modo, estado, opcoes, sessaoOk);
      const [salvo] = await tx.update(agendamentosOrg).set({ ...mudanca, ...liberacao, modoAlteradoEm: this.now() }).where(where).returning();
      await this.audit(tx, organizationId, auditModoEnvio(toAgendamento(row), modo, autorId));
      return toAgendamento(salvo!);
    });
  }

  async deleteAgendamento(organizationId: string, agendamentoId: string): Promise<void> {
    assertUuid(agendamentoId, "agendamentoId");
    await this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .delete(agendamentosOrg)
        .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId)))
        .returning({ agentId: agendamentosOrg.agentId, sopId: agendamentosOrg.sopId });
      if (!row) throw new GovernanceError("NAO_ENCONTRADO", "Agendamento não encontrado.");
      await this.audit(tx, organizationId, {
        correlationId: `governance:${agendamentoId}`,
        eventType: "agendamento.excluido",
        agentId: row.agentId,
        sopId: row.sopId,
        payload: { agendamentoId },
      });
    });
  }

  async getAgendamento(organizationId: string, agendamentoId: string): Promise<AgendamentoOrgRecord | null> {
    assertUuid(agendamentoId, "agendamentoId");
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(agendamentosOrg)
        .where(and(eq(agendamentosOrg.organizationId, organizationId), eq(agendamentosOrg.id, agendamentoId)));
      return row ? toAgendamento(row) : null;
    });
  }

  // ---- Conexões e Funções de IA (migration 0010) ------------------------------
  async createConexaoIa(organizationId: string, input: CreateConexaoIaInput, ator?: AtorAlteracao): Promise<ProvedorLlmRecord> {
    assertUuid(organizationId, "organizationId");
    const prep = validarCriacaoConexao(input);
    const quem = validarAtor(ator);
    // Cifra fora da transação; a AAD vincula o envelope a (Organização, tipo).
    const encryptedApiKey = encryptSecret(prep.apiKey, this.vaultKey, { aad: llmAad(organizationId, prep.provider) });
    return this.withTenant(organizationId, async (tx) => {
      const [mesmoNome] = await tx
        .select({ id: provedoresLlm.id })
        .from(provedoresLlm)
        .where(and(eq(provedoresLlm.organizationId, organizationId), eq(provedoresLlm.nome, prep.nome)));
      if (mesmoNome) throw erroNomeConexaoDuplicado(prep.nome);
      const agora = this.now();
      const [row] = await tx
        .insert(provedoresLlm)
        .values({
          organizationId,
          provider: prep.provider,
          nome: prep.nome,
          encryptedApiKey,
          keyHint: mascararChaveApi(prep.apiKey),
          baseUrl: prep.baseUrl,
          ativo: prep.ativo,
          criadoEm: agora,
          atualizadoEm: agora,
        })
        .returning();
      const record = toProvedorLlm(row!);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${record.id}`,
        userId: quem.usuarioId,
        eventType: "conexao_ia.criada",
        payload: auditConexao(record, { ator: quem.nome }),
      });
      return record;
    });
  }

  async updateConexaoIa(
    organizationId: string,
    conexaoId: string,
    patch: UpdateConexaoIaPatch,
    ator?: AtorAlteracao,
  ): Promise<ProvedorLlmRecord> {
    assertUuid(organizationId, "organizationId");
    assertUuid(conexaoId, "conexaoId");
    const quem = validarAtor(ator);
    return this.withTenant(organizationId, async (tx) => {
      const where = and(eq(provedoresLlm.organizationId, organizationId), eq(provedoresLlm.id, conexaoId));
      const [atualRow] = await tx.select().from(provedoresLlm).where(where).for("update");
      if (!atualRow) throw erroConexaoNaoEncontrada();
      const antes = toProvedorLlm(atualRow);
      const prep = validarPatchConexao(patch, antes.provider);
      if (prep.nome !== undefined && prep.nome !== antes.nome) {
        const [mesmoNome] = await tx
          .select({ id: provedoresLlm.id })
          .from(provedoresLlm)
          .where(and(eq(provedoresLlm.organizationId, organizationId), eq(provedoresLlm.nome, prep.nome), ne(provedoresLlm.id, conexaoId)));
        if (mesmoNome) throw erroNomeConexaoDuplicado(prep.nome);
      }
      const chave =
        prep.apiKey !== undefined
          ? {
              encryptedApiKey: encryptSecret(prep.apiKey, this.vaultKey, { aad: llmAad(organizationId, antes.provider) }),
              keyHint: mascararChaveApi(prep.apiKey),
            }
          : {};
      const [row] = await tx
        .update(provedoresLlm)
        .set({
          ...(prep.nome !== undefined ? { nome: prep.nome } : {}),
          ...(prep.baseUrl !== undefined ? { baseUrl: prep.baseUrl } : {}),
          ...(prep.ativo !== undefined ? { ativo: prep.ativo } : {}),
          ...chave,
          atualizadoEm: this.now(),
        })
        .where(where)
        .returning();
      if (!row) throw erroCorrida();
      const record = toProvedorLlm(row);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${record.id}`,
        userId: quem.usuarioId,
        eventType: "conexao_ia.atualizada",
        payload: auditConexao(record, { ator: quem.nome, mudancas: mudancasConexao(antes, record, prep.apiKey !== undefined) }),
      });
      return record;
    });
  }

  async deleteConexaoIa(organizationId: string, conexaoId: string, ator?: AtorAlteracao): Promise<void> {
    assertUuid(organizationId, "organizationId");
    assertUuid(conexaoId, "conexaoId");
    const quem = validarAtor(ator);
    await this.withTenant(organizationId, async (tx) => {
      const where = and(eq(provedoresLlm.organizationId, organizationId), eq(provedoresLlm.id, conexaoId));
      const [atualRow] = await tx.select().from(provedoresLlm).where(where).for("update");
      if (!atualRow) throw erroConexaoNaoEncontrada();
      const funcoes = (await tx.select().from(iaFuncoes).where(eq(iaFuncoes.organizationId, organizationId))).map(toIaFuncao);
      const usos = usosDaConexao(conexaoId, funcoes);
      if (usos.length > 0) throw erroConexaoEmUso(atualRow.nome, usos);
      await tx.delete(provedoresLlm).where(where);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${conexaoId}`,
        userId: quem.usuarioId,
        eventType: "conexao_ia.excluida",
        payload: auditConexao(toProvedorLlm(atualRow), { ator: quem.nome }),
      });
    });
  }

  async listProvedoresLlm(organizationId: string): Promise<ProvedorLlmRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (
        await tx
          .select()
          .from(provedoresLlm)
          .where(eq(provedoresLlm.organizationId, organizationId))
          .orderBy(provedoresLlm.provider, provedoresLlm.criadoEm, provedoresLlm.nome)
      ).map(toProvedorLlm),
    );
  }

  async getConexaoIaSecret(
    organizationId: string,
    conexaoId: string,
  ): Promise<{ provider: LlmProviderId; nome: string; apiKey: string; baseUrl: string | null; ativo: boolean } | null> {
    assertUuid(conexaoId, "conexaoId");
    const row = await this.withTenant(organizationId, async (tx) => {
      const [r] = await tx
        .select({
          provider: provedoresLlm.provider,
          nome: provedoresLlm.nome,
          encryptedApiKey: provedoresLlm.encryptedApiKey,
          baseUrl: provedoresLlm.baseUrl,
          ativo: provedoresLlm.ativo,
        })
        .from(provedoresLlm)
        .where(and(eq(provedoresLlm.organizationId, organizationId), eq(provedoresLlm.id, conexaoId)));
      return r ?? null;
    });
    if (!row) return null;
    const apiKey = decryptSecret(row.encryptedApiKey, this.vaultKey, { aad: llmAad(organizationId, row.provider) });
    return { provider: row.provider, nome: row.nome, apiKey, baseUrl: row.baseUrl, ativo: row.ativo };
  }

  async getProvedorLlmSecret(
    organizationId: string,
    provider: LlmProviderId,
  ): Promise<{ apiKey: string; baseUrl: string | null } | null> {
    assertProvider(provider);
    const row = await this.withTenant(organizationId, async (tx) => {
      const [r] = await tx
        .select({ encryptedApiKey: provedoresLlm.encryptedApiKey, baseUrl: provedoresLlm.baseUrl })
        .from(provedoresLlm)
        .where(
          and(
            eq(provedoresLlm.organizationId, organizationId),
            eq(provedoresLlm.provider, provider),
            eq(provedoresLlm.ativo, true),
          ),
        )
        .orderBy(asc(provedoresLlm.criadoEm), asc(provedoresLlm.id))
        .limit(1);
      return r ?? null;
    });
    if (!row) return null;
    const apiKey = decryptSecret(row.encryptedApiKey, this.vaultKey, { aad: llmAad(organizationId, provider) });
    return { apiKey, baseUrl: row.baseUrl };
  }

  async registrarTesteConexaoIa(
    organizationId: string,
    conexaoId: string,
    resultado: ResultadoTesteConexaoInput,
  ): Promise<ProvedorLlmRecord> {
    assertUuid(conexaoId, "conexaoId");
    const teste = validarResultadoTeste(resultado);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .update(provedoresLlm)
        .set({
          ultimoTesteEm: resultado.em ?? this.now(),
          ultimoTesteStatus: teste.status,
          ultimoTesteMensagem: teste.mensagem,
          ...(teste.modelos ? { modelos: teste.modelos } : {}),
          atualizadoEm: this.now(),
        })
        .where(and(eq(provedoresLlm.organizationId, organizationId), eq(provedoresLlm.id, conexaoId)))
        .returning();
      if (!row) throw erroConexaoNaoEncontrada();
      const record = toProvedorLlm(row);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${record.id}`,
        eventType: "conexao_ia.testada",
        payload: auditConexao(record, { status: teste.status, mensagem: teste.mensagem }),
      });
      return record;
    });
  }

  async listIaFuncoes(organizationId: string): Promise<IaFuncaoRecord[]> {
    return this.withTenant(organizationId, async (tx) =>
      (await tx.select().from(iaFuncoes).where(eq(iaFuncoes.organizationId, organizationId)).orderBy(iaFuncoes.funcao)).map(
        toIaFuncao,
      ),
    );
  }

  async upsertIaFuncao(
    organizationId: string,
    funcao: IaFuncaoId,
    input: UpsertIaFuncaoInput,
    ator?: AtorAlteracao,
  ): Promise<IaFuncaoRecord> {
    assertUuid(organizationId, "organizationId");
    assertIaFuncao(funcao);
    const dados = validarUpsertIaFuncao(input);
    const quem = validarAtor(ator);
    return this.withTenant(organizationId, async (tx) => {
      for (const ref of [dados.principal, dados.reserva]) {
        if (!ref) continue;
        const [conexao] = await tx
          .select({ nome: provedoresLlm.nome, ativo: provedoresLlm.ativo })
          .from(provedoresLlm)
          .where(and(eq(provedoresLlm.organizationId, organizationId), eq(provedoresLlm.id, ref.conexaoId)))
          .for("share");
        if (!conexao) throw erroConexaoNaoEncontrada();
        if (!conexao.ativo) throw erroConexaoDesativada(conexao.nome);
      }
      const where = and(eq(iaFuncoes.organizationId, organizationId), eq(iaFuncoes.funcao, funcao));
      const [antesRow] = await tx.select().from(iaFuncoes).where(where).for("update");
      const valores = {
        principalConexaoId: dados.principal?.conexaoId ?? null,
        principalModelo: dados.principal?.modelo ?? null,
        reservaConexaoId: dados.reserva?.conexaoId ?? null,
        reservaModelo: dados.reserva?.modelo ?? null,
        parametros: dados.parametros,
        atualizadoPor: quem.nome,
        atualizadoEm: this.now(),
      };
      const [row] = antesRow
        ? await tx.update(iaFuncoes).set(valores).where(where).returning()
        : await tx
            .insert(iaFuncoes)
            .values({ organizationId, funcao, ...valores })
            .returning();
      const record = toIaFuncao(row!);
      await this.audit(tx, organizationId, {
        correlationId: `governance:ia-funcao:${funcao}`,
        userId: quem.usuarioId,
        eventType: "ia_funcao.atualizada",
        payload: auditFuncao(antesRow ? toIaFuncao(antesRow) : null, record, quem),
      });
      return record;
    });
  }

  // ---- Migration 0004 — CRUD completo ---------------------------------------
  async updateOrganizacao(organizationId: string, patch: UpdateOrganizacaoPatch): Promise<OrganizacaoRecord> {
    assertUuid(organizationId, "organizationId");
    const { dados, campos } = validarPatchOrganizacao(patch);
    return this.withTenant(organizationId, async (tx) => {
      const where = eq(organizacoes.id, organizationId);
      const [atual] = await tx.select({ tipo: organizacoes.tipo, ficha: organizacoes.parametrosMetodologia }).from(organizacoes).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
      assertOrganizacaoEditavel(atual, dados);
      if (dados.parametrosMetodologia) dados.parametrosMetodologia = preservarChavesReservadas(dados.parametrosMetodologia, atual.ficha);
      const [row] = await tx.update(organizacoes).set(dados).where(where).returning();
      if (!row) throw erroCorrida();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${organizationId}`,
        eventType: "organizacao.atualizada",
        payload: auditPatchOrganizacao(organizationId, dados, campos),
      });
      return toOrganizacao(row);
    });
  }

  /**
   * Hard delete com cascata pelos FKs `ON DELETE CASCADE` (0001/0003). A linha da Organização é
   * travada (`FOR UPDATE`) antes das contagens: qualquer INSERT concorrente que a referencie
   * (usuário, grupo, sessão, audit...) precisa de `FOR KEY SHARE` nela e espera esta transação.
   * A policy `organizacoes_delete` (0004) só permite apagar Organização `cliente` do próprio contexto.
   */
  async deleteOrganizacao(organizationId: string): Promise<DeleteOrganizacaoResult> {
    assertUuid(organizationId, "organizationId");
    return this.withTenant(organizationId, async (tx) => {
      const [org] = await tx
        .select({ slug: organizacoes.slug, tipo: organizacoes.tipo })
        .from(organizacoes)
        .where(eq(organizacoes.id, organizationId))
        .for("update");
      if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
      if (org.tipo === "interna") throw erroInternaProtegida();
      const removidos: DeleteOrganizacaoResult["removidos"] = {
        unidades: await contar(tx, unidades, eq(unidades.organizationId, organizationId)),
        papeis: await contar(tx, papeis, eq(papeis.organizationId, organizationId)),
        concessoes: await contar(tx, concessoesFerramenta, eq(concessoesFerramenta.organizationId, organizationId)),
        provedoresLlm: await contar(tx, provedoresLlm, eq(provedoresLlm.organizationId, organizationId)),
        agendamentos: await contar(tx, agendamentosOrg, eq(agendamentosOrg.organizationId, organizationId)),
        agentesDinamicos: await contar(tx, agentesDinamicos, eq(agentesDinamicos.organizationId, organizationId)),
        skillsDinamicas: await contar(tx, skillsDinamicas, eq(skillsDinamicas.organizationId, organizationId)),
      };
      // Remove grupos antes das unidades/organização para evitar qualquer conflito de ordem na cascata.
      await tx.delete(gruposWhatsapp).where(eq(gruposWhatsapp.organizationId, organizationId));
      const apagadas = await tx
        .delete(organizacoes)
        .where(and(eq(organizacoes.id, organizationId), eq(organizacoes.tipo, "cliente")))
        .returning({ id: organizacoes.id });
      if (apagadas.length === 0) {
        // Linha visível e `cliente`, mas o DELETE não a alcançou: policy de DELETE ausente (0004 não aplicada).
        throw new GovernanceError("NAO_AUTORIZADO", "Exclusão de Organização bloqueada pela política de isolamento (RLS).");
      }
      return { organizationId, slug: org.slug, removidos };
    });
  }

  async updateUnidade(organizationId: string, unidadeId: string, patch: UpdateUnidadePatch): Promise<UnidadeRecord> {
    assertUuid(unidadeId, "unidadeId");
    const { dados, campos } = validarPatchUnidade(patch);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .update(unidades)
        .set(dados)
        .where(and(eq(unidades.organizationId, organizationId), eq(unidades.id, unidadeId)))
        .returning();
      if (!row) throw erroUnidadeNaoEncontrada();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${unidadeId}`,
        eventType: "unidade.atualizada",
        payload: { unidadeId, campos },
      });
      return toUnidade(row);
    });
  }

  async deleteUnidade(organizationId: string, unidadeId: string): Promise<void> {
    assertUuid(unidadeId, "unidadeId");
    await this.withTenant(organizationId, async (tx) => {
      const where = and(eq(unidades.organizationId, organizationId), eq(unidades.id, unidadeId));
      const [atual] = await tx.select().from(unidades).where(where).for("update");
      if (!atual) throw erroUnidadeNaoEncontrada();
      const grupos = await contar(
        tx,
        gruposWhatsapp,
        and(eq(gruposWhatsapp.organizationId, organizationId), eq(gruposWhatsapp.unidadeId, unidadeId)),
      );
      // Remover a Unidade do escopo de um Papel AMPLIARIA o acesso dele (escalada de privilégio).
      const papeisComEscopo = await contar(
        tx,
        papeis,
        and(
          eq(papeis.organizationId, organizationId),
          sql`exists (select 1 from jsonb_array_elements_text(${papeis.unidadeIds}) as e(v) where lower(e.v) = lower(${unidadeId}))`,
        ),
      );
      if (grupos > 0 || papeisComEscopo > 0) throw erroUnidadeReferenciada(grupos, papeisComEscopo);
      await tx.delete(unidades).where(where);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${unidadeId}`,
        eventType: "unidade.excluida",
        payload: { unidadeId, nome: atual.nome, tipo: atual.tipo },
      });
    });
  }

  async deleteUsuario(organizationId: string, usuarioId: string): Promise<void> {
    assertUuid(usuarioId, "usuarioId");
    const daCarteira = await this.withTenant(organizationId, async (tx) => {
      await this.travarRotinas(tx, organizationId);
      const where = and(eq(usuarios.organizationId, organizationId), eq(usuarios.id, usuarioId));
      const [atual] = await tx.select({ id: usuarios.id }).from(usuarios).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
      const papeisRemovidos = await contar(
        tx,
        usuarioPapeis,
        and(eq(usuarioPapeis.organizationId, organizationId), eq(usuarioPapeis.usuarioId, usuarioId)),
      );
      const removidas = await tx
        .select({ org: carteiras.targetOrganizationId })
        .from(carteiras)
        .where(and(eq(carteiras.organizationId, organizationId), eq(carteiras.usuarioId, usuarioId)));
      // usuario_papeis e carteiras saem pelos FKs compostos ON DELETE CASCADE.
      await tx.delete(usuarios).where(where);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${usuarioId}`,
        eventType: "usuario.excluido",
        payload: { usuarioId, papeisRemovidos, carteirasRemovidas: removidas.length },
      });
      await this.rebaixarDesatualizadas(tx, organizationId, { motivo: "pessoa_excluida", usuarioId });
      return removidas.map((c) => c.org);
    });
    await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId }, daCarteira);
  }

  async updatePapel(organizationId: string, papelId: string, patch: UpdatePapelPatch): Promise<PapelRecord> {
    assertUuid(papelId, "papelId");
    const { dados, campos } = validarPatchPapel(patch);
    return this.rebaixando(organizationId, (tx) => this.donosDoPapel(tx, organizationId, papelId), async (tx) => {
      const where = and(eq(papeis.organizationId, organizationId), eq(papeis.id, papelId));
      const [atual] = await tx.select().from(papeis).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Papel não encontrado nesta Organização.");
      const antes = toPapel(atual);
      if (viraNivel4(antes, { ...antes, ...dados }) && (await this.cadastroProtegido(tx, organizationId))) {
        const atribuicoes = await contar(tx, usuarioPapeis, and(eq(usuarioPapeis.organizationId, organizationId), eq(usuarioPapeis.papelId, papelId))!);
        if (atribuicoes > 0 || (await this.temPapelNivel4(tx, organizationId, papelId))) throw erroNivel4();
      }
      if (dados.nome !== undefined) {
        const duplicados = await contar(
          tx,
          papeis,
          and(eq(papeis.organizationId, organizationId), eq(papeis.nome, dados.nome), ne(papeis.id, papelId)),
        );
        if (duplicados > 0) throw erroPapelDuplicado(dados.nome);
      }
      // UNIQUE (organization_id, nome) continua sendo a barreira final (23505 => CONFLITO).
      const [row] = await tx.update(papeis).set(dados).where(where).returning();
      if (!row) throw erroCorrida();
      const record = toPapel(row);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${papelId}`,
        eventType: "papel.atualizado",
        payload: { papelId, campos, nivelPermissao: record.nivelPermissao },
      });
      return record;
    });
  }

  async deletePapel(organizationId: string, papelId: string): Promise<void> {
    assertUuid(papelId, "papelId");
    await this.rebaixando(organizationId, (tx) => this.donosDoPapel(tx, organizationId, papelId), async (tx) => {
      const where = and(eq(papeis.organizationId, organizationId), eq(papeis.id, papelId));
      const [atual] = await tx.select({ nome: papeis.nome }).from(papeis).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Papel não encontrado nesta Organização.");
      const atribuicoesRemovidas = await contar(
        tx,
        usuarioPapeis,
        and(eq(usuarioPapeis.organizationId, organizationId), eq(usuarioPapeis.papelId, papelId)),
      );
      // usuario_papeis sai pelo FK composto ON DELETE CASCADE.
      await tx.delete(papeis).where(where);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${papelId}`,
        eventType: "papel.excluido",
        payload: { papelId, nome: atual.nome, atribuicoesRemovidas },
      });
    });
  }

  async updateCarteira(organizationId: string, carteiraId: string, nivelPermissao: NivelPermissao): Promise<CarteiraRecord> {
    assertUuid(carteiraId, "carteiraId");
    assertNivel(nivelPermissao, "nivelPermissao");
    const { carteira, baixou } = await this.withTenant(organizationId, async (tx) => {
      const where = and(eq(carteiras.organizationId, organizationId), eq(carteiras.id, carteiraId));
      const [atual] = await tx.select({ nivelPermissao: carteiras.nivelPermissao }).from(carteiras).where(where).for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Carteira não encontrada.");
      if (nivelPermissao === 4 && atual.nivelPermissao !== 4 && (await this.cadastroProtegido(tx, organizationId))) throw erroNivel4();
      const [row] = await tx.update(carteiras).set({ nivelPermissao }).where(where).returning();
      if (!row) throw erroCorrida();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${carteiraId}`,
        eventType: "carteira.atualizada",
        payload: {
          carteiraId,
          usuarioId: row.usuarioId,
          targetOrganizationId: row.targetOrganizationId,
          nivelAnterior: atual.nivelPermissao,
          nivelPermissao,
        },
      });
      return { carteira: toCarteira(row), baixou: nivelPermissao < atual.nivelPermissao };
    });
    if (baixou) {
      await this.liberacao.invalidarPorPessoa({ organizationId, usuarioId: carteira.usuarioId }, [carteira.targetOrganizationId], true);
    }
    return carteira;
  }

  async updateGrupoWhatsapp(
    organizationId: string,
    grupoId: string,
    patch: UpdateGrupoWhatsappPatch,
  ): Promise<GrupoWhatsappRecord> {
    assertUuid(grupoId, "grupoId");
    const { dados, campos } = validarPatchGrupo(patch);
    return this.withTenant(organizationId, async (tx) => {
      if (mudaDestino(dados)) await this.travarRotinas(tx, organizationId);
      const where = and(eq(gruposWhatsapp.organizationId, organizationId), eq(gruposWhatsapp.id, grupoId));
      const [atual] = await tx
        .select({ id: gruposWhatsapp.id, areas: gruposWhatsapp.areas, todasAreas: gruposWhatsapp.todasAreas })
        .from(gruposWhatsapp)
        .where(where)
        .for("update");
      if (!atual) throw new GovernanceError("NAO_ENCONTRADO", "Grupo WhatsApp não encontrado.");
      const reconfigura = dados.areas !== undefined || dados.todasAreas !== undefined;
      if (reconfigura) assertGrupoConfiguravel(dados.areas ?? atual.areas, dados.todasAreas ?? atual.todasAreas);
      if (dados.unidadeId != null) {
        // O FK composto (organization_id, unidade_id) também barra Unidade de outra Organização.
        const existe = await contar(
          tx,
          unidades,
          and(eq(unidades.organizationId, organizationId), eq(unidades.id, dados.unidadeId)),
        );
        if (existe === 0) throw erroUnidadeNaoEncontrada();
      }
      const { apresentacaoEnviadaEm, ...resto } = dados;
      const [row] = await tx
        .update(gruposWhatsapp)
        .set({
          ...resto,
          ...(apresentacaoEnviadaEm !== undefined
            ? { apresentacaoEnviadaEm: apresentacaoEnviadaEm ? new Date(apresentacaoEnviadaEm) : null }
            : {}),
          ...(reconfigura ? { configuradoEm: this.now() } : {}),
        })
        .where(where)
        .returning();
      if (!row) throw erroCorrida();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${grupoId}`,
        eventType: "grupo_whatsapp.atualizado",
        payload: { grupoId, wahaGroupId: mascararContato(row.wahaGroupId), campos },
      });
      if (mudaDestino(dados)) await this.rebaixarDesatualizadas(tx, organizationId, { motivo: "grupo_alterado", grupoId, campos });
      return toGrupo(row);
    });
  }

  /** Sempre `withTenant` + filtro por Organização: NUNCA o lookup cross-tenant por nome. */
  async updateSessaoWaha(
    organizationId: string,
    sessionName: string,
    patch: UpdateSessaoWahaPatch,
  ): Promise<SessaoWahaRecord> {
    assertTexto(sessionName, "sessionName");
    const { dados, campos } = validarPatchSessao(patch);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .update(sessoesWaha)
        .set(dados)
        .where(and(eq(sessoesWaha.organizationId, organizationId), eq(sessoesWaha.sessionName, sessionName)))
        .returning();
      if (!row) throw erroSessaoNaoEncontrada();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${row.id}`,
        eventType: "sessao_waha.atualizada",
        payload: { sessionName, campos, riskProfile: row.riskProfile, status: row.status },
      });
      return toSessao(row);
    });
  }

  async deleteSessaoWaha(organizationId: string, sessionName: string): Promise<void> {
    assertTexto(sessionName, "sessionName");
    await this.withTenant(organizationId, async (tx) => {
      const where = and(eq(sessoesWaha.organizationId, organizationId), eq(sessoesWaha.sessionName, sessionName));
      const [atual] = await tx
        .select({ id: sessoesWaha.id, riskProfile: sessoesWaha.riskProfile })
        .from(sessoesWaha)
        .where(where)
        .for("update");
      if (!atual) throw erroSessaoNaoEncontrada();
      // O Número da Máxima atende grupos de todas as Organizações (ADR-0015): o lookup pelo nome
      // da sessão (policy `grupos_whatsapp_session_lookup`) deixa esta transação contar todos.
      await tx.execute(sql`select set_config('app.lookup_session_name', ${sessionName}, true)`);
      const grupos = await contar(tx, gruposWhatsapp, eq(gruposWhatsapp.sessionId, sessionName));
      if (grupos > 0) throw erroSessaoEmUso(grupos);
      await tx.delete(sessoesWaha).where(where);
      await this.audit(tx, organizationId, {
        correlationId: `governance:${atual.id}`,
        eventType: "sessao_waha.excluida",
        payload: { sessionName, riskProfile: atual.riskProfile },
      });
    });
  }

  // ---- Migration 0009 — Conversas reais de WhatsApp -------------------------
  async registrarMensagemWhatsapp(
    organizationId: string,
    input: RegistrarMensagemWhatsappInput,
  ): Promise<{ conversa: WhatsappConversaRecord; mensagem: WhatsappMensagemRecord }> {
    const dados = validarRegistrarMensagemWhatsapp(input);
    return this.withTenant(organizationId, async (tx) => {
      const agora = dados.enviadoDate ?? this.now();
      await tx
        .insert(whatsappConversas)
        .values({
          organizationId,
          sessionName: dados.sessionName,
          chatId: dados.chatId,
          canal: dados.canal,
          titulo: dados.tituloFallback,
          contatoTelefone: dados.contatoTelefone,
          contatoNome: dados.contatoNome,
          usuarioId: dados.usuarioId,
          grupoId: dados.grupoId,
          riskProfile: dados.riskProfile,
          criadoEm: agora,
          atualizadoEm: agora,
        })
        .onConflictDoNothing({
          target: [whatsappConversas.organizationId, whatsappConversas.sessionName, whatsappConversas.chatId],
        });

      const [atual] = await tx
        .select()
        .from(whatsappConversas)
        .where(
          and(
            eq(whatsappConversas.organizationId, organizationId),
            eq(whatsappConversas.sessionName, dados.sessionName),
            eq(whatsappConversas.chatId, dados.chatId),
          ),
        )
        .for("update");
      if (!atual) throw erroCorrida();

      const ordem = atual.totalMensagens + 1;
      const [msgRow] = await tx
        .insert(whatsappMensagens)
        .values({
          organizationId,
          conversaId: atual.id,
          ordem,
          direcao: dados.direcao,
          providerMessageId: dados.providerMessageId,
          correlationId: dados.correlationId,
          remetenteTelefone: dados.remetenteTelefone,
          remetenteNome: dados.remetenteNome,
          remetenteUsuarioId: dados.remetenteUsuarioId,
          texto: dados.texto,
          textoTranscrito: dados.textoTranscrito,
          midia: dados.midia,
          statusExecucao: dados.statusExecucao,
          statusEntrega: dados.statusEntrega,
          erroEntrega: dados.erroEntrega,
          agenteId: dados.agenteId,
          modeloUsado: dados.modeloUsado,
          latenciaMs: dados.latenciaMs,
          raioX: dados.raioX,
          eventos: dados.eventos,
          enviadoEm: agora,
          criadoEm: agora,
        })
        .returning();

      const [convRow] = await tx
        .update(whatsappConversas)
        .set({
          titulo: dados.tituloExplicit ?? atual.titulo,
          contatoTelefone: dados.contatoTelefone ?? atual.contatoTelefone,
          contatoNome: dados.contatoNome ?? atual.contatoNome,
          usuarioId: dados.usuarioId ?? atual.usuarioId,
          grupoId: dados.grupoId ?? atual.grupoId,
          riskProfile: dados.riskProfile,
          totalMensagens: ordem,
          totalTurnosAgente: atual.totalTurnosAgente + dados.incTurnos,
          totalErros: atual.totalErros + dados.incErros,
          totalGuardrails: atual.totalGuardrails + dados.incGuardrails,
          ultimaMensagemPreview: dados.preview ?? atual.ultimaMensagemPreview,
          ultimoStatus: dados.ultimoStatus ?? atual.ultimoStatus,
          ultimoAgenteId: dados.agenteId ?? atual.ultimoAgenteId,
          atualizadoEm: agora,
        })
        .where(and(eq(whatsappConversas.organizationId, organizationId), eq(whatsappConversas.id, atual.id)))
        .returning();

      return { conversa: toWhatsappConversa(convRow!), mensagem: toWhatsappMensagem(msgRow!) };
    });
  }

  async findWhatsappConversaByChat(
    organizationId: string,
    sessionName: string,
    chatId: string,
  ): Promise<WhatsappConversaRecord | null> {
    assertTexto(sessionName, "sessionName", 1);
    assertTexto(chatId, "chatId", 1);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(whatsappConversas)
        .where(
          and(
            eq(whatsappConversas.organizationId, organizationId),
            eq(whatsappConversas.sessionName, sessionName.trim()),
            eq(whatsappConversas.chatId, chatId.trim()),
          ),
        );
      return row ? toWhatsappConversa(row) : null;
    });
  }

  async listWhatsappConversas(
    organizationId: string,
    filtro: ListWhatsappConversasFiltro = {},
  ): Promise<ListWhatsappConversasResult> {
    return this.withTenant(organizationId, async (tx) => {
      const conds: SQL[] = [eq(whatsappConversas.organizationId, organizationId)];
      if (filtro.canal) conds.push(eq(whatsappConversas.canal, filtro.canal));
      if (filtro.sessionName) conds.push(eq(whatsappConversas.sessionName, filtro.sessionName));
      if (filtro.status) conds.push(eq(whatsappConversas.ultimoStatus, filtro.status));
      if (filtro.agenteId) conds.push(eq(whatsappConversas.ultimoAgenteId, filtro.agenteId));
      if (filtro.somentePausadas) conds.push(eq(whatsappConversas.agentePausado, true));
      if (filtro.somenteComAlerta) {
        conds.push(
          or(
            sql`${whatsappConversas.totalErros} > 0`,
            sql`${whatsappConversas.totalGuardrails} > 0`,
            sql`${whatsappConversas.ultimoStatus} in ('erro', 'bloqueado', 'negado', 'nao_autorizado', 'aguardando_aprovacao')`,
          )!,
        );
      }
      if (filtro.q?.trim()) {
        const pattern = `%${filtro.q.trim().replace(/[%_\\]/g, "\\$&")}%`;
        conds.push(
          or(
            ilike(whatsappConversas.titulo, pattern),
            ilike(whatsappConversas.contatoNome, pattern),
            ilike(whatsappConversas.contatoTelefone, pattern),
            ilike(whatsappConversas.chatId, pattern),
            ilike(whatsappConversas.sessionName, pattern),
            ilike(whatsappConversas.ultimaMensagemPreview, pattern),
            ilike(whatsappConversas.observacoesOperador, pattern),
          )!,
        );
      }

      const where = and(...conds);
      const total = await contar(tx, whatsappConversas, where);
      const rows = await tx
        .select()
        .from(whatsappConversas)
        .where(where)
        .orderBy(desc(whatsappConversas.atualizadoEm), desc(whatsappConversas.id))
        .limit(limiteWhatsappConversas(filtro.limit))
        .offset(offsetWhatsappConversas(filtro.offset));

      const [convAgg] = await tx
        .select({
          totalConversas: sql<number>`count(*)::int`,
          totalMensagens: sql<number>`coalesce(sum(${whatsappConversas.totalMensagens}), 0)::int`,
          totalTurnosAgente: sql<number>`coalesce(sum(${whatsappConversas.totalTurnosAgente}), 0)::int`,
          totalErros: sql<number>`coalesce(sum(${whatsappConversas.totalErros}), 0)::int`,
          totalGuardrails: sql<number>`coalesce(sum(${whatsappConversas.totalGuardrails}), 0)::int`,
          totalPausadas: sql<number>`count(*) filter (where ${whatsappConversas.agentePausado})::int`,
        })
        .from(whatsappConversas)
        .where(eq(whatsappConversas.organizationId, organizationId));

      const [msgAgg] = await tx
        .select({
          latenciaMediaMs: sql<number | null>`round(avg(${whatsappMensagens.latenciaMs}) filter (where ${whatsappMensagens.direcao} = 'outbound_agente' and ${whatsappMensagens.latenciaMs} is not null))::int`,
          enviadas: sql<number>`count(*) filter (where ${whatsappMensagens.statusEntrega} = 'enviada')::int`,
          falhas: sql<number>`count(*) filter (where ${whatsappMensagens.statusEntrega} = 'falha')::int`,
        })
        .from(whatsappMensagens)
        .where(eq(whatsappMensagens.organizationId, organizationId));

      const enviadas = Number(msgAgg?.enviadas ?? 0);
      const falhas = Number(msgAgg?.falhas ?? 0);
      const tentativas = enviadas + falhas;
      return {
        conversas: rows.map(toWhatsappConversa),
        total,
        metricas: {
          totalConversas: Number(convAgg?.totalConversas ?? 0),
          totalMensagens: Number(convAgg?.totalMensagens ?? 0),
          totalTurnosAgente: Number(convAgg?.totalTurnosAgente ?? 0),
          totalErros: Number(convAgg?.totalErros ?? 0),
          totalGuardrails: Number(convAgg?.totalGuardrails ?? 0),
          totalPausadas: Number(convAgg?.totalPausadas ?? 0),
          latenciaMediaMs: msgAgg?.latenciaMediaMs != null ? Number(msgAgg.latenciaMediaMs) : null,
          taxaEntregaPct: tentativas > 0 ? Math.round((enviadas / tentativas) * 1000) / 10 : null,
        },
      };
    });
  }

  async getWhatsappConversa(
    organizationId: string,
    conversaId: string,
    opts: { limit?: number } = {},
  ): Promise<WhatsappConversaDetalheRecord | null> {
    assertUuid(conversaId, "conversaId");
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .select()
        .from(whatsappConversas)
        .where(and(eq(whatsappConversas.organizationId, organizationId), eq(whatsappConversas.id, conversaId)));
      if (!row) return null;
      const lim = limiteWhatsappMensagens(opts.limit);
      const msgs = await tx
        .select()
        .from(whatsappMensagens)
        .where(and(eq(whatsappMensagens.organizationId, organizationId), eq(whatsappMensagens.conversaId, conversaId)))
        .orderBy(asc(whatsappMensagens.ordem))
        .limit(lim);
      return { ...toWhatsappConversa(row), mensagens: msgs.map(toWhatsappMensagem) };
    });
  }

  async updateWhatsappConversa(
    organizationId: string,
    conversaId: string,
    patch: UpdateWhatsappConversaPatch,
  ): Promise<WhatsappConversaRecord> {
    assertUuid(conversaId, "conversaId");
    const { dados, campos } = validarPatchWhatsappConversa(patch);
    return this.withTenant(organizationId, async (tx) => {
      const [row] = await tx
        .update(whatsappConversas)
        .set({
          ...(dados.agentePausado !== undefined ? { agentePausado: dados.agentePausado } : {}),
          ...(dados.observacoesOperador !== undefined ? { observacoesOperador: dados.observacoesOperador } : {}),
          atualizadoEm: this.now(),
        })
        .where(and(eq(whatsappConversas.organizationId, organizationId), eq(whatsappConversas.id, conversaId)))
        .returning();
      if (!row) throw erroWhatsappConversaNaoEncontrada();
      await this.audit(tx, organizationId, {
        correlationId: `governance:${conversaId}`,
        eventType: "whatsapp_conversa.atualizada",
        payload: {
          conversaId,
          sessionName: row.sessionName,
          chatId: mascararContato(row.chatId),
          campos,
          agentePausado: row.agentePausado,
        },
      });
      return toWhatsappConversa(row);
    });
  }
}

/** `count(*)` tipado dentro da transação corrente (sujeito ao RLS do contexto). */
async function contar(tx: GovernanceTx, tabela: PgTable, where: SQL | undefined): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(tabela).where(where);
  return Number(r?.n ?? 0);
}
