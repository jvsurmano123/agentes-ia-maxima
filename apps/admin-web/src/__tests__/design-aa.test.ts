import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const design = readFileSync(new URL("../../DESIGN.md", import.meta.url), "utf8");
const pagina = (nome: string) => readFileSync(new URL(`../styles/pages/${nome}.css`, import.meta.url), "utf8");
const PAGINAS = ["governanca", "playground", "whatsapp", "conversas", "admin", "mapa"].map((nome) => [nome, pagina(nome)] as const);

function bloco(seletor: string): string {
  const inicio = css.indexOf(seletor);
  let nivel = 0;
  for (let i = css.indexOf("{", inicio); inicio >= 0 && i < css.length; i += 1) {
    if (css[i] === "{") nivel += 1;
    if (css[i] === "}") nivel -= 1;
    if (nivel === 0) return css.slice(css.indexOf("{", inicio) + 1, i);
  }
  throw new Error(`Bloco não encontrado: ${seletor}`);
}

function variaveis(seletor: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const m of bloco(seletor).matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) vars[`--${m[1]!}`] = m[2]!.trim();
  return vars;
}

function luminancia(hex: string): number {
  const limpo = hex.trim().replace("#", "");
  const completo = limpo.length === 3 ? [...limpo].map((c) => c + c).join("") : limpo;
  if (!/^[0-9a-f]{6}$/i.test(completo)) throw new Error(`Cor inválida: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(completo.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const contraste = (a: string, b: string) => (Math.max(luminancia(a), luminancia(b)) + 0.05) / (Math.min(luminancia(a), luminancia(b)) + 0.05);
const TEMAS = { claro: variaveis(":root {"), escuro: variaveis(':root[data-theme="dark"]') };
const SUPERFICIES = ["--bg-canvas", "--bg-shell", "--bg-subtle", "--bg-muted", "--bg-active", "--bg-input"];
const TEXTOS = ["--text-1", "--text-2", "--text-3", "--accent-text", "--green-text", "--amber-text", "--red-text"];

describe("Admin do Max · contraste WCAG AA e alvos de toque (SAA-32a)", () => {
  it("tokens de texto têm >= 4,5:1 em todas as superfícies nos dois temas", () => {
    for (const [tema, vars] of Object.entries(TEMAS)) {
      for (const token of TEXTOS) for (const sup of SUPERFICIES) {
        const razao = contraste(vars[token]!, vars[sup]!);
        expect(razao, `${tema} ${token} sobre ${sup} = ${razao.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect([TEMAS.claro["--text-3"], TEMAS.escuro["--text-3"]]).toEqual(["#63666d", "#8f9199"]);
  });

  it("botões primário e de perigo mantêm >= 4,5:1 no repouso e no hover", () => {
    for (const [tema, vars] of Object.entries(TEMAS)) {
      for (const [frente, fundo] of [["--accent-foreground", "--accent"], ["--accent-foreground", "--accent-hover"], ["--danger-solid-foreground", "--danger-solid"], ["--danger-solid-foreground", "--danger-solid-hover"]] as const) {
        const razao = contraste(vars[frente]!, vars[fundo]!);
        expect(razao, `${tema} ${frente} sobre ${fundo} = ${razao.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("borda de controle e foco têm >= 3:1; toque garante >= 44 px e campos 16 px", () => {
    for (const [tema, vars] of Object.entries(TEMAS)) for (const sup of SUPERFICIES) {
      expect(contraste(vars["--border-control"]!, vars[sup]!), `${tema} ${sup}`).toBeGreaterThanOrEqual(3);
    }
    expect(bloco(":focus-visible {")).toMatch(/outline:\s*2px solid var\(--accent-text\)[\s\S]*outline-offset:\s*2px/);
    for (const vars of Object.values(TEMAS)) expect(contraste(vars["--accent-text"]!, vars["--bg-canvas"]!)).toBeGreaterThanOrEqual(3);
    const toque = css.slice(css.indexOf("@media (max-width: 820px)"));
    expect(toque).toMatch(/\.btn[^{]*\{[^}]*min-height:\s*44px/);
    expect(toque).toMatch(/\.icon-btn[^{]*\{[^}]*width:\s*44px/);
    expect(toque).toMatch(/\.input,\s*\n?\s*\.select[^{]*\{[^}]*font-size:\s*16px/);
    expect(toque).toMatch(/@media \(max-width: 820px\), \(any-pointer: coarse\)/);
    expect(toque).toMatch(/\.toggle\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px/);
  });

  it("tags, input de tags e chips clicáveis têm alvo >= 44 px e borda de controle usa --border-control", () => {
    const toque = css.slice(css.indexOf("@media (max-width: 820px), (any-pointer: coarse)"));
    expect(toque).toMatch(/\.tag\s*\{[^}]*min-height:\s*44px/);
    expect(toque).toMatch(/\.tag button\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px/);
    expect(toque).toMatch(/\.tag-input input\s*\{[^}]*height:\s*auto;[^}]*min-height:\s*44px/);
    expect(toque).toMatch(/\.chip-select \.chip\s*\{[^}]*min-height:\s*44px;[^}]*min-width:\s*44px/);
    expect(css).toMatch(/\.icon-btn\.is-bordered\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
  });

  it("foco visível >= 3:1 em menus, listas, inspetor, campos e CSS de página", () => {
    expect(bloco(".menu-item:focus-visible {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/);
    expect(bloco(".list-row:focus-visible {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/);
    expect(bloco(".inspector-title-input:focus {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/);
    expect(bloco(".inspector-desc-input:focus {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/);
    expect(bloco(".rule-add input {")).not.toMatch(/outline:\s*none/);
    for (const [nome, fonte] of PAGINAS) expect(fonte, `${nome}: foco com --accent-ring`).not.toMatch(/outline:\s*2px solid var\(--accent-ring\)/);
    const pg = pagina("playground");
    expect(pg).not.toMatch(/\.pg-composer textarea\s*\{[^}]*outline:\s*none/);
    expect(pg).toMatch(/\.pg-composer:focus-within\s*\{[^}]*border-color:\s*var\(--accent\)/);
    expect(pg).toMatch(/\.pg-agent:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent-text\)/);
    expect(pagina("whatsapp")).toMatch(/\.wa-tabela-row:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent-text\)/);
  });

  it("toque cobre alvos de página, campos 16 px, toggle 32x18 com área 44 e contraste de estados", () => {
    const toque = css.slice(css.indexOf("@media (max-width: 820px), (any-pointer: coarse)"));
    expect(bloco(".toggle {")).toMatch(/width:\s*32px;[\s\S]*?height:\s*18px/);
    expect(toque).toMatch(/\.toggle::before\s*\{[^}]*width:\s*32px;[^}]*height:\s*18px/);
    expect(toque).not.toMatch(/\.toggle\s*\{[^}]*min-width/);
    expect(toque).toMatch(/\.collapse-btn[^{]*\.ajuste-voltar[^{]*\{[^}]*width:\s*44px;[^}]*height:\s*44px/);
    for (const seletor of [".list-row", ".rule-input", ".rule-add input", ".wa-search input", ".wa-filter-toggle", ".pg-seg-btn", ".segmented-item", ".xr-tool > summary", ".pp-row-btn", ".pp-head"]) expect(toque, seletor).toMatch(new RegExp(`${seletor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^{]*\\{[^}]*min-height:\\s*44px`));
    for (const campo of [".textarea.is-doc", ".textarea.input-mono", ".rule-input", ".rule-add input", ".inspector-desc-input", ".wa-search input", ".wa-filter-toggle", ".wa-composer textarea", ".wa-notes-panel textarea", ".pg-composer textarea", ".wa-filtros .select"]) expect(toque, `16px ${campo}`).toContain(campo);
    const pg = pagina("playground");
    expect(pg).toMatch(/\.pg-send \.kbd\s*\{[^}]*color:\s*var\(--accent-foreground\)/);
    expect(pg).not.toMatch(/\.pg-send \.kbd\s*\{[^}]*#fff/i);
    expect(pagina("whatsapp")).toMatch(/\.wa-passo\.is-ativo \.wa-passo-num\s*\{[^}]*color:\s*var\(--accent-foreground\)/);
    expect(pagina("admin")).toMatch(/\.chip-select \.chip\s*\{[^}]*border-color:\s*var\(--border-control\)/);
    expect(pagina("admin")).toMatch(/\.chip-select \.chip\[aria-pressed="true"\]\s*\{[^}]*border-color:\s*var\(--accent-text\)/);
    expect(pagina("conversas")).toMatch(/\.wa-search input\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
    expect(pagina("conversas")).toMatch(/\.wa-composer textarea\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
    expect(bloco(".pill-tab.is-active {")).toMatch(/border-color:\s*var\(--border-control\)/);
    expect(bloco(".input:hover,\n.select:hover,\n.textarea:hover {")).toMatch(/border-color:\s*var\(--text-2\)/);
    expect(css).not.toMatch(/\.badge::before/);
    expect(css).not.toMatch(/\.btn \+ \.btn/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });

  it("mini DESIGN.md registra a decisão de marca e as seções 1.1 a 1.8", () => {
    expect(design).toContain("Decisão ratificada pelo dono");
    for (const secao of ["1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8"]) expect(design).toContain(`## ${secao}`);
  });
});
