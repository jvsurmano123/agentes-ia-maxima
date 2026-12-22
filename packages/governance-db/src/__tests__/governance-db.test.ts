import { createHash, randomBytes, randomInt } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { getTableConfig } from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RequestContextDataSchema, type AgentDefinition, type SkillPopFrontmatter } from "@maxima/shared-types";
import {
  GOVERNANCE_TABLE_NAMES,
  TENANT_TABLE_NAMES,
  governanceSchema,
} from "../schema.js";
import { decryptSecret, encryptSecret, loadVaultKeyFromEnv, parseVaultKey, VaultError } from "../vault.js";
import { GovernanceError, secretAad } from "../rules.js";
import { InMemoryGovernanceStore, PostgresGovernanceStore, type GovernanceStore } from "../repository.js";
import { runMigrations } from "../migrate.js";
import type { OrganizacaoRecord, UnidadeRecord, UsuarioRecord, GrupoWhatsappRecord } from "../types.js";

const KEY_HEX = "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0";
const OTHER_KEY_HEX = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const MIGRATION_URL = new URL("../../drizzle/0001_initial_governance_rls.sql", import.meta.url);
const MIGRATION_0002_URL = new URL("../../drizzle/0002_agent_studio_crud.sql", import.meta.url);
const MIGRATION_0003_URL = new URL("../../drizzle/0003_product_complete_supabase.sql", import.meta.url);
const MIGRATION_0006_URL = new URL("../../drizzle/0006_playground_conversas.sql", import.meta.url);
const MIGRATION_0007_URL = new URL("../../drizzle/0007_whatsapp_layer.sql", import.meta.url);
const MIGRATION_0008_URL = new URL("../../drizzle/0008_equipes_modelo_fazenda.sql", import.meta.url);
const MIGRATION_0009_URL = new URL("../../drizzle/0009_whatsapp_conversas.sql", import.meta.url);
const MIGRATION_0010_URL = new URL("../../drizzle/0010_central_de_ia.sql", import.meta.url);
const MIGRATION_0011_URL = new URL("../../drizzle/0011_numero_maxima_grupos.sql", import.meta.url);
const MIGRATION_0012_URL = new URL("../../drizzle/0012_rotinas_modo_envio.sql", import.meta.url);
const MIGRATION_0013_URL = new URL("../../drizzle/0013_execucoes_rotina.sql", import.meta.url);

async function expectGovErr(p: Promise<unknown>, code: GovernanceError["code"]): Promise<void> {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof GovernanceError && e.code === code);
}

// ===========================================================================
// 1. Cofre (AES-256-GCM)
// ===========================================================================
describe("vault — AES-256-GCM", () => {
  it("faz roundtrip de credenciais (inclusive unicode) e usa IV aleatório", () => {
    const segredo = "sk-live-çãõ-🔐-" + "x".repeat(500);
    const a = encryptSecret(segredo, KEY_HEX);
    const b = encryptSecret(segredo, KEY_HEX);
    expect(a).not.toBe(b);
    expect(a.startsWith("v1:")).toBe(true);
    expect(a).not.toContain("sk-live");
    expect(Buffer.from(a.split(":")[1]!, "base64url")).toHaveLength(12);
    expect(Buffer.from(a.split(":")[2]!, "base64url")).toHaveLength(16);
    expect(decryptSecret(a, KEY_HEX)).toBe(segredo);
    expect(decryptSecret(b, Buffer.from(KEY_HEX, "hex"))).toBe(segredo);
  });

  it("rejeita ciphertext, auth tag e IV adulterados", () => {
    const env = encryptSecret("token-pluggy-123", KEY_HEX);
    const [v, iv, tag, ct] = env.split(":") as [string, string, string, string];
    const flip = (b64: string) => {
      const buf = Buffer.from(b64, "base64url");
      buf[0] = buf[0]! ^ 0x01;
      return buf.toString("base64url");
    };
    for (const adulterado of [
      [v, iv, tag, flip(ct)].join(":"),
      [v, iv, flip(tag), ct].join(":"),
      [v, flip(iv), tag, ct].join(":"),
    ]) {
      expect(() => decryptSecret(adulterado, KEY_HEX)).toThrowError(
        expect.objectContaining({ code: "FALHA_AUTENTICACAO" }),
      );
    }
  });

  it("rejeita chave errada e AAD divergente (segredo vinculado à Organização)", () => {
    const env = encryptSecret("segredo", KEY_HEX, { aad: "org-a" });
    expect(() => decryptSecret(env, OTHER_KEY_HEX, { aad: "org-a" })).toThrowError(
      expect.objectContaining({ code: "FALHA_AUTENTICACAO" }),
    );
    expect(() => decryptSecret(env, KEY_HEX, { aad: "org-b" })).toThrowError(
      expect.objectContaining({ code: "FALHA_AUTENTICACAO" }),
    );
    expect(() => decryptSecret(env, KEY_HEX)).toThrowError(VaultError);
    expect(decryptSecret(env, KEY_HEX, { aad: "org-a" })).toBe("segredo");
  });

  it("valida estritamente a chave de 32 bytes", () => {
    expect(parseVaultKey(KEY_HEX)).toHaveLength(32);
    expect(parseVaultKey(randomBytes(32))).toHaveLength(32);
    for (const invalida of [
      KEY_HEX.slice(0, 62), // 31 bytes
      KEY_HEX + "00", // 33 bytes
      "z".repeat(64), // não-hex
      "",
      randomBytes(16),
      randomBytes(31),
      randomBytes(33),
      Buffer.alloc(32), // trivial
    ]) {
      expect(() => parseVaultKey(invalida as string | Buffer)).toThrowError(
        expect.objectContaining({ code: "CHAVE_INVALIDA" }),
      );
    }
    expect(() => encryptSecret("x", "curta")).toThrowError(expect.objectContaining({ code: "CHAVE_INVALIDA" }));
    expect(loadVaultKeyFromEnv({ CREDENTIALS_ENCRYPTION_KEY: KEY_HEX })).toHaveLength(32);
    expect(() => loadVaultKeyFromEnv({})).toThrowError(expect.objectContaining({ code: "CHAVE_INVALIDA" }));
  });

  it("rejeita envelopes malformados ou de versão desconhecida", () => {
    const env = encryptSecret("abc", KEY_HEX);
    expect(() => decryptSecret("texto-puro", KEY_HEX)).toThrowError(
      expect.objectContaining({ code: "ENVELOPE_INVALIDO" }),
    );
    expect(() => decryptSecret(env.replace(/^v1:/, "v9:"), KEY_HEX)).toThrowError(
      expect.objectContaining({ code: "VERSAO_NAO_SUPORTADA" }),
    );
    expect(() => decryptSecret("v1:AAAA:BBBB:CCCC", KEY_HEX)).toThrowError(
      expect.objectContaining({ code: "ENVELOPE_INVALIDO" }),
    );
  });
});

// ===========================================================================
// Fixture compartilhada: Máxima (interna) + Fazenda A + Fazenda B
// ===========================================================================
const telefone = () => `55${randomInt(11, 99)}9${String(randomInt(0, 99_999_999)).padStart(8, "0")}`;
const sufixo = () => randomBytes(4).toString("hex");

interface Mundo {
  maxima: OrganizacaoRecord;
  fazA: OrganizacaoRecord;
  fazB: OrganizacaoRecord;
  unidadeA: UnidadeRecord;
  unidadeB: UnidadeRecord;
  diretorA: UsuarioRecord;
  diretorA2: UsuarioRecord;
  gestorA: UsuarioRecord;
  diretorB: UsuarioRecord;
  consultor: UsuarioRecord;
  diretorMaxima: UsuarioRecord;
  grupoA: GrupoWhatsappRecord;
  grupoB: GrupoWhatsappRecord;
}

