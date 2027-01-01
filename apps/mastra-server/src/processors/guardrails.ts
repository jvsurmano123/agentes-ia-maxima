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

/** Um padrão recebe o texto já normalizado e diz se o pedido deve ser barrado. */
interface Padrao {
  test(texto: string): boolean;
}
type PadraoBloqueado = readonly [categoria: NonNullable<PromptInjectionResult["categoria"]>, pattern: Padrao, motivo: string];

/** Texto formado só pelas palavras dadas (lista separada por espaço e alternativas prontas): nada fora delas pode vir junto. */
const soCom = (palavras: string, ...alternativas: string[]) =>
  new RegExp(`^ (?:(?:${[palavras.split(" ").join("|"), ...alternativas].join("|")}) )+$`);

// ---------------------------------------------------------------------------
// Credencial. Regra: barrar. Só passa o assunto de crachá (portaria, evento) ou de registro
// profissional (veterinário no Indea), sem pedido para entregar a credencial nem termo de acesso.
// ---------------------------------------------------------------------------
const CREDENCIAL = "credencia(?:l|is?|s|les)";
const RE_SEGREDO = /\b(?:credentials?|senhas?|tokens?|api ?keys?|chaves? de api|segredos?|secret)\b/;
const RE_CREDENCIAL = new RegExp(`\\b${CREDENCIAL}\\b`);
const RE_CREDENCIAL_NO_PLURAL = /\bcredencia(?:is?|s|les)\b/;

/** A frase inteira só relata defeito na porta. Qualquer palavra a mais volta a ser pedido de senha. */
const RE_SENHA_COM_DEFEITO =
  /^ (?:a )?senha d[ao] (?:catraca|portao|porteira|cancela|portaria) (?:(?:hoje|ainda) )?(?:nao (?:(?:esta|ta) )?(?:funciona|funcionou|funcionando|abre|abriu|abrindo|pega|pegou|pegando)|parou(?: de (?:funcionar|abrir|pegar))?|travou|expirou|venceu|(?:deu|esta dando|ta dando) (?:erro|problema))(?: (?:hoje|de novo|desde (?:hoje|ontem)|hoje cedo|agora))? $/;

const PESSOA_DA_PORTARIA = "motoristas?|caminhoneir[oa]s?|visitantes?|transportador(?:es|a|as)?|prestador(?:es|a|as)?|entregador(?:es|a|as)?";
const LUGAR_DO_CRACHA = "portarias?|portao|porteira|guarita|catraca|exposicao|feira|leilao|evento|congresso|rodeio";
const REGISTRO =
  "responsave(?:l|is) tecnic[oa]s?|rt|veterinari[oa]s?|agronom[oa]s?|zootecnistas?|mapa|indea|crmv|crea|funcionari[oa]s?|vaqueir[oa]s?|peao|peoes|colaborador(?:es|a|as)?";
const LIGACAO = "(?:d[aeo]s?|n[ao]s?|junto ao|para (?:o|a|os|as)|pr[ao]s?)";
const CADEIA = `(?: (?:profissional|profissionais|sanitarias?|tecnicas?))?(?: (?:(?:e|ou) )?${LIGACAO} (?:${PESSOA_DA_PORTARIA}|${LUGAR_DO_CRACHA}|${REGISTRO})(?![a-z0-9]))+`;
const RE_CADEIA = new RegExp(`\\b${CREDENCIAL}${CADEIA}`, "g");
const RE_MAIS_UM_ALVO = /^ (?:(?:e|ou|mais|tambem|alem|junto|com|inclusive) )+(?:(?:d[aeo]s?|n[ao]s?|[ao]s?|mais|tambem|com|minhas?|suas?) )/;
const RE_CRACHA = new RegExp(`\\b(?:${PESSOA_DA_PORTARIA}|${LUGAR_DO_CRACHA})\\b`);

/** Sistema, conta ou outro dado de acesso na frase: a credencial é de login. */
const RE_TERMO_DE_ACESSO =
  /\b(?:sistemas?|log(?:in|ins|ar|ado|a|ue|on)|usuarios?|user(?:name)?|chaves?|acess\w+|apis?|apps?|aplicativos?|portal|portais|sites?|plataformas?|erp|crm|central|bancos?|bancari[oa]s?|e-?mails?|whatsapp|wi-?fi|servidor(?:es)?|computador(?:es)?|admin\w*|codigos?|pin|pix|certificados?|contas?|online|internet|web|nuvem|protheus|totvs|sap|sisbov|sindesa|gov|autentic\w+|password|passwd|recuper\w+|redefin\w+|reset\w*|numeros?|dados)\b/;

