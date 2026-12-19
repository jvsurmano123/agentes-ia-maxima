import type { InboundChannelMessage, SessionRiskProfile } from "./types.js";

/**
 * Anti-ban pacing tunables for one isolated session risk profile.
 * Values are intentionally conservative for external-facing profiles.
 */
export interface PacingProfileConfig {
  /** Minimum delay between two outbound messages on the same session. */
  minDelayMs: number;
  /** Random jitter added on top of the minimum inter-message delay. */
  jitterMs: number;
  /** Sliding-window cap of outbound messages in any 60 second window. */
  maxMessagesPerMinute: number;
  /** Simulated typing speed in characters per second. */
  typingCharsPerSecond: number;
  /** Floor for simulated typing delay. */
  minTypingDelayMs: number;
  /** Ceiling for simulated typing delay. */
  maxTypingDelayMs: number;
}

export type PacingOverrides = Partial<
  Record<SessionRiskProfile, Partial<PacingProfileConfig>>
>;

export const WINDOW_MS = 60_000;

export const DEFAULT_PACING_PROFILES: Readonly<
  Record<SessionRiskProfile, PacingProfileConfig>
> = {
  internal: {
    minDelayMs: 1_200,
    jitterMs: 500,
    maxMessagesPerMinute: 20,
    typingCharsPerSecond: 25,
    minTypingDelayMs: 400,
    maxTypingDelayMs: 4_000,
  },
  farm: {
    minDelayMs: 2_500,
    jitterMs: 1_500,
    maxMessagesPerMinute: 10,
    typingCharsPerSecond: 15,
    minTypingDelayMs: 800,
    maxTypingDelayMs: 7_000,
  },
  commercial: {
    minDelayMs: 3_500,
    jitterMs: 2_000,
    maxMessagesPerMinute: 8,
    typingCharsPerSecond: 12,
    minTypingDelayMs: 1_000,
    maxTypingDelayMs: 9_000,
  },
};

export interface GroupTriggerContext {
  /** Set by an upstream scheduler when an explicit POP run was requested. */
  explicitPopEvent?: boolean;
  /** Optional additional bot identifiers used for mention detection. */
  botMentionIds?: readonly string[];
}

/** Recognizes the explicit `/pop` or `!pop` group command. */
export const EXPLICIT_POP_COMMAND_PATTERN = /^\s*[!/]pop(?:\s|$)/i;

/**
 * Chamada pelo nome (ADR-0015): a mensagem começa com "Max" (ou "@Max"), opcionalmente depois de
 * uma saudação ("Oi, Max", "Bom dia Max"). Aplicada ao texto sem acentos; "Máxima…" não chama.
 */
export const MAX_NAME_TRIGGER_PATTERN =
  /^\s*(?:(?:oi|ola|ei|e ai|fala|bom dia|boa tarde|boa noite)[\s,!.]*)?@?max\b/i;

/** Verdadeiro quando a mensagem chama o Max pelo nome. */
export function callsMaxByName(text: string): boolean {
  const semAcentos = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return MAX_NAME_TRIGGER_PATTERN.test(semAcentos);
}

/**
 * Selective group trigger filter: answer @mentions, replies to the bot, calls
 * by name ("Max, …") and explicit POP events; the rest is group context.
 */
export function shouldProcessGroupMessage(
  message: Pick<
    InboundChannelMessage,
    "isGroup" | "mentionsBot" | "isReplyToBot" | "text"
  >,
  context: GroupTriggerContext = {},
): boolean {
  if (!message.isGroup) {
    return true;
  }
  if (message.mentionsBot || message.isReplyToBot) {
    return true;
  }
  if (context.explicitPopEvent) {
    return true;
  }
  if (EXPLICIT_POP_COMMAND_PATTERN.test(message.text)) {
    return true;
  }
  if (callsMaxByName(message.text)) {
    return true;
  }
  if (context.botMentionIds && context.botMentionIds.length > 0) {
    const text = message.text.toLowerCase();
    for (const id of context.botMentionIds) {
      const normalized = id.trim().toLowerCase();
      if (!normalized) continue;
      if (text.includes(`@${normalized}`) || text.includes(normalized)) {
        return true;
      }
    }
  }
  return false;
}

export interface PacingPlanInput {
  riskProfile: SessionRiskProfile;
  textLength: number;
  /** Timestamps (ms) of already scheduled outbound messages for the session. */
  scheduledTimestamps: readonly number[];
  now: number;
  random?: () => number;
}

export interface PacingPlan {
  /** Absolute epoch ms when the message may be delivered. */
  scheduledAt: number;
  /** Delay from `now` until `scheduledAt`, in ms. */
  delayMs: number;
  /** Simulated typing delay component in ms. */
  typingDelayMs: number;
  /** Minimum inter-message spacing component in ms. */
  interMessageDelayMs: number;
  /** Extra delay imposed by the per-minute rate cap, in ms. */
  rateLimitDelayMs: number;
  /** Whether the per-minute cap pushed the schedule forward. */
  rateLimited: boolean;
}

