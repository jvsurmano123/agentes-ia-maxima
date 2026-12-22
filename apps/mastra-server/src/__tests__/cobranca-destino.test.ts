/** Para quem vai a cobrança (SAA-257, item 24): só usuário ativo cadastrado; senão sobe uma vez, com exceção. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExcecaoCobrancaSchema } from "@maxima/shared-types";
import { atualizarAcao, cobrancaAindaVale, destinatariosDaCobranca, EnvioNaoAutorizadoError, listarExcecoes, listarPlanos, resumoCobranca } from "../metodologia/index.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { autor, cenario, dia, now, type Cenario } from "./cobranca-cenario.js";

emCadaStore("destino", (novoAmbiente) => {
  let c: Cenario;
  beforeEach(async () => {
    c = await cenario((await novoAmbiente()).stores[0]);
  });
  const para = () => c.paraQuem();
  const excecoes = () => listarExcecoes({ store: c.store }, c.org);

  describe("destino da cobrança", () => {
    it("vai ao dono cadastrado, no privado, com pedido sem telefone e só ids na referência", async () => {
      await c.criar([{ oQue: "Lavar o cocho", quem: { ...c.doBento, telefone: "5500099999999" } }]);
      await c.cobrar();
      expect(para()).toEqual([c.bento]);
      const [pedido] = c.porta.pedidos;
      expect(pedido).toMatchObject({ classe: "cobranca", destino: { tipo: "pessoa", usuarioId: c.bento }, sensivel: true });
      expect(pedido!.chaveIdempotencia).toMatch(new RegExp(`^cobranca:${c.bento}:2026-12-18:[0-9a-f]{16}$`));
      const [cobranca] = await c.cobrancas();
      expect(pedido!.referencia).toEqual({ cobrancas: [cobranca!.id], acoes: [{ planoId: cobranca!.planoId, acaoId: "A1", escalada: false }] });
      expect(JSON.stringify(c.porta.pedidos)).not.toContain("55000");
      expect(cobranca).toMatchObject({ resultado: "aceita", destinatarioId: c.bento });
      expect(cobranca!.envioId).not.toBeNull();
      expect(await excecoes()).toEqual([]);
    });

    it("telefone só no organograma ou na ação nunca recebe: sobe ao superior e abre exceção sem telefone", async () => {
      await c.noOrganograma({ cargo: "Tratorista", nome: "Nico", telefone: "5500077777777", reportaA: "Gerente" });
      await c.criar([{ oQue: "Trocar o óleo, dúvidas no 65999990000", quem: { nome: "Nico", telefone: "5500077777777" } }]);
      const r = await c.cobrar();
      expect(para()).toEqual([c.carla]);
      expect(c.enviadas[0]!.text).toContain("é de Nico");
      expect(resumoCobranca(r)).toContain("foram ao superior");
      const [e, ...outras] = await excecoes();
      expect(outras).toEqual([]);
      expect(ExcecaoCobrancaSchema.parse(e)).toMatchObject({ responsavel: "Nico", motivo: "sem_cadastro", subiuPara: "Carla Gerente", usuarioId: null });
      expect(JSON.stringify(e)).not.toMatch(/5500077777777|65999990000|0000/);
    });

    it.each([
      ["parar", "pediu_parar"],
      ["pausar", "pausou"],
    ] as const)("com %s, sobe ao superior sem contar o motivo a ele", async (comando, motivo) => {
      await c.store.envios.aplicarPreferencia(c.org, c.bento, comando, dia(17));
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      await c.cobrar();
      expect(para()).toEqual([c.carla]);
      expect(c.enviadas[0]!.text).not.toMatch(/parar|paus|silêncio/i);
      expect(await excecoes()).toMatchObject([{ motivo, subiuPara: "Carla Gerente", usuarioId: c.bento }]);
    });

    it("inativo conta como sem cadastro", async () => {
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      await c.store.updateUsuario(c.org, c.bento, { ativo: false });
      await c.cobrar();
      expect(para()).toEqual([c.carla]);
      expect(await excecoes()).toMatchObject([{ motivo: "sem_cadastro" }]);
    });

    it("superior que também parou: ninguém recebe, nem quem está acima dele, e fica só a exceção", async () => {
      for (const id of [c.bento, c.carla]) await c.store.envios.aplicarPreferencia(c.org, id, "parar", dia(17));
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      const r = await c.cobrar();
      expect(para()).toEqual([]);
      expect(await c.cobrancas()).toEqual([]);
      expect(await excecoes()).toMatchObject([{ motivo: "superior_parou", subiuPara: null }]);
      expect(resumoCobranca(r)).toContain("sem ninguém cadastrado");
    });

    it("sem superior cadastrado, e com ciclo no organograma, termina só com a exceção", async () => {
      const [ana, beto] = [await c.usuario("Ana"), await c.usuario("Beto")];
      await c.noOrganograma({ cargo: "Ajudante", nome: "Ana", usuarioId: ana, reportaA: "Ajudante" });
      await c.noOrganograma({ cargo: "Cozinheiro", nome: "Beto", usuarioId: beto, reportaA: "Cargo que não existe" });
      for (const id of [ana, beto]) await c.store.envios.aplicarPreferencia(c.org, id, "parar", dia(17));
      await c.criar([{ oQue: "Tarefa A", quem: { nome: "Ana", usuarioId: ana } }, { oQue: "Tarefa B", quem: { nome: "Beto", usuarioId: beto } }]);
      await c.cobrar();
      expect(para()).toEqual([]);
      expect((await excecoes()).map((e) => e.motivo)).toEqual(["sem_superior", "sem_superior"]);
    });

    it("homônimos: nenhum dos dois recebe, nem como superior; a dúvida vai a quem está acima", async () => {
      await c.usuario("Bento Vaqueiro");
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      await c.cobrar();
      expect(para()).toEqual([c.carla]);
      expect(await excecoes()).toMatchObject([{ motivo: "sem_dono_confirmado", subiuPara: "Carla Gerente" }]);
    });

    it("nunca vai a grupo, mesmo com a pessoa num Grupo de Área que atende o assunto", async () => {
      const g = await c.store.registrarGrupoWhatsapp(c.org, { wahaGroupId: "120363000000000301@g.us", nome: "Gestão", sessionId: "maxima", todasAreas: true });
      await c.store.substituirParticipantesGrupo(c.org, g.id, [{ participante: "5500000000003@s.whatsapp.net", telefone: "5500000000003", nome: "Bento Vaqueiro" }]);
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      await c.cobrar();
      expect(c.porta.pedidos.map((p) => p.destino.tipo)).toEqual(["pessoa"]);
    });

    it("homônimo do responsável não recebe como superior enquanto ninguém confirmou de quem é a ação", async () => {
      const [peao, chefe] = [await c.usuario("Rui Lima"), await c.usuario("Rui Lima")];
      await c.noOrganograma({ cargo: "Chefe", nome: "Rui Lima", usuarioId: chefe });
      await c.noOrganograma({ cargo: "Peão", nome: "Rui Lima", usuarioId: peao, reportaA: "Chefe" });
      await c.criar([{ oQue: "Lavar o cocho", quem: { nome: "Rui Lima", usuarioId: peao } }]);
      await c.cobrar();
      expect(para()).toEqual([]);
      expect(await excecoes()).toMatchObject([{ motivo: "sem_superior", subiuPara: null }]);
    });

    it("pede para parar no meio da execução: a ação sobe na mesma execução, uma vez", async () => {
      const ana = await c.usuario("Ana");
      await c.criar([{ oQue: "Antes", quem: { nome: "Ana", usuarioId: ana } }, { oQue: "Lavar o cocho", quem: c.doBento }]);
      c.noCanal((m) => {
        if (c.paraQuem().length === 0) return c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", c.agora()).then(() => undefined);
      });
      await c.cobrar();
      expect(para()).toEqual([ana, c.carla]);
      expect(await excecoes()).toMatchObject([{ motivo: "pediu_parar", subiuPara: "Carla Gerente" }]);
    });

    it("pede para parar depois da reserva e antes do canal: não recebe, a reserva cai e a ação sobe", async () => {
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      const reservar = c.store.acoes.reservarCobranca.bind(c.store.acoes);
      const espiao = vi.spyOn(c.store.acoes, "reservarCobranca").mockImplementation(async (...a) => {
        const r = await reservar(...a);
        if (a[1].destinatarioId === c.bento) await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", c.agora());
        return r;
      });
      await c.cobrar();
      // No Postgres o store é o mesmo para a suíte inteira.
      espiao.mockRestore();
      expect(para()).toEqual([c.carla]);
      const situacoes = (await c.cobrancas()).map((x) => [x.destinatarioId, x.resultado]);
      expect(situacoes).toHaveLength(2);
      expect(situacoes).toEqual(expect.arrayContaining([[c.bento, "bloqueada"], [c.carla, "aceita"]]));
      expect(await excecoes()).toMatchObject([{ motivo: "pediu_parar" }]);
    });

    it("a exceção sai da lista quando a ação fecha, muda de dono ou volta a ser cobrada", async () => {
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(17));
      const plano = await c.criar(["Tarefa A", "Tarefa B", "Tarefa C"].map((oQue) => ({ oQue, quem: c.doBento })));
      await c.cobrar();
      expect(await excecoes()).toHaveLength(3);
      await atualizarAcao(c.store, c.org, plano.id, "A1", { status: "concluida" }, autor, dia(18, 13));
      await atualizarAcao(c.store, c.org, plano.id, "A2", { quem: { nome: "Otto Dono", usuarioId: c.otto } }, autor, dia(18, 13));
      expect((await excecoes()).map((e) => e.acao)).toEqual(["Tarefa C"]);
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "voltar", dia(18, 14));
      c.as(dia(19));
      await c.cobrar();
      expect(await excecoes()).toEqual([]);
    });

    it("outra Organização não vê as exceções", async () => {
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(17));
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      await c.cobrar();
      const outra = await c.store.createOrganizacao({ slug: "outra", nome: "Outra", tipo: "cliente" });
      expect(await listarExcecoes({ store: c.store }, outra.id)).toEqual([]);
    });
  });

  describe("execução", () => {
    it("prévia mostra a mensagem que sairia, já com a subida, e nada grava nem envia", async () => {
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(17));
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      const eventos = async () => (await c.store.listAuditLogs(c.org, {})).length;
      const antes = await eventos();
      const vistas: string[] = [];
      const r = await c.cobrar({ simular: true, mostrar: async (m) => void vistas.push(m.text) });
      expect(r.mensagens).toBe(1);
      expect([c.porta.pedidos, await c.cobrancas(), await eventos()]).toEqual([[], [], antes]);
      await c.cobrar();
      expect(c.enviadas.map((m) => m.text)).toEqual(vistas);
    });

    it("'Executar agora' usa a credencial de quem clicou, sai fora do horário e ainda respeita quem parou", async () => {
      await c.store.envios.definirConfiguracaoEnvio(c.org, { modo: "registrar" }, c.otto);
      const ana = await c.usuario("Ana");
      await c.criar([{ oQue: "Tarefa A", quem: { nome: "Ana", usuarioId: ana } }, { oQue: "Tarefa B", quem: c.doBento }]);
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(17));
      c.as(dia(18, 23));
      await c.cobrar({ credencial: c.credencial, origem: "admin:executar" });
      expect(c.paraQuem()).toEqual([ana, c.carla]);
      expect(c.porta.pedidos.map((p) => [p.classe, p.origem])).toEqual([["operador_manual", "admin:executar"], ["operador_manual", "admin:executar"]]);
    });

    it("quem a rotina procuraria inclui quem parou, segue a escalada e não grava nada", async () => {
      await c.criar([{ oQue: "Tarefa A", quem: c.doBento }, { oQue: "Tarefa B", quem: { nome: "Sem Cadastro" } }]);
      await c.store.envios.aplicarPreferencia(c.org, c.bento, "parar", dia(17));
      const antes = (await c.store.listAuditLogs(c.org, {})).length;
      const quem = async (d: number) => (await destinatariosDaCobranca({ store: c.store, porteiro: c.porta.porteiro }, { organizationId: c.org, agentId: "a", agora: dia(d) })).map((p) => p.id);
      expect([await quem(17), await quem(18)]).toEqual([[], [c.bento]]);
      expect((await c.store.listAuditLogs(c.org, {})).length).toBe(antes);
    });

    it("rotina vetada no último instante: nada sai, a reserva cai e a execução para", async () => {
      const ana = await c.usuario("Ana");
      await c.criar([{ oQue: "Tarefa A", quem: { nome: "Ana", usuarioId: ana } }, { oQue: "Tarefa B", quem: c.doBento }]);
      await expect(c.cobrar({ autorizar: async () => false })).rejects.toThrow(EnvioNaoAutorizadoError);
      expect(c.enviadas).toEqual([]);
      expect((await c.cobrancas()).map((x) => x.resultado)).toEqual(["falhou"]);
    });

    it("duas execuções ao mesmo tempo: cada pessoa recebe uma vez", async () => {
      await c.criar(["Tarefa A", "Tarefa B"].map((oQue) => ({ oQue, quem: c.doBento })));
      await Promise.all([c.cobrar(), c.cobrar()]);
      expect(c.enviadas).toHaveLength(1);
      expect(await c.cobrancas()).toHaveLength(2);
    });

    it("a mensagem que esperou só vale com todas as ações como estavam", async () => {
      const plano = await c.criar(["Tarefa A", "Tarefa B"].map((oQue) => ({ oQue, quem: c.doBento })));
      c.as(dia(18, 23));
      await c.cobrar();
      const [envio] = await c.store.envios.listarEnvios(c.org);
      expect(await cobrancaAindaVale(c.store, envio!, dia(19))).toBe(true);
      await atualizarAcao(c.store, c.org, plano.id, "A2", { status: "concluida" }, autor, dia(19, 1));
      expect(await cobrancaAindaVale(c.store, envio!, dia(19))).toBe(false);
    });

    it("a versão publicada lê a cobrança nova no retrato, sem telefone, e a cobrança dela vale aqui", async () => {
      await c.criar([{ oQue: "Lavar o cocho", quem: c.doBento }]);
      await c.cobrar();
      const [p] = await listarPlanos(c.store, c.org);
      expect(p!.acoes[0]!.cobrancas).toEqual([{ em: dia(18).toISOString(), para: "Bento Vaqueiro", escalada: false }]);
      c.as(dia(18, 15));
      expect((await c.cobrar()).pendentes).toBe(0);
    });
  });
}, { now });
