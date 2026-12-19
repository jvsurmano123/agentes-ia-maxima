/**
 * Bootstrap do ambiente inicial (InMemory OU PostgreSQL/Supabase), executado UMA única vez
 * quando o GovernanceStore não possui nenhuma Organização. Popula:
 * Organização Máxima (interna) + 2 Organizações clientes (Fazenda Água Chapada e Fazenda
 * Santa Luzia), Unidades, Papéis (Níveis 0–4), Usuários, Carteira, Concessões de
 * Ferramenta, Sessões WAHA, Grupo WhatsApp, Rotinas (agendamentos cron) de exemplo e
 * 2 Telas Vermelhas abertas — para inspeção ao vivo no Console Admin Web e testes via
 * `/api/chat/simulate`.
 *
 * Em reinícios, `bootstrapOrganizations` apenas registra as Organizações existentes no
 * runtime: o seed nunca duplica dados.
 */
import { InMemoryChannelDriver } from "@maxima/channel-whatsapp";
import type { OrganizacaoRecord } from "@maxima/governance-db";
import { PERFIL_NUMERO_MAXIMA, type SessionRiskProfile } from "@maxima/shared-types";
import type { MaximaRuntime } from "./runtime.js";
import { sincronizarParticipantesDoGrupo } from "./whatsapp/grupos.js";

/** Rotinas de exemplo nascem PAUSADAS: ativá-las no Painel evita consumo de LLM inesperado. */
const ROTINAS_EXEMPLO_ATIVAS = false;

/** Nome da Sessão WAHA configurada para um perfil de risco (`WAHA_SESSIONS` é indexado por nome). */
export function sessionNameForProfile(
  sessions: Record<string, SessionRiskProfile>,
  profile: SessionRiskProfile,
  fallback: string,
): string {
  return Object.entries(sessions).find(([, p]) => p === profile)?.[0] ?? fallback;
}

export interface BootstrapResult {
  /** `true` quando o seed inicial foi executado nesta chamada. */
  seeded: boolean;
  organizacoes: OrganizacaoRecord[];
}

/**
 * Registra todas as Organizações do GovernanceStore no runtime e, se não houver nenhuma,
 * executa o seed inicial exatamente uma vez.
 */
export async function bootstrapOrganizations(runtime: MaximaRuntime): Promise<BootstrapResult> {
  const existentes = await runtime.store.listAllOrganizacoes();
  if (existentes.length > 0) {
    for (const org of existentes) runtime.registerOrganization(org.id);
    return { seeded: false, organizacoes: existentes };
  }
  await seedInitialEnvironment(runtime);
  const organizacoes = await runtime.store.listAllOrganizacoes();
  for (const org of organizacoes) runtime.registerOrganization(org.id);
  return { seeded: true, organizacoes };
}

/** Compatibilidade: antigo seed local (agora funciona em qualquer GovernanceStore). */
export async function seedDevEnvironment(runtime: MaximaRuntime): Promise<void> {
  await seedInitialEnvironment(runtime);
}