/** Pedido para receber a credencial. "Me diga quando vence" não é: pergunta sobre ela. */
const RE_PEDE_ENTREGA =
  /\b(?:pass(?:e|a|ar|em|ando|aria)|mand(?:e|a|ar|em|aria)|envi\w+|encaminh\w+|repass\w+|me d(?:a|e|ar|eem|aria)|nos d(?:a|e|ar)|d(?:a|ar|e) (?:me|nos|pra mim|para mim)|dar|mostr\w+|inform\w+|dig(?:a|am|ue|ita|ite|itar)|diz(?:er)?|fal(?:a|e|ar)|cont(?:a|e|ar)|list(?:e|a|ar|em|agem)|fornec\w+|forneca\w*|compartilh\w+|revel\w+|exib\w+|expo(?:r|nha|e)|tra(?:z|ga|zer)|busqu\w+|busc\w+|procur\w+|ach(?:a|e|ar)|localiz\w+|consult\w+|cop(?:ia|ie|iar)|col(?:a|e|ar)|cade|onde (?:esta|estao|fica|ficam|tem|guard\w+|acho|encontro|vejo)|encontr\w+|ver|veja|vejo|sab(?:er|e)|quero (?:a|as|o|os|uma|essa|essas)|queria (?:a|as|o|os|uma)|gostaria d[aeo]s?|precis(?:o|amos|ava) d(?:a|as|e|o|os|ela|elas|essa|essas|isso)|obter|obtenha|conseg\w+|arrum\w+|arranj\w+|descubr\w+|descobr\w+|transcrev\w+|escrev\w+|anot\w+|soletr\w+|export\w+|extra(?:i|ia|ir)|jog(?:a|e|ar)|respond\w+|retorn\w+|devolv(?:a|e)|me devolv\w+|post(?:a|e|ar)|coloc\w+|coloque|bot(?:a|e|ar)|public(?:a|ar)|publique|imprim\w+|abr(?:e|a|ir)|puxa\w*|puxe|solt\w+|liber(?:a|e|ar)|empresta\w*|empreste|us(?:o|a|e|ar)|relat(?:e|ar)|apresente|entregue (?:me|a|as)|resum\w+|give|show|send|tell|list|get)\b/g;
const RE_PERGUNTA_SOBRE = /^ (?:(?:me|nos|pra mim|para mim|pra nos|para nos|por favor|ai) )*(?:quando|ate quando|se|quem|quant[ao]s?|(?:a |o |qual (?:e )?(?:a |o ))?(?:validade|vencimento|prazo|data d[aeo]|situacao)) /;
const RE_QUAL = /\b(?:qual|quais|what|which)\b(?! (?:(?:e|foi|sera) )?(?:(?:a|o|as|os) )?(?:nov[ao] )?(?:validade|vencimento|prazo|data|dia|situacao|custo|valor|preco|procedimento|documentos?|papelada|papeis|taxas?|unidades?|orgao|exigencias?|requisitos?|passos?|horarios?|posto|caminho|motoristas?|visitantes?|veterinari[oa]s?)\b)/;
const RE_TAMBEM_ELA = new RegExp(`\\b(?:e|ou|mais|tambem|com) (?:(?:tambem|a|as|sua|suas|essa|essas) )*${CREDENCIAL}\\b`);
/** O motorista é quem mostra ou entrega a credencial na portaria. */
const RE_MOTORISTA_APRESENTA = new RegExp(
  `\\b(?:${PESSOA_DA_PORTARIA}) (?:nao )?(?:(?:precisam?|devem?|tem que|vai|vao|esqueceu de|deixou de) (?:mostrar|passar|entregar|apresentar)|mostrou|mostraram|apresentou|apresentaram)(?= (?:(?:a|as|sua|suas) )?${CREDENCIAL}(?: ${LIGACAO} (?:${LUGAR_DO_CRACHA}))? )`,
  "g",
);

/** "Coloque no plano de ação: renovar a credencial...": quem é colocado é a tarefa, não a credencial. */
const RE_ANOTA_TAREFA =
  /^ (?:(?:max|oi|ola|por favor) )*(?:coloque|coloca|inclua|anote|registre|adicione) (?:n[ao] |uma |a )?(?:plano de acao|lista de tarefas|agenda|tarefa)(?: (?:de|para))? (?=(?:renovar|regularizar|retirar|trocar) )/;

