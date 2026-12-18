import { createHash } from "node:crypto";
import { MCPClient } from "@mastra/mcp";
import type { MastraMCPServerDefinition } from "@mastra/mcp";
import type { AnyTool } from "./types.js";

/**
 * Contrato mínimo de um cliente MCP usado pelo pool. O `MCPClient` do `@mastra/mcp`
 * satisfaz esta interface; testes injetam fakes sem sockets reais.
 */
export interface McpClientLike {
  listTools(): Promise<Record<string, AnyTool>>;
  disconnect(): Promise<void>;
}

export interface McpClientFactoryArgs {
  /** Id único e estável (org + toolKey + fingerprint) repassado ao `MCPClient`. */
  id: string;
  organizationId: string;
  toolKey: string;
  /** Nome do servidor dentro do MCPClient — as tools viram `${serverName}_${tool}`. */
  serverName: string;
  definition: MastraMCPServerDefinition;
  timeoutMs?: number;
}

export type McpClientFactory = (args: McpClientFactoryArgs) => McpClientLike;

export type McpPoolCapacityPolicy = "evict_lru" | "throw";

export interface McpClientPoolOptions {
  /** Tempo ocioso máximo antes da expiração (padrão: 5 minutos). */
  ttlMs?: number;
  /** Máximo de clientes simultâneos (padrão: 100). */
  maxClients?: number;
  /** O que fazer quando o pool está cheio e nada expirou (padrão: `evict_lru`). */
  onCapacity?: McpPoolCapacityPolicy;
  /** Intervalo da limpeza periódica; `0` desativa (padrão: 60s). */
  cleanupIntervalMs?: number;
  clientFactory?: McpClientFactory;
  /** Relógio injetável para testes determinísticos. */
  now?: () => number;
  /**
   * Timeout padrão por requisição MCP (listar e chamar ferramenta), repassado ao MCPClient
   * (padrão: 15.000ms). Consultas reais de fazenda por túnel levam vários segundos (ex.: lotação
   * de pastos ~4s); o antigo 3,5s estourava e virava `SdkError`. Servidor fora do ar falha rápido
   * (conexão recusada) e entra no backoff; a concessão pode ajustar com `config.timeoutMs`.
   */
  defaultTimeoutMs?: number;
  /** Backoff em ms para evitar re-sondagens de servidores MCP inacessíveis (padrão: 30.000ms; 0 desativa). */
  failureBackoffMs?: number;
  onError?: (error: unknown, key: string) => void;
}

export interface McpAcquireOptions {
  serverName?: string;
  timeoutMs?: number;
}

interface PoolEntry {
  key: string;
  organizationId: string;
  toolKey: string;
  fingerprint: string;
  client: McpClientLike;
  createdAt: number;
  lastUsedAt: number;
}

interface FailedEntry {
  fingerprint: string;
  reason: string;
  until: number;
}

/** Timeout padrão por requisição MCP (ver `McpClientPoolOptions.defaultTimeoutMs`). */
export const DEFAULT_MCP_TIMEOUT_MS = 15_000;

export class McpPoolCapacityError extends Error {
  constructor(maxClients: number) {
    super(`McpClientPool atingiu o limite de ${maxClients} clientes ativos.`);
    this.name = "McpPoolCapacityError";
  }
}

export const defaultMcpClientFactory: McpClientFactory = ({ id, serverName, definition, timeoutMs }) =>
  new MCPClient({
    id,
    servers: { [serverName]: definition },
    ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}),
  }) as unknown as McpClientLike;

