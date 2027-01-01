/**
 * Escopo do servidor nas integrações externas (REST e MCP): Organização, tenant e fazenda
 * são resolvidos aqui, nunca pelo modelo. Os campos somem do schema mostrado e, na execução,
 * recebem o valor do servidor. Sem valor resolvido, a chamada é recusada antes de sair. O valor vem
 * de `config` da concessão (`EscopoDaConcessaoSchema`); o id da Organização no Max só vale quando
 * a concessão diz que a integração usa o mesmo.
 *
 * Na dúvida, recusa. Há duas leituras de um nome de campo:
 * - `ehArgumentoDeTenant`: escolhe o tenant com certeza; o valor do servidor pode ser deduzido
 *   pela família (`p_fazenda_id` usa o de `fazenda_id`).
 * - `pareceCampoDeEscopo`: tem palavra de escopo em qualquer posição. Só recebe valor se a concessão
 *   declarar o nome exato em `escopoServidor`; só vem do modelo se estiver em `camposDoModelo`.
 *
 * Nenhuma lista cobre todos os nomes. Por isso, todo campo de texto ou de caminho escrito pelo modelo precisa estar
 * em `camposDoModelo`. Na chamada em que nenhum campo recebe valor do servidor, também os identificadores numéricos
 * e os citados numa consulta (`lote_id = 22`).
 * `credencialRestrita` dispensa essa declaração: a credencial já limita o que a integração responde.
 */
import { standardSchemaToJSONSchema, toStandardSchema } from "@mastra/core/schema";
import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { z } from "zod";
import { toolError, type AnyTool } from "./types.js";

/** O que o administrador fixa em `config` da concessão, em REST e em MCP. */
export const EscopoDaConcessaoSchema = z.object({
  /** `{ "fazenda_id": "valor na integração" }`. O modelo não vê nem escolhe esses campos. */
  escopoServidor: z.record(z.string().min(1), z.json()).default({}),
  /** A integração usa o mesmo id de Organização do Max: ele preenche `organization_id`, `tenant_id` e afins. */
  usarIdDaOrganizacao: z.boolean().default(false),
  /** A credencial só enxerga esta fazenda. Sem isso, ferramenta de SQL ou GraphQL livre não roda. */
  credencialRestrita: z.boolean().default(false),
  /**
   * O que o modelo pode preencher por decisão do administrador: campos de texto e de caminho (`produto`), nomes que
   * parecem de escopo e não são (`area_da_fazenda`) e identificadores de outra coisa (`lote_id`).
   * `consultar_lote.id` libera só nessa ferramenta.
   */
  camposDoModelo: z
    .array(z.string().min(1).refine((nome) => !escolheTenantSempre(nome.slice(nome.lastIndexOf(".") + 1)), "Este campo escolhe a fazenda ou a Organização: defina o valor em escopoServidor."))
    .default([]),
});
export type EscopoDaConcessao = z.infer<typeof EscopoDaConcessaoSchema>;

type Familia = "fazenda" | "organizacao";
type Json = Record<string, unknown>;

const FAMILIAS: Readonly<Record<string, Familia>> = {
  fazenda: "fazenda", fazendas: "fazenda", farm: "fazenda", farms: "fazenda",
  organizacao: "organizacao", organizacoes: "organizacao", organization: "organizacao", organizations: "organizacao",
  organisation: "organizacao", organisations: "organizacao", org: "organizacao", orgs: "organizacao",
  tenant: "organizacao", tenants: "organizacao",
};
/** Podem ser outra coisa (a propriedade de um filtro, a empresa citada num texto): só contam junto de um id ou código. */
const COM_ID: Readonly<Record<string, Familia>> = {
  propriedade: "fazenda", propriedades: "fazenda", filial: "fazenda", filiais: "fazenda",
  empresa: "organizacao", empresas: "organizacao", company: "organizacao", companies: "organizacao", produtor: "organizacao", produtores: "organizacao",
};
const NOMES = Object.keys(FAMILIAS).sort((a, b) => b.length - a.length).join("|");
const IDENTIFICADOR = new Set(["id", "ids", "uuid", "uuids"]);
const ROTULO = new Set(["nome", "name", "slug", "codigo", "cod", "code", "key"]);
const NEUTRO = new Set(["p", "x", "in", "target", "current", "origem", "destino", "source", "destination", "from", "to"]);
/** Tudo junto, sem separador: `fazendaid`, `pfazendaid`, `idfazenda`. */
const JUNTO = new RegExp(`^(?:p|x)?(id|cod|codigo|nome)?(${NOMES})(ids?|uuids?|slug|nome|name|codigo|code)?$`);

interface NomeDeTenant {
  familia: Familia;
  /** `false` para nome, slug ou código: o id da Organização não serve de valor. */
  identificador: boolean;
}

const semAcento = (texto: string) => texto.normalize("NFKD").replace(/\p{M}/gu, "");
const plano = (nome: string) => semAcento(nome).toLowerCase().replace(/[^a-z0-9]/g, "");

function lerNome(nome: string): NomeDeTenant | null {
  const partes = semAcento(nome)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const posicao = partes.findIndex((p) => Object.hasOwn(FAMILIAS, p));
  if (posicao >= 0) {
    const resto = partes.filter((_, i) => i !== posicao);
    const vizinhoId = [partes[posicao - 1], partes[posicao + 1]].some((p) => p !== undefined && IDENTIFICADOR.has(p));
    if (vizinhoId || resto.every((p) => IDENTIFICADOR.has(p) || ROTULO.has(p) || NEUTRO.has(p))) {
      return { familia: FAMILIAS[partes[posicao]!]!, identificador: vizinhoId || !resto.some((p) => ROTULO.has(p)) };
    }
  }
  const comId = partes.findIndex((p) => Object.hasOwn(COM_ID, p));
  if (comId >= 0) {
    const resto = partes.filter((_, i) => i !== comId);
    if (resto.some((p) => IDENTIFICADOR.has(p) || /^cod(?:igo|e)?$/.test(p)) && resto.every((p) => IDENTIFICADOR.has(p) || ROTULO.has(p) || NEUTRO.has(p))) {
      return { familia: COM_ID[partes[comId]!]!, identificador: resto.some((p) => IDENTIFICADOR.has(p)) };
    }
  }
  for (const candidato of [plano(nome), ...partes]) {
    const junto = JUNTO.exec(candidato);
    // Um pedaço só conta com o sufixo ou prefixo de id: `fazenda.area` não escolhe a fazenda.
    if (junto && (candidato === plano(nome) || junto[1] || junto[3])) {
      const marca = junto[3] ?? junto[1];
      return { familia: FAMILIAS[junto[2]!]!, identificador: !marca || IDENTIFICADOR.has(marca) };
    }
  }
  return null;
}

/** O argumento escolhe fazenda, Organização ou tenant? Vale para qualquer caixa, separador e prefixo comum. */
export function ehArgumentoDeTenant(nome: string): boolean {
  return lerNome(nome) !== null;
}

