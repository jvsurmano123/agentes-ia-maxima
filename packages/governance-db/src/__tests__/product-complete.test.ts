/**
 * Produto completo (migration 0003): Usuários & Papéis, Carteiras detalhadas, Grupos/Sessões WAHA,
 * edição/exclusão de Concessões e Agendamentos, cofre de Provedores de IA, vínculo com o
 * Supabase Auth e listagem administrativa de Organizações.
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
import {
  InMemoryGovernanceStore,
  PostgresGovernanceStore,
  mascararChaveApi,
  type GovernanceStore,
} from "../repository.js";
import { runMigrations } from "../migrate.js";
import { decryptSecret } from "../vault.js";
import type {
  AgendamentoOrgRecord,
  ConcessaoFerramentaRecord,
  OrganizacaoRecord,
  PapelRecord,
  UsuarioRecord,
} from "../types.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const MIGRATION_0003_URL = new URL("../../drizzle/0003_product_complete_supabase.sql", import.meta.url);

async function expectGovErr(p: Promise<unknown>, code: GovernanceError["code"]): Promise<void> {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof GovernanceError && e.code === code);
}

const telefone = () => `55${randomInt(11, 99)}9${String(randomInt(0, 99_999_999)).padStart(8, "0")}`;
const sufixo = () => randomBytes(4).toString("hex");
/** Chave de API fictícia com formato realista (nunca uma chave real). */
const chaveFake = (prefixo = "sk-ant-api03-") => `${prefixo}${randomBytes(30).toString("hex")}`;

interface Mundo {
  maxima: OrganizacaoRecord;
  fazA: OrganizacaoRecord;
  fazB: OrganizacaoRecord;
  consultor: UsuarioRecord;
  diretorMaxima: UsuarioRecord;
  diretorA: UsuarioRecord;
  gestorA: UsuarioRecord;
  diretorB: UsuarioRecord;
  papelDiretorA: PapelRecord;
  papelGestorA: PapelRecord;
  papelDiretorB: PapelRecord;
  sessaoMaxima: string;
  sessaoA: string;
  concessaoA: ConcessaoFerramentaRecord;
  agendamentoA: AgendamentoOrgRecord;
}

async function semear(store: GovernanceStore): Promise<Mundo> {
  const s = sufixo();
  const maxima = await store.createOrganizacao({ slug: `maxima-${s}`, nome: "Máxima Agronegócios", tipo: "interna" });
  const fazA = await store.createOrganizacao({ slug: `fazenda-a-${s}`, nome: "Grupo Pecuário A", tipo: "cliente" });
  const fazB = await store.createOrganizacao({ slug: `fazenda-b-${s}`, nome: "Grupo Pecuário B", tipo: "cliente" });

  const consultor = await store.createUsuario(maxima.id, { nome: "Consultor Máxima", telefoneWhatsapp: telefone() });
  const diretorMaxima = await store.createUsuario(maxima.id, { nome: "Ana Diretora", telefoneWhatsapp: telefone() });
  const diretorA = await store.createUsuario(fazA.id, { nome: "Diretor A", telefoneWhatsapp: telefone() });
  const gestorA = await store.createUsuario(fazA.id, { nome: "Gestor Estoque A", telefoneWhatsapp: telefone() });
  const diretorB = await store.createUsuario(fazB.id, { nome: "Diretor B", telefoneWhatsapp: telefone() });

  const papelDiretorA = await store.createPapel(fazA.id, { nome: "Diretor", nivelPermissao: 4 });
  const papelGestorA = await store.createPapel(fazA.id, { nome: "Gestor de Estoque", nivelPermissao: 2 });
  const papelDiretorB = await store.createPapel(fazB.id, { nome: "Diretor", nivelPermissao: 4 });
  await store.atribuirPapel(fazA.id, diretorA.id, papelDiretorA.id);
  await store.atribuirPapel(fazA.id, gestorA.id, papelGestorA.id);
  await store.atribuirPapel(fazA.id, gestorA.id, papelDiretorA.id);
  await store.atribuirPapel(fazB.id, diretorB.id, papelDiretorB.id);

  await store.createCarteira(maxima.id, { usuarioId: consultor.id, targetOrganizationId: fazA.id, nivelPermissao: 3 });
  await store.createCarteira(maxima.id, { usuarioId: consultor.id, targetOrganizationId: fazB.id, nivelPermissao: 2 });
  await store.createCarteira(maxima.id, { usuarioId: diretorMaxima.id, targetOrganizationId: fazA.id, nivelPermissao: 4 });

  const sessaoMaxima = `maxima-farm-${s}`;
  const sessaoA = `fazenda-a-${s}`;
  await store.registrarSessaoWaha(maxima.id, { sessionName: sessaoMaxima, riskProfile: "farm" });
  await store.registrarSessaoWaha(fazA.id, { sessionName: sessaoA, riskProfile: "internal", status: "WORKING" });

  const concessaoA = await store.createConcessao(fazA.id, {
    toolKey: "erp-ob",
    nome: "ERP OB (leitura)",
    tipo: "mcp_http",
    modo: "leitura",
    endpointUrl: "https://erp.example.com/mcp",
    capabilities: ["estoque.leitura"],
    secret: "token-erp-original",
  });
  const agendamentoA = await store.createAgendamento(fazA.id, {
    agentId: "fazenda-confinamento",
    sopId: "leitura-cocho",
    cronExpr: "0 6 * * *",
  });

  return {
    maxima,
    fazA,
    fazB,
    consultor,
    diretorMaxima,
    diretorA,
    gestorA,
    diretorB,
    papelDiretorA,
    papelGestorA,
    papelDiretorB,
    sessaoMaxima,
    sessaoA,
    concessaoA,
    agendamentoA,
  };
}

