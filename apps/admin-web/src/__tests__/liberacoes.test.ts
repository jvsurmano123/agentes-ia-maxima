import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LiberacaoDetalhe, LiberacaoResumo, LiberacoesResposta } from "@maxima/shared-types";
import { dados } from "../../prova/saa-257-dados.mjs";
import { AcoesLiberacao, AvisoDesfecho, CabecalhoLiberacao, CorpoLiberacao, FaixaLiberacao, ItemLiberacao } from "../components/liberacoes/PartesLiberacao";
import { Carregando, ErroDeLeitura, SeloSituacao } from "../components/operacao/Estados";
import {
  FILTROS_LIBERACAO,
  MIN_MOTIVO_REJEICAO,
  SITUACOES,
  acaoNoPedido,
  comErroHonesto,
  contarAbertas,
  desfecho,
  efeitoDaAprovacao,
  filtrarLiberacoes,
  tempoRestante,
  textoValor,
  totalDoFiltro,
} from "../lib/liberacoes";
import type { ApiErrorInfo, StudioResult } from "../lib/types";

const AGORA = new Date("2026-12-21T15:00:00.000Z");
const d = dados(AGORA);
const detalhe = (n: number, ligada: boolean, extra: Partial<LiberacaoDetalhe> = {}) => ({ ...(d.detalhe(n, ligada) as LiberacaoDetalhe), ...extra });
const falha = (status: number | null, mensagem = "Mensagem do servidor."): ApiErrorInfo => ({ status, code: "X", mensagem, offline: status === null });
const recusa = (status: number | null, mensagem?: string): StudioResult<null> => ({ ok: false, error: falha(status, mensagem) });
const nada = () => undefined;

function acoes(pedido: LiberacaoDetalhe, ligada: boolean, extra: Partial<Parameters<typeof AcoesLiberacao>[0]> = {}) {
  return renderToStaticMarkup(
    h(AcoesLiberacao, { pedido, ligada, offline: false, texto: "", erroTexto: null, enviando: null, onTexto: nada, onEnviar: nada, ...extra }),
  );
}
const botoes = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map((m) => m[1]!.replace(/<[^>]+>/g, "").trim());

describe("Pedidos de liberação · botões", () => {
  it("ligada: a única ação é reenviar o aviso", () => {
    const html = acoes(detalhe(1, true), true);
    expect(botoes(html)).toEqual(["Reenviar aviso"]);
    expect(html).not.toContain("<textarea");
    expect(html).toContain("O prazo do pedido não muda.");
  });

  it("desligada: aprovar e rejeitar, com 1 de 2, e nunca reenviar", () => {
    const html = acoes(detalhe(2, false), false);
    expect(botoes(html)).toEqual(["Rejeitar", "Aprovar"]);
    expect(html).toContain("1 de 2 aprovações");
    expect(html).toContain("Falta 1 pessoa diferente.");
    expect(html).toContain("Motivo (obrigatório para rejeitar)");
    expect(acoes(detalhe(2, false, { liberacoes: 0 }), false)).toContain("Faltam 2 pessoas diferentes.");
  });

  it("fazenda e fábrica com a liberação desligada: parado e sem botão, mesmo se o servidor disser que pode", () => {
    const pode = { pode: true, motivo: null };
    const html = acoes(detalhe(3, false, { acoes: { decidir: pode, reenviar: pode } }), false);
    expect(botoes(html)).toEqual([]);
    expect(html).toContain("Parado até ligar a liberação");
    expect(botoes(acoes(detalhe(3, true), true))).toEqual(["Reenviar aviso"]);
  });

  it("pedido encerrado não tem ação; texto não enviado continua à mão", () => {
    for (const n of [6, 7, 8, 9, 10, 11]) for (const ligada of [true, false]) expect(acoes(detalhe(n, ligada), ligada), `${n} ${ligada}`).toBe("");
    const html = acoes(detalhe(9, false), false, { texto: "Preço fora da tabela." });
    expect(html).toContain("Seu texto não foi enviado");
    expect(html).toContain("Preço fora da tabela.");
    expect(html).toMatch(/<textarea[^>]*readOnly/i);
    expect(botoes(html)).toEqual([]);
  });

  it("sem permissão do servidor: botão bloqueado e motivo escrito, ligado ao botão", () => {
    const html = acoes(detalhe(1, false, { acoes: { decidir: { pode: false, motivo: "Você já aprovou este pedido." }, reenviar: { pode: false, motivo: null } } }), false);
    expect(html.match(/<button[^>]*disabled=""[^>]*aria-describedby="liberacao-bloqueio"/g)).toHaveLength(2);
    expect(html).toContain('id="liberacao-bloqueio">Você já aprovou este pedido.');
    expect(acaoNoPedido(detalhe(1, true, { acoes: { decidir: { pode: false, motivo: null }, reenviar: { pode: false, motivo: null } } }), true, false)).toEqual({
      tipo: "reenviar",
      pode: false,
      motivo: "O servidor não permite esta ação agora.",
    });
  });

  it("sem conexão bloqueia; enviando bloqueia os dois e gira só o clicado", () => {
    expect(acoes(detalhe(1, true), true, { offline: true })).toContain("Sem conexão com o servidor.");
    const html = acoes(detalhe(1, false), false, { enviando: "rejeitada", texto: "abc" });
    expect(html.match(/<button[^>]*disabled/g)).toHaveLength(2);
    expect(html.match(/class="[^"]*spin/g)).toHaveLength(1);
  });

  it("rejeição sem motivo aponta o campo", () => {
    const html = acoes(detalhe(1, false), false, { erroTexto: "Escreva o motivo da rejeição." });
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="liberacao-erro-motivo"');
    expect(MIN_MOTIVO_REJEICAO).toBe(5);
  });

  it("a confirmação conta quem ainda falta e avisa que a última executa", () => {
    expect(efeitoDaAprovacao({ fase: "cliente", liberacoes: 0, liberacoesExigidas: 2 })).toContain("outra pessoa ainda precisa aprovar");
    expect(efeitoDaAprovacao({ fase: "cliente", liberacoes: 1, liberacoesExigidas: 2 })).toContain("o Max executa a ação");
    expect(efeitoDaAprovacao({ fase: "auditor", liberacoes: 0, liberacoesExigidas: 1 })).toContain("Resolve a discordância");
  });
});

