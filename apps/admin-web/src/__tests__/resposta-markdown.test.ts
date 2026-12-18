import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RespostaMarkdown } from "../components/studio/RespostaMarkdown";

function html(texto: string, cursor = false): string {
  return renderToStaticMarkup(createElement(RespostaMarkdown, { texto, cursor }));
}

describe("RespostaMarkdown (chat do Playground)", () => {
  it("**texto** vira negrito", () => {
    expect(html("O lote **L-12** ganhou peso.")).toContain("<strong>L-12</strong>");
  });

  it("listas com marcador e numeradas viram <ul>/<ol>", () => {
    const saida = html("- pasto A\n- pasto B\n\n1. primeiro\n2. segundo");
    expect(saida).toContain("<ul>");
    expect(saida).toContain("<li>pasto A</li>");
    expect(saida).toContain("<ol>");
  });

  it("tabela GFM vira <table> dentro do contêiner com rolagem", () => {
    const saida = html("| Lote | GMD |\n| --- | --- |\n| L-1 | 0,9 |");
    expect(saida).toContain('<div class="pg-md-table"><table>');
    expect(saida).toContain("<th>Lote</th>");
    expect(saida).toContain("<td>0,9</td>");
  });

  it("HTML vindo do agente sai escapado", () => {
    const saida = html("antes <script>alert(1)</script> depois");
    expect(saida).not.toContain("<script>");
  });

  it("links abrem em nova aba com rel seguro", () => {
    const saida = html("[painel](https://exemplo.com)");
    expect(saida).toContain('target="_blank"');
    expect(saida).toContain('rel="noopener noreferrer"');
  });

  it("o cursor do streaming só aparece quando pedido", () => {
    expect(html("oi", true)).toContain("pg-caret");
    expect(html("oi")).not.toContain("pg-caret");
  });
});
