import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LiberacaoResumo } from "@maxima/shared-types";
import { dados } from "../../prova/saa-257-dados.mjs";
import { ItemLiberacao } from "../components/liberacoes/PartesLiberacao";
import { SITUACOES } from "../lib/liberacoes";
const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
const design = readFileSync(new URL("../../DESIGN.md", import.meta.url), "utf8");
const pagina = (nome: string) => readFileSync(new URL(`../styles/pages/${nome}.css`, import.meta.url), "utf8");
const PAGINAS = ["governanca", "playground", "whatsapp", "conversas", "admin", "mapa", "liberacoes"].map((nome) => [nome, pagina(nome)] as const);
type Decl = readonly [string, string];
type Regra = { readonly sel: string; readonly decls: ReadonlyArray<Decl>; readonly media: string; readonly ordem: number };
function lerRegras(fonte: string, ordemInicial: number): Regra[] {
  const regras: Regra[] = []; let ordem = ordemInicial;
  const ler = (trecho: string, media: string) => {
    const limpo = trecho.replace(/\/\*[\s\S]*?\*\//g, ""); let pos = 0;
    for (;;) {
      const abre = limpo.indexOf("{", pos); if (abre < 0) return;
      let nivel = 1, fim = abre + 1;
      while (nivel > 0) { if (limpo[fim] === "{") nivel += 1; else if (limpo[fim] === "}") nivel -= 1; fim += 1; }
      const cab = limpo.slice(pos, abre).trim(), corpo = limpo.slice(abre + 1, fim - 1);
      if (cab.startsWith("@media")) ler(corpo, [media, cab.slice(6).trim()].filter(Boolean).join(" and "));
      else if (!cab.startsWith("@")) { const decls = corpo.split(";").map((d) => { const i = d.indexOf(":"); return i < 0 ? null : ([d.slice(0, i).trim(), d.slice(i + 1).trim()] as const); }).filter((d): d is Decl => d !== null); for (const sel of cab.split(",")) regras.push({ sel: sel.trim(), decls, media, ordem: ordem++ }); }
      pos = fim;
    }
  };
  ler(fonte.replace(/@import[^;]+;/g, ""), ""); return regras;
}
const REGRAS: Regra[] = [];
for (const [, nome] of css.matchAll(/@import "\.\.\/styles\/pages\/([a-z]+)\.css";/g)) REGRAS.push(...lerRegras(pagina(nome ?? ""), REGRAS.length));
REGRAS.push(...lerRegras(css, REGRAS.length));
function mediaVale(media: string, largura: number, coarse: boolean): boolean {
  if (media === "") return true;
  return media.split(",").some((parte) => parte.trim().split(/\s+and\s+/).every((cond) => { if (/\((any-)?pointer:\s*coarse\)/.test(cond)) return coarse; const m = /\((max|min)-width:\s*(\d+)px\)/.exec(cond); return m !== null && (m[1] === "max" ? largura <= Number(m[2]) : largura >= Number(m[2])); }));
}
function especificidade(sel: string): [number, number, number] {
  const limpo = sel.replace(/::[a-z-]+/g, "");
  return [(limpo.match(/#[a-z0-9_-]+/gi) ?? []).length, (limpo.match(/\.[a-z0-9_-]+|\[[^\]]+\]|:[a-z-]+(\([^)]*\))?/gi) ?? []).length, (limpo.match(/(?:^|[\s>+~])[a-z][a-z0-9-]*/gi) ?? []).length];
}
function vencedor(alvos: ReadonlyArray<string>, propriedade: string, largura: number, coarse: boolean): string {
  const conjunto = new Set(alvos); let melhor: { readonly valor: string; readonly spec: [number, number, number]; readonly ordem: number } | undefined;
  for (const r of REGRAS) {
    if (!conjunto.has(r.sel) || !mediaVale(r.media, largura, coarse)) continue;
    const spec = especificidade(r.sel);
    for (const [prop, valor] of r.decls) if (prop === propriedade) {
      const cmp = melhor === undefined ? 1 : spec[0] - melhor.spec[0] || spec[1] - melhor.spec[1] || spec[2] - melhor.spec[2] || r.ordem - melhor.ordem;
      if (cmp > 0) melhor = { valor, spec, ordem: r.ordem };
    }
  }
  if (melhor === undefined) throw new Error(`Sem ${propriedade} para ${alvos.join(" / ")}`);
  return melhor.valor;
}
const resolver = (valor: string, vars: Record<string, string>) => valor.replace(/var\((--[a-z0-9-]+)\)/g, (_, n: string) => vars[n] ?? "");
function bloco(seletor: string): string {
  const inicio = css.indexOf(seletor), abre = css.indexOf("{", inicio); let nivel = 0;
  for (let i = abre; inicio >= 0 && i < css.length; i += 1) { if (css[i] === "{") nivel += 1; if (css[i] === "}") nivel -= 1; if (nivel === 0) return css.slice(abre + 1, i); }
  throw new Error(`Bloco não encontrado: ${seletor}`);
}
function variaveis(seletor: string): Record<string, string> {
  const vars: Record<string, string> = {}; for (const m of bloco(seletor).matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) vars[`--${m[1]!}`] = m[2]!.trim(); return vars;
}
function luminancia(hex: string): number {
  const limpo = hex.trim().replace("#", ""), completo = limpo.length === 3 ? [...limpo].map((c) => c + c).join("") : limpo;
  if (!/^[0-9a-f]{6}$/i.test(completo)) throw new Error(`Cor inválida: ${hex}`);
  const [r, g, b] = [0, 2, 4].map((i) => { const c = parseInt(completo.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contraste = (a: string, b: string) => (Math.max(luminancia(a), luminancia(b)) + 0.05) / (Math.min(luminancia(a), luminancia(b)) + 0.05);
const TEMAS = { claro: variaveis(":root {"), escuro: variaveis(':root[data-theme="dark"]') };
const SUPERFICIES = ["--bg-canvas", "--bg-shell", "--bg-subtle", "--bg-muted", "--bg-active", "--bg-input"];
const TEXTOS = ["--text-1", "--text-2", "--text-3", "--accent-text", "--green-text", "--amber-text", "--red-text"];
describe("Admin do Max · contraste WCAG AA e alvos de toque (SAA-32a)", () => {
  it("tokens de texto têm >= 4,5:1 em todas as superfícies nos dois temas", () => {
    for (const [tema, vars] of Object.entries(TEMAS)) for (const token of TEXTOS) for (const sup of SUPERFICIES) {
      const razao = contraste(vars[token]!, vars[sup]!);
      expect(razao, `${tema} ${token} sobre ${sup} = ${razao.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
    expect([TEMAS.claro["--text-3"], TEMAS.escuro["--text-3"]]).toEqual(["#63666d", "#8f9199"]);
  });
  it("botões primário e de perigo mantêm >= 4,5:1 no repouso e no hover", () => {
    for (const [tema, vars] of Object.entries(TEMAS)) for (const [frente, fundo] of [["--accent-foreground", "--accent"], ["--accent-foreground", "--accent-hover"], ["--danger-solid-foreground", "--danger-solid"], ["--danger-solid-foreground", "--danger-solid-hover"]] as const) {
      const razao = contraste(vars[frente]!, vars[fundo]!);
      expect(razao, `${tema} ${frente} sobre ${fundo} = ${razao.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("borda de controle e foco têm >= 3:1; toque garante >= 44 px e campos 16 px", () => {
    for (const [tema, vars] of Object.entries(TEMAS)) for (const sup of SUPERFICIES) expect(contraste(vars["--border-control"]!, vars[sup]!), `${tema} ${sup}`).toBeGreaterThanOrEqual(3);
    expect(bloco(":focus-visible {")).toMatch(/outline:\s*2px solid var\(--accent-text\)[\s\S]*outline-offset:\s*2px/);
    for (const vars of Object.values(TEMAS)) expect(contraste(vars["--accent-text"]!, vars["--bg-canvas"]!)).toBeGreaterThanOrEqual(3);
    expect([vencedor([".btn"], "min-height", 500, true), vencedor([".icon-btn"], "width", 500, true), vencedor([".input", ".select"], "font-size", 500, true)]).toEqual(["44px", "44px", "16px"]);
    expect([vencedor([".toggle"], "width", 500, true), vencedor([".toggle"], "height", 500, true)]).toEqual(["44px", "44px"]);
    expect(css).toMatch(/@media \(max-width: 820px\), \(any-pointer: coarse\)/);
  });
  it("tags, input de tags e chips clicáveis têm alvo >= 44 px e borda de controle usa --border-control", () => {
    expect([vencedor([".tag"], "min-height", 500, true), vencedor([".tag button"], "width", 500, true), vencedor([".tag-input input"], "min-height", 500, true)]).toEqual(["44px", "44px", "44px"]);
    expect([vencedor([".chip", ".chip-select .chip"], "min-height", 500, true), vencedor([".chip", ".chip-select .chip"], "min-width", 500, true)]).toEqual(["44px", "44px"]);
    expect(bloco(".icon-btn.is-bordered {")).toMatch(/border:\s*1px solid var\(--border-control\)/);
  });
  it("foco visível >= 3:1 em menus, listas, inspetor, campos e CSS de página", () => {
    expect(bloco(".menu-item:focus-visible {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/); expect(bloco(".list-row:focus-visible {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/);
    expect(bloco(".inspector-title-input:focus {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/); expect(bloco(".inspector-desc-input:focus {")).toMatch(/outline:\s*2px solid var\(--accent-text\)/);
    expect(bloco(".rule-add input {")).not.toMatch(/outline:\s*none/);
    for (const [nome, fonte] of PAGINAS) expect(fonte, `${nome}: foco com --accent-ring`).not.toMatch(/outline:\s*2px solid var\(--accent-ring\)/);
    const pg = pagina("playground");
    expect(pg).not.toMatch(/\.pg-composer textarea\s*\{[^}]*outline:\s*none/); expect(pg).toMatch(/\.pg-composer:focus-within\s*\{[^}]*border-color:\s*var\(--accent\)/);
    expect(pg).toMatch(/\.pg-agent:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent-text\)/); expect(pagina("whatsapp")).toMatch(/\.wa-tabela-row:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent-text\)/);
  });
  it("toque cobre páginas, toggle 32x18, campos 16 px e contraste de estados", () => {
    const toque = css.slice(css.indexOf("@media (max-width: 820px), (any-pointer: coarse)"));
    expect([vencedor([".toggle"], "width", 1024, false), vencedor([".toggle"], "height", 1024, false)]).toEqual(["32px", "18px"]);
    expect([vencedor([".toggle::before"], "width", 500, true), vencedor([".toggle::before"], "height", 500, true)]).toEqual(["32px", "18px"]);
    expect(toque).not.toMatch(/\.toggle\s*\{[^}]*min-width/);
    for (const alvos of [[".collapse-btn"], [".collapse-btn", ".list-group-header .collapse-btn"], [".ajuste-voltar"]]) expect([vencedor(alvos, "width", 500, true), vencedor(alvos, "height", 500, true)], alvos.join(" / ")).toEqual(["44px", "44px"]);
    for (const seletor of [".list-row", ".rule-input", ".rule-add input", ".wa-search input", ".wa-filter-toggle", ".pg-seg-btn", ".segmented-item", ".xr-tool > summary", ".pp-row-btn", ".pp-head"]) expect(vencedor([seletor], "min-height", 500, true), seletor).toBe("44px");
    expect([vencedor([".pg-hint"], "min-height", 500, true), vencedor([".pg-control"], "min-height", 500, true), vencedor([".wa-kit-item input[type=\"checkbox\"]"], "width", 500, true)]).toEqual(["44px", "44px", "44px"]);
    for (const campo of [".textarea.is-doc", ".textarea.input-mono", ".rule-input", ".rule-add input", ".inspector-desc-input", ".wa-search input", ".wa-filter-toggle", ".wa-composer textarea", ".wa-notes-panel textarea", ".pg-composer textarea", ".wa-filtros .select"]) expect(vencedor([campo], "font-size", 500, true), `16px ${campo}`).toBe("16px");
    const pg = pagina("playground");
    expect(pg).toMatch(/\.pg-send \.kbd\s*\{[^}]*color:\s*var\(--accent-foreground\)/); expect(pg).not.toMatch(/\.pg-send \.kbd\s*\{[^}]*#fff/i);
    expect(pagina("whatsapp")).toMatch(/\.wa-passo\.is-ativo \.wa-passo-num\s*\{[^}]*color:\s*var\(--accent-foreground\)/); expect(pagina("admin")).toMatch(/\.chip-select \.chip\s*\{[^}]*border-color:\s*var\(--border-control\)/);
    expect(pagina("admin")).toMatch(/\.chip-select \.chip\[aria-pressed="true"\]\s*\{[^}]*border-color:\s*var\(--accent-text\)/); expect(pagina("conversas")).toMatch(/\.wa-search input\s*\{[^}]*border:\s*1px solid var\(--border-control\)/);
    expect(pagina("conversas")).toMatch(/\.wa-composer textarea\s*\{[^}]*border:\s*1px solid var\(--border-control\)/); expect(bloco(".pill-tab.is-active {")).toMatch(/border-color:\s*var\(--border-control\)/);
    expect(bloco(".input:hover,\n.select:hover,\n.textarea:hover {")).toMatch(/border-color:\s*var\(--text-2\)/); expect(css).not.toMatch(/\.badge::before/); expect(css).not.toMatch(/\.btn \+ \.btn/); expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
  it("cascata do toque cobre checklist: pg-control, novas metas 44 px e contraste do toggle", () => {
    expect(vencedor([".prop-select", ".pg-control .prop-select"], "font-size", 500, true)).toBe("16px");
    expect([vencedor([".pg-control"], "height", 500, true), vencedor([".pg-control"], "min-height", 500, true)]).toEqual(["auto", "44px"]);
    const alvos: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [[".toast-close", [".toast-close"]], [".toast-action", [".toast-action"]], [".aside-title", [".aside-title"]], [".gov-row-select", [".gov-row-select"]], ["wa-pill", [".wa-pill", "button.wa-pill"]], ["link-btn", [".link-btn"]], ["label.row", ["label.row", ".row"]], ["checkbox", [".wa-kit-item input[type=\"checkbox\"]"]]];
    for (const [nome, seletores] of alvos) expect(vencedor(seletores, "min-height", 500, true), nome).toBe("44px");
    const toque = css.slice(css.indexOf("@media (max-width: 820px), (any-pointer: coarse)"));
    expect(vencedor([".toast-action"], "min-width", 500, true)).toBe("44px");
    expect(toque).not.toMatch(/\.toast-action[^{]*\{[^}]*[\s;{]width:\s*44px/);
    for (const [tema, vars] of Object.entries(TEMAS)) {
      const trilho = resolver(vencedor([".toggle"], "background", 1024, false), vars), trilhoToque = resolver(vencedor([".toggle::before"], "background", 500, true), vars);
      expect([trilho, trilhoToque], tema).toEqual([vars["--border-control"]!, vars["--border-control"]!]);
      expect(contraste(trilho, vars["--bg-canvas"]!), `${tema} trilho`).toBeGreaterThanOrEqual(3); expect(contraste(trilhoToque, vars["--bg-canvas"]!), `${tema} trilho toque`).toBeGreaterThanOrEqual(3);
    }
    expect(vencedor([".toast"], "width", 1024, false)).toBe("min(360px, calc(100vw - 24px))");
  });
  it("SAA-210: botão de recolher não encolhe no toque e segue 18x18 no desktop", () => {
    const alvos = [".collapse-btn", ".list-group-header .collapse-btn"];
    expect(vencedor(alvos, "flex-shrink", 500, true)).toBe("0");
    expect([vencedor(alvos, "width", 1024, false), vencedor(alvos, "height", 1024, false)]).toEqual(["18px", "18px"]);
  });
  it("SAA-210: no celular o ID do cabeçalho encolhe para o botão + caber; no desktop nada muda", () => {
    const id = [".id-mono", ".list-group-header .id-mono"];
    for (const largura of [320, 360, 390, 500]) expect(["min-width", "overflow", "text-overflow"].map((p) => vencedor(id, p, largura, true)), `${largura}px`).toEqual(["0", "hidden", "ellipsis"]);
    for (const coarse of [false, true]) expect(() => vencedor(id, "overflow", 1280, coarse)).toThrow("Sem overflow");
  });
  it("SAA-210: foco dos botões do toast tem >= 3:1 contra o fundo nos dois temas", () => {
    const fundos = { claro: [".toast"], escuro: [".toast", ':root[data-theme="dark"] .toast'] };
    for (const [tema, seletores] of Object.entries(fundos)) for (const botao of [".toast-action", ".toast-close"]) {
      const foco = [":focus-visible", ".toast :focus-visible", `${botao}:focus-visible`];
      expect(vencedor(foco, "outline", 1024, false), botao).toBe("2px solid var(--accent-text)");
      const razao = contraste(vencedor(foco, "outline-color", 1024, false), vencedor(seletores, "background", 1024, false));
      expect(razao, `${tema} ${botao} = ${razao.toFixed(2)}:1`).toBeGreaterThanOrEqual(3);
    }
  });
  it("SAA-264: linha da Rotina quebra em vez de rolar para o lado e os botões têm 44 px no toque", () => {
    const linha = [".list-row", ".list-row.is-tall", ".list-row.rotina-row"], titulo = [".list-row .row-title", ".row-stack .row-title", ".list-row.rotina-row .row-title"];
    for (const largura of [320, 390, 820]) {
      expect([vencedor(linha, "flex-wrap", largura, true), vencedor([".rotina-envio"], "flex-wrap", largura, true), vencedor([".modal-footer"], "flex-wrap", largura, true)]).toEqual(["wrap", "wrap", "wrap"]);
      expect(vencedor(titulo, "white-space", largura, true)).toBe("normal");
      expect(vencedor([".btn", ".btn-sm", ".modal-footer .btn"], "min-height", largura, true)).toBe("44px");
    }
    expect(vencedor([".previa-texto"], "overflow-wrap", 320, true)).toBe("anywhere");
    expect([vencedor([".view-bar"], "flex", 390, true), vencedor([".modal-header .icon-btn"], "flex-shrink", 390, true)]).toEqual(["0 0 auto", "0"]);
    expect([vencedor([".crumb.is-link"], "min-height", 390, true), vencedor([".crumb.is-link"], "min-width", 390, true)]).toEqual(["44px", "44px"]);
  });
  it("SAA-257: numa coluna o detalhe substitui a lista, o toque tem 44 px e nada rola para o lado", () => {
    const fonte = pagina("liberacoes");
    for (const largura of [320, 390, 820, 1100]) {
      expect(vencedor([".split-main", ".lib-split.tem-detalhe > .split-main"], "display", largura, true)).toBe("none");
      expect(vencedor([".split-aside", ".lib-split:not(.tem-detalhe) > .split-aside"], "display", largura, true)).toBe("none");
      expect(vencedor([".btn", ".btn-sm", ".btn.lib-voltar"], "display", largura, true)).toBe("inline-flex");
      expect(vencedor([".split", ".split.lib-split"], "grid-template-columns", largura, true)).toBe("minmax(0, 1fr)");
    }
    expect(vencedor([".btn", ".btn-sm", ".btn.lib-voltar"], "display", 1280, false)).toBe("none");
    expect(() => vencedor([".lib-split.tem-detalhe > .split-main"], "display", 1280, false)).toThrow();
    for (const alvo of [".lib-item", ".op-link", ".lib-rodape a"]) expect(vencedor([alvo], "min-height", 390, true), alvo).toBe("44px");
    expect(vencedor([".chip-select .chip", ".gov-fieldset .chip"], "min-height", 390, true)).toBe("44px");
    for (const alvo of [".lib-item", ".lib-detalhe", ".op-item", ".gov-chave", ".gov-codigo"]) expect(vencedor([alvo], "overflow-wrap", 320, true), alvo).toBe("anywhere");
    expect(vencedor([".badge", ".badge.op-selo"], "white-space", 320, true)).toBe("normal");
    expect(vencedor([".gov .card-row"], "flex-wrap", 320, true)).toBe("wrap");
    expect(vencedor([".lib-item:focus-visible"], "outline", 390, true)).toBe("2px solid var(--accent-text)");
    expect(fonte, "sem cor fora dos tokens").not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
  it("SAA-257: todo texto do CSS novo tem >= 4,5:1 e a borda do código e do item escolhido >= 3:1", () => {
    const usados = [...pagina("liberacoes").matchAll(/[\s;{]color:\s*var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]!);
    expect(usados.length).toBeGreaterThan(0);
    for (const [tema, vars] of Object.entries(TEMAS)) {
      for (const cor of new Set(usados)) for (const sup of ["--bg-canvas", "--bg-subtle", "--bg-muted"]) expect(contraste(vars[cor]!, vars[sup]!), `${tema} ${cor} sobre ${sup}`).toBeGreaterThanOrEqual(4.5);
      for (const borda of ["--border-control", "--accent-text"]) expect(contraste(vars[borda]!, vars["--bg-canvas"]!), `${tema} ${borda}`).toBeGreaterThanOrEqual(3);
    }
  });
  /** Cor `rgba(...)` já somada ao fundo em que aparece. */
  function sobre(cor: string, fundo: string): string {
    const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(cor); if (!m) return cor;
    return `#${[1, 2, 3].map((i) => Math.round(Number(m[i]) * Number(m[4]) + parseInt(fundo.slice(2 * i - 1, 2 * i + 1), 16) * (1 - Number(m[4]))).toString(16).padStart(2, "0")).join("")}`;
  }
  it("K05: a lista de liberações cabe e se lê no celular de 390 px", () => {
    const noCelular = (alvos: string[], propriedade: string) => vencedor(alvos, propriedade, 390, true);
    // Uma coluna por vez: a lista ocupa a tela, e o detalhe a substitui.
    expect(noCelular([".lib-split:not(.tem-detalhe) > .split-aside"], "display")).toBe("none");
    expect(noCelular([".lib-split.tem-detalhe > .split-main"], "display")).toBe("none");
    expect([noCelular([".lib-filtros", ".pill-tabs.lib-filtros"], "display"), noCelular([".lib-filtro-celular"], "display")]).toEqual(["none", "grid"]);
    // O cartão acompanha a largura, texto comprido quebra e o toque tem altura.
    expect([noCelular([".lib-item"], "width"), noCelular([".lib-item"], "overflow-wrap"), noCelular([".lib-item"], "min-height")]).toEqual(["100%", "anywhere", "44px"]);
    expect([noCelular([".lib-item-topo"], "flex-wrap"), noCelular([".lib-item-linha"], "flex-wrap"), noCelular([".lib-item-selos"], "flex-wrap")]).toEqual(["wrap", "wrap", "wrap"]);
    expect([noCelular([".badge", ".badge.op-selo"], "white-space"), noCelular([".badge", ".badge.op-selo"], "height")]).toEqual(["normal", "auto"]);
    for (const r of REGRAS.filter((x) => /\.lib-(?:lista|item)/.test(x.sel) && mediaVale(x.media, 390, true)))
      for (const [prop, valor] of r.decls) if (/^(?:min-)?width$/.test(prop)) expect(Number(/^(\d+)px$/.exec(valor)?.[1] ?? 0), `${r.sel} ${prop}: ${valor}`).toBeLessThanOrEqual(358);

    // Contraste AA de todo texto do cartão, parado, com o dedo em cima e selecionado, nos dois temas.
    const tons = [...new Set(Object.values(SITUACOES).map((x) => x.tom))];
    for (const [tema, proprias] of Object.entries(TEMAS)) {
      const vars = { ...TEMAS.claro, ...proprias };
      const cor = (alvos: string[], propriedade: string) => resolver(noCelular(alvos, propriedade), vars);
      for (const estado of [[".lib-item"], [".lib-item", ".lib-item:hover"], [".lib-item", ".lib-item.is-selected"]]) {
        const fundo = cor(estado, "background");
        for (const texto of [[".lib-item"], [".lib-item-linha"]]) expect(contraste(cor(texto, "color"), fundo), `${tema} ${texto} em ${estado}`).toBeGreaterThanOrEqual(4.5);
        for (const tom of tons) {
          const selo = [".badge", ...(tom ? [`.badge.${tom}`] : [])];
          const razao = contraste(cor(selo, "color"), sobre(cor(selo, "background"), fundo));
          expect(razao, `${tema} selo ${tom || "neutro"} em ${estado.at(-1)} = ${razao.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Cada pedido traz ação, quem decide, prazo e situação em palavras, com ou sem valor.
    for (const pedido of (dados(new Date("2026-12-21T15:00:00.000Z")).lista(true).pedidos as LiberacaoResumo[])) {
      const html = renderToStaticMarkup(createElement(ItemLiberacao, { pedido, selecionado: false, onAbrir: () => undefined }));
      const texto = html.replace(/<[^>]+>/g, "");
      for (const parte of [pedido.acao, "Decide: ", "Prazo: "]) expect(texto).toContain(parte);
      expect(html).toMatch(/class="badge op-selo[^"]*"><svg[^>]*aria-hidden="true"/);
    }
  });
  it("mini DESIGN.md registra a decisão de marca, seções 1.1 a 1.8 e promessas alinhadas", () => {
    expect(design).toContain("Decisão ratificada pelo dono");
    for (const secao of ["1.1", "1.2", "1.3", "1.4", "1.5", "1.6", "1.7", "1.8"]) expect(design).toContain(`## ${secao}`);
    expect(design).toContain("zera a duração de animações e transições");
  });
});
