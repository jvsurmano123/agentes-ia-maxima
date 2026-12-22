/**
 * Ações, provas, pedidos ao gestor e cobranças (SAA-257, itens 21 a 26). A mesma suíte roda em memória e,
 * com GOVERNANCE_DB_TEST_URL, no Postgres, onde `duas()` são dois stores com conexões próprias.
 */
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  codigoDaAcao,
  codigoDoPedido,
  escaladaSuspensa,
  lerCodigoDaAcao,
  lerCodigoDoPedido,
  mesmaHoraNoProximoDiaUtil,
  provaConclui,
  tipoProvaCombinada,
  type PlanoAcao,
} from "@maxima/shared-types";
import { EVENTO_PLANO_ACAO, type NovaProva, type NovoPedidoAcao } from "../acoes/index.js";
import { runMigrations } from "../migrate.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const FUSO = "America/Sao_Paulo";
/** Sexta-feira, 16h em São Paulo. */
const AGORA = new Date("2026-12-18T19:00:00.000Z");
const HOJE = "2026-12-18";
const depois = (min: number) => new Date(AGORA.getTime() + min * 60_000);
const autor = { correlationId: "teste", userId: null, agentId: null, nome: "Teste" };
let relogio = AGORA;
const now = () => relogio;

function contrato(nome: string, duas: () => [GovernanceStore, GovernanceStore]) {
  describe(`${nome} — ações (SAA-257)`, () => {
    let store: GovernanceStore;
    let outra: GovernanceStore;
    let org: string;
    let orgB: string;
    let dono: string;
    let colega: string;
    let gestor: string;
    let fone = 0;

    const usuario = async (n: string, naOrg = org) => (await store.createUsuario(naOrg, { nome: n, telefoneWhatsapp: `55000${String(++fone).padStart(8, "0")}` })).id;
    const novoPlano = (acoes: Array<Partial<PlanoAcao["acoes"][number]>> = [{}], naOrg = org): PlanoAcao => ({
      id: randomUUID(),
      organizationId: naOrg,
      titulo: "Plano de teste",
      problema: "Desvio de teste",
      criadoPor: "Teste",
      agentId: null,
      criadoEm: AGORA.toISOString(),
      acoes: acoes.map((a, i) => ({
        id: `A${i + 1}`,
        oQue: "Lavar os bebedouros",
        quem: { nome: "Dudu", usuarioId: dono },
        quando: HOJE,
        prioridade: "alta" as const,
        status: "aberta" as const,
        evidencias: [],
        cobrancas: [],
        ...a,
      })),
    });
    const criar = async (acoes?: Array<Partial<PlanoAcao["acoes"][number]>>, naOrg = org) => {
      const p = novoPlano(acoes, naOrg);
      await store.acoes.mutar(naOrg, { autor, agora: AGORA, planoIds: [p.id] }, (e) => e.gravarPlano(p, { tipo: "plano_criado" }));
      return p;
    };
    const ref = (p: PlanoAcao, acaoId = "A1") => ({ planoId: p.id, acaoId });
    const evento = (planoId: string, versao: unknown, plano: unknown, naOrg = org) =>
      store.appendAuditLog(naOrg, { correlationId: "antigo", eventType: EVENTO_PLANO_ACAO, payload: { tipo: "acao_atualizada", planoId, versao, plano } });
    const provar = (r: { planoId: string; acaoId: string }, extra: Partial<NovaProva> = {}, em = store) => {
      const n: NovaProva = { ...r, usuarioId: dono, tipo: "foto", sessao: "s", providerMessageId: randomUUID(), mensagemEm: depois(1).toISOString(), ...extra };
      return em.acoes.mutar(org, { autor, agora: depois(2), planoIds: [r.planoId], provaIgual: n }, (e) => e.registrarProva(n));
    };
    const pedir = (n: { planoId: string; acaoId: string } & Record<string, unknown>, agora = AGORA) =>
      store.acoes.mutar(org, { autor, agora, planoIds: [n.planoId] }, (e) =>
        e.pedir({ solicitanteId: dono, gestorId: gestor, fuso: FUSO, tipo: "prazo", quando: "2026-12-28", ...n } as NovoPedidoAcao),
      );
    const decidir = (p: PlanoAcao, codigo: number, aceita: boolean, extra: { por?: string; agora?: Date } = {}, em = store) =>
      em.acoes.mutar(org, { autor, agora: extra.agora ?? AGORA, planoIds: [p.id] }, (e) => e.decidir(codigo, { por: extra.por ?? gestor, aceita, fuso: FUSO }));
    const reservar = (itens: Array<{ planoId: string; acaoId: string; escalada?: boolean }>, destinatarioId = dono, agora = AGORA, em = store) =>
      em.acoes.reservarCobranca(org, { destinatarioId, itens: itens.map((i) => ({ escalada: false, ...i })), fuso: FUSO }, autor, agora);
    const cobrancasNoRetrato = async (p: PlanoAcao) => (await store.acoes.listarRetratos(org, { planoId: p.id }))[0]!.acoes[0]!.cobrancas;

    beforeEach(async () => {
      relogio = AGORA;
      [store, outra] = duas();
      const s = randomBytes(4).toString("hex");
      org = (await store.createOrganizacao({ slug: `acoes-a-${s}`, nome: "Fazenda A", tipo: "cliente" })).id;
      orgB = (await store.createOrganizacao({ slug: `acoes-b-${s}`, nome: "Fazenda B", tipo: "cliente" })).id;
      dono = await usuario("Dudu");
      colega = await usuario("Ana");
      gestor = await usuario("Carla");
    });

    describe("planos", () => {
      it("1.500 eventos depois, o plano antigo aparece e ainda pode ser alterado", async () => {
        const antigo = await criar();
        const movimentado = await criar();
        for (let v = 2; v <= 1500; v += 1) await evento(movimentado.id, v, movimentado);
        const lidos = await store.acoes.listarRetratos(org);
        expect(new Map(lidos.map((p) => [p.id, p.versao]))).toEqual(new Map([[antigo.id, 1], [movimentado.id, 1500]]));
        const alterado = await store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [antigo.id] }, (e) => e.gravarPlano({ ...antigo, titulo: "Outro título" }, { tipo: "acao_atualizada" }));
        expect(alterado).toMatchObject({ versao: 2, titulo: "Outro título" });
        expect((await store.acoes.listarRetratos(org, { planoId: antigo.id }))[0]).toEqual(alterado);
      }, 120_000);

      it("plano antigo com telefone continua legível, e o retrato novo não o repete", async () => {
        const p = await criar();
        const comTelefone = { ...p, acoes: p.acoes.map((a) => ({ ...a, quem: { ...a.quem, telefone: "5500099990000" } })) };
        await evento(p.id, 2, comTelefone);
        expect((await store.acoes.listarRetratos(org))[0]!.acoes[0]!.quem.telefone).toBe("5500099990000");
        const novo = await store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => e.gravarPlano(e.plano(p.id)!, { tipo: "acao_atualizada" }));
        expect(novo).toMatchObject({ versao: 3, titulo: p.titulo });
        const [ultimo] = (await store.listAuditLogs(org, { eventType: "plano_acao.evento", limit: 50 })).filter((l) => l.payload.versao === 3);
        expect(ultimo).toBeDefined();
        expect(JSON.stringify([ultimo, novo])).not.toContain("5500099990000");
      });

      it("retrato que não vale no topo cai no anterior, mesmo com muitos deles", async () => {
        const p = await criar();
        for (let v = 2; v <= 60; v += 1) await evento(p.id, v, { ...p, acoes: [{ ...p.acoes[0], status: "status_futuro" }] });
        await evento(p.id, 99, { ...p, organizationId: orgB });
        await evento(p.id, "100", p);
        await evento(p.id, { ruim: true }, p);
        await evento(p.id, null, null);
        expect(await store.acoes.listarRetratos(org)).toEqual([{ ...p, versao: 1 }]);
      });

      it("versão é comparada como número e, no empate, vale o evento mais recente", async () => {
        const p = await criar();
        await evento(p.id, 9, { ...p, titulo: "Versão nove" });
        await evento(p.id, 10, { ...p, titulo: "Versão dez" });
        expect((await store.acoes.listarRetratos(org))[0]).toMatchObject({ versao: 10, titulo: "Versão dez" });
        relogio = depois(1);
        await evento(p.id, 10, { ...p, titulo: "Dez outra vez" });
        expect((await store.acoes.listarRetratos(org))[0]).toMatchObject({ versao: 10, titulo: "Dez outra vez" });
      });

      it("duas instâncias com 20 mudanças cada: todas ficam", async () => {
        const p = await criar();
        const somar = (s: GovernanceStore) =>
          s.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => {
            const atual = e.plano(p.id)!;
            const acoes = atual.acoes.map((a) => ({ ...a, evidencias: [...a.evidencias, { descricao: "x", em: AGORA.toISOString() }] }));
            return e.gravarPlano({ ...atual, acoes }, { tipo: "acao_atualizada" });
          });
        await Promise.all(Array.from({ length: 40 }, (_, i) => somar(i % 2 ? store : outra)));
        const [lido] = await store.acoes.listarRetratos(org);
        expect(lido!.versao).toBe(41);
        expect(lido!.acoes[0]!.evidencias).toHaveLength(40);
      });

      it("se a mudança lançar ou for assíncrona, nada é gravado; plano não pedido é recusado", async () => {
        const p = novoPlano();
        const mudanca = { autor, agora: AGORA, planoIds: [p.id] };
        await expect(
          store.acoes.mutar(org, mudanca, (e) => {
            e.gravarPlano(p, { tipo: "plano_criado" });
            throw new Error("parou");
          }),
        ).rejects.toThrow("parou");
        await expect(store.acoes.mutar(org, mudanca, async (e) => e.gravarPlano(p, { tipo: "plano_criado" }))).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(store.acoes.mutar(org, { ...mudanca, planoIds: [] }, (e) => e.gravarPlano(p, { tipo: "plano_criado" }))).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        expect(await store.acoes.listarRetratos(org)).toEqual([]);
        expect(await store.listAuditLogs(org, { eventType: EVENTO_PLANO_ACAO })).toEqual([]);
      });

      it("Organização apagada ou inexistente é vazia na leitura e erro na escrita", async () => {
        const p = await criar();
        await store.deleteOrganizacao(org);
        expect(await store.acoes.listarRetratos(org)).toEqual([]);
        expect(await store.acoes.acaoPorCodigo(org, 1)).toBeNull();
        await expect(store.acoes.detalhes(org, [p.id], AGORA)).rejects.toMatchObject({ code: "NAO_ENCONTRADO" });
      });
    });

    describe("código da ação", () => {
      it("é único na Organização, não muda e nasce também para plano antigo", async () => {
        const a = await criar([{}, {}]);
        const legado = novoPlano([{ evidenciaEsperada: "foto do bebedouro" }]);
        await evento(legado.id, 1, legado);
        const codigos = async () => (await store.acoes.detalhes(org, [a.id, legado.id], AGORA)).map((d) => [d.planoId, d.acaoId, d.codigo, d.tipoProva]);
        const esperado = [[a.id, "A1", 1, "livre"], [a.id, "A2", 2, "livre"], [legado.id, "A1", 3, "foto"]];
        const lidos = await Promise.all([codigos(), codigos()]);
        expect(lidos).toEqual([esperado, esperado]);
        const b = await criar([{}], orgB);
        expect(await store.acoes.acaoPorCodigo(orgB, 1)).toMatchObject({ planoId: b.id });
        expect(await store.acoes.acaoPorCodigo(org, 3)).toMatchObject({ planoId: legado.id });
        expect(await store.acoes.acaoPorCodigo(orgB, 3)).toBeNull();
      });
    });

    describe("dono", () => {
      const donos = (p: PlanoAcao) => store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => p.acoes.map((a) => e.dono(ref(p, a.id))));

      it("nome nunca basta: com homônimo ninguém é dono até o gestor confirmar", async () => {
        const p = await criar([{}, { quem: { nome: "Dudu" } }]);
        expect(await donos(p)).toEqual([dono, null]);
        const homonimo = await usuario("  DUDÚ ");
        expect(await donos(p)).toEqual([null, null]);
        await expect(pedir(ref(p))).rejects.toMatchObject({ code: "NAO_AUTORIZADO" });
        expect((await reservar([ref(p)], homonimo)).recusadas).toEqual([{ ...ref(p), motivo: "nao_e_da_pessoa" }]);
        const confirmar = (quem: string) => store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => e.confirmarDono(ref(p), quem, gestor));
        await expect(confirmar(homonimo)).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        expect(await confirmar(dono)).toMatchObject({ donoId: dono, donoConfirmadoPor: gestor });
        expect(await donos(p)).toEqual([dono, null]);
      });

      it("a confirmação cai quando o responsável muda; usuário inativo não é dono", async () => {
        const p = await criar();
        await usuario("Dudu");
        await store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => {
          e.confirmarDono(ref(p), dono, gestor);
          e.gravarPlano({ ...p, acoes: [{ ...p.acoes[0]!, quem: { nome: "Ana", usuarioId: colega } }] }, { tipo: "acao_atualizada" });
        });
        expect(await donos(p)).toEqual([colega]);
        await store.updateUsuario(org, colega, { ativo: false });
        expect(await donos(p)).toEqual([null]);
      });
    });

    describe("prova", () => {
      it("do tipo combinado nasce aceita; diferente, sem tipo claro ou apontada pelo modelo vai para análise", async () => {
        const p = await criar([{ evidenciaEsperada: "foto do bebedouro" }, { evidenciaEsperada: "GPS do trator" }, {}]);
        const caso = async (acaoId: string, extra: Partial<NovaProva> = {}) => {
          const { prova } = await provar(ref(p, acaoId), extra);
          return [prova.situacao, prova.duvidas];
        };
        expect(await caso("A1")).toEqual(["aceita", []]);
        expect(await caso("A1", { tipo: "texto" })).toEqual(["em_analise", ["tipo_diferente"]]);
        expect(await caso("A2")).toEqual(["em_analise", ["tipo_indefinido"]]);
        expect(await caso("A3", { tipo: "texto" })).toEqual(["aceita", []]);
        expect(await caso("A3", { duvidaDoModelo: true })).toEqual(["em_analise", ["modelo"]]);
      });

      it("arquivo ou mensagem de outra ação é repetida, mesmo de outro plano e em instâncias juntas", async () => {
        const [p, q] = [await criar(), await criar()];
        const sha256 = "a".repeat(64);
        const juntas = await Promise.all([provar(ref(p), { sha256 }), provar(ref(q), { sha256 }, outra)]);
        expect(juntas.map((r) => r.prova.situacao).sort()).toEqual(["aceita", "em_analise"]);
        await provar(ref(p), { providerMessageId: "m1" });
        expect((await provar(ref(q), { providerMessageId: "m1" })).prova.duvidas).toEqual(["repetida"]);
        // Mesmo id em outra sessão é outra mensagem; o mesmo arquivo na mesma ação não é dúvida.
        expect((await provar(ref(q), { providerMessageId: "m1", sessao: "s2" })).prova.duvidas).toEqual([]);
        const so = await criar();
        const outroArquivo = { sha256: "b".repeat(64) };
        await provar(ref(so), outroArquivo);
        expect((await provar(ref(so), outroArquivo)).prova.duvidas).toEqual([]);
      });

      it("arquivo recusado ou em análise na própria ação volta sempre com dúvida; o aceito, não", async () => {
        const p = await criar([{ evidenciaEsperada: "foto" }]);
        const sha256 = "c".repeat(64);
        const { prova } = await provar(ref(p), { sha256, duvidaDoModelo: true });
        expect((await provar(ref(p), { sha256 }, outra)).prova).toMatchObject({ situacao: "em_analise", duvidas: ["repetida"] });
        const { pedido } = await pedir({ ...ref(p), tipo: "prova", provaId: prova.id });
        await decidir(p, pedido.codigo, false);
        expect((await store.acoes.obterProva(org, prova.id))!.situacao).toBe("recusada");
        expect((await provar(ref(p), { sha256 })).prova.duvidas).toEqual(["repetida"]);
      });

      it("anterior ao plano é dúvida; no mesmo segundo da criação, não", async () => {
        const p = await criar();
        const em = async (ms: number) => (await provar(ref(p), { mensagemEm: new Date(AGORA.getTime() + ms).toISOString() })).prova.duvidas;
        expect(await em(-1)).toEqual(["anterior"]);
        expect(await em(0)).toEqual([]);
      });

      it("webhook reenviado devolve a mesma prova; a busca por repetição é obrigatória", async () => {
        const p = await criar();
        const [a, b] = await Promise.all([provar(ref(p), { providerMessageId: "m" }), provar(ref(p), { providerMessageId: "m" }, outra)]);
        expect([a.nova, b.nova].sort()).toEqual([false, true]);
        expect(a.prova).toEqual(b.prova);
        expect(await store.acoes.listarProvas(org, p.id)).toEqual([a.prova]);
        const n: NovaProva = { ...ref(p), usuarioId: dono, tipo: "foto", sessao: "s", providerMessageId: "x", mensagemEm: AGORA.toISOString() };
        await expect(store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => e.registrarProva(n))).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
      });

      it("só conclui com o arquivo guardado; a data de guarda é de 12 meses; outra Organização não acha", async () => {
        const p = await criar();
        const { prova } = await provar(ref(p), { arquivoStatus: "pendente" });
        expect([prova.situacao, provaConclui(prova), prova.guardarAte]).toEqual(["aceita", false, "2027-12-18T19:02:00.000Z"]);
        const guardada = await store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => e.arquivoGuardado(ref(p), prova.id, "org/x"));
        expect(provaConclui(guardada)).toBe(true);
        expect(await store.acoes.obterProva(org, prova.id)).toEqual(guardada);
        expect(await store.acoes.obterProva(orgB, prova.id)).toBeNull();
      });
    });

    describe("pedido ao gestor", () => {
      it("abrir não muda a ação; pedido igual não duplica; pedido novo derruba o anterior sem esticar a suspensão", async () => {
        const p = await criar();
        const { pedido } = await pedir(ref(p));
        expect(pedido).toMatchObject({ codigo: 1, status: "aberto", valor: { quando: "2026-12-28" }, prazoBase: HOJE, suspendeAte: "2026-12-21T19:00:00.000Z" });
        expect((await store.acoes.listarRetratos(org))[0]!.versao).toBe(1);
        expect(await pedir(ref(p))).toEqual({ pedido, novo: false });
        const segundo = await pedir({ ...ref(p), quando: "2026-12-29" }, depois(600));
        expect(segundo.pedido).toMatchObject({ codigo: 2, suspendeAte: pedido.suspendeAte });
        expect(await store.acoes.pedidoPorCodigo(org, 1)).toMatchObject({ status: "caiu", motivo: "substituido" });
        expect(await store.acoes.listarPedidos(org, { status: "aberto", gestorId: gestor })).toEqual([segundo.pedido]);
        expect(await store.acoes.listarPedidos(orgB)).toEqual([]);
      });

      it("suspende a escalada até a mesma hora do próximo dia útil e segue decidível depois", async () => {
        const p = await criar();
        const { pedido } = await pedir(ref(p));
        const segunda = new Date("2026-12-21T19:00:00.000Z");
        expect(escaladaSuspensa([pedido], ref(p), new Date(segunda.getTime() - 1))).toBe(true);
        expect(escaladaSuspensa([pedido], ref(p), segunda)).toBe(false);
        expect((await reservar([{ ...ref(p), escalada: true }], gestor)).recusadas).toEqual([{ ...ref(p), motivo: "suspensa" }]);
        expect((await reservar([ref(p)])).reservadas).toHaveLength(1);
        expect((await reservar([{ ...ref(p), escalada: true }], gestor, segunda)).reservadas).toHaveLength(1);
        expect(await decidir(p, pedido.codigo, true, { agora: segunda })).toMatchObject({ ok: true });
      });

      it("aceitar e recusar juntos em duas instâncias: um só vence", async () => {
        const p = await criar();
        const { pedido } = await pedir(ref(p));
        const r = await Promise.all([decidir(p, pedido.codigo, true), decidir(p, pedido.codigo, false, {}, outra)]);
        expect(r.filter((x) => x.ok)).toHaveLength(1);
        expect(r.find((x) => !x.ok)).toMatchObject({ motivo: "ja_decidido" });
      });

      it("só o gestor do pedido decide, nunca quem pediu", async () => {
        const p = await criar();
        const { pedido } = await pedir(ref(p));
        for (const por of [dono, colega]) expect(await decidir(p, pedido.codigo, true, { por })).toEqual({ ok: false, motivo: "nao_autorizado" });
        expect(await decidir(p, 99, true)).toEqual({ ok: false, motivo: "inexistente" });
        await store.updateUsuario(org, gestor, { ativo: false });
        expect(await decidir(p, pedido.codigo, true)).toEqual({ ok: false, motivo: "nao_autorizado" });
      });

      it("gestor que saiu: o pedido troca de quem responde uma vez, sem recomeçar a suspensão", async () => {
        const p = await criar();
        const { pedido } = await pedir(ref(p));
        await store.updateUsuario(org, gestor, { ativo: false });
        const trocar = (de: string | null, para: string | null, em = store) =>
          em.acoes.mutar(org, { autor, agora: depois(60), planoIds: [p.id] }, (e) => e.reencaminhar(pedido.codigo, { de, para }));
        for (const para of [dono, gestor + "x"]) await expect(trocar(gestor, para)).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        const juntas = await Promise.all([trocar(gestor, colega), trocar(gestor, colega, outra)]);
        expect(juntas.filter(Boolean)).toHaveLength(1);
        expect(await store.acoes.pedidoPorCodigo(org, pedido.codigo)).toMatchObject({ gestorId: colega, status: "aberto", suspendeAte: pedido.suspendeAte });
        expect((await store.listAuditLogs(org, { eventType: "acao.pedido_reencaminhado", limit: 10 })).map((l) => l.payload)).toMatchObject([{ de: gestor, para: colega }]);
        expect(await decidir(p, pedido.codigo, false, { por: colega })).toMatchObject({ ok: true });
        expect(await trocar(colega, null)).toBeNull();
      });

      it("ao aceitar, cai se o prazo mudou, venceu, a ação fechou, o dono mudou ou quem recebe saiu", async () => {
        const mudar = async (acao: Partial<PlanoAcao["acoes"][number]>) => {
          const p = await criar();
          const { pedido } = await pedir(ref(p));
          await store.acoes.mutar(org, { autor, agora: AGORA, planoIds: [p.id] }, (e) => e.gravarPlano({ ...p, acoes: [{ ...p.acoes[0]!, ...acao }] }, { tipo: "acao_atualizada" }));
          return decidir(p, pedido.codigo, true);
        };
        expect(await mudar({ quando: "2026-12-22" })).toMatchObject({ motivo: "caiu", pedido: { motivo: "prazo_mudou" } });
        expect(await mudar({ status: "concluida" })).toMatchObject({ motivo: "caiu", pedido: { motivo: "acao_encerrada" } });
        expect(await mudar({ quem: { nome: "Ana", usuarioId: colega } })).toMatchObject({ motivo: "caiu", pedido: { motivo: "dono_mudou" } });
        const p = await criar();
        const { pedido } = await pedir(ref(p));
        expect(await decidir(p, pedido.codigo, true, { agora: new Date("2026-12-29T12:00:00Z") })).toMatchObject({ pedido: { motivo: "prazo_no_passado" } });
        const passar = await pedir({ ...ref(p), tipo: "passar", quando: undefined, paraUsuarioId: colega });
        await store.updateUsuario(org, colega, { ativo: false });
        expect(await decidir(p, passar.pedido.codigo, true)).toMatchObject({ pedido: { motivo: "destinatario_inativo" } });
      });

      it("recusa prazo no passado, pessoa de outra Organização e gestor que é o próprio", async () => {
        const p = await criar();
        const deFora = await usuario("De fora", orgB);
        await expect(pedir({ ...ref(p), quando: "2026-12-17" })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(pedir({ ...ref(p), tipo: "passar", paraUsuarioId: deFora })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
        await expect(pedir({ ...ref(p), gestorId: dono })).rejects.toMatchObject({ code: "ENTRADA_INVALIDA" });
      });

      it("sem gestor cadastrado o pedido existe, e quem pediu não o decide", async () => {
        const p = await criar();
        const { pedido } = await pedir({ ...ref(p), gestorId: null });
        expect(pedido.gestorId).toBeNull();
        expect(await decidir(p, pedido.codigo, true, { por: dono })).toEqual({ ok: false, motivo: "nao_autorizado" });
      });

      it("a decisão sobre a prova chega à prova", async () => {
        const p = await criar([{ evidenciaEsperada: "foto" }]);
        const { prova } = await provar(ref(p), { tipo: "texto" });
        const { pedido } = await pedir({ ...ref(p), tipo: "prova", provaId: prova.id });
        expect(await decidir(p, pedido.codigo, true)).toMatchObject({ ok: true });
        expect((await store.acoes.obterProva(org, prova.id))!.situacao).toBe("aceita");
      });
    });

    describe("cobrança", () => {
      it("duas instâncias reservam o mesmo dia: uma cobra; a adiada não conta e a falha libera o dia", async () => {
        const p = await criar();
        const r = await Promise.all([reservar([ref(p)]), reservar([ref(p)], dono, AGORA, outra)]);
        const [c] = r.flatMap((x) => x.reservadas);
        expect(r.flatMap((x) => x.reservadas)).toHaveLength(1);
        expect(r.flatMap((x) => x.recusadas)).toEqual([{ ...ref(p), motivo: "ja_cobrada" }]);
        expect(c).toMatchObject({ resultado: "aguardando", diaLocal: HOJE, envioId: null });
        // Na versão publicada, `incerta` não conta e não repete no dia.
        expect(await cobrancasNoRetrato(p)).toEqual([{ em: AGORA.toISOString(), para: "Dudu", escalada: false, resultado: "incerta" }]);
        await store.acoes.resolverCobrancas(org, [c!.id], { resultado: "falhou", envioId: null }, autor, AGORA);
        expect(await cobrancasNoRetrato(p)).toMatchObject([{ resultado: "falhou" }]);
        expect((await reservar([ref(p)], dono, depois(5))).reservadas).toHaveLength(1);
        expect(await cobrancasNoRetrato(p)).toHaveLength(1);
      });

      it("aceita conta; falha tardia sai da conta; resultado final não volta", async () => {
        const p = await criar();
        const [c] = (await reservar([ref(p)])).reservadas;
        const envioId = randomUUID();
        const resolver = async (resultado: "aceita" | "falhou" | "incerta", id: string | null = null) =>
          (await store.acoes.resolverCobrancas(org, [c!.id], { resultado, envioId: id }, autor, AGORA))[0]!;
        expect(await resolver("aceita", envioId)).toMatchObject({ resultado: "aceita", envioId });
        expect(await cobrancasNoRetrato(p)).toEqual([{ em: AGORA.toISOString(), para: "Dudu", escalada: false }]);
        const { versao } = (await store.acoes.listarRetratos(org))[0]!;
        await resolver("aceita");
        await resolver("incerta");
        expect((await store.acoes.listarRetratos(org))[0]!.versao).toBe(versao);
        expect(await resolver("falhou")).toMatchObject({ resultado: "falhou", envioId });
        expect(await resolver("aceita")).toMatchObject({ resultado: "falhou" });
        expect(await cobrancasNoRetrato(p)).toMatchObject([{ resultado: "falhou" }]);
        expect(await store.acoes.listarCobrancas(org, { envioId })).toHaveLength(1);
        expect(await store.acoes.listarCobrancas(orgB, { envioId })).toEqual([]);
      });

      it("confere de novo: encerrada, a vencer, sem cadastro e já cobrada pela versão publicada", async () => {
        const p = await criar([{}, { status: "concluida" }, { quando: "2026-12-19" }, { cobrancas: [{ em: "2026-12-18T10:00:00.000Z", para: "Dudu", escalada: false }] }]);
        const r = await reservar(p.acoes.map((a) => ref(p, a.id)));
        expect(r.reservadas.map((c) => c.acaoId)).toEqual(["A1"]);
        expect(r.recusadas.map((x) => x.motivo)).toEqual(["encerrada", "fora_do_prazo", "ja_cobrada"]);
        await store.updateUsuario(org, colega, { ativo: false });
        for (const id of [colega, randomUUID()]) expect((await reservar([{ ...ref(p), escalada: true }], id)).recusadas[0]!.motivo).toBe("sem_cadastro");
      });

      it("uma mensagem com várias ações do plano gera um evento só; a primeira resposta vale", async () => {
        const p = await criar([{}, {}]);
        const { reservadas } = await reservar([ref(p, "A1"), ref(p, "A2")]);
        expect((await store.acoes.listarRetratos(org))[0]!.versao).toBe(2);
        const ids = reservadas.map((c) => c.id);
        expect(await store.acoes.responderCobrancas(org, ids, "r1", depois(3))).toHaveLength(2);
        expect(await store.acoes.responderCobrancas(org, ids, "r2", depois(4))).toEqual([]);
        expect(await store.acoes.listarCobrancas(org, { destinatarioId: dono, diaLocal: HOJE })).toEqual(
          expect.arrayContaining([expect.objectContaining({ respostaMessageId: "r1", respondidaEm: depois(3).toISOString() })]),
        );
      });
    });

    describe("interação", () => {
      const abrir = (extra: Record<string, unknown> = {}, agora = AGORA) =>
        store.acoes.abrirInteracao(org, { usuarioId: dono, sessao: "s", tipo: "aviso", contexto: { texto: "oi" }, expiraEm: depois(60), ...extra }, agora);
      const fechar = (id: string, usuarioId = dono, agora = AGORA, em = store) => em.acoes.fecharInteracao(org, id, { usuarioId, desfecho: "confirmada" }, agora);

      it("confirmada duas vezes juntas, só uma recebe; outra pessoa não fecha", async () => {
        const i = await abrir();
        expect(await fechar(i.id, colega)).toBeNull();
        const r = await Promise.all([fechar(i.id), fechar(i.id, dono, AGORA, outra)]);
        expect(r.filter(Boolean)).toHaveLength(1);
        expect(await store.acoes.interacoesAbertas(org, dono, AGORA)).toEqual([]);
      });

      it("a nova toma o lugar, a mesma mensagem não reabre e a vencida não confirma", async () => {
        const a = await abrir({ mensagemOrigem: "m1" });
        expect(await abrir({ mensagemOrigem: "m1" })).toEqual(a);
        const b = await abrir({ mensagemOrigem: "m2" });
        const c = await abrir({ tipo: "escolher_acao" });
        expect((await store.acoes.interacoesAbertas(org, dono, AGORA)).map((i) => i.id).sort()).toEqual([b.id, c.id].sort());
        expect((await abrir({ mensagemOrigem: "m1" })).status).toBe("substituida");
        expect(await fechar(b.id, dono, depois(60))).toBeNull();
        expect(await store.acoes.interacoesAbertas(org, dono, depois(60))).toEqual([]);
        expect(await store.acoes.interacoesAbertas(orgB, dono, AGORA)).toEqual([]);
      });
    });
  });
}

