/**
 * Rotinas no Admin (ADR-0024): cadastro, liberação com a versão revisada, prévia, simulação e
 * "Executar agora". Toda escrita é O4 (ADR-0023).
 */
import { randomUUID } from "node:crypto";
import { GovernanceError, versaoDaRotina, type AgendamentoOrgRecord, type OrganizacaoRecord } from "@maxima/governance-db";
import {
  AlterarModoEnvioRequestSchema,
  CreateAgendamentoRequestSchema,
  ehChatDeGrupo,
  ExecutarAgendamentoRequestSchema,
  mascararContato,
  mascararTexto,
  UpdateAgendamentoRequestSchema,
  type AgendamentoResponse,
  type ExecutarAgendamentoResponse,
  type PreviaAgendamentoResponse,
  type SimularAgendamentoResponse,
} from "@maxima/shared-types";
import type { Context, Hono } from "hono";
import { fusoDaOrganizacao } from "../metodologia/plano-acao.js";
import { credencialDoOperador } from "../porteiro/credencial.js";
import type { MaximaRuntime } from "../runtime.js";
import { CronParseError, erroSeguro, parseCron, terminouBem, type CronJobOutput, type MensagemDaRotina } from "../scheduler/cron-dispatcher.js";
import { horarioForaDaFaixaLiberavel, ocorrenciaDoClique, planejarRotina } from "../scheduler/ocorrencias.js";
import { ultimasOcorrencias } from "../scheduler/ultima-ocorrencia.js";
import type { BodyReader } from "./product-routes.js";
import { requireLeitura, requireNivel } from "./require-nivel.js";

const RECUSA_DO_CLIQUE: Record<string, string> = {
  em_execucao: "Esta rotina, ou outra cobrança desta Organização, já está em execução. Espere terminar antes de executar de novo.",
  ja_executada: "Esta rotina acabou de ser executada. Confira o resultado antes de executar de novo.",
  desatualizada: "A rotina ou o destino dela mudou depois que você abriu a tela. Confira de novo antes de executar.",
  destino_invalido: "O destino ou o número de WhatsApp desta rotina não atende esta Organização. Confira o destino da rotina e o número do grupo.",
};

