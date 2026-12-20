import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ID_GAVETA_NAVEGACAO, abrirGaveta, alternarGaveta, aoTeclarNaGaveta, estadoInicialGaveta, fecharGaveta } from "../lib/navegacao-movel";

const ler = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const css = ler("../styles/navegacao-movel.css");
const topbar = ler("../components/Topbar.tsx");
const gaveta = ler("../components/NavegacaoMovel.tsx");
const sidebar = ler("../components/Sidebar.tsx");
const layout = ler("../app/layout.tsx");
const globals = ler("../app/globals.css");

describe("Admin do Max · gaveta de navegação mobile (SAA-32b)", () => {
  it("abre com foco em Fechar, alterna e fecha devolvendo foco ao gatilho", () => {
    expect(estadoInicialGaveta()).toEqual({ aberta: false, foco: "gatilho" });
    expect(abrirGaveta()).toEqual({ aberta: true, foco: "fechar" });
    expect(alternarGaveta(true)).toEqual({ aberta: true, foco: "fechar" });
    expect(alternarGaveta(false)).toEqual({ aberta: false, foco: "gatilho" });
    expect(fecharGaveta()).toEqual({ aberta: false, foco: "gatilho" });
  });

  it("Esc fecha e Tab/Shift+Tab prendem o foco dentro da gaveta", () => {
    expect(aoTeclarNaGaveta("Escape", 5, 2, false)).toEqual({ estado: { aberta: false, foco: "gatilho" }, moverPara: null, prevenir: true });
    expect(aoTeclarNaGaveta("Tab", 5, 4, false)).toMatchObject({ estado: { aberta: true, foco: 0 }, moverPara: 0, prevenir: true });
    expect(aoTeclarNaGaveta("Tab", 5, 0, true)).toMatchObject({ estado: { aberta: true, foco: 4 }, moverPara: 4, prevenir: true });
    expect(aoTeclarNaGaveta("Tab", 5, 2, false)).toMatchObject({ moverPara: 3, prevenir: true });
    expect(aoTeclarNaGaveta("Tab", 5, -1, true)).toMatchObject({ moverPara: 0 });
    expect(aoTeclarNaGaveta("Enter", 5, 2, false)).toMatchObject({ moverPara: null, prevenir: false });
  });

  it("botão de menu aparece só em <= 820px e controla a gaveta com ARIA", () => {
    expect(ID_GAVETA_NAVEGACAO).toBe("gaveta-navegacao");
    expect(css).toMatch(/\.mobile-nav-trigger\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 820px\)[\s\S]*\.mobile-nav-trigger\s*\{[^}]*display:\s*inline-grid/);
    for (const trecho of ['aria-label="Abrir navegação"', "aria-expanded={aberta}", "aria-controls={ID_GAVETA_NAVEGACAO}", 'role="dialog"', 'aria-modal="true"']) expect(gaveta).toContain(trecho);
    expect(topbar).toContain("<BotaoMenuNavegacao");
  });

  it("reusa a Sidebar (grupos, WorkspaceSwitcher e rodapé), prende foco e fecha com Esc/véu/rota", () => {
    expect(sidebar).toContain("export function SidebarConteudo");
    for (const trecho of ["SidebarConteudo", "aoTeclarNaGaveta", "focoAnterior", "onMouseDown"]) expect(gaveta).toContain(trecho);
    expect(css).toMatch(/\.drawer\s*\{[^}]*width:\s*min\(320px,\s*88vw\)[\s\S]*height:\s*100dvh/);
    for (const trecho of ["env(safe-area-inset-bottom)", "env(safe-area-inset-top)", "prefers-reduced-motion: reduce"]) expect(css).toContain(trecho);
  });

  it("carrega a gaveta depois do CSS base e protege gatilho, ícones, topbar e sidebar-top na cascata", () => {
    expect(globals).not.toContain('@import "../styles/navegacao-movel.css"');
    expect(layout.indexOf('import "./globals.css"')).toBeGreaterThan(-1);
    expect(layout.indexOf('import "../styles/navegacao-movel.css"')).toBeGreaterThan(layout.indexOf('import "./globals.css"'));
    expect(css).toMatch(/\.topbar \.icon-btn\.mobile-nav-trigger\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/@media \(max-width: 820px\)[\s\S]*\.topbar \.icon-btn\.mobile-nav-trigger\s*\{[^}]*display:\s*inline-grid;[^}]*width:\s*44px;[^}]*height:\s*44px;/);
    expect(css).toMatch(/\.drawer \.icon-btn,\s*\.drawer \.icon-btn\.is-sm\s*\{[^}]*width:\s*44px;[^}]*height:\s*44px;/);
    expect(css).toMatch(/\.canvas \.topbar\s*\{[^}]*min-height:\s*52px;[^}]*height:\s*auto;/);
    expect(css).toMatch(/\.drawer \.sidebar-top\s*\{[^}]*height:\s*auto;[^}]*min-height:\s*44px;[^}]*align-items:\s*flex-start;/);
  });

  it("trata Esc/Tab no documento e fecha a gaveta ao cruzar para desktop", () => {
    expect(aoTeclarNaGaveta("Tab", 5, -1, false)).toMatchObject({ moverPara: 0, prevenir: true });
    expect(aoTeclarNaGaveta("Escape", 5, -1, false)).toMatchObject({ estado: { aberta: false }, moverPara: null, prevenir: true });
    expect(gaveta).toContain('document.addEventListener("keydown"');
    expect(gaveta).toContain('document.removeEventListener("keydown"');
    expect(gaveta).toContain('window.matchMedia("(max-width: 820px)")');
    expect(gaveta).toContain('consulta.addEventListener("change"');
    expect(gaveta).toContain('consulta.removeEventListener("change"');
    expect(gaveta).not.toContain("onKeyDown={aoTeclar}");
  });

  it("em <= 820px o conteúdo ocupa a linha toda, o gatilho não encolhe e o topo da gaveta não cede (QA B1-B3)", () => {
    const movel = css.slice(css.indexOf("@media (max-width: 820px)"));
    expect(movel).toMatch(/\.app-shell\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
    expect(movel).toMatch(/\.topbar \.icon-btn\.mobile-nav-trigger\s*\{[^}]*flex:\s*0 0 44px;/);
    expect(css).toMatch(/\.drawer \.sidebar-top\s*\{[^}]*flex-shrink:\s*0;/);
  });
});
