/**
 * Montagem comum dos testes de autorização do Admin: driver em memória, sem rede. Com
 * `emCadaStore`, a mesma suíte roda no store em memória e, com GOVERNANCE_DB_TEST_URL, no Postgres.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { InMemoryChannelDriver, InMemoryMessageQueue, type SessionStatus } from "@maxima/channel-whatsapp";
import {
  InMemoryGovernanceStore,
  PostgresGovernanceStore,
  runMigrations,
  type GovernanceStore,
  type PostgresGovernanceStoreOptions,
} from "@maxima/governance-db";
import type { NivelPermissao } from "@maxima/shared-types";
import { ToolRegistry } from "@maxima/tool-registry";
import { afterAll, beforeAll, describe, vi } from "vitest";
import { createApp, type CreateAppOptions } from "../app.js";
import { createTestConfig } from "../config.js";
import { bootstrapOrganizations } from "../dev-seed.js";
import type { ModelResolver } from "../models/model-resolver.js";
import { createMaximaRuntime, type MaximaRuntime } from "../runtime.js";
import { type OperacaoFalsa, operacaoFalsa } from "./operacao-falsa.js";

export type App = ReturnType<typeof createApp>;

export interface Instancia {
  app: App;
  runtime: MaximaRuntime;
  driver: InMemoryChannelDriver;
  fetch: ReturnType<typeof vi.fn>;
  /** Espera o que a resposta deixou em segundo plano, para uma observação não invadir a seguinte. */
  segundoPlano: () => Promise<void>;
  operacao: OperacaoFalsa;
}

/** `cadastroInicial`: estas suítes semeiam operadores de Nível 4 direto; a recusa é provada nas suítes de cadastro. */
export const novoStore = (now?: () => Date) =>
  new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), cadastroInicial: true, ...(now ? { now } : {}) });

/** Um conjunto de dados vazio, com dois acessos a ele: em memória, o próprio store nas duas pontas. */
export interface Ambiente {
  stores: readonly [GovernanceStore, GovernanceStore];
  /** Fotografia de tudo o que está guardado, menos a auditoria (append-only, conferida à parte). */
  estado: () => Promise<string>;
}

async function ambienteEmMemoria(now?: () => Date): Promise<Ambiente> {
  const store = novoStore(now);
  const estado = async () => {
    const { orgs, buckets } = store as unknown as { orgs: Map<string, unknown>; buckets: Map<string, Record<string, unknown>> };
    const semAuditoria = [...buckets].map(([org, { audit: _audit, ...resto }]) => [org, resto]);
    return JSON.stringify([orgs, semAuditoria], (_, v: unknown) => (v instanceof Map ? [...v] : v));
  };
  return { stores: [store, store], estado };
}

interface ClientePg {
  connect(): Promise<void>;
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}
type PoolPg = Pick<ClientePg, "end">;

const PG_URL = process.env.GOVERNANCE_DB_TEST_URL;

const migrar = (cliente: ClientePg) => runMigrations(cliente as unknown as Parameters<typeof runMigrations>[0]);

/**
 * Banco só deste arquivo de teste: a semente usa slugs, telefones e sessões fixos, que colidiriam no
 * banco do CI, dividido com as suítes que rodam em paralelo.
 */
