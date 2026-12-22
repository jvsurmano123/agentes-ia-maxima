/**
 * Pedido de Liberação (ADR-0019, SAA-257). A mesma suíte roda na memória e, com GOVERNANCE_DB_TEST_URL, no
 * Postgres. Os casos que só o banco prova (concorrência, trigger, RLS) ficam no bloco final. Telefones fictícios.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Livro, Motor } from "../liberacao/livro.js";
import * as op from "../liberacao/operacoes.js";
import { lerResultado } from "../liberacao/index.js";
import type { ConfiguracaoProposta, NovoPedido, Pedido, RefPessoa, Responsavel, ResultadoComando } from "../liberacao/index.js";
import { runMigrations } from "../migrate.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";

/** Sorteios forçados: índices do alfabeto do código. Vazio = sorteio real. */
const forcados = vi.hoisted(() => [] as number[]);
vi.mock("node:crypto", async (original) => {
  const real = await original<typeof import("node:crypto")>();
  return { ...real, randomInt: (...args: [number]) => (args[0] === 31 && forcados.shift()) || real.randomInt(...args) };
});

/** O motor de memória que o store em teste usa: só para forçar no guardado o que a interface não deixa fazer. */
const motorEmUso = vi.hoisted(() => ({ atual: undefined as Motor | undefined }));
vi.mock("../liberacao/memoria.js", async (original) => {
  const real = await original<typeof import("../liberacao/memoria.js")>();
  return {
    ...real,
    motorMemoria: (...args: Parameters<typeof real.motorMemoria>) => {
      motorEmUso.atual = real.motorMemoria(...args);
      return motorEmUso.atual;
    },
  };
});

/** Sorteio marcado e o código que sai dele. Novo a cada teste: no Postgres os pedidos ficam de um para o outro. */
const ALFABETO = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const indicesDe = (codigo: string) => [...codigo].map((l) => ALFABETO.indexOf(l));
const sorteio = () => {
  // Número, letra, número, letra: nunca cai na forma que o gerador recusa.
  const indices = [randomInt(1, 8), randomInt(8, 31), randomInt(1, 8), randomInt(8, 31)];
  return { indices, codigo: indices.map((i) => ALFABETO[i]).join("") };
};

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const INICIO = new Date("2026-12-01T12:00:00.000Z");
const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
let relogio = INICIO;
const now = () => relogio;
const avancar = (ms: number) => {
  relogio = new Date(relogio.getTime() + ms);
};
const novoTelefone = () => `55000${String(randomInt(1e8)).padStart(8, "0")}`;

interface Pessoa extends RefPessoa {
  telefone: string;
}
type Mundo = Awaited<ReturnType<typeof semear>>;

async function semear(store: GovernanceStore) {
  const s = randomBytes(4).toString("hex");
  const maxima = (await store.createOrganizacao({ slug: `maxima-lib-${s}`, nome: "Máxima de teste", tipo: "interna" })).id;
  const org = (await store.createOrganizacao({ slug: `fazenda-lib-${s}`, nome: "Fazenda Exemplo", tipo: "cliente" })).id;
  const outraOrg = (await store.createOrganizacao({ slug: `outra-lib-${s}`, nome: "Outra Fazenda", tipo: "cliente" })).id;
  const papel = async (o: string, nivelPermissao: 1 | 2 | 3 | 4) =>
    (await store.createPapel(o, { nome: `Papel ${nivelPermissao}`, nivelPermissao })).id;
  const papeis = { dono: await papel(org, 4), gerente: await papel(org, 2), maxima: await papel(maxima, 4), outra: await papel(outraOrg, 4) };
  const pessoa = async (o: string, nome: string, papelId?: string): Promise<Pessoa> => {
    const telefone = novoTelefone();
    const { id } = await store.createUsuario(o, { nome, telefoneWhatsapp: telefone });
    if (papelId) await store.atribuirPapel(o, id, papelId);
    return { organizationId: o, usuarioId: id, telefone };
  };
  const mundo = {
    maxima,
    org,
    outraOrg,
    papeis,
    dono: await pessoa(org, "Dono", papeis.dono),
    socio: await pessoa(org, "Sócio", papeis.dono),
    gerente: await pessoa(org, "Gerente", papeis.gerente),
    vaqueiro: await pessoa(org, "Vaqueiro"),
    consultor: await pessoa(maxima, "Consultor", papeis.maxima),
    operador: await pessoa(maxima, "Operador", papeis.maxima),
    donoDaOutra: await pessoa(outraOrg, "Dono da outra", papeis.outra),
  };
  const carteira = async (p: Pessoa) =>
    (await store.createCarteira(maxima, { usuarioId: p.usuarioId, targetOrganizationId: org, nivelPermissao: 4 })).id;
  await carteira(mundo.operador);
  return { ...mundo, carteiraDoConsultor: await carteira(mundo.consultor) };
}

