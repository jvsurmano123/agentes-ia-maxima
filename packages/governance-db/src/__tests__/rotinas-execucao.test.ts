/**
 * Rotinas agendadas (ADR-0024, SAA-264): o que foi revisado é o que sai, e cada ocorrência sai no máximo
 * uma vez. A mesma suíte roda no InMemoryGovernanceStore e, com GOVERNANCE_DB_TEST_URL, no Postgres.
 */
import { randomBytes, randomInt } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentDefinition } from "@maxima/shared-types";
import { runMigrations } from "../migrate.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";
import { RESERVA_ROTINA_MS, versaoDaRotina } from "../rotinas.js";
import type { GrupoWhatsappRecord, ModoEnvioRotina, ReservarExecucaoInput } from "../types.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const AREA = "dir-pecuaria";
const AGENTE = "fazenda-recria-suplementacao";
const LIBERADA = new Date("2026-12-17T09:00:00.000Z");
const OCORRENCIA = new Date("2026-12-17T10:00:00.000Z");
const min = (n: number, base = OCORRENCIA) => new Date(base.getTime() + n * 60_000);

let relogio = LIBERADA;
const now = () => relogio;
const recusaDeEntrada = { code: "ENTRADA_INVALIDA" };

function contrato(nome: string, obter: () => GovernanceStore) {
  describe(`${nome} — rotinas agendadas (SAA-264)`, () => {
    let store: GovernanceStore;
    let org: string;
    let outraOrg: string;
    let sessao: string;
    let segundoNumero: string;
    let doAssunto: GrupoWhatsappRecord;
    let outraArea: GrupoWhatsappRecord;

    const novoGrupo = (dados: Partial<{ areas: string[]; todasAreas: boolean; ativo: boolean }>, orgId = org) =>
      store.registrarGrupoWhatsapp(orgId, {
        wahaGroupId: `1203630${randomInt(1e9)}${randomInt(1e6)}@g.us`,
        nome: "Grupo de teste",
        sessionId: sessao,
        ...dados,
      });
    const criar = async (payload: Record<string, unknown> = {}, modo: ModoEnvioRotina = "real", orgId = org) => {
      const ag = await store.createAgendamento(orgId, { agentId: AGENTE, cronExpr: "0 7 * * *", payload });
      return modo === "bloqueada" ? ag : store.alterarModoEnvioAgendamento(orgId, ag.id, modo, null, { area: AREA });
    };
    const modo = async (id: string, orgId = org) => (await store.getAgendamento(orgId, id))!.modoEnvio;
    const eventos = async (eventType: string, orgId = org) => (await store.listAuditLogs(orgId, { eventType })).map((l) => l.payload);
    const automatica = (id: string, extra: Partial<ReservarExecucaoInput> = {}) =>
      store.reservarExecucaoRotina(org, id, {
        origem: "automatica",
        modo: "real",
        previstaEm: OCORRENCIA,
        correlationId: `cron:${id}`,
        agora: min(1),
        area: AREA,
        ...extra,
      });
    const manual = (id: string, extra: Partial<ReservarExecucaoInput> = {}) =>
      store.reservarExecucaoRotina(org, id, {
        origem: "manual",
        modo: "real",
        previstaEm: OCORRENCIA,
        correlationId: `cron-manual:${id}`,
        agora: min(-5),
        pedidoEm: min(-5),
        ...extra,
      });
    const reservada = async (p: ReturnType<typeof automatica>) => {
      const r = await p;
      if (!r.ok) throw new Error(`reserva recusada: ${r.motivo}`);
      return r;
    };

    beforeEach(async () => {
      relogio = LIBERADA;
      store = obter();
      const s = randomBytes(4).toString("hex");
      sessao = `numero-${s}`;
      org = (await store.createOrganizacao({ slug: `rotina-a-${s}`, nome: "Fazenda A", tipo: "cliente" })).id;
      outraOrg = (await store.createOrganizacao({ slug: `rotina-b-${s}`, nome: "Fazenda B", tipo: "cliente" })).id;
      await store.registrarSessaoWaha(org, { sessionName: sessao, riskProfile: "internal" });
      segundoNumero = `${sessao}-2`;
      await store.registrarSessaoWaha(org, { sessionName: segundoNumero, riskProfile: "farm" });
      doAssunto = await novoGrupo({ areas: [AREA] });
      outraArea = await novoGrupo({ areas: ["dir-financeiro"] });
    });

    describe("o destino é da Organização da rotina", () => {
      const recusa = { code: "ENTRADA_INVALIDA" };
      const deFora = async () => {
        const s = `numero-b-${randomBytes(4).toString("hex")}`;
        await store.registrarSessaoWaha(outraOrg, { sessionName: s, riskProfile: "farm" });
        const grupo = await store.registrarGrupoWhatsapp(outraOrg, { wahaGroupId: `1203631${randomInt(1e9)}${randomInt(1e6)}@g.us`, nome: "Grupo B", sessionId: s, todasAreas: true });
        const telefone = `55119${randomInt(1e7, 1e8)}`;
        const pessoa = await store.createUsuario(outraOrg, { nome: "Pessoa B", telefoneWhatsapp: telefone });
        return { sessao: s, grupo, telefone, pessoa };
      };

      it("criar, editar e religar recusam sessão, grupo e pessoa que não são dela", async () => {
        const b = await deFora();
        const boa = await criar({}, "bloqueada");
        const casos: Record<string, unknown>[] = [
          { sessionId: b.sessao, chatId: b.grupo.wahaGroupId },
          { sessionId: sessao, chatId: b.grupo.wahaGroupId },
          { sessionId: b.sessao, chatId: doAssunto.wahaGroupId },
          { sessionId: sessao, chatId: `${b.telefone}@c.us` },
          { sessionId: sessao, chatId: "5511900000000@c.us" },
          { sessionId: sessao, chatId: "123456789012345@lid" },
          { sessionId: "nao-registrada", chatId: doAssunto.wahaGroupId },
          { destino: { tipo: "grupo", grupoId: b.grupo.id } },
          { destino: { tipo: "privado", usuarioId: b.pessoa.id } },
          { destino: { tipo: "qualquer" } },
          { rotina: "cobranca_plano_acao", sessionId: b.sessao },
        ];
        for (const payload of casos) {
          await expect(criar(payload, "bloqueada"), JSON.stringify(payload)).rejects.toMatchObject(recusa);
          await expect(store.updateAgendamento(org, boa.id, { payload }), JSON.stringify(payload)).rejects.toMatchObject(recusa);
        }
        expect((await store.getAgendamento(org, boa.id))!.payload).toEqual({});
        expect(await store.listAgendamentos(org)).toHaveLength(1);
      });

      it("aceita os números dela e o da Organização interna, e a pessoa com ou sem o 9º dígito", async () => {
        const interna = await store.createOrganizacao({ slug: `rotina-i-${randomBytes(4).toString("hex")}`, nome: "Interna", tipo: "interna" });
        const daMaxima = `numero-i-${randomBytes(4).toString("hex")}`;
        await store.registrarSessaoWaha(interna.id, { sessionName: daMaxima, riskProfile: "internal" });
        const local = `9${randomInt(1e6, 1e7)}`;
        await store.createUsuario(org, { nome: "Pessoa A", telefoneWhatsapp: `55119${local}` });
        for (const payload of [
          { sessionId: sessao, chatId: doAssunto.wahaGroupId },
          { sessionId: daMaxima, chatId: doAssunto.wahaGroupId },
          { sessionId: daMaxima, chatId: `55119${local}@c.us` },
          { sessionId: daMaxima, chatId: `5511${local}@c.us` },
          { rotina: "cobranca_plano_acao", sessionId: daMaxima },
          { rotina: "cobranca_plano_acao" },
        ]) {
          expect((await criar(payload)).modoEnvio, JSON.stringify(payload)).toBe("real");
        }
        expect(await store.sessaoAtendeOrganizacao(org, daMaxima)).toBe(true);
        expect(await store.sessaoAtendeOrganizacao(org, "nao-registrada")).toBe(false);
        expect(await store.sessaoAtendeOrganizacao(outraOrg, sessao)).toBe(false);
      });

      it("o número mudou de dono depois do cadastro: liberar, reservar e enviar recusam; pausar continua possível", async () => {
        const numero = `numero-x-${randomBytes(4).toString("hex")}`;
        await store.registrarSessaoWaha(org, { sessionName: numero, riskProfile: "farm" });
        const payload = { sessionId: numero, chatId: doAssunto.wahaGroupId };
        const [liberada, bloqueada, emCurso] = [await criar(payload), await criar(payload, "bloqueada"), await criar(payload)];
        const r = await reservada(automatica(emCurso.id));
        await store.deleteSessaoWaha(org, numero);
        await store.registrarSessaoWaha(outraOrg, { sessionName: numero, riskProfile: "farm" });
        await expect(store.alterarModoEnvioAgendamento(org, bloqueada.id, "real", null, { area: AREA })).rejects.toMatchObject(recusa);
        expect(await manual(liberada.id)).toEqual({ ok: false, motivo: "destino_invalido" });
        expect(await modo(liberada.id)).toBe("real");
        expect(await automatica(liberada.id)).toEqual({ ok: false, motivo: "destino_invalido" });
        expect(await modo(liberada.id)).toBe("bloqueada");
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(1))).toBe(false);
        await expect(store.updateAgendamento(org, liberada.id, { cronExpr: "0 8 * * *" })).rejects.toMatchObject(recusa);
        expect(await store.updateAgendamento(org, liberada.id, { ativo: false })).toMatchObject({ ativo: false });
        await expect(store.updateAgendamento(org, liberada.id, { ativo: true })).rejects.toMatchObject(recusa);
      });
    });

    describe("número do grupo de destino", () => {
      const recusa = { code: "ENTRADA_INVALIDA" };
      const numeroDeOutra = async () => {
        const nome = `numero-c-${randomBytes(4).toString("hex")}`;
        await store.registrarSessaoWaha(outraOrg, { sessionName: nome, riskProfile: "farm" });
        return nome;
      };

      it.each([
        ["grupo da área", () => ({})],
        ["grupo escolhido", () => ({ destino: { tipo: "grupo", grupoId: doAssunto.id } })],
      ] as const)("%s: liberar, reservar e enviar conferem o número; pausar continua possível", async (_caso, payload) => {
        const [bloqueada, emCurso] = [await criar(payload(), "bloqueada"), await criar(payload())];
        const r = await reservada(automatica(emCurso.id));
        await store.updateGrupoWhatsapp(org, doAssunto.id, { sessionId: await numeroDeOutra() });
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(1))).toBe(false);
        await expect(store.alterarModoEnvioAgendamento(org, bloqueada.id, "real", null, { area: AREA })).rejects.toMatchObject(recusa);
        await expect(store.alterarModoEnvioAgendamento(org, bloqueada.id, "simulacao", null, { area: AREA })).rejects.toMatchObject(recusa);
        expect(await manual(bloqueada.id, { area: AREA })).toEqual({ ok: false, motivo: "destino_invalido" });
        expect(await store.updateAgendamento(org, bloqueada.id, { ativo: false })).toMatchObject({ ativo: false });
        expect(await store.alterarModoEnvioAgendamento(org, emCurso.id, "bloqueada", null)).toMatchObject({ modoEnvio: "bloqueada" });
      });

      it("cadastro com grupo escolhido confere o número; os outros grupos não interferem", async () => {
        await store.updateGrupoWhatsapp(org, outraArea.id, { sessionId: await numeroDeOutra() });
        await expect(criar({ destino: { tipo: "grupo", grupoId: outraArea.id } }, "bloqueada")).rejects.toMatchObject(recusa);
        expect((await criar({ destino: { tipo: "grupo", grupoId: doAssunto.id } })).modoEnvio).toBe("real");
        expect((await criar()).modoEnvio).toBe("real");
      });
    });

    describe("destino nulo vale o mesmo que ausente", () => {
      it("a área é conferida na reserva e o grupo da área entra na versão", async () => {
        const [nulo, ausente] = [await criar({ destino: null }), await criar({})];
        for (const ag of [nulo, ausente]) {
          expect(await automatica(ag.id, { area: "dir-financeiro" })).toEqual({ ok: false, motivo: "desatualizada" });
          expect(await modo(ag.id)).toBe("bloqueada");
        }
        const refeita = await criar({ destino: null });
        expect((await automatica(refeita.id)).ok).toBe(true);
      });

      it("mudar a área do agente bloqueia a rotina", async () => {
        await store.upsertAgente(org, { definition: { id: AGENTE, nome: "Ajustado", parentDirectorId: AREA }, origin: "canonical_override", identidade: { nome: "Ajustado", tier: 2, front: "cliente", parentDirectorId: AREA } });
        const [nulo, fixa] = [await criar({ destino: null }), await criar({ destino: { tipo: "grupo", grupoId: doAssunto.id } })];
        await store.updateAgente(org, AGENTE, { definition: { parentDirectorId: "dir-financeiro" } });
        expect([await modo(nulo.id), await modo(fixa.id)]).toEqual(["bloqueada", "real"]);
      });

      it("com endereço escrito, vale o endereço e ele é conferido", async () => {
        const deFora = await novoGrupo({ todasAreas: true }, outraOrg);
        await expect(criar({ destino: null, sessionId: sessao, chatId: deFora.wahaGroupId }, "bloqueada")).rejects.toMatchObject(recusaDeEntrada);
        await expect(criar({ destino: null, sessionId: "nao-registrada", chatId: doAssunto.wahaGroupId }, "bloqueada")).rejects.toMatchObject(recusaDeEntrada);
        const ag = await criar({ destino: null, sessionId: sessao, chatId: outraArea.wahaGroupId });
        // O endereço não depende da área do agente.
        expect((await automatica(ag.id, { area: "dir-financeiro" })).ok).toBe(true);
      });
    });

    it("clique com a versão da tela: vale só enquanto a rotina e o destino são os mesmos", async () => {
      const ag = await criar();
      const versao = versaoDaRotina(ag, { grupos: await store.listGruposWhatsapp(org), usuarios: await store.listUsuarios(org) }, AREA);
      await store.updateGrupoWhatsapp(org, outraArea.id, { areas: [AREA] });
      expect(await manual(ag.id, { versao, area: AREA })).toEqual({ ok: false, motivo: "desatualizada" });
      await store.updateGrupoWhatsapp(org, outraArea.id, { areas: ["dir-financeiro"] });
      const agora = versaoDaRotina(ag, { grupos: await store.listGruposWhatsapp(org), usuarios: await store.listUsuarios(org) }, AREA);
      expect((await manual(ag.id, { versao: agora, area: AREA })).ok).toBe(true);
    });

    describe("mudança de destino", () => {
      it.each([
        ["número", { sessionId: "outro-numero" }],
        ["ativo", { ativo: false }],
        ["áreas", { areas: ["dir-financeiro"] }],
        ["todas as áreas", { todasAreas: true }],
      ])("mudar %s do grupo bloqueia só as rotinas que dependem dele", async (_caso, patch) => {
        const daArea = await criar();
        const doGrupo = await criar({ destino: { tipo: "grupo", grupoId: doAssunto.id } }, "simulacao");
        const deOutroGrupo = await criar({ destino: { tipo: "grupo", grupoId: outraArea.id } });
        const antigo = await criar({ sessionId: sessao, chatId: outraArea.wahaGroupId });
        const nuncaLiberada = await criar({}, "bloqueada");
        await store.updateGrupoWhatsapp(org, doAssunto.id, patch);
        expect(await Promise.all([daArea, doGrupo, deOutroGrupo, antigo].map((r) => modo(r.id)))).toEqual(["bloqueada", "bloqueada", "real", "real"]);
        const rebaixadas = (await eventos("agendamento.modo_alterado")).filter((p) => p.novo === "bloqueada");
        expect(rebaixadas).toHaveLength(2);
        expect(rebaixadas).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ agendamentoId: daArea.id, anterior: "real", autor: "sistema", motivo: "grupo_alterado", grupoId: doAssunto.id }),
            expect.objectContaining({ agendamentoId: doGrupo.id, anterior: "simulacao" }),
          ]),
        );
        expect(await store.getAgendamento(org, daArea.id)).toMatchObject({ versaoLiberada: null, areaLiberada: null, modoAlteradoPor: "sistema" });
        expect(await modo(nuncaLiberada.id)).toBe("bloqueada");
      });

      it("mudar só o nome, ou reenviar as mesmas áreas, mantém a liberação", async () => {
        const ag = await criar();
        await store.updateGrupoWhatsapp(org, doAssunto.id, { nome: "Pecuária" });
        relogio = min(-30);
        await store.updateGrupoWhatsapp(org, doAssunto.id, { areas: [AREA], ativo: true });
        expect(await modo(ag.id)).toBe("real");
      });

      it("grupo de outra área não mexe na rotina; apagar o grupo dela bloqueia", async () => {
        const ag = await criar();
        await store.updateGrupoWhatsapp(org, outraArea.id, { ativo: false });
        await store.deleteGrupoWhatsapp(org, outraArea.id);
        expect(await modo(ag.id)).toBe("real");
        await store.deleteGrupoWhatsapp(org, doAssunto.id);
        expect(await modo(ag.id)).toBe("bloqueada");
      });

      it("criar grupo já ativo que pode receber bloqueia; pausado, de outra área ou de outra Organização, não", async () => {
        const ag = await criar();
        const vizinha = await criar({}, "real", outraOrg);
        await novoGrupo({ areas: [AREA], ativo: false });
        await novoGrupo({ areas: ["dir-financeiro"] });
        expect(await modo(ag.id)).toBe("real");
        await novoGrupo({ todasAreas: true });
        expect(await modo(ag.id)).toBe("bloqueada");
        expect(await modo(vizinha.id, outraOrg)).toBe("real");
      });

      it("mudar o telefone ou desativar a pessoa bloqueia a rotina do privado dela", async () => {
        const pessoa = await store.createUsuario(org, { nome: "Pessoa Um", telefoneWhatsapp: `55119${randomInt(1e7, 1e8)}` });
        const ag = await criar({ destino: { tipo: "privado", usuarioId: pessoa.id } });
        const daArea = await criar();
        await store.updateUsuario(org, pessoa.id, { nome: "Pessoa Um Silva" });
        expect(await modo(ag.id)).toBe("real");
        await store.updateUsuario(org, pessoa.id, { ativo: false });
        expect([await modo(ag.id), await modo(daArea.id)]).toEqual(["bloqueada", "real"]);
      });

      it("apagar a pessoa bloqueia a rotina do privado dela", async () => {
        const pessoa = await store.createUsuario(org, { nome: "Pessoa Dois", telefoneWhatsapp: `55119${randomInt(1e7, 1e8)}` });
        const ag = await criar({ destino: { tipo: "privado", usuarioId: pessoa.id } });
        await store.deleteUsuario(org, pessoa.id);
        expect(await modo(ag.id)).toBe("bloqueada");
        expect(await eventos("agendamento.modo_alterado")).toContainEqual(expect.objectContaining({ agendamentoId: ag.id, motivo: "pessoa_excluida" }));
      });

      it("formato antigo com o chat de um grupo ou de uma pessoa cadastrada segue as mesmas regras", async () => {
        const telefone = `55119${randomInt(1e7, 1e8)}`;
        const pessoa = await store.createUsuario(org, { nome: "Pessoa Três", telefoneWhatsapp: telefone });
        const antiga = (chatId: string) => criar({ sessionId: sessao, chatId });
        const [doGrupo, daPessoa] = [await antiga(doAssunto.wahaGroupId), await antiga(`${telefone}@c.us`)];
        await store.updateGrupoWhatsapp(org, doAssunto.id, { ativo: false });
        expect([await modo(doGrupo.id), await modo(daPessoa.id)]).toEqual(["bloqueada", "real"]);
        await store.updateUsuario(org, pessoa.id, { ativo: false });
        expect(await modo(daPessoa.id)).toBe("bloqueada");
        const apagado = await antiga(outraArea.wahaGroupId);
        await store.deleteGrupoWhatsapp(org, outraArea.id);
        expect(await modo(apagado.id)).toBe("bloqueada");
      });

      it("mudar a área do agente bloqueia a rotina que vai para o grupo da área", async () => {
        const definition: AgentDefinition = {
          id: "fazenda-agente-teste",
          nome: "Agente de Teste",
          tier: 2,
          front: "cliente",
          parentDirectorId: AREA,
          subordinateIds: [],
          descricao: "Agente usado só neste teste.",
          minNivelPermissao: 1,
          defaultModel: "anthropic/claude-sonnet-4-6",
          deterministicToolIds: [],
          requiredExternalCapabilities: [],
          skillIds: [],
          requiresCrossModelAudit: false,
          hasIrreversibleActions: false,
          status: "sandbox",
        };
        await store.createAgenteDinamico(org, { definition });
        const nova = async (payload: Record<string, unknown>) => {
          const ag = await store.createAgendamento(org, { agentId: definition.id, cronExpr: "0 7 * * *", payload });
          return store.alterarModoEnvioAgendamento(org, ag.id, "real", null, { area: AREA });
        };
        const daArea = await nova({});
        const fixa = await nova({ destino: { tipo: "grupo", grupoId: doAssunto.id } });
        await store.updateAgente(org, definition.id, { definition: { nome: "Agente Renomeado" } });
        expect(await modo(daArea.id)).toBe("real");
        await store.updateAgente(org, definition.id, { definition: { parentDirectorId: "dir-financeiro" } });
        expect([await modo(daArea.id), await modo(fixa.id)]).toEqual(["bloqueada", "real"]);
        // O relógio do teste é fixo: os registros empatam no horário e a ordem entre eles não vale.
        expect(await eventos("agendamento.modo_alterado")).toContainEqual(expect.objectContaining({ agendamentoId: daArea.id, motivo: "area_do_agente" }));
        await store.deleteAgente(org, definition.id);
        expect(await modo(fixa.id)).toBe("bloqueada");
        expect(await eventos("agendamento.modo_alterado")).toContainEqual(expect.objectContaining({ agendamentoId: fixa.id, motivo: "agente_excluido" }));
      });

      it("remover o ajuste do agente bloqueia as rotinas dele, e só as dele", async () => {
        const [doAgente, vizinha] = [await criar(), await criar({}, "real", outraOrg)];
        await store.upsertAgente(org, { definition: { id: AGENTE, nome: "Nome ajustado" }, origin: "canonical_override", identidade: { nome: "Nome ajustado", tier: 2, front: "cliente", parentDirectorId: AREA } });
        await store.alterarModoEnvioAgendamento(org, doAgente.id, "real", null, { area: AREA });
        expect((await store.apagarAjusteAgente(org, AGENTE)).removido).toBe(true);
        expect([await modo(doAgente.id), await modo(vizinha.id, outraOrg)]).toEqual(["bloqueada", "real"]);
        expect(await eventos("agendamento.modo_alterado")).toContainEqual(expect.objectContaining({ agendamentoId: doAgente.id, motivo: "ajuste_removido" }));
      });
    });

    describe("liberação", () => {
      it("exige a versão revisada e recusa se a rotina ou o destino mudou", async () => {
        const ag = await criar({}, "bloqueada");
        const versaoAtual = async () => {
          const estado = { grupos: await store.listGruposWhatsapp(org), usuarios: await store.listUsuarios(org) };
          return versaoDaRotina((await store.getAgendamento(org, ag.id))!, estado, AREA);
        };
        const liberar = (versao: string) => store.alterarModoEnvioAgendamento(org, ag.id, "real", null, { versao, area: AREA });
        const revisada = await versaoAtual();
        await store.updateGrupoWhatsapp(org, doAssunto.id, { sessionId: segundoNumero });
        await expect(liberar(revisada)).rejects.toMatchObject({ code: "CONFLITO" });
        const segunda = await versaoAtual();
        await store.updateAgendamento(org, ag.id, { payload: { prompt: "outro texto" } });
        await expect(liberar(segunda)).rejects.toMatchObject({ code: "CONFLITO" });
        expect(await modo(ag.id)).toBe("bloqueada");
        expect(await eventos("agendamento.modo_alterado")).toEqual([]);
        const atual = await versaoAtual();
        expect(await liberar(atual)).toMatchObject({ modoEnvio: "real", versaoLiberada: atual, areaLiberada: AREA });
      });
    });

    describe("reserva", () => {
      it("muitos disparos da mesma ocorrência: um só reserva", async () => {
        const ag = await criar();
        const rs = await Promise.all([...Array.from({ length: 6 }, () => automatica(ag.id)), manual(ag.id, { agora: min(1), pedidoEm: min(1) })]);
        expect(rs.filter((r) => r.ok)).toHaveLength(1);
        expect(rs.filter((r) => !r.ok).every((r) => !r.ok && r.motivo === "em_execucao")).toBe(true);
      });

      it("cobranças da mesma Organização não rodam juntas; a que esperou continua valendo", async () => {
        const cobranca = { rotina: "cobranca_plano_acao" };
        const [a, b, comum] = [await criar(cobranca), await criar(cobranca), await criar()];
        const vizinha = await criar(cobranca, "real", outraOrg);
        const rs = await Promise.all([automatica(a.id), automatica(b.id)]);
        expect(rs.filter((r) => r.ok)).toHaveLength(1);
        expect(rs.find((r) => !r.ok)).toEqual({ ok: false, motivo: "em_execucao" });
        expect((await automatica(comum.id)).ok).toBe(true);
        expect((await store.reservarExecucaoRotina(outraOrg, vizinha.id, { origem: "manual", modo: "real", previstaEm: null, correlationId: "v", agora: min(1) })).ok).toBe(true);
        const primeira = rs.find((r) => r.ok) as Extract<Awaited<ReturnType<typeof automatica>>, { ok: true }>;
        const outra = primeira.rotina.id === a.id ? b.id : a.id;
        await store.finalizarExecucaoRotina(org, primeira.execucao.id, "concluida", min(2));
        const segunda = await reservada(automatica(outra, { agora: min(3) }));
        // Se a segunda cair, a primeira não fica presa a ela.
        const venceu = new Date(min(3).getTime() + RESERVA_ROTINA_MS);
        expect((await manual(primeira.rotina.id, { agora: venceu, pedidoEm: venceu, previstaEm: null })).ok).toBe(true);
        expect(await store.autorizarEnvioRotina(org, segunda.execucao.id, venceu)).toBe(false);
      });

      it("ocorrência encerrada não volta, nem para um clique que chegou antes do fim", async () => {
        const ag = await criar();
        const r = await reservada(automatica(ag.id));
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(2))).toBe(true);
        expect(await store.finalizarExecucaoRotina(org, r.execucao.id, "concluida", min(3))).toBe(true);
        expect(await store.finalizarExecucaoRotina(org, r.execucao.id, "falhou", min(3))).toBe(false);
        expect(await automatica(ag.id, { agora: min(4) })).toEqual({ ok: false, motivo: "ja_tratada" });
        expect(await manual(ag.id, { agora: min(4), pedidoEm: min(2) })).toEqual({ ok: false, motivo: "ja_executada" });
        expect((await manual(ag.id, { agora: min(5), pedidoEm: min(5), previstaEm: null })).ok).toBe(true);
      });

      it.each([
        ["pausada", (id: string) => store.updateAgendamento(org, id, { ativo: false }), "pausada"],
        ["bloqueada", (id: string) => store.alterarModoEnvioAgendamento(org, id, "bloqueada", null), "bloqueada"],
        ["apagada", (id: string) => store.deleteAgendamento(org, id), "inexistente"],
        ["editada", (id: string) => store.updateAgendamento(org, id, { payload: { prompt: "outro" } }), "bloqueada"],
      ] as const)("rotina %s depois da listagem não reserva, e já reservada não envia", async (_caso, mudar, motivo) => {
        const [a, b] = [await criar(), await criar()];
        await mudar(a.id);
        expect(await automatica(a.id)).toEqual({ ok: false, motivo });
        const r = await reservada(automatica(b.id));
        relogio = min(2);
        await mudar(b.id);
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(3))).toBe(false);
      });

      it("grupo trocado ou rotina relida e liberada de novo durante a execução não envia pela reserva antiga", async () => {
        const ag = await criar();
        const r = await reservada(automatica(ag.id));
        expect(r.grupos.map((g) => g.id).sort()).toEqual([doAssunto.id, outraArea.id].sort());
        relogio = min(2);
        await store.updateGrupoWhatsapp(org, doAssunto.id, { sessionId: segundoNumero });
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(3))).toBe(false);
        await store.alterarModoEnvioAgendamento(org, ag.id, "real", null, { area: AREA });
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(3))).toBe(false);
      });

      it("liberação sem a versão atual do destino ou da área volta a bloqueada na reserva", async () => {
        const ag = await criar();
        expect(await automatica(ag.id, { area: "dir-financeiro" })).toEqual({ ok: false, motivo: "desatualizada" });
        expect(await modo(ag.id)).toBe("bloqueada");
        expect(await eventos("agendamento.modo_alterado")).toContainEqual(expect.objectContaining({ novo: "bloqueada", motivo: "liberacao_desatualizada" }));
      });

      it("só vale ocorrência posterior à liberação e a religar", async () => {
        const ag = await criar();
        expect(await automatica(ag.id, { previstaEm: LIBERADA })).toEqual({ ok: false, motivo: "ja_tratada" });
        await store.updateAgendamento(org, ag.id, { ativo: false });
        relogio = min(1);
        expect(await store.updateAgendamento(org, ag.id, { ativo: true })).toMatchObject({ modoEnvio: "real", religadaEm: min(1).toISOString() });
        expect(await automatica(ag.id, { agora: min(2) })).toEqual({ ok: false, motivo: "ja_tratada" });
      });

      it("rotina em simulação reserva só para simular, e simulação nunca autoriza envio", async () => {
        const ag = await criar({}, "simulacao");
        expect(await automatica(ag.id)).toEqual({ ok: false, motivo: "bloqueada" });
        const r = await reservada(automatica(ag.id, { modo: "simulacao" }));
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(2))).toBe(false);
      });
    });

    describe("queda no meio", () => {
      it("vira interrompida uma vez, não repete a ocorrência e libera o clique", async () => {
        const ag = await criar();
        const r = await reservada(automatica(ag.id));
        await store.autorizarEnvioRotina(org, r.execucao.id, min(1));
        const venceu = new Date(min(1).getTime() + RESERVA_ROTINA_MS);
        expect(await manual(ag.id, { agora: min(3), pedidoEm: min(3) })).toEqual({ ok: false, motivo: "em_execucao" });
        expect(await store.interromperExecucoesVencidas(org, new Date(venceu.getTime() - 1))).toBe(0);
        expect(await store.interromperExecucoesVencidas(org, venceu)).toBe(1);
        expect(await store.interromperExecucoesVencidas(org, venceu)).toBe(0);
        expect(await eventos("rotina.interrompida")).toMatchObject([{ agendamentoId: ag.id, origem: "automatica", envios: 1 }]);
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, venceu)).toBe(false);
        expect(await store.finalizarExecucaoRotina(org, r.execucao.id, "concluida", venceu)).toBe(false);
        expect(await automatica(ag.id, { agora: venceu })).toEqual({ ok: false, motivo: "ja_tratada" });
        const depois = new Date(venceu.getTime() + 1000);
        expect((await manual(ag.id, { agora: depois, pedidoEm: depois, previstaEm: null })).ok).toBe(true);
      });

      it("a própria reserva seguinte encerra a que venceu", async () => {
        const ag = await criar({}, "bloqueada");
        await reservada(manual(ag.id));
        const depois = new Date(min(-5).getTime() + RESERVA_ROTINA_MS + 1);
        expect((await manual(ag.id, { agora: depois, pedidoEm: depois })).ok).toBe(true);
        expect(await eventos("rotina.interrompida")).toHaveLength(1);
      });
    });

    describe("clique manual", () => {
      it("pula a próxima ocorrência só quando um envio é autorizado", async () => {
        const ag = await criar();
        const semEnvio = await reservada(manual(ag.id));
        await store.finalizarExecucaoRotina(org, semEnvio.execucao.id, "falhou", min(-4));
        expect(await eventos("rotina.pulada")).toEqual([]);
        const r = await reservada(manual(ag.id, { agora: min(-3), pedidoEm: min(-3) }));
        await store.autorizarEnvioRotina(org, r.execucao.id, min(-3));
        await store.autorizarEnvioRotina(org, r.execucao.id, min(-2));
        await store.finalizarExecucaoRotina(org, r.execucao.id, "concluida", min(-2));
        expect(await eventos("rotina.pulada")).toMatchObject([{ agendamentoId: ag.id, previstaEm: OCORRENCIA.toISOString() }]);
        expect(await automatica(ag.id)).toEqual({ ok: false, motivo: "ja_tratada" });
        expect((await automatica(ag.id, { previstaEm: min(1440), agora: min(1441) })).ok).toBe(true);
      });

      it.each([
        ["texto", (id: string) => store.updateAgendamento(org, id, { payload: { prompt: "outro" } })],
        ["destino", () => store.updateGrupoWhatsapp(org, doAssunto.id, { sessionId: "outro-numero" })],
        ["pausa", (id: string) => store.updateAgendamento(org, id, { ativo: false })],
      ] as const)("mudança no meio (%s) para o envio do clique", async (_caso, mudar) => {
        const ag = await criar({}, "bloqueada");
        const r = await reservada(manual(ag.id));
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(-5))).toBe(true);
        await mudar(ag.id);
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(-4))).toBe(false);
      });

      it("em rotina bloqueada envia sem pular nada", async () => {
        const ag = await criar({}, "bloqueada");
        const r = await reservada(manual(ag.id));
        expect(await store.autorizarEnvioRotina(org, r.execucao.id, min(-5))).toBe(true);
        expect(await eventos("rotina.pulada")).toEqual([]);
        expect((await store.getAgendamento(org, ag.id))!.ocorrenciasAte).toBeNull();
      });
    });

    it("ocorrência perdida é registrada uma única vez e não sai depois", async () => {
      const ag = await criar();
      const perdidas = { primeira: OCORRENCIA, ultima: OCORRENCIA, quantidade: 1, motivo: "atraso" as const };
      const rs = await Promise.all([1, 2, 3].map(() => store.registrarOcorrenciasPerdidas(org, ag.id, perdidas)));
      expect(rs.filter(Boolean)).toHaveLength(1);
      expect(await eventos("rotina.perdida")).toEqual([
        { agendamentoId: ag.id, primeira: OCORRENCIA.toISOString(), ultima: OCORRENCIA.toISOString(), quantidade: 1, motivo: "atraso" },
      ]);
      expect(await automatica(ag.id)).toEqual({ ok: false, motivo: "ja_tratada" });
      const bloqueada = await criar({}, "bloqueada");
      expect(await store.registrarOcorrenciasPerdidas(org, bloqueada.id, perdidas)).toBe(false);
    });

    it("execução e rotina de outra Organização não existem aqui", async () => {
      const ag = await criar();
      const r = await reservada(automatica(ag.id));
      expect(await store.reservarExecucaoRotina(outraOrg, ag.id, { origem: "manual", modo: "real", previstaEm: null, correlationId: "x", agora: min(1) })).toEqual({
        ok: false,
        motivo: "inexistente",
      });
      expect(await store.autorizarEnvioRotina(outraOrg, r.execucao.id, min(1))).toBe(false);
      expect(await store.finalizarExecucaoRotina(outraOrg, r.execucao.id, "concluida", min(1))).toBe(false);
      expect(await store.interromperExecucoesVencidas(outraOrg, min(60))).toBe(0);
    });
  });
}

