/**
 * Escopo do servidor nas integrações externas (REST e MCP): Organização, tenant e fazenda
 * são resolvidos aqui, nunca pelo modelo. Os campos somem do schema mostrado e, na execução,
 * recebem o valor do servidor. Sem valor resolvido, a chamada é recusada antes de sair. O valor vem
 * de `config` da concessão (`EscopoDaConcessaoSchema`); o id da Organização no Max só vale quando
 * a concessão diz que a integração usa o mesmo.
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

const palavras = (texto: string) => semAcento(texto).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** O nome fala de fazenda ou Organização, mesmo sem escolher uma: `consultar_fazenda`, `dadosDaFazenda`. */
const citaTenant = (nome: string) => palavras(nome).some((p) => Object.hasOwn(FAMILIAS, p));

/** Nomes que só dizem de quem é o id pelo contexto: `id` dentro de uma ferramenta de fazenda. */
const GENERICO = new Set(["id", "ids", "uuid", "uuids", "slug", "codigo", "cod", "code"]);

/**
 * Ferramenta ou recurso de fazenda/Organização em que um `id` solto escolhe o tenant. Se ela já
 * declara o campo próprio (`fazenda_id`), o `id` é de outra coisa.
 */
export function idGenericoEhTenant(recurso: string, campos: readonly string[]): boolean {
  return citaTenant(recurso) && !campos.some(ehArgumentoDeTenant);
}