function contrato(nome: string, obter: () => GovernanceStore) {
  describe(`${nome} — Pedido de Liberação (SAA-257)`, () => {
    let store: GovernanceStore;
    let m: Mundo;

    const ref = ({ organizationId, usuarioId }: RefPessoa): RefPessoa => ({ organizationId, usuarioId });
    const vaga = (p: RefPessoa, campos: Partial<Responsavel> = {}): Responsavel => ({
      ...ref(p),
      fase: "cliente",
      nivelMinimo: 2,
      superior: false,
      ...campos,
    });
    const novo = (campos: Partial<NovoPedido> = {}): NovoPedido => ({
      workflowRunId: `run-${randomUUID()}`,
      agentId: "agente-teste",
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "pagamento_bancario",
      resumo: "Pagar título de teste",
      ferramenta: "pagar_titulo",
      payload: { valor: 12_400, titulo: randomUUID() },
      campoValor: "valor",
      referencia: randomUUID(),
      auditorDivergiu: false,
      responsaveis: [vaga(m.dono), vaga(m.socio)],
      apresentacao: { acao: "Pagar título", destino: "Fornecedor Exemplo" },
      solicitante: ref(m.vaqueiro),
      origem: "privado",
      ...campos,
    });
    const abrir = async (campos: Partial<NovoPedido> = {}, org = m.org) => (await store.liberacao.abrirPedido(org, novo(campos))).pedido;
    const cmd = (p: Pessoa, pedido: Pedido) => ({ pessoa: ref(p), telefone: p.telefone, codigo: pedido.codigo });
    const libera = (p: Pessoa, pedido: Pedido) => store.liberacao.registrarLibera(cmd(p, pedido));
    const sim = (p: Pessoa, codigo: string | null = null) => store.liberacao.confirmarSim({ pessoa: ref(p), telefone: p.telefone, codigo });
    const nega = (p: Pessoa, pedido: Pedido) => store.liberacao.negar(cmd(p, pedido));
    const liberar = async (p: Pessoa, pedido: Pedido): Promise<ResultadoComando> => {
      expect((await libera(p, pedido)).tipo).toBe("confirmar");
      return sim(p, pedido.codigo);
    };
    const status = async (pedido: Pedido, org = m.org) => (await store.liberacao.obterPedido(org, pedido.id))!.pedido.status;
    const reservar = (pedido: Pedido) => store.liberacao.reservarExecucao(m.org, pedido.id, new Date(relogio.getTime() + 5 * MIN));
    const admin = (pedido: Pedido, operador: Pessoa, decisao: "aprovada" | "rejeitada" = "aprovada") =>
      store.liberacao.decidirPeloAdmin(m.org, { pedidoId: pedido.id, operador: ref(operador), decisao });
    const eventos = async (org: string, eventType: string) => (await store.listAuditLogs(org, { eventType })).map((e) => e.payload);

    /** Prova de posse do número atual, pelo fluxo real de dois operadores. Vale depois de 24 h. */
    const provar = async (p: Pessoa, telefone = p.telefone) => {
      const mudanca = await store.liberacao.proporMudanca(p.organizationId, {
        tipo: "telefone",
        usuarioId: p.usuarioId,
        telefoneNovo: telefone,
        operador: m.operador.usuarioId,
        organizacaoDoOperador: m.maxima,
        justificativa: "verificação de teste",
      });
      const r = await store.liberacao.confirmarMudanca(p.organizationId, mudanca.id, ref(m.consultor));
      if (!r.ok) throw new Error("confirmação recusada");
      return { ...r, provada: await store.liberacao.provarPosse({ telefone, codigo: r.codigoDePosse! }) };
    };
    const configurar = async (campos: ConfiguracaoProposta) => {
      const mudanca = await store.liberacao.proporMudanca(m.org, {
        tipo: "configuracao",
        configuracao: campos,
        operador: m.operador.usuarioId,
        organizacaoDoOperador: m.maxima,
        justificativa: "regras de teste",
      });
      return store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.consultor));
    };
    /** O cadastro mudou e o servidor caiu antes de derrubar os pedidos: a decisão ainda relê a pessoa. */
    const semDerrubar = () => vi.spyOn(store.liberacao, "invalidarPorPessoa").mockResolvedValueOnce([]);
    const chave = (ligada: boolean) => store.liberacao.definirChave(m.org, { ligada, operador: ref(m.operador) });

    beforeEach(async () => {
      relogio = INICIO;
      forcados.length = 0;
      store = obter();
      m = await semear(store);
      for (const p of [m.dono, m.socio, m.gerente, m.consultor]) expect((await provar(p)).provada).not.toBeNull();
      avancar(DIA);
      await configurar({ responsaveis: { dono: [ref(m.dono)], equipe_maxima: [ref(m.consultor)] } });
      expect(await chave(true)).toEqual({ ok: true, caidos: [] });
    });

    describe("abertura e conteúdo", () => {
      it("nasce com código, impressão, valor em centavos, prazos e sem telefone", async () => {
        const r = await store.liberacao.abrirPedido(m.org, novo());
        expect(r).toMatchObject({ reutilizado: false, substituidos: [], aptos: [ref(m.dono), ref(m.socio)] });
        expect(r.pedido).toMatchObject({
          status: "aberta",
          fase: "cliente",
          valor: { situacao: "legivel", centavos: 1_240_000 },
          liberacoesExigidas: 1,
          criadoEm: relogio,
          expiraEm: new Date(relogio.getTime() + 12 * HORA),
        });
        expect(r.pedido.codigo).toMatch(/^[2-9A-HJKMNP-Z]{4}$/);
        expect(r.pedido.payloadHash).toMatch(/^[0-9a-f]{64}$/);
        expect((await store.liberacao.obterPedido(m.org, r.pedido.id))!.pedido).toEqual(r.pedido);
        expect(JSON.stringify(r.pedido)).not.toContain(m.dono.telefone);
      });

      it("a trava antiga continua legível e não mostra código nem responsáveis do pedido", async () => {
        const antiga = await store.abrirTelaVermelha(m.org, {
          workflowRunId: "run-antiga",
          agentId: "agente-teste",
          motivo: "violacao_regra_deterministica",
          resumo: "Trava antiga",
        });
        const p = await abrir();
        const tela = (await store.getTelaVermelha(m.org, p.id))!;
        expect(tela).toMatchObject({ status: "aberta", payloadHash: p.payloadHash, requiredApprovers: 1 });
        expect(Object.keys(tela)).not.toEqual(expect.arrayContaining(["codigo"]));
        expect(JSON.stringify(tela)).not.toContain(m.dono.usuarioId);
        expect(await store.liberacao.obterPedido(m.org, antiga.id)).toBeNull();
        expect(await store.liberacao.reservarExecucao(m.org, antiga.id, relogio)).toBeNull();
        expect(await store.listTelasVermelhas(m.org)).toHaveLength(2);
      });

      it("E14: pedido idêntico aberto é reaproveitado", async () => {
        const entrada = novo();
        const a = await store.liberacao.abrirPedido(m.org, entrada);
        const b = await store.liberacao.abrirPedido(m.org, { ...entrada, workflowRunId: "outra-rodada" });
        expect(b).toMatchObject({ reutilizado: true, pedido: { id: a.pedido.id } });
        expect(await store.liberacao.listarPedidos(m.org)).toHaveLength(1);
      });

      it("D01 e D02: mudou o conteúdo da mesma referência, o antigo cai e nasce outro com código novo", async () => {
        const a = await abrir({ referencia: "titulo-1", payload: { valor: 12_400, conta: "A" } });
        const r = await store.liberacao.abrirPedido(m.org, novo({ referencia: "titulo-1", payload: { valor: 12_400, conta: "B" } }));
        expect(r.substituidos.map((p) => p.id)).toEqual([a.id]);
        expect(r.pedido.codigo).not.toBe(a.codigo);
        const velho = (await store.liberacao.obterPedido(m.org, a.id))!.pedido;
        expect(velho).toMatchObject({ status: "substituida", motivoEncerramento: "conteudo_mudou", substituidaPor: r.pedido.id });
        expect(await libera(m.dono, a)).toMatchObject({ tipo: "encerrado", pedido: { status: "substituida" } });
        const semReferencia = await abrir({ payload: { valor: 1 } });
        expect(await status(semReferencia)).toBe("aberta");
        expect(await status(r.pedido)).toBe("aberta");
      });

      it("sem referência: outro pedido da mesma ferramenta, agente e solicitante derruba o aberto", async () => {
        const sem = { referencia: null };
        const outros = [
          await abrir({ ...sem, solicitante: ref(m.gerente) }),
          await abrir({ ...sem, agentId: "outro-agente" }),
          await abrir({ ...sem, ferramenta: "lancar_ajuste" }),
          await abrir({ ...sem, solicitante: null }),
          await abrir({ referencia: "titulo-1" }),
        ];
        const a = await abrir(sem);
        const r = await store.liberacao.abrirPedido(m.org, novo(sem));
        expect(r.substituidos.map((p) => p.id)).toEqual([a.id]);
        expect((await store.liberacao.obterPedido(m.org, a.id))!.pedido).toMatchObject({ status: "substituida", motivoEncerramento: "conteudo_mudou", substituidaPor: r.pedido.id });
        for (const p of outros) expect(await status(p)).toBe("aberta");
        // Com referência, dois negócios diferentes convivem, mesmo com tudo igual no resto.
        await abrir({ referencia: "titulo-2" });
        expect(await status(outros[4]!)).toBe("aberta");
        expect(await status(r.pedido)).toBe("aberta");
        const rotina = { ...sem, solicitante: null, origem: "rotina" as const };
        const ontem = await abrir(rotina);
        await abrir(rotina);
        expect(await status(ontem)).toBe("substituida");
        expect(await status(outros[3]!)).toBe("aberta");
      });

      it("texto livre do modelo não faz outro pedido; valor ou recebedor diferente, sim", async () => {
        const pagar = (valor: number, justificativa: string, recipientId = "rec-1") =>
          store.liberacao.abrirPedido(m.org, novo({ payload: { valor, recipientId, justificativa }, referencia: recipientId, textosDoModelo: ["justificativa"] }));
        const a = await pagar(100, "ração do lote 7");
        expect(await pagar(100, "compra de ração")).toMatchObject({ reutilizado: true, pedido: { id: a.pedido.id, payload: { justificativa: "ração do lote 7" } } });
        const b = await pagar(120, "compra de ração");
        expect(b.substituidos.map((p) => p.id)).toEqual([a.pedido.id]);
        expect((await pagar(120, "compra de ração", "rec-2")).substituidos).toEqual([]);
        expect(await status(b.pedido)).toBe("aberta");
      });

      it("pedido igual feito por outra pessoa vem marcado; pela mesma, não", async () => {
        const entrada = novo();
        await store.liberacao.abrirPedido(m.org, entrada);
        expect(await store.liberacao.abrirPedido(m.org, { ...entrada, solicitante: ref(m.gerente) })).toMatchObject({ reutilizado: true, pedidoDeOutro: true });
        expect(await store.liberacao.abrirPedido(m.org, entrada)).not.toHaveProperty("pedidoDeOutro");
      });

      it("confirmação no banco fica no resultado, separada do texto e fora da auditoria", async () => {
        const p = await abrir();
        await liberar(m.dono, p);
        await reservar(p);
        const confirmacao = { solicitacao: randomUUID(), endereco: "https://pay.example/5500012345678" };
        await store.liberacao.finalizarExecucao(m.org, p.id, { situacao: "incerto", resultado: "aguardando_banco", confirmacao });
        const { execucao } = (await store.liberacao.obterPedido(m.org, p.id))!;
        expect(lerResultado(execucao!.resultado)).toEqual({ texto: "aguardando_banco", confirmacao });
        expect(lerResultado("protocolo 7")).toEqual({ texto: "protocolo 7", confirmacao: null });
        expect(JSON.stringify(await store.listAuditLogs(m.org))).not.toContain(confirmacao.solicitacao);
      });

      it("D04: conteúdo mudou faltando a 2ª pessoa: a 1ª liberação não passa para o novo", async () => {
        const a = await abrir({ referencia: "t", payload: { valor: 60_000 } });
        expect((await liberar(m.dono, a)).tipo).toBe("falta_outra");
        const b = await abrir({ referencia: "t", payload: { valor: 61_000 } });
        expect(b.aprovacoes).toEqual([]);
        expect((await liberar(m.socio, b)).tipo).toBe("falta_outra");
      });

      it("B18: código usado há menos de 30 dias não volta na mesma Organização", async () => {
        const [x, y, z] = [sorteio(), sorteio(), sorteio()];
        forcados.push(...x.indices);
        const a = await abrir();
        expect(a.codigo).toBe(x.codigo);
        await nega(m.dono, a);
        forcados.push(...x.indices, ...y.indices);
        expect((await abrir()).codigo).toBe(y.codigo);
        avancar(30 * DIA);
        forcados.push(...x.indices, ...z.indices);
        expect((await abrir()).codigo).toBe(z.codigo);
        avancar(12 * HORA);
        forcados.push(...x.indices);
        expect((await abrir()).codigo).toBe(x.codigo);
      });

      it.each(["ESSA", "3456", "A345", "P345"])("B09: %s parece palavra, número ou ação: sorteia de novo", async (confuso) => {
        const bom = sorteio();
        forcados.push(...indicesDe(confuso), ...bom.indices);
        expect((await abrir()).codigo).toBe(bom.codigo);
      });

      it("L04: código aberto em outra Organização obriga a sortear de novo", async () => {
        const [x, y] = [sorteio(), sorteio()];
        forcados.push(...x.indices);
        expect((await abrir({ responsaveis: [vaga(m.donoDaOutra)], solicitante: null }, m.outraOrg)).codigo).toBe(x.codigo);
        forcados.push(...x.indices, ...y.indices);
        expect((await abrir()).codigo).toBe(y.codigo);
      });

      it("recusa Organização inexistente, conteúdo que não é objeto e responsável de nível baixo", async () => {
        await expect(store.liberacao.abrirPedido(randomUUID(), novo())).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
        await expect(abrir({ payload: "texto" })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(abrir({ acaoIrreversivel: null })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(abrir({ responsaveis: [vaga(m.dono, { nivelMinimo: 1 as 2 })] })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
      });

      it("M02: responsável sem número verificado não fica apto a ser avisado", async () => {
        const sem = await store.createUsuario(m.org, { nome: "Sem posse", telefoneWhatsapp: novoTelefone() });
        await store.atribuirPapel(m.org, sem.id, m.papeis.dono);
        const r = await store.liberacao.abrirPedido(m.org, novo({ responsaveis: [vaga({ organizationId: m.org, usuarioId: sem.id })] }));
        expect(r.aptos).toEqual([]);
      });
    });

    describe("LIBERA, SIM e NEGA", () => {
      it("libera em 2 passos; LIBERA sozinho não decide", async () => {
        const p = await abrir();
        expect((await libera(m.dono, p)).tipo).toBe("confirmar");
        expect(await status(p)).toBe("aberta");
        expect(await reservar(p)).toBeNull();
        expect(await sim(m.dono)).toMatchObject({ tipo: "liberado", proximo: null, pedido: { status: "aprovada", aprovacoes: [{ via: "whatsapp" }] } });
      });

      it("A01 a A03, B01 e B04: errado, alheio, inexistente e sem permissão dão a mesma resposta", async () => {
        const p = await abrir({ responsaveis: [vaga(m.dono, { nivelMinimo: 4 }), vaga(m.gerente, { nivelMinimo: 4 })] });
        const neutra = { tipo: "nao_encontrado", alertar: false };
        expect(await store.liberacao.registrarLibera({ ...cmd(m.dono, p), codigo: "ZZZZ" })).toEqual(neutra);
        expect(await libera(m.gerente, p)).toEqual(neutra);
        expect(await libera(m.socio, p)).toEqual(neutra);
        expect(await libera(m.donoDaOutra, p)).toEqual(neutra);
        expect(await store.liberacao.registrarLibera({ ...cmd(m.dono, p), telefone: novoTelefone() })).toEqual(neutra);
        expect(await store.liberacao.consultarDetalhes(cmd(m.socio, p))).toEqual(neutra);
        expect(await status(p)).toBe("aberta");
        expect((await eventos(m.org, "liberacao.comando_recusado")).map((e) => e.motivo).sort()).toEqual([
          "codigo_desconhecido",
          "nao_responsavel",
          "nao_responsavel",
          "nivel_insuficiente",
          "telefone_diferente",
        ]);
      });

      it("C02: SIM depois de 10 min não vale; o pedido segue aberto e aceita novo LIBERA", async () => {
        const p = await abrir();
        await libera(m.dono, p);
        avancar(10 * MIN);
        expect(await store.liberacao.cancelarConfirmacoes(ref(m.dono))).toEqual([]);
        expect(await sim(m.dono)).toMatchObject({ tipo: "confirmacao_vencida", pedido: { status: "aberta" } });
        expect(await sim(m.dono)).toEqual({ tipo: "sem_espera" });
        await libera(m.dono, p);
        avancar(9 * MIN);
        await libera(m.dono, p);
        avancar(9 * MIN);
        expect((await sim(m.dono)).tipo).toBe("liberado");
      });

      it("C03 e C04: com duas esperas o SIM solto pergunta e o SIM com código decide só aquele", async () => {
        const [a, b] = [await abrir(), await abrir()];
        await libera(m.dono, a);
        await libera(m.dono, b);
        const r = await sim(m.dono);
        expect(r).toMatchObject({ tipo: "ambiguo" });
        expect(r.tipo === "ambiguo" && r.pedidos.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
        expect((await sim(m.dono, a.codigo.toLowerCase())).tipo).toBe("liberado");
        expect(await status(b)).toBe("aberta");
      });

      it("C05, C06 e C08: SIM de outra pessoa ou sem LIBERA não decide; NÃO cancela só a confirmação", async () => {
        const p = await abrir();
        expect(await sim(m.dono)).toEqual({ tipo: "sem_espera" });
        await libera(m.dono, p);
        expect(await sim(m.socio)).toEqual({ tipo: "sem_espera" });
        expect(await sim(m.socio, p.codigo)).toEqual({ tipo: "sem_espera" });
        expect((await store.liberacao.cancelarConfirmacoes(ref(m.dono))).map((x) => x.id)).toEqual([p.id]);
        expect(await sim(m.dono)).toEqual({ tipo: "sem_espera" });
        expect(await status(p)).toBe("aberta");
      });

      it("C10 e E03: prazo conferido na decisão, sem relógio; 12 h em ponto já não vale", async () => {
        const [a, b] = [await abrir(), await abrir()];
        avancar(12 * HORA - 1000);
        await libera(m.dono, a);
        expect((await liberar(m.dono, b)).tipo).toBe("liberado");
        avancar(1000);
        expect(await sim(m.dono)).toMatchObject({ tipo: "encerrado", pedido: { status: "expirada", motivoEncerramento: "prazo" } });
        expect(await status(a)).toBe("expirada");
        expect(await libera(m.dono, a)).toMatchObject({ tipo: "encerrado" });
      });

      it("C11: quem perde o cadastro entre LIBERA e SIM não decide, e a espera cai", async () => {
        const p = await abrir();
        await libera(m.dono, p);
        semDerrubar();
        await store.updateUsuario(m.org, m.dono.usuarioId, { ativo: false });
        expect(await sim(m.dono)).toMatchObject({ tipo: "nao_encontrado" });
        await store.updateUsuario(m.org, m.dono.usuarioId, { ativo: true });
        expect(await sim(m.dono)).toEqual({ tipo: "sem_espera" });
        expect(await status(p)).toBe("aberta");
      });

      it("número trocado por outro caminho perde a posse e não decide", async () => {
        const p = await abrir();
        const telefone = novoTelefone();
        await store.updateUsuario(m.org, m.dono.usuarioId, { telefoneWhatsapp: telefone });
        expect(await libera({ ...m.dono, telefone }, p)).toMatchObject({ tipo: "nao_encontrado" });
        expect(await libera(m.dono, p)).toMatchObject({ tipo: "nao_encontrado" });
      });

      it("B14 a B16: NEGA decide em 1 passo; o motivo vem depois, uma vez e em até 10 min", async () => {
        const p = await abrir();
        expect(await nega(m.dono, p)).toMatchObject({ tipo: "negado", pedido: { status: "rejeitada" } });
        expect(await libera(m.dono, p)).toMatchObject({ tipo: "encerrado" });
        expect(await store.liberacao.registrarMotivo(ref(m.dono), "** \n")).toBeNull();
        const r = await store.liberacao.registrarMotivo(ref(m.dono), "*caro* demais\nveja www.exemplo.test");
        expect(r).toMatchObject({ motivo: "caro demais veja", pedido: { id: p.id } });
        expect(await store.liberacao.registrarMotivo(ref(m.dono), "outro")).toBeNull();
        expect(JSON.stringify(await store.listAuditLogs(m.org, {}))).not.toContain("caro demais");
        await nega(m.dono, await abrir());
        avancar(10 * MIN);
        expect(await store.liberacao.registrarMotivo(ref(m.dono), "tarde")).toBeNull();
      });

      it("B19: a 5ª recusa em 1 h alerta uma vez, não bloqueia o código válido e recomeça na janela seguinte", async () => {
        const p = await abrir();
        const errar = async () => {
          const r = await store.liberacao.consultarDetalhes({ ...cmd(m.dono, p), codigo: "ZZZZ" });
          return r.tipo === "nao_encontrado" && r.alertar;
        };
        const alertas = [];
        for (let i = 0; i < 6; i++) alertas.push(await errar());
        expect(alertas).toEqual([false, false, false, false, true, false]);
        expect((await liberar(m.dono, p)).tipo).toBe("liberado");
        avancar(HORA);
        const depois = [];
        for (let i = 0; i < 5; i++) depois.push(await errar());
        expect(depois).toEqual([false, false, false, false, true]);
      });

      it("pedidos da pessoa: só os que esperam por ela", async () => {
        const p = await abrir();
        await abrir({ responsaveis: [vaga(m.socio)] });
        const lista = (x: Pessoa) => store.liberacao.pedidosDaPessoa(ref(x), x.telefone);
        expect((await lista(m.dono)).map((x) => x.id)).toEqual([p.id]);
        expect(await lista(m.vaqueiro)).toEqual([]);
        await liberar(m.dono, p);
        expect(await lista(m.dono)).toEqual([]);
      });

      it("fazenda desativada: nem quem é da Máxima decide", async () => {
        const p = await abrir({ auditorDivergiu: true, responsaveis: [vaga(m.consultor, { fase: "auditor" }), vaga(m.dono)] });
        await store.updateOrganizacao(m.org, { ativa: false });
        expect(await libera(m.consultor, p)).toMatchObject({ tipo: "nao_encontrado" });
        await store.updateOrganizacao(m.org, { ativa: true });
        expect((await libera(m.consultor, p)).tipo).toBe("confirmar");
      });

      it("J04: código, telefone e texto livre não entram na auditoria", async () => {
        const p = await abrir();
        await liberar(m.dono, p);
        const texto = JSON.stringify([await store.listAuditLogs(m.org, {}), await store.listAuditLogs(m.maxima, {})]);
        expect(texto).toContain("liberacao.liberada");
        expect(texto).not.toContain(`"${p.codigo}"`);
        for (const x of [m.dono, m.socio, m.consultor]) expect(texto).not.toContain(x.telefone);
      });
    });

    describe("duas pessoas, B2B e auditor", () => {
      const acima = { payload: { valor: 50_000.01 } };

      it("F01 e M03: a mesma pessoa conta 1, mesmo tendo pedido; a segunda completa", async () => {
        const p = await abrir({ ...acima, solicitante: ref(m.dono) });
        expect(p.liberacoesExigidas).toBe(2);
        expect((await liberar(m.dono, p)).tipo).toBe("falta_outra");
        expect((await libera(m.dono, p)).tipo).toBe("falta_outra");
        expect(await reservar(p)).toBeNull();
        expect((await liberar(m.socio, p)).tipo).toBe("liberado");
      });

      it("F06: negativa derruba tudo, da 2ª pessoa ou de quem já tinha liberado", async () => {
        for (const quem of [m.socio, m.dono]) {
          const p = await abrir({ payload: { valor: 60_000, n: quem.usuarioId } });
          await liberar(m.dono, p);
          expect((await nega(quem, p)).tipo).toBe("negado");
          expect(await reservar(p)).toBeNull();
        }
      });

      it("F07: uma liberação de duas expira sem executar", async () => {
        const p = await abrir(acima);
        await liberar(m.dono, p);
        avancar(12 * HORA);
        expect((await store.liberacao.trabalhoDoRelogio(m.org)).filter((t) => t.tipo === "executar")).toEqual([]);
        expect(await status(p)).toBe("expirada");
      });

      it("quem liberou primeiro e perdeu a validade derruba o pedido na 2ª liberação", async () => {
        const p = await abrir(acima);
        await liberar(m.dono, p);
        semDerrubar();
        await store.updateUsuario(m.org, m.dono.usuarioId, { ativo: false });
        await libera(m.socio, p);
        expect(await sim(m.socio)).toMatchObject({ tipo: "encerrado", pedido: { status: "substituida", motivoEncerramento: "responsavel_mudou" } });
      });

      it("F09 a F11: B2B exige um lado e outro, em qualquer valor, relendo quem é de outra Organização", async () => {
        const p = await abrir({
          motivo: "dupla_aprovacao_b2b",
          acaoIrreversivel: "confirmacao_pedido_b2b",
          payload: { valor: 900_000 },
          responsaveis: [vaga(m.dono), vaga(m.socio), vaga(m.consultor)],
        });
        expect((await liberar(m.dono, p)).tipo).toBe("falta_outra");
        expect((await libera(m.socio, p)).tipo).toBe("falta_outra");
        expect(await status(p)).toBe("aberta");
        const r = await liberar(m.consultor, p);
        expect(r).toMatchObject({ tipo: "liberado", pedido: { aprovacoes: [{ organizationId: m.org }, { organizationId: m.maxima }] } });
      });

      it("Carteira revogada: quem é da Máxima deixa de decidir na hora", async () => {
        const p = await abrir({ auditorDivergiu: true, responsaveis: [vaga(m.consultor, { fase: "auditor" }), vaga(m.dono)] });
        await libera(m.consultor, p);
        semDerrubar();
        await store.deleteCarteira(m.maxima, m.carteiraDoConsultor);
        expect(await sim(m.consultor)).toMatchObject({ tipo: "nao_encontrado" });
        expect((await store.liberacao.invalidarPorPessoa(ref(m.consultor), [m.org])).map((x) => x.pedido.id)).toEqual([p.id]);
      });

      it("auditor discordou: a Máxima resolve antes e só então nasce o pedido do cliente, com código e prazo novos", async () => {
        const p = await abrir({ ...acima, auditorDivergiu: true, responsaveis: [vaga(m.consultor, { fase: "auditor" }), vaga(m.dono), vaga(m.socio)] });
        expect(p).toMatchObject({ fase: "auditor", liberacoesExigidas: 1 });
        const daFazenda = await abrir({ auditorDivergiu: true, responsaveis: [vaga(m.dono, { fase: "auditor" })] });
        expect(await libera(m.dono, daFazenda)).toMatchObject({ tipo: "nao_encontrado" });
        expect(await libera(m.dono, p)).toMatchObject({ tipo: "nao_encontrado" });
        avancar(HORA);
        const r = await liberar(m.consultor, p);
        if (r.tipo !== "liberado") throw new Error(r.tipo);
        expect(r.proximo).toMatchObject({
          fase: "cliente",
          pedidoAnteriorId: p.id,
          liberacoesExigidas: 2,
          payloadHash: p.payloadHash,
          aprovacoes: [],
          expiraEm: new Date(relogio.getTime() + 12 * HORA),
        });
        expect(r.proximo!.codigo).not.toBe(p.codigo);
        expect(await reservar(p)).toBeNull();
        expect(await libera(m.consultor, r.proximo!)).toMatchObject({ tipo: "nao_encontrado" });
        await liberar(m.dono, r.proximo!);
        expect((await liberar(m.socio, r.proximo!)).tipo).toBe("liberado");
      });

      it("auditor discordou de escrita sem ação declarada: o responsável também decide antes da execução", async () => {
        const p = await abrir({
          motivo: "violacao_regra_deterministica",
          acaoIrreversivel: null,
          ferramenta: "lancar_registro",
          auditorDivergiu: true,
          responsaveis: [vaga(m.consultor, { fase: "auditor" }), vaga(m.dono)],
        });
        const r = await liberar(m.consultor, p);
        if (r.tipo !== "liberado") throw new Error(r.tipo);
        expect(r.proximo).toMatchObject({ fase: "cliente", pedidoAnteriorId: p.id, ferramenta: "lancar_registro", liberacoesExigidas: 1 });
        expect(await reservar(p)).toBeNull();
        expect(await store.liberacao.trabalhoDoRelogio(m.org)).not.toContainEqual(expect.objectContaining({ tipo: "executar" }));
        expect(await liberar(m.dono, r.proximo!)).toMatchObject({ tipo: "liberado", proximo: null });
        expect(await reservar(r.proximo!)).toMatchObject({ tipo: "executar" });
      });

      it("F13: valor zero não é legível e pede 2 pessoas", async () => {
        expect(await abrir({ payload: { valor: 0 } })).toMatchObject({ valor: { situacao: "ilegivel", centavos: null }, liberacoesExigidas: 2 });
      });

      it("um pedido do cliente que não passou pelo auditor cai quando o auditor discorda do mesmo conteúdo", async () => {
        const entrada = novo();
        const a = (await store.liberacao.abrirPedido(m.org, entrada)).pedido;
        const b = await store.liberacao.abrirPedido(m.org, { ...entrada, auditorDivergiu: true });
        expect(b).toMatchObject({ reutilizado: false, pedido: { fase: "auditor" }, substituidos: [{ id: a.id }] });
        expect(await store.liberacao.abrirPedido(m.org, entrada)).toMatchObject({ reutilizado: true, pedido: { id: b.pedido.id } });
      });
    });

    describe("execução única", () => {
      it("G01 a G04: reserva uma vez; falhou e incerto não repetem; telefone sai mascarado", async () => {
        const p = await abrir();
        await liberar(m.dono, p);
        expect(await reservar(p)).toMatchObject({ tipo: "executar", pedido: { payload: p.payload } });
        expect(await reservar(p)).toBeNull();
        expect(await store.liberacao.finalizarExecucao(m.org, p.id, { situacao: "falhou", resultado: `erro para ${m.dono.telefone}` })).toBe(true);
        expect(await store.liberacao.finalizarExecucao(m.org, p.id, { situacao: "concluido" })).toBe(false);
        expect(await reservar(p)).toBeNull();
        const { execucao } = (await store.liberacao.obterPedido(m.org, p.id))!;
        expect(execucao).toMatchObject({ situacao: "falhou", finalizadaEm: relogio });
        expect(execucao!.resultado).not.toContain(m.dono.telefone);
      });

      it("G04: reserva vencida vira incerta e quem voltar tarde não muda o resultado", async () => {
        const p = await abrir();
        await liberar(m.dono, p);
        await reservar(p);
        avancar(5 * MIN - 1);
        expect(await store.liberacao.trabalhoDoRelogio(m.org)).toEqual([]);
        avancar(1);
        const itens = await store.liberacao.trabalhoDoRelogio(m.org);
        expect(itens).toMatchObject([{ tipo: "resultado", execucao: { situacao: "incerto" } }]);
        expect(await store.liberacao.finalizarExecucao(m.org, p.id, { situacao: "concluido" })).toBe(false);
        expect(await reservar(p)).toBeNull();
      });

      it("sem ferramenta por trás: sem_acao, nunca executa", async () => {
        const p = await abrir({ ferramenta: null, payload: null, motivo: "violacao_regra_deterministica", acaoIrreversivel: null });
        expect(p.liberacoesExigidas).toBe(1);
        await liberar(m.dono, p);
        expect(await reservar(p)).toMatchObject({ tipo: "encerrada", execucao: { situacao: "sem_acao" } });
      });

      it("quem pediu foi desativado antes da execução: falhou sem chamar a ferramenta", async () => {
        const p = await abrir();
        await liberar(m.dono, p);
        await store.updateUsuario(m.org, m.vaqueiro.usuarioId, { ativo: false });
        expect(await reservar(p)).toMatchObject({ tipo: "encerrada", execucao: { situacao: "falhou", resultado: "solicitante_inativo" } });
      });
    });

    describe("avisos e relógio", () => {
      const itens = async () => (await store.liberacao.trabalhoDoRelogio(m.org)).map((t) => [t.tipo, "pessoas" in t ? t.pessoas.length : 0]);
      const enviar = async () => {
        for (const t of await store.liberacao.trabalhoDoRelogio(m.org)) {
          if (t.tipo === "executar") continue;
          for (const p of t.pessoas) expect(await store.liberacao.reservarAviso(m.org, t.pedido.id, p.usuarioId, t.tipo)).toBe(true);
        }
      };

      it("E01: aviso, lembrete em 1 h, subida em 3 h e expiração em 12 h, uma vez cada; silêncio nunca libera", async () => {
        const p = await abrir({ responsaveis: [vaga(m.gerente), vaga(m.dono, { superior: true })] });
        expect(await itens()).toEqual([["aviso", 1]]);
        await enviar();
        expect(await itens()).toEqual([]);
        expect(await store.liberacao.reservarAviso(m.org, p.id, m.gerente.usuarioId, "aviso")).toBe(false);
        expect(await libera(m.dono, p)).toMatchObject({ tipo: "nao_encontrado" });
        avancar(HORA);
        expect(await itens()).toEqual([["lembrete", 1]]);
        await enviar();
        avancar(2 * HORA);
        expect(await itens()).toEqual([["subida", 2]]);
        await enviar();
        expect(await itens()).toEqual([]);
        expect((await libera(m.dono, p)).tipo).toBe("confirmar");
        expect((await libera(m.gerente, p)).tipo).toBe("confirmar");
        avancar(9 * HORA);
        expect(await itens()).toEqual([["expiracao", 3]]);
        await enviar();
        expect(await itens()).toEqual([]);
        expect(await status(p)).toBe("expirada");
        expect(await reservar(p)).toBeNull();
      });

      it("lembrete, subida e fim só para quem recebeu o aviso; quem já liberou não é cobrado", async () => {
        const p = await abrir({ payload: { valor: 60_000 } });
        await store.liberacao.reservarAviso(m.org, p.id, m.dono.usuarioId, "aviso");
        avancar(HORA);
        expect(await itens()).toEqual([
          ["aviso", 1],
          ["lembrete", 1],
        ]);
        avancar(2 * HORA);
        expect(await itens()).toEqual([
          ["aviso", 1],
          ["subida", 1],
        ]);
        await liberar(m.dono, p);
        expect(await itens()).toEqual([["aviso", 1]]);
        avancar(9 * HORA);
        expect(await itens()).toEqual([["expiracao", 2]]);
        avancar(DIA);
        expect(await itens()).toEqual([]);
      });

      it("M02: o relógio não manda aviso a número sem prova de posse", async () => {
        await abrir({ responsaveis: [vaga(m.operador), vaga(m.vaqueiro)] });
        expect(await itens()).toEqual([]);
      });

      it("E06: decidido, só resta executar e avisar o resultado", async () => {
        const p = await abrir();
        await enviar();
        await liberar(m.dono, p);
        avancar(4 * HORA);
        expect(await itens()).toEqual([["executar", 0]]);
        await reservar(p);
        await store.liberacao.finalizarExecucao(m.org, p.id, { situacao: "concluido" });
        expect(await itens()).toEqual([["resultado", 2]]);
        avancar(DIA);
        expect(await itens()).toEqual([]);
      });

      it("E12: prazos e limite da Organização valem nos pedidos novos", async () => {
        await configurar({ limiteCentavos: 100_000, prazos: { lembreteMin: 30, subidaMin: 120, expiracaoMin: 360 } });
        const p = await abrir({ payload: { valor: 1_000.01 } });
        expect(p).toMatchObject({ liberacoesExigidas: 2, expiraEm: new Date(relogio.getTime() + 6 * HORA) });
      });

      it("reenvio do aviso: no máximo um a cada 10 min, sem mudar o prazo", async () => {
        const p = await abrir();
        const reenviar = () => store.liberacao.reservarReenvio(m.org, p.id, m.operador.usuarioId);
        expect(await reenviar()).toBe(1);
        expect(await reenviar()).toBeNull();
        avancar(10 * MIN);
        expect(await reenviar()).toBe(2);
        expect((await store.liberacao.obterPedido(m.org, p.id))!.pedido.expiraEm).toEqual(p.expiraEm);
        await nega(m.dono, p);
        avancar(HORA);
        expect(await reenviar()).toBeNull();

        const outro = await abrir();
        avancar(12 * HORA);
        expect(await store.liberacao.reservarReenvio(m.org, outro.id, m.operador.usuarioId)).toBeNull();
        await chave(false);
        expect(await store.liberacao.reservarReenvio(m.org, (await abrir()).id, m.operador.usuarioId)).toBeNull();
      });
    });

    describe("um só caminho de decisão", () => {
      it("K02: ligada, o Admin não decide; desligada, o WhatsApp não decide", async () => {
        const p = await abrir();
        expect(await store.liberacao.caminhoDaDecisao(m.org)).toBe("whatsapp");
        expect(await admin(p, m.operador)).toEqual({ tipo: "decide_no_whatsapp" });
        const r = await chave(false);
        const novoPedido = r.ok ? r.caidos[0]!.novo! : p;
        expect(await store.liberacao.caminhoDaDecisao(m.org)).toBe("admin");
        expect(await libera(m.dono, novoPedido)).toMatchObject({ tipo: "nao_encontrado" });
        expect(await store.liberacao.trabalhoDoRelogio(m.org)).toEqual([]);
        expect(await store.liberacao.reservarAviso(m.org, novoPedido.id, m.dono.usuarioId, "aviso")).toBe(false);
        expect(await admin(novoPedido, m.operador)).toMatchObject({ tipo: "liberado", pedido: { aprovacoes: [{ via: "admin" }] } });
        expect(await reservar(novoPedido)).toMatchObject({ tipo: "executar" });
      });

      it("mudar a chave troca os abertos por iguais, com código novo, sem aprovação e com o prazo original", async () => {
        const p = await abrir({ payload: { valor: 70_000 } });
        await liberar(m.dono, p);
        avancar(5 * HORA);
        const r = await chave(false);
        if (!r.ok) throw new Error("recusada");
        expect(r.caidos).toHaveLength(1);
        const { pedido, novo: outro } = r.caidos[0]!;
        expect(pedido).toMatchObject({ id: p.id, status: "substituida", motivoEncerramento: "chave_mudou", substituidaPor: outro!.id });
        expect(outro).toMatchObject({ status: "aberta", aprovacoes: [], expiraEm: p.expiraEm, payloadHash: p.payloadHash, liberacoesExigidas: 2 });
        expect(outro!.codigo).toMatch(/^[2-9A-HJKMNP-Z]{4}$/);
        expect(outro!.codigo).not.toBe(p.codigo);
        avancar(7 * HORA);
        expect(await chave(true)).toEqual({ ok: true, caidos: [] });
        expect(await status(outro!)).toBe("expirada");
      });

      it("mudar a chave usa os responsáveis relidos; pedido sem leitura nova mantém os seus", async () => {
        await chave(false);
        const p = await abrir();
        const q = await abrir();
        const r = await store.liberacao.definirChave(m.org, {
          ligada: true,
          operador: ref(m.operador),
          responsaveis: new Map([[p.id, [vaga(m.gerente)]]]),
        });
        if (!r.ok) throw new Error("recusada");
        const novoDe = (x: Pedido) => r.caidos.find((c) => c.pedido.id === x.id)!.novo!;
        expect(novoDe(p).responsaveis).toEqual([vaga(m.gerente)]);
        expect(novoDe(q).responsaveis).toEqual(q.responsaveis);
        expect(await libera(m.dono, novoDe(p))).toMatchObject({ tipo: "nao_encontrado" });
        const invalido = { ...vaga(m.gerente), nivelMinimo: 1 as never };
        await expect(
          store.liberacao.definirChave(m.org, { ligada: false, operador: ref(m.operador), responsaveis: new Map([[q.id, [invalido]]]) }),
        ).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
      });

      it("desligada: mesmas regras de valor, prazo e nível no Admin, e B2B parado", async () => {
        await chave(false);
        const p = await abrir({ payload: { valor: 50_000.01 } });
        expect(await admin(p, m.dono)).toEqual({ tipo: "sem_permissao" });
        expect(await admin(p, m.operador)).toMatchObject({ tipo: "falta_outra" });
        expect(await admin(p, m.operador)).toMatchObject({ tipo: "falta_outra", pedido: { aprovacoes: [{ via: "admin" }] } });
        expect((await store.liberacao.obterPedido(m.org, p.id))!.pedido.aprovacoes).toHaveLength(1);
        expect(await admin(p, m.consultor)).toMatchObject({ tipo: "liberado" });
        const b2b = await abrir({ motivo: "dupla_aprovacao_b2b", acaoIrreversivel: "confirmacao_pedido_b2b" });
        expect(await admin(b2b, m.operador)).toMatchObject({ tipo: "b2b_parado" });
        const vence = await abrir();
        avancar(12 * HORA);
        expect(await admin(vence, m.operador)).toMatchObject({ tipo: "encerrado", pedido: { status: "expirada" } });
        expect(await admin({ ...vence, id: randomUUID() }, m.operador)).toEqual({ tipo: "nao_encontrado" });
      });

      it("desligada: operador que liberou e saiu não conta, na 2ª liberação ou ao ser invalidado", async () => {
        await chave(false);
        const p = await abrir({ payload: { valor: 60_000 } });
        const q = await abrir({ payload: { valor: 61_000 } });
        await admin(p, m.operador);
        await admin(q, m.operador);
        semDerrubar();
        await store.updateUsuario(m.maxima, m.operador.usuarioId, { ativo: false });
        expect(await admin(p, m.consultor)).toMatchObject({ tipo: "encerrado", pedido: { motivoEncerramento: "responsavel_mudou" } });
        expect((await store.liberacao.invalidarPorPessoa(ref(m.operador))).map((c) => c.pedido.id)).toEqual([q.id]);
      });

      it("pedir a chave que já vale não mexe nos abertos", async () => {
        const p = await abrir();
        expect(await chave(true)).toEqual({ ok: true, caidos: [] });
        expect(await status(p)).toBe("aberta");
      });

      it("ligar exige dono e equipe Máxima com número verificado", async () => {
        await chave(false);
        await store.updateUsuario(m.org, m.dono.usuarioId, { telefoneWhatsapp: novoTelefone() });
        const falta = [{ motivo: "pessoa_nao_apta", papel: "dono", pessoa: ref(m.dono) }];
        expect(await store.liberacao.impedimentosParaLigar(m.org)).toEqual(falta);
        expect(await chave(true)).toEqual({ ok: false, impedimentos: falta });
        expect(await store.liberacao.impedimentosParaLigar(m.outraOrg)).toEqual([
          { motivo: "sem_responsavel", papel: "dono" },
          { motivo: "sem_responsavel", papel: "equipe_maxima" },
        ]);
        await expect(store.liberacao.definirChave(m.org, { ligada: true, operador: ref(m.dono) })).rejects.toMatchObject({ code: "NAO_AUTORIZADO" });
      });

      it("D09: editar a Ficha não muda a chave nem os responsáveis", async () => {
        const antes = await store.liberacao.lerConfiguracao(m.org);
        await store.updateOrganizacao(m.org, { parametrosMetodologia: { liberacao: { ligada: false }, meta: 1 } });
        expect(await store.liberacao.lerConfiguracao(m.org)).toEqual(antes);
      });
    });

    describe("cadastro com dois operadores", () => {
      const propor = (campos: object) =>
        store.liberacao.proporMudanca(m.org, {
          tipo: "telefone",
          usuarioId: m.dono.usuarioId,
          telefoneNovo: novoTelefone(),
          operador: m.operador.usuarioId,
          organizacaoDoOperador: m.maxima,
          justificativa: "troca de aparelho",
          ...campos,
        } as Parameters<typeof store.liberacao.proporMudanca>[1]);

      it("K06 e M01: troca de número exige 2 operadores, posse e 24 h, e derruba os pedidos na confirmação", async () => {
        const p = await abrir();
        const telefone = novoTelefone();
        const r = await provar(m.dono, telefone);
        expect(r).toMatchObject({ telefoneAntigo: m.dono.telefone, caidos: [{ pedido: { id: p.id, status: "substituida" }, novo: null }] });
        expect(r.provada).toMatchObject({ situacao: "aplicada" });
        expect(JSON.stringify(r.provada)).not.toContain(telefone);
        expect(await store.getUsuario(m.org, m.dono.usuarioId)).toMatchObject({ telefoneWhatsapp: telefone, telefoneVerificado: telefone });
        const novaTrava = await abrir();
        const comNovo = { ...m.dono, telefone };
        expect(await libera(m.dono, novaTrava)).toMatchObject({ tipo: "nao_encontrado" });
        expect(await libera(comNovo, novaTrava)).toMatchObject({ tipo: "nao_encontrado" });
        avancar(DIA);
        expect((await libera(comNovo, await abrir())).tipo).toBe("confirmar");
      });

      it("K08: quem propôs não confirma, e só operador da Máxima com Nível 4 participa", async () => {
        const mudanca = await propor({});
        await expect(store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.operador))).rejects.toMatchObject({ code: "APROVADOR_DUPLICADO" });
        await expect(store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.socio))).rejects.toMatchObject({ code: "NAO_AUTORIZADO" });
        await expect(propor({})).rejects.toMatchObject({ code: "CONFLITO" });
        for (const p of [m.dono, m.vaqueiro]) {
          const proposta = propor({ usuarioId: m.socio.usuarioId, operador: p.usuarioId, organizacaoDoOperador: p.organizationId });
          await expect(proposta).rejects.toMatchObject({ code: "NAO_AUTORIZADO" });
        }
        await expect(store.liberacao.cancelarMudanca(m.org, mudanca.id, ref(m.socio))).rejects.toMatchObject({ code: "NAO_AUTORIZADO" });
        expect((await store.liberacao.cancelarMudanca(m.org, mudanca.id, ref(m.consultor))).situacao).toBe("cancelada");
        await expect(store.liberacao.cancelarMudanca(m.org, mudanca.id, ref(m.consultor))).rejects.toMatchObject({ code: "CONFLITO" });
        await expect(store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.consultor))).rejects.toMatchObject({ code: "CONFLITO" });
        expect(await store.liberacao.listarMudancas(m.outraOrg)).toEqual([]);
      });

      it("posse: só o número novo, com o código certo e em até 24 h", async () => {
        const telefone = novoTelefone();
        const mudanca = await propor({ telefoneNovo: telefone });
        const r = await store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.consultor));
        const codigo = r.ok ? r.codigoDePosse! : "";
        expect(await store.liberacao.provarPosse({ telefone: m.dono.telefone, codigo })).toBeNull();
        expect(await store.liberacao.provarPosse({ telefone, codigo: "ZZZZZZ" })).toBeNull();
        avancar(DIA);
        expect(await store.liberacao.provarPosse({ telefone, codigo })).toBeNull();
        await store.liberacao.trabalhoDoRelogio(m.org);
        expect((await store.liberacao.listarMudancas(m.org)).find((x) => x.id === mudanca.id)).toMatchObject({ situacao: "expirada" });
        expect((await store.getUsuario(m.org, m.dono.usuarioId))!.telefoneWhatsapp).toBe(m.dono.telefone);
      });

      it("troca confirmada: o número antigo para na hora e a mesma mudança não se confirma de novo", async () => {
        const mudanca = await propor({});
        await store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.consultor));
        await expect(store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.consultor))).rejects.toMatchObject({ code: "CONFLITO" });
        expect(await libera(m.dono, await abrir())).toMatchObject({ tipo: "nao_encontrado" });
      });

      it("troca de número de quem é da Máxima derruba os pedidos das fazendas da Carteira", async () => {
        const p = await abrir({ auditorDivergiu: true, responsaveis: [vaga(m.consultor, { fase: "auditor" })] });
        const mudanca = await store.liberacao.proporMudanca(m.maxima, {
          tipo: "telefone",
          usuarioId: m.consultor.usuarioId,
          telefoneNovo: novoTelefone(),
          operador: m.operador.usuarioId,
          organizacaoDoOperador: m.maxima,
          justificativa: "troca de aparelho",
        });
        const r = await store.liberacao.confirmarMudanca(m.maxima, mudanca.id, ref(m.consultor));
        expect(r).toMatchObject({ ok: true, caidos: [{ pedido: { id: p.id } }] });
        expect(await status(p)).toBe("substituida");
      });

      it("A16: número ocupado depois da proposta impede a confirmação; depois dela, impede a posse", async () => {
        const [x, y] = [novoTelefone(), novoTelefone()];
        const ocupar = (telefoneWhatsapp: string) => store.createUsuario(m.outraOrg, { nome: "Chegou antes", telefoneWhatsapp });
        const a = await propor({ telefoneNovo: x });
        await ocupar(x);
        await expect(store.liberacao.confirmarMudanca(m.org, a.id, ref(m.consultor))).rejects.toMatchObject({ code: "CONFLITO" });
        const b = await propor({ telefoneNovo: y, usuarioId: m.socio.usuarioId });
        const r = await store.liberacao.confirmarMudanca(m.org, b.id, ref(m.consultor));
        await ocupar(y);
        await expect(store.liberacao.provarPosse({ telefone: y, codigo: r.ok ? r.codigoDePosse! : "" })).rejects.toMatchObject({ code: "CONFLITO" });
        expect((await store.getUsuario(m.org, m.socio.usuarioId))!.telefoneWhatsapp).toBe(m.socio.telefone);
      });

      it("posse não vale para cadastro desativado", async () => {
        const telefone = novoTelefone();
        const r = await store.liberacao.confirmarMudanca(m.org, (await propor({ telefoneNovo: telefone })).id, ref(m.consultor));
        await store.updateUsuario(m.org, m.dono.usuarioId, { ativo: false });
        expect(await store.liberacao.provarPosse({ telefone, codigo: r.ok ? r.codigoDePosse! : "" })).toBeNull();
      });

      it("A16: número de outra conta é recusado, com ou sem o 9º dígito e em qualquer Organização", async () => {
        const fim = String(randomInt(1e7)).padStart(7, "0");
        await store.createUsuario(m.outraOrg, { nome: "Sem nono", telefoneWhatsapp: `55998${fim}` });
        await expect(propor({ telefoneNovo: `559998${fim}` })).rejects.toMatchObject({ code: "CONFLITO" });
      });

      it("Nível 4: posse do número atual e 24 h antes de o Papel valer", async () => {
        const mudanca = await propor({ tipo: "nivel4", usuarioId: m.gerente.usuarioId, papelId: m.papeis.dono });
        const r = await store.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.consultor));
        const nivel = async () =>
          Math.max(...(await store.listPapeisDoUsuario(m.org, m.gerente.usuarioId)).map((p) => p.nivelPermissao));
        const provada = await store.liberacao.provarPosse({ telefone: m.gerente.telefone, codigo: r.ok ? r.codigoDePosse! : "" });
        expect(provada).toMatchObject({ situacao: "em_espera" });
        avancar(DIA - 1);
        await store.liberacao.trabalhoDoRelogio(m.org);
        expect(await nivel()).toBe(2);
        avancar(1);
        await store.liberacao.trabalhoDoRelogio(m.org);
        expect(await nivel()).toBe(4);
        await expect(propor({ tipo: "nivel4", papelId: m.papeis.gerente })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(propor({ tipo: "nivel4", carteiraDe: m.outraOrg })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
      });

      const elevar = async (p: Pessoa, campos: object) => {
        const mudanca = await store.liberacao.proporMudanca(p.organizationId, {
          tipo: "nivel4",
          usuarioId: p.usuarioId,
          operador: m.operador.usuarioId,
          organizacaoDoOperador: m.maxima,
          justificativa: "elevação de teste",
          ...campos,
        } as Parameters<typeof store.liberacao.proporMudanca>[1]);
        const r = await store.liberacao.confirmarMudanca(p.organizationId, mudanca.id, ref(m.consultor));
        return { mudanca, codigo: r.ok ? r.codigoDePosse! : "" };
      };

      it("Nível 4 pela Carteira: vale 24 h depois da posse", async () => {
        const { codigo } = await elevar(m.consultor, { carteiraDe: m.outraOrg });
        expect(await store.liberacao.provarPosse({ telefone: m.consultor.telefone, codigo })).toMatchObject({ situacao: "em_espera" });
        const alvos = async () => (await store.listCarteiraDoUsuario(m.maxima, m.consultor.usuarioId)).map((c) => c.targetOrganizationId);
        expect(await alvos()).toEqual([m.org]);
        avancar(DIA);
        await store.liberacao.trabalhoDoRelogio(m.maxima);
        expect((await alvos()).sort()).toEqual([m.org, m.outraOrg].sort());
      });

      it("Nível 4: quem já decide segue decidindo no nível atual durante a espera", async () => {
        const { codigo } = await elevar(m.gerente, { papelId: m.papeis.dono });
        await store.liberacao.provarPosse({ telefone: m.gerente.telefone, codigo });
        expect((await libera(m.gerente, await abrir({ responsaveis: [vaga(m.gerente)] }))).tipo).toBe("confirmar");
      });

      it("Nível 4: número trocado antes da posse invalida o código", async () => {
        const { codigo } = await elevar(m.gerente, { papelId: m.papeis.dono });
        await store.updateUsuario(m.org, m.gerente.usuarioId, { telefoneWhatsapp: novoTelefone() });
        expect(await store.liberacao.provarPosse({ telefone: m.gerente.telefone, codigo })).toBeNull();
      });

      it.each([
        ["o número muda", () => store.updateUsuario(m.org, m.gerente.usuarioId, { telefoneWhatsapp: novoTelefone() })],
        ["o cadastro é desativado", () => store.updateUsuario(m.org, m.gerente.usuarioId, { ativo: false })],
        ["o Papel deixa de ser Nível 4", () => store.updatePapel(m.org, m.papeis.dono, { nivelPermissao: 3 })],
      ])("Nível 4: se %s durante a espera, a mudança não vale", async (_, mudar) => {
        const { mudanca, codigo } = await elevar(m.gerente, { papelId: m.papeis.dono });
        expect(await store.liberacao.provarPosse({ telefone: m.gerente.telefone, codigo })).not.toBeNull();
        await mudar();
        avancar(DIA);
        await store.liberacao.trabalhoDoRelogio(m.org);
        expect((await store.liberacao.listarMudancas(m.org)).find((x) => x.id === mudanca.id)).toMatchObject({ situacao: "expirada" });
        expect((await store.listPapeisDoUsuario(m.org, m.gerente.usuarioId)).map((p) => p.id)).toEqual([m.papeis.gerente]);
      });

      it("K08: responsáveis e limite só mudam com 2 operadores, e derrubam os abertos", async () => {
        const p = await abrir();
        const r = await configurar({ limiteCentavos: 10 });
        expect(r).toMatchObject({ ok: true, codigoDePosse: null, caidos: [{ pedido: { id: p.id, motivoEncerramento: "regra_mudou" } }] });
        expect(await store.liberacao.lerConfiguracao(m.org)).toMatchObject({ ligada: true, limiteCentavos: 10, responsaveis: { dono: [ref(m.dono)] } });
        expect(await configurar({ responsaveis: { dono: [ref(m.vaqueiro)] } })).toMatchObject({ ok: false });
      });

      it("M04: invalidar por pessoa derruba os pedidos e as esperas dela, na hora", async () => {
        const [a, b] = [await abrir(), await abrir({ responsaveis: [vaga(m.socio)] })];
        await libera(m.dono, a);
        expect((await store.liberacao.invalidarPorPessoa(ref(m.dono))).map((c) => c.pedido.id)).toEqual([a.id]);
        // O primeiro SIM explica o que houve com o pedido e fecha a espera; nada é liberado.
        expect(await sim(m.dono)).toMatchObject({ tipo: "encerrado", pedido: { id: a.id, status: "substituida", aprovacoes: [] } });
        expect(await sim(m.dono)).toEqual({ tipo: "sem_espera" });
        expect(await status(b)).toBe("aberta");
      });
    });

    // Corridas entre achar e decidir: a operação confere de novo dentro da transação. O Postgres tem as suas no bloco final.
    describe.runIf(nome.startsWith("InMemory"))("conferido de novo na transação", () => {
      const rodar = <T>(operacao: (l: Livro) => T) => motorEmUso.atual!.rodar(m.org, {}, operacao);

      it("D05: conteúdo guardado diferente da impressão derruba o pedido no SIM", async () => {
        const p = await abrir();
        await libera(m.dono, p);
        await rodar((l) => void l.pedidos.mudar(l.pedidos.obter(p.id)!, { payload: { valor: 999 } }));
        expect(await sim(m.dono)).toMatchObject({ tipo: "encerrado", pedido: { status: "substituida", motivoEncerramento: "conteudo_mudou" } });
      });

      it("código que não é mais o do pedido", async () => {
        const p = await abrir();
        expect(await rodar((l) => op.registrarLibera(l, p.id, { ...cmd(m.dono, p), codigo: "ZZZZ" }))).toEqual({ recusa: "codigo_desconhecido" });
      });

      it("motivo que já foi recebido ou venceu", async () => {
        const esperar = async () => {
          await nega(m.dono, await abrir());
          return (await motorEmUso.atual!.esperasDaPessoa(ref(m.dono), "motivo")).at(-1)!.id;
        };
        const gravar = (id: string) => rodar((l) => op.registrarMotivo(l, id, ref(m.dono), "caro"));
        const a = await esperar();
        expect(await gravar(a)).toMatchObject({ motivo: "caro" });
        expect(await gravar(a)).toBeNull();
        const b = await esperar();
        avancar(10 * MIN);
        expect(await gravar(b)).toBeNull();
      });

      it("posse já provada ou vinda de outro número", async () => {
        const telefone = novoTelefone();
        const { id } = await store.liberacao.proporMudanca(m.org, {
          tipo: "telefone",
          usuarioId: m.dono.usuarioId,
          telefoneNovo: telefone,
          operador: m.operador.usuarioId,
          organizacaoDoOperador: m.maxima,
          justificativa: "troca de aparelho",
        });
        const r = await store.liberacao.confirmarMudanca(m.org, id, ref(m.consultor));
        const provar = (numero: string) => rodar((l) => op.provarPosse(l, id, numero, r.ok ? r.codigoDePosse! : ""));
        expect(await provar(m.dono.telefone)).toBeNull();
        expect(await provar(telefone)).toMatchObject({ situacao: "aplicada" });
        expect(await provar(telefone)).toBeNull();
      });
    });

    it("L01: nada de uma Organização aparece ou muda por outra", async () => {
      const p = await abrir();
      expect(await store.liberacao.obterPedido(m.outraOrg, p.id)).toBeNull();
      expect(await store.liberacao.listarPedidos(m.outraOrg)).toEqual([]);
      expect(await store.liberacao.reservarAviso(m.outraOrg, p.id, m.dono.usuarioId, "aviso")).toBe(false);
      await liberar(m.dono, p);
      expect(await store.liberacao.reservarExecucao(m.outraOrg, p.id, relogio)).toBeNull();
      expect(await reservar(p)).not.toBeNull();
      expect(await store.liberacao.finalizarExecucao(m.outraOrg, p.id, { situacao: "concluido" })).toBe(false);
      expect(await store.liberacao.trabalhoDoRelogio(randomUUID())).toEqual([]);
    });
  });
}

