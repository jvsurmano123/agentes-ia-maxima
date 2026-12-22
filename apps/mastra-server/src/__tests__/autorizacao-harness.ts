/** Montagem comum dos testes de autorização do Admin: store e driver em memória, sem rede. */
import { randomBytes, randomUUID } from "node:crypto";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import type { NivelPermissao } from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { vi } from "vitest";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { bootstrapOrganizations } from "../dev-seed.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";

export type App = ReturnType<typeof createApp>;

export interface Instancia {
  app: App;
  runtime: MaximaRuntime;
  driver: InMemoryChannelDriver;
  fetch: ReturnType<typeof vi.fn>;
}

export const novoStore = () => new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });

/** Uma instância do servidor (app + manager próprios) sobre o store recebido. */
export async function criarInstancia(store: InMemoryGovernanceStore): Promise<Instancia> {
  const config = createTestConfig({ cronTickMs: 0 });
  const driver = new InMemoryChannelDriver({ sessions: config.waha.sessions });
  const runtime = await createMaximaRuntime({
    config,
    store,
    toolRegistry: new ToolRegistry(),
    channel: { driver, queue: new InMemoryMessageQueue() },
    enableMemory: false,
    enableObservability: false,
    env: {},
  });
  const fetch = vi.fn(async () => {
    throw new Error("sem rede nos testes");
  });
  return { app: createApp(runtime, { fetch: fetch as never }), runtime, driver, fetch };
}

export async function semearOrganizacoes(instancia: Instancia, store: InMemoryGovernanceStore) {
  await bootstrapOrganizations(instancia.runtime);
  const todas = await store.listAllOrganizacoes();
  const id = (slug: string) => todas.find((o) => o.slug === slug)!.id;
  return { maxima: id("maxima-agronegocios"), agua: id("fazenda-agua-chapada"), luzia: id("fazenda-santa-luzia") };
}

export interface OperadorTeste {
  id: string;
  login: string;
  papelId: string;
}

let sequencia = 0;
/** Pessoa da equipe Máxima com login, um Papel irrestrito e, se informada, a Carteira. */
export async function criarOperador(
  store: InMemoryGovernanceStore,
  internaId: string,
  nivelInterno: NivelPermissao,
  carteira: Readonly<Record<string, NivelPermissao>> = {},
): Promise<OperadorTeste> {
  sequencia += 1;
  const { id } = await store.createUsuario(internaId, {
    nome: `Operador ${sequencia}`,
    telefoneWhatsapp: `55000${String(sequencia).padStart(8, "0")}`,
  });
  const papel = await store.createPapel(internaId, { nome: `Papel ${sequencia}`, nivelPermissao: nivelInterno });
  await store.atribuirPapel(internaId, id, papel.id);
  const login = randomUUID();
  await store.updateUsuario(internaId, id, { authUserId: login });
  for (const [targetOrganizationId, nivelPermissao] of Object.entries(carteira)) {
    await store.createCarteira(internaId, { usuarioId: id, targetOrganizationId, nivelPermissao });
  }
  return { id, login, papelId: papel.id };
}

export async function pedir(app: App, login: string, metodo: string, caminho: string, corpo?: unknown) {
  const res = await app.request(caminho, {
    method: metodo,
    headers: { authorization: "Bearer test-admin-token", "x-operator-id": login, "content-type": "application/json" },
    ...(corpo !== undefined ? { body: JSON.stringify(corpo) } : {}),
  });
  const texto = await res.text();
  return { status: res.status, body: (texto ? JSON.parse(texto) : null) as { error?: string; mensagem?: string } | null };
}
