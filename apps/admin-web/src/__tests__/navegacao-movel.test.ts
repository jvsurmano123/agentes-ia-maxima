import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ID_GAVETA_NAVEGACAO, abrirGaveta, alternarGaveta, aoTeclarNaGaveta, estadoInicialGaveta, fecharGaveta } from "../lib/navegacao-movel";

const ler = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const css = ler("../styles/navegacao-movel.css");
const topbar = ler("../components/Topbar.tsx");
const gaveta = ler("../components/NavegacaoMovel.tsx");
const sidebar = ler("../components/Sidebar.tsx");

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
});