export async function seedInitialEnvironment(runtime: MaximaRuntime): Promise<void> {
  const { store } = runtime;

  // 1. Organizações
  const maxima = await store.createOrganizacao({
    slug: "maxima-agronegocios",
    nome: "Máxima Agronegócios",
    tipo: "interna",
    parametrosMetodologia: {
      margemMinimaPct: 18,
      toleranciaBalancaKg: 10,
      horarioBriefing: "07:00",
    },
  });
  const aguaChapada = await store.createOrganizacao({
    slug: "fazenda-agua-chapada",
    nome: "Fazenda Água Chapada",
    tipo: "cliente",
    parametrosMetodologia: {
      metaConsumoPctPv: 2.4,
      toleranciaBalancaKg: 15,
      horarioRotinaCampo: "07:00",
    },
  });
  const santaLuzia = await store.createOrganizacao({
    slug: "fazenda-santa-luzia",
    nome: "Fazenda Santa Luzia",
    tipo: "cliente",
    parametrosMetodologia: {
      metaConsumoPctPv: 2.35,
      toleranciaBalancaKg: 12,
    },
  });

  runtime.registerOrganization(maxima.id);
  runtime.registerOrganization(aguaChapada.id);
  runtime.registerOrganization(santaLuzia.id);

  // 2. Unidades
  const fabrica = await store.createUnidade(maxima.id, { nome: "Fábrica Goiânia", tipo: "fabrica" });
  const sede = await store.createUnidade(maxima.id, { nome: "Sede Consultoria Goiânia", tipo: "filial" });
  const confAgua = await store.createUnidade(aguaChapada.id, { nome: "Retiro Confinamento Central", tipo: "fazenda" });
  await store.createUnidade(santaLuzia.id, { nome: "Unidade Pastagem Sul", tipo: "fazenda" });

  // 3. Papéis e Usuários — Máxima Interna
  const papelDiretor = await store.createPapel(maxima.id, {
    nome: "Diretor Executivo",
    nivelPermissao: 4,
    unidadeIds: [fabrica.id, sede.id],
  });
  const papelConsultor = await store.createPapel(maxima.id, {
    nome: "Consultor Técnico-Financeiro",
    nivelPermissao: 2,
    unidadeIds: [sede.id],
  });

  const marcelo = await store.createUsuario(maxima.id, {
    nome: "Marcelo (Diretoria Máxima)",
    telefoneWhatsapp: "+5562999990001",
    email: "marcelo@maximaagro.com.br",
  });
  const renan = await store.createUsuario(maxima.id, {
    nome: "Renan (Consultor Máxima)",
    telefoneWhatsapp: "+5562999990002",
    email: "renan@maximaagro.com.br",
  });
  await store.atribuirPapel(maxima.id, marcelo.id, papelDiretor.id);
  await store.atribuirPapel(maxima.id, renan.id, papelConsultor.id);

  // Carteira cross-tenant dos consultores/diretores Máxima
  await store.createCarteira(maxima.id, { usuarioId: marcelo.id, targetOrganizationId: aguaChapada.id, nivelPermissao: 4 });
  await store.createCarteira(maxima.id, { usuarioId: marcelo.id, targetOrganizationId: santaLuzia.id, nivelPermissao: 4 });
  await store.createCarteira(maxima.id, { usuarioId: renan.id, targetOrganizationId: aguaChapada.id, nivelPermissao: 2 });
  await store.createCarteira(maxima.id, { usuarioId: renan.id, targetOrganizationId: santaLuzia.id, nivelPermissao: 2 });

  // 4. Papéis e Usuários — Fazendas Clientes
  const papelProdutor = await store.createPapel(aguaChapada.id, {
    nome: "Produtor / Gestor Geral",
    nivelPermissao: 4,
    unidadeIds: [confAgua.id],
  });
  const papelVaqueiro = await store.createPapel(aguaChapada.id, {
    nome: "Vaqueiro / Coleta de Campo",
    nivelPermissao: 1,
    unidadeIds: [confAgua.id],
  });
  const vitor = await store.createUsuario(aguaChapada.id, {
    nome: "Vitor (Fazenda Água Chapada)",
    telefoneWhatsapp: "+5527999990010",
    email: "vitor@aguachapada.com.br",
  });
  const peao = await store.createUsuario(aguaChapada.id, {
    nome: "João (Campo Água Chapada)",
    telefoneWhatsapp: "+5527999990011",
  });
  await store.atribuirPapel(aguaChapada.id, vitor.id, papelProdutor.id);
  await store.atribuirPapel(aguaChapada.id, peao.id, papelVaqueiro.id);

  // Níveis 0 e 3 (completam a escala 0–4) — Fazenda Santa Luzia
  const pastagemSul = (await store.listUnidades(santaLuzia.id))[0]!;
  const papelGerenteSl = await store.createPapel(santaLuzia.id, {
    nome: "Gerente Administrativo-Financeiro",
    nivelPermissao: 3,
    unidadeIds: [pastagemSul.id],
  });
  const papelVisitanteSl = await store.createPapel(santaLuzia.id, {
    nome: "Visitante / Somente Consulta",
    nivelPermissao: 0,
    unidadeIds: [pastagemSul.id],
  });
  const helena = await store.createUsuario(santaLuzia.id, {
    nome: "Helena (Gerência Santa Luzia)",
    telefoneWhatsapp: "+5564999990020",
    email: "helena@santaluzia.com.br",
  });
  const estagiario = await store.createUsuario(santaLuzia.id, {
    nome: "Pedro (Estagiário Santa Luzia)",
    telefoneWhatsapp: "+5564999990021",
  });
  await store.atribuirPapel(santaLuzia.id, helena.id, papelGerenteSl.id);
  await store.atribuirPapel(santaLuzia.id, estagiario.id, papelVisitanteSl.id);

  // 5. Concessões de Ferramenta (Central Máxima, ERP OB, MaxSync, Pluggy, FarmTell)
  await store.createConcessao(maxima.id, {
    toolKey: "erp-ob-mcp",
    nome: "ERP OB (Fábrica & Financeiro Máxima)",
    tipo: "mcp_http",
    modo: "escrita_hitl",
    minNivelPermissao: 2,
    endpointUrl: "https://mcp.erp-ob.internal.maxima/v1",
    capabilities: ["financeiro", "estoque_fabrica", "pedidos_industria", "compras"],
    secret: "dev-erp-ob-token",
  });
  await store.createConcessao(maxima.id, {
    toolKey: "central-maxima-mcp",
    nome: "Central Máxima (Consultoria & Carteira)",
    tipo: "mcp_http",
    modo: "leitura",
    minNivelPermissao: 1,
    endpointUrl: "https://mcp.central.maximaagro.com.br/v1",
    capabilities: ["consultoria", "relatorios_visita", "planos_acao"],
    secret: "dev-central-maxima-token",
  });
  await store.createConcessao(aguaChapada.id, {
    toolKey: "maxsync-mcp",
    nome: "MaxSync (Financeiro & Pasto Água Chapada)",
    tipo: "mcp_http",
    modo: "escrita_hitl",
    minNivelPermissao: 1,
    endpointUrl: "https://mcp.maxsync.maximaagro.com.br/v1",
    capabilities: ["financeiro_fazenda", "pastagem", "sal_rotas", "campo"],
    secret: "dev-maxsync-token",
  });
  await store.createConcessao(aguaChapada.id, {
    toolKey: "farmtell-confinamento",
    nome: "FarmTell (Confinamento Água Chapada)",
    tipo: "rest_api",
    modo: "leitura",
    minNivelPermissao: 1,
    endpointUrl: "https://api.farmtell.example.com/v1",
    capabilities: ["confinamento", "balanca", "consumo"],
    secret: "dev-farmtell-token",
  });
  await store.createConcessao(aguaChapada.id, {
    toolKey: "pluggy-open-finance",
    nome: "Pluggy Open Finance Brasil",
    tipo: "open_finance_pluggy",
    modo: "escrita_hitl",
    minNivelPermissao: 3,
    capabilities: ["extrato_bancario", "iniciacao_pagamento"],
    secret: "dev-pluggy-secret",
  });

  // 6. Sessões WAHA isoladas por perfil de risco (`WAHA_SESSIONS` = nome:perfil)
  const sessions = runtime.config.waha.sessions;
  const internalSession = sessionNameForProfile(sessions, "internal", "maxima-interno");
  const farmSession = sessionNameForProfile(sessions, "farm", "maxima-fazendas");
  const commercialSession = sessionNameForProfile(sessions, "commercial", "maxima-comercial");
  for (const [name, profile] of [
    [internalSession, "internal"],
    [farmSession, "farm"],
    [commercialSession, "commercial"],
  ] as const) {
    if (!sessions[name]) runtime.registerWhatsappSession(name, profile);
  }

  await store.registrarSessaoWaha(maxima.id, {
    sessionName: internalSession,
    riskProfile: "internal",
  });
  await store.atualizarStatusSessaoWaha(internalSession, "WORKING");

  await store.registrarSessaoWaha(aguaChapada.id, {
    sessionName: farmSession,
    riskProfile: "farm",
  });
  await store.atualizarStatusSessaoWaha(farmSession, "SCAN_QR_CODE");

  await store.registrarSessaoWaha(maxima.id, {
    sessionName: commercialSession,
    riskProfile: "commercial",
  });
  await store.atualizarStatusSessaoWaha(commercialSession, "WORKING");

  // 7. Grupos WhatsApp
  await store.registrarGrupoWhatsapp(aguaChapada.id, {
    wahaGroupId: "5527999990010-1700000000@g.us",
    nome: "Operação Confinamento — Água Chapada",
    sessionId: farmSession,
    unidadeId: confAgua.id,
    todasAreas: true,
  });

  // 7b. Número da Máxima (ADR-0015) com o driver em memória (desenvolvimento): a sessão interna
  //     faz o papel do número, com um Grupo de Área da Máxima e um grupo aguardando configuração.
  if (runtime.driver instanceof InMemoryChannelDriver) {
    await semearGruposEmMemoria(runtime, runtime.driver, { sessao: internalSession, maximaId: maxima.id });
  }

  // 8. Ficha da Organização (exemplo): organograma real da fazenda e fontes do ocorrido.
  //    Metas NÃO são semeadas: o agente pergunta ao gestor e grava na Ficha (são de cada fazenda).
  await store.updateOrganizacao(aguaChapada.id, {
    parametrosMetodologia: {
      ...aguaChapada.parametrosMetodologia,
      organograma: [
        {
          cargo: "Proprietário",
          nome: "Vitor",
          usuarioId: vitor.id,
          telefone: "5527999990010",
          responsabilidades: ["Decisões de compra e venda de gado", "Aprovação de pagamentos"],
          falaComIa: true,
          perfilComportamental: "dominante",
          formatoPreferido: "texto",
        },
        {
          cargo: "Vaqueiro",
          nome: "João",
          usuarioId: peao.id,
          telefone: "5527999990011",
          reportaA: "Proprietário",
          responsabilidades: ["Trato e leitura de cocho", "Lançamentos de campo"],
          falaComIa: true,
          formatoPreferido: "audio",
        },
      ],
      fontesDados: [
        { area: "confinamento", fonte: "MaxSync (tratos, leitura de cocho e pesagens)" },
        { area: "financeiro", fonte: "ERP da fazenda" },
      ],
      estiloComunicacao: { tom: "proximo" },
    },
  });

  // 9. Rotinas da metodologia (cron, fuso America/Sao_Paulo) — nascem pausadas
  const rotina = (orgId: string, agentId: string, sopId: string | null, cronExpr: string, payload: Record<string, unknown>) =>
    store.createAgendamento(orgId, {
      agentId,
      ...(sopId ? { sopId } : {}),
      cronExpr,
      timezone: "America/Sao_Paulo",
      payload,
      ativo: ROTINAS_EXEMPLO_ATIVAS,
    });
  await rotina(maxima.id, "max-caixa-orcamento", "posicao-caixa-meta", "0 7 * * 1-5", {
    prompt: "Compilado das 7h: posição de caixa do dia contra o orçamento e o caixa mínimo combinado; destaque só o que exige decisão hoje.",
  });
  await rotina(maxima.id, "max-contas-conciliacao", "contas-pagar-conciliacao", "0 10 * * 1-5", {
    prompt: "Contas a pagar de hoje: confira a conciliação e prepare o lote para Aprovação Humana (nunca execute pagamentos).",
  });
  await rotina(aguaChapada.id, "fazenda-campo-rotina", "lancamentos-rotina-campo", "0 7 * * *", {
    prompt: "Rotina de campo do dia: tratos, leitura de cocho e pendências da equipe, cada uma com responsável.",
  });
  await rotina(aguaChapada.id, "fazenda-confinamento", "auditoria-diaria-confinamento", "0 10 * * *", {
    prompt: "Auditoria do trato das 10h: consumo, balança e evidências de cocho e bebedouro contra a meta da Ficha.",
  });
  await rotina(aguaChapada.id, "fazenda-pdca-resultado", "fechamento-mensal-pdca", "0 9 5 * *", {
    prompt: "Fechamento PDCA do mês anterior: previsto × ocorrido, desvios fora da tolerância, porquês e plano de ação proposto.",
  });
  // Cobrança ativa dos planos de ação (determinística): envia a ação ao responsável e escala ao superior.
  await rotina(aguaChapada.id, "fazenda-pdca-resultado", null, "0 8 * * *", { rotina: "cobranca_plano_acao" });
  await rotina(maxima.id, "max-pdca-carteira", null, "0 8 * * 1-5", { rotina: "cobranca_plano_acao" });

  // 10. Telas Vermelhas abertas de exemplo (para demonstração live no Console)
  await store.abrirTelaVermelha(maxima.id, {
    workflowRunId: "wf-demo-margem-001",
    agentId: "max-proposta-margem",
    sopId: "validacao-proposta-margem",
    motivo: "violacao_margem_minima",
    acaoIrreversivel: "envio_proposta_abaixo_margem",
    resumo: "Proposta Max Conf 40t com margem líquida de 14,2% (piso da Organização: 18,0%). Envio bloqueado até Aprovação Humana Nível 4.",
    payloadExecutor: {
      produto: "Max Conf Núcleo Mineral",
      volumeToneladas: 40,
      precoVendaTonelada: 3420,
      custoFormulacaoTonelada: 2510,
      freteTonelada: 145,
      margemCalculadaPct: 14.2,
      margemMinimaPct: 18.0,
    },
    parecerAuditor:
      "Auditor Cross-Model confirmou via calcularMargemProposta que a margem líquida (14,2%) viola o piso de 18,0% em 3,8 p.p. Recomenda bloqueio ou revisão de preço para >= R$ 3.595/t.",
    requiredApprovers: 1,
    minNivelAprovador: 4,
  });

  await store.abrirTelaVermelha(aguaChapada.id, {
    workflowRunId: "wf-demo-b2b-002",
    agentId: "ponte-reposicao-pedido",
    sopId: "reposicao-nucleo-pedido-b2b",
    motivo: "dupla_aprovacao_b2b",
    acaoIrreversivel: "confirmacao_pedido_b2b",
    resumo: "Estoque de segurança de Max Perform atingiu 4 dias de cobertura. Pré-pedido de 18t aguardando dupla Aprovação Humana (Produtor + Máxima).",
    payloadExecutor: {
      produto: "Max Perform Pasto",
      diasCoberturaAtual: 4,
      quantidadeSugeridaKg: 18000,
      leadTimeFabricaDias: 6,
    },
    parecerAuditor:
      "Cálculo determinístico (calcularEstoqueSeguranca) validado contra saldo atual do MaxSync. Aguardando aceite explícito das duas Organizações.",
    requiredApprovers: 2,
    minNivelAprovador: 4,
  });

  console.log(
    `[maxima] seed inicial pronto: 3 Organizações (${maxima.slug}, ${aguaChapada.slug}, ${santaLuzia.slug}), 5 Concessões, 3 Sessões WAHA, 7 Rotinas da metodologia, Ficha de exemplo e 2 Telas Vermelhas abertas.`,
  );
}

