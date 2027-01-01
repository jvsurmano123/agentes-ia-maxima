/**
 * CRUD completo (migration 0004): edição e exclusão de Organizações, Unidades, Usuários, Papéis,
 * Carteiras, Grupos WhatsApp e Sessões WAHA — com isolamento multi-tenant e as proteções de
 * governança (Organização interna intocável, histórico de auditoria nunca apagado, escopo de
 * Papel nunca ampliado silenciosamente).
 *
 * A mesma suíte roda no InMemoryGovernanceStore e, com GOVERNANCE_DB_TEST_URL (banco
 * DESCARTÁVEL — as migrations são aplicadas nele), no PostgresGovernanceStore com RLS real.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mascararContato } from "@maxima/shared-types";
import { GovernanceError } from "../rules.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";
import { runMigrations } from "../migrate.js";
import type {
  GrupoWhatsappRecord,
  OrganizacaoRecord,
  PapelRecord,
  UnidadeRecord,
  UsuarioRecord,
} from "../types.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const MIGRATION_0004_URL = new URL("../../drizzle/0004_full_crud_rls.sql", import.meta.url);

async function expectGovErr(p: Promise<unknown>, code: GovernanceError["code"], mensagem?: RegExp): Promise<void> {
  await expect(p).rejects.toSatisfy(
    (e: unknown) => e instanceof GovernanceError && e.code === code && (!mensagem || mensagem.test(e.message)),
  );
}

const telefone = () => `55${randomInt(11, 99)}9${String(randomInt(0, 99_999_999)).padStart(8, "0")}`;
const sufixo = () => randomBytes(4).toString("hex");
const grupoId = () => `1203630${randomInt(10_000_000, 99_999_999)}${randomInt(1000, 9999)}@g.us`;

interface Mundo {
  s: string;
  maxima: OrganizacaoRecord;
  fazA: OrganizacaoRecord;
  fazB: OrganizacaoRecord;
  consultor: UsuarioRecord;
  diretorA: UsuarioRecord;
  gestorA: UsuarioRecord;
  diretorB: UsuarioRecord;
  papelDiretorA: PapelRecord;
  papelGestorA: PapelRecord;
  papelDiretorB: PapelRecord;
  unidadeA1: UnidadeRecord;
  unidadeA2: UnidadeRecord;
  unidadeB: UnidadeRecord;
  sessaoA: string;
  sessaoB: string;
  grupoA: GrupoWhatsappRecord;
  grupoB: GrupoWhatsappRecord;
}

async function semear(store: GovernanceStore): Promise<Mundo> {
  const s = sufixo();
  const maxima = await store.createOrganizacao({ slug: `maxima-${s}`, nome: "Máxima Agronegócios", tipo: "interna" });
  const fazA = await store.createOrganizacao({ slug: `fazenda-a-${s}`, nome: "Grupo Pecuário A", tipo: "cliente" });
  const fazB = await store.createOrganizacao({ slug: `fazenda-b-${s}`, nome: "Grupo Pecuário B", tipo: "cliente" });

  const consultor = await store.createUsuario(maxima.id, { nome: "Consultor Máxima", telefoneWhatsapp: telefone() });
  const diretorA = await store.createUsuario(fazA.id, { nome: "Diretor A", telefoneWhatsapp: telefone() });
  const gestorA = await store.createUsuario(fazA.id, { nome: "Gestor Estoque A", telefoneWhatsapp: telefone() });
  const diretorB = await store.createUsuario(fazB.id, { nome: "Diretor B", telefoneWhatsapp: telefone() });

  const unidadeA1 = await store.createUnidade(fazA.id, { nome: "Fazenda Boa Vista", tipo: "fazenda" });
  const unidadeA2 = await store.createUnidade(fazA.id, { nome: "Fábrica de Ração", tipo: "fabrica" });
  const unidadeB = await store.createUnidade(fazB.id, { nome: "Fazenda Santa Rita", tipo: "fazenda" });

  const papelDiretorA = await store.createPapel(fazA.id, { nome: "Diretor", nivelPermissao: 4 });
  const papelGestorA = await store.createPapel(fazA.id, { nome: "Gestor de Estoque", nivelPermissao: 2 });
  const papelDiretorB = await store.createPapel(fazB.id, { nome: "Diretor", nivelPermissao: 4 });
  await store.atribuirPapel(fazA.id, diretorA.id, papelDiretorA.id);
  await store.atribuirPapel(fazA.id, gestorA.id, papelGestorA.id);
  await store.atribuirPapel(fazB.id, diretorB.id, papelDiretorB.id);

  await store.createCarteira(maxima.id, { usuarioId: consultor.id, targetOrganizationId: fazA.id, nivelPermissao: 3 });
  await store.createCarteira(maxima.id, { usuarioId: consultor.id, targetOrganizationId: fazB.id, nivelPermissao: 2 });

  const sessaoA = `fazenda-a-${s}`;
  const sessaoB = `fazenda-b-${s}`;
  await store.registrarSessaoWaha(fazA.id, { sessionName: sessaoA, riskProfile: "farm", status: "WORKING" });
  await store.registrarSessaoWaha(fazB.id, { sessionName: sessaoB, riskProfile: "farm" });
  const grupoA = await store.registrarGrupoWhatsapp(fazA.id, {
    todasAreas: true,
    wahaGroupId: grupoId(),
    nome: "Confinamento A",
    sessionId: sessaoA,
    unidadeId: unidadeA1.id,
  });
  const grupoB = await store.registrarGrupoWhatsapp(fazB.id, {
    todasAreas: true,
    wahaGroupId: grupoId(),
    nome: "Confinamento B",
    sessionId: sessaoB,
  });

  return {
    s,
    maxima,
    fazA,
    fazB,
    consultor,
    diretorA,
    gestorA,
    diretorB,
    papelDiretorA,
    papelGestorA,
    papelDiretorB,
    unidadeA1,
    unidadeA2,
    unidadeB,
    sessaoA,
    sessaoB,
    grupoA,
    grupoB,
  };
}

async function ultimoAudit(store: GovernanceStore, organizationId: string, eventType: string) {
  const [a] = await store.listAuditLogs(organizationId, { eventType, limit: 1 });
  return a;
}

// ===========================================================================
// Contrato (mesma suíte para InMemory e Postgres)
// ===========================================================================
function contratoCrudCompleto(nome: string, obterStore: () => GovernanceStore) {
  describe(`${nome} — Organizações (edição)`, () => {
    it("updateOrganizacao altera nome, ativa e parametrosMetodologia (substitui o objeto) e audita só as chaves", async () => {
      const store = obterStore();
      const m = await semear(store);
      await store.updateOrganizacao(m.fazA.id, { parametrosMetodologia: { margemMinimaPct: 12, antigo: true } });
      const atualizada = await store.updateOrganizacao(m.fazA.id, {
        nome: "  Grupo Pecuário A Renomeado  ",
        ativa: false,
        parametrosMetodologia: { margemMinimaPct: 15, horarioBriefing: "06:30" },
      });
      expect(atualizada).toMatchObject({
        id: m.fazA.id,
        slug: m.fazA.slug,
        tipo: "cliente",
        nome: "Grupo Pecuário A Renomeado",
        ativa: false,
        parametrosMetodologia: { margemMinimaPct: 15, horarioBriefing: "06:30" },
      });
      expect(atualizada.parametrosMetodologia).not.toHaveProperty("antigo");
      expect(await store.getOrganizacao(m.fazA.id)).toEqual(atualizada);

      const audit = await ultimoAudit(store, m.fazA.id, "organizacao.atualizada");
      expect(audit?.payload).toEqual({
        organizationId: m.fazA.id,
        campos: ["ativa", "nome", "parametrosMetodologia"],
        nome: "Grupo Pecuário A Renomeado",
        ativa: false,
        parametrosMetodologiaChaves: ["horarioBriefing", "margemMinimaPct"],
      });
      // Valores dos parâmetros nunca vão para o audit (só as chaves).
      expect(JSON.stringify(audit?.payload)).not.toContain("06:30");
    });

    it("Organização desativada bloqueia a resolução de identidade; reativar volta a liberar", async () => {
      const store = obterStore();
      const m = await semear(store);
      await store.updateOrganizacao(m.fazA.id, { ativa: false });
      const negado = await store.resolveRequestContext({
        correlationId: "crud-org-inativa",
        channelType: "whatsapp_dm",
        senderPhone: m.diretorA.telefoneWhatsapp,
      });
      expect(negado).toMatchObject({ ok: false, code: "ORGANIZACAO_INATIVA" });
      await store.updateOrganizacao(m.fazA.id, { ativa: true });
      const ok = await store.resolveRequestContext({
        correlationId: "crud-org-ativa",
        channelType: "whatsapp_dm",
        senderPhone: m.diretorA.telefoneWhatsapp,
      });
      expect(ok.ok).toBe(true);
    });

    it("Organização interna: renomear é permitido; desativar => ORGANIZACAO_INTERNA_PROTEGIDA (sem efeito)", async () => {
      const store = obterStore();
      const m = await semear(store);
      const renomeada = await store.updateOrganizacao(m.maxima.id, { nome: "Máxima Agronegócios Ltda." });
      expect(renomeada).toMatchObject({ nome: "Máxima Agronegócios Ltda.", tipo: "interna", ativa: true });
      await expectGovErr(store.updateOrganizacao(m.maxima.id, { ativa: false }), "ORGANIZACAO_INTERNA_PROTEGIDA");
      await expectGovErr(
        store.updateOrganizacao(m.maxima.id, { nome: "Outro nome", ativa: false }),
        "ORGANIZACAO_INTERNA_PROTEGIDA",
      );
      expect(await store.getOrganizacao(m.maxima.id)).toMatchObject({ nome: "Máxima Agronegócios Ltda.", ativa: true });
    });

    it("updateOrganizacao: patch vazio, entradas inválidas e campos imutáveis => ENTRADA_INVALIDA; inexistente => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.updateOrganizacao(m.fazA.id, {}), "ENTRADA_INVALIDA", /ao menos um campo/);
      await expectGovErr(store.updateOrganizacao(m.fazA.id, { nome: undefined }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateOrganizacao(m.fazA.id, { nome: " x " }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateOrganizacao(m.fazA.id, { nome: "x".repeat(161) }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateOrganizacao(m.fazA.id, { ativa: "sim" as unknown as boolean }), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.updateOrganizacao(m.fazA.id, { parametrosMetodologia: [1, 2] as unknown as Record<string, unknown> }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(
        store.updateOrganizacao(m.fazA.id, { parametrosMetodologia: null as unknown as Record<string, unknown> }),
        "ENTRADA_INVALIDA",
      );
      for (const imutavel of [{ slug: "novo-slug" }, { tipo: "interna" }]) {
        await expectGovErr(
          store.updateOrganizacao(m.fazA.id, { nome: "Válido", ...imutavel } as never),
          "ENTRADA_INVALIDA",
          /imutável/,
        );
      }
      await expectGovErr(store.updateOrganizacao("nao-uuid", { nome: "Válido" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateOrganizacao(randomUUID(), { nome: "Fantasma" }), "NAO_ENCONTRADO");
      expect(await store.getOrganizacao(m.fazA.id)).toEqual(m.fazA);
    });
  });

  describe(`${nome} — Organizações (exclusão)`, () => {
    it("apagar a Organização interna => ORGANIZACAO_INTERNA_PROTEGIDA; inexistente => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.deleteOrganizacao(m.maxima.id), "ORGANIZACAO_INTERNA_PROTEGIDA");
      expect(await store.getOrganizacao(m.maxima.id)).not.toBeNull();
      // Mesmo uma interna recém-criada e vazia é protegida.
      const internaVazia = await store.createOrganizacao({ slug: `interna-${sufixo()}`, nome: "Interna Vazia", tipo: "interna" });
      await expectGovErr(store.deleteOrganizacao(internaVazia.id), "ORGANIZACAO_INTERNA_PROTEGIDA");
      await expectGovErr(store.deleteOrganizacao(randomUUID()), "NAO_ENCONTRADO");
      await expectGovErr(store.deleteOrganizacao("nao-uuid"), "ENTRADA_INVALIDA");
    });

    it("cliente com usuários, grupos, sessões, Tela Vermelha e histórico => apaga em cascata, libera vínculos e preserva outras orgs", async () => {
      const store = obterStore();
      const m = await semear(store);
      await store.appendAuditLog(m.fazA.id, { correlationId: "crud-org", eventType: "teste.historico" });
      await store.abrirTelaVermelha(m.fazA.id, {
        workflowRunId: `run-${m.s}`,
        agentId: "fazenda-compras-cotacoes",
        motivo: "acao_irreversivel_hitl",
        acaoIrreversivel: "fechamento_compra",
        resumo: "Fechamento de compra de 300 t de milho.",
      });
      const res = await store.deleteOrganizacao(m.fazA.id);
      expect(res.organizationId).toBe(m.fazA.id);
      expect(res.slug).toBe(m.fazA.slug);
      expect(res.removidos.unidades).toBe(2);
      expect(res.removidos.papeis).toBe(2);

      expect(await store.getOrganizacao(m.fazA.id)).toBeNull();
      expect(await store.listUsuarios(m.fazA.id)).toEqual([]);
      expect(await store.listUnidades(m.fazA.id)).toEqual([]);
      expect(await store.listGruposWhatsapp(m.fazA.id)).toEqual([]);
      expect(await store.listSessoesWaha(m.fazA.id)).toEqual([]);
      expect((await store.listCarteirasDaOrg(m.maxima.id)).map((c) => c.targetOrganizationId)).not.toContain(m.fazA.id);
      expect((await store.listCarteirasDaOrg(m.maxima.id)).map((c) => c.targetOrganizationId)).toContain(m.fazB.id);
      // Outras Organizações continuam intactas.
      expect(await store.getOrganizacao(m.fazB.id)).not.toBeNull();
      expect(await store.listUsuarios(m.fazB.id)).toHaveLength(1);
      // Telefone, grupo, sessão e slug da Organização excluída ficam liberados.
      expect(await store.findUsuarioByTelefone(m.diretorA.telefoneWhatsapp)).toBeNull();
      expect(await store.findGrupoByWahaGroupId(m.grupoA.wahaGroupId)).toBeNull();
      expect(await store.findSessaoWahaByName(m.sessaoA)).toBeNull();
    });

    it("cliente vazia: hard delete com cascata (unidades, papéis, agendamentos, Carteira da interna) e slug liberado", async () => {
      const store = obterStore();
      const m = await semear(store);
      const slug = `cliente-vazia-${m.s}`;
      const vazia = await store.createOrganizacao({ slug, nome: "Cliente Vazia", tipo: "cliente" });
      await store.createUnidade(vazia.id, { nome: "Fazenda Única", tipo: "fazenda" });
      await store.createUnidade(vazia.id, { nome: "Filial Norte", tipo: "filial" });
      await store.createPapel(vazia.id, { nome: "Diretor", nivelPermissao: 4 });
      await store.createAgendamento(vazia.id, { agentId: "fazenda-confinamento", cronExpr: "0 6 * * *" });
      await store.createCarteira(m.maxima.id, { usuarioId: m.consultor.id, targetOrganizationId: vazia.id, nivelPermissao: 3 });
      expect((await store.listCarteirasDaOrg(m.maxima.id)).map((c) => c.targetOrganizationId)).toContain(vazia.id);

      const result = await store.deleteOrganizacao(vazia.id);
      expect(result).toEqual({
        organizationId: vazia.id,
        slug,
        removidos: {
          unidades: 2,
          papeis: 1,
          concessoes: 0,
          provedoresLlm: 0,
          agendamentos: 1,
          agentesDinamicos: 0,
          skillsDinamicas: 0,
        },
      });

      expect(await store.getOrganizacao(vazia.id)).toBeNull();
      expect(await store.listUnidades(vazia.id)).toEqual([]);
      expect(await store.listPapeis(vazia.id)).toEqual([]);
      expect(await store.listAgendamentos(vazia.id)).toEqual([]);
      expect((await store.listAllOrganizacoes()).map((o) => o.id)).not.toContain(vazia.id);
      // Carteira da Organização interna que apontava para ela saiu em cascata; as demais ficam.
      const carteiras = await store.listCarteirasDaOrg(m.maxima.id);
      expect(carteiras.map((c) => c.targetOrganizationId).sort()).toEqual([m.fazA.id, m.fazB.id].sort());
      expect((await store.listCarteiraDoUsuario(m.maxima.id, m.consultor.id)).map((c) => c.targetOrganizationId)).not.toContain(
        vazia.id,
      );
      // Nenhum efeito nas outras Organizações.
      expect(await store.listUnidades(m.fazA.id)).toHaveLength(2);
      expect(await store.getOrganizacao(m.fazB.id)).not.toBeNull();

      // Repetir => NAO_ENCONTRADO; o slug fica livre para recriar.
      await expectGovErr(store.deleteOrganizacao(vazia.id), "NAO_ENCONTRADO");
      const recriada = await store.createOrganizacao({ slug, nome: "Cliente Recriada", tipo: "cliente" });
      expect(recriada.id).not.toBe(vazia.id);
      expect(await store.listUnidades(recriada.id)).toEqual([]);
    });
  });

  describe(`${nome} — Unidades`, () => {
    it("updateUnidade altera nome, tipo e ativa e audita", async () => {
      const store = obterStore();
      const m = await semear(store);
      const u = await store.updateUnidade(m.fazA.id, m.unidadeA2.id, { nome: " Fábrica Central ", tipo: "holding", ativa: false });
      expect(u).toMatchObject({ id: m.unidadeA2.id, organizationId: m.fazA.id, nome: "Fábrica Central", tipo: "holding", ativa: false });
      expect((await store.listUnidades(m.fazA.id)).find((x) => x.id === m.unidadeA2.id)).toEqual(u);
      expect((await ultimoAudit(store, m.fazA.id, "unidade.atualizada"))?.payload).toEqual({
        unidadeId: m.unidadeA2.id,
        campos: ["ativa", "nome", "tipo"],
      });
    });

    it("updateUnidade: patch vazio/tipo inválido => ENTRADA_INVALIDA; outra Organização => NAO_ENCONTRADO (sem efeito)", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.updateUnidade(m.fazA.id, m.unidadeA1.id, {}), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateUnidade(m.fazA.id, m.unidadeA1.id, { tipo: "galpao" as never }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateUnidade(m.fazA.id, m.unidadeA1.id, { nome: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateUnidade(m.fazA.id, "nao-uuid", { nome: "Válido" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateUnidade(m.fazA.id, m.unidadeB.id, { nome: "Invasão" }), "NAO_ENCONTRADO");
      await expectGovErr(store.updateUnidade(m.fazA.id, randomUUID(), { nome: "Fantasma" }), "NAO_ENCONTRADO");
      expect(await store.listUnidades(m.fazB.id)).toEqual([m.unidadeB]);
    });

    it("deleteUnidade remove e audita; repetir ou outra Organização => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.deleteUnidade(m.fazA.id, m.unidadeB.id), "NAO_ENCONTRADO");
      expect(await store.listUnidades(m.fazB.id)).toHaveLength(1);
      await store.deleteUnidade(m.fazA.id, m.unidadeA2.id);
      expect((await store.listUnidades(m.fazA.id)).map((u) => u.id)).toEqual([m.unidadeA1.id]);
      expect((await ultimoAudit(store, m.fazA.id, "unidade.excluida"))?.payload).toEqual({
        unidadeId: m.unidadeA2.id,
        nome: "Fábrica de Ração",
        tipo: "fabrica",
      });
      await expectGovErr(store.deleteUnidade(m.fazA.id, m.unidadeA2.id), "NAO_ENCONTRADO");
    });

    it("Unidade referenciada por grupo WhatsApp ou por escopo de Papel => CONFLITO (nunca amplia o Papel)", async () => {
      const store = obterStore();
      const m = await semear(store);
      // unidadeA1 é usada pelo grupoA.
      await expectGovErr(store.deleteUnidade(m.fazA.id, m.unidadeA1.id), "CONFLITO", /1 grupo\(s\) WhatsApp/);
      // unidadeA2 entra no escopo de um Papel (mesmo com UUID em maiúsculas).
      await store.updatePapel(m.fazA.id, m.papelGestorA.id, { unidadeIds: [m.unidadeA2.id.toUpperCase()] });
      await expectGovErr(store.deleteUnidade(m.fazA.id, m.unidadeA2.id), "CONFLITO", /1 Papel\(is\) com escopo/);
      expect(await store.listUnidades(m.fazA.id)).toHaveLength(2);
      expect((await store.listPapeis(m.fazA.id)).find((p) => p.id === m.papelGestorA.id)?.unidadeIds).toHaveLength(1);

      // Removidas as referências, a exclusão passa.
      await store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { unidadeId: null });
      await store.updatePapel(m.fazA.id, m.papelGestorA.id, { unidadeIds: [] });
      await store.deleteUnidade(m.fazA.id, m.unidadeA1.id);
      await store.deleteUnidade(m.fazA.id, m.unidadeA2.id);
      expect(await store.listUnidades(m.fazA.id)).toEqual([]);
    });
  });

  describe(`${nome} — Usuários (exclusão)`, () => {
    it("deleteUsuario remove papéis atribuídos e Carteiras dele, libera telefone e auth_user_id e audita sem PII", async () => {
      const store = obterStore();
      const m = await semear(store);
      const authId = randomUUID();
      await store.updateUsuario(m.maxima.id, m.consultor.id, { authUserId: authId, email: "consultor@maxima.example" });
      const papelMaxima = await store.createPapel(m.maxima.id, { nome: "Consultor", nivelPermissao: 3 });
      await store.atribuirPapel(m.maxima.id, m.consultor.id, papelMaxima.id);
      expect(await store.listCarteiraDoUsuario(m.maxima.id, m.consultor.id)).toHaveLength(2);

      await store.deleteUsuario(m.maxima.id, m.consultor.id);

      expect(await store.getUsuario(m.maxima.id, m.consultor.id)).toBeNull();
      expect(await store.listPapeisDoUsuario(m.maxima.id, m.consultor.id)).toEqual([]);
      expect(await store.listCarteiraDoUsuario(m.maxima.id, m.consultor.id)).toEqual([]);
      expect(await store.listCarteirasDaOrg(m.maxima.id)).toEqual([]);
      // O Papel continua existindo (só a atribuição saiu).
      expect((await store.listPapeis(m.maxima.id)).map((p) => p.id)).toEqual([papelMaxima.id]);
      expect(await store.findUsuarioByTelefone(m.consultor.telefoneWhatsapp)).toBeNull();
      expect(await store.findUsuarioByAuthUserId(authId)).toBeNull();

      const audit = await ultimoAudit(store, m.maxima.id, "usuario.excluido");
      expect(audit?.payload).toEqual({ usuarioId: m.consultor.id, papeisRemovidos: 1, carteirasRemovidas: 2 });
      expect(JSON.stringify(audit)).not.toContain(m.consultor.telefoneWhatsapp);
      expect(JSON.stringify(audit)).not.toContain("consultor@maxima.example");

      // Telefone e auth_user_id podem ser reutilizados.
      const novo = await store.createUsuario(m.fazB.id, { nome: "Novo Dono", telefoneWhatsapp: m.consultor.telefoneWhatsapp });
      await store.updateUsuario(m.fazB.id, novo.id, { authUserId: authId });
      expect((await store.findUsuarioByTelefone(m.consultor.telefoneWhatsapp))?.id).toBe(novo.id);
      expect((await store.findUsuarioByAuthUserId(authId))?.id).toBe(novo.id);
    });

    it("deleteUsuario: repetir, outra Organização ou id inválido => erro, sem efeito", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.deleteUsuario(m.fazA.id, m.diretorB.id), "NAO_ENCONTRADO");
      expect(await store.getUsuario(m.fazB.id, m.diretorB.id)).not.toBeNull();
      expect(await store.listPapeisDoUsuario(m.fazB.id, m.diretorB.id)).toHaveLength(1);
      await expectGovErr(store.deleteUsuario(m.fazA.id, "nao-uuid"), "ENTRADA_INVALIDA");
      await store.deleteUsuario(m.fazA.id, m.gestorA.id);
      await expectGovErr(store.deleteUsuario(m.fazA.id, m.gestorA.id), "NAO_ENCONTRADO");
      expect((await store.listUsuarios(m.fazA.id)).map((u) => u.id)).toEqual([m.diretorA.id]);
      // Os papéis dos outros usuários seguem intactos.
      expect((await store.listPapeisDoUsuario(m.fazA.id, m.diretorA.id)).map((p) => p.id)).toEqual([m.papelDiretorA.id]);
    });
  });

  describe(`${nome} — Papéis`, () => {
    it("updatePapel altera nome, nível e escopos (lista substituída), reflete no usuário e audita", async () => {
      const store = obterStore();
      const m = await semear(store);
      const cc = randomUUID();
      const p = await store.updatePapel(m.fazA.id, m.papelGestorA.id, {
        nome: "  Gestor Geral ",
        nivelPermissao: 3,
        unidadeIds: [m.unidadeA1.id, m.unidadeA2.id],
        centroCustoIds: [cc],
      });
      expect(p).toEqual({
        id: m.papelGestorA.id,
        organizationId: m.fazA.id,
        nome: "Gestor Geral",
        nivelPermissao: 3,
        unidadeIds: [m.unidadeA1.id, m.unidadeA2.id],
        centroCustoIds: [cc],
      });
      expect(await store.listPapeisDoUsuario(m.fazA.id, m.gestorA.id)).toEqual([p]);
      const somenteUma = await store.updatePapel(m.fazA.id, m.papelGestorA.id, { unidadeIds: [m.unidadeA2.id] });
      expect(somenteUma.unidadeIds).toEqual([m.unidadeA2.id]);
      expect(somenteUma.centroCustoIds).toEqual([cc]);
      expect((await ultimoAudit(store, m.fazA.id, "papel.atualizado"))?.payload).toEqual({
        papelId: m.papelGestorA.id,
        campos: ["unidadeIds"],
        nivelPermissao: 3,
      });
      // Manter o próprio nome não é conflito.
      await store.updatePapel(m.fazA.id, m.papelGestorA.id, { nome: "Gestor Geral" });
    });

    it("updatePapel: nome duplicado na Organização => CONFLITO; mesmo nome em outra Organização é permitido", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.updatePapel(m.fazA.id, m.papelGestorA.id, { nome: "Diretor" }), "CONFLITO", /já existe/);
      const outroB = await store.createPapel(m.fazB.id, { nome: "Gestor B", nivelPermissao: 1 });
      expect((await store.updatePapel(m.fazB.id, outroB.id, { nome: "Gestor de Estoque" })).nome).toBe("Gestor de Estoque");
    });

    it("updatePapel: validações e isolamento", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.updatePapel(m.fazA.id, m.papelGestorA.id, {}), "ENTRADA_INVALIDA");
      await expectGovErr(store.updatePapel(m.fazA.id, m.papelGestorA.id, { nivelPermissao: 5 as never }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updatePapel(m.fazA.id, m.papelGestorA.id, { unidadeIds: ["x"] }), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.updatePapel(m.fazA.id, m.papelGestorA.id, { centroCustoIds: "nao-lista" as never }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(store.updatePapel(m.fazA.id, m.papelGestorA.id, { nome: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updatePapel(m.fazA.id, m.papelDiretorB.id, { nivelPermissao: 0 }), "NAO_ENCONTRADO");
      expect((await store.listPapeis(m.fazB.id))[0]).toEqual(m.papelDiretorB);
    });

    it("deletePapel desatribui de todos os usuários e audita; repetir ou outra Organização => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      await store.atribuirPapel(m.fazA.id, m.gestorA.id, m.papelDiretorA.id);
      await expectGovErr(store.deletePapel(m.fazA.id, m.papelDiretorB.id), "NAO_ENCONTRADO");
      expect(await store.listPapeisDoUsuario(m.fazB.id, m.diretorB.id)).toHaveLength(1);

      await store.deletePapel(m.fazA.id, m.papelDiretorA.id);
      expect(await store.listPapeisDoUsuario(m.fazA.id, m.diretorA.id)).toEqual([]);
      expect((await store.listPapeisDoUsuario(m.fazA.id, m.gestorA.id)).map((p) => p.id)).toEqual([m.papelGestorA.id]);
      expect((await store.listPapeis(m.fazA.id)).map((p) => p.id)).toEqual([m.papelGestorA.id]);
      expect((await ultimoAudit(store, m.fazA.id, "papel.excluido"))?.payload).toEqual({
        papelId: m.papelDiretorA.id,
        nome: "Diretor",
        atribuicoesRemovidas: 2,
      });
      await expectGovErr(store.deletePapel(m.fazA.id, m.papelDiretorA.id), "NAO_ENCONTRADO");
      // O nome fica livre para um novo Papel.
      await store.createPapel(m.fazA.id, { nome: "Diretor", nivelPermissao: 4 });
    });
  });

  describe(`${nome} — Carteiras`, () => {
    it("updateCarteira muda o Nível sem recriar e reflete no nível efetivo; audita anterior e novo", async () => {
      const store = obterStore();
      const m = await semear(store);
      const carteira = (await store.listCarteirasDaOrg(m.maxima.id)).find((c) => c.targetOrganizationId === m.fazA.id)!;
      const atualizada = await store.updateCarteira(m.maxima.id, carteira.id, 4);
      expect(atualizada).toEqual({
        id: carteira.id,
        organizationId: m.maxima.id,
        usuarioId: m.consultor.id,
        targetOrganizationId: m.fazA.id,
        nivelPermissao: 4,
      });
      expect(await store.resolverNivelEfetivo({ organizationId: m.maxima.id, userId: m.consultor.id }, m.fazA.id)).toBe(4);
      expect((await ultimoAudit(store, m.maxima.id, "carteira.atualizada"))?.payload).toEqual({
        carteiraId: carteira.id,
        usuarioId: m.consultor.id,
        targetOrganizationId: m.fazA.id,
        nivelAnterior: 3,
        nivelPermissao: 4,
      });
    });

    it("updateCarteira: nível inválido => ENTRADA_INVALIDA; outra Organização ou inexistente => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      const carteira = (await store.listCarteirasDaOrg(m.maxima.id))[0]!;
      await expectGovErr(store.updateCarteira(m.maxima.id, carteira.id, 5 as never), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateCarteira(m.maxima.id, "nao-uuid", 1), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateCarteira(m.fazA.id, carteira.id, 0), "NAO_ENCONTRADO");
      await expectGovErr(store.updateCarteira(m.maxima.id, randomUUID(), 1), "NAO_ENCONTRADO");
      expect((await store.listCarteirasDaOrg(m.maxima.id)).find((c) => c.id === carteira.id)?.nivelPermissao).toBe(
        carteira.nivelPermissao,
      );
    });
  });

  describe(`${nome} — Grupos WhatsApp`, () => {
    it("updateGrupoWhatsapp altera nome, Unidade, sessão e ativo; reflete no lookup; wahaGroupId imutável", async () => {
      const store = obterStore();
      const m = await semear(store);
      const g = await store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, {
        nome: " Confinamento Central ",
        unidadeId: m.unidadeA2.id,
        sessionId: "outra-sessao",
        ativo: false,
      });
      expect(g).toEqual({
        ...m.grupoA,
        nome: "Confinamento Central",
        unidadeId: m.unidadeA2.id,
        sessionId: "outra-sessao",
        ativo: false,
      });
      expect(await store.findGrupoByWahaGroupId(m.grupoA.wahaGroupId)).toEqual(g);
      expect((await ultimoAudit(store, m.fazA.id, "grupo_whatsapp.atualizado"))?.payload).toEqual({
        grupoId: m.grupoA.id,
        wahaGroupId: mascararContato(m.grupoA.wahaGroupId),
        campos: ["ativo", "nome", "sessionId", "unidadeId"],
      });
      const semUnidade = await store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { unidadeId: null });
      expect(semUnidade.unidadeId).toBeNull();
      await expectGovErr(
        store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { wahaGroupId: "999@g.us" } as never),
        "ENTRADA_INVALIDA",
        /imutável/,
      );
    });

    it("updateGrupoWhatsapp: Unidade de outra Organização/inexistente => NAO_ENCONTRADO; validações e isolamento", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { unidadeId: m.unidadeB.id }), "NAO_ENCONTRADO");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { unidadeId: randomUUID() }), "NAO_ENCONTRADO");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { unidadeId: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, {}), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { nome: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { sessionId: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { ativo: 1 as never }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateGrupoWhatsapp(m.fazA.id, m.grupoB.id, { nome: "Sequestrado" }), "NAO_ENCONTRADO");
      expect(await store.findGrupoByWahaGroupId(m.grupoB.wahaGroupId)).toEqual(m.grupoB);
      expect(await store.findGrupoByWahaGroupId(m.grupoA.wahaGroupId)).toEqual(m.grupoA);
    });
  });

  describe(`${nome} — Sessões WAHA`, () => {
    it("updateSessaoWaha altera riskProfile/status, reflete em findSessaoWahaByName e audita", async () => {
      const store = obterStore();
      const m = await semear(store);
      const s = await store.updateSessaoWaha(m.fazA.id, m.sessaoA, { riskProfile: "commercial", status: "STOPPED" });
      expect(s).toMatchObject({ organizationId: m.fazA.id, sessionName: m.sessaoA, riskProfile: "commercial", status: "STOPPED" });
      expect(await store.findSessaoWahaByName(m.sessaoA)).toEqual(s);
      expect((await store.listSessoesWaha(m.fazA.id))[0]).toEqual(s);
      expect((await ultimoAudit(store, m.fazA.id, "sessao_waha.atualizada"))?.payload).toEqual({
        sessionName: m.sessaoA,
        campos: ["riskProfile", "status"],
        riskProfile: "commercial",
        status: "STOPPED",
      });
    });

    it("updateSessaoWaha: sessão de outra Organização ou inexistente => NAO_ENCONTRADO; validações", async () => {
      const store = obterStore();
      const m = await semear(store);
      const antesB = await store.findSessaoWahaByName(m.sessaoB);
      await expectGovErr(store.updateSessaoWaha(m.fazA.id, m.sessaoB, { status: "FAILED" }), "NAO_ENCONTRADO");
      expect(await store.findSessaoWahaByName(m.sessaoB)).toEqual(antesB);
      await expectGovErr(store.updateSessaoWaha(m.fazA.id, `inexistente-${m.s}`, { status: "FAILED" }), "NAO_ENCONTRADO");
      await expectGovErr(store.updateSessaoWaha(m.fazA.id, m.sessaoA, {}), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateSessaoWaha(m.fazA.id, m.sessaoA, { status: "ONLINE" as never }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateSessaoWaha(m.fazA.id, m.sessaoA, { riskProfile: "vip" as never }), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.updateSessaoWaha(m.fazA.id, m.sessaoA, { sessionName: "renomeada" } as never),
        "ENTRADA_INVALIDA",
        /imutável/,
      );
    });

    it("deleteSessaoWaha: usada por grupo => CONFLITO; sem grupos remove, libera o nome e audita", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.deleteSessaoWaha(m.fazA.id, m.sessaoA), "CONFLITO", /1 grupo\(s\) WhatsApp/);
      expect(await store.findSessaoWahaByName(m.sessaoA)).not.toBeNull();
      await expectGovErr(store.deleteSessaoWaha(m.fazA.id, m.sessaoB), "NAO_ENCONTRADO");
      expect(await store.findSessaoWahaByName(m.sessaoB)).not.toBeNull();

      await store.updateGrupoWhatsapp(m.fazA.id, m.grupoA.id, { sessionId: `nova-${m.s}` });
      await store.deleteSessaoWaha(m.fazA.id, m.sessaoA);
      expect(await store.findSessaoWahaByName(m.sessaoA)).toBeNull();
      expect(await store.listSessoesWaha(m.fazA.id)).toEqual([]);
      expect((await ultimoAudit(store, m.fazA.id, "sessao_waha.excluida"))?.payload).toEqual({
        sessionName: m.sessaoA,
        riskProfile: "farm",
      });
      await expectGovErr(store.deleteSessaoWaha(m.fazA.id, m.sessaoA), "NAO_ENCONTRADO");
      // Nome liberado: pode ser registrado de novo (inclusive por outra Organização).
      const reg = await store.registrarSessaoWaha(m.fazB.id, { sessionName: m.sessaoA, riskProfile: "internal" });
      expect((await store.findSessaoWahaByName(m.sessaoA))?.organizationId).toBe(m.fazB.id);
      expect(reg.status).toBe("STOPPED");
    });
  });

  describe(`${nome} — SAA-195: recorte de Nível por Unidade/Centro de Custo`, () => {
    it("plataforma/Organização inteira só conta Papel irrestrito; Unidade/CC aplicam recorte fail-closed", async () => {
      const store = obterStore();
      const m = await semear(store);
      const unidadeA = await store.createUnidade(m.maxima.id, { nome: "Unidade A", tipo: "fabrica" });
      const unidadeB = await store.createUnidade(m.maxima.id, { nome: "Unidade B", tipo: "filial" });
      const ccX = randomUUID();
      const criar = async (nome: string, escopo: { unidadeIds?: string[]; centroCustoIds?: string[] }) => {
        const u = await store.createUsuario(m.maxima.id, { nome, telefoneWhatsapp: telefone() });
        const p = await store.createPapel(m.maxima.id, { nome: `${nome} papel`, nivelPermissao: 4, ...escopo });
        await store.atribuirPapel(m.maxima.id, u.id, p.id);
        return { userId: u.id, organizationId: m.maxima.id };
      };
      const refUnidade = await criar("Dir Unidade", { unidadeIds: [unidadeA.id] });
      const refCc = await criar("Dir CC", { centroCustoIds: [ccX] });
      expect(await store.resolverNivelEfetivo(refUnidade, m.maxima.id)).toBe(0);
      expect(await store.resolverNivelEfetivo(refUnidade, m.maxima.id, {})).toBe(0);
      expect(await store.resolverNivelEfetivo(refUnidade, m.maxima.id, { unidadeId: unidadeA.id })).toBe(4);
      expect(await store.resolverNivelEfetivo(refUnidade, m.maxima.id, { unidadeId: unidadeA.id.toUpperCase() })).toBe(4);
      expect(await store.resolverNivelEfetivo(refUnidade, m.maxima.id, { unidadeId: unidadeB.id })).toBe(0);
      expect(await store.resolverNivelEfetivo(refCc, m.maxima.id, { centroCustoId: ccX })).toBe(4);
      expect(await store.resolverNivelEfetivo(refCc, m.maxima.id, { centroCustoId: randomUUID() })).toBe(0);
      expect(await store.resolverNivelEfetivo(refCc, m.maxima.id, { unidadeId: unidadeA.id })).toBe(0);
      const refIrrestrito = { userId: m.diretorA.id, organizationId: m.fazA.id };
      expect(await store.resolverNivelEfetivo(refIrrestrito, m.fazA.id)).toBe(4);
      expect(await store.resolverNivelEfetivo(refIrrestrito, m.fazA.id, { unidadeId: m.unidadeA2.id })).toBe(4);
      expect(await store.resolverNivelEfetivo(refIrrestrito, m.fazA.id, { centroCustoId: randomUUID() })).toBe(4);
      expect(await store.resolverNivelEfetivo({ userId: m.consultor.id, organizationId: m.maxima.id }, m.fazA.id)).toBe(3);
    });

    it("Tela Vermelha B2B: N4 de cliente restrito falha e N4 irrestrito conclui com Carteira interna", async () => {
      const store = obterStore();
      const m = await semear(store);
      const u = await store.createUsuario(m.maxima.id, { nome: "Dir B2B", telefoneWhatsapp: telefone() });
      const p = await store.createPapel(m.maxima.id, { nome: "Dir B2B", nivelPermissao: 4 });
      await store.atribuirPapel(m.maxima.id, u.id, p.id); await store.createCarteira(m.maxima.id, { usuarioId: u.id, targetOrganizationId: m.fazA.id, nivelPermissao: 4 });
      const tela = await store.abrirTelaVermelha(m.fazA.id, { workflowRunId: `b2b-${m.s}`, agentId: "ponte-reposicao-pedido", motivo: "dupla_aprovacao_b2b", acaoIrreversivel: "confirmacao_pedido_b2b", resumo: "Pedido B2B", requiredApprovers: 2 });
      await store.updatePapel(m.fazA.id, m.papelDiretorA.id, { unidadeIds: [m.unidadeA2.id] });
      await expectGovErr(store.decidirTelaVermelha(m.fazA.id, { telaId: tela.id, aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id }, decisao: "aprovada" }), "NIVEL_INSUFICIENTE");
      await store.updatePapel(m.fazA.id, m.papelDiretorA.id, { unidadeIds: [] });
      const p1 = await store.decidirTelaVermelha(m.fazA.id, { telaId: tela.id, aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id }, decisao: "aprovada" });
      const p2 = await store.decidirTelaVermelha(m.fazA.id, { telaId: tela.id, aprovador: { userId: u.id, organizationId: m.maxima.id }, decisao: "aprovada" });
      expect([p1.status, p1.aprovacoes[0]?.nivelPermissaoEfetivo, p2.status]).toEqual(["aberta", 4, "aprovada"]);
    });
  });
}

contratoCrudCompleto("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

describe("InMemoryGovernanceStore — CRUD completo devolve cópias", () => {
  it("mutar o retorno de updateOrganizacao não altera o store", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const org = await store.createOrganizacao({ slug: `copia-${sufixo()}`, nome: "Cópia", tipo: "cliente" });
    const params = { margemMinimaPct: 10 };
    const r = await store.updateOrganizacao(org.id, { parametrosMetodologia: params });
    params.margemMinimaPct = 99;
    r.parametrosMetodologia.margemMinimaPct = 77;
    r.nome = "Mutado";
    expect(await store.getOrganizacao(org.id)).toMatchObject({ nome: "Cópia", parametrosMetodologia: { margemMinimaPct: 10 } });
  });
});

// ===========================================================================
// Verificação estrutural da migration 0004
// ===========================================================================
describe("migration 0004 — verificação estrutural", () => {
  const raw = readFileSync(MIGRATION_0004_URL, "utf8");
  const sql0004 = raw.replace(/--.*$/gm, "");

  it("nome aceito pelo runner; sem BEGIN/COMMIT, SECURITY DEFINER, funções novas, USING (true) nem RLS desligado", () => {
    expect("0004_full_crud_rls.sql").toMatch(/^\d{4}_[a-z0-9_]+\.sql$/);
    expect(raw).toMatch(/ADR-0008/);
    expect(sql0004).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
    expect(sql0004).not.toMatch(/SECURITY DEFINER/i);
    expect(sql0004).not.toMatch(/CREATE (OR REPLACE )?FUNCTION/i);
    expect(sql0004).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    expect(sql0004).not.toMatch(/DISABLE ROW LEVEL SECURITY|NO FORCE ROW LEVEL SECURITY|BYPASSRLS/i);
    expect(sql0004).not.toMatch(/CREATE TABLE|DROP TABLE|TRUNCATE/i);
  });

  it("organizacoes: GRANT DELETE a maxima_app e policy de DELETE só para a própria Organização `cliente`", () => {
    expect(sql0004).toContain("GRANT DELETE ON public.organizacoes TO maxima_app;");
    expect(sql0004).toContain("DROP POLICY IF EXISTS organizacoes_delete ON public.organizacoes;");
    expect(sql0004).toMatch(
      /CREATE POLICY organizacoes_delete ON public\.organizacoes\s+FOR DELETE\s+TO maxima_app\s+USING \(id = \(SELECT app\.current_organization_id\(\)\) AND tipo = 'cliente'\);/,
    );
    expect(sql0004).toContain("ALTER TABLE public.organizacoes ENABLE ROW LEVEL SECURITY;");
    expect(sql0004).toContain("ALTER TABLE public.organizacoes FORCE ROW LEVEL SECURITY;");
    // Nenhuma outra policy e nenhum privilégio sobre audit_logs (append-only permanece).
    expect([...sql0004.matchAll(/CREATE POLICY (\w+)/g)].map((x) => x[1])).toEqual(["organizacoes_delete"]);
    expect(sql0004).not.toMatch(/audit_logs/);
  });

  it("reafirma REVOKE para anon/authenticated de forma idempotente e tolerante fora do Supabase", () => {
    expect(sql0004).toMatch(/FOREACH r IN ARRAY ARRAY\['anon', 'authenticated'\]/);
    expect(sql0004).toMatch(/IF EXISTS \(SELECT 1 FROM pg_catalog\.pg_roles WHERE rolname = r\)/);
    expect(sql0004).toContain("EXECUTE pg_catalog.format('REVOKE ALL ON public.%I FROM %I', t, r);");
    expect(sql0004).toContain("'organizacoes'");
    expect(sql0004).not.toMatch(/GRANT [^;]* TO (anon|authenticated|PUBLIC)/i);
  });
});

// ===========================================================================
// Integração opcional com Postgres real (GOVERNANCE_DB_TEST_URL) — banco DESCARTÁVEL.
// ===========================================================================
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

describe.skipIf(!PG_URL)("PostgresGovernanceStore — CRUD completo (Postgres real)", () => {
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

  /** Executa `fn` numa transação como maxima_app (NOBYPASSRLS) e sempre faz ROLLBACK. */
  async function comoRuntime<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role maxima_app");
      return await fn(client);
    } finally {
      await client.query("rollback").catch(() => {});
      client.release();
    }
  }

  it("0004 aplicada: maxima_app tem DELETE em organizacoes e a policy organizacoes_delete existe", async () => {
    const migs = await pool.query<{ name: string }>("select name from app.governance_migrations order by name");
    expect(migs.rows.map((r) => r.name)).toContain("0004_full_crud_rls.sql");
    const priv = await pool.query<{ ok: boolean }>(
      "select has_table_privilege('maxima_app', 'public.organizacoes', 'DELETE') as ok",
    );
    expect(priv.rows[0]?.ok).toBe(true);
    const pol = await pool.query<{ cmd: string; qual: string }>(
      "select cmd, qual from pg_policies where schemaname = 'public' and tablename = 'organizacoes' and policyname = 'organizacoes_delete'",
    );
    expect(pol.rows).toHaveLength(1);
    expect(pol.rows[0]!.cmd).toBe("DELETE");
    expect(pol.rows[0]!.qual).toMatch(/cliente/);
  });

  it("runner é idempotente: reaplicar não altera nada (0001..0004 já aplicadas)", async () => {
    const client = await pool.connect();
    try {
      const r = await runMigrations(client);
      expect(r.applied).toEqual([]);
      expect(r.skipped).toContain("0004_full_crud_rls.sql");
    } finally {
      client.release();
    }
  });

  it("RLS: DELETE nunca alcança a Organização interna nem outra Organização", async () => {
    const s = sufixo();
    const interna = await store.createOrganizacao({ slug: `rls-interna-${s}`, nome: "Interna RLS", tipo: "interna" });
    const clienteA = await store.createOrganizacao({ slug: `rls-a-${s}`, nome: "Cliente A RLS", tipo: "cliente" });
    const clienteB = await store.createOrganizacao({ slug: `rls-b-${s}`, nome: "Cliente B RLS", tipo: "cliente" });
    await comoRuntime(async (c) => {
      // Sem contexto: nada.
      expect((await c.query("delete from public.organizacoes where id = $1", [clienteA.id])).rowCount).toBe(0);
      // Contexto da interna: a própria interna é barrada pela policy (tipo = 'cliente').
      await c.query("select set_config('app.current_organization_id', $1, true)", [interna.id]);
      expect((await c.query("delete from public.organizacoes where id = $1", [interna.id])).rowCount).toBe(0);
      // Contexto de B: não alcança A.
      await c.query("select set_config('app.current_organization_id', $1, true)", [clienteB.id]);
      expect((await c.query("delete from public.organizacoes where id = $1", [clienteA.id])).rowCount).toBe(0);
      // Mesmo com admin_list_orgs (só SELECT), DELETE de outra Organização segue bloqueado.
      await c.query("select set_config('app.admin_list_orgs', 'on', true)");
      expect((await c.query("delete from public.organizacoes where id = $1", [clienteA.id])).rowCount).toBe(0);
      // O próprio cliente pode ser apagado no seu contexto.
      expect((await c.query("delete from public.organizacoes where id = $1", [clienteB.id])).rowCount).toBe(1);
    });
    for (const o of [interna, clienteA, clienteB]) expect(await store.getOrganizacao(o.id)).not.toBeNull();
  });

  contratoCrudCompleto("PostgresGovernanceStore", () => store);
});