// ---------------------------------------------------------------------------
// Texto que carrega um filtro de tenant (query, SQL, PostgREST, JSON serializado)
// ---------------------------------------------------------------------------
/** Campo que leva uma consulta ou filtro escrito pelo modelo: nele, qualquer menção a tenant é recusada. */
const CAMPO_DE_CONSULTA = /sql|quer(?:y|ies)|consulta|filt(?:er|ro)|where|^condic(?:ao|oes)$|condition|criteri|expres|statement|comando|graphql|^(?:q|gql|cql|jql|select|order|orderby|and|or|on)$/;
const MENCAO_EM_CONSULTA = /fazenda|tenant|organi[sz]a(?:cao|coes|tion)|(?:^|[^a-z])(?:farms?|orgs?)(?:$|[^a-z]|ids?(?:$|[^a-z])|uuids?(?:$|[^a-z]))/;
/** Texto escrito como consulta, em qualquer campo. */
const PARECE_CONSULTA = /\b(?:select|where|having|join|union)\b|[{}]|\.(?:eq|neq|in|not|is|like|ilike|gte?|lte?)\./;
/** `fazenda=22`, `fazenda:"x"`: filtro colado. "Meta da fazenda = 1,2" e "peso da fazenda > 480" são texto. */
const FILTRO_COLADO = /(?:^|[^a-z0-9])(?:fazendas?|farms?|tenants?|orgs?|organi[sz]a(?:cao|coes|tions?))(?:[=:]|[<>!]=?)[^\s=]/;
/** Endereço que aponta para uma fazenda: `/fazendas/22/animais`. */
const CAMINHO_DE_TENANT = /^(?:https?:\/\/[^/]+)?\/(?:.*\/)?(?:fazendas?|farms?|tenants?|orgs?|organi[sz]a(?:cao|coes|tions?))\/[^/?\s]+/;
/** Instrução SQL ou GraphQL inteira. */
const INSTRUCAO_LIVRE = /^[\s(;]*(?:select|with|insert|update|delete|merge|call|exec(?:ute)?|explain|truncate|drop|alter|create)\b[\s\S]*\b(?:from|into|set|select|table|function|procedure)\b|^[\s(;]*(?:query|mutation)\b[^{]*\{/;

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

function textoEscolheTenant(texto: string, consulta: boolean): boolean {
  const lido = textoAberto(texto);
  const inicio = lido.trimStart()[0];
  if (inicio === "{" || inicio === "[") {
    try {
      if (contemTenant(JSON.parse(lido), consulta)) return true;
    } catch {
      // Não é JSON: vale a leitura como texto.
    }
  }
  const normal = semAcento(lido).toLowerCase();
  if ((consulta || PARECE_CONSULTA.test(normal)) && MENCAO_EM_CONSULTA.test(normal)) return true;
  if (FILTRO_COLADO.test(normal) || CAMINHO_DE_TENANT.test(normal.trim())) return true;
  // Em texto comum, "fazenda" passa; o nome de um campo (`fazenda_id`, `organizationId`) não.
  return (semAcento(lido).match(/[\p{L}\p{N}_-]+/gu) ?? []).some((palavra) => !Object.hasOwn(FAMILIAS, plano(palavra)) && ehArgumentoDeTenant(palavra));
}

const CHAVE_DE_CAMPO = new Set(["campo", "field", "coluna", "column", "key", "chave", "name", "nome", "property", "propriedade", "path", "left", "param", "attribute", "atributo"]);

/** `{ campo: "fazenda", valor: "..." }` */
function filtroEscolheTenant(objeto: Json): boolean {
  const entradas = Object.entries(objeto);
  return entradas.length > 1 && entradas.some(([chave, valor]) => CHAVE_DE_CAMPO.has(plano(chave)) && typeof valor === "string" && ehArgumentoDeTenant(valor));
}

/** `["fazenda", "eq", "..."]` */
const listaEscolheTenant = (lista: unknown[]) => lista.length > 1 && typeof lista[0] === "string" && ehArgumentoDeTenant(lista[0]);

const ehObjeto = (valor: unknown): valor is Json => valor !== null && typeof valor === "object" && !Array.isArray(valor);

const ehCampoDeConsulta = (nome: string) => CAMPO_DE_CONSULTA.test(plano(nome));

function contemTenant(valor: unknown, consulta: boolean): boolean {
  if (typeof valor === "string") return textoEscolheTenant(valor, consulta);
  if (Array.isArray(valor)) return listaEscolheTenant(valor) || valor.some((item) => contemTenant(item, consulta));
  if (!ehObjeto(valor)) return false;
  return filtroEscolheTenant(valor) || Object.entries(valor).some(([chave, v]) => ehArgumentoDeTenant(chave) || contemTenant(v, consulta || ehCampoDeConsulta(chave)));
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
}

class EscopoRecusado extends Error {
  constructor(readonly code: string, message: string) {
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
  const apelidos = opcoes.apelidos ?? {};
  const fixados = new Map(Object.entries(escopoServidor).map(([nome, valor]) => [plano(nome), { nome: lerNome(nome), valor }]));
  const doServidor: DoServidor = (nome, generico) => fixados.has(plano(nome)) || ehArgumentoDeTenant(nome) || (generico && GENERICO.has(plano(nome)));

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

  let schema: Json = {};
  let genericoNoTopo = false;
  let inputSchema = tool.inputSchema;
  if (tool.inputSchema) {
    schema = standardSchemaToJSONSchema(tool.inputSchema, { io: "input" }) as Json;
    const topo = ehObjeto(schema.properties) ? schema.properties : {};
    genericoNoTopo = idGenericoEhTenant(opcoes.recurso ?? "", Object.keys(topo));
    let visivel = semCamposDoServidor(schema, doServidor, genericoNoTopo) as Json;
    const comApelido = Object.keys(apelidos).filter((nome) => Object.hasOwn(topo, nome));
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
            const lido = padrao.validate(semChavesDoServidor(topoLimpo, doServidor, genericoNoTopo));
            // A validação de JSON Schema é síncrona; o Mastra recusa a assíncrona.
            return lido instanceof Promise || lido.issues ? lido : { value: valor };
          },
        },
      } as never;
    }
  }

  const consultaLivre = aceitaConsultaLivre(tool, opcoes.recurso ?? "", schema);
  const recusa = (oque: string) =>
    new EscopoRecusado("ESCOPO_DO_SERVIDOR", `${oque} cita ou tenta escolher a fazenda ou a Organização; o servidor é quem define isso. Refaça a chamada sem essa parte.`);
  const semCredencial = () =>
    new EscopoRecusado("CREDENCIAL_NAO_RESTRITA", "Consulta livre só roda quando a concessão declara que a credencial já é restrita à fazenda (config.credencialRestrita). Nada foi enviado; avise o administrador.");

  interface Contexto { topo: boolean; consulta: boolean; generico: boolean; recurso: string }
  const aplicar = (valor: unknown, nos: Json[], ctx: Contexto): unknown => {
    if (typeof valor === "string") {
      if (textoEscolheTenant(valor, ctx.consulta)) throw recusa("O texto enviado");
      if (!credencialRestrita && INSTRUCAO_LIVRE.test(textoAberto(valor).toLowerCase())) throw semCredencial();
      return valor;
    }
    const partes = (filhos: unknown[]) => filhos.flatMap((filho) => partesDoSchema(filho, schema));
    if (Array.isArray(valor)) {
      if (listaEscolheTenant(valor)) throw recusa("O filtro enviado");
      const itens = partes(nos.flatMap((no) => [no.items, ...(Array.isArray(no.prefixItems) ? no.prefixItems : [])]));
      return valor.map((item) => aplicar(item, itens, { ...ctx, topo: false }));
    }
    if (!ehObjeto(valor)) return valor;
    if (filtroEscolheTenant(valor)) throw recusa("O filtro enviado");

    /** Nome completo do campo: o `id` de `/fazendas/{id}` ou de `consultar_fazenda` vira `fazenda_id`. */
    const canonico = (nome: string) => {
      const apelido = ctx.topo && Object.hasOwn(apelidos, nome) ? apelidos[nome] : undefined;
      if (apelido) return apelido;
      return ctx.generico && GENERICO.has(plano(nome)) ? `${palavras(ctx.recurso).find((p) => Object.hasOwn(FAMILIAS, p)) ?? "fazenda"}_${nome}` : nome;
    };
    const valorDoCampo = (nome: string) => fixados.get(plano(nome))?.valor ?? valorDe(canonico(nome));
    const daqui = (nome: string) => doServidor(nome, ctx.generico) || doServidor(canonico(nome), false);
    const declarados = (nome: string) => nos.flatMap((no) => (ehObjeto(no.properties) && Object.hasOwn(no.properties, nome) ? [no.properties[nome]] : []));
    const saida = new Map<string, unknown>();
    for (const [nome, v] of Object.entries(valor)) {
      if (!daqui(nome)) {
        const proprios = declarados(nome);
        const filhos = partes(proprios.length > 0 ? proprios : nos.map((no) => no.additionalProperties));
        const cita = citaTenant(nome);
        saida.set(nome, aplicar(v, filhos, { topo: false, consulta: ctx.consulta || ehCampoDeConsulta(nome), generico: ctx.generico || cita, recurso: cita ? nome : ctx.recurso }));
      } else if (valorDoCampo(nome) === undefined) {
        throw new EscopoRecusado("ESCOPO_NAO_RESOLVIDO", `"${nome}" é definido pelo servidor e a concessão ainda não tem esse valor (config.escopoServidor). Nada foi enviado; avise o administrador.`);
      }
    }
    // Campo declarado, obrigatório ou não: sem valor, a integração poderia responder por todas as fazendas.
    const nomes = new Set([...Object.keys(valor), ...nos.flatMap((no) => (ehObjeto(no.properties) ? Object.keys(no.properties) : []))].filter(daqui));
    for (const nome of nomes) {
      const resolvido = valorDoCampo(nome);
      if (resolvido === undefined) {
        throw new EscopoRecusado("ESCOPO_NAO_RESOLVIDO", `A integração usa "${nome}" e a concessão ainda não define esse valor (config.escopoServidor). Nada foi enviado; avise o administrador.`);
      }
      const lista = Array.isArray(valor[nome]) || partes(declarados(nome)).some((no) => no.type === "array");
      saida.set(nome, lista && !Array.isArray(resolvido) ? [resolvido] : resolvido);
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
            try {
              if (consultaLivre && !credencialRestrita) throw semCredencial();
              entrada = aplicar(input ?? {}, partesDoSchema(schema, schema), { topo: true, consulta: false, generico: genericoNoTopo, recurso: opcoes.recurso ?? "" });
            } catch (error) {
              if (error instanceof EscopoRecusado) return toolError(error.code, error.message);
              throw error;
            }
            return executar.call(tool, entrada as never, context as never);
          },
        }
      : {}),
  });
}