async function semear(store: GovernanceStore): Promise<Mundo> {
  const s = sufixo();
  const maxima = await store.createOrganizacao({ slug: `maxima-${s}`, nome: "Máxima Agronegócios", tipo: "interna" });
  const fazA = await store.createOrganizacao({ slug: `fazenda-a-${s}`, nome: "Grupo Pecuário A", tipo: "cliente" });
  const fazB = await store.createOrganizacao({ slug: `fazenda-b-${s}`, nome: "Grupo Pecuário B", tipo: "cliente" });

  const unidadeA = await store.createUnidade(fazA.id, { nome: "Fazenda Santa Fé", tipo: "fazenda" });
  const unidadeB = await store.createUnidade(fazB.id, { nome: "Fazenda Boa Vista", tipo: "fazenda" });

  const diretorA = await store.createUsuario(fazA.id, { nome: "Diretor A", telefoneWhatsapp: telefone() });
  const diretorA2 = await store.createUsuario(fazA.id, { nome: "Sócio A", telefoneWhatsapp: telefone() });
  const gestorA = await store.createUsuario(fazA.id, { nome: "Gestor Estoque A", telefoneWhatsapp: telefone() });
  const diretorB = await store.createUsuario(fazB.id, { nome: "Diretor B", telefoneWhatsapp: telefone() });
  const consultor = await store.createUsuario(maxima.id, { nome: "Consultor Máxima", telefoneWhatsapp: telefone() });
  const diretorMaxima = await store.createUsuario(maxima.id, { nome: "Diretor Fábrica", telefoneWhatsapp: telefone() });

  const masterA = await store.createPapel(fazA.id, { nome: "Diretor", nivelPermissao: 4 });
  const gestaoA = await store.createPapel(fazA.id, {
    nome: "Gestor de Estoque",
    nivelPermissao: 2,
    unidadeIds: [unidadeA.id],
  });
  const masterB = await store.createPapel(fazB.id, { nome: "Diretor", nivelPermissao: 4 });
  const consultoria = await store.createPapel(maxima.id, { nome: "Consultor", nivelPermissao: 2 });
  const masterMaxima = await store.createPapel(maxima.id, { nome: "Diretor Comercial", nivelPermissao: 4 });

  await store.atribuirPapel(fazA.id, diretorA.id, masterA.id);
  await store.atribuirPapel(fazA.id, diretorA2.id, masterA.id);
  await store.atribuirPapel(fazA.id, gestorA.id, gestaoA.id);
  await store.atribuirPapel(fazB.id, diretorB.id, masterB.id);
  await store.atribuirPapel(maxima.id, consultor.id, consultoria.id);
  await store.atribuirPapel(maxima.id, diretorMaxima.id, masterMaxima.id);

  await store.createCarteira(maxima.id, { usuarioId: consultor.id, targetOrganizationId: fazA.id, nivelPermissao: 3 });
  await store.createCarteira(maxima.id, {
    usuarioId: diretorMaxima.id,
    targetOrganizationId: fazA.id,
    nivelPermissao: 4,
  });

  await store.registrarSessaoWaha(maxima.id, { sessionName: `maxima-farm-${s}`, riskProfile: "farm" });
  const grupoA = await store.registrarGrupoWhatsapp(fazA.id, {
    todasAreas: true,
    wahaGroupId: `1203630${randomInt(1e9)}-${s}@g.us`,
    nome: "Confinamento Santa Fé",
    sessionId: `maxima-farm-${s}`,
    unidadeId: unidadeA.id,
  });
  const grupoB = await store.registrarGrupoWhatsapp(fazB.id, {
    todasAreas: true,
    wahaGroupId: `1203631${randomInt(1e9)}-${s}@g.us`,
    nome: "Gestão Boa Vista",
    sessionId: `maxima-farm-${s}`,
    unidadeId: unidadeB.id,
  });

  return {
    maxima,
    fazA,
    fazB,
    unidadeA,
    unidadeB,
    diretorA,
    diretorA2,
    gestorA,
    diretorB,
    consultor,
    diretorMaxima,
    grupoA,
    grupoB,
  };
}

function definicaoAgente(id: string): AgentDefinition {
  return {
    id,
    nome: "Agente de Rastreio de Brinco",
    tier: 2,
    front: "cliente",
    parentDirectorId: "dir-negocios-pecuaria",
    subordinateIds: [],
    descricao: "Subagente gerado pelo arquiteto-agentes em sandbox.",
    minNivelPermissao: 1,
    defaultModel: "anthropic/claude-sonnet-4-6",
    deterministicToolIds: [],
    requiredExternalCapabilities: ["rastreabilidade.leitura"],
    skillIds: [],
    requiresCrossModelAudit: false,
    hasIrreversibleActions: false,
    status: "ativo", // o store deve forçar sandbox
  };
}

function frontmatterSkill(name: string, agentId: string): SkillPopFrontmatter {
  return {
    name,
    description: "POP de conferência de brincos gerado em sandbox.",
    agentId,
    directorId: "dir-negocios-pecuaria",
    front: "cliente",
    minNivelPermissao: 1,
    triggers: ["conferir brinco"],
    requiredDeterministicTools: [],
    requiredExternalCapabilities: [],
    requiresCrossModelAudit: false,
    requiresHitl: false,
    irreversibleAction: null,
    version: "1.0.0",
  };
}