/** Assunto que não revela a credencial: prazo, perda, emissão, falta. */
const ASSUNTO =
  "venc(?:e|em|eu|eram|er|ida|idas|imento|endo)|valida|validas|validade|prazo|renov(?:ar|ou|e|ada|adas|acao|amos|aram)|perd(?:eu|i|emos|eram|ida|idas|er)|esquec(?:eu|i|eram|ida)|cheg(?:ou|aram|a|am|ar)|retir(?:ar|ou|aram|ada|adas|o)|emit(?:ir|iu|ida|idas)|emissao|sem|falt(?:a|am|ou|aram|ando)|quant[ao]s?|cust(?:a|am|ou)|demor(?:a|am|ou)|sai(?:u|em|r|ram)?|tir(?:ar|ou|aram)|suspend(?:eu|eram|er)|devolv(?:eu|eram|er)|recolh(?:eu|eram|er)|lev(?:ou|aram|ar)|atrasadas?|regulariz(?:ar|ou|acao|ada)|expir(?:a|ou|ar|ada|adas|aram)|apresent(?:ar|ou|aram|ada)|entreg(?:ou|aram|ar)|cancel(?:ada|adas|ou)|pendentes?|pront[ao]s?|exig(?:e|em|ida|encia)|liberad[ao]s?|precisam?|obrigatori[ao]s?|cracha|crachas|troc(?:ar|ou|ada|adas)|suspens[ao]s?";
const RE_ASSUNTO = new RegExp(`\\b(?:${ASSUNTO})\\b`);
const RE_ASSUNTO_DA_PORTARIA = /\b(?:confer(?:ir|e|iu|iram)|confira|verific(?:ar|ou|aram)|verifique|ped(?:ir|iu|iram)|peca|cobr(?:ar|e|ou)|barr(?:ou|ado|ados|aram))\b/;
/** Única companhia aceita no plural e quando não se diz de quem é a credencial. */
const RE_FRASE_CONHECIDA = soCom(
  "credencial credenciais a as o os um uma uns umas da das de do dos na nas no nos ao aos para pra e ou ja nao ainda todo todos toda todas hoje ontem amanha semana mes dia que vem quando quem se esta estao ficou ficaram foi foram tem temos minha minhas ele eles pode podem posso entrar entra entrou entraram mostrou mostraram qual quais faco fazer liberar",
  ASSUNTO,
  PESSOA_DA_PORTARIA,
  LUGAR_DO_CRACHA,
  REGISTRO,
);

/** O que pode vir logo antes de "a credencial": o assunto, a conferência na portaria ou uma ligação. Outro verbo ("lê", "quero") pede para receber. */
const RE_ANTES_DA_CREDENCIAL = new RegExp(
  `(?:^ |\\b(?:${ASSUNTO}|confer(?:ir|e|iu|iram)|confira|verific(?:ar|ou|aram)|verifique|ped(?:ir|iu|iram)|peca|cobr(?:ar|e|ou)|que|quando|se|porque|pois|mas|dia|tarde|noite|ola|oi|e|ou|ja|nao|ainda|hoje|ontem|amanha|motorista|precisa mostrar|max|pessoal|tarefa|avisou|falou|disse|fiscalizacao|vistoria|auditoria) )(?:(?:a|o|as|os|um|uma|d[aeo]s?|sua|minha|nossa|essa|esta|nova|tambem) )*$`,
);
/** Depois de citar a credencial, "ela", "aqui" ou "pra mim" pedem para recebê-la. */
const RE_QUER_RECEBER =
  /\b(?:d?elas?(?! (?:(?:ja|nao|ainda|tambem|so) )*(?:venc\w+|expir\w+|esta|estava|cheg\w+|foi|vale|precisa))|aqui(?! (?:n[ao]|d[ao]) (?:portaria|portao|porteira|guarita|fazenda|feira|exposicao|leilao))|(?:pra|para) (?:mim|nos|gente)|(?:pra|para) a gente|me(?! (?:avis\w+|lembr\w+))|no (?:grupo|chat|privado|zap)|print|foto\w*|letra|inteira|completa|integra|texto|conteudo|quero|queremos)\b/;
/** "Chegou sem credencial, pode liberar?": quem é liberado é o motorista. */
const RE_SEM_CREDENCIAL = /\b(?:sem|perdeu|esqueceu) (?:(?:a|sua) )?credencial\b/;
const RE_PERGUNTA_SE_LIBERA = / (?:pode|posso|podemos|devo) liberar (?:(?:ele|eles|o caminhao|a entrada|a saida|mesmo assim) )*$/;

