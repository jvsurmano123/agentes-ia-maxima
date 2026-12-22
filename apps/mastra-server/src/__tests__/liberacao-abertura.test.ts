/** Toda trava vira Pedido de Liberação, um por ação, e o run crítico termina esperando a pessoa. */
import type { Agent } from "@mastra/core/agent";
import type { AberturaPedido } from "@maxima/governance-db";
import type { PlaygroundRunEvent } from "@maxima/shared-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRunState, registerWorkflowEmitter, type ToolExecutionRecord } from "../context.js";
import { RECEBEDOR_SEM_NOME } from "@maxima/tool-registry";
import { abrirPedidosDasFerramentas, PAGAMENTO_SEM_NOME } from "../liberacao/abrir.js";
import { montarResponsaveis, responsaveisDosAbertos } from "../liberacao/responsaveis.js";
import { createThreeLayerAuditWorkflow, RESPOSTA_RETIDA, type CriticalWorkflowInput, type CriticalWorkflowOutput } from "../workflows/three-layer-audit.js";
import { AGENTE, contrato, LANCAR, PAGAR, ref, TITULO, type Cenario } from "./execucao-harness.js";

const DIVERGENTE = { auditoria: { divergente: true, divergencias: ["o total não bateu"], parecer: "Números diferentes." } };

describe("quem decide", () => {
  const p = (usuarioId: string, organizationId = "fazenda") => ({ organizationId, usuarioId });
  const responsaveis = {
    dono: [p("dono")],
    segunda_pessoa: [p("segunda")],
    gerente: [p("gerente")],
    equipe_maxima: [p("equipe", "maxima")],
    gestor_maxima: [p("gestor", "maxima")],
  };
  type Trava = Parameters<typeof montarResponsaveis>[0];
  const trava = (campos: Partial<Trava>): Trava => ({ motivo: "acao_irreversivel_hitl", acaoIrreversivel: null, ferramenta: PAGAR, payload: { valor: 100 }, campoValor: "valor", auditorDivergiu: false, ...campos });
  const quem = (campos: Partial<Trava>, config: Partial<typeof responsaveis> = responsaveis, reserva = { nivel4: [p("n4")], nivel3: [p("n3")] }) =>
    montarResponsaveis(trava(campos), { responsaveis: config, limiteCentavos: 5_000_000 }, reserva).map((r) => `${r.fase}:${r.usuarioId}${r.superior ? "^" : ""}`);

  it.each([
    ["pagamento", { acaoIrreversivel: "pagamento_bancario" }, ["cliente:dono"]],
    ["compra", { acaoIrreversivel: "fechamento_compra" }, ["cliente:dono"]],
    ["boleto", { acaoIrreversivel: "emissao_boleto" }, ["cliente:dono"]],
    ["nota", { acaoIrreversivel: "emissao_fiscal" }, ["cliente:dono"]],
    ["proposta abaixo da margem", { acaoIrreversivel: "envio_proposta_abaixo_margem" }, ["cliente:gerente", "cliente:dono^"]],
    ["piso", { motivo: "violacao_margem_minima", ferramenta: null }, ["cliente:gerente", "cliente:dono^"]],
    ["publicação", { acaoIrreversivel: "publicacao_marketing" }, ["cliente:gerente", "cliente:dono^"]],
    ["agente novo", { motivo: "aprovacao_agente_sandbox", acaoIrreversivel: "ativacao_agente_sandbox" }, ["cliente:equipe", "cliente:gestor^"]],
    ["auditor discordou, sem ação", { motivo: "divergencia_cross_model", ferramenta: null, auditorDivergiu: true }, ["auditor:equipe", "auditor:gestor^"]],
    ["quebra de regra sem ação", { motivo: "violacao_regra_deterministica", ferramenta: null }, ["cliente:dono"]],
    ["B2B", { motivo: "dupla_aprovacao_b2b", acaoIrreversivel: "confirmacao_pedido_b2b" }, ["cliente:dono", "cliente:equipe", "cliente:gestor^"]],
  ] as Array<[string, Partial<Trava>, string[]]>)("%s", (_nome, campos, esperado) => expect(quem(campos)).toEqual(esperado));

  it("auditor discordou de uma ação: primeiro a Máxima, depois o cliente", () =>
    expect(quem({ acaoIrreversivel: "pagamento_bancario", auditorDivergiu: true })).toEqual(["auditor:equipe", "auditor:gestor^", "cliente:dono"]));

  it("caso:F13 acima do limite ou com valor ilegível: entra uma única segunda pessoa", () => {
    for (const payload of [{ valor: 50_000.01 }, {}, { valor: "R$ 50 mil" }, { valor: Number.NaN }]) {
      expect(quem({ acaoIrreversivel: "pagamento_bancario", payload }), JSON.stringify(payload)).toEqual(["cliente:dono", "cliente:segunda"]);
    }
  });

  it("caso:F02 a mesma pessoa em dois papéis entra uma vez", () => {
    expect(quem({ acaoIrreversivel: "publicacao_marketing" }, { gerente: [p("dono")], dono: [p("dono")] })).toEqual(["cliente:dono"]);
    expect(quem({ motivo: "aprovacao_agente_sandbox", acaoIrreversivel: "ativacao_agente_sandbox" }, { equipe_maxima: [p("x")], gestor_maxima: [p("x")] })).toEqual(["cliente:x"]);
  });

  it("sem indicação, decide quem é Nível 4 na Organização; a segunda pessoa sai do Nível 3", () => {
    expect(quem({ acaoIrreversivel: "pagamento_bancario", payload: {} }, {})).toEqual(["cliente:n4", "cliente:n3"]);
    expect(quem({ acaoIrreversivel: "publicacao_marketing" }, { dono: [p("dono")] })).toEqual(["cliente:dono"]);
  });
});

