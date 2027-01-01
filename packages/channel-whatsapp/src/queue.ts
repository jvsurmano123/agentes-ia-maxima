import { PgBoss, type SendOptions } from "pg-boss";
import type {
  InboundChannelMessage,
  MessageQueue,
  OutboundChannelMessage,
  EnqueueOptions,
  QueueConsumerHandlers,
} from "./types.js";

export const DEFAULT_INBOUND_QUEUE = "whatsapp.inbound";
export const DEFAULT_OUTBOUND_QUEUE = "whatsapp.outbound";

export interface PgBossMessageQueueOptions {
  /** PostgreSQL connection string used to create a PgBoss instance. */
  connectionString?: string;
  /** Already-started PgBoss instance (useful for embedding/testing). */
  boss?: PgBoss;
  schema?: string;
  inboundQueue?: string;
  outboundQueue?: string;
  pollingIntervalSeconds?: number;
  retryLimit?: number;
  retryDelay?: number;
  retryBackoff?: boolean;
  retryDelayMax?: number;
  expireInSeconds?: number;
  retentionSeconds?: number;
  deleteAfterSeconds?: number;
  /** Optional per-session throttling window applied to outbound jobs. */
  outboundSingletonSeconds?: number;
  now?: () => number;
}

/** A mensagem que falhou em todas as tentativas também sai logo do banco. */
const INBOUND_DELETE_AFTER_SECONDS = 60 * 60;

/**
 * Durable `pg-boss` backed queue for inbound webhook events and paced outbound
 * delivery, with retry/backoff and per-session FIFO/singleton keys.
 */
export class PgBossMessageQueue implements MessageQueue {
  private readonly connectionString: string | undefined;
  private readonly schema: string | undefined;
  private readonly inboundQueue: string;
  private readonly outboundQueue: string;
  private readonly pollingIntervalSeconds: number;
  private readonly retryLimit: number;
  private readonly retryDelay: number;
  private readonly retryBackoff: boolean;
  private readonly retryDelayMax: number | undefined;
  private readonly expireInSeconds: number;
  private readonly retentionSeconds: number;
  private readonly deleteAfterSeconds: number;
  private readonly outboundSingletonSeconds: number | undefined;
  private readonly now: () => number;

  private boss: PgBoss | undefined;
  private ownsBoss = false;
  private queuesInitialized = false;
  private inboundWorkerActive = false;
  private outboundWorkerActive = false;

  constructor(options: PgBossMessageQueueOptions = {}) {
    this.connectionString = options.connectionString;
    this.boss = options.boss;
    this.schema = options.schema;
    this.inboundQueue = options.inboundQueue ?? DEFAULT_INBOUND_QUEUE;
    this.outboundQueue = options.outboundQueue ?? DEFAULT_OUTBOUND_QUEUE;
    this.pollingIntervalSeconds = options.pollingIntervalSeconds ?? 2;
    this.retryLimit = options.retryLimit ?? 5;
    this.retryDelay = options.retryDelay ?? 10;
    this.retryBackoff = options.retryBackoff ?? true;
    this.retryDelayMax = options.retryDelayMax;
    this.expireInSeconds = options.expireInSeconds ?? 300;
    this.retentionSeconds = options.retentionSeconds ?? 14 * 24 * 60 * 60;
    this.deleteAfterSeconds = options.deleteAfterSeconds ?? 7 * 24 * 60 * 60;
    this.outboundSingletonSeconds = options.outboundSingletonSeconds;
    this.now = options.now ?? (() => Date.now());
  }

  private async ensureBoss(): Promise<PgBoss> {
    if (!this.boss) {
      if (!this.connectionString) {
        throw new Error(
          "PgBossMessageQueue requires either a connectionString or an existing PgBoss instance",
        );
      }
      const instance = new PgBoss({
        connectionString: this.connectionString,
        ...(this.schema ? { schema: this.schema } : {}),
      });
      await instance.start();
      this.boss = instance;
      this.ownsBoss = true;
    }

    if (!this.queuesInitialized) {
      const queueDefaults = {
        retryLimit: this.retryLimit,
        retryDelay: this.retryDelay,
        retryBackoff: this.retryBackoff,
        ...(this.retryDelayMax !== undefined
          ? { retryDelayMax: this.retryDelayMax }
          : {}),
        expireInSeconds: this.expireInSeconds,
        retentionSeconds: this.retentionSeconds,
        deleteAfterSeconds: this.deleteAfterSeconds,
      };
      await this.boss.createQueue(this.inboundQueue, {
        ...queueDefaults,
        policy: "standard",
      });
      await this.boss.createQueue(this.outboundQueue, {
        ...queueDefaults,
        policy: "key_strict_fifo",
      });
      this.queuesInitialized = true;
    }

    return this.boss;
  }