export function registerRotinasRoutes(
  admin: Hono,
  runtime: MaximaRuntime,
  body: BodyReader,
  { now, requireOrg }: { now: () => Date; requireOrg: (orgId: string) => Promise<OrganizacaoRecord> },
): void {
  const { store } = runtime;
  const manager = runtime.agentManager;

  async function assertAgenteNoCatalogo(orgId: string, agentId: string): Promise<void> {
    const catalog = await manager.getCatalog(orgId);
    if (!catalog.byId.has(agentId)) {
      throw new GovernanceError("ENTRADA_INVALIDA", `O agente '${agentId}' não existe no catálogo efetivo desta Organização.`);
    }
  }
  function assertCron(expr: string): void {
    try {
      parseCron(expr);
    } catch (error) {
      if (error instanceof CronParseError) throw new GovernanceError("ENTRADA_INVALIDA", `Expressão cron inválida: ${error.message}`);
      throw error;
    }
  }
  function assertTimezone(tz: string): void {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
    } catch {
      throw new GovernanceError("ENTRADA_INVALIDA", `Fuso horário inválido: '${tz}'.`);
    }
  }
  const exigirNivel4 = (acao: string) => requireNivel(4, { store, manager }, { acao, organizationId: (c) => c.req.param("orgId")! });
  const autorDaMudanca = (c: Context) => {
    const operador = c.get("operadorResolvido");
    return operador?.tipo === "equipe" ? operador.ref.userId : null;
  };
  async function rotinaDaRota(c: Context): Promise<AgendamentoOrgRecord> {
    const ag = await store.getAgendamento(c.req.param("orgId")!, c.req.param("agendamentoId")!);
    if (!ag) throw new GovernanceError("NAO_ENCONTRADO", "Rotina (agendamento) não encontrada nesta Organização.");
    return ag;
  }

  /** Tela aberta antes de o servidor ser atualizado não manda a versão: a saída é recarregar. */
  async function versaoDaTela(c: Context): Promise<string> {
    const lido = ExecutarAgendamentoRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (lido.success) return lido.data.versao;
    throw new GovernanceError("ENTRADA_INVALIDA", "Esta tela está desatualizada. Recarregue a página e execute de novo. Nada foi enviado.");
  }

  /** Respostas com a versão de cada rotina, a partir de uma única leitura de grupos e pessoas. */
  async function responder(orgId: string, rotinas: readonly AgendamentoOrgRecord[]): Promise<AgendamentoResponse[]> {
    if (rotinas.length === 0) return [];
    const [grupos, usuarios, ocorrencias] = await Promise.all([store.listGruposWhatsapp(orgId), store.listUsuarios(orgId), ultimasOcorrencias(store, orgId)]);
    const areas = new Map<string, string>();
    for (const { agentId } of rotinas) if (!areas.has(agentId)) areas.set(agentId, await runtime.areaParaRotina(orgId, agentId));
    /** Recusada ou bloqueada pelo sistema, a rotina fica bloqueada: liberada de novo, o aviso já foi tratado. */
    const ocorrenciaDe = ({ id, modoEnvio }: AgendamentoOrgRecord) => {
      const ultima = ocorrencias.get(id);
      const tratada = modoEnvio !== "bloqueada" && (ultima?.situacao === "bloqueada" || ultima?.situacao === "nao_executada");
      return ultima && !tratada ? { ultimaOcorrencia: ultima } : {};
    };
    return rotinas.map((a) => ({
      id: a.id,
      organizationId: a.organizationId,
      agentId: a.agentId,
      sopId: a.sopId,
      cronExpr: a.cronExpr,
      timezone: a.timezone,
      payload: a.payload ?? {},
      ativo: a.ativo,
      modoEnvio: a.modoEnvio,
      ultimaExecucaoEm: a.ultimaExecucaoEm,
      versao: versaoDaRotina(a, { grupos, usuarios }, areas.get(a.agentId)!),
      ...ocorrenciaDe(a),
    }));
  }
  const responderUma = async (rotina: AgendamentoOrgRecord) => (await responder(rotina.organizationId, [rotina]))[0]!;

  /** Roda a rotina sem enviar: prévia e simulação são o mesmo caminho, só muda o que se mostra. */
  async function ensaiar(rotina: AgendamentoOrgRecord, prefixo: "previa" | "simulacao") {
    const orgId = rotina.organizationId;
    const { versao } = await responderUma(rotina);
    const inicio = now();
    const ctx = await runtime.cron.buildCronContext(rotina, inicio);
    if (!ctx) throw new GovernanceError("NAO_ENCONTRADO", "Organização da rotina não encontrada.");
    const correlationId = `cron-${prefixo}:${rotina.id}:${randomUUID()}`;
    const mensagens: MensagemDaRotina[] = [];
    let resumo = "";
    let adiadas = 0;
    let avisos: string[] = [];
    let erro: string | undefined;
    const comecou = Date.now();
    try {
      const saida = await runtime.runScheduledJob({
        agendamento: rotina,
        requestContext: { ...ctx, correlationId },
        firedAt: inicio,
        origem: "manual",
        modo: "simulacao",
        aoSimular: (m) => mensagens.push(m),
      });
      resumo = saida.text;
      adiadas = saida.contagens?.adiadas ?? 0;
      avisos = saida.avisos ?? [];
    } catch (error) {
      erro = erroSeguro(error);
    }
    const caracteres = mensagens.reduce((total, m) => total + m.text.length, 0);
    // Só contagens: nem o texto nem o contato entram na auditoria.
    await store.appendAuditLog(orgId, {
      correlationId,
      agentId: rotina.agentId,
      sopId: rotina.sopId,
      eventType: prefixo === "previa" ? "rotina.previa" : "rotina.simulada",
      payload: {
        agendamentoId: rotina.id,
        origem: "manual",
        ok: erro === undefined,
        mensagens: mensagens.length,
        caracteres,
        duracaoMs: Math.max(0, Date.now() - comecou),
        versao,
        ...(erro !== undefined ? { erro } : {}),
      },
    });
    return { versao, correlationId, mensagens, caracteres, resumo, adiadas, avisos, erro };
  }

  admin.get("/organizacoes/:orgId/agendamentos", requireLeitura({ store, manager }, "Listar rotinas"), async (c) => {
    const orgId = c.req.param("orgId");
    return c.json({ agendamentos: await responder(orgId, await store.listAgendamentos(orgId)) });
  });
  admin.post("/organizacoes/:orgId/agendamentos", exigirNivel4("Criar rotina"), async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, CreateAgendamentoRequestSchema);
    await requireOrg(orgId);
    assertCron(input.cronExpr);
    assertTimezone(input.timezone);
    await assertAgenteNoCatalogo(orgId, input.agentId);
    const ag = await store.createAgendamento(orgId, input);
    // O CronDispatcher relê os agendamentos a cada tick: basta a Organização estar registrada.
    runtime.registerOrganization(orgId);
    return c.json(await responderUma(ag), 201);
  });
  admin.put("/organizacoes/:orgId/agendamentos/:agendamentoId", exigirNivel4("Editar rotina"), async (c) => {
    const orgId = c.req.param("orgId");
    const input = await body(c, UpdateAgendamentoRequestSchema);
    if (input.cronExpr) assertCron(input.cronExpr);
    if (input.timezone) assertTimezone(input.timezone);
    if (input.agentId) await assertAgenteNoCatalogo(orgId, input.agentId);
    const ag = await store.updateAgendamento(orgId, c.req.param("agendamentoId"), input, autorDaMudanca(c));
    runtime.registerOrganization(orgId);
    return c.json(await responderUma(ag));
  });
  admin.put(
    "/organizacoes/:orgId/agendamentos/:agendamentoId/modo-envio",
    exigirNivel4("Mudar modo de envio da rotina"),
    async (c) => {
      const orgId = c.req.param("orgId");
      const { modoEnvio, versao } = await body(c, AlterarModoEnvioRequestSchema);
      const rotina = await rotinaDaRota(c);
      if (modoEnvio !== "bloqueada") {
        const org = await requireOrg(orgId);
        if (horarioForaDaFaixaLiberavel(rotina.cronExpr, rotina.timezone, fusoDaOrganizacao(org.parametrosMetodologia), now())) {
          throw new GovernanceError("ENTRADA_INVALIDA", "Só dá para liberar rotina com horário entre 7h00 e 18h15 no fuso da Organização e a partir de 6h15 no horário de Brasília.");
        }
      }
      const ag = await store.alterarModoEnvioAgendamento(orgId, rotina.id, modoEnvio, autorDaMudanca(c), {
        ...(versao !== undefined ? { versao } : {}),
        area: await runtime.areaParaRotina(orgId, rotina.agentId),
      });
      return c.json(await responderUma(ag));
    },
  );
  admin.delete("/organizacoes/:orgId/agendamentos/:agendamentoId", exigirNivel4("Apagar rotina"), async (c) => {
    await store.deleteAgendamento(c.req.param("orgId"), c.req.param("agendamentoId"));
    return c.json({ ok: true });
  });

  admin.post("/organizacoes/:orgId/agendamentos/:agendamentoId/previa", exigirNivel4("Ver prévia da rotina"), async (c) => {
    const previa = await ensaiar(await rotinaDaRota(c), "previa");
    const resposta: PreviaAgendamentoResponse = {
      ok: previa.erro === undefined,
      versao: previa.versao,
      correlationId: previa.correlationId,
      mensagens: previa.mensagens.map((m) => ({
        para: mascararContato(m.chatId),
        titulo: m.titulo ? mascararTexto(m.titulo) : null,
        canal: ehChatDeGrupo(m.chatId) ? "grupo" : "privado",
        texto: mascararTexto(m.text),
      })),
      adiadas: previa.adiadas,
      ...(previa.avisos.length > 0 ? { avisos: previa.avisos.map(mascararTexto) } : {}),
      resumo: previa.mensagens.length === 0 && previa.resumo ? mascararTexto(previa.resumo) : null,
      ...(previa.erro !== undefined ? { erro: previa.erro } : {}),
    };
    c.header("cache-control", "no-store");
    return c.json(resposta);
  });
  admin.post("/organizacoes/:orgId/agendamentos/:agendamentoId/simular", exigirNivel4("Simular rotina"), async (c) => {
    const { versao, correlationId, mensagens, caracteres, erro } = await ensaiar(await rotinaDaRota(c), "simulacao");
    const resposta: SimularAgendamentoResponse = {
      ok: erro === undefined,
      versao,
      correlationId,
      mensagens: mensagens.length,
      caracteres,
      ...(erro !== undefined ? { erro } : {}),
    };
    c.header("cache-control", "no-store");
    return c.json(resposta);
  });

  admin.post("/organizacoes/:orgId/agendamentos/:agendamentoId/executar", exigirNivel4("Executar rotina"), async (c) => {
    const pedidoEm = now();
    const orgId = c.req.param("orgId");
    const credencial = credencialDoOperador(c);
    const ag = await rotinaDaRota(c);
    const versao = await versaoDaTela(c);
    const ctx = await runtime.cron.buildCronContext(ag, pedidoEm);
    if (!ctx) throw new GovernanceError("NAO_ENCONTRADO", "Organização da rotina não encontrada.");
    const correlationId = ctx.correlationId.replace(/^cron:/, "cron-manual:");
    const executadoEm = now();
    // O clique avança a rotina: o que se perdeu antes dele precisa ficar explicado primeiro.
    const org = await requireOrg(orgId);
    const { perdidas } = planejarRotina(ag, executadoEm, fusoDaOrganizacao(org.parametrosMetodologia));
    if (perdidas) await store.registrarOcorrenciasPerdidas(orgId, ag.id, perdidas);
    // A mesma reserva do agendador: um clique e um disparo automático nunca saem juntos.
    const area = await runtime.areaParaRotina(orgId, ag.agentId);
    const reserva = await store.reservarExecucaoRotina(orgId, ag.id, {
      origem: "manual",
      modo: "real",
      previstaEm: ocorrenciaDoClique(ag, pedidoEm),
      correlationId,
      agora: executadoEm,
      pedidoEm,
      versao,
      area,
    });
    if (!reserva.ok) {
      if (reserva.motivo === "inexistente") throw new GovernanceError("NAO_ENCONTRADO", "Rotina (agendamento) não encontrada nesta Organização.");
      await store.appendAuditLog(orgId, {
        correlationId,
        agentId: ag.agentId,
        sopId: ag.sopId,
        eventType: "agendamento.execucao_manual_recusada",
        payload: { agendamentoId: ag.id, motivo: reserva.motivo },
      });
      throw new GovernanceError("CONFLITO", RECUSA_DO_CLIQUE[reserva.motivo] ?? "A rotina não pode ser executada agora.");
    }
    const { rotina, execucao, grupos } = reserva;
    const comecou = Date.now();
    let saida: CronJobOutput | null = null;
    let envios = 0;
    let erro: string | undefined;
    try {
      const atual = (await runtime.cron.buildCronContext(rotina, pedidoEm)) ?? ctx;
      saida = await runtime.runScheduledJob({
        agendamento: rotina,
        requestContext: { ...atual, correlationId },
        firedAt: executadoEm,
        origem: "manual",
        modo: "real",
        credencial,
        area,
        grupos,
        autorizarEnvio: async () => {
          const pode = await store.autorizarEnvioRotina(orgId, execucao.id, now());
          if (pode) envios += 1;
          return pode;
        },
      });
      if (saida.erro !== undefined) erro = erroSeguro(saida.erro);
    } catch (error) {
      erro = erroSeguro(error);
    }
    const ok = terminouBem({ ...saida, ...(erro !== undefined ? { erro } : {}) });
    const contagens = saida?.contagens;
    const latencyMs = Math.max(0, Date.now() - comecou);
    const emDia = await store.finalizarExecucaoRotina(orgId, execucao.id, ok ? "concluida" : "falhou", now());
    await store.appendAuditLog(orgId, {
      correlationId,
      agentId: rotina.agentId,
      sopId: rotina.sopId,
      eventType: "agendamento.execucao_manual",
      payload: {
        agendamentoId: ag.id,
        execucaoId: execucao.id,
        ok,
        latencyMs,
        // Parou no meio: quantos envios já tinham sido autorizados.
        ...(saida ? { mensagens: saida.mensagens?.total ?? 0, ...contagens } : { envios }),
        ...(erro !== undefined ? { erro } : {}),
        ...(emDia ? {} : { reservaVencida: true }),
      },
    });
    const resposta: ExecutarAgendamentoResponse = {
      ok,
      ...(contagens ? { contagens } : {}),
      agendamento: await responderUma((await store.getAgendamento(orgId, ag.id)) ?? rotina),
      correlationId,
      texto: saida?.text ?? "",
      latencyMs,
      executadoEm: executadoEm.toISOString(),
      ...(erro !== undefined ? { erro } : {}),
    };
    return c.json(resposta);
  });
}