contrato("Abertura do pedido", (obter) => {
  let c: Cenario;
  beforeEach(async () => {
    c = await obter();
  });

  it("um pedido por ação travada, com ferramenta, conteúdo, valor, referência, destino, quem pediu e origem", async () => {
    const segundo = { valor: 80_000, titulo: "TIT-2", favorecido: "Outro Fornecedor" };
    const contexto = c.contexto(c.vaqueiro, { channelType: "whatsapp_group" });
    const abertas = await c.abrir([await c.chamarPeloAgente(PAGAR, TITULO), await c.chamarPeloAgente(PAGAR, segundo)], { contexto });
    expect(abertas).toHaveLength(2);
    expect(abertas[0]).toMatchObject({
      reutilizado: false,
      aptos: [ref(c.dono)],
      pedido: {
        agentId: AGENTE,
        ferramenta: PAGAR,
        payload: TITULO,
        referencia: "TIT-1",
        motivo: "acao_irreversivel_hitl",
        acaoIrreversivel: "pagamento_bancario",
        valor: { situacao: "legivel", centavos: 1_240_000 },
        liberacoesExigidas: 1,
        apresentacao: { acao: "Pagamento", destino: "Fornecedor Exemplo", origem: "ERP da Fazenda" },
        solicitante: ref(c.vaqueiro),
        origem: "grupo",
      },
    });
    expect(abertas[1]!.pedido).toMatchObject({ payload: segundo, referencia: "TIT-2", liberacoesExigidas: 2 });
    expect(abertas[1]!.aptos).toMatchObject([ref(c.dono), ref(c.socio)]);
    expect(c.erp.chamadas).toEqual([]);
  });

  it("sem referência, no mesmo turno: vale só a última escrita, e só ela é avisada", async () => {
    const antes = await c.travar({ valor: 1 }, {}, LANCAR);
    const abertas = await c.abrir([await c.chamarPeloAgente(LANCAR, { valor: 2 }), await c.chamarPeloAgente(LANCAR, { valor: 3 })]);
    expect(abertas).toMatchObject([{ pedido: { payload: { valor: 3 }, status: "aberta" } }]);
    expect(abertas[0]!.substituidos.map((p) => p.payload)).toEqual([{ valor: 2 }, { valor: 1 }]);
    expect((await c.store.liberacao.obterPedido(c.org, antes.id))!.pedido.motivoEncerramento).toBe("conteudo_mudou");
  });

  it("trava sem ação automática vira um pedido só, sem ferramenta", async () => {
    const violacoes = [{ code: "PESO", motivoTela: "violacao_regra_deterministica", detalhe: "peso fora da faixa" }];
    const [a, ...resto] = await c.abrir([], { validacao: { violations: violacoes } });
    expect(resto).toEqual([]);
    expect(a!.pedido).toMatchObject({ ferramenta: null, acaoIrreversivel: null, motivo: "violacao_regra_deterministica", liberacoesExigidas: 1, fase: "cliente" });
    expect(a!.pedido.resumo).toContain("peso fora da faixa");
  });

  it("auditor divergente não some quando a ação é irreversível", async () => {
    const pedido = await c.travar(TITULO, DIVERGENTE);
    expect(pedido).toMatchObject({ motivo: "acao_irreversivel_hitl", acaoIrreversivel: "pagamento_bancario", auditorDivergiu: true, fase: "auditor", parecerAuditor: "Números diferentes." });
    expect(pedido.resumo).toContain("[AUDITOR] o total não bateu");
    expect((await c.liberar(c.dono, pedido)).tipo).not.toBe("liberado");
    const daMaxima = await c.liberar(c.consultor, pedido);
    if (daMaxima.tipo !== "liberado" || !daMaxima.proximo) throw new Error("faltou o pedido do cliente");
    expect(await c.executar(pedido)).toBeNull();
    expect((await c.liberar(c.dono, daMaxima.proximo)).tipo).toBe("liberado");
    expect((await c.executar(daMaxima.proximo))!.execucao.situacao).toBe("concluido");
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("escrita sem ação declarada e com auditor divergente não executa só com a liberação da Máxima", async () => {
    const pedido = await c.travar(TITULO, DIVERGENTE, LANCAR);
    expect(pedido).toMatchObject({ acaoIrreversivel: null, fase: "auditor", ferramenta: LANCAR });
    const daMaxima = await c.liberar(c.consultor, pedido);
    await c.executar(pedido);
    expect(c.erp.chamadas).toEqual([]);
    if (daMaxima.tipo !== "liberado") throw new Error(daMaxima.tipo);
    expect(daMaxima.proximo).toMatchObject({ fase: "cliente", ferramenta: LANCAR, pedidoAnteriorId: pedido.id });
    for (const p of [c.dono, c.socio].slice(0, daMaxima.proximo!.liberacoesExigidas)) await c.liberar(p, daMaxima.proximo!);
    await c.executar(daMaxima.proximo!);
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("chave mudada: os responsáveis de cada pedido aberto são relidos do cadastro, e o teste do Playground segue sem", async () => {
    const pedido = await c.travar();
    const [teste] = await c.abrir([await c.chamarPeloAgente(PAGAR, TITULO)], { teste: { operadorId: c.operador.usuarioId } });
    expect(pedido.responsaveis.map((r) => r.usuarioId)).toEqual([c.dono.usuarioId]);
    const [config, original] = [await c.store.liberacao.lerConfiguracao(c.org), c.store.liberacao.lerConfiguracao];
    c.store.liberacao.lerConfiguracao = async () => ({ ...config, responsaveis: { ...config.responsaveis, dono: [ref(c.socio)] } });
    const relidos = await responsaveisDosAbertos(c.store, c.org);
    c.store.liberacao.lerConfiguracao = original;
    expect([...relidos.keys()]).toEqual([pedido.id]);
    expect(relidos.get(pedido.id)!.map((r) => [r.usuarioId, r.fase])).toEqual([[c.socio.usuarioId, "cliente"]]);
    expect(relidos.has(teste!.pedido.id)).toBe(false);
  });

  it("releitura: valor acima do limite continua pedindo a segunda pessoa", async () => {
    const pedido = await c.travar({ ...TITULO, valor: 60_000 });
    const relidos = await responsaveisDosAbertos(c.store, c.org);
    expect(relidos.get(pedido.id)).toEqual(pedido.responsaveis);
    expect(pedido.responsaveis).toHaveLength(2);
  });

  it("pessoa sem cadastro não vira quem pediu; ação de outra Organização não abre nada", async () => {
    const semCadastro = await c.travar(TITULO, { contexto: c.contexto(c.vaqueiro, { naoCadastrado: true }) });
    expect(semCadastro.solicitante).toBeNull();
    const log = await c.chamarPeloAgente(PAGAR, TITULO);
    await expect(c.abrir([log], { contexto: c.contexto(c.consultor, { targetOrganizationId: null }) })).rejects.toThrow("outra Organização");
  });

  it("Playground: pedido identificado, sem responsável, que não executa nem se mistura com o de verdade", async () => {
    const [a] = await c.abrir([await c.chamarPeloAgente(PAGAR, TITULO)], { teste: { operadorId: c.operador.usuarioId } });
    expect(a).toMatchObject({ aptos: [], pedido: { responsaveis: [], solicitante: null } });
    expect(a!.pedido.resumo).toMatch(/^\[Teste do Playground\] /);
    const [evento] = await c.store.listAuditLogs(c.org, { eventType: "liberacao.teste" });
    expect(evento!.payload).toEqual({ pedidoId: a!.pedido.id, origem: "playground", operadorId: c.operador.usuarioId });
    expect(a!.pedido).toMatchObject({ ferramenta: null, acaoIrreversivel: "pagamento_bancario" });
    expect(a!.pedido.resumo).toContain(`Escrita pendente: ${PAGAR}`);
    const [real] = await c.abrir([await c.chamarPeloAgente(PAGAR, TITULO)]);
    expect(real).toMatchObject({ reutilizado: false, aptos: [ref(c.dono)] });
  });

  it("conversa comum e rotina: só a escrita travada abre pedido", async () => {
    const turno = { contexto: c.contexto(c.vaqueiro, { channelType: "cron" as const }), runId: "turno-1", agentId: AGENTE, executorText: "texto" };
    const leitura: ToolExecutionRecord = { agentId: AGENTE, toolId: "erp_consulta", input: {}, output: { httpStatus: 200 }, organizationId: c.org, at: "2026-12-01T12:00:00Z" };
    expect(await abrirPedidosDasFerramentas(c.store, { ...turno, toolLog: [leitura] })).toEqual([]);
    const abertas = await abrirPedidosDasFerramentas(c.store, { ...turno, toolLog: [leitura, await c.chamarPeloAgente(PAGAR, TITULO)] });
    expect(abertas).toHaveLength(1);
    expect(abertas[0]!.pedido).toMatchObject({ origem: "rotina", solicitante: null, ferramenta: PAGAR });
  });

  it("código e telefone não aparecem na auditoria", async () => {
    const pedido = await c.travar();
    await c.liberar(c.dono, pedido);
    await c.executar(pedido);
    const registros = JSON.stringify(await c.store.listAuditLogs(c.org));
    expect(registros).not.toContain(`"${pedido.codigo}"`);
    for (const p of [c.dono, c.vaqueiro, c.consultor]) expect(registros).not.toContain(p.telefone);
  });

  describe("workflow crítico", () => {
    const APROVADO = '{"veredito":"APROVADO","divergencias":[],"parecer":"ok"}';

    async function rodar(toolLog: ToolExecutionRecord[], auditor: string, campos: Partial<CriticalWorkflowInput> = {}) {
      const falar = (text: string, registros: ToolExecutionRecord[] = []) =>
        ({
          generate: async (_: unknown, o: { requestContext: Parameters<typeof getRunState>[0] }) => {
            getRunState(o.requestContext)!.toolLog.push(...registros);
            return { text, steps: [] };
          },
        }) as unknown as Agent;
      const abertas: AberturaPedido[] = [];
      const wf = createThreeLayerAuditWorkflow({
        store: c.store,
        modelResolver: {} as never,
        canonicalSkills: [],
        getAgent: (id) => (id === "auditor-cross-model" ? falar(auditor) : falar("Resposta que fica retida: saldo 99", toolLog)),
        resolveDefinition: () => undefined,
        describeAgentModel: (id) => (id === "auditor-cross-model" ? { modelId: "google/a", family: "google" } : { modelId: "anthropic/b", family: "anthropic" }),
        aoAbrir: (_c, _o, a) => abertas.push(a),
      });
      const contexto = c.contexto();
      const eventos: PlaygroundRunEvent[] = [];
      const parar = registerWorkflowEmitter(contexto.correlationId, (e) => eventos.push(e));
      const run = await wf.createRun();
      const r = (await run.start({
        inputData: { correlationId: contexto.correlationId, executorAgentId: AGENTE, specialistId: AGENTE, directorId: null, prompt: "pague", contexto, ...campos } as never,
      })) as unknown as { status: string; result: CriticalWorkflowOutput };
      parar();
      return { r, abertas, eventos, runId: run.runId };
    }

    it("abre o pedido e termina em `aguardando`, sem executar, sem mostrar a resposta e sem gravar o código", async () => {
      const { r, abertas, eventos, runId } = await rodar([await c.chamarPeloAgente(PAGAR, TITULO)], APROVADO);
      const { pedido } = abertas[0]!;
      expect(r).toMatchObject({ status: "success", result: { status: "aguardando", resposta: RESPOSTA_RETIDA, telaVermelhaId: pedido.id, pedidoIds: [pedido.id] } });
      expect(r.result.resposta).not.toContain("99");
      expect(pedido).toMatchObject({ workflowRunId: runId, payload: TITULO, auditorDivergiu: false });
      expect(JSON.stringify(r)).not.toContain(`"${pedido.codigo}"`);
      const etapas = eventos.flatMap((e) => (e.type === "stage" ? [`${e.stage}:${e.state}`] : []));
      expect(etapas.at(-1)).toBe("aprovacao_humana:running");
      expect(c.erp.chamadas).toEqual([]);
    });

    it("pagamento sem o nome de quem recebe: nenhum pedido, e a resposta diz por quê", async () => {
      const registro: ToolExecutionRecord = {
        agentId: AGENTE, toolId: "pluggy_iniciar_pagamento", input: { recipientId: "rec-1" }, organizationId: c.org, at: "2026-12-01T12:00:00Z",
        output: { status: "ERRO_FERRAMENTA", code: RECEBEDOR_SEM_NOME },
      };
      const { r, abertas } = await rodar([registro], APROVADO, { requestedAction: "pagamento_bancario" });
      expect(r.result).toMatchObject({ status: "bloqueado_guardrail", resposta: PAGAMENTO_SEM_NOME, pedidoIds: [] });
      expect(abertas).toEqual([]);
    });

    it("auditor discordou de uma ação: um pedido, na fase do auditor", async () => {
      const { abertas } = await rodar([await c.chamarPeloAgente(PAGAR, TITULO)], '{"veredito":"DIVERGENTE","divergencias":["valor"],"parecer":"não bate"}');
      expect(abertas.map((a) => a.pedido)).toMatchObject([{ fase: "auditor", auditorDivergiu: true, acaoIrreversivel: "pagamento_bancario" }]);
    });

    it("nada travado: responde direto, sem pedido", async () => {
      const { r, abertas } = await rodar([], APROVADO);
      expect(r.result).toMatchObject({ status: "aprovado_automatico", telaVermelhaId: null, pedidoIds: [] });
      expect(r.result.resposta).toContain("Resposta que fica retida");
      expect(abertas).toEqual([]);
    });

    it("teste do Playground chega identificado ao pedido", async () => {
      const { abertas } = await rodar([await c.chamarPeloAgente(PAGAR, TITULO)], APROVADO, { teste: { operadorId: null } });
      expect(abertas[0]).toMatchObject({ aptos: [], pedido: { responsaveis: [] } });
    });
  });

  it("a trava aberta antes do pedido continua legível e nunca executa", async () => {
    const antiga = await c.store.abrirTelaVermelha(c.org, { workflowRunId: "run-antiga", agentId: AGENTE, motivo: "violacao_regra_deterministica", resumo: "Trava antiga" });
    await c.store.decidirTelaVermelha(c.org, { telaId: antiga.id, aprovador: { userId: c.dono.usuarioId, organizationId: c.org }, decisao: "aprovada" });
    expect((await c.store.getTelaVermelha(c.org, antiga.id))!.status).toBe("aprovada");
    const ferramentas = vi.fn();
    expect(await c.executor(c.store, { ferramentas }).executar(c.org, antiga.id)).toBeNull();
    expect(ferramentas).not.toHaveBeenCalled();
  });
});