  private buildSendOptions(options?: EnqueueOptions): SendOptions {
    const sendOptions: SendOptions = {
      retryLimit: this.retryLimit,
      retryDelay: this.retryDelay,
      retryBackoff: this.retryBackoff,
    };
    if (this.retryDelayMax !== undefined) {
      sendOptions.retryDelayMax = this.retryDelayMax;
    }
    if (options?.singletonKey) {
      sendOptions.singletonKey = options.singletonKey;
    }
    if (options?.singletonSeconds !== undefined) {
      sendOptions.singletonSeconds = options.singletonSeconds;
    }
    if (options?.delayMs !== undefined && options.delayMs > 0) {
      sendOptions.startAfter = new Date(this.now() + options.delayMs);
    }
    return sendOptions;
  }

  async enqueueInbound(
    message: InboundChannelMessage,
    options?: EnqueueOptions,
  ): Promise<string | null> {
    const boss = await this.ensureBoss();
    const sendOptions = this.buildSendOptions({
      ...options,
      singletonKey:
        options?.singletonKey ?? `inbound:${message.sessionId}:${message.messageId}`,
    });
    return boss.send(
      this.inboundQueue,
      { ...message },
      { ...sendOptions, deleteAfterSeconds: Math.min(this.deleteAfterSeconds || INBOUND_DELETE_AFTER_SECONDS, INBOUND_DELETE_AFTER_SECONDS) },
    );
  }

  async enqueueOutbound(
    message: OutboundChannelMessage,
    options?: EnqueueOptions,
  ): Promise<string | null> {
    const boss = await this.ensureBoss();
    const singletonSeconds =
      options?.singletonSeconds ?? this.outboundSingletonSeconds;
    const sendOptions = this.buildSendOptions({
      ...options,
      singletonKey: options?.singletonKey ?? `session:${message.sessionId}`,
      ...(singletonSeconds !== undefined ? { singletonSeconds } : {}),
    });
    return boss.send(this.outboundQueue, { ...message }, sendOptions);
  }

  async startConsumers(handlers: QueueConsumerHandlers): Promise<void> {
    const boss = await this.ensureBoss();

    if (!this.inboundWorkerActive) {
      await boss.work<InboundChannelMessage>(
        this.inboundQueue,
        {
          batchSize: 1,
          pollingIntervalSeconds: this.pollingIntervalSeconds,
        },
        async (jobs) => {
          for (const job of jobs) {
            await handlers.onInbound(job.data);
            // O texto recebido pode ser um comando de liberação: não fica no trabalho concluído. Se a
            // remoção falhar, a mensagem já foi tratada e não pode repetir; o prazo curto a apaga.
            await boss.deleteJob(this.inboundQueue, job.id).catch(() => undefined);
          }
        },
      );
      this.inboundWorkerActive = true;
    }

    if (!this.outboundWorkerActive) {
      await boss.work<OutboundChannelMessage>(
        this.outboundQueue,
        {
          batchSize: 1,
          pollingIntervalSeconds: this.pollingIntervalSeconds,
        },
        async (jobs) => {
          for (const job of jobs) {
            await handlers.onOutbound(job.data);
          }
        },
      );
      this.outboundWorkerActive = true;
    }
  }

  async stop(): Promise<void> {
    if (!this.boss) return;
    if (this.inboundWorkerActive) {
      await this.boss.offWork(this.inboundQueue).catch(() => undefined);
      this.inboundWorkerActive = false;
    }
    if (this.outboundWorkerActive) {
      await this.boss.offWork(this.outboundQueue).catch(() => undefined);
      this.outboundWorkerActive = false;
    }
    if (this.ownsBoss) {
      await this.boss.stop().catch(() => undefined);
      this.boss = undefined;
      this.queuesInitialized = false;
      this.ownsBoss = false;
    }
  }
}

export interface InMemoryMessageQueueOptions {
  /** Process jobs as they are enqueued (default true). */
  autoProcess?: boolean;
  /** Honour `delayMs` using real timers (default false for fast tests). */
  honorDelays?: boolean;
  now?: () => number;
}

export interface InMemoryQueueJob<T> {
  id: string;
  kind: "inbound" | "outbound";
  message: T;
  options: EnqueueOptions;
  enqueuedAt: number;
  notBefore: number;
  processedAt?: number;
}

/**
 * Deterministic in-memory queue used as the primary instant test seam.
 * With `autoProcess` (default) handlers run before enqueue resolves for
 * immediate jobs; with `honorDelays` true, delayed jobs are dispatched on
 * real timers.
 */
export class InMemoryMessageQueue implements MessageQueue {
  private readonly autoProcess: boolean;
  private readonly honorDelays: boolean;
  private readonly now: () => number;
  private readonly allJobs: InMemoryQueueJob<unknown>[] = [];
  private pending: InMemoryQueueJob<unknown>[] = [];
  private processed: InMemoryQueueJob<unknown>[] = [];
  private handlers: QueueConsumerHandlers | undefined;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private sequence = 0;
  private pumpPromise: Promise<void> | undefined;
  private pumping = false;

