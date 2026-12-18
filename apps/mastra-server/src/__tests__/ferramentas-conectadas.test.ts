import { describe, expect, it } from "vitest";
import { renderFontesConectadas } from "../agents/factory.js";
import { textoFinal } from "../agents/execution.js";

describe("Orquestrador — fontes de dados conectadas", () => {
  const maxsync = { toolKey: "maxsync_local", nome: "MaxSync", tipo: "mcp_http" as const, capabilities: ["rebanho", "pesagens_gmd"], ativa: true };

  it("lista as fontes ativas da Organização efetiva e manda delegar", () => {
    const txt = renderFontesConectadas(
      [maxsync, { ...maxsync, toolKey: "erp_off", nome: "ERP desligado", ativa: false }, { ...maxsync, toolKey: "gmd", nome: "GMD", tipo: "deterministic" as const }],
      "Fazenda Máxima",
    );
    expect(txt).toContain("Fontes de dados conectadas em Fazenda Máxima (Organização desta resposta)");
    expect(txt).toContain("- MaxSync (`maxsync_local`) — rebanho, pesagens_gmd");
    expect(txt).not.toContain("ERP desligado");
    expect(txt).not.toContain("`gmd`");
    expect(txt).toMatch(/NÃO tem ferramentas de dados/);
    expect(txt).toMatch(/não desmente um dado trazido de outra/);
  });

  it("sem fontes, diz que não há nenhuma — mas continua mandando delegar", () => {
    const txt = renderFontesConectadas([]);
    expect(txt).toContain("Nenhuma Ferramenta Externa ativa.");
    expect(txt).toMatch(/delegue à área certa/);
  });
});

describe("textoFinal — o rascunho escrito antes de delegar não vaza", () => {
  const delega = { toolCalls: [{ payload: { toolName: "agent-dir-experiencia-cliente" } }] };

  it("descarta o texto do passo que delegou e mantém a resposta", () => {
    const out = textoFinal({
      text: "Vou perguntar à área de integrações.Tenho sim, acesso de leitura.",
      steps: [{ text: "Vou perguntar à área de integrações.", ...delega }, { text: "Tenho sim, acesso de leitura.", toolCalls: [] }],
    });
    expect(out).toBe("Tenho sim, acesso de leitura.");
  });

  it("sem delegação, o texto fica exatamente igual (inclusive antes de ferramenta de dados)", () => {
    const original = "Consultando o MaxSync. Última pesagem: lote 3.";
    const out = textoFinal({
      text: original,
      steps: [{ text: "Consultando o MaxSync. ", toolCalls: [{ toolName: "maxsync_local_pesagens" }] }, { text: "Última pesagem: lote 3." }],
    });
    expect(out).toBe(original);
  });

  it("sem passos, usa o texto do Mastra", () => {
    expect(textoFinal({ text: "ok" })).toBe("ok");
  });
});
