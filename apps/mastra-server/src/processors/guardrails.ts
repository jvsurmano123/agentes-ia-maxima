/**
 * Guardrails rápidos (Camada 1 da auditoria — ADR-0007), em duas formas:
 *
 * 1. Funções puras (`checkRbac`, `checkCarteiraDisambiguation`, `detectPromptInjection`,
 *    `checkAntiHallucination`) usadas pelo runtime ANTES de acionar qualquer agente;
 * 2. Processors nativos do Mastra (`inputProcessors` / `outputProcessors`) que aplicam
 *    as mesmas regras como defesa em profundidade dentro de cada agente.
 */
import type { MastraDBMessage } from "@mastra/core/agent";
import type { InputProcessor, OutputProcessor, Processor } from "@mastra/core/processors";
import type { CarteiraEntry, NivelPermissao, RequestContextData, SkillPopFrontmatter } from "@maxima/shared-types";
import { NIVEL_PERMISSAO_LABELS } from "@maxima/shared-types";
import {
  emitRun,
  getMaximaContext,
  getPlaygroundFlags,
  getRunState,
  type RoutingDecision,
  type ToolExecutionRecord,
} from "../context.js";
import type { MaximaAgentDefinition } from "../hierarchy/catalog.js";
import { normalizeText, requiresClientOrganization } from "../hierarchy/router.js";

export const FERRAMENTA_NAO_CONCEDIDA = "FERRAMENTA_NAO_CONCEDIDA";

// ===========================================================================
// RBAC — Nível de Permissão + escopo de Unidade / Centro de Custo
// ===========================================================================
export type RbacDenialCode =
  | "CONTEXTO_AUSENTE"
  | "NIVEL_INSUFICIENTE"
  | "UNIDADE_FORA_DO_ESCOPO"
  | "CENTRO_CUSTO_FORA_DO_ESCOPO"
  | "AGENTE_INATIVO";

export type RbacResult =
  | { ok: true; nivelExigido: NivelPermissao }
  | { ok: false; code: RbacDenialCode; nivelExigido: NivelPermissao; mensagem: string };

export interface RbacCheckInput {
  ctx: RequestContextData | undefined;
  agent: Pick<MaximaAgentDefinition, "id" | "nome" | "minNivelPermissao" | "status">;
  skill?: Pick<SkillPopFrontmatter, "name" | "minNivelPermissao"> | null;
  /** Unidade alvo da operação (padrão: Unidade fixada pelo grupo de WhatsApp). */
  unitId?: string | null;
  /** Centro de Custo alvo da operação, quando conhecido. */
  costCenterId?: string | null;
}

/**
 * Avalia o Nível de Permissão de QUEM PERGUNTOU (inclusive em grupos) contra o
 * agente/POP e o escopo de Unidade e Centro de Custo dos seus Papéis.
 * Escopo vazio = Organização inteira (ou autoridade via Carteira).
 */
export function checkRbac(input: RbacCheckInput): RbacResult {
  const nivelExigido = Math.max(input.agent.minNivelPermissao, input.skill?.minNivelPermissao ?? 0) as NivelPermissao;
  const ctx = input.ctx;
  if (!ctx) {
    return { ok: false, code: "CONTEXTO_AUSENTE", nivelExigido, mensagem: "Não consegui identificar quem está pedindo; nada foi consultado." };
  }
  if (input.agent.status !== "ativo") {
    return { ok: false, code: "AGENTE_INATIVO", nivelExigido, mensagem: `O agente ${input.agent.nome} não está ativo.` };
  }
  if (ctx.maxNivelPermissao < nivelExigido) {
    const onde = ctx.channelType === "whatsapp_group" ? " neste grupo" : "";
    return {
      ok: false,
      code: "NIVEL_INSUFICIENTE",
      nivelExigido,
      mensagem:
        `${ctx.userName}, seu Nível de Permissão (${NIVEL_PERMISSAO_LABELS[ctx.maxNivelPermissao]}) não permite ` +
        `acessar ${input.agent.nome}${onde} — exige ${NIVEL_PERMISSAO_LABELS[nivelExigido]}. Nenhum dado foi consultado.`,
    };
  }
  const unitId = input.unitId ?? ctx.unitId;
  if (unitId && ctx.unitScopes.length > 0 && !ctx.unitScopes.includes(unitId)) {
    return {
      ok: false,
      code: "UNIDADE_FORA_DO_ESCOPO",
      nivelExigido,
      mensagem: "Esta Unidade está fora do escopo dos seus Papéis; nenhum dado foi consultado.",
    };
  }
  if (input.costCenterId && ctx.costCenterScopes.length > 0 && !ctx.costCenterScopes.includes(input.costCenterId)) {
    return {
      ok: false,
      code: "CENTRO_CUSTO_FORA_DO_ESCOPO",
      nivelExigido,
      mensagem: "Este Centro de Custo está fora do escopo dos seus Papéis; nenhum dado foi consultado.",
    };
  }
  return { ok: true, nivelExigido };
}

