/**
 * Decisão pela rota do Admin com o executor de verdade, em duas instâncias (item 29); pedido sem segunda pessoa
 * (item 12) e quem pediu liberando o próprio pedido (item 28).
 */
import type { Pedido, StatusPedido } from "@maxima/governance-db";
import { hashPayload } from "@maxima/tool-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { abrirPedidosDoTurno } from "../liberacao/abrir.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { AGENTE, as, codigoEm, montarSemana, now, type Pessoa, type Semana } from "./semana-harness.js";

const PEDIR = (titulo: string, valor: string) => `Max, conta a pagar da fazenda: pagar o título ${titulo} de R$ ${valor} para Fornecedor Exemplo.`;

emCadaStore(
  "liberação pelo Admin no servidor",
  (novoAmbiente) => {
    let s: Semana;
    beforeEach(async () => {
      for (const nivel of ["log", "info", "warn", "error"] as const) vi.spyOn(console, nivel).mockImplementation(() => undefined);
      as("2027-02-25", "09:00");
      s = await montarSemana((await novoAmbiente()).stores);
      // Números verificados e envio valendo: se nada sai, é por causa da chave.
      for (const p of [s.dono, s.socia, s.gerente, s.operador1]) await s.verificar(p);
      as("2027-02-26", "10:00");
      await s.configurarResponsaveis();
      await s.ligarEnvio();
      as("2027-03-01", "09:00");
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await s.parar();
    });

    interface Opcoes {
      titulo?: string;
      quem?: Pessoa;
      divergente?: boolean;
      b2b?: boolean;
    }
    const abrir = async (valor: number, { titulo = "TIT-1", quem = s.escritorio, divergente = false, b2b = false }: Opcoes = {}): Promise<Pedido> => {
      const payload = { valor, titulo, favorecido: "Fornecedor Exemplo" };
      const daFazenda = quem.org === s.org;
      const [aberta] = await abrirPedidosDoTurno(s.store, {
        contexto: {
          correlationId: `turno-${titulo}`,
          organizationId: quem.org,
          organizationSlug: "teste",
          organizationTipo: daFazenda ? "cliente" : "interna",
          targetOrganizationId: daFazenda ? null : s.org,
          userId: quem.id,
          userName: quem.nome,
          channelType: "whatsapp_dm",
          groupId: null,
          unitId: null,
          papeis: [],
          maxNivelPermissao: 4,
          unitScopes: [],
          costCenterScopes: [],
          carteira: [],
        },
        runId: `run-${titulo}`,
        agentId: AGENTE,
        sopId: null,
        duplaAprovacao: b2b,
        validacao: {
          irreversibleAction: "pagamento_bancario",
          violations: [],
          hitlRequests: [
            {
              agentId: AGENTE,
              toolId: "erp_pagar_titulo",
              toolKey: "erp",
              acaoIrreversivel: "pagamento_bancario",
              payload,
              payloadHash: hashPayload(payload),
              organizationId: s.org,
            },
          ],
        },
        auditoria: { divergente, divergencias: divergente ? ["valor diferente da nota"] : [], parecer: divergente ? "conferir" : "" },
        executorText: "Preparei o pagamento.",
        toolLog: [],
      });
      return aberta!.pedido;
    };
    const decidir = (p: Pedido, quem = s.operador1, em = s.a) => em.admin(quem, "POST", s.naOrg(`/liberacoes/${p.id}/decidir`), { decisao: "aprovada" });
    const ver = (p: Pedido) => s.ok(s.b.admin(s.operador2, "GET", s.naOrg(`/liberacoes/${p.id}`)));
    const guardado = async (p: Pedido) => (await s.store.liberacao.obterPedido(s.org, p.id))!;
    const situacao = async (p: Pedido): Promise<StatusPedido> => (await guardado(p)).pedido.status;
    /** Nada saiu no WhatsApp desde `antes`, nem depois de o relógio passar nas duas instâncias. */
    const nadaSaiu = async (antes: number) => {
      await s.ticks();
      expect(s.livro.slice(antes)).toEqual([]);
    };

    it("caso:K02 pedido da conversa: uma pessoa libera, o sistema recebe uma vez e nenhum aviso de liberação sai", async () => {
      const respostas = await s.diz(s.escritorio, PEDIR("TIT-1", "900,00"));
      expect(respostas.every((x) => x.para === s.escritorio.telefone)).toBe(true);
      const [aberto] = await s.store.liberacao.listarPedidos(s.org, { status: "aberta" });
      const antes = s.livro.length;
      await nadaSaiu(antes);
      expect(s.erp.chamadas).toEqual([]);
      expect(await decidir(aberto!.pedido)).toMatchObject({ status: 200, corpo: { situacao: "executado", resultado: "P-1", liberacoes: 1 } });
      expect(s.erp.chamadas).toEqual([{ valor: 900, titulo: "TIT-1", favorecido: "Fornecedor Exemplo" }]);
      expect((await decidir(aberto!.pedido, s.operador2, s.b)).status).toBe(409);
      await nadaSaiu(antes);
      expect(s.erp.chamadas).toHaveLength(1);
    });

    it("caso:K02 acima do limite: a mesma pessoa conta uma vez, e a segunda completa", async () => {
      const antes = s.livro.length;
      const p = await abrir(60_000);
      for (const em of [s.a, s.b]) {
        expect(await decidir(p, s.operador1, em)).toMatchObject({ status: 200, corpo: { situacao: "parcial", liberacoes: 1, liberacoesExigidas: 2 } });
      }
      await nadaSaiu(antes);
      expect(s.erp.chamadas).toEqual([]);
      expect(await decidir(p, s.operador2, s.b)).toMatchObject({ status: 200, corpo: { situacao: "executado", liberacoes: 2 } });
      expect(s.erp.chamadas).toHaveLength(1);
      await nadaSaiu(antes);
    });

    it("caso:K02 cliques juntos nas duas instâncias, com o relógio passando: cada pedido executa uma vez", async () => {
      const antes = s.livro.length;
      for (let i = 1; i <= 5; i++) {
        const um = await abrir(900, { titulo: `UM-${i}` });
        const cliques = await Promise.all([decidir(um, s.operador1, s.a), decidir(um, s.operador2, s.b), s.ticks()]);
        expect([cliques[0].status, cliques[1].status].sort()).toEqual([200, 409]);
        const dois = await abrir(60_000, { titulo: `DOIS-${i}` });
        const juntos = await Promise.all([decidir(dois, s.operador1, s.a), decidir(dois, s.operador2, s.b), s.ticks()]);
        expect([juntos[0].status, juntos[1].status]).toEqual([200, 200]);
        for (const p of [um, dois]) expect((await guardado(p)).execucao).toMatchObject({ situacao: "concluido" });
      }
      expect(s.erp.chamadas.map((c) => c.titulo).sort()).toEqual([1, 2, 3, 4, 5].flatMap((i) => [`DOIS-${i}`, `UM-${i}`]).sort());
      await nadaSaiu(antes);
    });

    it("caso:D05 conteúdo que mudou: o pedido antigo não vale mais, e só o novo executa", async () => {
      const antes = s.livro.length;
      const antigo = await abrir(60_000);
      await decidir(antigo);
      const novo = await abrir(61_000);
      expect((await decidir(antigo, s.operador2, s.b)).status).toBe(409);
      expect(await ver(antigo)).toMatchObject({ situacao: "substituido", acoes: { decidir: { pode: false } } });
      expect(await ver(novo)).toMatchObject({ situacao: "aguardando", liberacoes: 0 });
      expect(s.erp.chamadas).toEqual([]);
      await decidir(novo);
      await decidir(novo, s.operador2, s.b);
      expect(s.erp.chamadas).toEqual([{ valor: 61_000, titulo: "TIT-1", favorecido: "Fornecedor Exemplo" }]);
      await nadaSaiu(antes);
    });

    it("prazo vencido: ninguém libera mais, antes ou depois de o relógio passar", async () => {
      const antes = s.livro.length;
      const [p, q] = [await abrir(60_000), await abrir(900, { titulo: "TIT-2" })];
      await decidir(p);
      as("2027-03-01", "21:00");
      expect(await ver(p)).toMatchObject({ situacao: "vencido", acoes: { decidir: { pode: false } } });
      expect((await decidir(p, s.operador2, s.b)).status).toBe(409);
      await s.ticks();
      expect((await decidir(q)).status).toBe(409);
      expect([await situacao(p), await situacao(q)]).toEqual(["expirada", "expirada"]);
      expect(s.erp.chamadas).toEqual([]);
      await nadaSaiu(antes);
    });

    it("discordância do auditor resolvida no Admin: nasce o pedido do cliente, e só ele executa", async () => {
      const antes = s.livro.length;
      const p = await abrir(60_000, { divergente: true });
      expect(await ver(p)).toMatchObject({ fase: "auditor", liberacoesExigidas: 1 });
      const cliques = await Promise.all([decidir(p, s.operador1, s.a), decidir(p, s.operador2, s.b)]);
      expect(cliques.map((r) => r.status).sort()).toEqual([200, 409]);
      await s.ticks();
      expect(s.erp.chamadas).toEqual([]);
      const abertos = await s.store.liberacao.listarPedidos(s.org, { status: "aberta" });
      expect(abertos).toHaveLength(1);
      const cliente = abertos[0]!.pedido;
      expect(cliente).toMatchObject({ fase: "cliente", pedidoAnteriorId: p.id, payload: p.payload, liberacoesExigidas: 2, aprovacoes: [] });
      expect(await ver(p)).toMatchObject({ situacao: "substituido" });
      // Quem resolveu a discordância começa do zero no pedido do cliente.
      await decidir(cliente);
      expect(s.erp.chamadas).toEqual([]);
      expect(await decidir(cliente, s.operador2, s.b)).toMatchObject({ corpo: { situacao: "executado" } });
      expect(s.erp.chamadas).toHaveLength(1);
      await nadaSaiu(antes);
    });

    it("caso:F09 pedido entre fazenda e fábrica espera a chave; ligada, cada lado libera no WhatsApp", async () => {
      const antes = s.livro.length;
      const p = await abrir(900, { b2b: true });
      expect(await ver(p)).toMatchObject({ b2b: true, acoes: { decidir: { pode: false } } });
      for (const [quem, em] of [[s.operador1, s.a], [s.operador2, s.b]] as const) expect((await decidir(p, quem, em)).status).toBe(409);
      expect((await guardado(p)).pedido).toMatchObject({ status: "aberta", aprovacoes: [] });
      await nadaSaiu(antes);

      await s.ligarLiberacao();
      const aviso = s.livro.slice(antes).find((x) => x.para === s.dono.telefone && x.texto.includes("LIBERA"));
      const codigo = codigoEm(aviso);
      expect(await situacao(p)).toBe("substituida");
      for (const quem of [s.dono, s.operador1]) {
        expect(s.erp.chamadas).toEqual([]);
        await s.diz(quem, `LIBERA ${codigo}`);
        await s.diz(quem, "SIM");
      }
      expect(s.erp.chamadas).toHaveLength(1);
    });

    it("caso:F07 sem segunda pessoa: aparece como sem responsável, não executa e vence", async () => {
      for (const p of [s.socia, s.gerente, s.escritorio]) await s.store.updateUsuario(s.org, p.id, { ativo: false });
      await s.mudar(s.org, {
        tipo: "configuracao",
        responsaveis: {
          dono: [{ organizationId: s.org, usuarioId: s.dono.id }],
          segunda_pessoa: [],
          gerente: [],
          equipe_maxima: [{ organizationId: s.maxima, usuarioId: s.operador1.id }],
        },
      });
      await s.ligarLiberacao();
      const p = await abrir(60_000, { quem: s.vaqueiro });
      expect(p).toMatchObject({ liberacoesExigidas: 2, responsaveis: [{ usuarioId: s.dono.id }] });
      expect(await ver(p)).toMatchObject({ situacao: "sem_responsavel" });
      for (let vez = 0; vez < 2; vez++) {
        await s.diz(s.dono, `LIBERA ${p.codigo}`);
        await s.diz(s.dono, "SIM");
      }
      await s.ticks();
      expect(await ver(p)).toMatchObject({ situacao: "sem_responsavel", liberacoes: 1 });
      expect((await decidir(p)).status).toBe(409);
      as("2027-03-01", "21:00");
      await s.ticks();
      expect(await ver(p)).toMatchObject({ situacao: "vencido" });
      expect(await situacao(p)).toBe("expirada");
      expect((await guardado(p)).execucao).toBeNull();
      expect(s.erp.chamadas).toEqual([]);
    });

    it("caso:F12 a lista diz quando quem pediu liberou o próprio pedido", async () => {
      const lista = async (p: Pedido) => {
        const { pedidos } = (await s.ok(s.a.admin(s.operador2, "GET", s.naOrg("/liberacoes")))) as { pedidos: Array<{ id: string }> };
        return pedidos.find((x) => x.id === p.id);
      };
      const proprio = await abrir(900, { quem: s.operador1 });
      expect(await ver(proprio)).toMatchObject({ autoliberacao: false });
      await decidir(proprio);
      const alheio = await abrir(900, { titulo: "TIT-2" });
      await decidir(alheio);
      expect(await lista(proprio)).toMatchObject({ autoliberacao: true, solicitante: { nome: s.operador1.nome } });
      expect(await lista(alheio)).toMatchObject({ autoliberacao: false });

      await s.ligarLiberacao();
      const doDono = await abrir(900, { titulo: "TIT-3", quem: s.dono });
      await s.diz(s.dono, `LIBERA ${doDono.codigo}`);
      await s.diz(s.dono, "SIM");
      expect(await ver(doDono)).toMatchObject({ situacao: "executado", autoliberacao: true });
    });
  },
  { now },
);
