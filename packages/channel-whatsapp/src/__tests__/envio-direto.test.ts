/** Envio direto das rotinas (ADR-0024): uma tentativa só, com a resposta do provedor. */
import { describe, expect, it, vi } from "vitest";
import { WhatsAppChannelAdapter } from "../adapter.js";
import { InMemoryChannelDriver } from "../drivers/in-memory.js";
import { InMemoryMessageQueue } from "../queue.js";

const TELEFONE = "5565999990000";
const mensagem = { sessionId: "maxima-fazendas", chatId: `${TELEFONE}@c.us`, text: "Oi", correlationId: "corr-1" };

function montar(options: Partial<ConstructorParameters<typeof WhatsAppChannelAdapter>[0]> = {}) {
  const sessions = { "maxima-fazendas": "farm" } as const;
  const driver = new InMemoryChannelDriver({ sessions });
  const queue = new InMemoryMessageQueue();
  return { driver, queue, canal: new WhatsAppChannelAdapter({ driver, queue, sessions, random: () => 0, ...options }) };
}

describe("sendNow", () => {
  it("entrega sem passar pela fila", async () => {
    const { driver, queue, canal } = montar();
    await canal.sendNow(mensagem, { espacar: false });
    expect(driver.getSentMessages()).toMatchObject([{ text: "Oi" }]);
    expect(queue.getOutboundJobs()).toEqual([]);
  });

  it("falha do provedor chega a quem chamou, mascarada, e não é repetida", async () => {
    const { driver, canal } = montar();
    const enviar = vi.spyOn(driver, "sendMessage").mockRejectedValue(new Error(`sem resposta para ${TELEFONE}@c.us`));
    const erro = await canal.sendNow(mensagem, { espacar: false }).catch((e: Error) => e);
    expect(erro).toMatchObject({ correlationId: "corr-1" });
    expect(String(erro)).not.toContain(TELEFONE);
    expect(enviar).toHaveBeenCalledOnce();
  });

  it("confere a permissão depois do espaçamento; se ela cair, nada sai", async () => {
    vi.useFakeTimers();
    try {
      const { driver, canal } = montar();
      const conferir = vi.fn(async () => {
        throw new Error("a rotina mudou");
      });
      const envio = expect(canal.sendNow(mensagem, { antesDeEnviar: conferir })).rejects.toThrow("a rotina mudou");
      await vi.advanceTimersByTimeAsync(100);
      expect(conferir).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10_000);
      await envio;
      expect(driver.getSentMessages()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("segue o ritmo do número: a segunda mensagem espera o intervalo mínimo do perfil", async () => {
    vi.useFakeTimers();
    try {
      const { driver, canal } = montar();
      const envios = Promise.all([canal.sendNow(mensagem), canal.sendNow(mensagem)]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(driver.getSentMessages()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(driver.getSentMessages()).toHaveLength(2);
      await envios;
    } finally {
      vi.useRealTimers();
    }
  });

  it("descobre no cadastro a sessão criada por outra instância; desconhecida é recusada", async () => {
    const { driver, canal } = montar({ sessions: {}, onEnsureSession: (id) => (id === "maxima-fazendas" ? "farm" : null) });
    await canal.sendNow(mensagem, { espacar: false });
    expect(driver.getSentMessages()).toHaveLength(1);
    await expect(canal.sendNow({ ...mensagem, sessionId: "outra" }, { espacar: false })).rejects.toThrow("Unknown WhatsApp session");
  });
});