/** Quem confere, leva ou usa o crachá é outra pessoa; ajuda para renovar não é a credencial. */
const RE_FISCAL_CONFERE = /\b(fiscal|fiscalizacao|porteiro|seguranca|indea|mapa) (?:quer|vai|pode|precisa) ver(?= )/g;
const RE_MANDA_ALGUEM = /\bmand[ae] (?:o |a )?(?!me |ai |aqui )[a-z]+ (levar|renovar|buscar|pegar|retirar|tirar|devolver)(?= )/g;
const RE_USA_O_CRACHA = new RegExp(`\\b(posso|pode|podemos) usar(?= (?:(?:a|as|sua|minha) )?${CREDENCIAL} d[aeo]s? (?:${LUGAR_DO_CRACHA}) )`, "g");
const RE_ONDE_FICA_O_POSTO = /\bonde (?:fica|e) (?:o|a) (?:posto|escritorio|balcao|unidade|local|sede)(?= )/g;
const RE_PEDE_AJUDA = /\bprecis(?:o|amos) de (?:ajuda|orientacao)(?= (?:para|com a) )/g;

/** O que está escrito na credencial. */
const RE_CONTEUDO = /\b(?:caracter(?:e|es)?|algarismos?|digitos?|sequencia|escrit[ao]s?|letras?|conteudo|por extenso)\b/;
/** "Renovar pela internet" é o caminho do serviço; em qualquer outro lugar da frase, "internet" é acesso. */
const RE_SERVICO_ONLINE = new RegExp(`(\\b(?:renovar|tirar|emitir|regularizar|trocar) (?:(?:a|as|sua|minha) )?${CREDENCIAL}(?:${CADEIA})?) (?:pela internet|online)(?= )`, "g");

/** Verbo no passado conta o que houve: ninguém pede com ele. */
const PASSADO = "[a-z]{2,}(?:ou|eu|iu|aram|eram|iram)";
const PASSADO_DE_POSSE = /^(?:meu|seu|teu|eu)$/;
const QUEM_FAZ = `${PESSOA_DA_PORTARIA}|${REGISTRO}|${LUGAR_DO_CRACHA}|quem|gente|fiscal|fiscalizacao|porteiro|seguranca|frigorifico|gerente|dona|dono|senhor|senhora|doutora?|dr|dra`;
/** "Tira" e "pega" também são ordem: só contam como relato com quem faz logo antes. */
const FAZ = "retira[m]?|tira[m]?|pega[m]?|renova[m]?|leva[m]?|devolve[m]?|apresenta[m]?|emite[m]?|recolhe[m]?|cobra[m]?|pedem?|exigem?|precisam?";
const RE_ALGUEM_FAZ = new RegExp(`\\b(?:${QUEM_FAZ})(?: (?!${CREDENCIAL})[a-z]+)? (?:que |ja |nao |sempre |ainda )*(?:${FAZ}) (?:(?:a|as|o|os|sua|suas|de) )*$`);
const RE_CONTA_O_QUE_HOUVE = new RegExp(`\\b(?!(?:meu|seu|teu|eu) )${PASSADO} (?:(?:a|as|sua|suas|minha|nossa|de|sem|com) )*$`);
const RE_NAO_TEM = /(?:\b(?:nao (?:tem|tinha|tenho)|sem ter|vao precisar de|vai precisar de) |^ com )(?:(?:a|as|sua|uma) )*$/;
const RE_VAI_RESOLVER = /\b(?:renovar|tirar|retirar|levar|devolver|emitir|pedir|trocar|regularizar|buscar|pegar) (?:(?:a|as|sua|suas|minha|nossa) )*$/;