// ===========================================================================
// Contrato (mesma suíte para InMemory e Postgres)
// ===========================================================================
function contratoProdutoCompleto(nome: string, obterStore: () => GovernanceStore) {
  describe(`${nome} — Organizações e vínculo com o Supabase Auth`, () => {
    it("listAllOrganizacoes devolve todas as Organizações (inclusive clientes sem vínculo), por criado_em", async () => {
      const store = obterStore();
      const m = await semear(store);
      const todas = await store.listAllOrganizacoes();
      const ids = todas.map((o) => o.id);
      for (const o of [m.maxima, m.fazA, m.fazB]) expect(ids).toContain(o.id);
      const criados = todas.map((o) => o.criadoEm);
      expect([...criados].sort()).toEqual(criados);
      expect(todas.find((o) => o.id === m.fazB.id)).toMatchObject({ slug: m.fazB.slug, tipo: "cliente", ativa: true });
    });

    it("listAllOrganizacoes não abre o isolamento das demais leituras", async () => {
      const store = obterStore();
      const m = await semear(store);
      await store.listAllOrganizacoes();
      expect((await store.listUsuarios(m.fazB.id)).map((u) => u.id)).toEqual([m.diretorB.id]);
      expect(await store.getUsuario(m.fazB.id, m.diretorA.id)).toBeNull();
      expect(await store.listProvedoresLlm(m.fazB.id)).toEqual([]);
    });

    it("findUsuarioByAuthUserId: só encontra após o vínculo e com lookup exato", async () => {
      const store = obterStore();
      const m = await semear(store);
      const authId = randomUUID();
      expect(m.diretorA.authUserId).toBeNull();
      expect(await store.findUsuarioByAuthUserId(authId)).toBeNull();

      const vinculado = await store.updateUsuario(m.fazA.id, m.diretorA.id, { authUserId: authId.toUpperCase() });
      expect(vinculado.authUserId).toBe(authId);
      const achado = await store.findUsuarioByAuthUserId(authId);
      expect(achado).toMatchObject({ id: m.diretorA.id, organizationId: m.fazA.id, authUserId: authId });
      expect((await store.findUsuarioByAuthUserId(authId.toUpperCase()))?.id).toBe(m.diretorA.id);
      expect(await store.findUsuarioByAuthUserId(randomUUID())).toBeNull();
      expect((await store.getUsuario(m.fazA.id, m.diretorA.id))?.authUserId).toBe(authId);
      expect((await store.listUsuarios(m.fazA.id)).find((u) => u.id === m.diretorA.id)?.authUserId).toBe(authId);

      await expectGovErr(store.findUsuarioByAuthUserId("nao-e-uuid"), "ENTRADA_INVALIDA");
      await expectGovErr(store.findUsuarioByAuthUserId("' or 1=1 --"), "ENTRADA_INVALIDA");
    });

    it("authUserId é único em toda a plataforma (CONFLITO) e pode ser desvinculado", async () => {
      const store = obterStore();
      const m = await semear(store);
      const authId = randomUUID();
      await store.updateUsuario(m.fazA.id, m.diretorA.id, { authUserId: authId });
      await expectGovErr(store.updateUsuario(m.fazB.id, m.diretorB.id, { authUserId: authId }), "CONFLITO");
      await expectGovErr(store.updateUsuario(m.fazA.id, m.gestorA.id, { authUserId: authId }), "CONFLITO");
      // Re-vincular o mesmo id ao mesmo usuário é idempotente.
      expect((await store.updateUsuario(m.fazA.id, m.diretorA.id, { authUserId: authId })).authUserId).toBe(authId);
      expect((await store.updateUsuario(m.fazA.id, m.diretorA.id, { authUserId: null })).authUserId).toBeNull();
      expect(await store.findUsuarioByAuthUserId(authId)).toBeNull();
      // Liberado: agora outro usuário pode receber o vínculo.
      expect((await store.updateUsuario(m.fazB.id, m.diretorB.id, { authUserId: authId })).authUserId).toBe(authId);
      expect((await store.findUsuarioByAuthUserId(authId))?.id).toBe(m.diretorB.id);
      await expectGovErr(store.updateUsuario(m.fazA.id, m.diretorA.id, { authUserId: "123" }), "ENTRADA_INVALIDA");
    });
  });

  describe(`${nome} — Usuários e Papéis`, () => {
    it("updateUsuario altera nome, e-mail, ativo e telefone (normalizado) e audita sem dados pessoais", async () => {
      const store = obterStore();
      const m = await semear(store);
      const novoTel = telefone();
      const formatado = `+${novoTel.slice(0, 2)} (${novoTel.slice(2, 4)}) ${novoTel.slice(4, 9)}-${novoTel.slice(9)}`;
      const atualizado = await store.updateUsuario(m.fazA.id, m.gestorA.id, {
        nome: "  Gestora de Estoque A  ",
        email: "gestora@fazenda-a.com.br",
        telefoneWhatsapp: formatado,
        ativo: false,
      });
      expect(atualizado).toMatchObject({
        id: m.gestorA.id,
        organizationId: m.fazA.id,
        nome: "Gestora de Estoque A",
        email: "gestora@fazenda-a.com.br",
        telefoneWhatsapp: novoTel,
        ativo: false,
        authUserId: null,
        criadoEm: m.gestorA.criadoEm,
      });
      expect(await store.getUsuario(m.fazA.id, m.gestorA.id)).toEqual(atualizado);
      expect((await store.findUsuarioByTelefone(novoTel))?.id).toBe(m.gestorA.id);
      expect(await store.findUsuarioByTelefone(m.gestorA.telefoneWhatsapp)).toBeNull();

      expect((await store.updateUsuario(m.fazA.id, m.gestorA.id, { email: "" })).email).toBeNull();
      expect((await store.updateUsuario(m.fazA.id, m.gestorA.id, { email: null })).email).toBeNull();

      const logs = await store.listAuditLogs(m.fazA.id, { eventType: "usuario.atualizado" });
      expect(logs.length).toBe(3);
      // Ordem entre eventos do mesmo milissegundo não é garantida: localiza pelo conteúdo.
      expect(logs.find((l) => (l.payload.campos as string[]).length === 4)!.payload).toEqual({
        usuarioId: m.gestorA.id,
        campos: ["ativo", "email", "nome", "telefoneWhatsapp"],
      });
      expect(JSON.stringify(logs)).not.toContain(novoTel);
    });

    it("updateUsuario: patch vazio devolve o registro atual sem auditar", async () => {
      const store = obterStore();
      const m = await semear(store);
      expect(await store.updateUsuario(m.fazA.id, m.diretorA.id, {})).toEqual(m.diretorA);
      expect(await store.listAuditLogs(m.fazA.id, { eventType: "usuario.atualizado" })).toEqual([]);
    });

    it("updateUsuario: telefone duplicado => CONFLITO; entradas inválidas => ENTRADA_INVALIDA", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(
        store.updateUsuario(m.fazA.id, m.gestorA.id, { telefoneWhatsapp: m.diretorB.telefoneWhatsapp }),
        "CONFLITO",
      );
      await expectGovErr(
        store.updateUsuario(m.fazA.id, m.gestorA.id, { telefoneWhatsapp: `${m.diretorA.telefoneWhatsapp}@c.us` }),
        "CONFLITO",
      );
      // O próprio telefone (em outro formato) não é conflito.
      expect(
        (await store.updateUsuario(m.fazA.id, m.gestorA.id, { telefoneWhatsapp: `+${m.gestorA.telefoneWhatsapp}` }))
          .telefoneWhatsapp,
      ).toBe(m.gestorA.telefoneWhatsapp);
      await expectGovErr(store.updateUsuario(m.fazA.id, m.gestorA.id, { telefoneWhatsapp: "123" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateUsuario(m.fazA.id, m.gestorA.id, { nome: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateUsuario(m.fazA.id, "nao-uuid", { nome: "Fulano" }), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.updateUsuario(m.fazA.id, m.gestorA.id, { ativo: "sim" as unknown as boolean }),
        "ENTRADA_INVALIDA",
      );
      // Estado intacto após as falhas.
      expect(await store.getUsuario(m.fazA.id, m.gestorA.id)).toEqual(m.gestorA);
    });

    it("updateUsuario não alcança usuário de outra Organização (NAO_ENCONTRADO, sem efeito)", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.updateUsuario(m.fazA.id, m.diretorB.id, { nome: "Invasor" }), "NAO_ENCONTRADO");
      await expectGovErr(store.updateUsuario(m.fazA.id, randomUUID(), { nome: "Fantasma" }), "NAO_ENCONTRADO");
      expect((await store.getUsuario(m.fazB.id, m.diretorB.id))?.nome).toBe("Diretor B");
    });

    it("listPapeis lista apenas os Papéis da Organização, por nome", async () => {
      const store = obterStore();
      const m = await semear(store);
      expect((await store.listPapeis(m.fazA.id)).map((p) => p.nome)).toEqual(["Diretor", "Gestor de Estoque"]);
      expect((await store.listPapeis(m.fazB.id)).map((p) => p.id)).toEqual([m.papelDiretorB.id]);
      expect(await store.listPapeis(m.maxima.id)).toEqual([]);
      expect(await store.listPapeis(randomUUID())).toEqual([]);
    });

    it("revogarPapel remove só o vínculo indicado e audita; repetir => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      await store.revogarPapel(m.fazA.id, m.gestorA.id, m.papelDiretorA.id);
      expect((await store.listPapeisDoUsuario(m.fazA.id, m.gestorA.id)).map((p) => p.id)).toEqual([m.papelGestorA.id]);
      // O Papel continua existindo e atribuído a quem já tinha.
      expect((await store.listPapeisDoUsuario(m.fazA.id, m.diretorA.id)).map((p) => p.id)).toEqual([m.papelDiretorA.id]);
      expect(await store.resolverNivelEfetivo({ userId: m.gestorA.id, organizationId: m.fazA.id }, m.fazA.id)).toBe(2);
      await expectGovErr(store.revogarPapel(m.fazA.id, m.gestorA.id, m.papelDiretorA.id), "NAO_ENCONTRADO");
      const logs = await store.listAuditLogs(m.fazA.id, { eventType: "papel.revogado" });
      expect(logs.map((l) => l.payload)).toEqual([{ usuarioId: m.gestorA.id, papelId: m.papelDiretorA.id }]);
      // Reatribuir depois da revogação funciona.
      await store.atribuirPapel(m.fazA.id, m.gestorA.id, m.papelDiretorA.id);
      expect(await store.resolverNivelEfetivo({ userId: m.gestorA.id, organizationId: m.fazA.id }, m.fazA.id)).toBe(4);
    });

    it("revogarPapel não alcança vínculos de outra Organização", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.revogarPapel(m.fazA.id, m.diretorB.id, m.papelDiretorB.id), "NAO_ENCONTRADO");
      await expectGovErr(store.revogarPapel(m.fazB.id, m.diretorA.id, m.papelDiretorA.id), "NAO_ENCONTRADO");
      await expectGovErr(store.revogarPapel(m.fazA.id, "x", m.papelDiretorA.id), "ENTRADA_INVALIDA");
      expect((await store.listPapeisDoUsuario(m.fazB.id, m.diretorB.id)).map((p) => p.id)).toEqual([m.papelDiretorB.id]);
      expect((await store.listPapeisDoUsuario(m.fazA.id, m.diretorA.id)).map((p) => p.id)).toEqual([m.papelDiretorA.id]);
    });
  });

  describe(`${nome} — Carteiras`, () => {
    it("listCarteirasDaOrg traz nome do usuário e nome/slug da Organização alvo", async () => {
      const store = obterStore();
      const m = await semear(store);
      const lista = await store.listCarteirasDaOrg(m.maxima.id);
      expect(lista.map((c) => [c.usuarioNome, c.targetOrganizationSlug, c.nivelPermissao])).toEqual([
        ["Ana Diretora", m.fazA.slug, 4],
        ["Consultor Máxima", m.fazA.slug, 3],
        ["Consultor Máxima", m.fazB.slug, 2],
      ]);
      expect(lista[0]).toMatchObject({
        organizationId: m.maxima.id,
        usuarioId: m.diretorMaxima.id,
        targetOrganizationId: m.fazA.id,
        targetOrganizationNome: "Grupo Pecuário A",
      });
      // Organizações clientes não têm Carteira e não enxergam as da Máxima.
      expect(await store.listCarteirasDaOrg(m.fazA.id)).toEqual([]);
      expect(await store.listCarteirasDaOrg(randomUUID())).toEqual([]);
    });

    it("deleteCarteira revoga o acesso cross-tenant; repetir ou outra Organização => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      const alvoB = (await store.listCarteirasDaOrg(m.maxima.id)).find((c) => c.targetOrganizationId === m.fazB.id)!;
      const ref = { userId: m.consultor.id, organizationId: m.maxima.id };
      expect(await store.resolverNivelEfetivo(ref, m.fazB.id)).toBe(2);

      await expectGovErr(store.deleteCarteira(m.fazB.id, alvoB.id), "NAO_ENCONTRADO");
      await store.deleteCarteira(m.maxima.id, alvoB.id);
      expect(await store.resolverNivelEfetivo(ref, m.fazB.id)).toBeNull();
      expect(await store.resolverNivelEfetivo(ref, m.fazA.id)).toBe(3);
      expect((await store.listCarteirasDaOrg(m.maxima.id)).map((c) => c.id)).not.toContain(alvoB.id);
      await expectGovErr(store.deleteCarteira(m.maxima.id, alvoB.id), "NAO_ENCONTRADO");
      await expectGovErr(store.deleteCarteira(m.maxima.id, "nao-uuid"), "ENTRADA_INVALIDA");
      const logs = await store.listAuditLogs(m.maxima.id, { eventType: "carteira.excluida" });
      expect(logs.map((l) => l.payload)).toEqual([
        { carteiraId: alvoB.id, usuarioId: m.consultor.id, targetOrganizationId: m.fazB.id },
      ]);
    });
  });

  describe(`${nome} — Grupos WhatsApp e Sessões WAHA`, () => {
    it("listSessoesWaha retorna só as sessões da Organização, por nome", async () => {
      const store = obterStore();
      const m = await semear(store);
      expect((await store.listSessoesWaha(m.maxima.id)).map((s) => s.sessionName)).toEqual([m.sessaoMaxima]);
      expect(await store.listSessoesWaha(m.fazA.id)).toMatchObject([
        { sessionName: m.sessaoA, organizationId: m.fazA.id, riskProfile: "internal", status: "WORKING" },
      ]);
      expect(await store.listSessoesWaha(m.fazB.id)).toEqual([]);
    });

    it("deleteGrupoWhatsapp desvincula o grupo (lookup some) e libera o waha_group_id", async () => {
      const store = obterStore();
      const m = await semear(store);
      const wahaGroupId = `1203630${randomInt(1e9)}-${sufixo()}@g.us`;
      const grupo = await store.registrarGrupoWhatsapp(m.fazA.id, { todasAreas: true, wahaGroupId, nome: "Confinamento", sessionId: m.sessaoA });
      await expectGovErr(store.deleteGrupoWhatsapp(m.fazB.id, grupo.id), "NAO_ENCONTRADO");
      expect((await store.findGrupoByWahaGroupId(wahaGroupId))?.id).toBe(grupo.id);

      await store.deleteGrupoWhatsapp(m.fazA.id, grupo.id);
      expect(await store.findGrupoByWahaGroupId(wahaGroupId)).toBeNull();
      expect(await store.listGruposWhatsapp(m.fazA.id)).toEqual([]);
      await expectGovErr(store.deleteGrupoWhatsapp(m.fazA.id, grupo.id), "NAO_ENCONTRADO");

      // O mesmo grupo pode ser vinculado de novo (inclusive a outra Organização).
      const novo = await store.registrarGrupoWhatsapp(m.fazB.id, { todasAreas: true, wahaGroupId, nome: "Agora da B", sessionId: m.sessaoA });
      expect((await store.findGrupoByWahaGroupId(wahaGroupId))?.organizationId).toBe(m.fazB.id);
      expect(novo.id).not.toBe(grupo.id);
      expect((await store.listAuditLogs(m.fazA.id, { eventType: "grupo_whatsapp.excluido" }))[0]?.payload).toEqual({
        grupoId: grupo.id,
        wahaGroupId: mascararContato(wahaGroupId),
      });
    });
  });

  describe(`${nome} — Concessões de Ferramenta (edição e exclusão)`, () => {
    it("updateConcessao aplica o patch e nunca devolve o segredo", async () => {
      const store = obterStore();
      const m = await semear(store);
      const atualizada = await store.updateConcessao(m.fazA.id, m.concessaoA.id, {
        nome: "ERP OB (escrita)",
        modo: "escrita_hitl",
        minNivelPermissao: 3,
        capabilities: ["estoque.leitura", "estoque.escrita"],
        config: { timeoutMs: 5000 },
        agentId: "fazenda-confinamento",
      });
      expect(atualizada).toMatchObject({
        id: m.concessaoA.id,
        organizationId: m.fazA.id,
        toolKey: "erp-ob",
        nome: "ERP OB (escrita)",
        tipo: "mcp_http",
        modo: "escrita_hitl",
        minNivelPermissao: 3,
        endpointUrl: "https://erp.example.com/mcp",
        capabilities: ["estoque.leitura", "estoque.escrita"],
        config: { timeoutMs: 5000 },
        agentId: "fazenda-confinamento",
        ativa: true,
        hasSecret: true,
      });
      expect(JSON.stringify(atualizada)).not.toMatch(/token-erp|encrypted|"secret"/i);
      expect(await store.getConcessaoSecret(m.fazA.id, m.concessaoA.id)).toBe("token-erp-original");
      expect(await store.listConcessoes(m.fazA.id, { somenteAtivas: false })).toEqual([atualizada]);
    });

    it("updateConcessao: endpointUrl null limpa; secret rotaciona (cifrado); agentId null volta a global", async () => {
      const store = obterStore();
      const m = await semear(store);
      const semEndpoint = await store.updateConcessao(m.fazA.id, m.concessaoA.id, { endpointUrl: null });
      expect(semEndpoint.endpointUrl).toBeUndefined();
      expect("endpointUrl" in semEndpoint).toBe(false);
      const comSegredo = await store.updateConcessao(m.fazA.id, m.concessaoA.id, {
        secret: "token-erp-rotacionado",
        ativa: false,
      });
      expect(comSegredo).toMatchObject({ hasSecret: true, ativa: false });
      expect(JSON.stringify(comSegredo)).not.toContain("rotacionado");
      expect(await store.getConcessaoSecret(m.fazA.id, m.concessaoA.id)).toBe("token-erp-rotacionado");
      expect(await store.listConcessoes(m.fazA.id)).toEqual([]);

      const logs = await store.listAuditLogs(m.fazA.id, { eventType: "concessao.atualizada" });
      expect(logs).toHaveLength(2);
      expect(logs.find((l) => (l.payload.campos as string[]).includes("secret"))!.payload).toEqual({
        concessaoId: m.concessaoA.id,
        toolKey: "erp-ob",
        campos: ["ativa", "secret"],
        hasSecret: true,
      });
      expect(JSON.stringify(logs)).not.toContain("token-erp");

      // Concessão sem segredo passa a ter um.
      const semSegredo = await store.createConcessao(m.fazA.id, { toolKey: "planilha", nome: "Planilha", tipo: "rest_api", modo: "leitura" });
      expect(semSegredo.hasSecret).toBe(false);
      const agora = await store.updateConcessao(m.fazA.id, semSegredo.id, { secret: "token-planilha" });
      expect(agora.hasSecret).toBe(true);
      expect(await store.getConcessaoSecret(m.fazA.id, semSegredo.id)).toBe("token-planilha");
    });

    it("updateConcessao: validações, unicidade (tool_key, agent_id) e isolamento", async () => {
      const store = obterStore();
      const m = await semear(store);
      const doAgente = await store.createConcessao(m.fazA.id, {
        toolKey: "erp-ob",
        agentId: "fazenda-confinamento",
        nome: "ERP do confinamento",
        tipo: "mcp_http",
        modo: "leitura",
      });
      // Tornar a do agente global colide com a global existente.
      await expectGovErr(store.updateConcessao(m.fazA.id, doAgente.id, { agentId: null }), "CONFLITO");
      await expectGovErr(
        store.updateConcessao(m.fazA.id, m.concessaoA.id, { tipo: "inexistente" as never }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(store.updateConcessao(m.fazA.id, m.concessaoA.id, { endpointUrl: "não é url" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateConcessao(m.fazA.id, m.concessaoA.id, { secret: "" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateConcessao(m.fazA.id, m.concessaoA.id, { nome: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateConcessao(m.fazB.id, m.concessaoA.id, { nome: "Invasora" }), "NAO_ENCONTRADO");
      await expectGovErr(store.updateConcessao(m.fazA.id, randomUUID(), { nome: "Fantasma" }), "NAO_ENCONTRADO");
      const intacta = (await store.listConcessoes(m.fazA.id, { somenteAtivas: false })).find((c) => c.id === m.concessaoA.id);
      expect(intacta).toEqual(m.concessaoA);
      expect(await store.getConcessaoSecret(m.fazA.id, m.concessaoA.id)).toBe("token-erp-original");
    });

    it("deleteConcessao remove (com o segredo) e audita; repetir ou outra Organização => NAO_ENCONTRADO", async () => {
      const store = obterStore();
      const m = await semear(store);
      await expectGovErr(store.deleteConcessao(m.fazB.id, m.concessaoA.id), "NAO_ENCONTRADO");
      await store.deleteConcessao(m.fazA.id, m.concessaoA.id);
      expect(await store.listConcessoes(m.fazA.id, { somenteAtivas: false })).toEqual([]);
      await expectGovErr(store.getConcessaoSecret(m.fazA.id, m.concessaoA.id), "NAO_ENCONTRADO");
      await expectGovErr(store.deleteConcessao(m.fazA.id, m.concessaoA.id), "NAO_ENCONTRADO");
      expect((await store.listAuditLogs(m.fazA.id, { eventType: "concessao.excluida" }))[0]?.payload).toEqual({
        concessaoId: m.concessaoA.id,
        toolKey: "erp-ob",
      });
      // Mesmo tool_key pode ser concedido de novo.
      await store.createConcessao(m.fazA.id, { toolKey: "erp-ob", nome: "ERP OB", tipo: "mcp_http", modo: "leitura" });
    });
  });

  describe(`${nome} — Agendamentos (Rotinas)`, () => {
    it("getAgendamento / updateAgendamento / deleteAgendamento com isolamento", async () => {
      const store = obterStore();
      const m = await semear(store);
      expect(await store.getAgendamento(m.fazA.id, m.agendamentoA.id)).toEqual(m.agendamentoA);
      expect(await store.getAgendamento(m.fazB.id, m.agendamentoA.id)).toBeNull();
      await expectGovErr(store.getAgendamento(m.fazA.id, "nao-uuid"), "ENTRADA_INVALIDA");

      const atualizado = await store.updateAgendamento(m.fazA.id, m.agendamentoA.id, {
        cronExpr: " 30 7 * * 1-5 ",
        timezone: "America/Cuiaba",
        sopId: null,
        payload: { lote: "L-12" },
        ativo: false,
      });
      expect(atualizado).toEqual({
        ...m.agendamentoA,
        cronExpr: "30 7 * * 1-5",
        timezone: "America/Cuiaba",
        sopId: null,
        payload: { lote: "L-12" },
        ativo: false,
      });
      expect(await store.getAgendamento(m.fazA.id, m.agendamentoA.id)).toEqual(atualizado);
      expect(await store.listAgendamentos(m.fazA.id, { somenteAtivos: true })).toEqual([]);
      const log = (await store.listAuditLogs(m.fazA.id, { eventType: "agendamento.atualizado" }))[0]!;
      expect(log.payload).toMatchObject({ agendamentoId: m.agendamentoA.id, campos: ["ativo", "cronExpr", "payload", "sopId", "timezone"] });

      await expectGovErr(store.updateAgendamento(m.fazA.id, m.agendamentoA.id, { cronExpr: "todo dia" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateAgendamento(m.fazA.id, m.agendamentoA.id, { timezone: "Marte/Olympus" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateAgendamento(m.fazA.id, m.agendamentoA.id, { agentId: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateAgendamento(m.fazB.id, m.agendamentoA.id, { ativo: true }), "NAO_ENCONTRADO");
      expect(await store.getAgendamento(m.fazA.id, m.agendamentoA.id)).toEqual(atualizado);

      await expectGovErr(store.deleteAgendamento(m.fazB.id, m.agendamentoA.id), "NAO_ENCONTRADO");
      await store.deleteAgendamento(m.fazA.id, m.agendamentoA.id);
      expect(await store.getAgendamento(m.fazA.id, m.agendamentoA.id)).toBeNull();
      await expectGovErr(store.deleteAgendamento(m.fazA.id, m.agendamentoA.id), "NAO_ENCONTRADO");
      await expectGovErr(store.updateAgendamento(m.fazA.id, m.agendamentoA.id, { ativo: true }), "NAO_ENCONTRADO");
      expect(await store.listAuditLogs(m.fazA.id, { eventType: "agendamento.excluido" })).toHaveLength(1);
    });
  });

  describe(`${nome} — Conexões de IA (cofre, migration 0010)`, () => {
    it("cria conexão: devolve só hasKey + keyHint mascarado; a chave só sai pelo cofre", async () => {
      const store = obterStore();
      const m = await semear(store);
      const chave = chaveFake();
      const rec = await store.createConexaoIa(m.maxima.id, { provider: "anthropic", nome: "Anthropic principal", apiKey: `  ${chave}  ` });
      expect(rec).toMatchObject({
        organizationId: m.maxima.id,
        provider: "anthropic",
        nome: "Anthropic principal",
        baseUrl: null,
        ativo: true,
        hasKey: true,
        keyHint: `sk-ant…${chave.slice(-4)}`,
        ultimoTesteEm: null,
        ultimoTesteStatus: null,
        ultimoTesteMensagem: null,
        modelos: [],
      });
      expect(Object.keys(rec).sort()).toEqual(
        [
          "id",
          "organizationId",
          "provider",
          "nome",
          "baseUrl",
          "ativo",
          "hasKey",
          "keyHint",
          "ultimoTesteEm",
          "ultimoTesteStatus",
          "ultimoTesteMensagem",
          "modelos",
          "criadoEm",
          "atualizadoEm",
        ].sort(),
      );
      const lista = await store.listProvedoresLlm(m.maxima.id);
      expect(lista).toEqual([rec]);
      for (const texto of [JSON.stringify(rec), JSON.stringify(lista)]) {
        expect(texto).not.toContain(chave);
        expect(texto).not.toContain(chave.slice(6, 20));
        expect(texto).not.toMatch(/"v1:/);
      }
      expect(await store.getConexaoIaSecret(m.maxima.id, rec.id)).toEqual({
        provider: "anthropic",
        nome: "Anthropic principal",
        apiKey: chave,
        baseUrl: null,
        ativo: true,
      });
      expect(await store.getProvedorLlmSecret(m.maxima.id, "anthropic")).toEqual({ apiKey: chave, baseUrl: null });
      expect(await store.getConexaoIaSecret(m.maxima.id, randomUUID())).toBeNull();
    });

    it("várias conexões do mesmo tipo, únicas por nome; o tipo sem conexão escolhida usa a ativa mais antiga", async () => {
      const store = obterStore();
      const m = await semear(store);
      const chave1 = chaveFake("gsk_");
      const chave2 = chaveFake("gsk_");
      const groq1 = await store.createConexaoIa(m.maxima.id, { provider: "groq", nome: "Groq", apiKey: chave1 });
      const groq2 = await store.createConexaoIa(m.maxima.id, {
        provider: "groq",
        nome: "Groq reserva",
        apiKey: chave2,
        baseUrl: "https://proxy.example.com/openai/v1/",
      });
      expect(groq2.baseUrl).toBe("https://proxy.example.com/openai/v1");
      await expectGovErr(store.createConexaoIa(m.maxima.id, { provider: "openai", nome: "Groq", apiKey: chaveFake("sk-") }), "CONFLITO");
      expect((await store.listProvedoresLlm(m.maxima.id)).map((c) => c.nome)).toEqual(["Groq", "Groq reserva"]);
      expect((await store.getProvedorLlmSecret(m.maxima.id, "groq"))?.apiKey).toBe(chave1);
      await store.updateConexaoIa(m.maxima.id, groq1.id, { ativo: false });
      expect(await store.getProvedorLlmSecret(m.maxima.id, "groq")).toEqual({
        apiKey: chave2,
        baseUrl: "https://proxy.example.com/openai/v1",
      });
      // Conexão desativada continua legível pelo cofre, marcada como inativa (quem chama decide e alerta).
      expect(await store.getConexaoIaSecret(m.maxima.id, groq1.id)).toMatchObject({ apiKey: chave1, ativo: false });
      await expectGovErr(store.updateConexaoIa(m.maxima.id, groq2.id, { nome: "Groq" }), "CONFLITO");
    });

    it("compatível com OpenAI exige endpoint; tipo, chave, endpoint e nome inválidos são recusados", async () => {
      const store = obterStore();
      const m = await semear(store);
      const ok = chaveFake();
      await expectGovErr(store.createConexaoIa(m.maxima.id, { provider: "openai_compativel", nome: "OpenRouter", apiKey: ok }), "ENTRADA_INVALIDA");
      const compat = await store.createConexaoIa(m.maxima.id, {
        provider: "openai_compativel",
        nome: "OpenRouter",
        apiKey: ok,
        baseUrl: "https://openrouter.ai/api/v1",
      });
      await expectGovErr(store.updateConexaoIa(m.maxima.id, compat.id, { baseUrl: null }), "ENTRADA_INVALIDA");
      await expectGovErr(store.updateConexaoIa(m.maxima.id, compat.id, {}), "ENTRADA_INVALIDA");
      const base = { nome: "Teste", apiKey: ok };
      await expectGovErr(store.createConexaoIa(m.maxima.id, { ...base, provider: "mistral" as never }), "ENTRADA_INVALIDA");
      await expectGovErr(store.createConexaoIa(m.maxima.id, { ...base, provider: "anthropic", apiKey: "curta" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.createConexaoIa(m.maxima.id, { ...base, provider: "anthropic", apiKey: "sk ant espaço" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.createConexaoIa(m.maxima.id, { ...base, provider: "anthropic", apiKey: "x".repeat(513) }), "ENTRADA_INVALIDA");
      await expectGovErr(store.createConexaoIa(m.maxima.id, { ...base, provider: "anthropic", baseUrl: "ftp://gateway" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.createConexaoIa(m.maxima.id, { ...base, provider: "anthropic", baseUrl: "não-é-url" }), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.createConexaoIa(m.maxima.id, { ...base, provider: "anthropic", baseUrl: "https://user:senha@gateway.example.com" }),
        "ENTRADA_INVALIDA",
      );
      await expectGovErr(store.createConexaoIa(m.maxima.id, { ...base, provider: "anthropic", nome: "x" }), "ENTRADA_INVALIDA");
      await expectGovErr(store.getProvedorLlmSecret(m.maxima.id, "mistral" as never), "ENTRADA_INVALIDA");
      expect((await store.listProvedoresLlm(m.maxima.id)).map((c) => c.nome)).toEqual(["OpenRouter"]);
    });

    it("editar troca nome, endpoint e chave; a auditoria registra o operador e o antes/depois, nunca a chave", async () => {
      const store = obterStore();
      const m = await semear(store);
      const chave = chaveFake("AIza");
      const criado = await store.createConexaoIa(
        m.maxima.id,
        { provider: "google", nome: "Gemini", apiKey: chave },
        { nome: "Ana (Nível 4)", usuarioId: m.diretorMaxima.id },
      );
      const editado = await store.updateConexaoIa(
        m.maxima.id,
        criado.id,
        { nome: "Gemini Auditor", baseUrl: "https://gateway.example.com/v1beta" },
        { nome: "Ana (Nível 4)", usuarioId: m.diretorMaxima.id },
      );
      expect(editado).toMatchObject({ id: criado.id, nome: "Gemini Auditor", baseUrl: "https://gateway.example.com/v1beta", keyHint: criado.keyHint });
      const novaChave = chaveFake("AIza");
      const rotacionado = await store.updateConexaoIa(m.maxima.id, criado.id, { apiKey: novaChave, baseUrl: null });
      expect(rotacionado.keyHint).toBe(`AIza${novaChave.slice(4, 6)}…${novaChave.slice(-4)}`);
      expect((await store.getConexaoIaSecret(m.maxima.id, criado.id))?.apiKey).toBe(novaChave);

      const logs = await store.listAuditLogs(m.maxima.id, { limit: 50 });
      const conexaoLogs = logs.filter((l) => l.eventType.startsWith("conexao_ia."));
      expect(conexaoLogs.map((l) => l.eventType).sort()).toEqual(["conexao_ia.atualizada", "conexao_ia.atualizada", "conexao_ia.criada"]);
      const textoLogs = JSON.stringify(logs);
      expect(textoLogs).not.toContain(chave);
      expect(textoLogs).not.toContain(novaChave);
      expect(textoLogs).not.toContain("v1:");
      const criada = conexaoLogs.find((l) => l.eventType === "conexao_ia.criada")!;
      expect(criada.userId).toBe(m.diretorMaxima.id);
      expect(criada.payload).toMatchObject({ provider: "google", ator: "Ana (Nível 4)" });
      const mudancas = conexaoLogs.filter((l) => l.eventType === "conexao_ia.atualizada").map((l) => l.payload.mudancas);
      expect(mudancas).toEqual(
        expect.arrayContaining([
          {
            nome: { antes: "Gemini", depois: "Gemini Auditor" },
            baseUrl: { antes: null, depois: "https://gateway.example.com/v1beta" },
          },
          { baseUrl: { antes: "https://gateway.example.com/v1beta", depois: null }, chave: "trocada" },
        ]),
      );
    });

    it("teste grava status, mensagem e a lista de modelos (ordenada, sem repetição)", async () => {
      const store = obterStore();
      const m = await semear(store);
      const conexao = await store.createConexaoIa(m.maxima.id, { provider: "openai", nome: "OpenAI", apiKey: chaveFake("sk-") });
      await expectGovErr(store.registrarTesteConexaoIa(m.maxima.id, randomUUID(), { status: "ok", mensagem: "ok" }), "NAO_ENCONTRADO");
      await expectGovErr(store.registrarTesteConexaoIa(m.maxima.id, conexao.id, { status: "talvez" as never, mensagem: "x" }), "ENTRADA_INVALIDA");
      const testado = await store.registrarTesteConexaoIa(m.maxima.id, conexao.id, {
        status: "ok",
        mensagem: "3 modelos disponíveis",
        modelos: ["gpt-5.2", "gpt-4o-mini", "gpt-5.2", "  ", "whisper-1"],
        em: new Date("2026-12-19T10:00:00Z"),
      });
      expect(testado).toMatchObject({
        ultimoTesteEm: "2026-12-19T10:00:00.000Z",
        ultimoTesteStatus: "ok",
        ultimoTesteMensagem: "3 modelos disponíveis",
        modelos: ["gpt-4o-mini", "gpt-5.2", "whisper-1"],
      });
      const falha = await store.registrarTesteConexaoIa(m.maxima.id, conexao.id, { status: "falha", mensagem: "401: chave recusada" });
      // Sem `modelos`, a lista anterior é mantida.
      expect(falha).toMatchObject({ ultimoTesteStatus: "falha", modelos: ["gpt-4o-mini", "gpt-5.2", "whisper-1"] });
      expect((await store.listAuditLogs(m.maxima.id, { eventType: "conexao_ia.testada" })).length).toBe(2);
    });

    it("isolamento entre Organizações: lista, segredo, edição e exclusão", async () => {
      const store = obterStore();
      const m = await semear(store);
      const chaveA = chaveFake();
      const a = await store.createConexaoIa(m.fazA.id, { provider: "anthropic", nome: "Anthropic", apiKey: chaveA });
      expect(await store.listProvedoresLlm(m.fazB.id)).toEqual([]);
      expect(await store.getConexaoIaSecret(m.fazB.id, a.id)).toBeNull();
      expect(await store.getProvedorLlmSecret(m.fazB.id, "anthropic")).toBeNull();
      await expectGovErr(store.updateConexaoIa(m.fazB.id, a.id, { ativo: false }), "NAO_ENCONTRADO");
      await expectGovErr(store.deleteConexaoIa(m.fazB.id, a.id), "NAO_ENCONTRADO");
      await expectGovErr(store.registrarTesteConexaoIa(m.fazB.id, a.id, { status: "ok", mensagem: "ok" }), "NAO_ENCONTRADO");
      // O mesmo nome pode existir em outra Organização.
      const b = await store.createConexaoIa(m.fazB.id, { provider: "anthropic", nome: "Anthropic", apiKey: chaveFake() });
      expect(b.id).not.toBe(a.id);
      expect((await store.getConexaoIaSecret(m.fazA.id, a.id))?.apiKey).toBe(chaveA);
      await expectGovErr(store.createConexaoIa(randomUUID(), { provider: "anthropic", nome: "X1", apiKey: chaveA }), "NAO_ENCONTRADO");
    });
  });

  describe(`${nome} — Funções de IA (migration 0010)`, () => {
    it("principal e reserva = conexão + modelo; a auditoria guarda o operador e o antes/depois", async () => {
      const store = obterStore();
      const m = await semear(store);
      const anthropic = await store.createConexaoIa(m.maxima.id, { provider: "anthropic", nome: "Anthropic", apiKey: chaveFake() });
      const openai = await store.createConexaoIa(m.maxima.id, { provider: "openai", nome: "OpenAI", apiKey: chaveFake("sk-") });
      expect(await store.listIaFuncoes(m.maxima.id)).toEqual([]);
      const ator = { nome: "Ana (Nível 4)", usuarioId: m.diretorMaxima.id };
      const salvo = await store.upsertIaFuncao(
        m.maxima.id,
        "executor",
        {
          principal: { conexaoId: anthropic.id, modelo: " claude-sonnet-5-5 " },
          reserva: { conexaoId: openai.id, modelo: "gpt-5.2" },
        },
        ator,
      );
      expect(salvo).toMatchObject({
        organizationId: m.maxima.id,
        funcao: "executor",
        principal: { conexaoId: anthropic.id, modelo: "claude-sonnet-5-5" },
        reserva: { conexaoId: openai.id, modelo: "gpt-5.2" },
        parametros: {},
        atualizadoPor: "Ana (Nível 4)",
      });
      const trocado = await store.upsertIaFuncao(m.maxima.id, "executor", {
        principal: { conexaoId: openai.id, modelo: "gpt-5.2" },
        reserva: null,
      });
      expect(trocado).toMatchObject({ principal: { conexaoId: openai.id, modelo: "gpt-5.2" }, reserva: null, atualizadoPor: null });
      await store.upsertIaFuncao(m.maxima.id, "transcricao", {
        principal: { conexaoId: openai.id, modelo: "whisper-1" },
        reserva: null,
        parametros: { idioma: "pt" },
      });
      expect((await store.listIaFuncoes(m.maxima.id)).map((f) => [f.funcao, f.parametros])).toEqual([
        ["executor", {}],
        ["transcricao", { idioma: "pt" }],
      ]);
      const logs = await store.listAuditLogs(m.maxima.id, { eventType: "ia_funcao.atualizada" });
      expect(logs).toHaveLength(3);
      const primeiro = logs.find((l) => (l.payload.antes as unknown) === null && l.payload.funcao === "executor")!;
      expect(primeiro.userId).toBe(m.diretorMaxima.id);
      expect(primeiro.payload).toMatchObject({
        ator: "Ana (Nível 4)",
        depois: { principal: { conexaoId: anthropic.id, modelo: "claude-sonnet-5-5" }, reserva: { conexaoId: openai.id, modelo: "gpt-5.2" } },
      });
    });

    it("recusa conexão inexistente, desativada ou de outra Organização, reserva sem principal e função desconhecida", async () => {
      const store = obterStore();
      const m = await semear(store);
      const ativa = await store.createConexaoIa(m.maxima.id, { provider: "anthropic", nome: "Anthropic", apiKey: chaveFake() });
      const desligada = await store.createConexaoIa(m.maxima.id, { provider: "google", nome: "Google", apiKey: chaveFake("AIza"), ativo: false });
      const deOutra = await store.createConexaoIa(m.fazA.id, { provider: "openai", nome: "OpenAI", apiKey: chaveFake("sk-") });
      const ref = (conexaoId: string, modelo = "modelo-x") => ({ conexaoId, modelo });
      await expectGovErr(store.upsertIaFuncao(m.maxima.id, "auditor", { principal: ref(randomUUID()), reserva: null }), "NAO_ENCONTRADO");
      await expectGovErr(store.upsertIaFuncao(m.maxima.id, "auditor", { principal: ref(deOutra.id), reserva: null }), "NAO_ENCONTRADO");
      await expectGovErr(store.upsertIaFuncao(m.maxima.id, "auditor", { principal: ref(desligada.id), reserva: null }), "ENTRADA_INVALIDA");
      await expectGovErr(store.upsertIaFuncao(m.maxima.id, "auditor", { principal: null, reserva: ref(ativa.id) }), "ENTRADA_INVALIDA");
      await expectGovErr(store.upsertIaFuncao(m.maxima.id, "auditor", { principal: ref(ativa.id), reserva: ref(ativa.id) }), "ENTRADA_INVALIDA");
      await expectGovErr(store.upsertIaFuncao(m.maxima.id, "auditor", { principal: ref(ativa.id, "  "), reserva: null }), "ENTRADA_INVALIDA");
      await expectGovErr(store.upsertIaFuncao(m.maxima.id, "magia" as never, { principal: ref(ativa.id), reserva: null }), "ENTRADA_INVALIDA");
      await expectGovErr(
        store.upsertIaFuncao(m.maxima.id, "auditor", { principal: ref(ativa.id), reserva: null, parametros: [] as never }),
        "ENTRADA_INVALIDA",
      );
      expect(await store.listIaFuncoes(m.maxima.id)).toEqual([]);
    });

    it("conexão em uso por uma função não pode ser removida; liberada, sai e audita", async () => {
      const store = obterStore();
      const m = await semear(store);
      const groq = await store.createConexaoIa(m.maxima.id, { provider: "groq", nome: "Groq", apiKey: chaveFake("gsk_") });
      await store.upsertIaFuncao(m.maxima.id, "transcricao", { principal: { conexaoId: groq.id, modelo: "whisper-large-v3-turbo" }, reserva: null });
      await expect(store.deleteConexaoIa(m.maxima.id, groq.id)).rejects.toMatchObject({
        code: "CONFLITO",
        message: expect.stringContaining("Transcrição (principal)"),
      });
      // Desativar é permitido (a função cai para o reserva, com alerta no servidor).
      await expect(store.updateConexaoIa(m.maxima.id, groq.id, { ativo: false })).resolves.toMatchObject({ ativo: false });
      await store.upsertIaFuncao(m.maxima.id, "transcricao", { principal: null, reserva: null });
      await store.deleteConexaoIa(m.maxima.id, groq.id, { nome: "Ana" });
      expect(await store.listProvedoresLlm(m.maxima.id)).toEqual([]);
      await expectGovErr(store.deleteConexaoIa(m.maxima.id, groq.id), "NAO_ENCONTRADO");
      const [excluida] = await store.listAuditLogs(m.maxima.id, { eventType: "conexao_ia.excluida" });
      expect(excluida?.payload).toMatchObject({ nome: "Groq", ator: "Ana" });
    });
  });
}

// ===========================================================================
// Funções puras e garantias específicas do InMemory
// ===========================================================================
describe("mascararChaveApi — dica mascarada da chave", () => {
  it("revela no máximo 6 caracteres iniciais e 4 finais", () => {
    expect(mascararChaveApi("sk-ant-api03-" + "a".repeat(80) + "a1b2")).toBe("sk-ant…a1b2");
    expect(mascararChaveApi("AIzaSyD" + "x".repeat(28) + "9f3c")).toBe("AIzaSy…9f3c");
    for (let n = 8; n <= 200; n++) {
      const k = randomBytes(n).toString("base64url").slice(0, n);
      const hint = mascararChaveApi(k);
      expect(hint.length).toBeLessThanOrEqual(11);
      const [ini, fim] = hint.split("…") as [string, string];
      expect(ini.length).toBeLessThanOrEqual(6);
      expect(fim.length).toBeLessThanOrEqual(4);
      // Nunca mais que ~1/3 da chave somando as duas pontas.
      expect(ini.length + fim.length).toBeLessThanOrEqual(Math.ceil(n / 3));
      expect(k.startsWith(ini) && k.endsWith(fim)).toBe(true);
    }
  });

  it("chaves curtas revelam proporcionalmente menos", () => {
    expect(mascararChaveApi("abcdefgh")).toBe("a…h");
    expect(mascararChaveApi("abcdefghijkl")).toBe("ab…kl");
    expect(mascararChaveApi("  abcdefghijkl  ")).toBe("ab…kl");
  });
});

describe("InMemoryGovernanceStore — cofre das Conexões de IA", () => {
  it("guarda a chave apenas como envelope v1 vinculado a (Organização, tipo)", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const m = await semear(store);
    const chave = chaveFake();
    const conexao = await store.createConexaoIa(m.fazA.id, { provider: "anthropic", nome: "Anthropic", apiKey: chave });
    const envelope = store.peekEncryptedApiKey(m.fazA.id, conexao.id)!;
    expect(envelope.startsWith("v1:")).toBe(true);
    expect(envelope).not.toContain(chave);
    expect(decryptSecret(envelope, KEY_HEX, { aad: `llm:${m.fazA.id}:anthropic` })).toBe(chave);
    expect(() => decryptSecret(envelope, KEY_HEX, { aad: `llm:${m.fazB.id}:anthropic` })).toThrow();
    expect(() => decryptSecret(envelope, KEY_HEX, { aad: `llm:${m.fazA.id}:openai` })).toThrow();
    expect(store.peekEncryptedApiKey(m.fazB.id, conexao.id)).toBeNull();
  });

  it("chave-mestra trocada: o cofre lança em vez de devolver lixo (o servidor alerta)", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const m = await semear(store);
    const conexao = await store.createConexaoIa(m.maxima.id, { provider: "groq", nome: "Groq", apiKey: chaveFake("gsk_") });
    // Mesmo envelope lido com outra chave-mestra (simula CREDENTIALS_ENCRYPTION_KEY trocada).
    (store as unknown as { vaultKey: Buffer }).vaultKey = Buffer.from("a".repeat(64), "hex");
    await expect(store.getConexaoIaSecret(m.maxima.id, conexao.id)).rejects.toThrow();
    await expect(store.getProvedorLlmSecret(m.maxima.id, "groq")).rejects.toThrow();
  });

  it("listAllOrganizacoes devolve cópias (mutação externa não altera o store)", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const m = await semear(store);
    const [primeira] = await store.listAllOrganizacoes();
    primeira!.nome = "Adulterada";
    expect((await store.getOrganizacao(m.maxima.id))?.nome).toBe("Máxima Agronegócios");
  });
});

contratoProdutoCompleto("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

// ===========================================================================
// Verificação estrutural da migration 0003
// ===========================================================================
describe("migration 0003 — verificação estrutural", () => {
  const raw = readFileSync(MIGRATION_0003_URL, "utf8");
  const sql0003 = raw.replace(/--.*$/gm, "");
  const FUNCOES = [
    "app.current_organization_id()",
    "app.lookup_key(setting_name text)",
    "app.carteiras_exige_org_interna()",
    "app.audit_logs_bloqueia_mutacao()",
    "app.touch_atualizado_em()",
    "app.telas_vermelhas_bloqueia_reabertura()",
  ];

  it("não contém BEGIN/COMMIT, SECURITY DEFINER, USING (true) nem desliga RLS", () => {
    expect(raw).toMatch(/ADR-0008/);
    expect(sql0003).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
    expect(sql0003).not.toMatch(/SECURITY DEFINER/i);
    expect(sql0003).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    expect(sql0003).not.toMatch(/DISABLE ROW LEVEL SECURITY|NO FORCE ROW LEVEL SECURITY|BYPASSRLS/i);
    expect(sql0003).not.toMatch(/DROP TABLE|DROP POLICY|TRUNCATE/i);
  });

  it("recria as 6 funções do schema app com search_path vazio e referências qualificadas", () => {
    for (const f of FUNCOES) {
      const inicio = sql0003.indexOf(`CREATE OR REPLACE FUNCTION ${f}`);
      expect(inicio, f).toBeGreaterThanOrEqual(0);
      const cabecalho = sql0003.slice(inicio, sql0003.indexOf("AS $$", inicio));
      expect(cabecalho, f).toContain("SET search_path = ''");
    }
    expect(sql0003.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(FUNCOES.length);
    expect(sql0003).toMatch(/'app\.lookup_auth_user_id'/);
    expect(sql0003).toMatch(/pg_catalog\.current_setting\('app\.current_organization_id', true\)/);
    expect(sql0003).toMatch(/NEW\.atualizado_em := pg_catalog\.now\(\)/);
  });

  it("move vector para extensions de forma idempotente e tolera ausência da extensão", () => {
    expect(sql0003).toContain("CREATE SCHEMA IF NOT EXISTS extensions;");
    expect(sql0003).toMatch(/IF v_schema IS NULL OR v_schema = 'extensions' THEN\s+RETURN;/);
    expect(sql0003).toContain("ALTER EXTENSION vector SET SCHEMA extensions;");
  });

  it("provedores_llm: RLS ENABLE + FORCE, policy TO maxima_app por Organização e sem grants públicos", () => {
    expect(sql0003).toContain("ALTER TABLE public.provedores_llm ENABLE ROW LEVEL SECURITY;");
    expect(sql0003).toContain("ALTER TABLE public.provedores_llm FORCE ROW LEVEL SECURITY;");
    expect(sql0003).toMatch(
      /CREATE POLICY provedores_llm_tenant_isolation ON public\.provedores_llm\s+FOR ALL\s+TO maxima_app\s+USING \(organization_id = \(SELECT app\.current_organization_id\(\)\)\)\s+WITH CHECK \(organization_id = \(SELECT app\.current_organization_id\(\)\)\)/,
    );
    expect(sql0003).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON public.provedores_llm TO maxima_app;");
    expect(sql0003).toMatch(/REVOKE ALL ON public\.%I FROM %I', 'provedores_llm'/);
    expect(sql0003).toMatch(/encrypted_api_key\s+text NOT NULL/);
    expect(sql0003).toMatch(/CHECK \(encrypted_api_key LIKE 'v1:%'\)/);
  });

  it("organizacoes_admin_list é somente SELECT e condicionada ao GUC de transação", () => {
    expect(sql0003).toMatch(
      /CREATE POLICY organizacoes_admin_list ON public\.organizacoes\s+FOR SELECT\s+TO maxima_app\s+USING \(pg_catalog\.current_setting\('app\.admin_list_orgs', true\) = 'on'\);/,
    );
    expect(sql0003).toMatch(/CREATE POLICY usuarios_auth_lookup ON public\.usuarios\s+FOR SELECT\s+TO maxima_app/);
    expect([...sql0003.matchAll(/CREATE POLICY \w+ ON public\.(\w+)\s+FOR (\w+)/g)].map((x) => `${x[1]}:${x[2]}`).sort()).toEqual(
      ["organizacoes:SELECT", "provedores_llm:ALL", "usuarios:SELECT"],
    );
  });
});

// ===========================================================================
// Integração opcional com Postgres real (GOVERNANCE_DB_TEST_URL) — banco DESCARTÁVEL.
// ===========================================================================
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

describe.skipIf(!PG_URL)("PostgresGovernanceStore — produto completo (Postgres real)", () => {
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

  it("0003 aplicada: search_path fixo nas 6 funções, auth_user_id, RLS ENABLE + FORCE em provedores_llm", async () => {
    const fn = await pool.query<{ proname: string; proconfig: string[] | null }>(
      `select proname, proconfig from pg_proc where pronamespace = 'app'::regnamespace
         and proname in ('current_organization_id', 'lookup_key', 'carteiras_exige_org_interna',
                         'audit_logs_bloqueia_mutacao', 'touch_atualizado_em', 'telas_vermelhas_bloqueia_reabertura')`,
    );
    expect(fn.rows).toHaveLength(6);
    for (const r of fn.rows) expect(r.proconfig, r.proname).toContain('search_path=""');

    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "select relrowsecurity, relforcerowsecurity from pg_class where oid = 'public.provedores_llm'::regclass",
    );
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const col = await pool.query(
      "select data_type from information_schema.columns where table_schema = 'public' and table_name = 'usuarios' and column_name = 'auth_user_id'",
    );
    expect(col.rows[0]?.data_type).toBe("uuid");
    const vec = await pool.query<{ nspname: string }>(
      "select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'vector'",
    );
    if (vec.rows[0]) expect(vec.rows[0].nspname).toBe("extensions");
    const migs = await pool.query<{ name: string }>("select name from app.governance_migrations order by name");
    expect(migs.rows.map((r) => r.name)).toContain("0003_product_complete_supabase.sql");
  });

  it("runner é idempotente: reaplicar não altera nada (0001..0003 já aplicadas)", async () => {
    const client = await pool.connect();
    try {
      const r = await runMigrations(client);
      expect(r.applied).toEqual([]);
      expect(r.skipped).toEqual(
        expect.arrayContaining([
          "0001_initial_governance_rls.sql",
          "0002_agent_studio_crud.sql",
          "0003_product_complete_supabase.sql",
        ]),
      );
    } finally {
      client.release();
    }
  });

  it("RLS: um tenant não lê nem escreve provedores_llm de outro tenant", async () => {
    const m = await semear(store);
    const chave = chaveFake();
    await store.createConexaoIa(m.fazA.id, { provider: "anthropic", nome: "Anthropic", apiKey: chave });
    await comoRuntime(async (c) => {
      const semCtx = await c.query("select count(*)::int as n from public.provedores_llm");
      expect(semCtx.rows[0].n).toBe(0);
      await c.query("select set_config('app.current_organization_id', $1, true)", [m.fazB.id]);
      const ctxB = await c.query("select count(*)::int as n from public.provedores_llm where organization_id = $1", [m.fazA.id]);
      expect(ctxB.rows[0].n).toBe(0);
      const upd = await c.query("update public.provedores_llm set ativo = false where organization_id = $1", [m.fazA.id]);
      expect(upd.rowCount).toBe(0);
      const del = await c.query("delete from public.provedores_llm where organization_id = $1", [m.fazA.id]);
      expect(del.rowCount).toBe(0);
      await c.query("savepoint s1");
      await expect(
        c.query(
          "insert into public.provedores_llm (organization_id, provider, nome, encrypted_api_key) values ($1, 'openai', 'Invasor', 'v1:a:b:c')",
          [m.fazA.id],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      await c.query("rollback to savepoint s1");
      // O próprio tenant enxerga apenas o envelope cifrado, nunca a chave.
      await c.query("select set_config('app.current_organization_id', $1, true)", [m.fazA.id]);
      const proprio = await c.query<{ encrypted_api_key: string; key_hint: string }>(
        "select encrypted_api_key, key_hint from public.provedores_llm",
      );
      expect(proprio.rows).toHaveLength(1);
      expect(proprio.rows[0]!.encrypted_api_key.startsWith("v1:")).toBe(true);
      expect(proprio.rows[0]!.encrypted_api_key).not.toContain(chave);
      expect(proprio.rows[0]!.key_hint.length).toBeLessThanOrEqual(11);
    });
    expect((await store.getProvedorLlmSecret(m.fazA.id, "anthropic"))?.apiKey).toBe(chave);
  });

  it("0010: Funções de IA com RLS FORCE, FK composta para a conexão e cascata na exclusão da Organização", async () => {
    const m = await semear(store);
    const rls = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "select relrowsecurity, relforcerowsecurity from pg_class where oid = 'public.ia_funcoes'::regclass",
    );
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const conexao = await store.createConexaoIa(m.fazA.id, { provider: "groq", nome: "Groq", apiKey: chaveFake("gsk_") });
    await store.upsertIaFuncao(m.fazA.id, "transcricao", { principal: { conexaoId: conexao.id, modelo: "whisper-large-v3-turbo" }, reserva: null });
    await comoRuntime(async (c) => {
      await c.query("select set_config('app.current_organization_id', $1, true)", [m.fazB.id]);
      expect((await c.query("select count(*)::int as n from public.ia_funcoes")).rows[0].n).toBe(0);
      await c.query("savepoint s1");
      // Conexão de outra Organização não pode ser referenciada (FK composta + RLS).
      await expect(
        c.query(
          "insert into public.ia_funcoes (organization_id, funcao, principal_conexao_id, principal_modelo) values ($1, 'executor', $2, 'x')",
          [m.fazB.id, conexao.id],
        ),
      ).rejects.toMatchObject({ code: "23503" });
      await c.query("rollback to savepoint s1");
      await c.query("select set_config('app.current_organization_id', $1, true)", [m.fazA.id]);
      // A FK também barra apagar direto no banco uma conexão em uso.
      await expect(c.query("delete from public.provedores_llm where id = $1", [conexao.id])).rejects.toMatchObject({ code: "23503" });
    });
    const removida = await store.deleteOrganizacao(m.fazA.id);
    expect(removida.organizationId).toBe(m.fazA.id);
  });

  it("RLS: admin_list_orgs libera só SELECT em organizacoes; demais tabelas seguem isoladas", async () => {
    const m = await semear(store);
    await store.createConexaoIa(m.fazA.id, { provider: "openai", nome: "OpenAI", apiKey: chaveFake("sk-") });
    await comoRuntime(async (c) => {
      const antes = await c.query("select count(*)::int as n from public.organizacoes");
      expect(antes.rows[0].n).toBe(0);
      await c.query("select set_config('app.admin_list_orgs', 'on', true)");
      const orgs = await c.query<{ id: string }>("select id from public.organizacoes");
      expect(orgs.rows.map((r) => r.id)).toEqual(expect.arrayContaining([m.maxima.id, m.fazA.id, m.fazB.id]));
      for (const t of ["usuarios", "papeis", "carteiras", "concessoes_ferramenta", "provedores_llm", "ia_funcoes", "audit_logs"]) {
        const r = await c.query(`select count(*)::int as n from public.${t}`);
        expect(r.rows[0].n, t).toBe(0);
      }
      const upd = await c.query("update public.organizacoes set nome = 'Sequestrada' where id = $1", [m.fazB.id]);
      expect(upd.rowCount).toBe(0);
      // Qualquer valor diferente de 'on' não libera.
      await c.query("select set_config('app.admin_list_orgs', 'true', true)");
      expect((await c.query("select count(*)::int as n from public.organizacoes")).rows[0].n).toBe(0);
    });
    expect((await store.getOrganizacao(m.fazB.id))?.nome).toBe("Grupo Pecuário B");
  });

  it("RLS: lookup por auth_user_id é exato e valor inválido no GUC não gera erro", async () => {
    const m = await semear(store);
    const authId = randomUUID();
    await store.updateUsuario(m.fazA.id, m.diretorA.id, { authUserId: authId });
    await comoRuntime(async (c) => {
      await c.query("select set_config('app.lookup_auth_user_id', $1, true)", [authId]);
      const r = await c.query<{ id: string }>("select id from public.usuarios");
      expect(r.rows.map((x) => x.id)).toEqual([m.diretorA.id]);
      await c.query("select set_config('app.lookup_auth_user_id', 'nao-e-uuid', true)");
      expect((await c.query("select count(*)::int as n from public.usuarios")).rows[0].n).toBe(0);
      await c.query("select set_config('app.lookup_auth_user_id', '', true)");
      expect((await c.query("select count(*)::int as n from public.usuarios")).rows[0].n).toBe(0);
    });
  });

  contratoProdutoCompleto("PostgresGovernanceStore", () => store);
});
