/**
 * SAA-199 · Nível de Permissão nas escritas de Carteira (matriz do ADR-0023, linha `I4`).
 *
 * Contrato HTTP com InMemoryGovernanceStore e o seed de desenvolvimento, sem rede.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import type { NivelPermissao } from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { bootstrapOrganizations } from "../dev-seed.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

type Escopo = { unidadeIds?: string[]; centroCustoIds?: string[] };

const ESCRITAS = [
  { metodo: "POST", acao: "Criar Carteira", ok: 201 },
  { metodo: "PUT", acao: "Mudar Nível da Carteira", ok: 200 },
  { metodo: "DELETE", acao: "Excluir Carteira", ok: 200 },
] as const;

describe("SAA-199 · Carteiras: nível mínimo nas escritas", () => {
  let store: InMemoryGovernanceStore;
  let runtime: MaximaRuntime;
  let app: ReturnType<typeof createApp>;
  let orgs: { maxima: string; agua: string; luzia: string };
  /** Usuário sem Carteira (alvo do POST) e Carteira existente (alvo do PUT e do DELETE). */
  let alvo: { usuarioId: string; carteiraId: string };

  beforeEach(async () => {
    store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
    const config = createTestConfig({ cronTickMs: 0 });
    runtime = await createMaximaRuntime({
      config,
      store,
      toolRegistry: new ToolRegistry(),
      channel: { driver: new InMemoryChannelDriver({ sessions: config.waha.sessions }), queue: new InMemoryMessageQueue() },
      enableMemory: false,
      enableObservability: false,
      env: {},
    });
    await bootstrapOrganizations(runtime);
    app = createApp(runtime);
    const todas = await store.listAllOrganizacoes();
    const id = (slug: string) => todas.find((o) => o.slug === slug)!.id;
    orgs = { maxima: id("maxima-agronegocios"), agua: id("fazenda-agua-chapada"), luzia: id("fazenda-santa-luzia") };
    const usuario = await criarUsuario(orgs.maxima, null);
    const carteira = (await store.listCarteirasDaOrg(orgs.maxima)).find((c) => c.nivelPermissao === 2)!;
    alvo = { usuarioId: usuario.id, carteiraId: carteira.id };
  });
  afterEach(async () => {
    await runtime?.stop();
  });

  async function criarUsuario(organizationId: string, nivelPermissao: NivelPermissao | null, escopo: Escopo = {}) {
    const telefoneWhatsapp = `5562${String(randomBytes(4).readUInt32BE(0) % 1_000_000_000).padStart(9, "0")}`;
    const { id } = await store.createUsuario(organizationId, { nome: `Usuário ${telefoneWhatsapp}`, telefoneWhatsapp });
    if (nivelPermissao !== null) {
      const papel = await store.createPapel(organizationId, { nome: `Papel ${id}`, nivelPermissao, ...escopo });
      await store.atribuirPapel(organizationId, id, papel.id);
    }
    const login = randomUUID();
    await store.updateUsuario(organizationId, id, { authUserId: login });
    return { id, login };
  }

  async function escrever(login: string, metodo: string, carteiraId = alvo.carteiraId, orgId = orgs.maxima) {
    const corpo =
      metodo === "POST"
        ? { usuarioId: alvo.usuarioId, targetOrganizationId: orgs.agua, nivelPermissao: 4 }
        : metodo === "PUT"
          ? { nivelPermissao: 4 }
          : undefined;
    const res = await app.request(`/api/admin/organizacoes/${orgId}/carteiras${metodo === "POST" ? "" : `/${carteiraId}`}`, {
      method: metodo,
      headers: { authorization: "Bearer test-admin-token", "x-operator-id": login, "content-type": "application/json" },
      ...(corpo ? { body: JSON.stringify(corpo) } : {}),
    });
    return { status: res.status, body: (await res.json()) as { error?: string } };
  }

  const auditoria = async (userId: string) =>
    (await store.listAuditLogs(orgs.maxima, { eventType: "admin.autorizacao_nivel" })).filter((l) => l.userId === userId).map((l) => l.payload);

  describe.each(ESCRITAS)("$metodo", ({ metodo, acao, ok }) => {
    it.each([0, 1, 2, 3] as const)("Nível %i interno recebe 403, nada é gravado e a auditoria registra negado", async (nivel) => {
      const operador = await criarUsuario(orgs.maxima, nivel);
      const antes = await store.listCarteirasDaOrg(orgs.maxima);
      expect(await escrever(operador.login, metodo)).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
      expect(await store.listCarteirasDaOrg(orgs.maxima)).toEqual(antes);
      expect(await auditoria(operador.id)).toEqual([
        expect.objectContaining({ decisao: "negado", nivelExigido: 4, nivelEfetivo: nivel, escopo: "interno", acao }),
      ]);
    });

    it("Nível 4 restrito a Unidade ou Centro de Custo recebe 403 e nada é gravado", async () => {
      const [unidade] = await store.listUnidades(orgs.maxima);
      const antes = await store.listCarteirasDaOrg(orgs.maxima);
      for (const escopo of [{ unidadeIds: [unidade!.id] }, { centroCustoIds: [randomUUID()] }]) {
        const operador = await criarUsuario(orgs.maxima, 4, escopo);
        expect(await escrever(operador.login, metodo)).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
        expect(await auditoria(operador.id)).toEqual([expect.objectContaining({ decisao: "negado", acao })]);
      }
      expect(await store.listCarteirasDaOrg(orgs.maxima)).toEqual(antes);
    });

    it("usuário de cliente recebe 403 e nada é gravado", async () => {
      const cliente = await criarUsuario(orgs.agua, 4);
      const antes = await store.listCarteirasDaOrg(orgs.maxima);
      expect((await escrever(cliente.login, metodo)).status).toBe(403);
      expect(await store.listCarteirasDaOrg(orgs.maxima)).toEqual(antes);
    });

    it("Nível 4 interno irrestrito passa, grava e a auditoria registra permitido", async () => {
      const operador = await criarUsuario(orgs.maxima, 4);
      expect((await escrever(operador.login, metodo)).status).toBe(ok);
      const depois = await store.listCarteirasDaOrg(orgs.maxima);
      if (metodo === "POST") expect(depois.find((c) => c.usuarioId === alvo.usuarioId)).toMatchObject({ nivelPermissao: 4 });
      else expect(depois.find((c) => c.id === alvo.carteiraId)?.nivelPermissao).toBe(metodo === "PUT" ? 4 : undefined);
      expect(await auditoria(operador.id)).toEqual([
        expect.objectContaining({ decisao: "permitido", nivelExigido: 4, nivelEfetivo: 4, escopo: "interno", acao }),
      ]);
    });

    it("vale o nível interno, não o da Carteira do operador, que fica como estava", async () => {
      const operador = await criarUsuario(orgs.maxima, 2);
      await store.createCarteira(orgs.maxima, { usuarioId: operador.id, targetOrganizationId: orgs.agua, nivelPermissao: 4 });
      const propria = await store.createCarteira(orgs.maxima, { usuarioId: operador.id, targetOrganizationId: orgs.luzia, nivelPermissao: 2 });
      const antes = await store.listCarteirasDaOrg(orgs.maxima);
      expect(await escrever(operador.login, metodo, propria.id)).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
      expect(await store.listCarteirasDaOrg(orgs.maxima)).toEqual(antes);
      const ref = { userId: operador.id, organizationId: orgs.maxima };
      expect(await store.resolverNivelEfetivo(ref, orgs.maxima)).toBe(2);
      expect(await store.resolverNivelEfetivo(ref, orgs.luzia)).toBe(2);
    });
  });

  it.each(["PUT", "DELETE"])("%s de Carteira de outra Organização responde 404 sem gravar", async (metodo) => {
    const operador = await criarUsuario(orgs.maxima, 4);
    const antes = await store.listCarteirasDaOrg(orgs.maxima);
    expect((await escrever(operador.login, metodo, alvo.carteiraId, orgs.luzia)).status).toBe(404);
    expect(await store.listCarteirasDaOrg(orgs.maxima)).toEqual(antes);
  });
});