// ---------------------------------------------------------------------------
// Nome que parece de escopo: a palavra vale em qualquer posição, também colada
// ---------------------------------------------------------------------------
/** Longas o bastante para valer dentro de outro nome: `codfilial`, `minhafazendaatual`. */
const PALAVRA_LONGA = /fazenda|hacienda|propriedade|propiedad|estabelecimento|establishment|coligada|filia(?:l|is)|sucursa(?:l|is)|subsidiar[iy]|empresa|companhia|company|companies|organi[sz]ac(?:ao|oes|ion)|organi[sz]ation|tenant|inquilino/;
const ID_COLADO = "ids?|uuids?|guid|codigos?|codes?|cod|cd|num|nr|pk|fk";
const ADORNO = `(?:${ID_COLADO}|numero|nomes?|names?|slug|sigla|key|chave|sel|ref|my|in|p|x|v)`;
/** Curtas: dentro de outra palavra seriam outra coisa (`organico`, `branch`, `produto_ref`). Só inteiras ou com adorno. */
const PALAVRA_CURTA = new RegExp(`^${ADORNO}{0,3}(?:farm|org|sitio|rancho|ranch|finca|granja|chacara|haras|estancia|produtora?)(?:s|es)?${ADORNO}{0,3}$`);
/** Abreviadas ou de duplo sentido: só com id ou código (`cod_emp`, `idfil`, `property_id`). */
const ABREVIADAS = "faz|fzda?|emp|empr|fil|estab|estabel|cia|prop|property|properties|branch|branches|clientes?|clients?|customers?|accounts?";
const ABREVIADA = new RegExp(`^(?:${ABREVIADAS})$`);
const ABREVIADA_COLADA = new RegExp(`^(?:p|x)?(?:(?:${ID_COLADO})(?:${ABREVIADAS})|(?:${ABREVIADAS})(?:${ID_COLADO}))$`);
const MARCA_DE_ID = new RegExp(`^(?:${ID_COLADO}|numero|identificador|identifier)$`);
/** Sem palavra de escopo, mas usadas para dizer "de quem": contam só em ferramenta com escopo, onde ninguém as conferiu. */
const VAGA = /^(?:unidades?|units?|alvos?|targets?|lojas?|stores?|workspaces?|entidades?|entity|entities|business|escopos?|scopes?|owner|dono|proprietario|cnpj|emp|faz|fil|estab|inscricao)$/;
const LIGACAO = new Set(["da", "de", "do", "das", "dos", "of", "the", "atual", "selecionada", "selecionado", "selected"]);

/** Pedaços do nome, por separador e por maiúscula, já sem acento, codificação e números. */
function pedacos(nome: string): string[] {
  const aberto = semAcento(textoAberto(nome));
  const porMaiuscula = aberto.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2");
  return [...new Set([aberto, porMaiuscula].flatMap((t) => t.toLowerCase().split(/[^a-z]+/)))].filter(Boolean);
}

const MARCA_COLADA = new RegExp(`^(?:p|x)?(?:${ID_COLADO})|(?:${ID_COLADO})$`);
const temMarcaDeId = (nome: string) => pedacos(nome).some((p) => MARCA_DE_ID.test(p)) || MARCA_COLADA.test(plano(nome));

/** O nome tem palavra de escopo em qualquer posição, idioma, caixa ou separador. Inclui `ehArgumentoDeTenant`. */
export function pareceCampoDeEscopo(nome: string): boolean {
  if (ehArgumentoDeTenant(nome) || PALAVRA_LONGA.test(plano(textoAberto(nome)))) return true;
  const partes = pedacos(nome);
  return partes.some((p) => PALAVRA_CURTA.test(p) || ABREVIADA_COLADA.test(p)) || (partes.some((p) => ABREVIADA.test(p)) && partes.some((p) => MARCA_DE_ID.test(p)));
}

/** `unidade`, `p_alvo_id`: a palavra vaga sozinha. `unidade_medida` e `peso_alvo` dizem outra coisa. */
function ehNomeVago(nome: string): boolean {
  const partes = pedacos(nome);
  const vaga = (p: string) => VAGA.test(p) || VAGA.test(p.replace(MARCA_COLADA, ""));
  return partes.some(vaga) && partes.every((p) => vaga(p) || MARCA_DE_ID.test(p) || ROTULO.has(p) || NEUTRO.has(p) || LIGACAO.has(p));
}

/** Palavra de escopo que, sozinha, já nomeia uma fazenda ou Organização. No singular: em `fazendaselecionada`, o `s` é da outra palavra. */
const PALAVRA_DE_TENANT = new RegExp(`${NOMES.split("|").filter((nome) => !nome.endsWith("s")).join("|")}|organizacoes|hacienda`, "g");
const PALAVRA_DE_ESCOPO = new RegExp(`${PALAVRA_DE_TENANT.source}|${PALAVRA_LONGA.source}|produtora?|sitio|rancho|ranch|finca|granja|chacara|haras`, "g");
/** O que não muda de quem o campo fala: id, rótulo, prefixo neutro e qualificador (`atual`, `selecionada`). */
const SO_QUALIFICA =
  /^(?:s|es|ids?|uuids?|guid|cod(?:igos?|es?)?|cd|cnpj|cpf|ref|key|chave|numero|nomes?|names?|slug|sigla|[pxv]|in|my|minhas?|meu|nossa|sua|esta|essa|d[aeo]s?|of|the|atual|ativ[ao]|active|current|selecionad[ao]|selected|escolhid[ao]|chosen|padrao|default|principal|alvo|target|origem|destino|source|destination|from|to|usuari[ao]|user)+$/;

/** Tirada a palavra de escopo, só sobra id, rótulo ou qualificador: `fazenda_selecionada`, `minhafazendaatual`. */
function soNomeia(nome: string, palavra: RegExp): boolean {
  const limpo = plano(textoAberto(nome)).replace(/\d/g, "");
  if (limpo.length > 80) return false;
  const resto = limpo.replace(palavra, " ").trim();
  return resto !== limpo && resto.split(" ").every((parte) => parte === "" || SO_QUALIFICA.test(parte));
}

/** Escolhe a fazenda ou a Organização sem outra leitura possível: nem o administrador entrega ao modelo. */
function escolheTenantSempre(nome: string): boolean {
  return ehArgumentoDeTenant(nome) || soNomeia(nome, PALAVRA_DE_TENANT) || (temMarcaDeId(nome) && (citaTenant(nome) || soNomeia(nome, PALAVRA_DE_ESCOPO)));
}

/** O valor é o próprio nome de um escopo: `fazendas`, `empresa`, `codfilial`. "Fazenda Boa Vista" não é. */
const ehNomeDeEscopo = (valor: unknown): valor is string => typeof valor === "string" && /^\s*[^\s]+\s*$/.test(valor) && valor.length <= 80 && soNomeia(valor, PALAVRA_DE_ESCOPO);

// ---------------------------------------------------------------------------
// Identificador: diz "qual", sem dizer de quê
// ---------------------------------------------------------------------------
const PEDACO_DE_ID = /^(?:ids?|uuids?|guids?|cod(?:igos?|es?)?|cd|cnpjs?|cpfs?|cpfcnpj|cnpjcpf|inscr(?:icao|icoes)?|identificador(?:es)?|identifiers?|pk|fk)$/;
/** Colado: `loteid`, `idlote`, `codlote`. As exceções são palavras comuns. */
const ID_NO_NOME = /^(?:id(?!ade|eal|eia|ioma|os[oa]|entif|le$)|cod(?!orn|ec|inome)|cnpj|cpf|inscr|uuid)[a-z]+$|^[a-z]{2,}(?:ids?|uuids?|guid|cod|codigo|cnpj|cpf)$/;
const NAO_E_ID = /(?:covid|gr[ai]ds?|valid|paids?|bids?|hybrid|android|solid|fluid|raid|avoid|acid|humid|rapid|liquid|kids?)$/;

function ehIdentificador(nome: string): boolean {
  return pedacos(nome).some((p) => PEDACO_DE_ID.test(p) || (ID_NO_NOME.test(p) && !NAO_E_ID.test(p)));
}

/** `unidade: "kg"` é medida; `unidade: "U1"` pode ser a unidade produtiva. */
const EH_UNIDADE = /^(?:unidades?|units?)$/;
const UNIDADE_DE_MEDIDA =
  "(?:kg|g|mg|mcg|ui|t|ton|toneladas?|quilos?|gramas?|@|arrobas?|sc|sacas?|sacos?|l|lt|litros?|ml|ha|hectares?|m[23]?|metros?|cm|mm|km|ua|cab|cabecas?|un|und|unid|unidades?|pc|pcs|pecas?|cx|caixas?|doses?|fardos?|rolos?|frascos?|ampolas?|baldes?|bags?|big ?bags?|galao|galoes|vidros?|comprimidos?|pacotes?|bisnagas?|seringas?|tambor(?:es)?|latas?|pares|par|duzias?|h|horas?|min|minutos?|dias?|mes|meses|ano|r[$]|us[$]|reais|%|°?[cf]|celsius|fahrenheit|metric|imperial)";
