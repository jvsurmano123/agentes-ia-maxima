import type { EffectiveAgent } from "@maxima/shared-types";
import { describe, expect, it } from "vitest";
import { acharCaminho, criarMalha } from "../lib/escritorio/caminho";
import { ID_MAX, montarPlanta, type Retangulo } from "../lib/escritorio/planta";
import { getPreviewAgentesEfetivos, PREVIEW_ORG_MAXIMA_ID } from "../lib/preview-data";

const todos = getPreviewAgentesEfetivos(PREVIEW_ORG_MAXIMA_ID);
const equipe = (nome: "maxima" | "fazenda"): EffectiveAgent[] =>
  todos.filter(
    (a) =>
      a.tier === 0 ||
      (nome === "maxima" ? a.diretoria?.startsWith("Máxima") : a.diretoria === "Fazenda" || a.diretoria === "Ponte B2B"),
  );
const cruza = (a: Retangulo, b: Retangulo) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.01 && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - 0.01;

describe.each([
  ["Máxima", equipe("maxima")],
  ["fazenda", equipe("fazenda")],
  ["catálogo inteiro", todos],
  ["só o Max", todos.filter((a) => a.id === ID_MAX)],
])("Planta do escritório — %s", (_nome, agentes) => {
  const planta = montarPlanta(agentes);

  it("dá um lugar a cada agente e uma sala a cada Diretor, sem sobrepor nada", () => {
    expect(planta.lugares.map((l) => l.agenteId).sort()).toEqual(agentes.map((a) => a.id).sort());
    for (const a of agentes) {
      const lugar = planta.lugares.find((l) => l.agenteId === a.id)!;
      if (a.tier === 2) expect(lugar.salaId).toBe(a.parentDirectorId);
    }
    for (const [i, s] of planta.salas.entries()) {
      for (const outra of planta.salas.slice(i + 1)) expect(cruza(s, outra), `${s.nome} × ${outra.nome}`).toBe(false);
      expect(Math.abs(s.x) + s.w / 2).toBeLessThanOrEqual(planta.largura / 2);
      expect(Math.abs(s.z) + s.d / 2).toBeLessThanOrEqual(planta.profundidade / 2);
    }
    const solidos = planta.moveis.filter((m) => !m.atravessavel && m.tipo !== "vidro");
    for (const [i, m] of solidos.entries())
      for (const n of solidos.slice(i + 1)) expect(cruza(m, n), `${m.tipo} × ${n.tipo}`).toBe(false);
  });

  it("todo agente chega à mesa do Max, aos dados, ao cálculo, à reunião e ao café", () => {
    const malha = criarMalha(planta);
    const { servidores, calculo, reuniao, recepcao, descanso } = planta.pontos;
    const max = planta.lugares.find((l) => l.agenteId === ID_MAX)!;
    for (const destino of [max.acesso, servidores, calculo, reuniao, recepcao, ...descanso]) {
      for (const lugar of planta.lugares) expect(acharCaminho(malha, lugar.acesso, destino), `${lugar.nome}`).not.toBeNull();
    }
  });
});