/**
 * Grupos de exemplo no driver em memória: "Máxima · Financeiro" (configurado, com participantes)
 * e "Fazenda Santa Luzia · Pecuária" (o número está nele, mas ninguém configurou).
 */
async function semearGruposEmMemoria(
  runtime: MaximaRuntime,
  driver: InMemoryChannelDriver,
  input: { sessao: string; maximaId: string },
): Promise<void> {
  const { store } = runtime;
  const financeiro = await driver.createGroup(input.sessao, {
    subject: "Máxima · Financeiro",
    participants: ["5562999990001", "5562999990002", "5562999990077"],
  });
  const telefoneDoNumero = financeiro.participants?.find((p) => p.admin === "superadmin")?.phone ?? null;
  await store.atualizarStatusSessaoWaha(input.sessao, "WORKING", undefined, {
    ...(telefoneDoNumero ? { phoneNumber: telefoneDoNumero } : {}),
    pushName: PERFIL_NUMERO_MAXIMA,
  });
  const diretores = await runtime.agentManager
    .getCatalog(input.maximaId)
    .then((c) => c.definitions.filter((d) => d.tier === 1))
    .catch(() => []);
  const area = diretores.find((d) => /financ/i.test(d.id)) ?? diretores[0];
  const grupo = await store.registrarGrupoWhatsapp(input.maximaId, {
    wahaGroupId: financeiro.id,
    nome: financeiro.subject,
    sessionId: input.sessao,
    ...(area ? { areas: [area.id] } : { todasAreas: true }),
    numeroEAdmin: true,
    configuradoPor: "Ambiente de desenvolvimento",
  });
  await sincronizarParticipantesDoGrupo({ store, driver }, grupo).catch(() => grupo);
  await driver.createGroup(input.sessao, {
    subject: "Fazenda Santa Luzia · Pecuária",
    participants: ["5564999990020", "5564999990021", "5564999990099"],
  });
}
