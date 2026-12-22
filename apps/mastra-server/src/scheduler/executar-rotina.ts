/**
 * Execução de uma rotina: roda o agente (ou a cobrança de planos) e manda o resultado pela porta única de envio.
 * Prévia e simulação percorrem o mesmo caminho e param antes do envio.
 */
import { destinoDependeDaArea, enderecoEscrito, GovernanceError, type GovernanceStore, type GrupoWhatsappRecord, type ModoEnvioRotina } from "@maxima/governance-db";
import { ehRotinaCobranca, lerDestinoRotina, mascararTexto, type ContagensExecucao, type RequestContextData } from "@maxima/shared-types";
import type { DynamicAgentManager } from "../agents/dynamic-manager.js";
import { runAgent } from "../agents/execution.js";
import { createRunState, type RoutingDecision, type ToolExecutionRecord } from "../context.js";
import { formatarPrazo } from "../conversa/texto.js";
import type { MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { EnvioNaoAutorizadoError, executarCobrancaPlanos, MAX_PESSOAS_POR_EXECUCAO, resumoCobranca } from "../metodologia/index.js";
import { fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import { origemDaRotina } from "../operacao.js";
import { LIMITE_TEXTO_CANAL, type PedidoDeEnvio } from "../porteiro/contrato.js";
import type { Porteiro, ResultadoDoPorteiro } from "../porteiro/porta.js";
import { temDadoSensivel } from "../porteiro/sensivel.js";
import { enforceAntiHallucination } from "../processors/guardrails.js";
import { destinoDoEndereco, grupoDaArea, numeroDaMaxima, recusaDoNumeroDoGrupo, SessaoNaoAtendeError } from "../whatsapp/grupos.js";
import type { CronJobContext, CronJobOutput } from "./cron-dispatcher.js";
import type { RotinasModo } from "./modo-envio.js";

export interface DepsDoExecutorDeRotinas {
  store: GovernanceStore;
  agentManager: Pick<DynamicAgentManager, "getDefinition" | "getAgent">;
  porteiro: Porteiro;
  now(): Date;
  chatPrivado(telefone: string): string;
  areaDoAgente(def: MaximaAgentDefinition): string | null;
  modoAutomatico(organizationId: string, rotina: ModoEnvioRotina | null): Promise<RotinasModo>;
  /** Escrita que a trava segurou vira pedido de liberação; volta o texto que a rotina pode mandar. */
  reterEscritas(contexto: RequestContextData, def: MaximaAgentDefinition, texto: string, toolLog: ToolExecutionRecord[]): Promise<string>;
  /** Tempo depois do qual nenhum envio começa, quando quem chama não informa o próprio. */
  limiteEnvioMs?: number;
}

interface DestinoDaRotina {
  destino: PedidoDeEnvio["destino"];
  /** Só para a prévia: quem envia resolve o endereço de novo pelo cadastro. */
  sessionId: string;
  chatId: string;
  titulo: string;
}

const MOTIVOS: Readonly<Record<string, string>> = {
  sensivel_em_grupo: "o texto tem dado sensível (senha, documento, conta, e-mail ou telefone) e não pode ir a grupo",
  destino_invalido: "o destino não pode receber pelo número de WhatsApp desta Organização",
  destino_inativo: "o destino está pausado ou desativado",
  destino_mudou: "o destino mudou durante a execução",
  sem_permissao: "a pessoa não tem o Nível de Permissão que este agente exige",
  pessoa_pediu_parar: "a pessoa pediu para não receber mensagens",
  pessoa_pausou: "a pessoa pausou as mensagens",
  freio_anti_defeito: "a rotina já mandou mensagens demais para este destino na última hora",
  conteudo_invalido: `o texto está vazio ou passa de ${LIMITE_TEXTO_CANAL} letras`,
  expirado: "o prazo da mensagem acabou",
  sem_prazo: "o prazo da mensagem acabou",
  envio_desligado: "o envio automático foi desligado",
  fuso_invalido: "o fuso horário da Organização está errado no cadastro",
  operador_nao_identificado: "falta um operador identificado",
};
/** Motivo do porteiro em palavras. */
export const motivoDoPorteiro = (motivo: string): string => MOTIVOS[motivo] ?? motivo;

const NENHUMA: ContagensExecucao = { enviadas: 0, falhas: 0, incertas: 0, adiadas: 0, excecoes: 0 };

/** O que dizer a quem executou quando a mensagem não saiu agora. `falha`: a execução conta como erro. */
export function explicarResultado(r: Exclude<ResultadoDoPorteiro, { tipo: "enviado" }>, agora: Date, fuso: string): { texto: string; falha: boolean } {
  switch (r.tipo) {
    case "adiado":
      return { texto: `A mensagem está guardada e sai ${formatarPrazo(r.ate, agora, fuso)}.`, falha: false };
    case "registrado":
      return { texto: "A Organização está só medindo os envios. Nada saiu.", falha: false };
    case "duplicado":
      return { texto: "Esta mensagem já tinha sido tratada. Nada saiu de novo.", falha: false };
    case "bloqueado":
    case "cancelado":
      return { texto: `Nada foi enviado: ${motivoDoPorteiro(r.motivo)}.`, falha: true };
    case "incerto":
      return { texto: "O WhatsApp não confirmou o envio. A mensagem pode ter saído, por isso não se repete.", falha: true };
    case "falhou":
      return { texto: `O WhatsApp não aceitou a mensagem. Nada foi enviado: ${mascararTexto(r.erro)}`, falha: true };
  }
}

export function criarExecutorDeRotinas(deps: DepsDoExecutorDeRotinas) {
  const { store, agentManager, porteiro, now, chatPrivado, areaDoAgente, modoAutomatico } = deps;

  async function runScheduledJob(job: CronJobContext): Promise<CronJobOutput> {
    const { agendamento } = job;
    if (job.origem === "automatica") {
      // Defesa em profundidade: o agendador já conferiu; o runtime confere de novo.
      const permitido = await modoAutomatico(agendamento.organizationId, agendamento.modoEnvio);
      if (permitido === "desligado" || (job.modo === "real" && permitido !== "real")) {
        throw new Error(`Envio automático barrado pela trava geral das rotinas (modo ${permitido}).`);
      }
    }
    const comecou = Date.now();
    const tempoRestanteMs = job.tempoRestanteMs ?? (() => (deps.limiteEnvioMs === undefined ? Infinity : deps.limiteEnvioMs - (Date.now() - comecou)));
    return ehRotinaCobranca(agendamento.payload) ? cobrarPlanos(job, tempoRestanteMs) : rodarAgente(job, tempoRestanteMs);
  }

  /** "Executar agora" sai em nome de quem clicou. Sem operador identificado, nada roda. */
  function operadorDoJob({ origem, modo, credencial }: CronJobContext): CronJobContext["credencial"] {
    if (origem !== "manual" || modo !== "real") return undefined;
    if (!credencial) throw new GovernanceError("NAO_AUTORIZADO", "Executar a rotina exige um operador identificado. Nada foi enviado.");
    return credencial;
  }
  const origemDoClique = (agendamentoId: string) => `admin:executar:${agendamentoId}`;

  async function mostrar(job: CronJobContext, m: Parameters<NonNullable<CronJobContext["aoSimular"]>>[0]): Promise<void> {
    // Vale também na prévia: rotina de uma Organização só fala por número que a atende.
    if (!(await store.sessaoAtendeOrganizacao(job.agendamento.organizationId, m.sessionId))) throw new SessaoNaoAtendeError();
    job.aoSimular?.(m);
  }

  /** Cobrança ativa do Plano de Ação: rotina determinística (sem LLM). */
  async function cobrarPlanos(job: CronJobContext, tempoRestanteMs: () => number): Promise<CronJobOutput> {
    const { id, organizationId, agentId, timezone, payload } = job.agendamento;
    const simular = job.modo !== "real";
    const credencial = operadorDoJob(job);
    const haTempo = () => tempoRestanteMs() > 0;
    let parou: string | undefined;
    const resultado = await executarCobrancaPlanos(
      { store, porteiro, haTempo, chatPrivado, mostrar: (m) => mostrar(job, m), autorizar: async () => haTempo() && (await job.autorizarEnvio?.()) === true },
      {
        organizationId,
        correlationId: job.requestContext.correlationId,
        userId: job.requestContext.userId,
        agentId,
        agora: now(),
        timezone,
        simular,
        ...(credencial ? { credencial, origem: origemDoClique(id) } : { origem: `cobranca:${id}` }),
        ...(job.origem === "automatica" || simular ? { maxPessoas: MAX_PESSOAS_POR_EXECUCAO } : {}),
        ...(typeof payload.sessionId === "string" ? { sessionId: payload.sessionId } : {}),
      },
    ).catch((erro: unknown) => {
      // Parou no meio: o que já saiu precisa aparecer.
      if (!(erro instanceof EnvioNaoAutorizadoError) || !erro.parcial) throw erro;
      parou = erro.message;
      return erro.parcial;
    });
    if (parou === undefined && resultado.mensagens === 0 && resultado.falhas.length > 0) {
      const { erro, incerta } = resultado.falhas.find((f) => f.incerta) ?? resultado.falhas[0]!;
      parou = incerta
        ? `O WhatsApp não confirmou a cobrança. Ela pode ter chegado e não se repete hoje: ${erro}`
        : `Nenhuma cobrança saiu: ${erro}`;
    }
    return {
      text: resumoCobranca(resultado),
      mensagens: { total: resultado.mensagens, caracteres: resultado.caracteres },
      contagens: {
        enviadas: resultado.mensagens,
        ...resultado.semEntrega,
        adiadas: resultado.adiadas + resultado.aguardando,
        excecoes: resultado.semDestino.length,
      },
      ...(parou !== undefined ? { erro: parou } : {}),
    };
  }

  async function rodarAgente(job: CronJobContext, tempoRestanteMs: () => number): Promise<CronJobOutput> {
    const { agendamento, requestContext } = job;
    const { agentId, organizationId: orgId, payload, areaLiberada } = agendamento;
    const simulacao = job.modo !== "real";
    // Só agentes da equipe da Organização (ADR-0012): fora do catálogo, a rotina falha com motivo claro.
    const def = await agentManager.getDefinition(orgId, agentId);
    if (!def) {
      throw new GovernanceError(
        "NAO_ENCONTRADO",
        `O agente '${agentId}' não existe (ou está oculto) na equipe desta Organização: a rotina não foi executada.`,
      );
    }
    // A área pode mudar entre a reserva e aqui: só segue para a área que foi revisada ou reservada.
    const areaConferida = job.origem === "automatica" ? areaLiberada : (job.area ?? null);
    if (destinoDependeDaArea(payload) && areaConferida !== null && (areaDoAgente(def) ?? "") !== areaConferida) {
      throw new GovernanceError(
        "CONFLITO",
        job.origem === "automatica"
          ? "A área do agente mudou depois da liberação. Nada foi enviado: revise e libere a rotina de novo."
          : "A área do agente mudou durante a execução. Nada foi enviado: confira o destino da rotina e execute de novo.",
      );
    }
    // Destino antes de rodar o agente: sem destino, a rotina falha com o motivo (ADR-0015).
    const destino = await destinoDaRotina(job, def);
    if ("erro" in destino) {
      throw new GovernanceError("NAO_ENCONTRADO", `${destino.erro} A rotina não foi executada.`);
    }
    operadorDoJob(job);

    const texto = await escrever(job, def, tempoRestanteMs());
    if (!texto) return { text: texto, mensagens: { total: 0, caracteres: 0 }, contagens: NENHUMA };
    const saiu = { text: texto, mensagens: { total: 1, caracteres: texto.length } };
    const { correlationId } = requestContext;
    if (simulacao) {
      await mostrar(job, { sessionId: destino.sessionId, chatId: destino.chatId, text: texto, correlationId, titulo: destino.titulo });
      const barrado = destino.destino.tipo === "grupo" && temDadoSensivel(texto);
      return { ...saiu, ...(barrado ? { avisos: [`No envio de verdade nada sairia: ${motivoDoPorteiro("sensivel_em_grupo")}.`] } : {}) };
    }
    const resultado = await enviar(job, def, destino.destino, texto, tempoRestanteMs);
    if (resultado.tipo === "enviado") return { ...saiu, contagens: { ...NENHUMA, enviadas: 1 } };
    const org = await store.getOrganizacao(orgId);
    const { texto: explicacao, falha } = explicarResultado(resultado, now(), fusoDaOrganizacao(org?.parametrosMetodologia));
    const contagens = {
      ...NENHUMA,
      ...(resultado.tipo === "incerto" ? { incertas: 1 } : falha ? { falhas: 1 } : resultado.tipo === "adiado" ? { adiadas: 1 } : {}),
    };
    return { text: falha ? "" : explicacao, mensagens: { total: 0, caracteres: 0 }, contagens, ...(falha ? { erro: explicacao } : {}) };
  }

  async function escrever({ agendamento, requestContext, modo }: CronJobContext, def: MaximaAgentDefinition, tempoMs: number): Promise<string> {
    const prompt =
      typeof agendamento.payload?.prompt === "string"
        ? agendamento.payload.prompt
        : `Execute a rotina agendada${agendamento.sopId ? ` do POP ${agendamento.sopId}` : ""} para a Organização.`;
    const routing: RoutingDecision = {
      directorId: def.tier === 2 ? def.parentDirectorId : def.tier === 1 ? def.id : null,
      specialistId: def.tier === 2 ? def.id : null,
      architect: false,
      score: 0,
      motivo: `Agendamento ${agendamento.id}.`,
    };
    const runState = createRunState(requestContext.correlationId, routing);
    const agent = await agentManager.getAgent(agendamento.organizationId, agendamento.agentId);
    const prazo = Number.isFinite(tempoMs) ? AbortSignal.timeout(Math.max(1, Math.round(tempoMs))) : null;
    const out = await runAgent(agent, prompt, {
      ctx: requestContext,
      runState,
      useMemory: false,
      semRastroNemEscrita: modo !== "real",
      ...(prazo ? { abortSignal: prazo } : {}),
    });
    // Interrompido, o agente pode devolver um pedaço de texto: nada disso sai.
    if (prazo?.aborted) throw new Error("O agente não terminou a tempo. Nada foi enviado.");
    const { text } = enforceAntiHallucination(out.tripwire ? out.tripwire.reason : out.text, runState.toolLog);
    return modo === "real" ? deps.reterEscritas(requestContext, def, text, runState.toolLog) : text;
  }

  async function enviar(
    job: CronJobContext,
    def: MaximaAgentDefinition,
    destino: PedidoDeEnvio["destino"],
    texto: string,
    tempoRestanteMs: () => number,
  ): Promise<ResultadoDoPorteiro> {
    const { id, organizationId, agentId, versaoLiberada } = job.agendamento;
    const credencial = operadorDoJob(job);
    let veto: EnvioNaoAutorizadoError | null = null;
    const autorizar = async () => {
      if (tempoRestanteMs() <= 0) veto = new EnvioNaoAutorizadoError("O tempo da execução acabou antes do envio.");
      else if (!(await job.autorizarEnvio?.())) veto = new EnvioNaoAutorizadoError();
      return veto === null;
    };
    const pedido = {
      organizationId,
      destino,
      conteudo: { texto },
      referencia: { agendamentoId: id, versao: versaoLiberada, agentId },
      sensivel: temDadoSensivel(texto),
      nivelMinimo: def.minNivelPermissao,
      // `firedAt` é a ocorrência prevista; no clique, a hora da execução reservada.
      chaveIdempotencia: `rotina:${id}:${job.origem}:${job.firedAt.toISOString()}`,
      correlationId: job.requestContext.correlationId,
    };
    const resultado = credencial
      ? await porteiro.enviarComoOperador(credencial, { ...pedido, classe: "operador_manual", origem: origemDoClique(id) }, { autorizar })
      : await porteiro.enviar({ ...pedido, classe: "rotina", origem: origemDaRotina(id) }, { autorizar });
    if (veto) throw veto;
    return resultado;
  }

  /**
   * Para onde vai a mensagem da rotina (ADR-0015): `payload.destino` (grupo da área, que é o padrão, um grupo ou o
   * privado de uma pessoa) ou o formato antigo `{ sessionId, chatId }`, sempre levado ao cadastro.
   */
  async function destinoDaRotina(job: CronJobContext, def: MaximaAgentDefinition): Promise<DestinoDaRotina | { erro: string }> {
    const orgId = job.agendamento.organizationId;
    const payload = job.agendamento.payload ?? {};
    const doGrupo = async (g: GrupoWhatsappRecord): Promise<DestinoDaRotina | { erro: string }> =>
      (await store.sessaoAtendeOrganizacao(orgId, g.sessionId))
        ? { destino: { tipo: "grupo", grupoId: g.id }, sessionId: g.sessionId, chatId: g.wahaGroupId, titulo: g.nome }
        : { erro: recusaDoNumeroDoGrupo(g.nome) };
    const daPessoa = async (usuarioId: string): Promise<DestinoDaRotina | { erro: string }> => {
      const usuario = await store.getUsuario(orgId, usuarioId);
      if (!usuario || !usuario.ativo) return { erro: "A pessoa escolhida como destino não existe ou está desativada nesta Organização." };
      if (!usuario.telefoneWhatsapp) return { erro: `${usuario.nome} não tem WhatsApp cadastrado.` };
      const numero = await numeroDaMaxima(store);
      if (!numero) return { erro: "O Número da Máxima não está configurado." };
      return { destino: { tipo: "pessoa", usuarioId }, sessionId: numero.sessionName, chatId: chatPrivado(usuario.telefoneWhatsapp), titulo: usuario.nome };
    };

    const grupos = job.grupos ?? (await store.listGruposWhatsapp(orgId));
    const endereco = enderecoEscrito(payload);
    if (endereco) {
      const dono = await destinoDoEndereco(store, orgId, endereco, grupos);
      if ("erro" in dono) return dono;
      return "grupo" in dono ? doGrupo(dono.grupo) : daPessoa(dono.pessoa.id);
    }
    const destino = lerDestinoRotina(payload);
    if (!destino) return { erro: "O destino da rotina é inválido: escolha o grupo da área, um grupo ou o privado de uma pessoa." };
    if (destino.tipo === "privado") return daPessoa(destino.usuarioId);
    if (destino.tipo === "grupo") {
      const grupo = grupos.find((g) => g.id === destino.grupoId && g.ativo && g.configuradoEm !== null);
      return grupo ? doGrupo(grupo) : { erro: "O grupo escolhido como destino não existe, está pausado ou não foi configurado." };
    }
    const area = areaDoAgente(def);
    const grupo = grupoDaArea(grupos, area);
    if (grupo) return doGrupo(grupo);
    const areaNome = area ? ((await agentManager.getDefinition(orgId, area).catch(() => undefined))?.nome ?? area) : null;
    return {
      erro: areaNome
        ? `Nenhum Grupo de Área atende a área ${areaNome} nesta Organização: configure um grupo para a área ou escolha outro destino na rotina.`
        : "Nenhum grupo desta Organização atende todas as áreas: configure um grupo Geral ou escolha outro destino na rotina.",
    };
  }

  return { runScheduledJob };
}