/** Uma unidade ou a razão entre duas ou três: `kg`, `R$/@`, `kg/ha/dia`. */
const MEDIDA = new RegExp(`^${UNIDADE_DE_MEDIDA}[.]?(?: ?(?:/|por) ?${UNIDADE_DE_MEDIDA}[.]?){0,2}$`);
const ehMedida = (nome: string, valor: unknown) => EH_UNIDADE.test(plano(nome)) && typeof valor === "string" && MEDIDA.test(semAcento(valor).trim().toLowerCase());

const palavras = (texto: string) => semAcento(texto).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** O nome fala de fazenda ou Organização, mesmo sem escolher uma: `consultar_fazenda`, `dadosDaFazenda`. */
const citaTenant = (nome: string) => palavras(nome).some((p) => Object.hasOwn(FAMILIAS, p)) || /fazenda|tenant|organi[sz]a(?:cao|coes|tion)/.test(plano(nome));

/** Família do recurso: `consultar_fazenda`, `/filiais`. */
const palavraDoRecurso = (recurso: string) => palavras(recurso).find((p) => Object.hasOwn(FAMILIAS, p)) ?? palavras(recurso).find((p) => Object.hasOwn(COM_ID, p));

/** Nomes que só dizem de quem é o id pelo contexto: `id` dentro de uma ferramenta de fazenda. */
const GENERICO_ID = new Set(["id", "ids", "uuid", "uuids", "slug", "codigo", "cod", "code"]);
const GENERICO = new Set([...GENERICO_ID, "codigos", "codes", "guid", "identificador", "identifier", "numero", "nome", "name", "key", "cnpj"]);

/**
 * Ferramenta ou recurso de fazenda/Organização em que um `id` solto escolhe o tenant. Se ela já
 * declara o campo próprio (`fazenda_id`), o `id` é de outra coisa. O campo da outra família não basta:
 * em `consultar_fazenda(id, organization_id)`, o `id` segue sendo o da fazenda.
 */
export function idGenericoEhTenant(recurso: string, campos: readonly string[]): boolean {
  if (!pareceCampoDeEscopo(recurso)) return false;
  const palavra = palavraDoRecurso(recurso);
  const familia = palavra ? (FAMILIAS[palavra] ?? COM_ID[palavra]) : undefined;
  return !campos.some((campo) => {
    const lido = lerNome(campo);
    return lido !== null && lido.familia === familia;
  });
}

// ---------------------------------------------------------------------------
// Texto que carrega um filtro de tenant (query, SQL, PostgREST, JSON serializado)
// ---------------------------------------------------------------------------
/**
 * Quanto o campo se parece com uma consulta: `FILTRO` leva um filtro escrito pelo modelo, e qualquer menção a
 * tenant é recusada; `BUSCA` também recebe pergunta em português, e a menção só conta com operador ou cara de consulta.
 */
const TEXTO = 0;
const BUSCA = 1;
const FILTRO = 2;
type Consulta = typeof TEXTO | typeof BUSCA | typeof FILTRO;
const CAMPO_DE_FILTRO = /sql|filt(?:er|ro)|where|^condic(?:ao|oes)$|condition|statement|graphql|^(?:gql|cql|jql|select|order|orderby|and|or|on)$/;
const CAMPO_DE_BUSCA = /quer(?:y|ies)|consulta|busca|search|pesquisa|^q$/;
const MENCAO_EM_CONSULTA = /fazenda|tenant|organi[sz]a(?:cao|coes|tion)|(?:^|[^a-z])(?:farms?|orgs?)(?:$|[^a-z]|ids?(?:$|[^a-z])|uuids?(?:$|[^a-z]))/;
/** Texto escrito como consulta, em qualquer campo. */
const PARECE_CONSULTA = /\b(?:select|where|having|join|union)\b|[{}]|\.(?:eq|neq|in|not|is|like|ilike|gte?|lte?)\./;
/** `fazenda=22`, `fazenda:"x"`: filtro colado. "Meta da fazenda = 1,2" e "peso da fazenda > 480" são texto. */
const FILTRO_COLADO = /(?:^|[^a-z0-9])(?:fazendas?|farms?|tenants?|orgs?|organi[sz]a(?:cao|coes|tions?))(?:[=:]|[<>!]=?)[^\s=]/;
/** Endereço que aponta para uma fazenda: `/fazendas/22/animais`. */
const CAMINHO_DE_TENANT = /^(?:https?:\/\/[^/]+)?\/(?:.*\/)?(?:fazendas?|farms?|tenants?|orgs?|organi[sz]a(?:cao|coes|tions?))\/[^/?\s]+/;
/** Instrução SQL ou GraphQL inteira, e as formas curtas (`table lotes`, `{ lotes { id } }`). */
const INSTRUCAO_LIVRE = new RegExp(
  [
    "^(?:select|insert|update|delete|merge|call|exec(?:ute)?|explain|truncate|drop|alter|create)\\b[\\s\\S]*\\b(?:from|into|set|select|table|function|procedure)\\b",
    "^with\\s+(?:recursive\\s+)?[\\w\"]+\\s*(?:\\([^)]*\\)\\s*)?as\\s*(?:(?:not\\s+)?materialized\\s*)?\\(",
    "^(?:query|mutation|subscription)\\b[^{]*\\{",
    "^\\{\\s*\\w+\\s*(?:\\([^)]*\\)\\s*)?\\{",
    "^table\\s+[\\w.\"]+$",
    "^show\\s+(?:tables|databases|schemas|columns|all)\\b",
    "^select\\s+(?:\\d+$|\\*|[\\w.\"]+\\s*\\()",
    "^values\\s*\\(",
    "^set\\s+(?:(?:local|session)\\s+)?(?:role\\b|[\\w.\"]+\\s*(?:=|to\\b))",
    "^(?:call|exec)\\s+[\\w.\"]+\\s*(?:\\(|$)",
    "^do\\s+\\$",
    "^copy\\s+[\\s\\S]*\\b(?:to|from)\\s",
  ].join("|"),
);
const COMENTARIO_NO_INICIO = /^(?:[\s(;]|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$))+/;
/** Cada instrução é lida sem os comentários e parênteses que vierem antes dela. */
const ehInstrucaoLivre = (texto: string) =>
  textoAberto(texto).toLowerCase().split(/;/).some((parte) => INSTRUCAO_LIVRE.test(parte.replace(COMENTARIO_NO_INICIO, "").trimEnd()));

/** Texto lido por chamada. Acima disso a conferência ficaria cara, e a chamada é recusada. */
const LIMITE_DO_TEXTO = 120_000;
function tamanhoDoTexto(valor: unknown): number {
  if (typeof valor === "string") return valor.length;
  if (Array.isArray(valor)) return valor.reduce<number>((total, item) => total + 1 + tamanhoDoTexto(item), 0);
  return ehObjeto(valor) ? Object.entries(valor).reduce((total, [nome, v]) => total + nome.length + 1 + tamanhoDoTexto(v), 0) : 0;
}

/** Desfaz as codificações que esconderiam o nome do campo do leitor daqui, e não do destino. */
function textoAberto(texto: string): string {
  let lido = texto;
  for (let i = 0; i < 3; i += 1) {
    try {
      const proximo = decodeURIComponent(lido);
      if (proximo === lido) break;
      lido = proximo;
    } catch {
      break;
    }
  }
  return lido.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))).replace(/\/\*[\s\S]*?\*\/|\p{Cf}/gu, "");
}