describe("regras de texto e de dia útil", () => {
  it("códigos de ação e de pedido não se cruzam", () => {
    expect([codigoDaAcao(17), codigoDoPedido(9)]).toEqual(["A17", "P9"]);
    expect([lerCodigoDaAcao(" a17 "), lerCodigoDaAcao("P9"), lerCodigoDaAcao("A0"), lerCodigoDaAcao("A17x"), lerCodigoDoPedido("p9")]).toEqual([17, null, null, null, 9]);
  });

  it.each([
    ["foto da nota fiscal", "foto"],
    ["Áudio explicando", "audio"],
    ["nota de compra", "documento"],
    ["50kg pesados", "numero"],
    ["GPS do lançamento", "indefinido"],
    ["  ", "livre"],
    [undefined, "livre"],
  ])("prova combinada %s → %s", (texto, tipo) => {
    expect(tipoProvaCombinada(texto)).toBe(tipo);
  });

  it("o dia útil mantém a hora local, também na virada do horário de verão", () => {
    const em = (iso: string, fuso = FUSO) => mesmaHoraNoProximoDiaUtil(new Date(iso), fuso).toISOString();
    expect(em("2026-12-17T19:00:00.000Z")).toBe("2026-12-18T19:00:00.000Z");
    expect(em("2026-12-18T19:00:00.000Z")).toBe("2026-12-21T19:00:00.000Z");
    // Sexta às 22h em São Paulo já é sábado em UTC.
    expect(em("2026-12-19T01:00:00.000Z")).toBe("2026-12-22T01:00:00.000Z");
    expect(em("2026-03-06T17:00:00.000Z", "America/New_York")).toBe("2026-03-09T16:00:00.000Z");
  });
});

contrato("InMemoryGovernanceStore", () => {
  const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now });
  return [store, store];
});

const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;
describe.skipIf(!PG_URL)("Postgres real", () => {
  const pools: pg.Pool[] = [];
  beforeAll(async () => {
    pools.push(new pg.Pool({ connectionString: PG_URL, max: 3 }), new pg.Pool({ connectionString: PG_URL, max: 3 }));
    const client = await pools[0]!.connect();
    try {
      await runMigrations(client);
    } finally {
      client.release();
    }
  });
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
  });
  contrato("PostgresGovernanceStore", () => {
    const [a, b] = pools.map((pool) => new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, now, cadastroInicial: true }));
    return [a!, b!];
  });

  it("maxima_app não apaga linha das tabelas novas", async () => {
    const { rows } = await pools[0]!.query(
      "select t from unnest(array['acoes_detalhe','provas_acao','solicitacoes_acao','cobrancas_acao','interacoes_pendentes']) t where has_table_privilege('maxima_app', 'public.' || t, 'DELETE')",
    );
    expect(rows).toEqual([]);
  });
});