// ===========================================================================
// 2..4. Contrato do GovernanceStore (mesma suíte para InMemory e Postgres)
// ===========================================================================
function contratoGovernanceStore(nome: string, obterStore: () => GovernanceStore) {
  describe(`${nome} — isolamento multi-tenant`, () => {
    let store: GovernanceStore;
    let m: Mundo;
    beforeEach(async () => {
      store = obterStore();
      m = await semear(store);
    });

    it("Org A nunca enxerga usuários, unidades ou grupos da Org B", async () => {
      const usuariosA = await store.listUsuarios(m.fazA.id);
      expect(usuariosA.map((u) => u.id).sort()).toEqual([m.diretorA.id, m.diretorA2.id, m.gestorA.id].sort());
      expect(usuariosA.every((u) => u.organizationId === m.fazA.id)).toBe(true);
      expect(await store.getUsuario(m.fazA.id, m.diretorB.id)).toBeNull();
      expect((await store.listUnidades(m.fazA.id)).map((u) => u.id)).toEqual([m.unidadeA.id]);
      expect((await store.listGruposWhatsapp(m.fazA.id)).map((g) => g.id)).toEqual([m.grupoA.id]);
    });

    it("Org A nunca enxerga concessões de ferramenta (nem segredos) da Org B", async () => {
      const gA = await store.createConcessao(m.fazA.id, {
        toolKey: "maxsync",
        nome: "MaxSync Fazenda A",
        tipo: "mcp_http",
        modo: "leitura",
        endpointUrl: "https://mcp.maxsync.example/a",
        capabilities: ["estoque.leitura"],
        secret: "token-A",
      });
      const gB = await store.createConcessao(m.fazB.id, {
        toolKey: "maxsync",
        nome: "MaxSync Fazenda B",
        tipo: "mcp_http",
        modo: "leitura",
        secret: "token-B",
      });
      const listaA = await store.listConcessoes(m.fazA.id);
      expect(listaA.map((g) => g.id)).toEqual([gA.id]);
      expect(listaA[0]).not.toHaveProperty("encryptedSecret");
      expect(listaA[0]!.hasSecret).toBe(true);
      expect(await store.getConcessaoSecret(m.fazA.id, gA.id)).toBe("token-A");
      expect(await store.getConcessaoSecret(m.fazB.id, gB.id)).toBe("token-B");
      await expectGovErr(store.getConcessaoSecret(m.fazA.id, gB.id), "NAO_ENCONTRADO");
      await expectGovErr(store.rotacionarSegredoConcessao(m.fazA.id, gB.id, "invasao"), "NAO_ENCONTRADO");
      expect(await store.getConcessaoSecret(m.fazB.id, gB.id)).toBe("token-B");
    });

    it("filtra concessões por agente e Nível de Permissão", async () => {
      await store.createConcessao(m.fazA.id, { toolKey: "erp-ob", nome: "ERP OB", tipo: "rest_api", modo: "leitura" });
      await store.createConcessao(m.fazA.id, {
        toolKey: "pluggy",
        nome: "Pluggy",
        tipo: "open_finance_pluggy",
        modo: "escrita_hitl",
        agentId: "fazenda-controladoria-matricial",
        minNivelPermissao: 3,
      });
      await store.createConcessao(m.fazA.id, {
        toolKey: "farmtell",
        nome: "FarmTell",
        tipo: "mcp_http",
        modo: "leitura",
        agentId: "fazenda-confinamento",
      });
      const controladoria = await store.listConcessoes(m.fazA.id, {
        agentId: "fazenda-controladoria-matricial",
        nivelPermissao: 2,
      });
      expect(controladoria.map((c) => c.toolKey)).toEqual(["erp-ob"]);
      const controladoria3 = await store.listConcessoes(m.fazA.id, {
        agentId: "fazenda-controladoria-matricial",
        nivelPermissao: 3,
      });
      expect(controladoria3.map((c) => c.toolKey)).toEqual(["erp-ob", "pluggy"]);
      await expectGovErr(
        store.createConcessao(m.fazA.id, { toolKey: "erp-ob", nome: "Duplicada", tipo: "rest_api", modo: "leitura" }),
        "CONFLITO",
      );
    });

    it("Org A nunca enxerga Telas Vermelhas da Org B nem decide sobre elas", async () => {
      const telaB = await store.abrirTelaVermelha(m.fazB.id, {
        workflowRunId: "run-b-1",
        agentId: "fazenda-compras-cotacoes",
        motivo: "acao_irreversivel_hitl",
        acaoIrreversivel: "fechamento_compra",
        resumo: "Fechamento de compra de milho acima da alçada.",
      });
      expect(await store.listTelasVermelhas(m.fazA.id)).toEqual([]);
      expect(await store.getTelaVermelha(m.fazA.id, telaB.id)).toBeNull();
      await expectGovErr(
        store.decidirTelaVermelha(m.fazA.id, {
          telaId: telaB.id,
          aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id },
          decisao: "aprovada",
        }),
        "NAO_ENCONTRADO",
      );
      // Diretor A tentando decidir no contexto da Org B: sem vínculo => NAO_AUTORIZADO.
      await expectGovErr(
        store.decidirTelaVermelha(m.fazB.id, {
          telaId: telaB.id,
          aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id },
          decisao: "aprovada",
        }),
        "NAO_AUTORIZADO",
      );
      expect((await store.getTelaVermelha(m.fazB.id, telaB.id))!.status).toBe("aberta");
    });

    it("Org A nunca enxerga agentes/skills dinâmicos nem audit logs da Org B", async () => {
      await store.createAgenteDinamico(m.fazB.id, { definition: definicaoAgente("fazenda-rastreio-brinco") });
      await store.createSkillDinamica(m.fazB.id, {
        frontmatter: frontmatterSkill("conferencia-brinco", "fazenda-rastreio-brinco"),
        instructions: "Conferir brincos lidos no curral contra a planilha de manejo.",
      });
      await store.appendAuditLog(m.fazB.id, { correlationId: "corr-b", eventType: "mensagem.recebida" });
      expect(await store.listAgentesDinamicos(m.fazA.id)).toEqual([]);
      expect(await store.listSkillsDinamicas(m.fazA.id)).toEqual([]);
      expect(await store.listAuditLogs(m.fazA.id, { correlationId: "corr-b" })).toEqual([]);
      expect((await store.listAuditLogs(m.fazA.id)).every((l) => l.organizationId === m.fazA.id)).toBe(true);
      expect((await store.listAuditLogs(m.fazB.id, { correlationId: "corr-b" })).length).toBe(1);
    });

    it("impede referências cruzadas entre Organizações (papel de B atribuído em A)", async () => {
      const papelB = await store.createPapel(m.fazB.id, { nome: "Peão", nivelPermissao: 1 });
      await expectGovErr(store.atribuirPapel(m.fazA.id, m.diretorA.id, papelB.id), "NAO_ENCONTRADO");
      await expectGovErr(
        store.registrarGrupoWhatsapp(m.fazA.id, {
          todasAreas: true,
          wahaGroupId: `999${randomInt(1e9)}@g.us`,
          nome: "Grupo com unidade alheia",
          sessionId: "s1",
          unidadeId: m.unidadeB.id,
        }),
        "NAO_ENCONTRADO",
      );
      await expectGovErr(
        store.createCarteira(m.fazA.id, {
          usuarioId: m.diretorA.id,
          targetOrganizationId: m.fazB.id,
          nivelPermissao: 4,
        }),
        "ORGANIZACAO_NAO_INTERNA",
      );
    });

    it("mantém unicidade global de telefone, grupo WAHA e slug", async () => {
      await expectGovErr(
        store.createUsuario(m.fazB.id, { nome: "Clone", telefoneWhatsapp: m.diretorA.telefoneWhatsapp }),
        "CONFLITO",
      );
      await expectGovErr(
        store.registrarGrupoWhatsapp(m.fazB.id, { todasAreas: true, wahaGroupId: m.grupoA.wahaGroupId, nome: "Sequestro", sessionId: "x1" }),
        "CONFLITO",
      );
      await expectGovErr(store.createOrganizacao({ slug: m.fazA.slug, nome: "Outra", tipo: "cliente" }), "CONFLITO");
    });
  });

  describe(`${nome} — identidade e RequestContextData`, () => {
    let store: GovernanceStore;
    let m: Mundo;
    beforeEach(async () => {
      store = obterStore();
      m = await semear(store);
    });

    it("resolve 1:1 (DM) de usuário de Organização cliente", async () => {
      const r = await store.resolveRequestContext({
        correlationId: "corr-dm-1",
        channelType: "whatsapp_dm",
        senderPhone: `${m.gestorA.telefoneWhatsapp}@c.us`,
        activeAgentId: "fazenda-estoque-recebimento",
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(() => RequestContextDataSchema.parse(r.context)).not.toThrow();
      expect(r.context).toMatchObject({
        organizationId: m.fazA.id,
        organizationSlug: m.fazA.slug,
        organizationTipo: "cliente",
        targetOrganizationId: null,
        userId: m.gestorA.id,
        channelType: "whatsapp_dm",
        groupId: null,
        maxNivelPermissao: 2,
        unitScopes: [m.unidadeA.id],
        carteira: [],
        activeAgentId: "fazenda-estoque-recebimento",
      });
      expect(r.operatingOrganizationId).toBe(m.fazA.id);
      expect(r.context.papeis.map((p) => p.nome)).toEqual(["Gestor de Estoque"]);
    });

    it("resolve grupo de WhatsApp: Organização/Unidade fixadas pelo vínculo do grupo", async () => {
      const r = await store.resolveRequestContext({
        correlationId: "corr-g-1",
        channelType: "whatsapp_group",
        senderPhone: m.diretorA.telefoneWhatsapp,
        wahaGroupId: m.grupoA.wahaGroupId,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.context).toMatchObject({
        organizationId: m.fazA.id,
        targetOrganizationId: null,
        groupId: m.grupoA.wahaGroupId,
        unitId: m.unidadeA.id,
        maxNivelPermissao: 4,
      });
      expect(r.grupo?.id).toBe(m.grupoA.id);
    });

    it("em grupo, quem não pertence à Organização do grupo nem a tem na Carteira é atendido como não cadastrado (ADR-0015)", async () => {
      const r = await store.resolveRequestContext({
        correlationId: "corr-g-2",
        channelType: "whatsapp_group",
        senderPhone: m.diretorA.telefoneWhatsapp,
        senderName: "Diretor A no WhatsApp",
        wahaGroupId: m.grupoB.wahaGroupId,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.usuario).toBeNull();
      expect(r.operatingOrganizationId).toBe(m.fazB.id);
      expect(r.context).toMatchObject({
        organizationId: m.fazB.id,
        targetOrganizationId: null,
        naoCadastrado: true,
        userName: "Diretor A no WhatsApp",
        maxNivelPermissao: 0,
        papeis: [],
        carteira: [],
      });
      expect(r.context.userId).not.toBe(m.diretorA.id);
      // O id sintético é estável para a mesma pessoa na mesma Organização.
      const deNovo = await store.resolveRequestContext({
        correlationId: "corr-g-2b",
        channelType: "whatsapp_group",
        senderPhone: m.diretorA.telefoneWhatsapp,
        wahaGroupId: m.grupoB.wahaGroupId,
      });
      expect(deNovo.ok && deNovo.context.userId).toBe(r.context.userId);
      expect(deNovo.ok && deNovo.context.userName).toBe("Participante sem cadastro");

      // Consultor sem Carteira para a fazenda B e abaixo do Nível 4 também é não cadastrado ali.
      const consultorNoB = await store.resolveRequestContext({
        correlationId: "corr-g-3",
        channelType: "whatsapp_group",
        senderPhone: m.consultor.telefoneWhatsapp,
        wahaGroupId: m.grupoB.wahaGroupId,
      });
      expect(consultorNoB).toMatchObject({ ok: true, context: { naoCadastrado: true, organizationId: m.fazB.id } });
    });

    it("resolve Carteira cross-tenant da Máxima (consultor em grupo do cliente)", async () => {
      const r = await store.resolveRequestContext({
        correlationId: "corr-g-4",
        channelType: "whatsapp_group",
        senderPhone: m.consultor.telefoneWhatsapp,
        wahaGroupId: m.grupoA.wahaGroupId,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.context).toMatchObject({
        organizationId: m.maxima.id,
        organizationTipo: "interna",
        targetOrganizationId: m.fazA.id,
        maxNivelPermissao: 3,
        unitId: m.unidadeA.id,
        unitScopes: [],
      });
      expect(r.operatingOrganizationId).toBe(m.fazA.id);
    });

    it("resolve Carteira no 1:1 da Máxima (com e sem Organização alvo)", async () => {
      const semAlvo = await store.resolveRequestContext({
        correlationId: "corr-dm-2",
        channelType: "whatsapp_dm",
        senderPhone: m.consultor.telefoneWhatsapp,
      });
      expect(semAlvo.ok).toBe(true);
      if (!semAlvo.ok) return;
      expect(semAlvo.context.targetOrganizationId).toBeNull();
      expect(semAlvo.context.maxNivelPermissao).toBe(2);
      expect(semAlvo.context.carteira).toEqual([
        {
          targetOrganizationId: m.fazA.id,
          targetOrganizationSlug: m.fazA.slug,
          targetOrganizationNome: m.fazA.nome,
          nivelPermissao: 3,
        },
      ]);

      const comAlvo = await store.resolveRequestContext({
        correlationId: "corr-dm-3",
        channelType: "whatsapp_dm",
        senderPhone: m.consultor.telefoneWhatsapp,
        targetOrganizationId: m.fazA.id,
      });
      expect(comAlvo).toMatchObject({ ok: true, operatingOrganizationId: m.fazA.id });
      if (comAlvo.ok) expect(comAlvo.context.maxNivelPermissao).toBe(3);

      const foraDaCarteira = await store.resolveRequestContext({
        correlationId: "corr-dm-4",
        channelType: "whatsapp_dm",
        senderPhone: m.consultor.telefoneWhatsapp,
        targetOrganizationId: m.fazB.id,
      });
      expect(foraDaCarteira).toMatchObject({ ok: false, code: "CARTEIRA_NAO_AUTORIZADA" });

      const clienteTentandoAlvo = await store.resolveRequestContext({
        correlationId: "corr-dm-5",
        channelType: "whatsapp_dm",
        senderPhone: m.diretorA.telefoneWhatsapp,
        targetOrganizationId: m.fazB.id,
      });
      expect(clienteTentandoAlvo).toMatchObject({ ok: false, code: "CARTEIRA_NAO_AUTORIZADA" });
    });

    it("nega telefones/grupos desconhecidos e identifica admin_web por userRef", async () => {
      expect(
        await store.resolveRequestContext({
          correlationId: "c",
          channelType: "whatsapp_dm",
          senderPhone: "5599900000000",
        }),
      ).toMatchObject({ ok: false, code: "USUARIO_NAO_CADASTRADO" });
      expect(
        await store.resolveRequestContext({
          correlationId: "c",
          channelType: "whatsapp_group",
          senderPhone: m.diretorA.telefoneWhatsapp,
          wahaGroupId: "000000000@g.us",
        }),
      ).toMatchObject({ ok: false, code: "GRUPO_NAO_CADASTRADO" });
      expect(
        await store.resolveRequestContext({ correlationId: "c", channelType: "whatsapp_dm" }),
      ).toMatchObject({ ok: false, code: "IDENTIFICACAO_AUSENTE" });
      const admin = await store.resolveRequestContext({
        correlationId: "c",
        channelType: "admin_web",
        userRef: { organizationId: m.fazB.id, userId: m.diretorB.id },
      });
      expect(admin).toMatchObject({ ok: true, operatingOrganizationId: m.fazB.id });
      // userRef com Organização trocada não encontra o usuário (isolamento).
      expect(
        await store.resolveRequestContext({
          correlationId: "c",
          channelType: "admin_web",
          userRef: { organizationId: m.fazA.id, userId: m.diretorB.id },
        }),
      ).toMatchObject({ ok: false, code: "USUARIO_NAO_CADASTRADO" });
    });
  });

  describe(`${nome} — Telas Vermelhas e Aprovações Humanas`, () => {
    let store: GovernanceStore;
    let m: Mundo;
    beforeEach(async () => {
      store = obterStore();
      m = await semear(store);
    });

    const abrir = (s: GovernanceStore, orgId: string, extra: Partial<Parameters<GovernanceStore["abrirTelaVermelha"]>[1]> = {}) =>
      s.abrirTelaVermelha(orgId, {
        workflowRunId: `run-${sufixo()}`,
        agentId: "fazenda-compras-cotacoes",
        sopId: "pop-fechamento-compra",
        motivo: "acao_irreversivel_hitl",
        acaoIrreversivel: "fechamento_compra",
        resumo: "Fechamento de compra de 300 t de milho.",
        payloadExecutor: { fornecedor: "Cerealista X" },
        ...extra,
      });

    it("aprovação simples por Nível 4 conclui a Tela Vermelha e audita", async () => {
      const tela = await abrir(store, m.fazA.id);
      expect(tela).toMatchObject({ status: "aberta", requiredApprovers: 1, minNivelAprovador: 4, aprovacoes: [] });
      const decidida = await store.decidirTelaVermelha(m.fazA.id, {
        telaId: tela.id,
        aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id },
        decisao: "aprovada",
        justificativa: "Preço dentro do orçamento.",
      });
      expect(decidida.status).toBe("aprovada");
      expect(decidida.aprovacoes).toHaveLength(1);
      expect(decidida.aprovacoes[0]).toMatchObject({ userId: m.diretorA.id, decisao: "aprovada", nivelPermissaoEfetivo: 4 });
      const logs = await store.listAuditLogs(m.fazA.id, { correlationId: tela.workflowRunId });
      expect(logs.map((l) => l.eventType).sort()).toEqual(["tela_vermelha.aberta", "tela_vermelha.decisao"]);
      await expectGovErr(
        store.decidirTelaVermelha(m.fazA.id, {
          telaId: tela.id,
          aprovador: { userId: m.diretorA2.id, organizationId: m.fazA.id },
          decisao: "rejeitada",
        }),
        "TELA_VERMELHA_JA_DECIDIDA",
      );
    });

    it("dupla aprovação B2B exige Organizações distintas (Fazenda + Máxima via Carteira)", async () => {
      const tela = await abrir(store, m.fazA.id, {
        motivo: "dupla_aprovacao_b2b",
        acaoIrreversivel: "confirmacao_pedido_b2b",
        agentId: "ponte-reposicao-pedido",
        resumo: "Pedido de reposição de núcleo mineral para a Fábrica Máxima.",
      });
      expect(tela.requiredApprovers).toBe(2);

      const primeira = await store.decidirTelaVermelha(m.fazA.id, {
        telaId: tela.id,
        aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id },
        decisao: "aprovada",
      });
      expect(primeira.status).toBe("aberta");

      await expectGovErr(
        store.decidirTelaVermelha(m.fazA.id, {
          telaId: tela.id,
          aprovador: { userId: m.diretorA2.id, organizationId: m.fazA.id },
          decisao: "aprovada",
        }),
        "B2B_ORGANIZACAO_DUPLICADA",
      );
      await expectGovErr(
        store.decidirTelaVermelha(m.fazA.id, {
          telaId: tela.id,
          aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id },
          decisao: "aprovada",
        }),
        "APROVADOR_DUPLICADO",
      );

      const segunda = await store.decidirTelaVermelha(m.fazA.id, {
        telaId: tela.id,
        aprovador: { userId: m.diretorMaxima.id, organizationId: m.maxima.id },
        decisao: "aprovada",
      });
      expect(segunda.status).toBe("aprovada");
      expect(segunda.aprovacoes.map((a) => a.organizationId)).toEqual([m.fazA.id, m.maxima.id]);
    });

    it("rejeição encerra a Tela Vermelha imediatamente", async () => {
      const tela = await abrir(store, m.fazA.id, { requiredApprovers: 2 });
      const rejeitada = await store.decidirTelaVermelha(m.fazA.id, {
        telaId: tela.id,
        aprovador: { userId: m.diretorA.id, organizationId: m.fazA.id },
        decisao: "rejeitada",
        justificativa: "Fornecedor sem cadastro.",
      });
      expect(rejeitada.status).toBe("rejeitada");
      expect((await store.listTelasVermelhas(m.fazA.id, { status: "rejeitada" })).map((t) => t.id)).toEqual([tela.id]);
      expect(await store.listTelasVermelhas(m.fazA.id, { status: "aberta" })).toEqual([]);
    });

    it("rejeita aprovador com Nível de Permissão insuficiente (própria Org e via Carteira)", async () => {
      const tela = await abrir(store, m.fazA.id);
      await expectGovErr(
        store.decidirTelaVermelha(m.fazA.id, {
          telaId: tela.id,
          aprovador: { userId: m.gestorA.id, organizationId: m.fazA.id },
          decisao: "aprovada",
        }),
        "NIVEL_INSUFICIENTE",
      );
      // Consultor tem Carteira nível 3 < 4.
      await expectGovErr(
        store.decidirTelaVermelha(m.fazA.id, {
          telaId: tela.id,
          aprovador: { userId: m.consultor.id, organizationId: m.maxima.id },
          decisao: "aprovada",
        }),
        "NIVEL_INSUFICIENTE",
      );
      const atual = await store.getTelaVermelha(m.fazA.id, tela.id);
      expect(atual).toMatchObject({ status: "aberta", aprovacoes: [] });
    });

    it("ativação de agente/skill sandbox exige Aprovação Humana Nível 4", async () => {
      const agente = await store.createAgenteDinamico(m.fazA.id, {
        definition: definicaoAgente("fazenda-rastreio-brinco"),
        criadoPor: m.gestorA.id,
      });
      expect(agente.status).toBe("sandbox");
      expect(agente.definition.status).toBe("sandbox");
      await expectGovErr(
        store.createAgenteDinamico(m.fazA.id, { definition: definicaoAgente("orquestrador") }),
        "CONFLITO",
      );
      await expectGovErr(
        store.definirStatusAgenteDinamico(m.fazA.id, agente.agentId, "ativo", {
          userId: m.gestorA.id,
          organizationId: m.fazA.id,
        }),
        "NIVEL_INSUFICIENTE",
      );
      await expectGovErr(store.definirStatusAgenteDinamico(m.fazA.id, agente.agentId, "ativo"), "NAO_AUTORIZADO");
      const ativo = await store.definirStatusAgenteDinamico(m.fazA.id, agente.agentId, "ativo", {
        userId: m.diretorA.id,
        organizationId: m.fazA.id,
      });
      expect(ativo).toMatchObject({ status: "ativo", aprovadoPor: m.diretorA.id });

      const v1 = await store.createSkillDinamica(m.fazA.id, {
        frontmatter: frontmatterSkill("conferencia-brinco", agente.agentId),
        instructions: "Conferir brincos lidos no curral contra a planilha de manejo.",
      });
      const v2 = await store.createSkillDinamica(m.fazA.id, {
        frontmatter: frontmatterSkill("conferencia-brinco", agente.agentId),
        instructions: "Versão 2: conferir brincos e sinalizar divergência ao supervisor.",
      });
      expect([v1.versao, v2.versao]).toEqual([1, 2]);
      const aprovador = { userId: m.diretorMaxima.id, organizationId: m.maxima.id }; // Carteira nível 4
      await store.definirStatusSkillDinamica(m.fazA.id, v1.id, "ativo", aprovador);
      await store.definirStatusSkillDinamica(m.fazA.id, v2.id, "ativo", aprovador);
      const ativas = await store.listSkillsDinamicas(m.fazA.id, { status: "ativo" });
      expect(ativas.map((s) => s.versao)).toEqual([2]);
    });
  });

  describe(`${nome} — reivindicação atômica de agendamento (SAA-97)`, () => {
    it("chamadas simultâneas no mesmo minuto: uma só vence; o minuto seguinte libera; outra Organização não reivindica", async () => {
      const store = obterStore();
      const m = await semear(store);
      const ag = await store.createAgendamento(m.fazA.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
      await store.alterarModoEnvioAgendamento(m.fazA.id, ag.id, "real", null);
      const reivindicar = (orgId: string, iso: string) => store.reivindicarExecucaoAgendamento(orgId, ag.id, new Date(iso));
      const ultima = async () => (await store.listAgendamentos(m.fazA.id))[0]!.ultimaExecucaoEm;

      expect(await reivindicar(m.fazB.id, "2026-12-17T09:00:00Z")).toBe(false);
      expect(await ultima()).toBeNull();

      const simultaneas = Array.from({ length: 8 }, (_, i) => reivindicar(m.fazA.id, `2026-12-17T09:00:0${i}Z`));
      expect((await Promise.all(simultaneas)).filter(Boolean)).toHaveLength(1);
      expect(await reivindicar(m.fazA.id, "2026-12-17T09:00:59.999Z")).toBe(false);

      expect(await reivindicar(m.fazA.id, "2026-12-17T09:01:00Z")).toBe(true);
      // Instância atrasada não retoma um minuto anterior ao já reivindicado.
      expect(await reivindicar(m.fazA.id, "2026-12-17T09:00:30Z")).toBe(false);
      expect(await ultima()).toBe("2026-12-17T09:01:00.000Z");
    });
  });

  describe(`${nome} — última execução e pausa do agendamento (SAA-204)`, () => {
    const AS_09_00_30 = "2026-12-17T09:00:30.000Z";
    const AS_09_01_00 = "2026-12-17T09:01:00.000Z";
    const preparar = async (ativo = true) => {
      const store = obterStore();
      const { fazA, fazB } = await semear(store);
      const ag = await store.createAgendamento(fazA.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *", ativo });
      await store.alterarModoEnvioAgendamento(fazA.id, ag.id, "real", null);
      return {
        registrar: (iso: string, orgId = fazA.id, id = ag.id) => store.registrarExecucaoAgendamento(orgId, id, new Date(iso)),
        reivindicar: (iso: string) => store.reivindicarExecucaoAgendamento(fazA.id, ag.id, new Date(iso)),
        ultima: async () => (await store.listAgendamentos(fazA.id))[0]!.ultimaExecucaoEm,
        outraOrg: fazB.id,
      };
    };

    it("registrar grava o primeiro horário e os posteriores, nunca um anterior", async () => {
      const { registrar, ultima } = await preparar();
      await registrar(AS_09_00_30);
      expect(await ultima()).toBe(AS_09_00_30);
      await registrar(AS_09_01_00);
      expect(await ultima()).toBe(AS_09_01_00);
      await registrar(AS_09_00_30);
      expect(await ultima()).toBe(AS_09_01_00);
    });

    it("execução manual que termina depois do disparo automático não libera o minuto já reivindicado", async () => {
      const { registrar, reivindicar, ultima } = await preparar();
      expect(await reivindicar(AS_09_01_00)).toBe(true);
      await registrar(AS_09_00_30); // manual: começou às 09:00:30 e só gravou agora
      expect(await reivindicar("2026-12-17T09:01:40Z")).toBe(false);
      expect(await ultima()).toBe(AS_09_01_00);
    });

    it("registrar em agendamento inexistente ou de outra Organização devolve NAO_ENCONTRADO", async () => {
      const { registrar, ultima, outraOrg } = await preparar();
      await expectGovErr(registrar(AS_09_01_00, undefined, "6f1c1d3e-2b9a-4c1f-9d2e-0a1b2c3d4e5f"), "NAO_ENCONTRADO");
      await expectGovErr(registrar(AS_09_01_00, outraOrg), "NAO_ENCONTRADO");
      expect(await ultima()).toBeNull();
    });

    it("agendamento pausado não é reivindicado nem muda a última execução", async () => {
      const { reivindicar, ultima } = await preparar(false);
      expect(await reivindicar(AS_09_01_00)).toBe(false);
      expect(await ultima()).toBeNull();
    });
  });

  it(`${nome} — rotina nova nasce bloqueada, sem autor de mudança de modo (SAA-212)`, async () => {
    const store = obterStore();
    const { fazA } = await semear(store);
    const ag = await store.createAgendamento(fazA.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
    const esperado = { modoEnvio: "bloqueada", modoAlteradoEm: null, modoAlteradoPor: null };
    expect(ag).toMatchObject(esperado);
    expect((await store.listAgendamentos(fazA.id))[0]).toMatchObject(esperado);
  });

  it(`${nome} — mudar o modo de envio grava autor, horário e auditoria com antes e depois (SAA-226)`, async () => {
    const store = obterStore();
    const { fazA, fazB, diretorMaxima } = await semear(store);
    const ag = await store.createAgendamento(fazA.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
    const gravado = async () => (await store.listAgendamentos(fazA.id))[0]!;
    const eventos = () => store.listAuditLogs(fazA.id, { eventType: "agendamento.modo_alterado" });

    await expectGovErr(store.alterarModoEnvioAgendamento(fazB.id, ag.id, "real", diretorMaxima.id), "NAO_ENCONTRADO");
    await expectGovErr(store.alterarModoEnvioAgendamento(fazA.id, ag.id, "ligado" as "real", diretorMaxima.id), "ENTRADA_INVALIDA");
    expect(await gravado()).toMatchObject({ modoEnvio: "bloqueada", modoAlteradoEm: null, modoAlteradoPor: null });
    expect(await eventos()).toEqual([]);

    const salvo = await store.alterarModoEnvioAgendamento(fazA.id, ag.id, "simulacao", diretorMaxima.id);
    expect(salvo).toMatchObject({ modoEnvio: "simulacao", modoAlteradoPor: diretorMaxima.id, modoAlteradoEm: expect.any(String) });
    expect(await gravado()).toEqual(salvo);
    expect(await eventos()).toMatchObject([
      { userId: diretorMaxima.id, payload: { agendamentoId: ag.id, autor: diretorMaxima.id, anterior: "bloqueada", novo: "simulacao" } },
    ]);
  });

  describe(`${nome} — edição sensível devolve a rotina a bloqueada (SAA-237)`, () => {
    const inicial = { agentId: "fazenda-recria-suplementacao", sopId: "pop-a", cronExpr: "0 7 * * *", payload: { tema: "sal", destino: { tipo: "grupo_da_area" } } };
    let pessoaId = "";
    const preparar = async (modo: "bloqueada" | "simulacao" | "real") => {
      const store = obterStore();
      const { fazA, diretorMaxima } = await semear(store);
      pessoaId = (await store.listUsuarios(fazA.id))[0]!.id;
      const ag = await store.createAgendamento(fazA.id, inicial);
      if (modo !== "bloqueada") await store.alterarModoEnvioAgendamento(fazA.id, ag.id, modo, diretorMaxima.id);
      return {
        editar: (patch: Parameters<GovernanceStore["updateAgendamento"]>[2]) => store.updateAgendamento(fazA.id, ag.id, patch, diretorMaxima.id),
        gravado: () => store.getAgendamento(fazA.id, ag.id),
        rebaixamentos: async () => (await store.listAuditLogs(fazA.id, { eventType: "agendamento.modo_alterado" })).filter((l) => l.payload.novo === "bloqueada"),
        autor: diretorMaxima.id,
        id: ag.id,
      };
    };

    it.each([
      ["conteúdo", "real", "payload", { payload: { ...inicial.payload, tema: "ração" } }],
      ["destinatário", "real", "payload", () => ({ payload: { ...inicial.payload, destino: { tipo: "privado", usuarioId: pessoaId } } })],
      ["agente", "real", "agentId", { agentId: "fazenda-campo-rotina" }],
      ["horário", "simulacao", "cronExpr", { cronExpr: "0 8 * * *" }],
      ["fuso", "simulacao", "timezone", { timezone: "America/Cuiaba" }],
      ["POP", "real", "sopId", { sopId: "pop-b" }],
      ["POP removido", "real", "sopId", { sopId: null }],
    ] as const)("mudar %s em rotina %s bloqueia e audita", async (_caso, modo, campo, mudanca) => {
      const r = await preparar(modo);
      const patch = typeof mudanca === "function" ? mudanca() : mudanca;
      expect(await r.editar(patch)).toMatchObject({ ...patch, modoEnvio: "bloqueada", modoAlteradoPor: r.autor });
      expect(await r.gravado()).toMatchObject({ ...patch, modoEnvio: "bloqueada" });
      expect(await r.rebaixamentos()).toMatchObject([
        { userId: r.autor, payload: { agendamentoId: r.id, autor: r.autor, anterior: modo, novo: "bloqueada", campos: [campo] } },
      ]);
    });

    it("pausar ou reenviar os mesmos valores mantém `real`, sem auditoria de rebaixamento", async () => {
      const r = await preparar("real");
      const mesmos = { ...inicial, payload: { destino: { tipo: "grupo_da_area" }, tema: "sal" } };
      expect(await r.editar({ ativo: false })).toMatchObject({ ativo: false, modoEnvio: "real" });
      expect(await r.editar({ ...mesmos, ativo: true })).toMatchObject({ ativo: true, modoEnvio: "real" });
      expect(await r.rebaixamentos()).toEqual([]);
    });

    it("rotina já bloqueada não gera auditoria de rebaixamento", async () => {
      const r = await preparar("bloqueada");
      expect(await r.editar({ cronExpr: "0 9 * * *" })).toMatchObject({ modoEnvio: "bloqueada", modoAlteradoEm: null });
      expect(await r.rebaixamentos()).toEqual([]);
    });
  });
}

contratoGovernanceStore("InMemoryGovernanceStore", () => new InMemoryGovernanceStore({ vaultKey: KEY_HEX }));

describe("InMemoryGovernanceStore — garantias específicas", () => {
  it("persiste somente o envelope cifrado, vinculado à Organização (AAD)", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const a = await store.createOrganizacao({ slug: "org-a", nome: "Org A", tipo: "cliente" });
    const b = await store.createOrganizacao({ slug: "org-b", nome: "Org B", tipo: "cliente" });
    const g = await store.createConcessao(a.id, {
      toolKey: "pluggy",
      nome: "Pluggy",
      tipo: "open_finance_pluggy",
      modo: "leitura",
      secret: "client-secret-A",
    });
    const envelope = store.peekEncryptedSecret(a.id, g.id)!;
    expect(envelope).toMatch(/^v1:/);
    expect(envelope).not.toContain("client-secret-A");
    expect(decryptSecret(envelope, KEY_HEX, { aad: secretAad(a.id, g.id) })).toBe("client-secret-A");
    // Envelope copiado para outra Organização não decifra.
    expect(() => decryptSecret(envelope, KEY_HEX, { aad: secretAad(b.id, g.id) })).toThrowError(VaultError);
  });

  it("retorna cópias: mutações do chamador não vazam para o store", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const a = await store.createOrganizacao({ slug: "org-a", nome: "Org A", tipo: "cliente" });
    const u = await store.createUsuario(a.id, { nome: "Fulano", telefoneWhatsapp: "5511999990000" });
    u.organizationId = "00000000-0000-4000-8000-000000000000";
    (await store.listUsuarios(a.id))[0]!.nome = "Hacker";
    expect(await store.getUsuario(a.id, u.id)).toMatchObject({ organizationId: a.id, nome: "Fulano" });
  });

  it("valida entradas (UUID, telefone, cron, níveis)", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const a = await store.createOrganizacao({ slug: "org-a", nome: "Org A", tipo: "cliente" });
    await expectGovErr(store.listUsuarios("nao-uuid"), "ENTRADA_INVALIDA");
    await expectGovErr(store.createUsuario(a.id, { nome: "X Y", telefoneWhatsapp: "123" }), "ENTRADA_INVALIDA");
    await expectGovErr(store.createAgendamento(a.id, { agentId: "orquestrador", cronExpr: "todo dia" }), "ENTRADA_INVALIDA");
    await expectGovErr(store.createPapel(a.id, { nome: "Super", nivelPermissao: 5 as 4 }), "ENTRADA_INVALIDA");
    await expectGovErr(store.createUnidade("6f1c1d3e-2b9a-4c1f-9d2e-0a1b2c3d4e5f", { nome: "Fantasma", tipo: "fazenda" }), "NAO_ENCONTRADO");
    const ag = await store.createAgendamento(a.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "0 6 * * 1-5" });
    expect(ag).toMatchObject({ timezone: "America/Sao_Paulo", ativo: true, ultimaExecucaoEm: null });
    await store.registrarExecucaoAgendamento(a.id, ag.id, new Date("2026-12-17T09:00:00Z"));
    expect((await store.listAgendamentos(a.id, { somenteAtivos: true }))[0]!.ultimaExecucaoEm).toBe(
      "2026-12-17T09:00:00.000Z",
    );
  });

  it("persiste histórico completo de conversas WhatsApp com métricas, filtros, pausa e isolamento multi-tenant", async () => {
    const store = new InMemoryGovernanceStore({ vaultKey: KEY_HEX });
    const a = await store.createOrganizacao({ slug: "faz-wa-a", nome: "Fazenda WA A", tipo: "cliente" });
    const b = await store.createOrganizacao({ slug: "faz-wa-b", nome: "Fazenda WA B", tipo: "cliente" });

    const r1 = await store.registrarMensagemWhatsapp(a.id, {
      sessionName: "sess-faz-a",
      chatId: "5511999990001@s.whatsapp.net",
      canal: "whatsapp_dm",
      titulo: "João Produtor",
      contatoTelefone: "5511999990001",
      contatoNome: "João Produtor",
      riskProfile: "farm",
      direcao: "inbound",
      providerMessageId: "msg-in-1",
      correlationId: "corr-1",
      remetenteTelefone: "5511999990001",
      remetenteNome: "João Produtor",
      texto: "",
      textoTranscrito: "Como está o estoque de sal mineral?",
      midia: { kind: "audio", mimeType: "audio/ogg", summary: "Áudio 4s" },
      statusEntrega: "recebida",
    });

    expect(r1.conversa.totalMensagens).toBe(1);
    expect(r1.conversa.ultimaMensagemPreview).toContain("estoque de sal mineral");
    expect(r1.mensagem.ordem).toBe(1);

    const r2 = await store.registrarMensagemWhatsapp(a.id, {
      sessionName: "sess-faz-a",
      chatId: "5511999990001@s.whatsapp.net",
      canal: "whatsapp_dm",
      direcao: "outbound_agente",
      correlationId: "corr-1",
      texto: "O estoque atual está em 12 toneladas.",
      statusExecucao: "respondido",
      statusEntrega: "enviada",
      agenteId: "fazenda-recria-suplementacao",
      modeloUsado: "claude-sonnet-4-6",
      latenciaMs: 1240,
      eventos: [{ t: 10, evento: { type: "agent", agentId: "fazenda-recria-suplementacao" } }],
    });

    expect(r2.conversa.id).toBe(r1.conversa.id);
    expect(r2.conversa.totalMensagens).toBe(2);
    expect(r2.conversa.totalTurnosAgente).toBe(1);
    expect(r2.conversa.ultimoAgenteId).toBe("fazenda-recria-suplementacao");
    expect(r2.mensagem.ordem).toBe(2);

    // Segunda conversa com alerta (bloqueado + falha de entrega)
    await store.registrarMensagemWhatsapp(a.id, {
      sessionName: "sess-faz-a",
      chatId: "12036300001@g.us",
      canal: "whatsapp_group",
      titulo: "Grupo Confinamento",
      direcao: "outbound_agente",
      texto: "Bloqueado por guardrail.",
      statusExecucao: "bloqueado",
      statusEntrega: "falha",
      erroEntrega: "timeout evolution",
      agenteId: "orquestrador",
      latenciaMs: 760,
    });

    // Isolamento multi-tenant: outra organização não vê conversas da A
    const listaB = await store.listWhatsappConversas(b.id);
    expect(listaB.total).toBe(0);
    expect(await store.getWhatsappConversa(b.id, r1.conversa.id)).toBeNull();

    // Pausa do agente + observação do operador
    const atualizada = await store.updateWhatsappConversa(a.id, r1.conversa.id, {
      agentePausado: true,
      observacoesOperador: "Cliente em atendimento humano.",
    });
    expect(atualizada.agentePausado).toBe(true);
    expect(atualizada.observacoesOperador).toBe("Cliente em atendimento humano.");

    const porChat = await store.findWhatsappConversaByChat(a.id, "sess-faz-a", "5511999990001@s.whatsapp.net");
    expect(porChat?.agentePausado).toBe(true);

    // Filtros e KPIs
    const listaA = await store.listWhatsappConversas(a.id);
    expect(listaA.total).toBe(2);
    expect(listaA.metricas).toEqual({
      totalConversas: 2,
      totalMensagens: 3,
      totalTurnosAgente: 2,
      totalErros: 1,
      totalGuardrails: 1,
      totalPausadas: 1,
      latenciaMediaMs: 1000,
      taxaEntregaPct: 50,
    });

    const somenteAlertas = await store.listWhatsappConversas(a.id, { somenteComAlerta: true });
    expect(somenteAlertas.total).toBe(1);
    expect(somenteAlertas.conversas[0]!.canal).toBe("whatsapp_group");

    const somentePausadas = await store.listWhatsappConversas(a.id, { somentePausadas: true });
    expect(somentePausadas.total).toBe(1);
    expect(somentePausadas.conversas[0]!.id).toBe(r1.conversa.id);

    const busca = await store.listWhatsappConversas(a.id, { q: "João" });
    expect(busca.total).toBe(1);

    const detalhe = await store.getWhatsappConversa(a.id, r1.conversa.id);
    expect(detalhe?.mensagens).toHaveLength(2);
    expect(detalhe?.mensagens[0]!.ordem).toBe(1);
    expect(detalhe?.mensagens[0]!.textoTranscrito).toBe("Como está o estoque de sal mineral?");
    expect(detalhe?.mensagens[1]!.ordem).toBe(2);
    expect(detalhe?.mensagens[1]!.eventos).toHaveLength(1);
  });
});

// ===========================================================================
// 5. Verificação estrutural da migration SQL (RLS + zero dados de negócio)
// ===========================================================================
describe("migrations 0001 + 0002 + 0003 + 0006 + 0007 + 0008 + 0009 + 0010 + 0011 + 0012 + 0013 — verificação estrutural", () => {
  const sqlText = readFileSync(MIGRATION_URL, "utf8");
  const sql0001 = sqlText.replace(/--.*$/gm, "");
  const sql0002 = readFileSync(MIGRATION_0002_URL, "utf8").replace(/--.*$/gm, "");
  const sql0003 = readFileSync(MIGRATION_0003_URL, "utf8").replace(/--.*$/gm, "");
  const sql0006 = readFileSync(MIGRATION_0006_URL, "utf8").replace(/--.*$/gm, "");
  const sql0007 = readFileSync(MIGRATION_0007_URL, "utf8").replace(/--.*$/gm, "");
  const sql0008 = readFileSync(MIGRATION_0008_URL, "utf8").replace(/--.*$/gm, "");
  const sql0009 = readFileSync(MIGRATION_0009_URL, "utf8").replace(/--.*$/gm, "");
  const sql0010 = readFileSync(MIGRATION_0010_URL, "utf8").replace(/--.*$/gm, "");
  const sql0011 = readFileSync(MIGRATION_0011_URL, "utf8").replace(/--.*$/gm, "");
  const sql0012 = readFileSync(MIGRATION_0012_URL, "utf8").replace(/--.*$/gm, "");
  const sql0013 = readFileSync(MIGRATION_0013_URL, "utf8").replace(/--.*$/gm, "");
  // Da 0014 em diante, toda migration do diretório entra sozinha na verificação.
  const PASTA = new URL("../../drizzle/", import.meta.url);
  const novas = readdirSync(PASTA)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f) && f >= "0014")
    .sort()
    .map((f) => readFileSync(new URL(f, PASTA), "utf8").replace(/--.*$/gm, ""))
    .join("\n");
  /** Esquema final = todas as migrations (o schema Drizzle reflete o estado depois delas). */
  const semComentarios = `${sql0001}\n${sql0002}\n${sql0003}\n${sql0006}\n${sql0007}\n${sql0008}\n${sql0009}\n${sql0010}\n${sql0011}\n${sql0012}\n${sql0013}\n${novas}`;
  const todasMigracoes = semComentarios;
  const posteriores = `${sql0002}\n${sql0003}\n${sql0006}\n${sql0007}\n${sql0008}\n${sql0009}\n${sql0010}\n${sql0011}\n${sql0012}\n${sql0013}\n${novas}`;
  const tabelasCriadas = [...semComentarios.matchAll(/CREATE TABLE public\.([a-z_]+)\s*\(/g)].map((x) => x[1]!);

  function blocoTabela(nome: string): string {
    const inicio = semComentarios.indexOf(`CREATE TABLE public.${nome} (`);
    expect(inicio).toBeGreaterThanOrEqual(0);
    const fim = semComentarios.indexOf("\n);", inicio);
    return semComentarios.slice(inicio, fim);
  }

  /** Blocos `ALTER TABLE public.<nome> ... ;` das migrations posteriores (ex.: ADD COLUMN da 0002/0003). */
  function blocosAlter(nome: string): string {
    return [...posteriores.matchAll(new RegExp(`ALTER TABLE public\\.${nome}\\b[\\s\\S]*?;`, "g"))].map((x) => x[0]).join("\n");
  }

  it("cria exatamente as tabelas de governança definidas no schema Drizzle", () => {
    expect([...tabelasCriadas].sort()).toEqual([...GOVERNANCE_TABLE_NAMES].sort());
    const drizzleNames = Object.values(governanceSchema).map((t) => getTableConfig(t).name);
    expect(drizzleNames.sort()).toEqual([...GOVERNANCE_TABLE_NAMES].sort());
  });

  it("toda coluna, índice e constraint do schema Drizzle existe na migration", () => {
    for (const tabela of Object.values(governanceSchema)) {
      const cfg = getTableConfig(tabela);
      const bloco = blocoTabela(cfg.name);
      const alter = blocosAlter(cfg.name);
      for (const col of cfg.columns) {
        const naCriacao = new RegExp(`\\n\\s+${col.name}\\s+\\w`).test(bloco);
        const adicionada = new RegExp(`ADD COLUMN ${col.name}\\s+\\w`).test(alter);
        expect(naCriacao || adicionada, `${cfg.name}.${col.name}`).toBe(true);
      }
      const nomes = [
        ...cfg.indexes.map((i) => i.config.name!),
        ...cfg.uniqueConstraints.map((u) => u.name!),
        ...cfg.checks.map((c) => c.name),
        ...cfg.foreignKeys.map((f) => f.getName()),
      ];
      for (const n of nomes) expect(todasMigracoes, `${cfg.name}: ${n}`).toContain(n);
    }
  });

  it("toda tabela tem ENABLE e FORCE ROW LEVEL SECURITY e ao menos uma policy", () => {
    for (const t of GOVERNANCE_TABLE_NAMES) {
      expect(semComentarios).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      expect(semComentarios).toContain(`ALTER TABLE public.${t} FORCE ROW LEVEL SECURITY;`);
      expect(semComentarios).toMatch(new RegExp(`CREATE POLICY \\w+ ON public\\.${t}\\b`));
    }
  });

  it("toda tabela tenant-scoped tem organization_id uuid NOT NULL, policy por organização e índices liderados por organization_id", () => {
    expect([...TENANT_TABLE_NAMES].sort()).toEqual(tabelasCriadas.filter((t) => t !== "organizacoes").sort());
    for (const t of TENANT_TABLE_NAMES) {
      expect(blocoTabela(t)).toMatch(/\n\s+organization_id\s+uuid NOT NULL,/);
      const policies = [...semComentarios.matchAll(new RegExp(`CREATE POLICY (\\w+) ON public\\.${t}\\b([\\s\\S]*?);`, "g"))];
      const tenantPolicies = policies.filter((p) =>
        /organization_id = \(SELECT app\.current_organization_id\(\)\)/.test(p[2]!),
      );
      expect(tenantPolicies.length, t).toBeGreaterThanOrEqual(1);
      const indices = [...todasMigracoes.matchAll(new RegExp(`CREATE (?:UNIQUE )?INDEX \\w+\\s+ON public\\.${t} \\(([^)]*)\\)`, "g"))];
      for (const idx of indices) expect(idx[1]!.trim().startsWith("organization_id"), `${t}: ${idx[0]}`).toBe(true);
    }
  });

  it("usa current_setting('app.current_organization_id', true)::uuid no helper de contexto", () => {
    expect(sql0001).toMatch(/CREATE OR REPLACE FUNCTION app\.current_organization_id\(\)\s+RETURNS uuid/);
    expect(sql0001).toMatch(/nullif\(current_setting\('app\.current_organization_id', true\), ''\)::uuid/);
    // Nenhuma policy usa USING (true) nem desabilita RLS.
    expect(semComentarios).not.toMatch(/USING\s*\(\s*true\s*\)/i);
    expect(semComentarios).not.toMatch(/DISABLE ROW LEVEL SECURITY|NO FORCE ROW LEVEL SECURITY/i);
    expect(semComentarios).toMatch(/CREATE ROLE maxima_app[^;]*NOBYPASSRLS/);
    expect(semComentarios).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
  });

  it("audit_logs é append-only (sem policy de UPDATE/DELETE, trigger de bloqueio e grants restritos)", () => {
    const policies = [...semComentarios.matchAll(/CREATE POLICY \w+ ON public\.audit_logs\s+FOR (\w+)/g)].map((p) => p[1]);
    expect(policies.sort()).toEqual(["INSERT", "SELECT"]);
    expect(semComentarios).toMatch(/BEFORE UPDATE OR DELETE ON public\.audit_logs/);
    expect(semComentarios).toMatch(/BEFORE TRUNCATE ON public\.audit_logs/);
    expect(semComentarios).toContain("GRANT SELECT, INSERT ON public.audit_logs TO maxima_app;");
  });

  it("0001 permanece byte-a-byte intacta (o runner rejeita migration aplicada alterada)", () => {
    expect(createHash("sha256").update(sqlText).digest("hex")).toBe(
      "26ef1b6f1da45eccba96a8196a6173e315bbac45627d6e57e124b33ed8248a6a",
    );
  });

  it("0002 (Agent Studio) só altera tabelas de governança e reafirma RLS ENABLE + FORCE", () => {
    const raw0002 = readFileSync(MIGRATION_0002_URL, "utf8");
    expect(raw0002).toMatch(/ADR-0008/);
    expect(sql0002).not.toMatch(/CREATE TABLE/i);
    expect(sql0002).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
    expect(sql0002).not.toMatch(/DISABLE ROW LEVEL SECURITY|NO FORCE ROW LEVEL SECURITY|BYPASSRLS|USING\s*\(\s*true\s*\)/i);
    expect(sql0002).not.toMatch(/SECURITY DEFINER/i);
    for (const t of ["agentes_dinamicos", "skills_dinamicas"]) {
      expect(sql0002).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      expect(sql0002).toContain(`ALTER TABLE public.${t} FORCE ROW LEVEL SECURITY;`);
    }
    const alteradas = [...sql0002.matchAll(/ALTER TABLE public\.([a-z_]+)/g)].map((x) => x[1]!);
    expect(new Set(alteradas)).toEqual(new Set(["agentes_dinamicos", "skills_dinamicas"]));
    expect(blocosAlter("agentes_dinamicos")).toMatch(
      /ADD COLUMN origin\s+text NOT NULL DEFAULT 'architect_sandbox'[\s\S]*origin IN \('canonical_override', 'custom', 'architect_sandbox'\)/,
    );
    expect(blocosAlter("agentes_dinamicos")).toMatch(/ADD COLUMN training_config\s+jsonb NOT NULL DEFAULT '\{\}'::jsonb/);
  });

  it("não contém nenhuma tabela de dados de negócio (gado, custos, bancos, notas, estoque)", () => {
    const proibido =
      /(gado|bovin|animal|rebanho|lote|curral|pasto|cattle|custo|cost|despesa|receita|lancamento|extrato|transac|banc|bank|conta_|pagamento|payment|boleto|nota|fiscal|invoice|nfe|estoque|inventar|inventory|pedido|order|compra|venda|sale)/i;
    for (const t of tabelasCriadas) expect(t, t).not.toMatch(proibido);
    expect(semComentarios).not.toMatch(/CREATE TABLE (?!public\.)/);
    expect(tabelasCriadas).toHaveLength(38);
  });
});