contrato("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now }));

it("memória: se a operação falha, nada fica gravado", async () => {
  relogio = INICIO;
  const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now });
  const m = await semear(store);
  forcados.length = 0;
  const novo: NovoPedido = {
    workflowRunId: "r",
    agentId: "agente",
    motivo: "violacao_margem_minima",
    resumo: "Pedido de teste",
    ferramenta: "f",
    payload: {},
    campoValor: null,
    auditorDivergiu: false,
    responsaveis: [],
    apresentacao: {},
    solicitante: null,
    origem: "rotina",
  };
  forcados.push(...indicesDe("3B3B"));
  await store.liberacao.abrirPedido(m.org, novo);
  forcados.push(...indicesDe("3B3B".repeat(5)));
  await expect(store.liberacao.abrirPedido(m.org, { ...novo, payload: { a: 1 } })).rejects.toMatchObject({ code: "CONFLITO" });
  expect(await store.liberacao.listarPedidos(m.org)).toHaveLength(1);
});

describe("memória: conteúdo guardado diferente da impressão", () => {
  const preparar = async () => {
    relogio = INICIO;
    forcados.length = 0;
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now });
    const m = await semear(store);
    const { pedido } = await store.liberacao.abrirPedido(m.org, {
      workflowRunId: "r",
      agentId: "agente",
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "pagamento_bancario",
      resumo: "Pedido de teste",
      ferramenta: "f",
      payload: { valor: 10 },
      campoValor: "valor",
      auditorDivergiu: false,
      responsaveis: [],
      apresentacao: {},
      solicitante: null,
      origem: "rotina",
    });
    const trocar = () =>
      motorEmUso.atual!.rodar(m.org, {}, (l) => {
        l.pedidos.mudar(l.pedidos.obter(pedido.id)!, { payload: { valor: 999 } });
      });
    const operador = { organizationId: m.maxima, usuarioId: m.operador.usuarioId };
    const decidir = () => store.liberacao.decidirPeloAdmin(m.org, { pedidoId: pedido.id, operador, decisao: "aprovada" });
    return { store, m, pedido, trocar, decidir };
  };

  it("D05: a decisão derruba o pedido", async () => {
    const { trocar, decidir } = await preparar();
    await trocar();
    expect(await decidir()).toMatchObject({ tipo: "encerrado", pedido: { status: "substituida", motivoEncerramento: "conteudo_mudou" } });
  });

  it("D05: já liberado, não executa", async () => {
    const { store, m, pedido, trocar, decidir } = await preparar();
    expect(await decidir()).toMatchObject({ tipo: "liberado" });
    await trocar();
    expect(await store.liberacao.reservarExecucao(m.org, pedido.id, new Date(relogio.getTime() + MIN))).toMatchObject({
      tipo: "encerrada",
      execucao: { situacao: "falhou", resultado: "conteudo_nao_confere" },
    });
  });
});

