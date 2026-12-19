/**
 * Família de modelo e referência "conexão + modelo" (ADR-0014).
 */
import { describe, expect, it } from "vitest";
import {
  familiaDoModelo,
  familiaDoValorDeModelo,
  familiaPeloNome,
  formatarModeloDeConexao,
  isCrossModelIndependent,
  lerModeloDeConexao,
  modelFamilyOf,
} from "../index.js";

const CONEXAO = "1e2d3c4b-5a69-4788-9a6b-5c4d3e2f1a0b";

describe("referência conexão + modelo", () => {
  it("formata e lê `conexao:<id>/<modelo>`, inclusive modelo com barra", () => {
    const valor = formatarModeloDeConexao({ conexaoId: CONEXAO, modelo: "meta-llama/llama-4-scout-17b-16e-instruct" });
    expect(valor).toBe(`conexao:${CONEXAO}/meta-llama/llama-4-scout-17b-16e-instruct`);
    expect(lerModeloDeConexao(valor)).toEqual({ conexaoId: CONEXAO, modelo: "meta-llama/llama-4-scout-17b-16e-instruct" });
  });

  it("ids do Model Router e valores malformados não são referência de conexão", () => {
    expect(lerModeloDeConexao("anthropic/claude-sonnet-5-5")).toBeNull();
    expect(lerModeloDeConexao("conexao:")).toBeNull();
    expect(lerModeloDeConexao(`conexao:${CONEXAO}`)).toBeNull();
    expect(lerModeloDeConexao(`conexao:${CONEXAO}/`)).toBeNull();
    expect(lerModeloDeConexao(null)).toBeNull();
  });
});

describe("família de modelo", () => {
  it("o nome do modelo manda: Groq e Compatível com OpenAI hospedam vários fabricantes", () => {
    expect(familiaDoModelo("groq", "llama-3.3-70b-versatile")).toBe("meta");
    expect(familiaDoModelo("groq", "openai/gpt-oss-120b")).toBe("openai");
    expect(familiaDoModelo("groq", "moonshotai/kimi-k2-instruct")).toBe("moonshot");
    expect(familiaDoModelo("groq", "qwen/qwen3-32b")).toBe("qwen");
    expect(familiaDoModelo("openai_compativel", "deepseek-r1-distill")).toBe("deepseek");
    expect(familiaDoModelo("anthropic", "claude-opus-5-5")).toBe("anthropic");
    expect(familiaDoModelo("google", "gemini-3.1-pro-preview")).toBe("google");
    expect(familiaDoModelo("openai", "o3")).toBe("openai");
    expect(familiaDoModelo("openai", "o4-mini")).toBe("openai");
  });

  it("sem nome conhecido vale o dono do tipo; em Groq/Compatível, a própria conexão (lado seguro)", () => {
    expect(familiaDoModelo("anthropic", "modelo-futuro")).toBe("anthropic");
    expect(familiaDoModelo("openai_compativel", "modelo-interno", CONEXAO)).toBe(`conexao:${CONEXAO}`);
    expect(familiaDoModelo("groq", "allam-2-7b")).toBe("groq");
    expect(familiaPeloNome("allam-2-7b")).toBeNull();
  });

  it("nomes que lembram a OpenAI não confundem outros fabricantes", () => {
    expect(familiaPeloNome("claude-opus-5-5")).toBe("anthropic");
    expect(familiaPeloNome("gemma-3n-e4b-it")).toBe("google");
    expect(familiaPeloNome("llama-3.1-8b-instant")).toBe("meta");
  });

  it("valor de modelo do agente: Model Router (com gateway) ou referência de conexão", () => {
    expect(familiaDoValorDeModelo("anthropic/claude-sonnet-5-5")).toBe("anthropic");
    expect(familiaDoValorDeModelo("google/gemini-3.1-pro-preview")).toBe("google");
    expect(familiaDoValorDeModelo("openrouter/anthropic/claude-sonnet-5-5")).toBe("anthropic");
    expect(familiaDoValorDeModelo("groq/llama-3.3-70b-versatile")).toBe("meta");
    expect(familiaDoValorDeModelo("claude-haiku-5-5")).toBe("anthropic");
    expect(familiaDoValorDeModelo(`conexao:${CONEXAO}/llama-3.3-70b-versatile`)).toBe("meta");
    expect(familiaDoValorDeModelo(`conexao:${CONEXAO}/modelo-interno`)).toBe(`conexao:${CONEXAO}`);
    expect(familiaDoValorDeModelo("")).toBe("");
    expect(modelFamilyOf(`conexao:${CONEXAO}/gemini-3.1-pro-preview`)).toBe("google");
  });

  it("regra Cross-Model com modelos da Central de IA", () => {
    expect(isCrossModelIndependent(`conexao:${CONEXAO}/claude-sonnet-5-5`, "google/gemini-3.1-pro-preview")).toBe(true);
    expect(isCrossModelIndependent(`conexao:${CONEXAO}/claude-sonnet-5-5`, "anthropic/claude-opus-5-5")).toBe(false);
    expect(isCrossModelIndependent("groq/llama-3.3-70b-versatile", `conexao:${CONEXAO}/llama-4-maverick`)).toBe(false);
  });
});