/** Fingerprint estável da definição (detecta rotação de segredo/URL sem expor valores). */
export function fingerprintDefinition(definition: MastraMCPServerDefinition): string {
  const d = definition as Record<string, unknown>;
  const headers = (d.requestInit as { headers?: unknown } | undefined)?.headers;
  let headerEntries: Array<[string, string]> = [];
  if (headers instanceof Headers) {
    headerEntries = [...headers.entries()];
  } else if (Array.isArray(headers)) {
    headerEntries = headers.map(([k, v]) => [String(k).toLowerCase(), String(v)]);
  } else if (headers && typeof headers === "object") {
    headerEntries = Object.entries(headers as Record<string, string>).map(([k, v]) => [k.toLowerCase(), String(v)]);
  }
  headerEntries.sort(([a], [b]) => (a < b ? -1 : 1));
  const material = JSON.stringify({
    url: d.url ? String(d.url) : null,
    command: d.command ?? null,
    args: d.args ?? null,
    env: d.env ? Object.entries(d.env as Record<string, string>).sort(([a], [b]) => (a < b ? -1 : 1)) : null,
    headers: headerEntries,
  });
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}

/**
 * Pool de `MCPClient` por `organizationId:toolKey` com TTL ocioso, limpeza periódica
 * e explícita, e limite de clientes — evita vazamento de sockets e recriação a cada
 * requisição (ADR 0008).
 */