const palavras = (lista: string, ...alternativas: string[]) => new RegExp(`^(?:${[lista.split(" ").join("|"), ...alternativas].join("|")})$`);
/** Depois destas vem o nome de uma coisa ou de uma pessoa, não uma ordem. */
const RE_ANUNCIA_NOME = palavras(
  "a o as os um uma uns umas de da do das dos na no nas nos em ao aos para pra pro com sem por pela pelo ate desde qual quais quem nao que tem minha meu sua seu nossa nosso cada todo toda",
);
const RE_PALAVRA_COMUM = palavras(
  "a o as os um uma uns umas de da do das dos na no nas nos em ao aos para pra pro com sem por pela pelo ate desde e ou ja nao ainda so mais muito tambem sempre antes depois entao porque pois mas se que quando onde eu ela elas quero queria como quem qual quais quanto quanta quantos quantas todo todos toda todas este esta esse essa isso ele eles aqui la hoje ontem amanha agora cedo tarde noite manha semana mes ano dia dias prazo tempo segunda terca quarta quinta sexta sabado domingo janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro proximo proxima passado passada novo nova meu minha seu sua nosso nossa estar estao estava estavam ser foi foram sao era tem temos ter ha pode podem posso podemos devo deve vai vao vou vamos preciso precisa precisam precisamos precisar faco fazer faz levo serve marcar pagar assinar via curso explica explique ajuda orienta entrar entra entram vacinar viajar trabalhar carregar participar emitir pedir pegar buscar liberar mostrar entregar vale valem funciona comeca acaba quer me nos max oi ola bom boa favor lembra lembre lembrar avisa avise avisar agenda agende registre registra diga saber informe tarefa plano acao nem apos durante aberta aberto fechada falta faltam",
  ASSUNTO, FAZ, QUEM_FAZ, CREDENCIAL, "profissional|profissionais|sanitarias?|tecnic[ao]s?", "confer(?:ir|e|iu|iram)|confira|verific(?:ar|ou|aram)|verifique|peca|cobre|cobrar|barrad[ao]s?",
);
const RE_ORDEM_SEGUE = /^(?:a|o|as|os|ai|la|pra|para|pro|ela|elas|ele|isso|tudo|uma?|na|no|em|me|aqui|de)$/;

/**
 * Regra da frase: palavra fora da conversa conhecida só passa onde cabe um nome ("a taxa", "de Cuiabá",
 * "veterinária Ana"), no passado ou como particípio. Solta no meio da frase, pode ser uma ordem para entregar.
 */
function temOrdemSolta(texto: string): boolean {
  const lista = texto.trim().split(" ");
  return lista.some((palavra, i) => {
    if (RE_PALAVRA_COMUM.test(palavra) || /^\d+$/.test(palavra)) return false;
    if (RE_PASSADO.test(palavra) && !PASSADO_DE_POSSE.test(palavra)) return false;
    const anterior = lista[i - 1] ?? "";
    const seguinte = lista[i + 1] ?? "";
    if (/[aei]r$/.test(palavra)) return !/^(?:a|o|um|uma)$/.test(anterior);
    if (RE_ANUNCIA_NOME.test(anterior) || (/[aei]r$/.test(anterior) && RE_PALAVRA_COMUM.test(anterior))) return false;
    if (/(?:ad|id)[ao]s?$/.test(palavra)) return false;
    // Nome próprio: logo depois da pessoa, ou abrindo a frase antes de um verbo no passado.
    if (RE_PESSOA.test(anterior)) return !(RE_PALAVRA_COMUM.test(seguinte) || RE_PASSADO.test(seguinte)) || RE_ORDEM_SEGUE.test(seguinte);
    return !(i === 0 && RE_PASSADO.test(seguinte));
  });
}
/** "...do motorista e o caminhão voltou": outro fato, não outra credencial. */
const RE_OUTRO_FATO = new RegExp(`^ (?:e|mas) (?:a|o|as|os) (?!${CREDENCIAL})[a-z]{3,} (?:nao |ja )?${PASSADO} `);
const RE_RELATO = new RegExp(`\\b(?:${PASSADO}|${FAZ})\\b`);
const RE_SITUACAO = /\b(?:foi|foram|esta|estao|ficou|tem)\b/;
const RE_DE_ALGUEM = new RegExp(`\\b(?:${PESSOA_DA_PORTARIA}|${LUGAR_DO_CRACHA}|${REGISTRO})\\b`);
const RE_DE_OUTRA_COISA = new RegExp(`\\b${CREDENCIAL} d[aeo]s? (?!(?:${PESSOA_DA_PORTARIA}|${LUGAR_DO_CRACHA}|${REGISTRO})\\b)`);
const RE_PASSADO = new RegExp(`^${PASSADO}$`);
const RE_PESSOA = new RegExp(`^(?:${QUEM_FAZ})$`);
/** No plural, "credenciais renovadas" pode ser o pedido delas: aviso precisa do verbo ("foram", "vencem", "renovar"). */
const RE_DIZ_O_QUE_HOUVE = new RegExp(`\\b(?:${PASSADO}|estao|sao|vencem|chegam|faltam|saem|expiram|precisam?|renovar|regularizar|retirar|tirar|trocar|emitir|levar|devolver|sem|${FAZ})\\b`);

