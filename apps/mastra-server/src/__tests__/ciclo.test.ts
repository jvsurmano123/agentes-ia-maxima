/** O relógio trata prazos de liberação e mensagens que esperam antes das rotinas, mesmo com elas desligadas. */
import { randomBytes } from "node:crypto";
import { InMemoryGovernanceStore, type TrabalhoDeEnvio, type TrabalhoDoRelogio } from "@maxima/governance-db";
import { describe, expect, it, vi } from "vitest";
import { tratarEsperas } from "../scheduler/ciclo.js";
import { criarTickHandler, ROTA_TICK } from "../scheduler/tick.js";

const SEGREDO = "segredo-do-agendador-de-teste";
const AGORA = () => new Date("2099-12-17T12:05:00Z");

async function montar(slugs = ["org-a", "org-b"]) {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now: AGORA });
  const ids: string[] = [];
  for (const slug of slugs) ids.push((await store.createOrganizacao({ slug, nome: slug, tipo: "cliente" })).id);
  return { store, ids };
}

const envios = (patch: Partial<Record<keyof TrabalhoDeEnvio, unknown>>) => ({ adiadas: [], aRepetir: [], vencidas: 0, ...patch }) as TrabalhoDeEnvio;

describe("esperas do ciclo", () => {
  it("vai de prazo a repetição a adiada em todas as Organizações, e o erro de uma não para as outras", async () => {
    const { store, ids } = await montar();
    vi.spyOn(store.envios, "trabalhoDeEnvio").mockResolvedValue(envios({ adiadas: [{}] }));
    const passos: string[] = [];
    const nome = (id: string) => (id === ids[0] ? "a" : "b");
    const contagem = { enviadas: 0, falhas: 0, bloqueadas: 0, restantes: 0 };
    const erros: unknown[] = [];
    await tratarEsperas(
      {
        store,
        now: AGORA,
        onError: (e) => erros.push(e),
        prazos: async (o) => {
          passos.push(`prazo ${nome(o)}`);
          if (o === ids[0]) throw new Error("caiu");
        },
        porteiro: {
          repetirRecusadas: async (o) => (passos.push(`repete ${nome(o)}`), contagem),
          sairAdiadas: async (o) => (passos.push(`adiada ${nome(o)}`), contagem),
        },
      },
      ids,
      () => true,
    );
    expect(passos).toEqual(["prazo a", "prazo b", "repete a", "repete b", "adiada a", "adiada b"]);
    expect(erros).toHaveLength(1);
  });

  it("sem tempo, nada novo começa", async () => {
    const { store, ids } = await montar();
    vi.spyOn(store.envios, "trabalhoDeEnvio").mockResolvedValue(envios({ aRepetir: [{}] }));
    const nunca = vi.fn();
    await tratarEsperas({ store, now: AGORA, prazos: nunca, porteiro: { repetirRecusadas: nunca, sairAdiadas: nunca } }, ids, () => false);
    expect(nunca).not.toHaveBeenCalled();
  });
});

describe("tick com as rotinas desligadas", () => {
  async function chamar(store: InMemoryGovernanceStore) {
    const tick = vi.fn(async () => []);
    const handler = criarTickHandler({
      segredo: () => SEGREDO,
      config: () => ({ rotinasModo: "desligado", databaseUrl: undefined, encryptionKey: "x" }),
      store: () => store,
      runtime: async () => ({ cron: { tick } }),
      now: AGORA,
      log: () => undefined,
    });
    const res = await handler(new Request(`https://max.test${ROTA_TICK}`, { headers: { authorization: `Bearer ${SEGREDO}` } }));
    return { corpo: (await res.json()) as Record<string, unknown>, tick };
  }

  it.each([
    ["só há adiada na hora", envios({ adiadas: [{}] }), []],
    ["só há prazo de liberação", envios({}), [{ tipo: "lembrete" }] as unknown as TrabalhoDoRelogio[]],
    ["só há entrega recusada a repetir", envios({ aRepetir: [{}] }), []],
  ])("acorda quando %s", async (_nome, deEnvio, prazos) => {
    const { store } = await montar(["org-a"]);
    vi.spyOn(store.envios, "trabalhoDeEnvio").mockResolvedValue(deEnvio);
    vi.spyOn(store.liberacao, "trabalhoDoRelogio").mockResolvedValue(prazos);
    const { corpo, tick } = await chamar(store);
    expect(corpo).toMatchObject({ ok: true, devidas: 0, esperas: 1 });
    expect(tick).toHaveBeenCalledOnce();
  });

  it("acorda quando há pedido de ação aberto, para conferir se o gestor ainda responde", async () => {
    const { store } = await montar(["org-a"]);
    vi.spyOn(store.acoes, "listarPedidos").mockResolvedValue([{}] as never);
    expect((await chamar(store)).corpo).toMatchObject({ esperas: 1 });
  });

  it("entrega parada se encerra só com o banco, sem acordar", async () => {
    const { store } = await montar(["org-a"]);
    vi.spyOn(store.envios, "trabalhoDeEnvio").mockResolvedValue(envios({ vencidas: 2 }));
    const encerrar = vi.spyOn(store.envios, "encerrarEntregasVencidas");
    const expirar = vi.spyOn(store.envios, "expirarAdiadas");
    const { corpo, tick } = await chamar(store);
    expect(corpo).toMatchObject({ esperas: 0 });
    expect(encerrar).toHaveBeenCalledOnce();
    expect(expirar).toHaveBeenCalledOnce();
    expect(tick).not.toHaveBeenCalled();
  });
});
