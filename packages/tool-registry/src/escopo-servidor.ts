/**
 * Escopo do servidor nas integrações externas (REST e MCP): Organização, tenant e fazenda
 * são resolvidos aqui, nunca pelo modelo. Os campos somem do schema mostrado e, na execução,
 * recebem o valor do servidor. Sem valor resolvido, a chamada é recusada antes de sair.
 */
import { standardSchemaToJSONSchema, toStandardSchema } from "@mastra/core/schema";
import type { ConcessaoFerramenta } from "@maxima/shared-types";
import { z } from "zod";
import { toolError, type AnyTool } from "./types.js";

/** `{ "fazenda_id": "valor na integração" }`: valores que o administrador fixa na concessão. */
export const EscopoServidorSchema = z.record(z.string().min(1), z.json()).default({});
export type EscopoServidor = z.infer<typeof EscopoServidorSchema>;

type Familia = "fazenda" | "organizacao";
type Json = Record<string, unknown>;

const FAMILIAS: Readonly<Record<string, Familia>> = {
  fazenda: "fazenda", fazendas: "fazenda", farm: "fazenda", farms: "fazenda",
  organizacao: "organizacao", organizacoes: "organizacao", organization: "organizacao", organizations: "organizacao",
  organisation: "organizacao", organisations: "organizacao", org: "organizacao", orgs: "organizacao",
  tenant: "organizacao", tenants: "organizacao",
};
const NOMES = Object.keys(FAMILIAS).sort((a, b) => b.length - a.length).join("|");
const IDENTIFICADOR = new Set(["id", "ids", "uuid", "uuids"]);
const ROTULO = new Set(["nome", "name", "slug", "codigo", "cod", "code", "key"]);
const NEUTRO = new Set(["p", "x", "in", "target", "current"]);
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
// Texto que carrega um filtro de tenant (query, SQL, PostgREST, JSON serializado)
// ---------------------------------------------------------------------------
const FILTRO_COM_ID = new RegExp(
  `(?:^|[^a-z0-9])(?:[px]_?)?(?:(?:${NOMES})[_-]?(?:ids?|uuids?)|ids?_(?:${NOMES}))["'\`\\]]*\\s*(?:=|:|<|>|!=|\\bin\\b|\\blike\\b|\\bilike\\b|\\bis\\b|\\bbetween\\b|\\.(?:eq|neq|in|not|is|like|ilike|gte?|lte?)\\b)`,
);
const FILTRO_SEM_ID = new RegExp(`(?:^|[^a-z0-9])(?:${NOMES})\\]?=`);

function textoEscolheTenant(texto: string): boolean {
  let lido = texto;
  try {
    lido = decodeURIComponent(texto);
  } catch {
    // Não é texto codificado: segue como veio.
  }
  const inicio = lido.trimStart()[0];
  if (inicio === "{" || inicio === "[") {
    try {
      if (contemTenant(JSON.parse(lido))) return true;
    } catch {
      // Não é JSON: vale a leitura como texto.
    }
  }
  const normal = semAcento(lido).toLowerCase();
  return FILTRO_COM_ID.test(normal) || FILTRO_SEM_ID.test(normal);
}

const CHAVE_DE_CAMPO = new Set(["campo", "field", "coluna", "column", "key", "chave", "name", "nome", "property", "propriedade", "path", "left", "param", "attribute", "atributo"]);

/** `{ campo: "fazenda_id", valor: "..." }` */
function filtroEscolheTenant(objeto: Json): boolean {
  const entradas = Object.entries(objeto);
  return entradas.length > 1 && entradas.some(([chave, valor]) => CHAVE_DE_CAMPO.has(plano(chave)) && typeof valor === "string" && ehArgumentoDeTenant(valor));
}

const ehObjeto = (valor: unknown): valor is Json => valor !== null && typeof valor === "object" && !Array.isArray(valor);