async function criarBanco(urlBase: string, now?: () => Date) {
  const { Client, Pool } = createRequire(import.meta.url)("pg") as {
    Client: new (o: { connectionString: string }) => ClientePg;
    Pool: new (o: { connectionString: string; max: number }) => PoolPg;
  };
  const nome = `teste_autorizacao_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(urlBase);
  url.pathname = `/${nome}`;
  const connectionString = url.toString();
  const noBancoComum = async (acao: (cliente: ClientePg) => Promise<unknown>) => {
    const cliente = new Client({ connectionString: urlBase });
    await cliente.connect();
    try {
      await acao(cliente);
    } finally {
      await cliente.end();
    }
  };

  await noBancoComum(async (cliente) => {
    // O papel `maxima_app` é do cluster inteiro, mas a trava das migrations vale só dentro de um banco.
    // Migrar antes o banco comum cria o papel sob a trava que as outras suítes também usam.
    await migrar(cliente);
    await cliente.query(`CREATE DATABASE "${nome}" TEMPLATE template0`);
  });

  const conexao = new Client({ connectionString });
  const pools: PoolPg[] = [];
  const apagar = async () => {
    await Promise.all([...pools.map((p) => p.end()), conexao.end()]);
    await noBancoComum((cliente) => cliente.query(`DROP DATABASE IF EXISTS "${nome}" WITH (FORCE)`));
  };
  try {
    await conexao.connect();
    await migrar(conexao);
    // Se a RLS filtrasse a fotografia, uma gravação passaria despercebida: assim a consulta falha.
    await conexao.query("SET row_security = off");
    const { rows } = await conexao.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
    const tabelas = rows.map((r) => String(r.tablename));
    const fotografia = tabelas
      .filter((t) => t !== "audit_logs")
      .map((t) => `SELECT '${t}' AS tabela, count(*)::int AS linhas, md5(coalesce(string_agg(x::text, E'\\n' ORDER BY x::text), '')) AS conteudo FROM public."${t}" x`)
      .join(" UNION ALL ");
    // A auditoria recusa TRUNCATE por gatilho; o papel de réplica suspende os gatilhos só neste comando.
    const limpeza = `SET session_replication_role = replica;
      TRUNCATE ${tabelas.map((t) => `public."${t}"`).join(", ")};
      SET session_replication_role = DEFAULT`;

    // Um pool por acesso, como em dois processos. O pool é da suíte: parar o runtime não o encerra.
    const vaultKey = randomBytes(32).toString("hex");
    const abrir = () => {
      const pool = new Pool({ connectionString, max: 3 });
      pools.push(pool);
      return new PostgresGovernanceStore({ pool: pool as unknown as NonNullable<PostgresGovernanceStoreOptions["pool"]>, vaultKey, cadastroInicial: true, ...(now ? { now } : {}) });
    };
    const stores = [abrir(), abrir()] as const;
    const ambiente: Ambiente = {
      stores,
      estado: async () => JSON.stringify((await conexao.query(`${fotografia} ORDER BY tabela`)).rows),
    };
    const novoAmbiente = async () => {
      await conexao.query(limpeza);
      return ambiente;
    };
    return { novoAmbiente, apagar };
  } catch (erro) {
    await apagar().catch(() => undefined);
    throw erro;
  }
}

/** Declara a mesma suíte em memória e no Postgres (pulada sem GOVERNANCE_DB_TEST_URL). */
export function emCadaStore(titulo: string, suite: (novoAmbiente: () => Promise<Ambiente>) => void, { now }: { now?: () => Date } = {}): void {
  describe(`${titulo} — memória`, () => suite(() => ambienteEmMemoria(now)));
  describe.skipIf(!PG_URL)(`${titulo} — Postgres real`, { timeout: 60_000 }, () => {
    let banco: Awaited<ReturnType<typeof criarBanco>> | undefined;
    beforeAll(async () => {
      banco = await criarBanco(PG_URL!, now);
    }, 120_000);
    afterAll(async () => {
      await banco?.apagar();
    }, 60_000);
    suite(() => banco!.novoAmbiente());
  });
}

/** Em produção, todas as instâncias têm a mesma chave. */
const CHAVE = randomBytes(32).toString("hex");

/** Uma instância do servidor (app + manager próprios) sobre o store recebido. */
export async function criarInstancia(
  store: GovernanceStore,
  extra: { modelResolver?: ModelResolver; /** Situação de cada sessão no provedor; faz o driver se passar pelo gateway real. */ gatewayReal?: SessionStatus; enableMemory?: boolean; now?: () => Date } = {},
): Promise<Instancia> {
  const config = createTestConfig({ cronTickMs: 0, encryptionKey: CHAVE });
  const driver = new InMemoryChannelDriver({ sessions: config.waha.sessions });
  if (extra.gatewayReal) {
    Object.defineProperty(driver, "driverKind", { value: "evolution" });
    driver.getSessionStatus = async (sessionId) => ({ sessionId, status: extra.gatewayReal!, updatedAt: new Date().toISOString() });
  }
  const runtime = await createMaximaRuntime({
    config,
    store,
    toolRegistry: new ToolRegistry(),
    channel: { driver, queue: new InMemoryMessageQueue() },
    ...(extra.modelResolver ? { modelResolver: extra.modelResolver } : {}),
    enableMemory: extra.enableMemory ?? false,
    enableObservability: false,
    env: {},
  });
  const fetch = vi.fn(async () => {
    throw new Error("sem rede nos testes");
  });
  const trabalhos: Promise<unknown>[] = [];
  const operacao = operacaoFalsa(store, driver);
  const opcoes: CreateAppOptions = { fetch: fetch as never, whatsapp: { emSegundoPlano: (t) => void trabalhos.push(t) }, operacao };
  const app = createApp(runtime, extra.now ? { ...opcoes, now: extra.now } : opcoes);
  const segundoPlano = async () => {
    while (trabalhos.length > 0) await Promise.all(trabalhos.splice(0));
  };
  return { app, runtime, driver, fetch, segundoPlano, operacao };
}

export async function semearOrganizacoes(instancia: Instancia, store: GovernanceStore) {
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
/** Os arquivos de teste dividem o mesmo Postgres, e o telefone é único no banco inteiro. */
const faixa = `0${String(randomInt(1e5)).padStart(5, "0")}`;
/** Pessoa da equipe Máxima com login, um Papel irrestrito e, se informada, a Carteira. */
export async function criarOperador(
  store: GovernanceStore,
  internaId: string,
  nivelInterno: NivelPermissao,
  carteira: Readonly<Record<string, NivelPermissao>> = {},
): Promise<OperadorTeste> {
  sequencia += 1;
  const { id } = await store.createUsuario(internaId, {
    nome: `Operador ${sequencia}`,
    telefoneWhatsapp: `5500${faixa}${String(sequencia).padStart(3, "0")}`,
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