/** Diz se um nome é de escopo nesta concessão (já sem os `camposDoModelo`). */
type EhEscopo = (nome: string) => boolean;

const OPERADOR = /^(?:[=<>!]+|eq|neq?|in|not|is|like|ilike|gte?|lte?|equals?|igual|contains?|contem|between)$/i;
const TEM_OPERADOR = /[=<>]|\b(?:equals?|igual|i?like)\b|:\s*\S/;
/** `codfilial=3`, `"id_da_fazenda": "x"`. */
const NOME_COM_VALOR = /(?<![\p{L}\p{N}_.-])([\p{L}\p{N}_.-]+)["'`\])]*(?:[=:]|[<>!]=?)[^\s=]/gu;

/** `cnpj = 22`, `imovel_id >= 22`, `imovel_id in (22)`: comparação escrita com espaço. */
const COMPARACAO = /(?<![\p{L}\p{N}_-])([\p{L}\p{N}_-]+)["'`\])]{0,3}\s{0,10}(?:[=<>]|[!]=|(?:not\s{1,10})?in\s{0,10}\(|\b(?:eq|is|i?like)\s{1,10}\S)/giu;
/** PostgREST: `imovel_id.eq.22`. */
const FILTRO_COM_PONTO = /(?<![\p{L}\p{N}_-])([\p{L}\p{N}_-]+)[.](?:not[.])?(?:eq|neq|in|is|i?like|gte?|lte?|match|cs|cd)[.]/giu;
/** `imovel_id: 22`: com espaço, só o nome escrito com `_` conta. "CNPJ: 12..." é um rótulo. */
const ROTULO_TECNICO = /(?<![\p{L}\p{N}_-])([\p{L}\p{N}-]+_[\p{L}\p{N}_-]+)["'`\])]{0,3}\s{0,10}:\s{0,10}\S/gu;
/** Consulta de um endereço completo: `https://...?imovel_id=22`. O `?id=3` de uma página não conta. */
const CONSULTA_NO_ENDERECO = /[?&]([\p{L}\p{N}-]*_[\p{L}\p{N}_-]*)=[^&#\s]/gu;

/** Nomes usados no texto como campo de filtro: os colados valem também para nome vago (`loja=3`); os demais, só para identificador. */
function camposNoTexto(texto: string, exige: (nome: string) => boolean): string[] {
  const nomes = (re: RegExp) => [...texto.matchAll(re)].map(([, nome = ""]) => nome);
  if (/^\s*[a-z]+:\/\//i.test(texto)) return nomes(CONSULTA_NO_ENDERECO).filter(exige);
  return [
    ...nomes(NOME_COM_VALOR).filter(exige),
    ...[COMPARACAO, FILTRO_COM_PONTO, ROTULO_TECNICO].flatMap(nomes).filter((nome) => ehIdentificador(nome) && exige(nome)),
  ];
}

/** Escrito como nome de campo, e não como palavra de uma frase. */
const ehNomeTecnico = (palavra: string) => palavra.includes("_") || temMarcaDeId(palavra);

const PARECE_VALOR_DE_ID = /\d|^[^\s]+[-_][^\s]+$/;
const ARQUIVO = /^[^\d]*\.(?:pdf|xlsx?|csv|docx?|txt|png|jpe?g)$/i;

/** `/empresas/22/lotes`, `filiais/3`, `fazendas/boa-vista/animais`. Endereço completo só conta com nome técnico: `https://site.com/company/x` é uma página. */
function caminhoDeEscopo(texto: string, ehEscopo: EhEscopo): boolean {
  const caminho = texto.trim();
  if (/\s/.test(caminho) || !caminho.includes("/")) return false;
  const completo = /^[a-z]+:\/\//i.test(caminho);
  const partes = caminho.replace(/^[a-z]+:\/\/[^/]*/i, "").split(/[/?#]/);
  return partes.some((parte, i) => {
    const seguinte = partes[i + 1];
    return Boolean(seguinte) && ehEscopo(parte) && (completo ? ehNomeTecnico(parte) : (caminho.startsWith("/") && !ARQUIVO.test(seguinte!)) || PARECE_VALOR_DE_ID.test(seguinte!));
  });
}

/** "Produtor:João", "fazenda:Boa Vista": rótulo e nome próprio, sem o espaço. */
const ROTULO_COM_NOME = /(?<![\p{L}\p{N}_.-])(\p{L}+):(?=\p{Lu}\p{Ll})/gu;

function textoCitaEscopo(lido: string, consulta: Consulta, ehEscopo: EhEscopo): boolean {
  const normal = semAcento(lido).toLowerCase();
  const filtra = PARECE_CONSULTA.test(normal) || (consulta !== TEXTO && TEM_OPERADOR.test(normal));
  const nomes = lido.match(/[\p{L}\p{M}\p{N}_-]+/gu) ?? [];
  return (
    nomes.some((nome) => !Object.hasOwn(FAMILIAS, plano(nome)) && (filtra || ehNomeTecnico(nome)) && ehEscopo(nome)) ||
    [...lido.matchAll(NOME_COM_VALOR)].some(([, nome = ""]) => ehEscopo(nome)) ||
    caminhoDeEscopo(lido, ehEscopo)
  );
}

function textoEscolheTenant(texto: string, consulta: Consulta, ehEscopo: EhEscopo): boolean {
  const aberto = textoAberto(texto);
  const lido = consulta === TEXTO ? aberto.replace(ROTULO_COM_NOME, "$1: ") : aberto;
  const inicio = lido.trimStart()[0];
  if (inicio === "{" || inicio === "[") {
    try {
      if (contemTenant(JSON.parse(lido), consulta, ehEscopo)) return true;
    } catch {
      // Não é JSON: vale a leitura como texto.
    }
  }
  const normal = semAcento(lido).toLowerCase();
  const filtra = consulta === FILTRO || PARECE_CONSULTA.test(normal) || (consulta === BUSCA && (TEM_OPERADOR.test(normal) || /\bfrom\s+\S/.test(normal)));
  if (filtra && MENCAO_EM_CONSULTA.test(normal)) return true;
  if (FILTRO_COLADO.test(normal) || (CAMINHO_DE_TENANT.test(normal.trim()) && !ARQUIVO.test(normal.trim().split("/").at(-1)!))) return true;
  if (textoCitaEscopo(lido, consulta, ehEscopo)) return true;
  return citaCampoDeTenant(lido);
}

/** Em texto comum, "fazenda" passa; o nome de um campo (`fazenda_id`, `organizationId`) não. */
const citaCampoDeTenant = (texto: string) =>
  (semAcento(texto).match(/[\p{L}\p{N}_-]+/gu) ?? []).some((palavra) => !Object.hasOwn(FAMILIAS, plano(palavra)) && ehArgumentoDeTenant(palavra));

const CHAVE_DE_CAMPO = new Set(["campo", "field", "coluna", "column", "key", "chave", "name", "nome", "property", "propriedade", "path", "left", "param", "attribute", "atributo", "k", "attr", "dimension", "dimensao", "fieldname", "columnname", "propertyname", "nomedocampo", "parametro"]);
/** Nestas, o valor pode ser o nome de uma pessoa ou lugar: só conta se estiver escrito como nome de campo. */
const CHAVE_AMBIGUA = new Set(["key", "chave", "name", "nome", "path", "k"]);
const PALAVRA_UNICA = /^[^\s]+$/;

/** `{ campo: "fazenda", valor: "..." }` */
function filtroEscolheTenant(objeto: Json, ehEscopo: EhEscopo): boolean {
  const entradas = Object.entries(objeto);
  return entradas.length > 1 && entradas.some(([chave, valor]) => {
    if (!CHAVE_DE_CAMPO.has(plano(chave)) || typeof valor !== "string") return false;
    return ehArgumentoDeTenant(valor) || ((PALAVRA_UNICA.test(valor) || !CHAVE_AMBIGUA.has(plano(chave))) && ehEscopo(valor));
  });
}

/** Chave que diz sobre o que é o objeto, e chave que leva o "qual": `{ tipo: "fazenda", id: "22" }`. */
const CHAVE_DE_RECURSO = /^(?:table|tabela|recurso|resource|entidade|entity|collection|colecao|endpoint|rota|route)$/;
const CHAVE_DE_VALOR = /^(?:valor(?:es)?|values?|igual|equals?|eq|in|val|v|is|contem|contains|slug)$/;

/** O objeto aponta para uma fazenda ou Organização pelo valor, em vez de pelo nome do campo. */
function objetoApontaEscopo(objeto: Json): boolean {
  const entradas = Object.entries(objeto);
  return entradas.some(([chave, valor]) => {
    if (!ehNomeDeEscopo(valor)) return false;
    return CHAVE_DE_RECURSO.test(plano(chave)) || entradas.some(([outra, v]) => outra !== chave && v !== null && v !== "" && (CHAVE_DE_VALOR.test(plano(outra)) || ehIdentificador(outra)));
  });
}

/** `["empresa", "22"]`. Uma lista de palavras (`["fazenda", "seca"]`) não aponta para nada. */
const parApontaEscopo = (lista: unknown[]) => ehNomeDeEscopo(lista[0]) && ehParComValor(lista);

/** `["nome", 22]`, `["nome", "22"]` */
const ehParComValor = (lista: unknown[]) =>
  lista.length === 2 && (typeof lista[1] === "number" || (typeof lista[1] === "string" && PARECE_VALOR_DE_ID.test(lista[1])));

/** `["fazenda", "eq", "..."]`, `["=", "codfilial", 3]` */
function listaEscolheTenant(lista: unknown[], ehEscopo: EhEscopo): boolean {
  if (lista.length < 2) return false;
  const filtra = lista.some((item) => typeof item === "string" && OPERADOR.test(item.trim())) || (typeof lista[0] === "string" && typeof lista[1] === "number");
  return filtra && lista.some((item) => typeof item === "string" && PALAVRA_UNICA.test(item) && ehEscopo(item));
}

const ehObjeto = (valor: unknown): valor is Json => valor !== null && typeof valor === "object" && !Array.isArray(valor);

/** O campo herda a leitura do que o contém: dentro de `filtros`, tudo é filtro. */
function leituraDoCampo(nome: string, herdada: Consulta): Consulta {
  if (herdada === FILTRO || CAMPO_DE_FILTRO.test(plano(nome))) return FILTRO;
  return CAMPO_DE_BUSCA.test(plano(nome)) ? BUSCA : herdada;
}

function contemTenant(valor: unknown, consulta: Consulta, ehEscopo: EhEscopo): boolean {
  if (typeof valor === "string") return textoEscolheTenant(valor, consulta, ehEscopo);
  if (Array.isArray(valor)) return listaEscolheTenant(valor, ehEscopo) || valor.some((item) => contemTenant(item, consulta, ehEscopo));
  if (!ehObjeto(valor)) return false;
  return (
    filtroEscolheTenant(valor, ehEscopo) ||
    Object.entries(valor).some(([chave, v]) => ehEscopo(chave) || contemTenant(v, leituraDoCampo(chave, consulta), ehEscopo))
  );
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
const MAPAS_DE_SCHEMA = new Set(["properties", "$defs", "definitions", "patternProperties", "dependentSchemas"]);
const DADOS_DO_SCHEMA = new Set(["enum", "const", "default", "examples"]);

/** `generico`: aqui dentro, um `id` solto é o da fazenda ou Organização. */
type DoServidor = (nome: string, generico: boolean) => boolean;

function semCamposDoServidor(no: unknown, doServidor: DoServidor, generico: boolean): unknown {
  if (Array.isArray(no)) return no.map((item) => semCamposDoServidor(item, doServidor, generico));
  if (!ehObjeto(no)) return no;
  return Object.fromEntries(
    Object.entries(no).map(([chave, valor]) => {
      if (DADOS_DO_SCHEMA.has(chave)) return [chave, valor];
      if (chave === "required" && Array.isArray(valor)) return [chave, valor.filter((nome) => !doServidor(String(nome), generico))];
      if (MAPAS_DE_SCHEMA.has(chave) && ehObjeto(valor)) {
        const campos = Object.entries(valor).filter(([nome]) => chave !== "properties" || !doServidor(nome, generico));
        return [chave, Object.fromEntries(campos.map(([nome, sub]) => [nome, semCamposDoServidor(sub, doServidor, generico || citaTenant(nome))]))];
      }
      return [chave, semCamposDoServidor(valor, doServidor, generico)];
    }),
  );
}

function semChavesDoServidor(valor: unknown, doServidor: DoServidor, generico: boolean): unknown {
  if (Array.isArray(valor)) return valor.map((item) => semChavesDoServidor(item, doServidor, generico));
  if (!ehObjeto(valor)) return valor;
  return Object.fromEntries(
    Object.entries(valor)
      .filter(([nome]) => !doServidor(nome, generico))
      .map(([nome, v]) => [nome, semChavesDoServidor(v, doServidor, generico || citaTenant(nome))]),
  );
}

/** Algum campo do schema, em qualquer nível, recebe valor do servidor? */
function schemaTemCampo(no: unknown, doServidor: DoServidor, generico: boolean): boolean {
  if (Array.isArray(no)) return no.some((item) => schemaTemCampo(item, doServidor, generico));
  if (!ehObjeto(no)) return false;
  return Object.entries(no).some(([chave, valor]) => {
    if (DADOS_DO_SCHEMA.has(chave)) return false;
    if (MAPAS_DE_SCHEMA.has(chave) && ehObjeto(valor)) {
      return Object.entries(valor).some(([nome, sub]) => (chave === "properties" && doServidor(nome, generico)) || schemaTemCampo(sub, doServidor, generico || citaTenant(nome)));
    }
    return schemaTemCampo(valor, doServidor, generico);
  });
}

/** O objeto aceita qualquer chave? Sem `properties`, ou dito pela integração. */
const objetoLivre = (nos: Json[]) =>
  nos.every((no) => !ehObjeto(no.properties)) || nos.some((no) => no.additionalProperties === true || ehObjeto(no.additionalProperties) || ehObjeto(no.patternProperties));

/** O nó e tudo que ele compõe (`$ref`, `allOf`, `anyOf`, `oneOf`). */
function partesDoSchema(no: unknown, raiz: unknown, vistos = new Set<unknown>()): Json[] {
  if (!ehObjeto(no) || vistos.has(no)) return [];
  vistos.add(no);
  const partes: Json[] = [no];
  if (typeof no.$ref === "string" && no.$ref.startsWith("#")) {
    const alvo = no.$ref.slice(1).split("/").filter(Boolean)
      .reduce<unknown>((atual, passo) => (ehObjeto(atual) ? atual[passo.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined), raiz);
    partes.push(...partesDoSchema(alvo, raiz, vistos));
  }
  for (const chave of ["allOf", "anyOf", "oneOf"]) {
    const itens = no[chave];
    if (Array.isArray(itens)) for (const item of itens) partes.push(...partesDoSchema(item, raiz, vistos));
  }
  for (const chave of ["then", "else"]) partes.push(...partesDoSchema(no[chave], raiz, vistos));
  return partes;
}

// ---------------------------------------------------------------------------
// Ferramenta
// ---------------------------------------------------------------------------
export interface OpcoesDeEscopo {
  grant: Pick<ConcessaoFerramenta, "organizationId">;
  escopo: EscopoDaConcessao;
  /** Nome do recurso ou da ferramenta: em `consultar_fazenda`, o `id` é o da fazenda. */
  recurso?: string;
  /** Campos do topo com nome genérico que valem como tenant: `{ id: "fazenda_id" }` em `/fazendas/{id}`. */
  apelidos?: Readonly<Record<string, string>>;
  /** Campos que viram trecho do caminho: neles, `fazendas` escolheria o recurso. */
  camposDeCaminho?: readonly string[];
  /** Nomes pelos quais `camposDoModelo` pode citar esta ferramenta (`consultar_lote.id`). */
  nomes?: readonly string[];
  /** Cabeçalhos ou variáveis que a concessão já envia (`X-Tenant-Id` do cofre): valem como valor do servidor. */
  nomesFixos?: readonly string[];
  /** Avisa quem administra. Uma falha aqui não muda a resposta. */
  aoRecusar?: (code: CodigoDeRecusa) => void | Promise<void>;
}

export const CODIGOS_DE_RECUSA = ["ESCOPO_NAO_RESOLVIDO", "ESCOPO_DO_SERVIDOR", "CREDENCIAL_NAO_RESTRITA", "CAMPO_NAO_DECLARADO", "TEXTO_LONGO_DEMAIS"] as const;
export type CodigoDeRecusa = (typeof CODIGOS_DE_RECUSA)[number];

class EscopoRecusado extends Error {
  constructor(readonly code: CodigoDeRecusa, message: string) {
    super(message);
  }
}

const CAMPO_LIVRE = /sql|graphql|^(?:gql|cql|statement|instrucao)$/;
const CAMPO_QUE_PODE_SER_LIVRE = /^(?:q|query|consulta|comando|command|statement|script|where|body)$/;
const FALA_DE_CONSULTA_LIVRE = /sql|graphql|postgres|bigquery|(?:execut|run|rod)[a-z]* ?(?:a |uma )?(?:query|consulta)|(?:query|consulta) livre/;

/** A ferramenta recebe SQL ou GraphQL escrito pelo modelo? */
function aceitaConsultaLivre(tool: AnyTool, recurso: string, schema: Json): boolean {
  const ferramenta = palavras(`${tool.id} ${recurso} ${tool.description ?? ""}`).join(" ");
  const olhar = (no: unknown): boolean => {
    if (Array.isArray(no)) return no.some(olhar);
    if (!ehObjeto(no)) return false;
    const campos = ehObjeto(no.properties) ? Object.entries(no.properties) : [];
    return (
      campos.some(([nome, sub]) => {
        if (ehObjeto(sub) && ["number", "integer", "boolean"].includes(String(sub.type))) return false;
        if (CAMPO_LIVRE.test(plano(nome))) return true;
        const descricao = ehObjeto(sub) && typeof sub.description === "string" ? palavras(sub.description).join(" ") : "";
        return CAMPO_QUE_PODE_SER_LIVRE.test(plano(nome)) && FALA_DE_CONSULTA_LIVRE.test(`${ferramenta} ${descricao}`);
      }) || Object.values(no).some(olhar)
    );
  };
  return olhar(schema);
}

/** Envolve a ferramenta por fora da Aprovação Humana: quem aprova já vê o valor do servidor. */
export function comEscopoDoServidor(tool: AnyTool, opcoes: OpcoesDeEscopo): AnyTool {
  const { grant } = opcoes;
  const { escopoServidor, usarIdDaOrganizacao, credencialRestrita } = opcoes.escopo;
  const recurso = opcoes.recurso ?? "";
  const apelidos = opcoes.apelidos ?? {};
  const comEscopo = usarIdDaOrganizacao || Object.keys(escopoServidor).length > 0;
  const nomesDaFerramenta = new Set([tool.id, recurso, ...(opcoes.nomes ?? [])].filter(Boolean).map(plano));
  const liberados = new Set(
    opcoes.escopo.camposDoModelo.flatMap((nome) => {
      // O campo também pode ter ponto no nome: em `consultar.documento.tipo`, é `documento.tipo`.
      const soAqui = [...nome.matchAll(/\./g)]
        .map(({ index }) => [nome.slice(0, index), nome.slice(index + 1)] as const)
        .filter(([ferramenta, campo]) => nomesDaFerramenta.has(plano(ferramenta)) && !escolheTenantSempre(campo))
        .map(([, campo]) => plano(campo));
      return escolheTenantSempre(nome) ? soAqui : [plano(nome), ...soAqui];
    }),
  );
  const fixoNaConcessao = (opcoes.nomesFixos ?? []).some(ehArgumentoDeTenant);
  const camposDeCaminho = new Set(opcoes.camposDeCaminho ?? []);
  // Palavra que só esta concessão usa para o escopo: com `loja` fixada, `cod_loja` também é do servidor.
  const palavrasDaConcessao = Object.keys(escopoServidor)
    .filter((nome) => !pareceCampoDeEscopo(nome))
    .flatMap((nome) => pedacos(nome.split(".").at(-1) ?? ""))
    .filter((p) => p.length > 3 && !MARCA_DE_ID.test(p) && !ROTULO.has(p) && !NEUTRO.has(p) && !LIGACAO.has(p) && !GENERICO.has(p));
  const daConcessao = palavrasDaConcessao.length > 0 ? new RegExp(`^${ADORNO}{0,3}(?:${palavrasDaConcessao.join("|")})(?:s|es)?${ADORNO}{0,3}$`) : null;
  const fixados = new Map(Object.entries(escopoServidor).map(([nome, valor]) => [plano(nome), { nome: lerNome(nome), valor }]));
  /** Ferramenta com escopo em que nenhum campo recebe o valor dele: `unidade` pode ser justamente o que escolhe. */
  let vagoConta = false;
  const recursoForte = citaTenant(recurso);
  const doServidor: DoServidor = (nome, generico) => {
    const lido = plano(nome);
    if (fixados.has(lido) || ehArgumentoDeTenant(nome)) return true;
    if (liberados.has(lido) && !(generico && recursoForte && GENERICO_ID.has(lido))) return false;
    if (generico && GENERICO.has(lido)) return true;
    return pareceCampoDeEscopo(nome) || (vagoConta && ehNomeVago(nome)) || (daConcessao !== null && pedacos(nome).some((p) => daConcessao.test(p)));
  };
  /** Nomes já lidos nesta chamada: um texto longo repete os mesmos. */
  const lidos = new Map<string, boolean>();
  const ehEscopo: EhEscopo = (nome) => {
    const lido = lidos.get(nome) ?? doServidor(nome, false);
    lidos.set(nome, lido);
    return lido;
  };
  /** `unidade` fica à vista: com uma medida (`kg`), o valor é do modelo. */
  const podeSerMedida = (nome: string) => EH_UNIDADE.test(plano(nome)) && !fixados.has(plano(nome)) && !liberados.has(plano(nome));
  const escondido: DoServidor = (nome, generico) => doServidor(nome, generico) && !podeSerMedida(nome);

  const valorDe = (nome: string): unknown => {
    const exato = fixados.get(plano(nome));
    if (exato) return exato.valor;
    const lido = lerNome(nome);
    if (!lido?.identificador) return undefined;
    for (const { nome: outro, valor } of fixados.values()) {
      if (outro?.identificador && outro.familia === lido.familia) return valor;
    }
    return usarIdDaOrganizacao && lido.familia === "organizacao" ? grant.organizationId : undefined;
  };

  /** Em `/empresas/{id}`, o administrador pode dizer que a empresa é outra (um fornecedor). Em `/fazendas/{id}`, não. */
  const apelidoLiberado = (nome: string) => liberados.has(plano(nome)) && !citaTenant(apelidos[nome] ?? "");

  let schema: Json = {};
  let genericoNoTopo = false;
  let inputSchema = tool.inputSchema;
  if (tool.inputSchema) {
    schema = standardSchemaToJSONSchema(tool.inputSchema, { io: "input" }) as Json;
    const topo = ehObjeto(schema.properties) ? schema.properties : {};
    genericoNoTopo = idGenericoEhTenant(recurso, Object.keys(topo));
    vagoConta = comEscopo && Object.keys(apelidos).length === 0 && !schemaTemCampo(schema, doServidor, genericoNoTopo);
    let visivel = semCamposDoServidor(schema, escondido, genericoNoTopo) as Json;
    const comApelido = Object.keys(apelidos).filter((nome) => Object.hasOwn(topo, nome) && !apelidoLiberado(nome));
    if (comApelido.length > 0) {
      visivel = {
        ...visivel,
        properties: Object.fromEntries(Object.entries(visivel.properties as Json).filter(([nome]) => !comApelido.includes(nome))),
        ...(Array.isArray(visivel.required) ? { required: visivel.required.filter((nome) => !comApelido.includes(String(nome))) } : {}),
      };
    }
    // Sem campo do servidor, a ferramenta mantém o schema original.
    if (JSON.stringify(visivel) !== JSON.stringify(schema)) {
      const mostrado = toStandardSchema(visivel as never);
      const padrao = mostrado["~standard"];
      // Uma ação aprovada volta com o valor do servidor no payload: esses campos passam
      // pela validação e são reescritos em `execute`; os demais seguem o schema mostrado.
      inputSchema = {
        "~standard": {
          ...padrao,
          validate: (valor: unknown) => {
            const topoLimpo = ehObjeto(valor) ? Object.fromEntries(Object.entries(valor).filter(([nome]) => !comApelido.includes(nome))) : valor;
            const lido = padrao.validate(semChavesDoServidor(topoLimpo, escondido, genericoNoTopo));
            // A validação de JSON Schema é síncrona; o Mastra recusa a assíncrona.
            return lido instanceof Promise || lido.issues ? lido : { value: valor };
          },
        },
      } as never;
    }
  }

  const consultaLivre = aceitaConsultaLivre(tool, recurso, schema);
  const recusa = (oque: string) =>
    new EscopoRecusado("ESCOPO_DO_SERVIDOR", `${oque} cita ou tenta escolher a fazenda ou a Organização; o servidor é quem define isso. Refaça a chamada sem essa parte.`);
  const semCredencial = () =>
    new EscopoRecusado("CREDENCIAL_NAO_RESTRITA", "Consulta livre só roda quando a concessão declara que a credencial já é restrita à fazenda (config.credencialRestrita). Nada foi enviado; avise o administrador.");

  /** `soDoServidor`: declarar o campo em `camposDoModelo` não o entregaria ao modelo. */
  const naoResolvido = (nome: string, soDoServidor = escolheTenantSempre(nome)) =>
    new EscopoRecusado(
      "ESCOPO_NAO_RESOLVIDO",
      `"${nome}" parece escolher a fazenda, a empresa ou a Organização, o que só o servidor define, e a concessão ainda não tem esse valor. Nada foi enviado; avise o administrador: declare o nome exato em config.escopoServidor${soDoServidor ? "" : " ou, se o campo for de outra coisa, em config.camposDoModelo"}.`,
    );
  const nomeNaDeclaracao = recurso && !/\s/.test(recurso) ? recurso : tool.id;
  const semDeclaracao = (nomes: readonly string[]) => {
    const unicos = [...new Set(nomes)];
    return new EscopoRecusado(
      "ESCOPO_NAO_RESOLVIDO",
      `A concessão não declara ${unicos.map((nome) => `"${nome}"`).join(", ")}. Nada foi enviado; avise o administrador: se o campo não escolhe a fazenda nem a Organização, acrescente ${unicos.map((nome) => `"${nomeNaDeclaracao}.${nome}"`).join(", ")} em config.camposDoModelo; se escolhe, fixe o valor em config.escopoServidor; se a credencial já é restrita à fazenda, use config.credencialRestrita.`,
    );
  };
  /** Data não escolhe uma fazenda. */
  const ehTextoAberto = (valor: string) => valor.trim() !== "" && !/^\d{4}-\d{2}(?:-\d{2}(?:T[\d:.Z+-]+)?)?$/.test(valor.trim());
  /** O campo aceita texto, ou o schema não diz o tipo. */
  const aceitaTexto = (nos: Json[]) => {
    const tipos = nos.flatMap((no) => no.type ?? []);
    return tipos.length === 0 || tipos.includes("string");
  };

  interface Chamada {
    naoDeclarados: string[];
    /** Campos de texto ou de caminho fora de `camposDoModelo`: recusam sempre. */
    semDeclaracao: string[];
    /** Campos do modelo que só valem se a chamada também levar um valor do servidor. */
    aDeclarar: string[];
    recebeuValor: boolean;
  }
  const temCampoDoServidor = (valor: unknown): boolean =>
    Array.isArray(valor) ? valor.some(temCampoDoServidor) : ehObjeto(valor) && Object.entries(valor).some(([nome, v]) => ehEscopo(nome) || temCampoDoServidor(v));

  interface Contexto { topo: boolean; consulta: Consulta; generico: boolean; recurso: string; campo: string; caminho?: boolean }
  const exigeDeclaracao = (nome: string) => !liberados.has(plano(nome)) && (ehIdentificador(nome) || ehNomeVago(nome));

  const lerTexto = (valor: string, ctx: Contexto, chamada: Chamada): string => {
    const liberado = ctx.campo !== "" && liberados.has(plano(ctx.campo));
    // Campo declarado leva texto comum que fala da fazenda; escolher uma dentro dele, não.
    if (textoEscolheTenant(valor, liberado ? TEXTO : ctx.consulta, ehEscopo)) throw recusa("O texto enviado");
    if (credencialRestrita) return valor;
    if (ehInstrucaoLivre(valor)) throw semCredencial();
    if (ctx.caminho && ehNomeDeEscopo(textoAberto(valor).replace(/\.(?:json|xml)$/i, ""))) throw recusa("O caminho pedido");
    if (!liberado && (ctx.caminho || (ehTextoAberto(valor) && !ehMedida(ctx.campo, valor)))) chamada.semDeclaracao.push(ctx.campo);
    // Num campo de consulta, o identificador citado tem a própria declaração.
    if (liberado && ctx.consulta === TEXTO) return valor;
    // `imovel_id=22` num texto escolhe tanto quanto o campo. O endereço de uma página (`https://...?id=3`) não.
    const citado = camposNoTexto(textoAberto(valor), exigeDeclaracao);
    const inicio = valor.trimStart()[0];
    if (inicio === "{" || inicio === "[") {
      try {
        chamada.aDeclarar.push(...lerJson(JSON.parse(valor)));
      } catch {
        // Não é JSON: já foi lido como texto.
      }
    }
    chamada.aDeclarar.push(...citado);
    return valor;
  };
  /** Identificadores deste nível: nos nomes dos campos e em filtro por nome de campo (`{ campo: "imovel_id", valor }`). */
  const identificadores = (valor: Json | unknown[]): string[] => {
    if (Array.isArray(valor)) {
      if (typeof valor[0] === "string" && ehIdentificador(valor[0]) && exigeDeclaracao(valor[0]) && PALAVRA_UNICA.test(valor[0]) && ehParComValor(valor)) return [valor[0]];
      const filtra = valor.length > 1 && valor.some((item) => typeof item === "string" && OPERADOR.test(item.trim()));
      return filtra ? valor.filter((item): item is string => typeof item === "string" && PALAVRA_UNICA.test(item) && exigeDeclaracao(item)) : [];
    }
    const entradas = Object.entries(valor).filter(([, v]) => v !== null && v !== undefined);
    return [
      ...entradas.filter(([nome, v]) => exigeDeclaracao(nome) && !ehMedida(nome, v)).map(([nome]) => nome),
      ...entradas.flatMap(([nome, v]) => (entradas.length > 1 && CHAVE_DE_CAMPO.has(plano(nome)) && typeof v === "string" && PALAVRA_UNICA.test(v) && exigeDeclaracao(v) ? [v] : [])),
    ];
  };
  const lerJson = (valor: unknown): string[] =>
    Array.isArray(valor) || ehObjeto(valor) ? [...identificadores(valor), ...Object.values(valor).flatMap(lerJson)] : [];

  /** `naoDeclarados` junta os campos fora do schema; a recusa vem depois das outras, mais específicas. */
  const aplicar = (valor: unknown, nos: Json[], ctx: Contexto, chamada: Chamada): unknown => {
    if (typeof valor === "string") return lerTexto(valor, ctx, chamada);
    const partes = (filhos: unknown[]) => filhos.flatMap((filho) => partesDoSchema(filho, schema));
    if (Array.isArray(valor)) {
      if (listaEscolheTenant(valor, ehEscopo) || (!credencialRestrita && parApontaEscopo(valor))) throw recusa("O filtro enviado");
      chamada.aDeclarar.push(...identificadores(valor));
      const itens = partes(nos.flatMap((no) => [no.items, ...(Array.isArray(no.prefixItems) ? no.prefixItems : [])]));
      return valor.map((item) => aplicar(item, itens, { ...ctx, topo: false }, chamada));
    }
    if (!ehObjeto(valor)) {
      if (typeof valor === "number" && !credencialRestrita && !liberados.has(plano(ctx.campo)) && (ctx.caminho || aceitaTexto(nos))) chamada.semDeclaracao.push(ctx.campo);
      return valor;
    }
    if (filtroEscolheTenant(valor, ehEscopo) || (!credencialRestrita && objetoApontaEscopo(valor))) throw recusa("O filtro enviado");

    /** Nome completo do campo: o `id` de `/fazendas/{id}` ou de `consultar_fazenda` vira `fazenda_id`. */
    const canonico = (nome: string) => {
      const apelido = ctx.topo && Object.hasOwn(apelidos, nome) ? apelidos[nome] : undefined;
      if (apelido) return apelido;
      return ctx.generico && GENERICO.has(plano(nome)) ? `${palavraDoRecurso(ctx.recurso) ?? plano(ctx.recurso)}_${nome}` : nome;
    };
    /** Nestes, nem a declaração do administrador entrega o campo ao modelo. */
    const soDoServidor = (nome: string) =>
      escolheTenantSempre(nome) || (ctx.generico && recursoForte && GENERICO_ID.has(plano(nome))) || (ctx.topo && Object.hasOwn(apelidos, nome) && citaTenant(apelidos[nome]!));
    const valorDoCampo = (nome: string) => fixados.get(plano(nome))?.valor ?? valorDe(canonico(nome));
    const daqui = (nome: string) =>
      (doServidor(nome, ctx.generico) && !(podeSerMedida(nome) && ehMedida(nome, valor[nome]))) || (ctx.topo && Object.hasOwn(apelidos, nome) && !apelidoLiberado(nome));
    chamada.aDeclarar.push(...identificadores(valor).filter((nome) => !(Object.hasOwn(valor, nome) && daqui(nome))));
    const declarados = (nome: string) => nos.flatMap((no) => (ehObjeto(no.properties) && Object.hasOwn(no.properties, nome) ? [no.properties[nome]] : []));
    const saida = new Map<string, unknown>();
    for (const [nome, v] of Object.entries(valor)) {
      if (!daqui(nome)) {
        const proprios = declarados(nome);
        // Em ferramenta com escopo, o modelo só preenche o que o schema declara; no conteúdo livre, nem o nome vago.
        const estranho = comEscopo && proprios.length === 0 && !liberados.has(plano(nome));
        if (estranho && (ctx.topo || !objetoLivre(nos))) {
          aplicar(v, [], { topo: false, consulta: leituraDoCampo(nome, ctx.consulta), generico: ctx.generico, recurso: ctx.recurso, campo: nome }, { naoDeclarados: [], semDeclaracao: [], aDeclarar: [], recebeuValor: false });
          // Só com campo do servidor dentro, o bloco inteiro fica de fora, sem recusa: o valor certo já segue no campo declarado.
          if (!temCampoDoServidor(v)) chamada.naoDeclarados.push(nome);
          continue;
        }
        if (estranho && ehNomeVago(nome) && !ehMedida(nome, v)) throw naoResolvido(nome);
        const filhos = partes(proprios.length > 0 ? proprios : nos.map((no) => no.additionalProperties));
        const cita = citaTenant(nome);
        saida.set(nome, aplicar(v, filhos, { topo: false, caminho: ctx.topo && camposDeCaminho.has(nome), consulta: leituraDoCampo(nome, ctx.consulta), generico: ctx.generico || cita, recurso: cita ? nome : ctx.recurso, campo: nome }, chamada));
      } else if (valorDoCampo(nome) === undefined) {
        throw naoResolvido(nome, soDoServidor(nome));
      }
    }
    // Campo declarado, obrigatório ou não: sem valor, a integração poderia responder por todas as fazendas.
    const nomes = new Set([...Object.keys(valor), ...nos.flatMap((no) => (ehObjeto(no.properties) ? Object.keys(no.properties) : []))].filter(daqui));
    for (const nome of nomes) {
      const resolvido = valorDoCampo(nome);
      if (resolvido === undefined) {
        throw naoResolvido(nome, soDoServidor(nome));
      }
      const lista = Array.isArray(valor[nome]) || partes(declarados(nome)).some((no) => no.type === "array");
      saida.set(nome, lista && !Array.isArray(resolvido) ? [resolvido] : resolvido);
      // No conteúdo livre, quem pôs o campo foi o modelo: a integração pode nem ler.
      if (declarados(nome).length > 0) chamada.recebeuValor = true;
    }
    return Object.fromEntries(saida);
  };

  const executar = tool.execute;
  // Cópia que preserva as demais propriedades (metadados MCP, schema de saída).
  return Object.assign(Object.create(Object.getPrototypeOf(tool)) as AnyTool, tool, {
    inputSchema,
    ...(executar
      ? {
          execute: async (input: unknown, context: unknown) => {
            let entrada: unknown;
            lidos.clear();
            try {
              if (consultaLivre && !credencialRestrita) throw semCredencial();
              if (tamanhoDoTexto(input) > LIMITE_DO_TEXTO) {
                throw new EscopoRecusado("TEXTO_LONGO_DEMAIS", `A chamada passa de ${LIMITE_DO_TEXTO} caracteres. Nada foi enviado; refaça em partes menores.`);
              }
              const chamada: Chamada = { naoDeclarados: [], semDeclaracao: [], aDeclarar: [], recebeuValor: fixoNaConcessao };
              entrada = aplicar(input ?? {}, partesDoSchema(schema, schema), { topo: true, consulta: TEXTO, generico: genericoNoTopo, recurso, campo: "" }, chamada);
              const { naoDeclarados } = chamada;
              if (naoDeclarados.length > 0) {
                throw new EscopoRecusado("CAMPO_NAO_DECLARADO", `Esta ferramenta não tem o campo ${naoDeclarados.map((nome) => `"${nome}"`).join(", ")}. Nada foi enviado; refaça a chamada só com os campos do schema.`);
              }
              const faltam = credencialRestrita ? [] : [...chamada.semDeclaracao, ...(chamada.recebeuValor ? [] : chamada.aDeclarar)];
              if (faltam.length > 0) throw semDeclaracao(faltam);
            } catch (error) {
              if (!(error instanceof EscopoRecusado)) throw error;
              try {
                await opcoes.aoRecusar?.(error.code);
              } catch {
                // O aviso é um extra: a chamada já está recusada.
              }
              return toolError(error.code, error.message);
            }
            return executar.call(tool, entrada as never, context as never);
          },
        }
      : {}),
  });
}