it("L02: a 0015 não apaga nem reescreve dados e não dá DELETE ao runtime", () => {
  const sql = readFileSync(new URL("../../drizzle/0015_liberacao.sql", import.meta.url), "utf8").replace(/--.*$/gm, "");
  expect(sql).not.toMatch(/DROP (TABLE|COLUMN|POLICY|TRIGGER)|TRUNCATE|DELETE FROM|^\s*UPDATE |RENAME|ALTER COLUMN|SECURITY DEFINER/im);
  expect(sql.match(/DROP CONSTRAINT \w+/g)).toEqual(["DROP CONSTRAINT telas_vermelhas_status_check"]);
  expect(sql.match(/GRANT [^;]*;/g)).toHaveLength(1);
  expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE ON\s/);
  expect(sql.match(/ADD COLUMN [^,;]*NOT NULL/g)).toBeNull();
});

const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
describe.skipIf(!PG_URL)("Postgres real", () => {
  let pool: pg.Pool;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: PG_URL });
    const client = await pool.connect();
    try {
      await runMigrations(client);
    } finally {
      client.release();
    }
  });
  afterAll(async () => {
    await pool?.end();
  });
  const instancia = () => new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, now, cadastroInicial: true });
  contrato("PostgresGovernanceStore", instancia);

  describe("só o banco prova", () => {
    let a: PostgresGovernanceStore;
    let b: PostgresGovernanceStore;
    let m: Mundo;
    let pedido: Pedido;
    const ref = ({ organizationId, usuarioId }: RefPessoa): RefPessoa => ({ organizationId, usuarioId });
    const novo = (campos: Partial<NovoPedido> = {}): NovoPedido => ({
      workflowRunId: `run-${randomUUID()}`,
      agentId: "agente-teste",
      motivo: "acao_irreversivel_hitl",
      acaoIrreversivel: "pagamento_bancario",
      resumo: "Pagar título de teste",
      ferramenta: "pagar_titulo",
      payload: { valor: 60_000, id: randomUUID() },
      campoValor: "valor",
      referencia: randomUUID(),
      auditorDivergiu: false,
      responsaveis: [m.dono, m.socio].map((p) => ({ ...ref(p), fase: "cliente", nivelMinimo: 4, superior: false })),
      apresentacao: {},
      solicitante: ref(m.vaqueiro),
      origem: "privado",
      ...campos,
    });
    const cmd = (p: Pessoa, codigo = pedido.codigo) => ({ pessoa: ref(p), telefone: p.telefone, codigo });
    const lease = () => new Date(relogio.getTime() + 5 * MIN);
    /** Como o runtime: papel `maxima_app` e uma Organização no contexto. */
    const comoRuntime = async <T>(org: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> => {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("set local role maxima_app");
        await c.query("select set_config('app.current_organization_id', $1, true)", [org]);
        return await fn(c);
      } finally {
        await c.query("rollback");
        c.release();
      }
    };

    beforeEach(async () => {
      relogio = INICIO;
      forcados.length = 0;
      [a, b] = [instancia(), instancia()];
      m = await semear(a);
      // Atalho de cadastro: o fluxo de posse já é provado no contrato.
      for (const p of [m.dono, m.socio, m.consultor]) {
        await pool.query("update public.usuarios set telefone_verificado = $2, telefone_verificado_em = $3, elegivel_em = $3 where id = $1", [
          p.usuarioId,
          p.telefone,
          INICIO,
        ]);
      }
      const mudanca = await a.liberacao.proporMudanca(m.org, {
        tipo: "configuracao",
        configuracao: { responsaveis: { dono: [ref(m.dono)], equipe_maxima: [ref(m.consultor)] } },
        operador: m.operador.usuarioId,
        organizacaoDoOperador: m.maxima,
        justificativa: "regras de teste",
      });
      await a.liberacao.confirmarMudanca(m.org, mudanca.id, ref(m.consultor));
      expect(await a.liberacao.definirChave(m.org, { ligada: true, operador: ref(m.operador) })).toEqual({ ok: true, caidos: [] });
      pedido = (await a.liberacao.abrirPedido(m.org, novo())).pedido;
    });

    it("F08: dois SIM no mesmo instante, em duas instâncias, contam 2 pessoas e executam 1 vez", async () => {
      await a.liberacao.registrarLibera(cmd(m.dono));
      await b.liberacao.registrarLibera(cmd(m.socio));
      const rs = await Promise.all([a.liberacao.confirmarSim(cmd(m.dono)), b.liberacao.confirmarSim(cmd(m.socio))]);
      expect(rs.map((r) => r.tipo).sort()).toEqual(["falta_outra", "liberado"]);
      expect((await a.liberacao.obterPedido(m.org, pedido.id))!.pedido.aprovacoes).toHaveLength(2);
      const reservas = await Promise.all([a, b, a, b].map((s) => s.liberacao.reservarExecucao(m.org, pedido.id, lease())));
      expect(reservas.filter(Boolean)).toHaveLength(1);
    });

    it("G02 e G13: o mesmo SIM em duas instâncias decide 1 vez, inclusive depois de reiniciar", async () => {
      const p = (await a.liberacao.abrirPedido(m.org, novo({ payload: { valor: 10 } }))).pedido;
      await a.liberacao.registrarLibera(cmd(m.dono, p.codigo));
      const rs = await Promise.all([a, b].map((s) => s.liberacao.confirmarSim(cmd(m.dono, p.codigo))));
      expect(rs.map((r) => r.tipo).sort()).toEqual(["encerrado", "liberado"]);
      expect(await a.liberacao.reservarExecucao(m.org, p.id, lease())).toMatchObject({ tipo: "executar" });
      const reiniciada = instancia();
      expect(await reiniciada.liberacao.confirmarSim(cmd(m.dono, p.codigo))).toMatchObject({ tipo: "encerrado" });
      expect(await reiniciada.liberacao.reservarExecucao(m.org, p.id, lease())).toBeNull();
      const { rows } = await pool.query("select count(*)::int as n from public.liberacao_execucoes where pedido_id = $1", [p.id]);
      expect(rows[0].n).toBe(1);
    });

    it("G12: a mesma liberação não é usada duas vezes, nem forçando no banco", async () => {
      await a.liberacao.registrarLibera(cmd(m.dono));
      await a.liberacao.confirmarSim(cmd(m.dono));
      await a.liberacao.registrarLibera(cmd(m.socio));
      await a.liberacao.confirmarSim(cmd(m.socio));
      const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? a : b).liberacao.reservarExecucao(m.org, pedido.id, lease())));
      expect(rs.filter(Boolean)).toHaveLength(1);
      await expect(
        pool.query(
          "insert into public.liberacao_execucoes (organization_id, pedido_id, situacao, iniciada_em, lease_ate) values ($1, $2, 'executando', $3, $3)",
          [m.org, pedido.id, INICIO],
        ),
      ).rejects.toMatchObject({ code: "23505" });
    });

    it("E04: duas instâncias do relógio no mesmo minuto reservam 1 lembrete", async () => {
      await a.liberacao.reservarAviso(m.org, pedido.id, m.dono.usuarioId, "aviso");
      avancar(HORA);
      const trabalho = await Promise.all([a, b].map((s) => s.liberacao.trabalhoDoRelogio(m.org)));
      for (const t of trabalho) expect(t.map((i) => i.tipo)).toContain("lembrete");
      const rs = await Promise.all([a, b, a, b].map((s) => s.liberacao.reservarAviso(m.org, pedido.id, m.dono.usuarioId, "lembrete")));
      expect(rs.filter(Boolean)).toHaveLength(1);
    });

    it("E14: o mesmo pedido aberto ao mesmo tempo em duas instâncias nasce 1 vez", async () => {
      const entrada = novo();
      const rs = await Promise.all([a, b].map((s) => s.liberacao.abrirPedido(m.org, entrada)));
      expect(rs.map((r) => r.reutilizado).sort()).toEqual([false, true]);
      expect(rs[0]!.pedido.id).toBe(rs[1]!.pedido.id);
    });

    it("C11: SIM durante uma desativação ainda não gravada espera por ela e não decide", async () => {
      const p = (await a.liberacao.abrirPedido(m.org, novo({ payload: { valor: 10 } }))).pedido;
      await a.liberacao.registrarLibera(cmd(m.dono, p.codigo));
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("update public.usuarios set ativo = false where id = $1", [m.dono.usuarioId]);
        const decisao = a.liberacao.confirmarSim(cmd(m.dono, p.codigo));
        expect(await Promise.race([decisao, new Promise((r) => setTimeout(() => r("esperando"), 300))])).toBe("esperando");
        await c.query("commit");
        expect(await decisao).toMatchObject({ tipo: "nao_encontrado" });
      } finally {
        await c.query("rollback");
        c.release();
      }
      expect((await a.liberacao.obterPedido(m.org, p.id))!.pedido.status).toBe("aberta");
    });

    it("D05: conteúdo mudado por fora do sistema não é liberado nem executado", async () => {
      const p = (await a.liberacao.abrirPedido(m.org, novo({ payload: { valor: 10 } }))).pedido;
      const q = (await a.liberacao.abrirPedido(m.org, novo({ payload: { valor: 11 } }))).pedido;
      // Organização que decide pelo Admin.
      await a.createCarteira(m.maxima, { usuarioId: m.operador.usuarioId, targetOrganizationId: m.outraOrg, nivelPermissao: 4 });
      const r = (await a.liberacao.abrirPedido(m.outraOrg, novo({ payload: { valor: 12 }, responsaveis: [], solicitante: null }))).pedido;
      for (const x of [p, q]) await a.liberacao.registrarLibera(cmd(m.dono, x.codigo));
      expect(await a.liberacao.confirmarSim(cmd(m.dono, q.codigo))).toMatchObject({ tipo: "liberado" });
      const c = await pool.connect();
      try {
        // Só um superusuário consegue: desliga a trigger nesta transação.
        await c.query("begin");
        await c.query("set local session_replication_role = replica");
        await c.query("update public.telas_vermelhas set payload_executor = '{\"valor\": 999}' where id = any($1)", [[p.id, q.id, r.id]]);
        await c.query("commit");
      } finally {
        c.release();
      }
      expect(await a.liberacao.confirmarSim(cmd(m.dono, p.codigo))).toMatchObject({ tipo: "encerrado", pedido: { status: "substituida" } });
      expect(await a.liberacao.reservarExecucao(m.org, q.id, lease())).toMatchObject({ tipo: "encerrada", execucao: { resultado: "conteudo_nao_confere" } });
      expect(await b.liberacao.decidirPeloAdmin(m.outraOrg, { pedidoId: r.id, operador: ref(m.operador), decisao: "aprovada" })).toMatchObject({
        tipo: "encerrado",
        pedido: { status: "substituida", motivoEncerramento: "conteudo_mudou" },
      });
    });

    it("L01: RLS forçada, sem DELETE, e outra Organização não lê nem grava nas tabelas novas", async () => {
      await a.liberacao.registrarLibera(cmd(m.dono));
      await a.liberacao.reservarAviso(m.org, pedido.id, m.dono.usuarioId, "aviso");
      const tabelas = ["liberacao_esperas", "liberacao_execucoes", "liberacao_avisos", "liberacao_tentativas", "mudancas_cadastro"];
      const { rows } = await pool.query(
        `select c.relname, c.relrowsecurity and c.relforcerowsecurity as rls, has_table_privilege('maxima_app', c.oid, 'DELETE') as apaga
           from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = any($1)`,
        [tabelas],
      );
      expect(rows).toHaveLength(tabelas.length);
      for (const r of rows) expect(r, r.relname).toMatchObject({ rls: true, apaga: false });
      for (const t of tabelas) {
        const n = await comoRuntime(m.outraOrg, async (c) => (await c.query(`select count(*)::int as n from public.${t}`)).rows[0].n);
        expect(n, t).toBe(0);
      }
      expect(await comoRuntime(m.org, async (c) => (await c.query("select count(*)::int as n from public.liberacao_esperas")).rows[0].n)).toBe(1);
      await expect(
        comoRuntime(m.outraOrg, (c) =>
          c.query("insert into public.liberacao_tentativas (organization_id, pessoa_id, criada_em) values ($1, $2, $3)", [
            m.org,
            m.dono.usuarioId,
            INICIO,
          ]),
        ),
      ).rejects.toMatchObject({ code: "42501" });
    });

    it("L01: a Organização da Máxima lê as esperas dos seus em outras fazendas, mas não grava nelas", async () => {
      const p = (
        await a.liberacao.abrirPedido(
          m.org,
          novo({ auditorDivergiu: true, responsaveis: [{ ...ref(m.consultor), fase: "auditor", nivelMinimo: 2, superior: false }] }),
        )
      ).pedido;
      await a.liberacao.registrarLibera(cmd(m.dono));
      expect(await a.liberacao.registrarLibera(cmd(m.consultor, p.codigo))).toMatchObject({ tipo: "confirmar" });
      const r = await comoRuntime(m.maxima, async (c) => ({
        lidas: (await c.query("select pessoa_id from public.liberacao_esperas")).rows,
        mudadas: (await c.query("update public.liberacao_esperas set encerrada_em = now()")).rowCount,
      }));
      expect(r).toEqual({ lidas: [{ pessoa_id: m.consultor.usuarioId }], mudadas: 0 });
      expect(await a.liberacao.confirmarSim({ ...cmd(m.consultor), codigo: null })).toMatchObject({ tipo: "liberado" });
    });

    it("L02: a versão publicada continua abrindo e decidindo a trava antiga, e não decide pedido", async () => {
      const gravar = "update public.telas_vermelhas set status = $2, aprovacoes = $3::jsonb, atualizado_em = now() where id = $1";
      const aprovacao = JSON.stringify([
        { userId: m.dono.usuarioId, organizationId: m.org, decisao: "aprovada", nivelPermissaoEfetivo: 4, decididoEm: INICIO.toISOString() },
      ]);
      await comoRuntime(m.org, async (c) => {
        const { rows } = await c.query(
          `insert into public.telas_vermelhas (organization_id, workflow_run_id, agent_id, motivo, resumo)
           values ($1, 'run-antiga', 'agente', 'violacao_margem_minima', 'Trava antiga') returning id, codigo`,
          [m.org],
        );
        expect(rows[0].codigo).toBeNull();
        expect((await c.query(gravar, [rows[0].id, "aprovada", aprovacao])).rowCount).toBe(1);
      });
      await expect(comoRuntime(m.org, (c) => c.query(gravar, [pedido.id, "aprovada", aprovacao]))).rejects.toMatchObject({ code: "23514" });
      expect((await a.liberacao.obterPedido(m.org, pedido.id))!.pedido.status).toBe("aberta");
    });

    it.each(["aprovada", "rejeitada", "expirada", "substituida"])("L03: %s não volta a aberta", async (final) => {
      await pool.query("update public.telas_vermelhas set status = $2 where id = $1", [pedido.id, final]);
      await expect(pool.query("update public.telas_vermelhas set status = 'aberta' where id = $1", [pedido.id])).rejects.toMatchObject({
        code: "23514",
      });
    });

    it("L04: uma espera aberta por pedido, pessoa e tipo, e código aberto único entre Organizações", async () => {
      await a.liberacao.registrarLibera(cmd(m.dono));
      await expect(
        pool.query(
          `insert into public.liberacao_esperas (organization_id, pedido_id, pessoa_id, pessoa_organization_id, tipo, criada_em, expira_em)
           values ($1, $2, $3, $1, 'confirmar', $4, $4)`,
          [m.org, pedido.id, m.dono.usuarioId, INICIO],
        ),
      ).rejects.toMatchObject({ code: "23505" });
      await expect(
        pool.query(
          `insert into public.telas_vermelhas (organization_id, workflow_run_id, agent_id, motivo, resumo, codigo, payload_hash,
             valor_situacao, fase, responsaveis, lembrete_em, subida_em, expira_em)
           values ($1, 'r', 'agente', 'violacao_margem_minima', 'Repetido', $2, 'x', 'ilegivel', 'cliente', '[]', $3, $3, $3)`,
          [m.outraOrg, pedido.codigo, INICIO],
        ),
      ).rejects.toMatchObject({ code: "23P01" });
    });

    it.each([
      ["codigo", "'ZZZZ'"],
      ["payload_hash", "'outro'"],
      ["payload_executor", "'{}'::jsonb"],
      ["valor_centavos", "1"],
      ["required_approvers", "1"],
      ["responsaveis", "'[]'::jsonb"],
      ["resumo", "'Outro resumo'"],
      ["expira_em", "now() + interval '9 days'"],
    ])("L05: %s não muda nem com o pedido aberto", async (coluna, valor) => {
      await expect(pool.query(`update public.telas_vermelhas set ${coluna} = ${valor} where id = $1`, [pedido.id])).rejects.toMatchObject({
        code: "23514",
      });
    });

    it("L05: depois de decidido, nem as aprovações mudam", async () => {
      await a.liberacao.negar(cmd(m.dono));
      await expect(pool.query("update public.telas_vermelhas set aprovacoes = '[]'::jsonb where id = $1", [pedido.id])).rejects.toMatchObject({
        code: "23514",
      });
    });

    it("mudança sem segundo operador diferente é recusada pelo banco", async () => {
      const inserir = (confirmadaPor: string | null) =>
        pool.query(
          `insert into public.mudancas_cadastro (organization_id, tipo, situacao, justificativa, proposta_por, confirmada_por, criada_em, encerrada_em)
           values ($1, 'configuracao', 'aplicada', 'teste', $2, $3, $4, $4)`,
          [m.org, m.operador.usuarioId, confirmadaPor, INICIO],
        );
      await expect(inserir(null)).rejects.toMatchObject({ code: "23514" });
      await expect(inserir(m.operador.usuarioId)).rejects.toMatchObject({ code: "23514" });
    });
  });
});