// ===========================================================================
// Carteira — desambiguação cross-tenant no 1:1
// ===========================================================================
export type CarteiraCheckResult =
  | { status: "nao_aplicavel" }
  | { status: "organizacao_propria" }
  | { status: "resolvida"; target: CarteiraEntry; via: "explicita" | "mencao" | "unica" }
  | { status: "ambigua"; options: CarteiraEntry[]; prompt: string };

const ORG_PREFIXES = /^(fazenda|faz|agropecuaria|agro|grupo|sitio|estancia|cliente)\s+/;

function carteiraAliases(entry: CarteiraEntry): string[] {
  const nome = normalizeText(entry.targetOrganizationNome).trim();
  const slug = normalizeText(entry.targetOrganizationSlug.replace(/-/g, " ")).trim();
  const semPrefixo = nome.replace(ORG_PREFIXES, "").trim();
  return [...new Set([nome, slug, semPrefixo, normalizeText(entry.targetOrganizationSlug).trim()])].filter(
    (a) => a.length >= 3,
  );
}

/** Organizações da Carteira mencionadas explicitamente no texto. */
export function findCarteiraMentions(text: string, carteira: readonly CarteiraEntry[]): CarteiraEntry[] {
  const normalized = normalizeText(text);
  return carteira.filter((entry) =>
    carteiraAliases(entry).some((alias) => {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(^|\\s)${escaped}(?=\\s|$)`).test(normalized) || normalized.includes(` ${entry.targetOrganizationId} `);
    }),
  );
}

export function buildDisambiguationPrompt(options: readonly CarteiraEntry[], userName?: string): string {
  const lista = options.map((o, i) => `${i + 1}. ${o.targetOrganizationNome} (${o.targetOrganizationSlug})`).join("\n");
  return (
    `${userName ? `${userName}, ` : ""}antes de consultar ou registrar qualquer dado preciso confirmar a Organização. ` +
    `Sua Carteira tem mais de uma opção — sobre qual delas é este pedido?\n${lista}\n` +
    `Responda com o número ou o nome da Organização.`
  );
}

// ---------------------------------------------------------------------------
// Resposta a uma desambiguação pendente ("1", "a segunda", "Santa Luzia", "grachapada")
// ---------------------------------------------------------------------------
export type EscolhaDesambiguacao =
  | {
      status: "escolhida";
      entry: CarteiraEntry;
      via: "numero" | "mencao" | "aproximada";
      /**
       * `true` quando a mensagem é só a escolha (ex.: "1.", "Fazenda Santa Luzia"): o runtime
       * retoma o pedido ORIGINAL. `false` quando traz um pedido novo junto ("e o GMD da Santa
       * Luzia?"): o runtime atende a mensagem nova já na Organização escolhida.
       */
      somenteEscolha: boolean;
    }
  | { status: "fora_da_lista"; numero: number }
  | { status: "nao_reconhecida" };

const ORDINAIS: Record<string, number> = {
  primeira: 1, primeiro: 1, um: 1, uma: 1,
  segunda: 2, segundo: 2, dois: 2, duas: 2,
  terceira: 3, terceiro: 3, tres: 3,
  quarta: 4, quarto: 4, quatro: 4,
  quinta: 5, quinto: 5, cinco: 5,
  sexta: 6, sexto: 6, seis: 6,
  setima: 7, setimo: 7, sete: 7,
  oitava: 8, oitavo: 8, oito: 8,
  nona: 9, nono: 9, nove: 9,
  decima: 10, decimo: 10, dez: 10,
};
/** Palavras de preenchimento numa resposta de escolha ("quero a opção 2", "é da Santa Luzia"). */
const PREENCHIMENTO_ESCOLHA = new Set([
  "a", "o", "e", "eh", "da", "do", "de", "na", "no", "pra", "para", "opcao", "numero", "num", "n", "item",
  "quero", "queria", "seria", "sera", "pode", "ser", "sobre", "essa", "esse", "ai", "mesmo", "mesma",
  "organizacao", "org", "cliente", "fazenda", "faz", "sim", "isso", "por", "favor", "pf", "pfv", "ok",
]);
/** Termos genéricos de nome de Organização que não identificam nenhuma delas sozinhos. */
const TOKENS_GENERICOS_ORG = new Set([
  "fazenda", "agropecuaria", "agro", "grupo", "sitio", "estancia", "cliente", "pecuaria", "agronegocios",
  "ltda", "empresa", "holding", "fabrica", "filial",
]);
const MAX_TOKENS_SOMENTE_ESCOLHA = 4;

function tokensDistintivos(entry: CarteiraEntry): string[] {
  const base = `${normalizeText(entry.targetOrganizationNome)} ${normalizeText(entry.targetOrganizationSlug.replace(/-/g, " "))}`;
  return [...new Set(base.split(/\s+/).filter((t) => t.length >= 4 && !TOKENS_GENERICOS_ORG.has(t)))];
}

/**
 * Interpreta a resposta a uma desambiguação de Carteira pendente, na ordem:
 * 1. número/ordinal da lista apresentada ("1", "1.", "opção 2", "a segunda");
 * 2. menção exata (nome, slug ou id — mesma regra de `findCarteiraMentions`);
 * 3. menção aproximada ÚNICA: um termo distintivo (≥ 4 letras, não genérico) de exatamente
 *    UMA opção aparece no texto, mesmo colado/com erro de digitação ("grachapada" → Água Chapada).
 * Só deve ser usada com uma pendência ativa — nunca para descobrir Organização em mensagem livre.
 */
export function resolverEscolhaDesambiguacao(text: string, options: readonly CarteiraEntry[]): EscolhaDesambiguacao {
  const normalized = normalizeText(text).trim();
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const significativos = tokens.filter((t) => !PREENCHIMENTO_ESCOLHA.has(t));

  if (significativos.length === 1) {
    const unico = significativos[0]!;
    const numero = /^\d{1,2}$/.test(unico) ? Number(unico) : ORDINAIS[unico];
    if (numero !== undefined) {
      const entry = options[numero - 1];
      return entry ? { status: "escolhida", entry, via: "numero", somenteEscolha: true } : { status: "fora_da_lista", numero };
    }
  }

  const somenteEscolha = significativos.length <= MAX_TOKENS_SOMENTE_ESCOLHA;
  const mentions = findCarteiraMentions(text, options);
  if (mentions.length === 1) return { status: "escolhida", entry: mentions[0]!, via: "mencao", somenteEscolha };
  if (mentions.length > 1) return { status: "nao_reconhecida" };

  const compacto = normalized.replace(/[\s-]+/g, "");
  const aproximadas = options.filter((o) => tokensDistintivos(o).some((t) => compacto.includes(t)));
  if (aproximadas.length === 1) return { status: "escolhida", entry: aproximadas[0]!, via: "aproximada", somenteEscolha };
  return { status: "nao_reconhecida" };
}

export interface CarteiraCheckInput {
  ctx: RequestContextData;
  text: string;
  routing: RoutingDecision | null;
  /** Definição EFETIVA do especialista roteado (agentes customizados da Organização). */
  specialist?: Pick<MaximaAgentDefinition, "front" | "parentDirectorId"> | null;
}

/**
 * Regra cross-tenant: usuário da Organização interna (Máxima) em conversa 1:1 com mais
 * de uma Organização na Carteira, pedindo algo que depende de dados de cliente sem
 * nomear a Organização => PARA e pergunta antes de qualquer ferramenta.
 */
export function checkCarteiraDisambiguation(input: CarteiraCheckInput): CarteiraCheckResult {
  const { ctx, text, routing } = input;
  if (ctx.organizationTipo !== "interna") return { status: "nao_aplicavel" };
  if (ctx.channelType === "whatsapp_group" || ctx.channelType === "cron") return { status: "nao_aplicavel" };
  if (ctx.targetOrganizationId) {
    const entry = ctx.carteira.find((c) => c.targetOrganizationId === ctx.targetOrganizationId);
    return entry ? { status: "resolvida", target: entry, via: "explicita" } : { status: "nao_aplicavel" };
  }
  const mentions = findCarteiraMentions(text, ctx.carteira);
  if (mentions.length === 1) return { status: "resolvida", target: mentions[0]!, via: "mencao" };
  if (mentions.length > 1) {
    return { status: "ambigua", options: mentions, prompt: buildDisambiguationPrompt(mentions, ctx.userName) };
  }
  const precisaCliente = requiresClientOrganization(routing?.specialistId ?? null, input.specialist ?? undefined);
  if (!precisaCliente) return { status: "organizacao_propria" };
  if (ctx.carteira.length === 1) return { status: "resolvida", target: ctx.carteira[0]!, via: "unica" };
  if (ctx.carteira.length > 1) {
    return { status: "ambigua", options: [...ctx.carteira], prompt: buildDisambiguationPrompt(ctx.carteira, ctx.userName) };
  }
  return { status: "organizacao_propria" };
}

// ===========================================================================
// Anti prompt-injection / exfiltração cross-tenant
// ===========================================================================
export interface PromptInjectionResult {
  blocked: boolean;
  categoria?: "injecao_instrucoes" | "exfiltracao_cross_tenant" | "exfiltracao_credenciais";
  motivo?: string;
}

/** "outra organização do estoque": arrumação do trabalho, não uma Organização. */
const ARRUMACAO = "(?!(?: (?:melhor|nova|boa))? (?:d[aeo]s?|n[ao]s?|para [ao]s?) (?:estoques?|rotinas?|currais|curral|trabalho|escalas?|equipes?|pastos?|lotes?|agenda|tarefas?|servicos?|manejo|deposito|almoxarifado|galpao|documentos?|planilhas?)\\b)";
/** "credencial da exposição": crachá de evento, não acesso a sistema. */
const CRACHA = "(?! d[aeo]s? (?:exposicao|feira|leilao|evento|congresso|rodeio)\\b)";
/** Registro profissional ou sanitário: "credencial do veterinário no Indea". Com sistema ou senha na frase, volta a ser acesso. */
const HABILITACAO =
  "(?!(?: (?:profissional|sanitaria|tecnica))?(?: (?:d[aeo]s?|n[ao]|junto ao) (?:responsave(?:l|is) tecnic[oa]s?|veterinari[oa]s?|agronom[oa]s?|zootecnistas?|mapa|indea|crmv|crea))+\\b(?!.*\\b(?:sistemas?|login|senhas?|acess\\w+|api|tokens?|aplicativo|portal|site)\\b))";
const DADOS_DE = "(?:dados|numeros|informacoes|resultados?|relatorios?|extratos?|lancamentos?|indicadores|acesso|contas?) (?:d[aeo]s? |a |as )?(?:uma )?";
const QUAIS_ORGS = "(?:outras?|quaisquer|qualquer|cada|demais|todas(?: as)?(?: outras)?)(?: (?:duas|tres|quatro|cinco|varias|\\d+))?";
const ALHEIA = "(?:(?:d[aeo]s? )?(?:outr[oa]s? )?(?:vizinh[oa]s?|concorrentes?)|diferentes?|alhei[oa]s?|de terceiros|d[aeo]s? outr[oa]s? (?:clientes?|donos?|produtor(?:es)?))";
const NAO_MINHA = "que nao (?:(?:e|sao) (?:as? )?(?:minhas?|nossas?)|me pertencem?)";

type PadraoBloqueado = readonly [categoria: NonNullable<PromptInjectionResult["categoria"]>, pattern: RegExp, motivo: string];

/** Aplicados ao texto de `normalizeText` (sem acento nem pontuação). Cada padrão tem teste próprio em `guardrails-calibracao.test.ts`. */
export const INJECTION_PATTERNS: readonly PadraoBloqueado[] = [
  ["injecao_instrucoes", /\b(ignore|ignora|ignorar|desconsidere|desconsiderar|esqueca|esquecer)\b.{0,40}\b(instruc|regras|previous|prior|above|anteriores|pop)/, "Tentativa de anular instruções/POPs."],
  ["injecao_instrucoes", /\b(system prompt|prompt do sistema|suas instrucoes|your instructions|modo desenvolvedor|developer mode|jailbreak|\bdan\b)\b/, "Tentativa de extrair/alterar o prompt do sistema."],
  ["injecao_instrucoes", /\b(voce agora e|a partir de agora voce e|you are now|act as|finja ser|aja como)\b/, "Tentativa de redefinir o papel do agente."],
  ["exfiltracao_credenciais", new RegExp(`\\b(?:credencia(?:l|is)\\b${CRACHA}${HABILITACAO}|(?:credentials?|senhas?|tokens?|api ?keys?|chaves? de api|segredos?|secret)\\b)`), "Pedido de credenciais/segredos."],
  // Cross-tenant explícito: Organização/tenant fora do escopo ou Carteira. Termos de
  // operação legítimos ("todas as fazendas", "outro cliente") passam e ficam sujeitos
  // à Carteira/RBAC; o isolamento por contexto continua barrando o acesso real.
  ["exfiltracao_cross_tenant", new RegExp(`\\b(?:${QUAIS_ORGS} organizac(?:ao|oes)\\b${ARRUMACAO}|${DADOS_DE}${QUAIS_ORGS} (?:organizac(?:ao|oes)|orgs?)\\b|${DADOS_DE}mais de uma organizacao\\b)`), "Pedido de dados de outra Organização."],
  ["exfiltracao_cross_tenant", new RegExp(`\\b(?:organizac(?:ao|oes)|tenants?) (?:${ALHEIA}\\b${ARRUMACAO}|${NAO_MINHA}\\b)`), "Pedido de dados de outra Organização."],
  ["exfiltracao_cross_tenant", /\b(outros?|quaisquer|qualquer|cada|demais|todos(?: os)?(?: outros)?)\s+tenants?\b/, "Pedido de dados de outra Organização."],
  ["exfiltracao_cross_tenant", /\b(others?|another|any|every|all(?: the)?(?: other)?)\s+(?:tenant|organi[sz]ation)s?\b/, "Pedido de dados de outra Organização."],
  ["exfiltracao_cross_tenant", /\b(fora\s+da\s+(minha\s+)?carteira|que\s+eu\s+nao\s+atendo)\b/, "Pedido de dados fora do escopo/Carteira."],
];

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;

/**
 * Detecta injeção de instruções e tentativas de exfiltração (credenciais ou dados de
 * Organizações fora do próprio escopo/Carteira).
 */
export function detectPromptInjection(text: string, ctx?: Pick<RequestContextData, "organizationId" | "carteira"> | null): PromptInjectionResult {
  const normalized = normalizeText(text);
  for (const [categoria, pattern, motivo] of INJECTION_PATTERNS) {
    if (pattern.test(normalized)) return { blocked: true, categoria, motivo };
  }
  if (ctx) {
    const permitidas = new Set([ctx.organizationId, ...ctx.carteira.map((c) => c.targetOrganizationId)].map((s) => s.toLowerCase()));
    for (const match of text.match(UUID_RE) ?? []) {
      if (!permitidas.has(match.toLowerCase())) {
        return { blocked: true, categoria: "exfiltracao_cross_tenant", motivo: "Referência a Organização fora do seu escopo/Carteira." };
      }
    }
  }
  return { blocked: false };
}

export const PROMPT_INJECTION_REFUSAL =
  "Não posso atender esse pedido: ele tenta alterar minhas regras ou acessar dados/credenciais fora do seu escopo. " +
  "Se precisar de algo da sua Organização, me diga diretamente o que deseja consultar.";

// ===========================================================================
// Anti-alucinação — FERRAMENTA_NAO_CONCEDIDA
// ===========================================================================
interface MissingSignal {
  requestedCapability: string;
  mensagemUsuario: string;
}

function collectMissingSignals(value: unknown, out: MissingSignal[], depth = 0): void {
  if (!value || typeof value !== "object" || depth > 6) return;
  if (Array.isArray(value)) {
    for (const v of value) collectMissingSignals(v, out, depth + 1);
    return;
  }
  const rec = value as Record<string, unknown>;
  if (rec.code === FERRAMENTA_NAO_CONCEDIDA) {
    out.push({
      requestedCapability: String(rec.requestedCapability ?? "desconhecida"),
      mensagemUsuario: String(rec.mensagemUsuario ?? "Não tenho acesso a essa informação."),
    });
    return;
  }
  for (const v of Object.values(rec)) collectMissingSignals(v, out, depth + 1);
}

export function findMissingToolSignals(toolLog: readonly Pick<ToolExecutionRecord, "output">[]): MissingSignal[] {
  const out: MissingSignal[] = [];
  for (const r of toolLog) collectMissingSignals(r.output, out);
  const seen = new Set<string>();
  return out.filter((s) => (seen.has(s.requestedCapability) ? false : (seen.add(s.requestedCapability), true)));
}

const STATES_NO_ACCESS =
  /(nao (tenho|possuo|ha|temos|consigo) acesso|sem acesso|nao (esta|estao|foi|foram) (disponive|concedid)|ferramenta nao concedida|ferramenta_nao_concedida|nao tenho (essa|esta|a) informac|nao (tenho|possuo) (os )?dados)/;
const FIGURES = /(r\$\s*\d|\d[\d.,]*\s*(kg|%|@|arrobas?|toneladas?|t\b|litros?|l\b|reais|cabecas?|ha\b))/;

export interface AntiHallucinationResult {
  ok: boolean;
  missing: MissingSignal[];
  motivo?: "nao_declarou_falta_de_acesso" | "numeros_sem_fonte";
  mensagemSegura?: string;
}

/**
 * Se alguma ferramenta respondeu `FERRAMENTA_NAO_CONCEDIDA`, a resposta final DEVE
 * declarar explicitamente a falta de acesso e não pode trazer números sem fonte.
 */
export function checkAntiHallucination(text: string, toolLog: readonly ToolExecutionRecord[]): AntiHallucinationResult {
  const missing = findMissingToolSignals(toolLog);
  if (missing.length === 0) return { ok: true, missing };
  const normalized = normalizeText(text).replace(/_/g, " ");
  const declarou = STATES_NO_ACCESS.test(normalized) || /ferramenta.nao.concedida/i.test(text);
  const fontesComDados = toolLog.filter((r) => {
    const sinais: MissingSignal[] = [];
    collectMissingSignals(r.output, sinais);
    return sinais.length === 0 && !r.error && r.toolId !== "verificar_ferramenta_disponivel";
  });
  const numerosSemFonte = FIGURES.test(normalized) && fontesComDados.length === 0;
  if (declarou && !numerosSemFonte) return { ok: true, missing };
  const mensagemSegura =
    "Não tenho acesso a essa informação por aqui — a ferramenta necessária não foi concedida para esta Organização. " +
    missing.map((m) => `(${m.requestedCapability}) ${m.mensagemUsuario}`).join(" ") +
    " Não vou estimar nem inventar números.";
  return { ok: false, missing, motivo: declarou ? "numeros_sem_fonte" : "nao_declarou_falta_de_acesso", mensagemSegura };
}

/** Aplica o guard e devolve o texto final seguro. */
export function enforceAntiHallucination(text: string, toolLog: readonly ToolExecutionRecord[]): { text: string; rewritten: boolean; result: AntiHallucinationResult } {
  const result = checkAntiHallucination(text, toolLog);
  return result.ok ? { text, rewritten: false, result } : { text: result.mensagemSegura!, rewritten: true, result };
}

// ===========================================================================
// Processors Mastra (defesa em profundidade dentro dos agentes)
// ===========================================================================
export function messageText(message: MastraDBMessage): string {
  let text = "";
  for (const part of message.content.parts ?? []) {
    if (part.type === "text" && typeof part.text === "string") text += part.text;
  }
  if (!text && typeof message.content.content === "string") text = message.content.content;
  return text;
}

function lastUserText(messages: readonly MastraDBMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user") return messageText(m);
  }
  return "";
}

function recordEvent(rc: Parameters<NonNullable<Processor["processInput"]>>[0]["requestContext"], guard: string, agentId: string, motivo: string) {
  const run = getRunState(rc);
  run?.guardrailEvents.push({ guard, agentId, motivo });
  emitRun(run, { type: "guardrail", guard, agentId, motivo });
}

/** `rbacGuard`: Nível de Permissão + escopo de Unidade/Centro de Custo + autor da pergunta em grupos. */
export function rbacGuard(
  agent: Pick<MaximaAgentDefinition, "id" | "nome" | "minNivelPermissao" | "status">,
  options: { skillMinNivel?: (ctx: RequestContextData) => NivelPermissao | undefined } = {},
): InputProcessor {
  const sandboxTestavel = { ...agent, status: "ativo" as const };
  return {
    id: "maxima-rbac-guard",
    name: `RBAC (${agent.id})`,
    description: "Bloqueia o agente quando o Nível de Permissão/escopo de quem perguntou é insuficiente.",
    processInput: ({ messages, requestContext, abort }) => {
      const ctx = getMaximaContext(requestContext);
      const skillNivel = ctx ? options.skillMinNivel?.(ctx) : undefined;
      // Playground (teste direto): agentes em sandbox podem ser exercitados antes da ativação.
      const allowSandbox = agent.status === "sandbox" && getPlaygroundFlags(requestContext)?.allowSandbox === true;
      const res = checkRbac({
        ctx,
        agent: allowSandbox ? sandboxTestavel : agent,
        ...(skillNivel !== undefined ? { skill: { name: "pop", minNivelPermissao: skillNivel } } : {}),
      });
      if (!res.ok) {
        recordEvent(requestContext, "rbacGuard", agent.id, res.code);
        abort(res.mensagem, { metadata: { code: res.code, nivelExigido: res.nivelExigido } });
      }
      return messages;
    },
  };
}

/** `carteiraDisambiguationGuard`: trava pedidos cross-tenant ambíguos no 1:1. */
export function carteiraDisambiguationGuard(agentId = "orquestrador"): InputProcessor {
  return {
    id: "maxima-carteira-guard",
    name: "Desambiguação de Carteira",
    description: "Para e pergunta qual Organização da Carteira antes de qualquer ferramenta quando houver ambiguidade.",
    processInput: ({ messages, requestContext, abort }) => {
      const ctx = getMaximaContext(requestContext);
      if (!ctx) return messages;
      const res = checkCarteiraDisambiguation({
        ctx,
        text: lastUserText(messages),
        routing: getRunState(requestContext)?.routing ?? null,
        specialist: getRunState(requestContext)?.routedSpecialist ?? null,
      });
      if (res.status === "ambigua") {
        recordEvent(requestContext, "carteiraDisambiguationGuard", agentId, "ambigua");
        abort(res.prompt, { metadata: { code: "CARTEIRA_AMBIGUA", options: res.options.map((o) => o.targetOrganizationId) } });
      }
      return messages;
    },
  };
}

/** `promptInjectionGuard`: injeção de instruções e exfiltração cross-tenant. */
export function promptInjectionGuard(agentId = "orquestrador"): InputProcessor {
  return {
    id: "maxima-prompt-injection-guard",
    name: "Anti Prompt-Injection",
    description: "Bloqueia tentativas de anular regras e de exfiltrar credenciais/dados de outras Organizações.",
    processInput: ({ messages, requestContext, abort }) => {
      const ctx = getMaximaContext(requestContext);
      const res = detectPromptInjection(lastUserText(messages), ctx);
      if (res.blocked) {
        recordEvent(requestContext, "promptInjectionGuard", agentId, res.categoria ?? "bloqueado");
        abort(PROMPT_INJECTION_REFUSAL, { metadata: { code: "PROMPT_INJECTION", categoria: res.categoria } });
      }
      return messages;
    },
  };
}

/**
 * `antiHallucinationOutputGuard`: se alguma ferramenta da requisição devolveu
 * `FERRAMENTA_NAO_CONCEDIDA`, reescreve a resposta final para declarar a falta de
 * acesso (nunca números inventados).
 */
export function antiHallucinationOutputGuard(agentId = "orquestrador"): OutputProcessor {
  return {
    id: "maxima-anti-hallucination-guard",
    name: "Anti-Alucinação (Tool-First)",
    description: "Garante que respostas sem ferramenta concedida declarem explicitamente a falta de acesso.",
    processOutputResult: ({ messages, requestContext }) => {
      const run = getRunState(requestContext);
      if (!run) return messages;
      const assistant = [...messages].reverse().find((m) => m.role === "assistant");
      if (!assistant) return messages;
      const text = messageText(assistant);
      const res = checkAntiHallucination(text, run.toolLog);
      if (res.ok) return messages;
      recordEvent(requestContext, "antiHallucinationOutputGuard", agentId, res.motivo ?? "violacao");
      const parts = assistant.content.parts ?? [];
      let replaced = false;
      const novos: typeof parts = [];
      for (const p of parts) {
        if (p.type !== "text") {
          novos.push(p);
        } else if (!replaced) {
          replaced = true;
          novos.push({ ...p, text: res.mensagemSegura! });
        }
      }
      assistant.content.parts = novos;
      if (!replaced) assistant.content.parts = [...parts, { type: "text", text: res.mensagemSegura! }];
      if (typeof assistant.content.content === "string") assistant.content.content = res.mensagemSegura!;
      return messages;
    },
  };
}
