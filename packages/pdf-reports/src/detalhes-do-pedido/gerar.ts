import { PDFDocument } from "pdf-lib";
import type { NumeroComOrigem } from "../esquemas.js";
import { rotuloDaVersao } from "../esquemas.js";
import { A4, CORES, type Estilo, Folha, LARGURA_UTIL, type Linha, MARGEM, alturaDas } from "../folha.js";
import { gerarNomeArquivoPdf } from "../nomeDoArquivo.js";
import { limparTexto } from "./dado-sensivel.js";
import { DataHoraLocalSchema, type DetalhesDoPedido, DetalhesDoPedidoSchema } from "./esquema.js";
import { formatarDataHora, formatarDia, formatarNumero, formatarOrigem } from "./formatos.js";

export type DocumentoPdf = { nomeArquivo: string; mimeType: "application/pdf"; bytes: Uint8Array };

const FAIXA = "PEDIDO DE LIBERAÇÃO · NADA FOI FEITO";
const PAGINAS_MAXIMAS = 2;
/** Tamanho normal; conteúdo longo que passaria de 2 páginas é refeito com letra menor, nunca cortado. */
const ESCALAS = [1, 0.92, 0.84, 0.78];
const DIREITA = A4.largura - MARGEM;

type Celula = Array<[texto: string, estilo: Estilo]>;
type Coluna = { titulo: string; largura: number; direita?: boolean };
/** `nota` fica embaixo da linha, a partir da coluna indicada até a margem direita. */
type LinhaDeTabela = { celulas: Celula[]; nota?: { coluna: number; celula: Celula } };
type Afirmacao = DetalhesDoPedido["motivo"];

/** O espaço fixo mantém "R$" e a unidade na mesma linha do número. */
const textosLimpos = (dados: DetalhesDoPedido): DetalhesDoPedido =>
  JSON.parse(JSON.stringify(dados), (_, v) => (typeof v === "string" ? limparTexto(v).replace(/R\$ (?=\d)|(?<=\d) (?=\p{L}{1,3}(?!\p{L}))/gu, (trecho) => trecho.replace(" ", "\u00a0")) : v));

/**
 * PDF "Detalhes do pedido". Função pura: a mesma entrada dá os mesmos bytes.
 * `geradoEm` é a data e hora no fuso da Organização, AAAA-MM-DDTHH:MM.
 */
export async function gerarDetalhesDoPedido(entrada: DetalhesDoPedido, geradoEm: string): Promise<DocumentoPdf> {
  const dados = textosLimpos(DetalhesDoPedidoSchema.parse(entrada));
  const agora = DataHoraLocalSchema.parse(geradoEm);
  for (const escala of ESCALAS) {
    const documento = await montar(dados, agora, escala);
    if (documento.getPageCount() > PAGINAS_MAXIMAS) continue;
    return {
      nomeArquivo: gerarNomeArquivoPdf({
        // "S/A" e "Ltda." são comuns no nome e não entram em nome de arquivo.
        tipo: "DetalhesDoPedido", organizacao: dados.organizacao.replace(/[\\/.]+/g, " "), data: agora.slice(0, 10), versao: dados.versao,
      }),
      mimeType: "application/pdf",
      bytes: await documento.save(),
    };
  }
  throw new Error(`o documento passou de ${PAGINAS_MAXIMAS} páginas`);
}

