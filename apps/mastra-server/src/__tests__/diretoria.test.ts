import { describe, expect, it } from "vitest";
import { AGENT_CATALOG } from "../hierarchy/catalog.js";
import { resolverDiretorias } from "../hierarchy/diretoria.js";
import { IDENTIDADES } from "../hierarchy/identidades.js";

describe("resolverDiretorias", () => {
  it("usa a Diretoria da identidade canônica", () => {
    const d = resolverDiretorias(AGENT_CATALOG, IDENTIDADES);
    expect(d.get("orquestrador")).toBe("Estrutural");
    expect(d.get("dir-financeiro-controladoria")).toBe("Máxima — Diretoria de Operações");
    expect(d.get("max-caixa-orcamento")).toBe("Máxima — Diretoria de Operações");
    expect(d.get("dir-comercial-crescimento")).toBe("Máxima — Diretoria de Expansão");
  });

  it("todo agente canônico tem uma Diretoria conhecida", () => {
    const d = resolverDiretorias(AGENT_CATALOG, IDENTIDADES);
    for (const agente of AGENT_CATALOG) expect(d.get(agente.id)).not.toBe("Outros");
  });

  it("customizado herda a Diretoria do Diretor; sem Diretor com identidade vira Outros", () => {
    const agentes = [
      { id: "dir-financeiro-controladoria", parentDirectorId: null },
      { id: "custom-especialista", parentDirectorId: "dir-financeiro-controladoria" },
      { id: "dir-custom", parentDirectorId: null },
      { id: "custom-sob-custom", parentDirectorId: "dir-custom" },
      { id: "custom-orfao", parentDirectorId: "nao-existe" },
    ];
    const d = resolverDiretorias(agentes, IDENTIDADES);
    expect(d.get("custom-especialista")).toBe("Máxima — Diretoria de Operações");
    expect(d.get("dir-custom")).toBe("Outros");
    expect(d.get("custom-sob-custom")).toBe("Outros");
    expect(d.get("custom-orfao")).toBe("Outros");
  });
});