function mergeProfile(
  base: PacingProfileConfig,
  override: Partial<PacingProfileConfig> | undefined,
): PacingProfileConfig {
  return {
    minDelayMs: override?.minDelayMs ?? base.minDelayMs,
    jitterMs: override?.jitterMs ?? base.jitterMs,
    maxMessagesPerMinute:
      override?.maxMessagesPerMinute ?? base.maxMessagesPerMinute,
    typingCharsPerSecond:
      override?.typingCharsPerSecond ?? base.typingCharsPerSecond,
    minTypingDelayMs: override?.minTypingDelayMs ?? base.minTypingDelayMs,
    maxTypingDelayMs: override?.maxTypingDelayMs ?? base.maxTypingDelayMs,
  };
}

export class PacingPolicy {
  private readonly profiles: Record<SessionRiskProfile, PacingProfileConfig>;

  constructor(overrides: PacingOverrides = {}) {
    this.profiles = {
      internal: mergeProfile(
        DEFAULT_PACING_PROFILES.internal,
        overrides.internal,
      ),
      farm: mergeProfile(DEFAULT_PACING_PROFILES.farm, overrides.farm),
      commercial: mergeProfile(
        DEFAULT_PACING_PROFILES.commercial,
        overrides.commercial,
      ),
    };
  }

  getConfig(riskProfile: SessionRiskProfile): PacingProfileConfig {
    return this.profiles[riskProfile];
  }

  /** Minimum inter-message delay plus random jitter. */
  computeInterMessageDelay(
    riskProfile: SessionRiskProfile,
    random: () => number = Math.random,
  ): number {
    const config = this.profiles[riskProfile];
    const jitter = Math.floor(random() * (config.jitterMs + 1));
    return config.minDelayMs + jitter;
  }

  /** Simulated typing delay derived from text length, clamped per profile. */
  computeTypingDelay(
    riskProfile: SessionRiskProfile,
    textLength: number,
    random: () => number = Math.random,
  ): number {
    const config = this.profiles[riskProfile];
    const safeLength = Math.max(0, textLength);
    const raw =
      (safeLength / config.typingCharsPerSecond) * 1_000 +
      Math.floor(random() * 150);
    return Math.min(
      config.maxTypingDelayMs,
      Math.max(config.minTypingDelayMs, Math.ceil(raw)),
    );
  }

  /**
   * Returns 0 when sending at `at` is within the rate cap, otherwise the ms to
   * wait before the next slot opens.
   */
  getRateLimitDelay(
    riskProfile: SessionRiskProfile,
    timestamps: readonly number[],
    at: number,
  ): number {
    const config = this.profiles[riskProfile];
    const windowStart = at - WINDOW_MS;
    const inWindow = timestamps
      .filter((timestamp) => timestamp > windowStart && timestamp <= at)
      .sort((a, b) => a - b);
    if (inWindow.length < config.maxMessagesPerMinute) {
      return 0;
    }
    const overflowIndex = inWindow.length - config.maxMessagesPerMinute;
    const blocker = inWindow[overflowIndex];
    if (blocker === undefined) return 0;
    return Math.max(0, blocker + WINDOW_MS + 1 - at);
  }

  /**
   * Plans the next outbound send for a session, combining typing simulation,
   * minimum inter-message spacing, and the per-minute rate cap.
   */
  planNextSend(input: PacingPlanInput): PacingPlan {
    const random = input.random ?? Math.random;
    const config = this.profiles[input.riskProfile];
    const timestamps = [...input.scheduledTimestamps].sort((a, b) => a - b);

    const typingDelayMs = this.computeTypingDelay(
      input.riskProfile,
      input.textLength,
      random,
    );
    const interMessageDelayMs =
      timestamps.length > 0
        ? this.computeInterMessageDelay(input.riskProfile, random)
        : 0;

    let scheduledAt = input.now + typingDelayMs;
    if (timestamps.length > 0) {
      const last = timestamps[timestamps.length - 1];
      if (last !== undefined) {
        scheduledAt = Math.max(scheduledAt, last + interMessageDelayMs);
      }
    }

    const baseScheduledAt = scheduledAt;
    let guard = 0;
    while (guard < 10_000) {
      const windowStart = scheduledAt - WINDOW_MS;
      const inWindow = timestamps.filter(
        (timestamp) => timestamp > windowStart && timestamp <= scheduledAt,
      );
      if (inWindow.length < config.maxMessagesPerMinute) {
        break;
      }
      const overflowIndex = inWindow.length - config.maxMessagesPerMinute;
      const blocker = inWindow[overflowIndex];
      if (blocker === undefined) break;
      scheduledAt = Math.max(scheduledAt, blocker + WINDOW_MS + 1);
      guard += 1;
    }

    const rateLimitDelayMs = Math.max(0, scheduledAt - baseScheduledAt);

    return {
      scheduledAt,
      delayMs: Math.max(0, scheduledAt - input.now),
      typingDelayMs,
      interMessageDelayMs,
      rateLimitDelayMs,
      rateLimited: rateLimitDelayMs > 0,
    };
  }

  shouldProcessGroupMessage(
    message: Pick<
      InboundChannelMessage,
      "isGroup" | "mentionsBot" | "isReplyToBot" | "text"
    >,
    context?: GroupTriggerContext,
  ): boolean {
    return shouldProcessGroupMessage(message, context);
  }
}
