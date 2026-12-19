/**
 * Identidade de modelos de IA (ADR-0014): família de modelo e referência "conexão + modelo".
 *
 * - **Família**: base da regra Cross-Model (o Auditor tem de ser de outra família que o
 *   Executor). Vem do NOME do modelo quando ele é conhecido (Claude → anthropic, Llama →
 *   meta, GPT-OSS → openai…), porque tipos de conexão como Groq e "Compatível com OpenAI"
 *   hospedam modelos de vários fabricantes. Sem nome conhecido, vale o dono do tipo.
 * - **Modelo do agente** (Studio): `conexao:<id>/<modelo>` aponta uma Conexão de IA da Central
 *   de IA. O id do Model Router (`anthropic/claude-sonnet-5-5`) continua aceito: é o formato
 *   antigo e o das variáveis do servidor.
 */

/** Prefixo da referência a uma Conexão de IA no modelo do agente. */
export const MODELO_CONEXAO_PREFIXO = "conexao:";

export interface ModeloDeConexao {
  conexaoId: string;
  modelo: string;
}

/** `conexao:<id>/<modelo>` — o valor gravado no agente quando o Studio escolhe um modelo da Central de IA. */
export function formatarModeloDeConexao(ref: ModeloDeConexao): string {
  return `${MODELO_CONEXAO_PREFIXO}${ref.conexaoId}/${ref.modelo}`;
}

/** Lê `conexao:<id>/<modelo>`. Devolve `null` para ids do Model Router e valores malformados. */
export function lerModeloDeConexao(valor: string | null | undefined): ModeloDeConexao | null {
  const v = (valor ?? "").trim();
  if (!v.toLowerCase().startsWith(MODELO_CONEXAO_PREFIXO)) return null;
  const resto = v.slice(MODELO_CONEXAO_PREFIXO.length);
  const barra = resto.indexOf("/");
  if (barra <= 0) return null;
  const conexaoId = resto.slice(0, barra).trim();
  const modelo = resto.slice(barra + 1).trim();
  return conexaoId && modelo ? { conexaoId, modelo } : null;
}

/** Fornecedores (prefixo `fornecedor/` no id do modelo) e a família que representam. */
const FAMILIA_DO_FORNECEDOR: Readonly<Record<string, string>> = {
  anthropic: "anthropic",
  "bedrock-anthropic": "anthropic",
  google: "google",
  gemini: "google",
  vertex: "google",
  openai: "openai",
  deepseek: "deepseek",
  "deepseek-ai": "deepseek",
  meta: "meta",
  "meta-llama": "meta",
  qwen: "qwen",
  alibaba: "qwen",
  mistral: "mistral",
  mistralai: "mistral",
  xai: "xai",
  "x-ai": "xai",
  moonshot: "moonshot",
  moonshotai: "moonshot",
};

/**
 * Família pelo nome do modelo. A ordem importa: fabricantes específicos antes do padrão da
 * OpenAI, que é o mais genérico (`gpt`, `o3`, `whisper`).
 */
const FAMILIA_PELO_NOME: ReadonlyArray<readonly [RegExp, string]> = [
  [/claude/, "anthropic"],
  [/gemini|gemma/, "google"],
  [/llama/, "meta"],
  [/deepseek/, "deepseek"],
  [/qwen|qwq/, "qwen"],
  [/mistral|mixtral|codestral|ministral|magistral|pixtral|devstral/, "mistral"],
  [/grok/, "xai"],
  [/kimi|moonshot/, "moonshot"],
  [/(^|[^a-z0-9])glm/, "zhipu"],
  [/nemotron/, "nvidia"],
  [/gpt|whisper|dall-e|davinci|text-embedding|(^|[^a-z0-9])o[1-9]($|[^a-z0-9])/, "openai"],
];

/** Família pelo nome do modelo (`llama-3.3-70b-versatile` → `meta`); `null` se o nome não diz. */
export function familiaPeloNome(modelo: string): string | null {
  const nome = modelo.trim().toLowerCase();
  if (!nome) return null;
  for (const [padrao, familia] of FAMILIA_PELO_NOME) if (padrao.test(nome)) return familia;
  const fornecedor = nome.includes("/") ? nome.slice(0, nome.indexOf("/")) : null;
  return fornecedor ? (FAMILIA_DO_FORNECEDOR[fornecedor] ?? null) : null;
}

/** Tipos de conexão cujo fornecedor é o próprio dono dos modelos. */
const DONO_DO_TIPO: Readonly<Record<string, string>> = {
  anthropic: "anthropic",
  google: "google",
  openai: "openai",
  deepseek: "deepseek",
};

/**
 * Família de um modelo servido por uma Conexão de IA do tipo `tipo`. Nome conhecido manda;
 * senão, o dono do tipo; senão (Groq ou Compatível com OpenAI com modelo desconhecido), a
 * própria conexão — o que trata dois modelos desconhecidos da mesma conexão como da mesma
 * família (a regra Cross-Model fica do lado seguro).
 */
export function familiaDoModelo(tipo: string, modelo: string, conexaoId?: string): string {
  return familiaPeloNome(modelo) ?? DONO_DO_TIPO[tipo] ?? (conexaoId ? `conexao:${conexaoId}` : tipo);
}

/** Gateways do Model Router que só repassam para outro fornecedor (`openrouter/anthropic/...`). */
const GATEWAYS = new Set(["mastra", "openrouter", "vercel", "netlify", "azure-openai"]);

/**
 * Família de um valor de modelo de agente: `conexao:<id>/<modelo>`, id do Model Router
 * (`provider/model`, com gateways desembrulhados) ou só o nome do modelo.
 */
export function familiaDoValorDeModelo(valor: string): string {
  const id = valor.trim().toLowerCase();
  if (!id) return "";
  const ref = lerModeloDeConexao(id);
  if (ref) return familiaDoModelo("", ref.modelo, ref.conexaoId);
  const barra = id.indexOf("/");
  if (barra <= 0) return familiaPeloNome(id) ?? id;
  let tipo = id.slice(0, barra);
  let modelo = id.slice(barra + 1);
  if (GATEWAYS.has(tipo) && modelo.includes("/")) {
    tipo = modelo.slice(0, modelo.indexOf("/"));
    modelo = modelo.slice(modelo.indexOf("/") + 1);
  }
  return familiaPeloNome(modelo) ?? DONO_DO_TIPO[tipo] ?? FAMILIA_DO_FORNECEDOR[tipo] ?? tipo;
}