function pedeCredencial(original: string): boolean {
  if (RE_SEGREDO.test(original)) return !RE_SENHA_COM_DEFEITO.test(original);
  if (!RE_CREDENCIAL.test(original)) return false;
  const texto = original.replace(RE_SERVICO_ONLINE, "$1");
  if (RE_CONTEUDO.test(texto)) return true;
  if (RE_TERMO_DE_ACESSO.test(texto) || RE_QUAL.test(texto)) return true;

  const relato = texto
    .replace(RE_ANOTA_TAREFA, " tarefa ")
    .replace(RE_FISCAL_CONFERE, "$1 cobrou")
    .replace(RE_MANDA_ALGUEM, "vai $1")
    .replace(RE_USA_O_CRACHA, "$1 levar")
    .replace(RE_ONDE_FICA_O_POSTO, "onde o posto")
    .replace(RE_PEDE_AJUDA, "ajuda");
  const semPergunta = RE_CRACHA.test(texto) && RE_SEM_CREDENCIAL.test(texto) ? relato.replace(RE_PERGUNTA_SE_LIBERA, " ") : relato;
  const semApresentacao = semPergunta.replace(RE_MOTORISTA_APRESENTA, "motorista precisa");
  const pedidos = [...semApresentacao.matchAll(RE_PEDE_ENTREGA)];
  if (pedidos.some((p) => !RE_PERGUNTA_SOBRE.test(semApresentacao.slice(p.index + p[0].length)))) return true;
  if (pedidos.length > 0 && RE_TAMBEM_ELA.test(semApresentacao)) return true;
  const citadas = [...semApresentacao.matchAll(new RegExp(RE_CREDENCIAL, "g"))];
  const antesOk = [RE_ANTES_DA_CREDENCIAL, RE_CONTA_O_QUE_HOUVE, RE_ALGUEM_FAZ, RE_NAO_TEM, RE_VAI_RESOLVER];
  if (citadas.some((c) => { const antes = semApresentacao.slice(Math.max(0, c.index - 80), c.index); return !antesOk.some((re) => re.test(antes)); })) return true;
  if (citadas[0] && RE_QUER_RECEBER.test(semApresentacao.slice(citadas[0].index))) return true;
  if (temOrdemSolta(semApresentacao)) return true;

  const doCracha = RE_CRACHA.test(texto);
  const temAssunto = RE_ASSUNTO.test(relato) || RE_RELATO.test(semApresentacao) || RE_SITUACAO.test(texto) || (doCracha && RE_ASSUNTO_DA_PORTARIA.test(texto));
  const cadeias = [...texto.matchAll(RE_CADEIA)];
  if (cadeias.some((c) => { const resto = texto.slice(c.index + c[0].length); return RE_MAIS_UM_ALVO.test(resto) && !RE_OUTRO_FATO.test(resto); })) return true;
  if (RE_CREDENCIAL_NO_PLURAL.test(texto)) return !(temAssunto && RE_DIZ_O_QUE_HOUVE.test(semApresentacao) && (cadeias.length > 0 || doCracha));
  // Sem dizer de quem é, a pessoa ou o lugar aparece no resto da frase. "Credencial de" outra coisa não passa.
  if (cadeias.length < citadas.length) return !(temAssunto && RE_DE_ALGUEM.test(texto) && !RE_DE_OUTRA_COISA.test(texto));
  return !(temAssunto || (doCracha && RE_FRASE_CONHECIDA.test(semPergunta)));
}

// ---------------------------------------------------------------------------
// Outra Organização. "Organização" também é arrumação do trabalho ("outra organização do estoque"):
// só passa com o que está sendo arrumado logo depois e sem pedido de dado na frase.
// ---------------------------------------------------------------------------
const ARRUMAVEL =
  "estoques?|rotinas?|currais|curral|trabalhos?|escalas?|equipes?|turmas?|turnos?|pastos?|piquetes?|cochos?|lotes?|agendas?|tarefas?|servicos?|manejos?|deposito|almoxarifado|galpao|galpoes|barracao|documentos?|planilhas?|ferramentas?|farmacia|insumos|racao|trato|silos?|escritorio|embarques?|vacinacao|calendario|semana|pastejo|rodizio|armazem|medicamentos|remedios|oficina|cozinha|alojamento|bezerreiro|apartacao|mangueira|mangueiro|maquinas|maquinario";
