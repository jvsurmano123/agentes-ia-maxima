/** O que foi liberado executa exatamente uma vez, com o conteúdo do pedido. ERP e trava de verdade, sem rede. */
import { AgentDefinitionSchema } from "@maxima/shared-types";
import type { Pedido } from "@maxima/governance-db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { lerSaida, RESULTADO_AGUARDA_BANCO, type DepsDoExecutor } from "../liberacao/execucao.js";
import { createArchitectSandboxWorkflow, type ArchitectOutput } from "../workflows/architect-sandbox.js";
import { avancar, contrato, HORA, json, MIN, ref, TITULO, type Cenario } from "./execucao-harness.js";

const respostaPendente = () => {
  let responder!: (r: Response) => void;
  const resposta = new Promise<Response>((r) => (responder = r));
  return { resposta, responder };
};

contrato("Execução do pedido liberado", (obter) => {
  let c: Cenario;
  let pedido: Pedido;
  beforeEach(async () => {
    c = await obter();
    pedido = await c.travar();
  });

  it("caso:G01 liberado, executa uma vez com o conteúdo gravado e guarda o protocolo; repetir não faz nada", async () => {
    expect((await c.liberar(c.dono, pedido)).tipo).toBe("liberado");
    const r = await c.executar(pedido);
    expect(r).toMatchObject({ pedido: { id: pedido.id }, execucao: { situacao: "concluido", resultado: "P-123" } });
    expect(c.erp.chamadas).toEqual([{ url: "https://erp.test/api/titulos", corpo: TITULO }]);
    for (let i = 0; i < 3; i++) expect(await c.executar(pedido)).toBeNull();
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("não liberado, negado ou de outra Organização: nada executa", async () => {
    expect(await c.executar(pedido)).toBeNull();
    expect(await c.executor().executar(c.maxima, pedido.id)).toBeNull();
    await c.store.liberacao.negar({ pessoa: ref(c.dono), telefone: c.dono.telefone, codigo: pedido.codigo });
    expect(await c.executar(pedido)).toBeNull();
    expect(await c.executor().executar(c.org, "nao-e-id")).toBeNull();
    expect(c.erp.chamadas).toEqual([]);
  });

  it("caso:G02 caso:G13 duas instâncias juntas, várias vezes: um disparo só", async () => {
    await c.liberar(c.dono, pedido);
    const instancias = [c.executor(c.store), c.executor(c.outraInstancia), c.executor(c.store), c.executor(c.outraInstancia)];
    const saidas = await Promise.all(instancias.map((e) => e.executar(c.org, pedido.id)));
    expect(saidas.filter((s) => s !== null)).toHaveLength(1);
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("caso:G12 a mesma aprovação, depois de usada, não abre a ferramenta nem em outro processo", async () => {
    await c.liberar(c.dono, pedido);
    let guardada: Parameters<DepsDoExecutor["ferramentas"]>[0] | undefined;
    await c.executar(pedido, {
      ferramentas: async (args) => {
        guardada = args;
        return c.resolver(c.store, args.agentId, args.contexto, [args.aprovacao]);
      },
    });
    expect(c.erp.chamadas).toHaveLength(1);
    const { confirmarReserva: _, ...semConferencia } = guardada!.aprovacao;
    for (const aprovacao of [guardada!.aprovacao, semConferencia]) {
      const tools = await c.resolver(c.outraInstancia, guardada!.agentId, guardada!.contexto, [aprovacao]);
      expect(await tools[pedido.ferramenta!]!.execute!(TITULO as never, {} as never)).toMatchObject({ status: "HITL_REQUIRED" });
    }
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("caso:G03 o sistema recusa: `falhou`, sem nova tentativa", async () => {
    c.erp.responder = () => json({ erro: "título já pago" }, 422);
    await c.liberar(c.dono, pedido);
    expect((await c.executar(pedido))!.execucao).toMatchObject({ situacao: "falhou", resultado: "o sistema recusou o pedido (código 422)" });
    avancar(HORA);
    expect((await c.store.liberacao.trabalhoDoRelogio(c.org)).filter((t) => t.tipo === "executar")).toEqual([]);
    expect(await c.executar(pedido)).toBeNull();
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("caso:G04 sem resposta no limite: `incerto`, nunca repete, e a resposta atrasada não muda nada", async () => {
    const { resposta, responder } = respostaPendente();
    c.erp.responder = () => resposta;
    await c.liberar(c.dono, pedido);
    // O limite conta em tempo real: o ERP precisa ter sido chamado antes dele.
    expect((await c.executar(pedido, { limiteMs: 1_500 }))!.execucao).toMatchObject({ situacao: "incerto", resultado: "o sistema não respondeu a tempo" });
    responder(json({ protocolo: "TARDE" }));
    await vi.waitFor(async () => expect((await c.execucaoDe(pedido))!.situacao).toBe("incerto"));
    expect(await c.executar(pedido)).toBeNull();
    expect(c.erp.chamadas).toHaveLength(1);
  });

  it("caso:G04 erro do servidor e queda da conexão: `incerto`, sem o texto do erro", async () => {
    for (const responder of [() => json({}, 503), () => Promise.reject(new Error("ECONNRESET segredo-123"))]) {
      c.erp.responder = responder;
      const outro = await c.travar({ ...TITULO, titulo: `T-${Math.random()}` });
      await c.liberar(c.dono, outro);
      const r = (await c.executar(outro))!;
      expect(r.execucao.situacao).toBe("incerto");
      expect(JSON.stringify(r.execucao)).not.toContain("segredo");
    }
  });

  it("processo caiu no meio: a reserva vence como `incerto`, e o atrasado não vira `concluido`", async () => {
    await c.liberar(c.dono, pedido);
    c.erp.responder = async () => {
      avancar(10 * MIN);
      await c.outraInstancia.liberacao.trabalhoDoRelogio(c.org);
      return json({ protocolo: "P-9" });
    };
    expect((await c.executar(pedido))!.execucao).toMatchObject({ situacao: "incerto", resultado: "sem resposta no prazo" });
    expect(await c.executar(pedido)).toBeNull();
  });

  it("reserva vencida antes de chegar na ferramenta: nada sai", async () => {
    await c.liberar(c.dono, pedido);
    const r = await c.executar(pedido, {
      ferramentas: async ({ agentId, contexto, aprovacao }) => {
        avancar(10 * MIN);
        return c.resolver(c.store, agentId, contexto, [aprovacao]);
      },
    });
    expect(r!.execucao.situacao).toBe("falhou");
    expect(c.erp.chamadas).toEqual([]);
  });

  it("preparo lento passa do limite: `falhou`, e a ferramenta que chega depois não dispara", async () => {
    await c.liberar(c.dono, pedido);
    let soltar!: () => void;
    const espera = new Promise<void>((r) => (soltar = r));
    let terminou: Promise<unknown> | null = null;
    // A ferramenta chega entre o fim do limite e a gravação do resultado, com a reserva ainda valendo.
    const finalizar = c.store.liberacao.finalizarExecucao.bind(c.store.liberacao);
    const espiao = vi.spyOn(c.store.liberacao, "finalizarExecucao").mockImplementation(async (...args) => {
      soltar();
      await vi.waitFor(() => expect(terminou).not.toBeNull());
      expect(await terminou).toMatchObject({ status: "HITL_REQUIRED" });
      return finalizar(...args);
    });
    const r = await c.executar(pedido, {
      limiteMs: 20,
      ferramentas: async ({ agentId, contexto, aprovacao }) => {
        await espera;
        const tools = await c.resolver(c.store, agentId, contexto, [aprovacao]);
        const original = tools[pedido.ferramenta!]!;
        return { [pedido.ferramenta!]: { ...original, execute: (i: unknown, x: unknown) => (terminou = original.execute!(i as never, x as never) as Promise<unknown>) } } as unknown as typeof tools;
      },
    });
    expect(r!.execucao).toMatchObject({ situacao: "falhou", resultado: "a ferramenta não ficou disponível a tempo" });
    expect(espiao).toHaveBeenCalledOnce();
    espiao.mockRestore();
    expect(c.erp.chamadas).toEqual([]);
  });

  it("concessão retirada, pessoa sem acesso ou Organização parada entre a liberação e a execução: `falhou`", async () => {
    await c.liberar(c.dono, pedido);
    await c.store.updateConcessao(c.org, c.concessao.id, { ativa: false });
    expect((await c.executar(pedido))!.execucao).toMatchObject({ situacao: "falhou", resultado: "a ferramenta não está mais liberada para esta ação" });

    await c.store.updateConcessao(c.org, c.concessao.id, { ativa: true });
    const outro = await c.travar({ ...TITULO, titulo: "TIT-2" });
    await c.liberar(c.dono, outro);
    await c.store.updateUsuario(c.org, c.vaqueiro.usuarioId, { ativo: false });
    expect((await c.executar(outro))!.execucao).toMatchObject({ situacao: "falhou", resultado: "solicitante_inativo" });
    expect(c.erp.chamadas).toEqual([]);
  });

  it("rotina não tem quem pediu: vale o acesso de quem liberou", async () => {
    const daRotina = await c.travar({ ...TITULO, titulo: "TIT-3" }, { contexto: c.contexto(c.vaqueiro, { channelType: "cron" }) });
    expect(daRotina).toMatchObject({ solicitante: null, origem: "rotina" });
    await c.liberar(c.dono, daRotina);
    expect((await c.executar(daRotina))!.execucao.situacao).toBe("concluido");
  });

  it("sem ação automática por trás: `sem_acao`, e nenhuma ferramenta é procurada", async () => {
    const [aberta] = await c.abrir([], { validacao: { violations: [{ code: "X", motivoTela: "violacao_regra_deterministica", detalhe: "fora da regra" }] } });
    await c.liberar(c.dono, aberta!.pedido);
    const ferramentas = vi.fn();
    expect((await c.executar(aberta!.pedido, { ferramentas }))!.execucao.situacao).toBe("sem_acao");
    expect(ferramentas).not.toHaveBeenCalled();
  });

  it("falha do banco: não lança e não põe dado no log", async () => {
    const erro = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const quebrado = vi.spyOn(c.store.liberacao, "reservarExecucao").mockRejectedValueOnce(new Error("banco 5500012345678"));
    await c.liberar(c.dono, pedido);
    expect(await c.executar(pedido)).toBeNull();
    expect(JSON.stringify(erro.mock.calls)).not.toContain("55000");
    quebrado.mockRestore();
    erro.mockRestore();
    expect((await c.executar(pedido))!.execucao.situacao).toBe("concluido");
  });

  describe("ativação de agente", () => {
    const proposta = () => ({
      correlationId: "arq-1",
      organizationId: c.org,
      solicitanteUserId: null,
      agent: { id: "fazenda-reproducao-teste", nome: "Especialista em Reprodução", descricao: "Acompanha protocolos.", front: "cliente" as const, parentDirectorId: "dir-negocios-pecuaria", minNivelPermissao: 1 },
      skill: {
        frontmatter: { name: "fazenda-reproducao-teste", description: "POP de acompanhamento de protocolos e taxa de prenhez por lote.", front: "cliente", minNivelPermissao: 1, triggers: ["iatf"], requiredDeterministicTools: ["compararPrevistoOcorrido"], requiredExternalCapabilities: [] },
        instructions: "## Gatilho\nPedido sobre IATF.\n## Perguntas Obrigatórias\nQual lote?\n## Ferramentas\nSomente as concedidas.\n## Validações\nCompare.\n## Aprovação Humana\nNenhuma ação irreversível.",
      },
    });
    const propor = async () => {
      const abertas: Pedido[] = [];
      const run = await createArchitectSandboxWorkflow({ store: c.store, aoAbrir: (_c, _o, a) => abertas.push(a.pedido) }).createRun();
      const r = (await run.start({ inputData: proposta() as never })) as unknown as { status: string; result: ArchitectOutput };
      return { r, pedido: abertas[0]! };
    };
    const situacao = async () => (await c.store.getAgente(c.org, "fazenda-reproducao-teste", { escopo: "organizacao" }))!.status;

    it("o workflow termina em `aguardando`; a equipe Máxima libera e o agente é ativado uma vez", async () => {
      const { r, pedido: p } = await propor();
      expect(r).toMatchObject({ status: "success", result: { status: "aguardando", telaVermelhaId: p.id } });
      expect(JSON.stringify(r)).not.toContain(p.codigo);
      expect(p.responsaveis).toEqual([expect.objectContaining({ usuarioId: c.consultor.usuarioId, nivelMinimo: 4 })]);
      expect((await c.liberar(c.dono, p)).tipo).not.toBe("liberado");
      expect(await situacao()).toBe("sandbox");
      await c.liberar(c.consultor, p);
      const aoAtivarAgente = vi.fn();
      expect((await c.executar(p, { aoAtivarAgente }))!.execucao.situacao).toBe("concluido");
      expect(await situacao()).toBe("ativo");
      expect(aoAtivarAgente).toHaveBeenCalledExactlyOnceWith(c.org);
      expect(await c.executar(p)).toBeNull();
    });

    it("caso:D03 proposta editada depois do pedido não é ativada", async () => {
      const { pedido: p } = await propor();
      await c.liberar(c.consultor, p);
      const lido = (await c.store.getAgente(c.org, "fazenda-reproducao-teste", { escopo: "organizacao" }))!;
      vi.spyOn(c.store, "getAgente").mockResolvedValue({ ...lido, definition: AgentDefinitionSchema.parse({ ...lido.definition, minNivelPermissao: 0 }) });
      expect((await c.executar(p))!.execucao).toMatchObject({ situacao: "falhou", resultado: "o agente mudou depois do pedido" });
      vi.restoreAllMocks();
      expect(await situacao()).toBe("sandbox");
    });
  });
});

describe("o que a resposta da ferramenta prova", () => {
  it("só sucesso claro vira `concluido`", () => {
    expect(lerSaida({ httpStatus: 200, dados: { numero: 77 } })).toEqual({ situacao: "concluido", resultado: "77" });
    expect(lerSaida({ httpStatus: 201 })).toEqual({ situacao: "concluido" });
    for (const saida of [undefined, null, "ok", [], { httpStatus: 202 }, { isError: true }, { dados: { success: false } }, { dados: { erro: "x" } }, { structuredContent: { ok: false } }]) {
      expect(lerSaida(saida).situacao, JSON.stringify(saida)).toBe("incerto");
    }
  });

  it("`falhou` exige prova de que nada aconteceu", () => {
    const erro = (campos: object) => lerSaida({ status: "ERRO_FERRAMENTA", ...campos }).situacao;
    for (const e of [{ httpStatus: 400 }, { httpStatus: 404 }, { code: "VALOR_ACIMA_DO_LIMITE" }, { code: "SEGREDO_AUSENTE" }]) expect(erro(e), JSON.stringify(e)).toBe("falhou");
    for (const e of [{ httpStatus: 408 }, { httpStatus: 500 }, { code: "TIMEOUT" }, { code: "EXECUCAO_FALHOU" }, { code: "OUTRO" }, {}]) expect(erro(e), JSON.stringify(e)).toBe("incerto");
  });

  it("situação que a resposta traz: só sucesso conhecido conclui, recusa conhecida falha e o resto é dúvida", () => {
    const ler = (status: unknown) => [{ httpStatus: 200, dados: { status } }, { structuredContent: { situacao: status } }].map((s) => lerSaida(s).situacao);
    for (const s of ["OK", "success", "Concluído", "paga", "APROVADO", "confirmado", 200, "201", true, null, ""]) expect(ler(s), String(s)).toEqual(["concluido", "concluido"]);
    for (const s of ["RECUSADO", "rejected", "Não autorizado", "negada", "cancelled", 422]) expect(ler(s), String(s)).toEqual(["falhou", "falhou"]);
    for (const s of ["PENDENTE", "processing", "em análise", "CREATED", "erro", "failed", "XYZ-9", 202, 500, false, {}]) expect(ler(s), JSON.stringify(s)).toEqual(["incerto", "incerto"]);
    expect(lerSaida({ status: "ok", dados: { status: "recusado" } }).situacao).toBe("incerto");
  });

  it("esperando o banco não é `concluido`, e nenhum endereço chega à pessoa", () => {
    const r = lerSaida({ status: "AGUARDANDO_CONFIRMACAO_NO_BANCO", linkDePagamento: "https://banco.test/x", pagamentoId: "p1" });
    expect(r).toEqual({ situacao: "incerto", resultado: RESULTADO_AGUARDA_BANCO });
    const pagamento = (paymentUrl: unknown) => lerSaida({ status: "AGUARDANDO_CONFIRMACAO_NO_BANCO", paymentRequestId: "pr-1", paymentUrl });
    expect(pagamento("https://banco.test/x")).toEqual({ situacao: "incerto", resultado: RESULTADO_AGUARDA_BANCO, confirmacao: { solicitacao: "pr-1", endereco: "https://banco.test/x" } });
    for (const url of ["javascript:alert(1)", "http://banco.test", "x", null]) expect(pagamento(url).confirmacao).toEqual({ solicitacao: "pr-1", endereco: null });
    expect(lerSaida({ protocolo: "https://erp.test/1", id: "9" })).toEqual({ situacao: "concluido" });
  });
});