// ===========================================================================
// 6. Integração opcional com Postgres real (GOVERNANCE_DB_TEST_URL)
//    Use um banco descartável: a migration é aplicada nele.
// ===========================================================================
const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

describe.skipIf(!PG_URL)("PostgresGovernanceStore (Postgres real)", () => {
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

  it("todas as tabelas têm relrowsecurity e relforcerowsecurity", async () => {
    const { rows } = await pool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relname, relrowsecurity, relforcerowsecurity from pg_class
       where relnamespace = 'public'::regnamespace and relkind = 'r' and relname = any($1)`,
      [[...GOVERNANCE_TABLE_NAMES]],
    );
    expect(rows).toHaveLength(GOVERNANCE_TABLE_NAMES.length);
    for (const r of rows) expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
  });

  it("RLS bloqueia leitura sem contexto, escrita em outra Organização e mutação do audit log", async () => {
    const m = await semear(store);
    await store.appendAuditLog(m.fazA.id, { correlationId: "rls-1", eventType: "teste.rls" });
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role maxima_app");
      const semCtx = await client.query("select count(*)::int as n from public.usuarios");
      expect(semCtx.rows[0].n).toBe(0);
      await client.query("select set_config('app.current_organization_id', $1, true)", [m.fazA.id]);
      const ctxA = await client.query<{ organization_id: string }>("select distinct organization_id from public.usuarios");
      expect(ctxA.rows.map((r) => r.organization_id)).toEqual([m.fazA.id]);
      await client.query("savepoint s1");
      await expect(
        client.query("insert into public.unidades (organization_id, nome, tipo) values ($1, 'Invasora', 'fazenda')", [
          m.fazB.id,
        ]),
      ).rejects.toMatchObject({ code: "42501" });
      await client.query("rollback to savepoint s1");
      await expect(client.query("update public.audit_logs set event_type = 'x'")).rejects.toMatchObject({
        code: "42501",
      });
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  it("reivindicações cruzadas à força: todas partem do mesmo estado e só uma vence (SAA-204)", async () => {
    const m = await semear(store);
    const ag = await store.createAgendamento(m.fazA.id, { agentId: "fazenda-recria-suplementacao", cronExpr: "* * * * *" });
    await store.alterarModoEnvioAgendamento(m.fazA.id, ag.id, "real", null);
    const application_name = `saa204-${randomBytes(6).toString("hex")}`;
    const poolCruzado = new pg.Pool({ connectionString: PG_URL, application_name });
    const cruzado = new PostgresGovernanceStore({ pool: poolCruzado, vaultKey: KEY_HEX, cadastroInicial: true });
    const trava = await pool.connect();
    try {
      // Com a linha travada, ninguém grava: cada chamada decide o que puder decidir e para na escrita.
      await trava.query("begin");
      await trava.query("select 1 from public.agendamentos_org where id = $1 for update", [ag.id]);
      const chamadas = Promise.all(
        Array.from({ length: 4 }, () => cruzado.reivindicarExecucaoAgendamento(m.fazA.id, ag.id, new Date("2026-12-17T09:00:00Z"))),
      );
      const bloqueadas = async () =>
        (await pool.query("select 1 from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'", [application_name]))
          .rowCount;
      await expect.poll(bloqueadas, { timeout: 10_000 }).toBe(4);
      await trava.query("commit");
      expect((await chamadas).filter(Boolean)).toHaveLength(1);
    } finally {
      trava.release(true);
      await poolCruzado.end();
    }
  }, 30_000);

  it("0012 bloqueia toda rotina já existente, ativa ou pausada, e recusa modo fora da lista (SAA-212)", async () => {
    const m = await semear(store);
    const c = await pool.connect();
    try {
      await c.query("begin");
      // Volta a tabela ao estado da 0011, cria rotinas e aplica o arquivo 0012 por cima delas.
      await c.query("alter table public.agendamentos_org drop column modo_envio, drop column modo_alterado_em, drop column modo_alterado_por");
      await c.query(
        `insert into public.agendamentos_org (organization_id, agent_id, cron_expr, ativo)
         values ($1, 'a', '* * * * *', true), ($1, 'b', '0 6 * * *', false), ($2, 'c', '0 7 * * *', true)`,
        [m.fazA.id, m.fazB.id],
      );
      await c.query(readFileSync(MIGRATION_0012_URL, "utf8"));
      const { rows } = await c.query("select distinct modo_envio, modo_alterado_em, modo_alterado_por from public.agendamentos_org");
      expect(rows).toEqual([{ modo_envio: "bloqueada", modo_alterado_em: null, modo_alterado_por: null }]);
      await expect(c.query("update public.agendamentos_org set modo_envio = 'ligada'")).rejects.toMatchObject({ code: "23514" });
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  contratoGovernanceStore("PostgresGovernanceStore", () => store);
});