describe("Pedidos de liberação · depois de enviar", () => {
  it("só limpa o texto quando o servidor confirmou", () => {
    expect(desfecho({ ok: true, data: null, source: "live" }, "rejeitada")).toMatchObject({ ok: true, limparTexto: true });
    for (const status of [400, 403, 409, 500, null]) expect(desfecho(recusa(status), "rejeitada").limparTexto, String(status)).toBe(false);
  });

  it("409 diz que o pedido mudou e mostra o motivo do servidor", () => {
    expect(desfecho(recusa(409, "Outra pessoa decidiu."), "aprovada")).toMatchObject({ titulo: "Este pedido mudou enquanto você olhava", mensagem: "Outra pessoa decidiu." });
    expect(desfecho(recusa(409, "Espere 10 minutos."), "reenviar")).toMatchObject({ titulo: "O aviso não foi reenviado", mensagem: "Espere 10 minutos." });
  });

  it("sem resposta clara, nunca afirma que nada aconteceu", async () => {
    for (const status of [null, 500, 504]) {
      const fim = desfecho(recusa(status), "aprovada");
      expect(fim.titulo).toBe("Não deu para confirmar");
      expect(fim.mensagem).toContain("pode ter valido");
      const resposta = await comErroHonesto(Promise.resolve(recusa(status)));
      expect(!resposta.ok && resposta.error.mensagem).toContain("pode ter valido");
    }
    const recusada = await comErroHonesto(Promise.resolve(recusa(422, "Papel inválido.")));
    expect(!recusada.ok && recusada.error.mensagem).toBe("Papel inválido.");
  });

  it("o aviso de falha é anunciado; o de sucesso fica no toast", () => {
    expect(renderToStaticMarkup(h(AvisoDesfecho, { aviso: desfecho(recusa(409), "aprovada") }))).toContain('role="alert"');
    expect(renderToStaticMarkup(h(AvisoDesfecho, { aviso: desfecho({ ok: true, data: null, source: "live" }, "aprovada") }))).toBe("");
  });
});