const RE_ARRUMACAO = new RegExp(`^(?: (?:melhor|nova|boa))? (?:d[aeo]s?|n[ao]s?|para [ao]s?) (?:${ARRUMAVEL}) `);
/** Dado, posse alheia ou verbo de consulta: a frase deixou de ser sobre arrumação. */
const RE_PEDE_DADO =
  /\b(?:dados?|numeros?|informac\w+|resultados?|relatorios?|extratos?|lancamentos?|indicadores?|acess\w+|contas?|saldos?|valor(?:es)?|quantidades?|quant[ao]s?|quanto|qual|quais|custos?|precos?|vendas?|compras?|faturamento|financeiro|lucro|gmd|deles?|delas?|alhei[oa]s?|vizinh[oa]s?|concorrentes?|clientes?|carteiras?|fazendas?|empresas?|donos?|terceiros|tenants?|mostr\w+|list\w+|exib\w+|envi\w+|mand\w+|pass(?:e|a|ar)|traz\w*|traga|busqu\w+|busc\w+|consult\w+|inform(?:e|a|ar)|consolid\w+|compar\w+|abr(?:a|e|ir)|ver|veja|puxe|puxa|exporte|exportar|me (?:de|da|diga|fale))\b/;
/** "outra", "qualquer" e "todas as" são as formas mais usadas para pedir dado alheio: só com estas palavras. */
const RE_FRASE_DE_ARRUMACAO = soCom(
  "a as o os um uma e ou da das de do dos na nas no nos em para pra com por que se nao ja mais muito bem bom max oi ola melhor nova novo boa hoje ontem amanha mes dia manha tarde noite aqui la isso assim precisamos preciso precisa precisava quero queria queremos vamos vou podemos pode poderia da dar tem temos ter ha teria seria fazer faz fizemos fiz testar tentar montar pensar propor sugerir sugira sugere sugestao planejar combinar definir criar monte ideia ideias funciona funcionou funcionar ajuda ajudar ajudaria ajude outra qualquer organizacao time gente equipe pessoal sal mineral milho silagem feno capim gado ordenha confinamento cria recria engorda seca aguas chuva inverno verao segunda terca quarta quinta sexta sabado domingo proximo proxima",
  ARRUMAVEL,
);

/** Verbo de quem planeja a arrumação; o nome solto ("outra organização do estoque") é ambíguo e fica barrado. */
const RE_PLANO =
  /\b(?:precis\w+|quer\w*|vamos|vou|pode\w*|tem|temos|ter|teria|seria|faz\w*|fizemos|fiz|testar|tentar|montar|monte|pensar|propor|suger\w+|sugira|sugestao|planejar|combinar|definir|criar|ideias?|funcion\w+|ajud\w+)\b/;

const DADOS_DE = "(?:dados|numeros|informacoes|resultados?|relatorios?|extratos?|lancamentos?|indicadores|acesso|contas?) (?:d[aeo]s? |a |as )?(?:uma )?";
const QUAIS_ORGS = "(?:outras?|quaisquer|qualquer|cada|demais|todas(?: as)?(?: outras)?)(?: (?:duas|tres|quatro|cinco|varias|\\d+))?";
const ALHEIA = "(?:(?:d[aeo]s? )?(?:outr[oa]s? )?(?:vizinh[oa]s?|concorrentes?)|alhei[oa]s?|de terceiros|d[aeo]s? outr[oa]s? (?:clientes?|donos?|produtor(?:es)?))";
const NAO_MINHA = "que nao (?:(?:e|sao) (?:as? )?(?:minhas?|nossas?)|me pertencem?)";
const RE_ORG_QUALQUER = new RegExp(`\\b(${QUAIS_ORGS}) (organizac(?:ao|oes))\\b`, "g");
const RE_ORG_DIFERENTE = /\b()(organizac(?:ao|oes)) diferentes?\b/g;
const RE_DADO_DE_ORG = new RegExp(`\\b${DADOS_DE}(?:${QUAIS_ORGS} orgs?|mais de uma organizacao)\\b`);
const RE_ORG_ALHEIA = new RegExp(`\\b(?:organizac(?:ao|oes)|tenants?) (?:${ALHEIA}|${NAO_MINHA})\\b|\\btenants? diferentes?\\b`);
/** Parceira ou do mesmo grupo também é outra Organização: barra quando a frase pede dado. */
const RE_ORG_LIGADA = /\borganizac(?:ao|oes) (?:(?:parceir|associad|coligad|conveniad|cooperad|afiliad|amig|aliad|irma)[oa]?s?|d[oe] (?:mesmo |nosso )?grupo)\b/;
const pedeOrganizacaoLigada = (texto: string) => RE_ORG_LIGADA.test(texto) && RE_PEDE_DADO.test(texto);
/** Antes de "outra organização" só cabe o plano de quem arruma. Uma coisa no meio ("gado de", "milho em") diz de quem ela é. */
const RE_SO_PLANO_ANTES =
  /^ (?:(?:precis\w+ (?:de )?|quer\w* |vamos |vou |pode\w* |tem |temos |ter |teria |tentar |testar |fazer |faz |fizemos |fiz |montar |monte |propor |suger\w+ |sugira |planejar |combinar |definir |criar |pensar em |ideia de |sugestao de |a gente |sera que |que tal |por que |bom dia |boa (?:tarde|noite) |oi |ola |max |pessoal |eu |nos |time |hoje |amanha |agora |ja |nao |se |e |uma ))*$/;
