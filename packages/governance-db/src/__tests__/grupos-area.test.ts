/**
 * Número da Máxima e Grupos de Área (migration 0011, ADR-0015) — contrato do GovernanceStore:
 * configuração do grupo, LID do número, participantes, mensagens recentes, atividade e kit.
 * Mesma suíte para InMemory e (opcionalmente) Postgres real via GOVERNANCE_DB_TEST_URL.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { KitItem } from "@maxima/shared-types";
import { GovernanceError } from "../rules.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";
import { runMigrations } from "../migrate.js";
import { PREFIXO_CORRELACAO_APRESENTACAO, type OrganizacaoRecord } from "../types.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";

async function expectGovErr(p: Promise<unknown>, code: GovernanceError["code"]): Promise<void> {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof GovernanceError && e.code === code);
}

const sufixo = () => randomBytes(4).toString("hex");
const grupoJid = () => `1203630${randomInt(10_000_000, 99_999_999)}${randomInt(100, 999)}@g.us`;
const telefone = () => `55${randomInt(11, 99)}9${String(randomInt(0, 99_999_999)).padStart(8, "0")}`;

interface Mundo {
  maxima: OrganizacaoRecord;
  fazA: OrganizacaoRecord;
  fazB: OrganizacaoRecord;
  sessao: string;
}

async function semear(store: GovernanceStore): Promise<Mundo> {
  const s = sufixo();
  const maxima = await store.createOrganizacao({ slug: `maxima-ga-${s}`, nome: "Máxima", tipo: "interna" });
  const fazA = await store.createOrganizacao({ slug: `faz-a-ga-${s}`, nome: "Fazenda A", tipo: "cliente" });
  const fazB = await store.createOrganizacao({ slug: `faz-b-ga-${s}`, nome: "Fazenda B", tipo: "cliente" });
  const sessao = `maxima-${s}`;
  await store.registrarSessaoWaha(maxima.id, { sessionName: sessao, riskProfile: "internal" });
  return { maxima, fazA, fazB, sessao };
}

function item(nome: string, extra: Partial<KitItem> = {}): KitItem {
  return {
    nome,
    areas: ["diretor-financeiro"],
    todasAreas: false,
    membros: [],
    status: "pendente",
    wahaGroupId: null,
    grupoId: null,
    conviteUrl: null,
    naoAdicionados: [],
    erro: null,
    ...extra,
  };
}

function contratoGruposArea(nome: string, obterStore: () => GovernanceStore) {
  describe(`${nome} — Grupos de Área`, () => {
    it("grupo sem Áreas fica sem configuração; com Áreas ou Todas grava quem configurou e quando", async () => {
      const store = obterStore();
      const m = await semear(store);
      const semConfig = await store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Grupo novo", sessionId: m.sessao });
      expect(semConfig).toMatchObject({ areas: [], todasAreas: false, nivelNaoCadastrado: 0, configuradoEm: null, configuradoPor: null });
      expect(semConfig.criadoEm).toMatch(/^\d{4}-\d{2}-\d{2}T/);

      const comAreas = await store.registrarGrupoWhatsapp(m.fazA.id, {
        wahaGroupId: grupoJid(),
        nome: "Fazenda A · Financeiro",
        sessionId: m.sessao,
        areas: ["diretor-financeiro", "diretor-financeiro", "diretor-pessoas"],
        nivelNaoCadastrado: 1,
        numeroEAdmin: true,
        configuradoPor: "CLC Teste",
      });
      expect(comAreas.areas).toEqual(["diretor-financeiro", "diretor-pessoas"]);
      expect(comAreas).toMatchObject({ todasAreas: false, nivelNaoCadastrado: 1, numeroEAdmin: true, configuradoPor: "CLC Teste" });
      expect(comAreas.configuradoEm).not.toBeNull();

      const configurado = await store.updateGrupoWhatsapp(m.fazA.id, semConfig.id, { todasAreas: true, configuradoPor: "Operador" });
      expect(configurado).toMatchObject({ todasAreas: true, configuradoPor: "Operador" });
      expect(configurado.configuradoEm).not.toBeNull();

      const pausado = await store.updateGrupoWhatsapp(m.fazA.id, semConfig.id, { ativo: false });
      expect(pausado).toMatchObject({ ativo: false, todasAreas: true });
      const apresentado = await store.updateGrupoWhatsapp(m.fazA.id, semConfig.id, { apresentacaoEnviadaEm: "2026-12-19T12:00:00.000Z" });
      expect(apresentado.apresentacaoEnviadaEm).toBe("2026-12-19T12:00:00.000Z");
    });

    it("recusa configuração sem Área, Área inválida e Nível acima de 2", async () => {
      const store = obterStore();
      const m = await semear(store);
      const g = await store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Grupo", sessionId: m.sessao, todasAreas: true });
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, g.id, { todasAreas: false }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, g.id, { areas: ["com espaço"] }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, g.id, { nivelNaoCadastrado: 3 }), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Grupo", sessionId: m.sessao, nivelNaoCadastrado: -1 }),
        "ENTRADA_INVALIDA",
      );
      // O Nível continua valendo sozinho, sem reconfigurar as Áreas.
      const atualizado = await store.updateGrupoWhatsapp(m.fazA.id, g.id, { nivelNaoCadastrado: 2 });
      expect(atualizado).toMatchObject({ nivelNaoCadastrado: 2, todasAreas: true });
    });

    it("guarda o LID do número sem o sufixo de aparelho e recusa LID inválido", async () => {
      const store = obterStore();
      const m = await semear(store);
      const s1 = await store.atualizarStatusSessaoWaha(m.sessao, "WORKING", undefined, { lid: "123456789012345:23@lid" });
      expect(s1?.lid).toBe("123456789012345@lid");
      expect((await store.findSessaoWahaByName(m.sessao))?.lid).toBe("123456789012345@lid");
      const s2 = await store.atualizarStatusSessaoWaha(m.sessao, "WORKING", undefined, { phoneNumber: "5565999990000" });
      expect(s2?.lid).toBe("123456789012345@lid");
      await expectGovErr(store.atualizarStatusSessaoWaha(m.sessao, "WORKING", undefined, { lid: "5565999990000@s.whatsapp.net" }), "ENTRADA_INVALIDA");
    });

    it("participantes: substitui a lista, aplica eventos e acha os grupos de um telefone", async () => {
      const store = obterStore();
      const m = await semear(store);
      const g = await store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Pecuária", sessionId: m.sessao, todasAreas: true });
      const tel1 = telefone();
      const tel2 = telefone();
      const lista = await store.substituirParticipantesGrupo(m.fazA.id, g.id, [
        { participante: `${tel1}@s.whatsapp.net`, nome: "Zé", papel: "membro" },
        { participante: `${tel1}@s.whatsapp.net`, nome: "Zé da Silva", papel: "membro" },
        { participante: "987654321098765@lid", telefone: `+${tel2}`, nome: "Ana", papel: "superadmin" },
      ]);
      expect(lista).toHaveLength(2);
      expect(lista[0]).toMatchObject({ participante: "987654321098765@lid", telefone: tel2, papel: "superadmin" });
      expect(lista[1]).toMatchObject({ participante: `${tel1}@s.whatsapp.net`, telefone: tel1, nome: "Zé da Silva", papel: "membro" });
      expect((await store.listGruposWhatsapp(m.fazA.id)).find((x) => x.id === g.id)?.participantesAtualizadosEm).not.toBeNull();

      const tel3 = telefone();
      await store.aplicarParticipantesGrupo(m.fazA.id, g.id, "add", [{ participante: `${tel3}@s.whatsapp.net` }]);
      await store.aplicarParticipantesGrupo(m.fazA.id, g.id, "promote", [{ participante: `${tel1}@s.whatsapp.net` }]);
      let atual = await store.listParticipantesGrupo(m.fazA.id, g.id);
      expect(atual.map((p) => [p.telefone, p.papel])).toEqual([
        [tel2, "superadmin"],
        [tel1, "admin"],
        [tel3, "membro"],
      ]);
      expect(atual.find((p) => p.telefone === tel1)?.nome).toBe("Zé da Silva");

      await store.aplicarParticipantesGrupo(m.fazA.id, g.id, "demote", [{ participante: `${tel1}@s.whatsapp.net` }]);
      await store.aplicarParticipantesGrupo(m.fazA.id, g.id, "remove", [{ participante: `${tel3}@s.whatsapp.net` }]);
      atual = await store.listParticipantesGrupo(m.fazA.id, g.id);
      expect(atual.map((p) => [p.telefone, p.papel])).toEqual([
        [tel2, "superadmin"],
        [tel1, "membro"],
      ]);

      const doTel1 = await store.listParticipacoesPorTelefone(m.fazA.id, tel1);
      expect(doTel1.map((p) => p.grupoId)).toEqual([g.id]);
      expect(await store.listParticipacoesPorTelefone(m.fazB.id, tel1)).toEqual([]);

      await expectGovErr(store.substituirParticipantesGrupo(m.fazA.id, g.id, [{ participante: "sem-arroba" }]), "ENTRADA_INVALIDA");
      await expectGovErr(store.aplicarParticipantesGrupo(m.fazA.id, g.id, "ban" as never, []), "ENTRADA_INVALIDA");
      // Isolamento: o grupo da Fazenda A não existe para a Fazenda B.
      await expectGovErr(store.substituirParticipantesGrupo(m.fazB.id, g.id, []), "NAO_ENCONTRADO");
      expect(await store.listParticipantesGrupo(m.fazB.id, g.id)).toEqual([]);

      // Excluir o grupo leva os participantes junto.
      await store.deleteGrupoWhatsapp(m.fazA.id, g.id);
      expect(await store.listParticipantesGrupo(m.fazA.id, g.id)).toEqual([]);
    });

    it("participação acha o telefone com ou sem o 9º dígito; a transcrição do áudio ouvido fica na mensagem", async () => {
      const store = obterStore();
      const m = await semear(store);
      const g = await store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Pecuária", sessionId: m.sessao, todasAreas: true });
      const ddd = randomInt(11, 99);
      const oitoDigitos = String(randomInt(60_000_000, 99_999_999));
      // O WhatsApp devolve o número antigo (sem o 9º dígito); o cadastro tem o 9.
      await store.substituirParticipantesGrupo(m.fazA.id, g.id, [{ participante: `55${ddd}${oitoDigitos}@s.whatsapp.net` }]);
      expect((await store.listParticipacoesPorTelefone(m.fazA.id, `55${ddd}9${oitoDigitos}`)).map((p) => p.grupoId)).toEqual([g.id]);
      expect((await store.listParticipacoesPorTelefone(m.fazA.id, `55${ddd}${oitoDigitos}`)).map((p) => p.grupoId)).toEqual([g.id]);

      const { mensagem } = await store.registrarMensagemWhatsapp(m.fazA.id, {
        sessionName: m.sessao,
        chatId: g.wahaGroupId,
        canal: "whatsapp_group",
        grupoId: g.id,
        direcao: "inbound",
        providerMessageId: "AUDIO_1",
        texto: "",
        midia: { kind: "audio", mimeType: "audio/ogg" },
        statusExecucao: "sem_acionamento",
      });
      expect(mensagem.textoTranscrito).toBeNull();
      expect((await store.definirTranscricaoMensagemWhatsapp(m.fazA.id, mensagem.id, "  o vagão quebrou  "))?.textoTranscrito).toBe("o vagão quebrou");
      expect((await store.findMensagemWhatsappPorProviderId(m.fazA.id, m.sessao, g.wahaGroupId, "AUDIO_1"))?.textoTranscrito).toBe("o vagão quebrou");
      // Outra Organização não acha a mensagem; id inválido devolve null; transcrição vazia é recusada.
      expect(await store.definirTranscricaoMensagemWhatsapp(m.fazB.id, mensagem.id, "outra coisa")).toBeNull();
      expect(await store.definirTranscricaoMensagemWhatsapp(m.fazA.id, "nao-e-uuid", "x")).toBeNull();
      await expectGovErr(store.definirTranscricaoMensagemWhatsapp(m.fazA.id, mensagem.id, "   "), "ENTRADA_INVALIDA");
      expect((await store.findMensagemWhatsappPorProviderId(m.fazA.id, m.sessao, g.wahaGroupId, "AUDIO_1"))?.textoTranscrito).toBe("o vagão quebrou");
    });

    it("a sessão do Número da Máxima não pode ser excluída enquanto atende grupo de outra Organização", async () => {
      const store = obterStore();
      const m = await semear(store);
      const g = await store.registrarGrupoWhatsapp(m.fazB.id, { wahaGroupId: grupoJid(), nome: "Fazenda B · Geral", sessionId: m.sessao, todasAreas: true });
      await expectGovErr(store.deleteSessaoWaha(m.maxima.id, m.sessao), "CONFLITO");
      await store.deleteGrupoWhatsapp(m.fazB.id, g.id);
      await store.deleteSessaoWaha(m.maxima.id, m.sessao);
      expect(await store.findSessaoWahaByName(m.sessao)).toBeNull();
    });

    it("mensagens recentes do grupo (ordem cronológica, limite e janela) e atividade dos grupos", async () => {
      const store = obterStore();
      const m = await semear(store);
      const chatId = grupoJid();
      const base = Date.parse("2026-12-19T10:00:00.000Z");
      for (let i = 0; i < 25; i += 1) {
        await store.registrarMensagemWhatsapp(m.fazA.id, {
          sessionName: m.sessao,
          chatId,
          canal: "whatsapp_group",
          titulo: "Fazenda A · Geral",
          direcao: i % 5 === 4 ? "outbound_agente" : "inbound",
          texto: `mensagem ${i}`,
          enviadoEm: new Date(base + i * 60_000).toISOString(),
          ...(i % 5 === 4 ? {} : { statusExecucao: "sem_acionamento" }),
        });
      }
      const ultimas = await store.listMensagensRecentesWhatsapp(m.fazA.id, m.sessao, chatId, { limit: 20 });
      expect(ultimas).toHaveLength(20);
      expect(ultimas[0]!.texto).toBe("mensagem 5");
      expect(ultimas.at(-1)!.texto).toBe("mensagem 24");
      const janela = await store.listMensagensRecentesWhatsapp(m.fazA.id, m.sessao, chatId, {
        limit: 20,
        desde: new Date(base + 20 * 60_000).toISOString(),
      });
      expect(janela.map((x) => x.texto)).toEqual(["mensagem 20", "mensagem 21", "mensagem 22", "mensagem 23", "mensagem 24"]);
      expect(await store.listMensagensRecentesWhatsapp(m.fazB.id, m.sessao, chatId)).toEqual([]);
      await expectGovErr(store.listMensagensRecentesWhatsapp(m.fazA.id, m.sessao, chatId, { limit: 0 }), "ENTRADA_INVALIDA");

      // A apresentação do Max é mensagem dele, mas não é resposta a uma chamada.
      await store.registrarMensagemWhatsapp(m.fazA.id, {
        sessionName: m.sessao,
        chatId,
        canal: "whatsapp_group",
        titulo: "Fazenda A · Geral",
        direcao: "outbound_agente",
        correlationId: `${PREFIXO_CORRELACAO_APRESENTACAO}${randomUUID()}`,
        texto: "Oi, eu sou o Max",
        enviadoEm: new Date(base + 25 * 60_000).toISOString(),
      });
      const atividade = await store.listAtividadeGruposWhatsapp(m.fazA.id, new Date(base + 10 * 60_000).toISOString());
      expect(atividade).toHaveLength(1);
      expect(atividade[0]).toMatchObject({ chatId, chamadas: 3 });
      expect(atividade[0]!.ultimaMensagemEm).toBe(new Date(base + 25 * 60_000).toISOString());
    });

    it("kit: cria, reserva com trava, atualiza o progresso e conclui", async () => {
      const store = obterStore();
      const m = await semear(store);
      const kit = await store.criarKitWhatsapp(m.fazA.id, {
        nivelNaoCadastrado: 1,
        administradores: ["+55 65 99999-0000"],
        solicitadoPor: "CLC Teste",
        itens: [item("Fazenda A · Geral", { areas: [], todasAreas: true }), item("Fazenda A · Financeiro")],
      });
      expect(kit).toMatchObject({ status: "em_andamento", nivelNaoCadastrado: 1, administradores: ["5565999990000"], processandoAte: null });
      expect(kit.itens).toHaveLength(2);

      const ate = new Date(Date.now() + 60_000).toISOString();
      const reservado = await store.reivindicarKitWhatsapp(m.fazA.id, kit.id, ate);
      expect(reservado?.processandoAte).toBe(ate);
      expect(await store.reivindicarKitWhatsapp(m.fazA.id, kit.id, ate)).toBeNull();

      const itens = kit.itens.map((i, idx) => ({ ...i, status: idx === 0 ? ("criado" as const) : ("falhou" as const), erro: idx === 0 ? null : "privacidade" }));
      const parcial = await store.atualizarKitWhatsapp(m.fazA.id, kit.id, { itens, proximoEm: ate, processandoAte: null });
      expect(parcial.itens.map((i) => i.status)).toEqual(["criado", "falhou"]);
      expect(parcial.processandoAte).toBeNull();
      const fim = await store.atualizarKitWhatsapp(m.fazA.id, kit.id, { status: "concluido_com_falhas" });
      expect(fim.status).toBe("concluido_com_falhas");
      expect(await store.reivindicarKitWhatsapp(m.fazA.id, kit.id, ate)).toBeNull();

      expect((await store.listKitsWhatsapp(m.fazA.id)).map((k) => k.id)).toEqual([kit.id]);
      expect(await store.getKitWhatsapp(m.fazB.id, kit.id)).toBeNull();
      await expectGovErr(store.reivindicarKitWhatsapp(m.fazB.id, kit.id, ate), "NAO_ENCONTRADO");
      await expectGovErr(store.criarKitWhatsapp(m.fazA.id, { itens: [] }), "ENTRADA_INVALIDA");
      await expectGovErr(store.atualizarKitWhatsapp(m.fazA.id, kit.id, { status: "pausado" as never }), "ENTRADA_INVALIDA");

      const logs = await store.listAuditLogs(m.fazA.id, { limit: 50 });
      expect(logs.some((l) => l.eventType === "whatsapp.kit_solicitado")).toBe(true);
      expect(logs.some((l) => l.eventType === "whatsapp.kit_concluido")).toBe(true);
    });

    it("resolve o grupo antes da pessoa: silêncio sem configuração; áreas no contexto; Nível 4 interno vale como 4", async () => {
      const store = obterStore();
      const m = await semear(store);
      const ctx = (wahaGroupId: string, senderPhone: string, senderName?: string) =>
        store.resolveRequestContext({
          correlationId: `corr-${sufixo()}`,
          channelType: "whatsapp_group",
          senderPhone,
          wahaGroupId,
          ...(senderName ? { senderName } : {}),
        });
      const semConfig = await store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Sem config", sessionId: m.sessao });
      expect(await ctx(semConfig.wahaGroupId, telefone())).toMatchObject({ ok: false, code: "GRUPO_NAO_CONFIGURADO" });
      expect(await ctx(grupoJid(), telefone())).toMatchObject({ ok: false, code: "GRUPO_NAO_CADASTRADO" });

      const financeiro = await store.registrarGrupoWhatsapp(m.fazA.id, {
        wahaGroupId: grupoJid(),
        nome: "Fazenda A · Financeiro",
        sessionId: m.sessao,
        areas: ["diretor-financeiro"],
        nivelNaoCadastrado: 1,
      });
      const estranho = await ctx(financeiro.wahaGroupId, telefone(), "Visitante");
      expect(estranho.ok).toBe(true);
      if (!estranho.ok) return;
      expect(estranho.usuario).toBeNull();
      expect(estranho.context).toMatchObject({
        organizationId: m.fazA.id,
        naoCadastrado: true,
        userName: "Visitante",
        maxNivelPermissao: 1,
        areasDoGrupo: ["diretor-financeiro"],
        groupId: financeiro.wahaGroupId,
      });

      // Pessoa da própria Organização do grupo: os próprios Papéis.
      const gerente = await store.createUsuario(m.fazA.id, { nome: "Gerente A", telefoneWhatsapp: telefone() });
      const papel = await store.createPapel(m.fazA.id, { nome: "Gerente", nivelPermissao: 3 });
      await store.atribuirPapel(m.fazA.id, gerente.id, papel.id);
      const daCasa = await ctx(financeiro.wahaGroupId, gerente.telefoneWhatsapp!);
      expect(daCasa).toMatchObject({ ok: true, context: { userId: gerente.id, maxNivelPermissao: 3, organizationId: m.fazA.id } });
      expect(daCasa.ok && daCasa.context.naoCadastrado).toBeFalsy();

      // Equipe Máxima: Nível 4 interno sem Carteira vale como Nível 4; abaixo disso, não cadastrado.
      const n4 = await store.createUsuario(m.maxima.id, { nome: "Diretor Máxima", telefoneWhatsapp: telefone() });
      const papelN4 = await store.createPapel(m.maxima.id, { nome: "Diretoria", nivelPermissao: 4 });
      await store.atribuirPapel(m.maxima.id, n4.id, papelN4.id);
      expect(await ctx(financeiro.wahaGroupId, n4.telefoneWhatsapp!)).toMatchObject({
        ok: true,
        operatingOrganizationId: m.fazA.id,
        context: { organizationId: m.maxima.id, targetOrganizationId: m.fazA.id, maxNivelPermissao: 4 },
      });
      const analista = await store.createUsuario(m.maxima.id, { nome: "Analista Máxima", telefoneWhatsapp: telefone() });
      const papelN2 = await store.createPapel(m.maxima.id, { nome: "Analista", nivelPermissao: 2 });
      await store.atribuirPapel(m.maxima.id, analista.id, papelN2.id);
      expect(await ctx(financeiro.wahaGroupId, analista.telefoneWhatsapp!)).toMatchObject({
        ok: true,
        context: { naoCadastrado: true, organizationId: m.fazA.id, maxNivelPermissao: 1 },
      });
      await store.createCarteira(m.maxima.id, { usuarioId: analista.id, targetOrganizationId: m.fazA.id, nivelPermissao: 2 });
      expect(await ctx(financeiro.wahaGroupId, analista.telefoneWhatsapp!)).toMatchObject({
        ok: true,
        context: { organizationId: m.maxima.id, targetOrganizationId: m.fazA.id, maxNivelPermissao: 2 },
      });

      // Grupo pausado fica em silêncio.
      await store.updateGrupoWhatsapp(m.fazA.id, financeiro.id, { ativo: false });
      expect(await ctx(financeiro.wahaGroupId, gerente.telefoneWhatsapp!)).toMatchObject({ ok: false, code: "GRUPO_INATIVO" });
    });

    it("guarda o LID do número e acha mensagem pelo id do provedor", async () => {
      const store = obterStore();
      const m = await semear(store);
      expect((await store.definirLidSessaoWaha(m.sessao, "123456789012345:7@lid"))?.lid).toBe("123456789012345@lid");
      expect((await store.findSessaoWahaByName(m.sessao))?.lid).toBe("123456789012345@lid");
      expect(await store.definirLidSessaoWaha("nao-existe", null)).toBeNull();
      await expectGovErr(store.definirLidSessaoWaha(m.sessao, "abc"), "ENTRADA_INVALIDA");

      const chatId = grupoJid();
      await store.registrarMensagemWhatsapp(m.fazA.id, {
        sessionName: m.sessao,
        chatId,
        canal: "whatsapp_group",
        direcao: "outbound_agente",
        providerMessageId: "OUT_1",
        texto: "Resposta do Max",
        statusExecucao: "respondido",
      });
      const conversa = await store.registrarMensagemWhatsapp(m.fazA.id, {
        sessionName: m.sessao,
        chatId,
        canal: "whatsapp_group",
        direcao: "inbound",
        providerMessageId: "IN_1",
        texto: "bom dia",
        statusExecucao: "sem_acionamento",
      });
      // Conversa sem chamar o Max não muda a situação da conversa.
      expect(conversa.conversa.ultimoStatus).toBe("respondido");
      expect((await store.findMensagemWhatsappPorProviderId(m.fazA.id, m.sessao, chatId, "OUT_1"))?.texto).toBe("Resposta do Max");
      expect(await store.findMensagemWhatsappPorProviderId(m.fazA.id, m.sessao, chatId, "NAO")).toBeNull();
      expect(await store.findMensagemWhatsappPorProviderId(m.fazB.id, m.sessao, chatId, "OUT_1")).toBeNull();
    });

    it("mensagem recebida pelo correlationId do atendimento; a auditoria da conversa guarda o chat mascarado", async () => {
      const store = obterStore();
      const m = await semear(store);
      const chatId = `55000${randomInt(10_000_000, 99_999_999)}@s.whatsapp.net`;
      const correlationId = randomUUID();
      const base = { sessionName: m.sessao, chatId, canal: "whatsapp_dm", correlationId } as const;
      const { conversa } = await store.registrarMensagemWhatsapp(m.fazA.id, { ...base, direcao: "inbound", texto: "Pedido", enviadoEm: "2020-01-01T00:00:00.000Z" });
      await store.registrarMensagemWhatsapp(m.fazA.id, { ...base, direcao: "outbound_agente", texto: "Resposta do Max" });
      expect((await store.findMensagemWhatsappPorCorrelationId(m.fazA.id, m.sessao, chatId, correlationId))?.texto).toBe("Pedido");
      expect(await store.findMensagemWhatsappPorCorrelationId(m.fazA.id, m.sessao, chatId, randomUUID())).toBeNull();
      expect(await store.findMensagemWhatsappPorCorrelationId(m.fazA.id, m.sessao, "5500011112222@s.whatsapp.net", correlationId)).toBeNull();
      expect(await store.findMensagemWhatsappPorCorrelationId(m.fazB.id, m.sessao, chatId, correlationId)).toBeNull();

      await store.updateWhatsappConversa(m.fazA.id, conversa.id, { agentePausado: true });
      const [evento] = await store.listAuditLogs(m.fazA.id, { eventType: "whatsapp_conversa.atualizada" });
      expect(evento!.payload).toMatchObject({ conversaId: conversa.id, chatId: `***${chatId.slice(9, 13)}` });
    });
  });
}

contratoGruposArea("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

// ===========================================================================
// Integração opcional com Postgres real (GOVERNANCE_DB_TEST_URL) — banco descartável.
// ===========================================================================
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

describe.skipIf(!PG_URL)("PostgresGovernanceStore — Grupos de Área (Postgres real)", () => {
  let pool: pg.Pool;
  let store: PostgresGovernanceStore;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: PG_URL });
    const client = await pool.connect();
    try {
      await runMigrations(client);
    } finally {
      client.release();
    }
    store = new PostgresGovernanceStore({ pool, vaultKey: KEY_HEX, cadastroInicial: true });
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("RLS: participantes e kits de uma Organização não aparecem para outra", async () => {
    const m = await semear(store);
    const g = await store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Geral", sessionId: m.sessao, todasAreas: true });
    await store.substituirParticipantesGrupo(m.fazA.id, g.id, [{ participante: `${telefone()}@s.whatsapp.net` }]);
    const kit = await store.criarKitWhatsapp(m.fazA.id, { itens: [item("Fazenda A · Geral", { areas: [], todasAreas: true })] });
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role maxima_app");
      await client.query("select set_config('app.current_organization_id', $1, true)", [m.fazB.id]);
      const p = await client.query("select count(*)::int as n from public.whatsapp_participantes where grupo_id = $1", [g.id]);
      const k = await client.query("select count(*)::int as n from public.whatsapp_kits where id = $1", [kit.id]);
      expect(p.rows[0].n).toBe(0);
      expect(k.rows[0].n).toBe(0);
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  it("CHECK do banco: grupo configurado precisa de Área ou de Todas", async () => {
    const m = await semear(store);
    const g = await store.registrarGrupoWhatsapp(m.fazA.id, { wahaGroupId: grupoJid(), nome: "Geral", sessionId: m.sessao, todasAreas: true });
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role maxima_app");
      await client.query("select set_config('app.current_organization_id', $1, true)", [m.fazA.id]);
      await expect(
        client.query("update public.grupos_whatsapp set todas_areas = false where id = $1", [g.id]),
      ).rejects.toMatchObject({ code: "23514" });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  contratoGruposArea("PostgresGovernanceStore", () => store);
});