describe("Pedidos de liberação · lista e detalhe", () => {
  const pedidos = d.lista(true).pedidos as LiberacaoResumo[];

  it("cada filtro traz a sua situação e a contagem vem do servidor", () => {
    const lista = d.lista(true) as LiberacoesResposta;
    const ids = (filtro: (typeof FILTROS_LIBERACAO)[number]["id"]) => filtrarLiberacoes(pedidos, filtro).map((p) => Number(p.id.slice(-12)));
    expect(ids("abertos")).toEqual([2, 1, 3, 4, 5]);
    expect(ids("sem_responsavel")).toEqual([4]);
    expect(ids("vencidos")).toEqual([8]);
    expect(ids("problema").sort((a, b) => a - b)).toEqual([6, 10]);
    expect(ids("encerrados")).toEqual([7, 9, 11]);
    expect(ids("proprio")).toEqual([7]);
    expect(ids("todos")).toHaveLength(pedidos.length);
    for (const { id } of FILTROS_LIBERACAO) expect(totalDoFiltro(lista, id), id).toBe(ids(id).length);
    expect(totalDoFiltro({ ligada: true, pedidos: [], contagens: { aguardando: 230 } }, "abertos")).toBe(230);
    expect(contarAbertas(lista)).toBe(5);
  });

  it("toda situação aparece em palavra e ícone, e parcial mostra a conta", () => {
    for (const pedido of pedidos) {
      const html = renderToStaticMarkup(h(SeloSituacao, { pedido }));
      expect(html).toContain("<svg");
      expect(html).toContain(pedido.situacao === "parcial" ? "1 de 2 aprovações" : SITUACOES[pedido.situacao].rotulo);
    }
  });

  it("item: ação, valor, quem decide, prazo e a marca de quem liberou o próprio pedido", () => {
    const abrir = vi.fn();
    const item = (n: number, selecionado = false) => renderToStaticMarkup(h(ItemLiberacao, { pedido: pedidos[n - 1]!, selecionado, onAbrir: abrir }));
    expect(item(1)).toContain("Enviar proposta comercial");
    expect(item(1).replace(/\u00a0/g, " ")).toContain("R$ 12.500,00");
    expect(item(1)).toContain("Decide: Pessoa Exemplo Um");
    expect(item(1)).not.toContain("Pediu e liberou");
    expect(item(4)).toContain("Valor não lido");
    expect(item(4)).toContain("Decide: Ninguém definido");
    expect(item(7)).toContain("Pediu e liberou o próprio pedido");
    expect(item(1, true)).toContain('aria-current="true"');
  });

  it("detalhe: prazo com tempo que falta, telefone mascarado, incerto não promete repetição", () => {
    const corpo = (n: number) => renderToStaticMarkup(h(CorpoLiberacao, { pedido: detalhe(n, true), agora: AGORA }));
    expect(corpo(2)).toContain("faltam 45 min");
    expect(corpo(2)).toContain("***0101");
    expect(corpo(4)).toContain("conta como acima do limite");
    expect(corpo(5)).toContain("a auditoria discordou");
    expect(corpo(5)).toContain("Não identificado");
    expect(corpo(6)).toContain("O Max não repete sozinho.");
    expect(corpo(8)).not.toContain("faltam");
    expect(corpo(1)).not.toMatch(/55000\d/);
  });

  it("cabeçalho: Voltar e título que recebe foco", () => {
    const html = renderToStaticMarkup(h(CabecalhoLiberacao, { pedido: null, onVoltar: nada }));
    expect(html).toContain("Voltar");
    expect(html).toMatch(/<h2[^>]*tabindex="-1"[^>]*>Pedido de liberação<\/h2>/i);
  });

  it("faixa diz quem decide em cada modo", () => {
    expect(renderToStaticMarkup(h(FaixaLiberacao, { ligada: true }))).toContain("Aqui você só reenvia o aviso.");
    expect(renderToStaticMarkup(h(FaixaLiberacao, { ligada: false }))).toContain("A equipe Máxima decide aqui.");
  });

  it("valor e tempo que falta", () => {
    expect(textoValor({ valorCentavos: null, valorSituacao: "nao_se_aplica" })).toBe("Sem valor");
    expect(textoValor({ valorCentavos: 0, valorSituacao: "ilegivel" })).toBe("Valor não lido");
    expect(tempoRestante("2026-12-21T18:20:00.000Z", AGORA)).toBe("faltam 3 h 20 min");
    expect(tempoRestante("2026-12-21T15:00:00.000Z", AGORA)).toBeNull();
  });
});

describe("Estados de leitura", () => {
  const estado = (erro: ApiErrorInfo) => renderToStaticMarkup(h(ErroDeLeitura, { erro, titulo: "Não foi possível carregar os pedidos", nivel: "Nível 2 nesta Organização", onTentar: nada }));
  it("sem permissão explica o nível e não oferece tentar de novo", () => {
    const html = estado(falha(403, "Seu Nível é 1."));
    expect(html).toContain("Você não tem acesso");
    expect(html).toContain("Seu Nível é 1.");
    expect(html).toContain("Nível 2 nesta Organização");
    expect(html).not.toContain("<button");
  });
  it("sem conexão e erro são diferentes, e os dois deixam tentar", () => {
    expect(estado(falha(null))).toContain("Sem conexão com o servidor");
    expect(estado(falha(500))).toContain("Não foi possível carregar os pedidos");
    expect(estado(falha(500))).not.toContain("Sem conexão");
    for (const status of [null, 500]) expect(estado(falha(status))).toContain("Tentar novamente");
  });
  it("carregando avisa o leitor de tela", () => {
    expect(renderToStaticMarkup(h(Carregando, { rotulo: "Carregando pedidos…" }))).toMatch(/aria-busy="true".*role="status".*Carregando pedidos…/);
  });
});