export class McpClientPool {
  readonly ttlMs: number;
  readonly maxClients: number;
  readonly failureBackoffMs: number;
  private readonly onCapacity: McpPoolCapacityPolicy;
  private readonly factory: McpClientFactory;
  private readonly now: () => number;
  private readonly defaultTimeoutMs: number;
  private readonly onError: ((error: unknown, key: string) => void) | undefined;
  private readonly entries = new Map<string, PoolEntry>();
  private readonly failed = new Map<string, FailedEntry>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: McpClientPoolOptions = {}) {
    this.ttlMs = options.ttlMs ?? 5 * 60_000;
    this.maxClients = Math.max(1, options.maxClients ?? 100);
    this.failureBackoffMs = Math.max(0, options.failureBackoffMs ?? 30_000);
    this.onCapacity = options.onCapacity ?? "evict_lru";
    this.factory = options.clientFactory ?? defaultMcpClientFactory;
    this.now = options.now ?? Date.now;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
    this.onError = options.onError;
    const interval = options.cleanupIntervalMs ?? 60_000;
    if (interval > 0) this.startCleanup(interval);
  }

  static key(organizationId: string, toolKey: string): string {
    return `${organizationId}:${toolKey}`;
  }

  get size(): number {
    return this.entries.size;
  }

  keys(): string[] {
    return [...this.entries.keys()];
  }

  has(organizationId: string, toolKey: string): boolean {
    const entry = this.entries.get(McpClientPool.key(organizationId, toolKey));
    return !!entry && !this.isExpired(entry);
  }

  /**
   * Obtém (ou cria) o cliente da Organização para o `toolKey`. Se a definição mudou
   * (ex.: segredo rotacionado), o cliente antigo é desconectado e recriado.
   */
  async acquire(
    organizationId: string,
    toolKey: string,
    definition: MastraMCPServerDefinition | (() => MastraMCPServerDefinition),
    options: McpAcquireOptions = {},
  ): Promise<McpClientLike> {
    if (this.disposed) throw new Error("McpClientPool já foi descartado (disposeAll).");
    if (!organizationId || !toolKey) throw new Error("organizationId e toolKey são obrigatórios.");

    const key = McpClientPool.key(organizationId, toolKey);
    const def = typeof definition === "function" ? definition() : definition;
    const fingerprint = fingerprintDefinition(def);
    const now = this.now();

    const existing = this.entries.get(key);
    if (existing) {
      if (!this.isExpired(existing, now) && existing.fingerprint === fingerprint) {
        existing.lastUsedAt = now;
        return existing.client;
      }
      await this.removeEntry(existing);
    }

    await this.ensureCapacity();

    // Outra chamada concorrente pode ter criado o cliente enquanto aguardávamos.
    const raced = this.entries.get(key);
    if (raced && raced.fingerprint === fingerprint && !this.isExpired(raced)) {
      raced.lastUsedAt = this.now();
      return raced.client;
    }
    if (raced) await this.removeEntry(raced);

    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const client = this.factory({
      id: `maxima:${key}:${fingerprint}`,
      organizationId,
      toolKey,
      serverName: options.serverName ?? toolKey,
      definition: def,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    this.entries.set(key, {
      key,
      organizationId,
      toolKey,
      fingerprint,
      client,
      createdAt: now,
      lastUsedAt: now,
    });
    return client;
  }

  /** Retorna o motivo de falha recente (circuit breaker) para o mesmo fingerprint, ou `null`. */
  getRecentFailure(organizationId: string, toolKey: string, fingerprint: string): string | null {
    if (this.failureBackoffMs <= 0) return null;
    const key = McpClientPool.key(organizationId, toolKey);
    const entry = this.failed.get(key);
    if (!entry) return null;
    if (entry.fingerprint !== fingerprint || this.now() >= entry.until) {
      this.failed.delete(key);
      return null;
    }
    return entry.reason;
  }

  /** Registra falha de conexão para evitar re-sondagens em loop (limpa automaticamente ao mudar URL/segredo). */
  markFailed(organizationId: string, toolKey: string, fingerprint: string, reason: string): void {
    if (this.failureBackoffMs <= 0) return;
    const key = McpClientPool.key(organizationId, toolKey);
    this.failed.set(key, { fingerprint, reason, until: this.now() + this.failureBackoffMs });
  }

  /** Remove um cliente específico (e limpa eventual backoff de falha). */
  async evict(organizationId: string, toolKey: string): Promise<boolean> {
    const key = McpClientPool.key(organizationId, toolKey);
    this.failed.delete(key);
    const entry = this.entries.get(key);
    if (!entry) return false;
    await this.removeEntry(entry);
    return true;
  }

  /** Remove todos os clientes de uma Organização (ex.: concessão revogada). */
  async evictOrganization(organizationId: string): Promise<number> {
    const prefix = `${organizationId}:`;
    for (const k of [...this.failed.keys()]) {
      if (k.startsWith(prefix)) this.failed.delete(k);
    }
    const victims = [...this.entries.values()].filter((e) => e.organizationId === organizationId);
    await Promise.all(victims.map((e) => this.removeEntry(e)));
    return victims.length;
  }

  /** Remove clientes ociosos além do TTL. */
  async evictExpired(): Promise<number> {
    const now = this.now();
    const victims = [...this.entries.values()].filter((e) => this.isExpired(e, now));
    await Promise.all(victims.map((e) => this.removeEntry(e)));
    return victims.length;
  }

  /** Desconecta tudo e para a limpeza periódica. */
  async disposeAll(): Promise<void> {
    this.stopCleanup();
    this.failed.clear();
    const all = [...this.entries.values()];
    await Promise.all(all.map((e) => this.removeEntry(e)));
    this.disposed = true;
  }

  startCleanup(intervalMs: number): void {
    this.stopCleanup();
    this.timer = setInterval(() => {
      void this.evictExpired();
    }, intervalMs);
    // Não impede o processo de encerrar.
    (this.timer as { unref?: () => void }).unref?.();
  }

  stopCleanup(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private isExpired(entry: PoolEntry, now: number = this.now()): boolean {
    return now - entry.lastUsedAt >= this.ttlMs;
  }

  private async ensureCapacity(): Promise<void> {
    if (this.entries.size < this.maxClients) return;
    await this.evictExpired();
    while (this.entries.size >= this.maxClients) {
      if (this.onCapacity === "throw") throw new McpPoolCapacityError(this.maxClients);
      let lru: PoolEntry | undefined;
      for (const e of this.entries.values()) {
        if (!lru || e.lastUsedAt < lru.lastUsedAt) lru = e;
      }
      if (!lru) break;
      await this.removeEntry(lru);
    }
  }

  private async removeEntry(entry: PoolEntry): Promise<void> {
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    try {
      await entry.client.disconnect();
    } catch (error) {
      this.onError?.(error, entry.key);
    }
  }
}