async function montar(dados: DetalhesDoPedido, agora: string, escala: number): Promise<PDFDocument> {
  const estilo = (fonte: Estilo["fonte"], tamanho: number, cor?: string): Estilo => ({ fonte, tamanho: Math.max(8, tamanho * escala), cor });
  const CORPO = estilo("regular", 10.5);
  const FORTE = estilo("negrito", 10.5);
  const TABELA = estilo("regular", 9.5);
  const TABELA_FORTE = estilo("negrito", 9.5);
  const NOTA = estilo("regular", 8.5, CORES.apoio);
  const ROTULO = estilo("negrito", 8.5, CORES.apoio);
  const VAO: Celula[number] = ["", { fonte: "regular", tamanho: 3 }];
  const RESPIRO = 10 * escala;
  const ANTES = 14 * escala;
  const versao = rotuloDaVersao(dados.versao);

  const documento = await PDFDocument.create({ updateMetadata: false });
  documento.setTitle(`Detalhes do pedido · ${dados.assunto} · ${dados.organizacao}`, { showInWindowTitleBar: true });
  documento.setLanguage("pt-BR");
  documento.setAuthor("Máxima Agronegócios");
  const folha = await Folha.abrir(documento);

  const comOrigem = ({ texto, origem }: Afirmacao, base = CORPO): Celula =>
    origem ? [[texto, base], [formatarOrigem(origem), NOTA]] : [[texto, base]];
  /** Origens dos números de uma linha, sem repetir. */
  const origensDe = (...numeros: Array<NumeroComOrigem | undefined>): Celula =>
    [...new Set(numeros.flatMap((n) => (n ? [formatarOrigem(n.origem)] : [])))].map((texto) => [texto, NOTA]);

  const quebrar = (celula: Celula, largura: number): Linha[] =>
    celula.flatMap(([texto, como]) => folha.linhas(texto, como, largura));

  function faixa(altura: number, tamanho: number): void {
    folha.retangulo(MARGEM, folha.y, LARGURA_UTIL, altura, CORES.perigo);
    const linha = quebrar([[FAIXA, { fonte: "negrito", tamanho, cor: CORES.branco }]], LARGURA_UTIL);
    folha.escrever(linha, MARGEM + 12, folha.y - (altura - alturaDas(linha)) / 2);
    folha.y -= altura;
  }
  function continuar(): void {
    faixa(20, 9);
    folha.y = folha.escrever(quebrar([[dados.assunto, NOTA]], LARGURA_UTIL), MARGEM, folha.y - 5) - 4;
  }
  const garantir = (altura: number) => folha.garantir(altura, continuar);

  function paragrafo(celula: Celula): void {
    const linhas = quebrar(celula, LARGURA_UTIL);
    garantir(alturaDas(linhas));
    folha.y = folha.escrever(linhas, MARGEM, folha.y);
  }

  /** O título nunca fica sozinho no fim da página: vai junto com `primeiro`, a altura do que vem depois. */
  function bloco(titulo: string, primeiro: number): void {
    const linhas = quebrar([[titulo, estilo("titulo", 14)]], LARGURA_UTIL);
    garantir(ANTES + alturaDas(linhas) + 5 + primeiro);
    folha.y = folha.escrever(linhas, MARGEM, folha.y - ANTES) - 5;
  }

  function linhaDeTabela(colunas: Coluna[], { celulas, nota }: LinhaDeTabela, fundo?: string): { altura: number; desenhar: () => void } {
    const quebradas = colunas.map((coluna, i) => {
      const largura = coluna.largura - 2 * 6;
      return (celulas[i] ?? []).flatMap(([texto, como]) => {
        let linhas = quebrar([[texto, como]], largura);
        // Número partido em duas linhas se lê errado: diminui a letra até caber em uma.
        for (let tamanho = como.tamanho; coluna.direita && linhas.length > 1 && tamanho > 6; tamanho -= 0.5) {
          linhas = quebrar([[texto, { ...como, tamanho }]], largura);
        }
        return linhas;
      });
    });
    const antesDaNota = colunas.slice(0, nota?.coluna ?? 0).reduce((total, c) => total + c.largura, 6);
    const linhasDaNota = quebrar(nota?.celula ?? [], LARGURA_UTIL - antesDaNota - 6);
    const alturaDasCelulas = Math.max(...quebradas.map(alturaDas));
    const altura = alturaDasCelulas + alturaDas(linhasDaNota) + RESPIRO;
    return {
      altura,
      desenhar: () => {
        if (fundo) folha.retangulo(MARGEM, folha.y, LARGURA_UTIL, altura, fundo);
        let x = MARGEM;
        colunas.forEach((coluna, i) => {
          folha.escrever(quebradas[i] ?? [], x + 6, folha.y - RESPIRO / 2, coluna.direita ? x + coluna.largura - 6 : undefined);
          x += coluna.largura;
        });
        folha.escrever(linhasDaNota, MARGEM + antesDaNota, folha.y - RESPIRO / 2 - alturaDasCelulas);
        folha.y -= altura;
        folha.traco(folha.y);
      },
    };
  }

  function tabela(titulo: string | null, colunas: Coluna[], linhas: LinhaDeTabela[]): void {
    const cabecalho = linhaDeTabela(colunas, { celulas: colunas.map((c) => [[c.titulo, ROTULO]]) }, CORES.cabecalho);
    linhas.forEach((conteudo, i) => {
      const linha = linhaDeTabela(colunas, conteudo);
      if (i === 0) {
        if (titulo) bloco(titulo, cabecalho.altura + linha.altura);
        else garantir(cabecalho.altura + linha.altura);
        cabecalho.desenhar();
      } else {
        folha.garantir(linha.altura, () => {
          continuar();
          cabecalho.desenhar();
        });
      }
      linha.desenhar();
    });
  }

  type Caixa = { conteudo: Celula; fundo: string; lateral: string };
  /** Caixas lado a lado, com a mesma altura. */
  function caixas(titulo: string | null, itens: Caixa[]): void {
    const vao = 12;
    const largura = (LARGURA_UTIL - vao * (itens.length - 1)) / itens.length;
    const quebradas = itens.map((item) => quebrar(item.conteudo, largura - 4 - 2 * RESPIRO));
    const altura = Math.max(...quebradas.map(alturaDas)) + 2 * RESPIRO;
    if (titulo) bloco(titulo, altura);
    else garantir(altura);
    itens.forEach((item, i) => {
      const x = MARGEM + i * (largura + vao);
      folha.retangulo(x, folha.y, largura, altura, item.fundo);
      folha.retangulo(x, folha.y, 4, altura, item.lateral);
      folha.escrever(quebradas[i] ?? [], x + 4 + RESPIRO, folha.y - RESPIRO);
    });
    folha.y -= altura;
  }

  // 1. Cabeçalho
  const alturaDoLogo = folha.logo(folha.y, 110);
  folha.escrever(
    quebrar([["Confidencial", ROTULO], [`${versao} · gerado em ${formatarDataHora(agora)}`, NOTA]], LARGURA_UTIL),
    MARGEM, folha.y - 4, DIREITA,
  );
  folha.y -= alturaDoLogo + 14;
  faixa(28, 12);
  folha.y -= 12;
  paragrafo([
    [dados.assunto, estilo("titulo", 22)],
    VAO,
    [[dados.organizacao, dados.unidade].filter(Boolean).join(" · "), { ...CORPO, cor: CORES.apoio }],
  ]);

  // 2. Identificação
  const identificacao: Array<[string, Celula]> = [["Ação", [[dados.acao, FORTE]]]];
  if (dados.valor) {
    const semValor = dados.valor.valor === null;
    identificacao.push(["Valor", [
      [semValor ? "Valor não identificado" : formatarNumero(dados.valor), estilo("negrito", semValor ? 10.5 : 18)],
      ...origensDe(dados.valor),
    ]]);
  }
  if (dados.destino) identificacao.push(["Para", [[dados.destino, CORPO]]]);
  identificacao.push(
    ["Pedido por", [[`${dados.solicitante ?? "Rotina automática do Max"}, em ${formatarDataHora(dados.abertoEm)}`, CORPO]]],
    ["Processo", [[dados.processoDeOrigem, CORPO]]],
  );
  const colunasDaIdentificacao: Coluna[] = [{ titulo: "", largura: 90 }, { titulo: "", largura: LARGURA_UTIL - 90 }];
  identificacao.forEach(([rotulo, celula], i) => {
    const linha = linhaDeTabela(colunasDaIdentificacao, { celulas: [[[rotulo, { ...CORPO, cor: CORES.apoio }]], celula] });
    if (i === 0) bloco("Identificação", linha.altura);
    else garantir(linha.altura);
    linha.desenhar();
  });

  // 3. Por que travou
  const motivo = comOrigem(dados.motivo);
  bloco("Por que travou", alturaDas(quebrar(motivo, LARGURA_UTIL)));
  paragrafo(motivo);
  if (dados.limites.length) {
    folha.y -= 8;
    tabela(null, [
      { titulo: "Regra ou limite", largura: LARGURA_UTIL - 330 },
      { titulo: "Valor", largura: 110, direita: true },
      { titulo: "Meta", largura: 110, direita: true },
      { titulo: "Tolerância", largura: 110, direita: true },
    ], dados.limites.map(({ indicador, valor, meta, tolerancia }) => ({
      celulas: [
        [[indicador, TABELA]],
        [[formatarNumero(valor), TABELA_FORTE]],
        [[meta ? formatarNumero(meta) : "sem meta", TABELA]],
        [[tolerancia ? formatarNumero(tolerancia) : "não definida", TABELA]],
      ],
      nota: { coluna: 0, celula: origensDe(valor, meta, tolerancia) },
    })));
  }
  if (dados.divergenciaDoAuditor) {
    folha.y -= 8;
    caixas(null, [{
      conteudo: [["O auditor discordou", FORTE], ...comOrigem(dados.divergenciaDoAuditor)], fundo: CORES.fundoPerigo, lateral: CORES.perigo,
    }]);
  }

  // 4. Evidências
  if (dados.evidencias.length) {
    tabela("Evidências", [
      { titulo: "Data", largura: 70 },
      { titulo: "Tipo", largura: 72 },
      { titulo: "O que mostra", largura: LARGURA_UTIL - 252 },
      { titulo: "Valor", largura: 110, direita: true },
    ], dados.evidencias.map(({ data, tipo, descricao, valor }) => ({
      celulas: [
        [[formatarDia(data), TABELA]],
        [[tipo, TABELA]],
        [[descricao, TABELA]],
        valor ? [[formatarNumero(valor), TABELA_FORTE]] : [],
      ],
      nota: { coluna: 0, celula: origensDe(valor) },
    })));
  } else {
    bloco("Evidências", 15);
    paragrafo([["Nenhuma evidência foi anexada a este pedido.", CORPO]]);
  }

  // 5. Risco dos dois lados
  const risco = (titulo: string, itens: Afirmacao[]): Caixa => ({
    conteudo: [[titulo, FORTE], ...(itens.length ? itens.flatMap((item) => [VAO, ...comOrigem(item, TABELA)]) : [["Sem dado registrado.", TABELA] as Celula[number]])],
    fundo: CORES.papel, lateral: CORES.borda,
  });
  caixas("Risco dos dois lados", [risco("Se fizer agora", dados.riscoSeFizer), risco("Se não fizer", dados.riscoSeNaoFizer)]);

  // 6. Quem pode decidir
  const { liberacoesNecessarias: necessarias, liberacoesQueFaltam: faltam } = dados;
  const contagem = necessarias === 1
    ? "Falta 1 liberação."
    : `${faltam === 1 ? "Falta 1" : "Faltam 2"} de 2 liberações, de pessoas diferentes.`;
  const decisao: Celula = [
    ...dados.responsaveis.map(({ nome, papel }): Celula[number] => [`${nome} · ${papel}`, CORPO]),
    VAO,
    [[contagem, dados.regraDeDecisao].filter(Boolean).join(" "), CORPO],
    [`Vale até ${formatarDataHora(dados.prazo)}. Sem resposta até lá, o pedido expira e nada é feito.`, FORTE],
  ];
  bloco("Quem pode decidir", alturaDas(quebrar(decisao, LARGURA_UTIL)));
  paragrafo(decisao);

  // 7. Como responder
  caixas("Como responder", [{
    conteudo: [
      ["Escreva aqui no WhatsApp, com o código que veio na mensagem do pedido:", CORPO],
      ["Para liberar: LIBERA e o código. Depois, responda SIM para confirmar.", FORTE],
      ["Para negar: NEGA e o código. Vale na hora.", FORTE],
      ["Áudio, reação e mensagem encaminhada não valem. O código não aparece neste documento.", NOTA],
    ],
    fundo: CORES.papel, lateral: CORES.oliva,
  }]);

  // 8. Histórico
  if (dados.historico.length) {
    tabela("Histórico", [
      { titulo: "Data e hora", largura: 126 },
      { titulo: "Quem", largura: LARGURA_UTIL - 206 },
      { titulo: "Decisão", largura: 80 },
    ], dados.historico.map(({ em, nome, decisao, motivo: porque }) => ({
      celulas: [
        [[formatarDataHora(em), TABELA]],
        [[nome, TABELA]],
        [[decisao === "liberou" ? "Liberou" : "Negou", TABELA_FORTE]],
      ],
      nota: { coluna: 1, celula: porque ? [[`Motivo: ${porque}`, TABELA]] : [] },
    })));
    folha.y -= 4;
  } else {
    bloco("Histórico", 30);
    paragrafo([["Nenhuma liberação ou negação registrada até agora.", CORPO]]);
  }
  paragrafo([[`Versão ${dados.versao} deste documento, gerada em ${formatarDataHora(agora)}.`, NOTA]]);

  const paginas = documento.getPages();
  paginas.forEach((pagina, i) => {
    folha.usarPagina(pagina);
    folha.traco(58, CORES.tinta, 0.75);
    folha.escrever(quebrar([[`Máxima Agronegócios · Detalhes do pedido · ${versao}`, NOTA]], LARGURA_UTIL), MARGEM, 54);
    folha.escrever(quebrar([[`Confidencial · página ${i + 1} de ${paginas.length}`, NOTA]], LARGURA_UTIL), MARGEM, 54, DIREITA);
  });

  return documento;
}