function contemTenant(valor: unknown): boolean {
  if (typeof valor === "string") return textoEscolheTenant(valor);
  if (Array.isArray(valor)) return valor.some(contemTenant);
  if (!ehObjeto(valor)) return false;
  return filtroEscolheTenant(valor) || Object.entries(valor).some(([chave, v]) => ehArgumentoDeTenant(chave) || contemTenant(v));
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
const MAPAS_DE_SCHEMA = new Set(["properties", "$defs", "definitions", "patternProperties", "dependentSchemas"]);
const DADOS_DO_SCHEMA = new Set(["enum", "const", "default", "examples"]);

function semCamposDoServidor(no: unknown, doServidor: (nome: string) => boolean): unknown {
  if (Array.isArray(no)) return no.map((item) => semCamposDoServidor(item, doServidor));
  if (!ehObjeto(no)) return no;
  return Object.fromEntries(
    Object.entries(no).map(([chave, valor]) => {
      if (DADOS_DO_SCHEMA.has(chave)) return [chave, valor];
      if (chave === "required" && Array.isArray(valor)) return [chave, valor.filter((nome) => !doServidor(String(nome)))];
      if (MAPAS_DE_SCHEMA.has(chave) && ehObjeto(valor)) {
        const campos = Object.entries(valor).filter(([nome]) => chave !== "properties" || !doServidor(nome));
        return [chave, Object.fromEntries(campos.map(([nome, sub]) => [nome, semCamposDoServidor(sub, doServidor)]))];
      }
      return [chave, semCamposDoServidor(valor, doServidor)];
    }),
  );
}

function semChavesDoServidor(valor: unknown, doServidor: (nome: string) => boolean): unknown {
  if (Array.isArray(valor)) return valor.map((item) => semChavesDoServidor(item, doServidor));
  if (!ehObjeto(valor)) return valor;
  return Object.fromEntries(Object.entries(valor).filter(([nome]) => !doServidor(nome)).map(([nome, v]) => [nome, semChavesDoServidor(v, doServidor)]));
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
  escopoServidor: EscopoServidor;
  /** Campos do topo com nome genérico que valem como tenant: `{ id: "fazenda_id" }` em `/fazendas/{id}`. */
  apelidos?: Readonly<Record<string, string>>;
}

class EscopoRecusado extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** Envolve a ferramenta por fora da Aprovação Humana: quem aprova já vê o valor do servidor. */
export function comEscopoDoServidor(tool: AnyTool, opcoes: OpcoesDeEscopo): AnyTool {
  const { grant, escopoServidor } = opcoes;
  const apelidos = opcoes.apelidos ?? {};
  const fixados = new Map(Object.entries(escopoServidor).map(([nome, valor]) => [plano(nome), { nome: lerNome(nome), valor }]));
  const doServidor = (nome: string) => fixados.has(plano(nome)) || ehArgumentoDeTenant(nome);

  const valorDe = (nome: string): unknown => {
    const exato = fixados.get(plano(nome));
    if (exato) return exato.valor;
    const lido = lerNome(nome);
    if (!lido?.identificador) return undefined;
    for (const { nome: outro, valor } of fixados.values()) {
      if (outro?.identificador && outro.familia === lido.familia) return valor;
    }
    return lido.familia === "organizacao" ? grant.organizationId : undefined;
  };

  let schema: Json = {};
  let inputSchema = tool.inputSchema;
  if (tool.inputSchema) {
    schema = standardSchemaToJSONSchema(tool.inputSchema, { io: "input" }) as Json;
    const topo = ehObjeto(schema.properties) ? schema.properties : {};
    let visivel = semCamposDoServidor(schema, doServidor) as Json;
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
            const lido = padrao.validate(semChavesDoServidor(topoLimpo, doServidor));
            // A validação de JSON Schema é síncrona; o Mastra recusa a assíncrona.
            return lido instanceof Promise || lido.issues ? lido : { value: valor };
          },
        },
      } as never;
    }
  }

  const aplicar = (valor: unknown, nos: Json[], topo: boolean): unknown => {
    if (typeof valor === "string") {
      if (textoEscolheTenant(valor)) throw new EscopoRecusado("ESCOPO_DO_SERVIDOR", "O texto enviado tenta escolher a fazenda ou a Organização; o servidor é quem define isso. Refaça a chamada sem esse filtro.");
      return valor;
    }
    const partes = (filhos: unknown[]) => filhos.flatMap((filho) => partesDoSchema(filho, schema));
    if (Array.isArray(valor)) {
      const itens = partes(nos.flatMap((no) => [no.items, ...(Array.isArray(no.prefixItems) ? no.prefixItems : [])]));
      return valor.map((item) => aplicar(item, itens, false));
    }
    if (!ehObjeto(valor)) return valor;
    if (filtroEscolheTenant(valor)) throw new EscopoRecusado("ESCOPO_DO_SERVIDOR", "O filtro enviado tenta escolher a fazenda ou a Organização; o servidor é quem define isso. Refaça a chamada sem esse filtro.");

    const canonico = (nome: string) => (topo && Object.hasOwn(apelidos, nome) ? apelidos[nome]! : nome);
    const daqui = (nome: string) => doServidor(canonico(nome));
    const declarados = (nome: string) => nos.flatMap((no) => (ehObjeto(no.properties) && Object.hasOwn(no.properties, nome) ? [no.properties[nome]] : []));
    const saida = new Map<string, unknown>();
    for (const [nome, v] of Object.entries(valor)) {
      if (!daqui(nome)) {
        const adicionais = nos.map((no) => no.additionalProperties);
        const proprios = declarados(nome);
        saida.set(nome, aplicar(v, partes(proprios.length > 0 ? proprios : adicionais), false));
      } else if (valorDe(canonico(nome)) === undefined) {
        throw new EscopoRecusado("ESCOPO_DO_SERVIDOR", `"${nome}" é definido pelo servidor e não pode ser informado. Refaça a chamada sem esse campo.`);
      }
    }
    const nomes = new Set([...Object.keys(valor), ...nos.flatMap((no) => (ehObjeto(no.properties) ? Object.keys(no.properties) : []))].filter(daqui));
    for (const nome of nomes) {
      const resolvido = valorDe(canonico(nome));
      if (resolvido === undefined) {
        if (nos.some((no) => Array.isArray(no.required) && no.required.includes(nome))) {
          throw new EscopoRecusado("ESCOPO_NAO_RESOLVIDO", `A integração exige "${nome}" e a concessão ainda não define esse valor (config.escopoServidor). Nada foi enviado; avise o administrador.`);
        }
        continue;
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
              entrada = aplicar(input ?? {}, partesDoSchema(schema, schema), true);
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