  constructor(options: InMemoryMessageQueueOptions = {}) {
    this.autoProcess = options.autoProcess ?? true;
    this.honorDelays = options.honorDelays ?? false;
    this.now = options.now ?? (() => Date.now());
  }

  private async enqueue<T extends InboundChannelMessage | OutboundChannelMessage>(
    kind: "inbound" | "outbound",
    message: T,
    options?: EnqueueOptions,
  ): Promise<string | null> {
    const id = `inmem-${kind}-${++this.sequence}`;
    const enqueuedAt = this.now();
    const delayMs = options?.delayMs ?? 0;
    const job: InMemoryQueueJob<T> = {
      id,
      kind,
      message,
      options: { ...options },
      enqueuedAt,
      notBefore: enqueuedAt + (this.honorDelays ? Math.max(0, delayMs) : 0),
    };
    this.allJobs.push(job as InMemoryQueueJob<unknown>);
    this.pending.push(job as InMemoryQueueJob<unknown>);

    if (this.autoProcess && this.handlers && !this.stopped) {
      if (!this.pumping) {
        await this.schedulePump();
      }
      // When re-entered from inside a running handler, the active pump loop
      // will pick this job up after the handler resolves (avoids deadlock).
    }
    return id;
  }

  enqueueInbound(
    message: InboundChannelMessage,
    options?: EnqueueOptions,
  ): Promise<string | null> {
    return this.enqueue("inbound", message, options);
  }

  enqueueOutbound(
    message: OutboundChannelMessage,
    options?: EnqueueOptions,
  ): Promise<string | null> {
    return this.enqueue("outbound", message, options);
  }

  async startConsumers(handlers: QueueConsumerHandlers): Promise<void> {
    this.handlers = handlers;
    this.stopped = false;
    if (this.autoProcess) {
      await this.schedulePump();
    }
  }

  private schedulePump(): Promise<void> {
    if (!this.pumpPromise) {
      this.pumping = true;
      this.pumpPromise = this.runPump().finally(() => {
        this.pumping = false;
        this.pumpPromise = undefined;
      });
    }
    return this.pumpPromise;
  }

  private async runPump(): Promise<void> {
    while (true) {
      if (!this.handlers || this.stopped) return;
      const currentNow = this.now();
      const dueIndex = this.pending.findIndex(
        (job) => job.notBefore <= currentNow,
      );
      if (dueIndex === -1) {
        this.scheduleNextTimer();
        return;
      }
      const [job] = this.pending.splice(dueIndex, 1);
      if (!job) continue;
      if (job.kind === "inbound") {
        await this.handlers.onInbound(job.message as InboundChannelMessage);
      } else {
        await this.handlers.onOutbound(job.message as OutboundChannelMessage);
      }
      job.processedAt = this.now();
      this.processed.push(job);
    }
  }

  private scheduleNextTimer(): void {
    if (
      !this.honorDelays ||
      !this.handlers ||
      this.stopped ||
      this.pending.length === 0
    ) {
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    let earliest = Number.POSITIVE_INFINITY;
    for (const job of this.pending) {
      if (job.notBefore < earliest) earliest = job.notBefore;
    }
    if (!Number.isFinite(earliest)) return;
    const waitMs = Math.max(0, earliest - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.schedulePump().catch(() => undefined);
    }, waitMs);
    this.timer.unref?.();
  }

  /** Processes every pending job immediately, preserving enqueue order. */
  async flush(): Promise<void> {
    if (!this.handlers) {
      throw new Error("InMemoryMessageQueue has no consumers started");
    }
    this.pending.sort((a, b) => a.notBefore - b.notBefore);
    while (this.pending.length > 0) {
      const [job] = this.pending.splice(0, 1);
      if (!job) continue;
      if (job.kind === "inbound") {
        await this.handlers.onInbound(job.message as InboundChannelMessage);
      } else {
        await this.handlers.onOutbound(job.message as OutboundChannelMessage);
      }
      job.processedAt = this.now();
      this.processed.push(job);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.pumpPromise?.catch(() => undefined);
    this.handlers = undefined;
  }

  getInboundJobs(): InMemoryQueueJob<InboundChannelMessage>[] {
    return this.allJobs.filter(
      (job): job is InMemoryQueueJob<InboundChannelMessage> =>
        job.kind === "inbound",
    );
  }

  getOutboundJobs(): InMemoryQueueJob<OutboundChannelMessage>[] {
    return this.allJobs.filter(
      (job): job is InMemoryQueueJob<OutboundChannelMessage> =>
        job.kind === "outbound",
    );
  }

  getPendingJobs(): InMemoryQueueJob<unknown>[] {
    return [...this.pending];
  }

  getProcessedJobs(): InMemoryQueueJob<unknown>[] {
    return [...this.processed];
  }
}