contrato("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX, now }));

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
  contrato("PostgresGovernanceStore", () => new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, now, cadastroInicial: true }));

  it("ping do banco: escreve de verdade e não deixa linha", async () => {
    const store = new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, now });
    const org = await store.createOrganizacao({ slug: `ping-${randomBytes(4).toString("hex")}`, nome: "Ping", tipo: "cliente" });
    await pool.query("create table if not exists public.ping_teste (op text, org uuid)");
    await pool.query(`create or replace function public.ping_teste_fn() returns trigger language plpgsql security definer as $$
      begin insert into public.ping_teste values (tg_op, coalesce(new.organization_id, old.organization_id)); return null; end $$`);
    await pool.query(`create or replace trigger ping_teste_tg after insert or delete on public.whatsapp_inbound_dedup
      for each row execute function public.ping_teste_fn()`);
    try {
      await store.pingBanco(org.id);
      const { rows } = await pool.query("select op from public.ping_teste where org = $1", [org.id]);
      expect(rows.map((r) => r.op)).toEqual(["INSERT", "DELETE"]);
      const resto = await pool.query("select 1 from public.whatsapp_inbound_dedup where organization_id = $1", [org.id]);
      expect(resto.rowCount).toBe(0);
    } finally {
      await pool.query("drop trigger ping_teste_tg on public.whatsapp_inbound_dedup");
      await pool.query("drop function public.ping_teste_fn()");
      await pool.query("drop table public.ping_teste");
    }
  });

  it("0013 é aditiva: rotina liberada antes dela fica sem versão e volta a bloqueada no primeiro disparo", async () => {
    relogio = LIBERADA;
    const store = new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, now, cadastroInicial: true });
    const org = await store.createOrganizacao({ slug: `rotina-legado-${randomBytes(4).toString("hex")}`, nome: "Legado", tipo: "cliente" });
    const ag = await store.createAgendamento(org.id, { agentId: AGENTE, cronExpr: "0 7 * * *" });
    // Como a versão publicada grava hoje: só o modo, sem versão nem área.
    await pool.query("update public.agendamentos_org set modo_envio = 'real', modo_alterado_em = $2 where id = $1", [ag.id, LIBERADA]);
    const r = await store.reservarExecucaoRotina(org.id, ag.id, {
      origem: "automatica",
      modo: "real",
      previstaEm: OCORRENCIA,
      correlationId: "legado",
      agora: min(1),
      area: AREA,
    });
    expect(r).toEqual({ ok: false, motivo: "desatualizada" });
    expect((await store.getAgendamento(org.id, ag.id))!.modoEnvio).toBe("bloqueada");
  });
});