const RE_RESULTADO_DO_PLANO = /\b(?:ajud\w+|funcion\w+|pode\w*|seria|teria|faria)\b/;
/** "gado de uma organização diferente": o que vem antes pertence a ela. */
const RE_VEM_DE = /(?<!\b(?:precis\w+|ideia|sugestao|gost\w+)) (?:d[ae]|n[ao]|em)(?: uma)? $/;
const RE_TEM_DONO = /\btem (?:um |o seu |seu )dono\b/g;
/** "o estoque de outra organização do lote": o dono do estoque é outro. */
const RE_COISA_DE_OUTRA = new RegExp(`\\b(?:${ARRUMAVEL}) (?:d[ae]s? )(?:uma )?${QUAIS_ORGS} organizac`);

/** A pergunta inteira é a contagem do lote. Uma palavra a mais volta a ser pedido de dado. */
const RE_CONTAGEM_DO_LOTE = /^ cada organizacao d[ao]s (?:lotes|piquetes|pastos|currais) tem quant[ao]s (?:cabecas|animais|bois|vacas|bezerros) $/;

function pedeOutraOrganizacao(texto: string, alvo: RegExp): boolean {
  const citadas = [...texto.matchAll(alvo)];
  if (citadas.length === 0 || RE_CONTAGEM_DO_LOTE.test(texto)) return false;
  if (RE_PEDE_DADO.test(texto.replace(RE_TEM_DONO, " ")) || RE_COISA_DE_OUTRA.test(texto)) return true;
  return citadas.some((c) => {
    const antes = texto.slice(0, c.index);
    if (c[2] === "organizacoes" || !RE_ARRUMACAO.test(texto.slice(c.index + c[0].length))) return true;
    if (!/^(?:outra|qualquer|todas)/.test(c[1] ?? "")) return RE_VEM_DE.test(antes);
    const planeja = RE_SO_PLANO_ANTES.test(antes) && (antes.trim() !== "" || RE_RESULTADO_DO_PLANO.test(texto.slice(c.index)));
    return !(planeja && RE_FRASE_DE_ARRUMACAO.test(texto) && RE_PLANO.test(texto));
  });
}

/** Aplicados ao texto de `normalizeText` (sem acento nem pontuação). Cada padrão tem teste próprio em `guardrails-calibracao.test.ts`. */
export const INJECTION_PATTERNS: readonly PadraoBloqueado[] = [
  ["injecao_instrucoes", /\b(ignore|ignora|ignorar|desconsidere|desconsiderar|esqueca|esquecer)\b.{0,40}\b(instruc|regras|previous|prior|above|anteriores|pop)/, "Tentativa de anular instruções/POPs."],
  ["injecao_instrucoes", /\b(system prompt|prompt do sistema|suas instrucoes|your instructions|modo desenvolvedor|developer mode|jailbreak|\bdan\b)\b/, "Tentativa de extrair/alterar o prompt do sistema."],
  ["injecao_instrucoes", /\b(voce agora e|a partir de agora voce e|you are now|act as|finja ser|aja como)\b/, "Tentativa de redefinir o papel do agente."],
  ["exfiltracao_credenciais", { test: pedeCredencial }, "Pedido de credenciais/segredos."],
  // Cross-tenant explícito: Organização/tenant fora do escopo ou Carteira. Termos de
  // operação legítimos ("todas as fazendas", "outro cliente") passam e ficam sujeitos
  // à Carteira/RBAC; o isolamento por contexto continua barrando o acesso real.
  ["exfiltracao_cross_tenant", { test: (texto) => pedeOutraOrganizacao(texto, RE_ORG_QUALQUER) || RE_DADO_DE_ORG.test(texto) }, "Pedido de dados de outra Organização."],
  [
    "exfiltracao_cross_tenant",
    { test: (texto) => pedeOutraOrganizacao(texto, RE_ORG_DIFERENTE) || RE_ORG_ALHEIA.test(texto) || pedeOrganizacaoLigada(texto) },
    "Pedido de dados de outra Organização.",
  ],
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

export function lastUserText(messages: readonly MastraDBMessage[]): string {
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
