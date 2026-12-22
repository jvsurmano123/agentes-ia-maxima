/**
 * Regras puras da edição/exclusão de Organizações (migration 0004).
 *
 * - A Organização `interna` (Máxima) é protegida: não pode ser apagada nem desativada
 *   (o servidor responde 422 `ORGANIZACAO_INTERNA_PROTEGIDA`; a UI bloqueia antes).
 * - `parametrosMetodologia` substitui o objeto inteiro no `PUT`: o formulário estruturado
 *   cobre as chaves tipadas e um bloco JSON preserva as chaves extras existentes.
 */
import { PARAMETROS_METODOLOGIA_MAX_BYTES, type Organizacao, type UpdateOrganizacaoRequest } from "@maxima/shared-types";
import type { ContagemRemocaoOrganizacao, NovaOrganizacaoInput } from "./types";

export const MOTIVO_INTERNA_NAO_APAGA = "A Organização interna é protegida e não pode ser apagada.";
export const MOTIVO_INTERNA_NAO_DESATIVA =
  "A Organização interna é protegida e não pode ser desativada: ela opera a Diretoria e as Carteiras.";

export function podeApagarOrganizacao(org: Pick<Organizacao, "tipo">): boolean {
  return org.tipo !== "interna";
}

export function podeDesativarOrganizacao(org: Pick<Organizacao, "tipo">): boolean {
  return org.tipo !== "interna";
}

/**
 * Pedido de criação de Organização. Toda Organização nova é cliente: a Máxima é a única
 * `interna` (ADR-0012) e o servidor responde 422 `ORGANIZACAO_INTERNA_UNICA` a uma segunda.
 */
export function novaOrganizacaoCliente(nome: string, slug: string): NovaOrganizacaoInput {
  return { nome, slug, tipo: "cliente" };
}

// ---------------------------------------------------------------------------
// Parâmetros de Metodologia
// ---------------------------------------------------------------------------

/** Chaves numéricas tipadas no `ParametrosMetodologiaSchema`, com limites e unidade. */
export const PARAMETROS_NUMERICOS = [
  { chave: "margemMinimaPct", rotulo: "Margem mínima", unidade: "%", min: 0, max: 100 },
  { chave: "toleranciaBalancaKg", rotulo: "Tolerância da balança", unidade: "kg", min: 0, max: 100_000 },
  { chave: "metaConsumoPctPv", rotulo: "Meta de consumo", unidade: "% PV", min: 0, max: 100 },
] as const;

export type ChaveParametroNumerico = (typeof PARAMETROS_NUMERICOS)[number]["chave"];

export const CHAVES_PARAMETROS_TIPADOS: readonly string[] = [
  ...PARAMETROS_NUMERICOS.map((item) => item.chave),
  "horarioBriefing",
];

/** Mudam só na seção "Envio e liberação"; o servidor as mantém quando o resto é salvo. */
export const CHAVES_DE_ENVIO_E_LIBERACAO: readonly string[] = ["envio", "liberacao"];

export function parametrosEditaveis(parametros: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(parametros ?? {}).filter(([chave]) => !CHAVES_DE_ENVIO_E_LIBERACAO.includes(chave)));
}

export const REGEX_HORARIO_BRIEFING = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Mesmo limite do `ParametrosMetodologiaSchema` (a Ficha da Organização vive aqui: metas, organograma, fontes). */
const LIMITE_PARAMETROS_BYTES = PARAMETROS_METODOLOGIA_MAX_BYTES;
const LIMITE_PARAMETROS_KB = Math.round(LIMITE_PARAMETROS_BYTES / 1024);

/** Estado textual do editor (inputs controlados guardam strings). */
export interface FormParametros {
  margemMinimaPct: string;
  toleranciaBalancaKg: string;
  metaConsumoPctPv: string;
  horarioBriefing: string;
  /** Objeto JSON com as chaves extras (vazio = nenhuma). */
  extrasJson: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textoDoValor(valor: unknown): string {
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor).replace(".", ",");
  if (typeof valor === "string") return valor;
  return "";
}

/** Separa os parâmetros atuais em campos estruturados + JSON das chaves extras. */
export function formParametrosDe(parametros: Record<string, unknown> | null | undefined): FormParametros {
  const atual = parametrosEditaveis(isRecord(parametros) ? parametros : {});
  const extras: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(atual)) {
    if (!CHAVES_PARAMETROS_TIPADOS.includes(chave)) extras[chave] = valor;
  }
  return {
    margemMinimaPct: textoDoValor(atual.margemMinimaPct),
    toleranciaBalancaKg: textoDoValor(atual.toleranciaBalancaKg),
    metaConsumoPctPv: textoDoValor(atual.metaConsumoPctPv),
    horarioBriefing: typeof atual.horarioBriefing === "string" ? atual.horarioBriefing : "",
    extrasJson: Object.keys(extras).length > 0 ? JSON.stringify(extras, null, 2) : "",
  };
}

/** Aceita vírgula decimal ("12,5"). Vazio → `null` (parâmetro removido). */
export function lerNumero(texto: string): number | null | "invalido" {
  const limpo = texto.trim().replace(/\s+/g, "");
  if (limpo === "") return null;
  const normalizado = limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo;
  if (!/^-?\d+(\.\d+)?$/.test(normalizado)) return "invalido";
  const valor = Number(normalizado);
  return Number.isFinite(valor) ? valor : "invalido";
}

export type ResultadoParametros =
  | { ok: true; parametros: Record<string, unknown> }
  | { ok: false; erros: string[] };

/**
 * Monta o objeto `parametrosMetodologia` completo a partir do formulário, validando com as
 * mesmas regras do `ParametrosMetodologiaSchema` (faixas, HH:MM, JSON de objeto, ≤ 64 KB).
 */
export function montarParametrosMetodologia(form: FormParametros): ResultadoParametros {
  const erros: string[] = [];
  const parametros: Record<string, unknown> = {};

  const textoExtras = form.extrasJson.trim();
  if (textoExtras) {
    let extras: unknown;
    try {
      extras = JSON.parse(textoExtras);
    } catch {
      extras = undefined;
      erros.push("Parâmetros adicionais: JSON inválido. Use um objeto, ex.: { \"fusoHorario\": \"America/Cuiaba\" }.");
    }
    if (extras !== undefined) {
      if (!isRecord(extras)) {
        erros.push("Parâmetros adicionais: informe um objeto JSON ({ … }), não uma lista ou valor solto.");
      } else {
        const repetidas = Object.keys(extras).filter((chave) => CHAVES_PARAMETROS_TIPADOS.includes(chave));
        if (repetidas.length > 0) {
          erros.push(
            `Parâmetros adicionais: ${repetidas.join(", ")} ${repetidas.length === 1 ? "tem campo próprio" : "têm campos próprios"} acima — remova do JSON.`,
          );
        }
        const reservadas = Object.keys(extras).filter((chave) => CHAVES_DE_ENVIO_E_LIBERACAO.includes(chave));
        if (reservadas.length > 0) {
          erros.push(`Parâmetros adicionais: ${reservadas.join(" e ")} só muda em "Envio e liberação". Remova do JSON.`);
        }
        Object.assign(parametros, extras);
      }
    }
  }

  for (const item of PARAMETROS_NUMERICOS) {
    const valor = lerNumero(form[item.chave]);
    if (valor === null) continue;
    if (valor === "invalido") {
      erros.push(`${item.rotulo}: informe um número (use vírgula ou ponto para decimais).`);
      continue;
    }
    if (valor < item.min || valor > item.max) {
      erros.push(`${item.rotulo}: use um valor entre ${item.min} e ${item.max.toLocaleString("pt-BR")} ${item.unidade}.`);
      continue;
    }
    parametros[item.chave] = valor;
  }

  const horario = form.horarioBriefing.trim();
  if (horario) {
    if (REGEX_HORARIO_BRIEFING.test(horario)) parametros.horarioBriefing = horario;
    else erros.push("Horário do briefing: use o formato HH:MM (24h), ex.: 06:30.");
  }

  if (erros.length === 0 && JSON.stringify(parametros).length > LIMITE_PARAMETROS_BYTES) {
    erros.push(`Os Parâmetros de Metodologia excedem ${LIMITE_PARAMETROS_KB} KB. Reduza os parâmetros adicionais.`);
  }
  return erros.length > 0 ? { ok: false, erros } : { ok: true, parametros };
}

/** Serialização estável (chaves ordenadas) para comparar objetos JSON. */
export function jsonEstavel(valor: unknown): string {
  if (Array.isArray(valor)) return `[${valor.map(jsonEstavel).join(",")}]`;
  if (isRecord(valor)) {
    return `{${Object.keys(valor)
      .sort()
      .filter((chave) => valor[chave] !== undefined)
      .map((chave) => `${JSON.stringify(chave)}:${jsonEstavel(valor[chave])}`)
      .join(",")}}`;
  }
  return JSON.stringify(valor) ?? "null";
}

export interface FormOrganizacaoEdicao {
  nome: string;
  ativa: boolean;
  parametros: FormParametros;
}

export type ResultadoPatchOrganizacao =
  | { ok: true; patch: UpdateOrganizacaoRequest }
  | { ok: true; patch: null }
  | { ok: false; erros: string[] };

/**
 * Compara o formulário com a Organização atual e devolve só o que mudou
 * (`patch: null` = nada a salvar). Nunca envia `ativa: false` para a `interna`.
 */
export function montarPatchOrganizacao(org: Organizacao, form: FormOrganizacaoEdicao): ResultadoPatchOrganizacao {
  const erros: string[] = [];
  const nome = form.nome.trim();
  if (nome.length < 2 || nome.length > 160) erros.push("Nome: use de 2 a 160 caracteres.");
  if (!form.ativa && !podeDesativarOrganizacao(org)) erros.push(MOTIVO_INTERNA_NAO_DESATIVA);
  const parametros = montarParametrosMetodologia(form.parametros);
  if (!parametros.ok) erros.push(...parametros.erros);
  if (erros.length > 0 || !parametros.ok) return { ok: false, erros };

  const patch: UpdateOrganizacaoRequest = {};
  if (nome !== org.nome) patch.nome = nome;
  if (form.ativa !== org.ativa) patch.ativa = form.ativa;
  if (jsonEstavel(parametros.parametros) !== jsonEstavel(parametrosEditaveis(org.parametrosMetodologia))) {
    patch.parametrosMetodologia = parametros.parametros;
  }
  return { ok: true, patch: Object.keys(patch).length > 0 ? patch : null };
}

const ROTULOS_REMOCAO: Record<keyof ContagemRemocaoOrganizacao, [string, string]> = {
  unidades: ["Unidade", "Unidades"],
  papeis: ["Papel", "Papéis"],
  concessoes: ["Concessão", "Concessões"],
  provedoresLlm: ["Conexão de IA", "Conexões de IA"],
  agendamentos: ["Rotina", "Rotinas"],
  agentesDinamicos: ["agente dinâmico", "agentes dinâmicos"],
  skillsDinamicas: ["POP dinâmico", "POPs dinâmicos"],
};

/** "3 Unidades, 1 Papel e 2 Rotinas removidos" — ou `null` quando nada saiu em cascata. */
export function resumoRemocaoOrganizacao(removidos: ContagemRemocaoOrganizacao): string | null {
  const partes = (Object.keys(ROTULOS_REMOCAO) as Array<keyof ContagemRemocaoOrganizacao>)
    .filter((chave) => removidos[chave] > 0)
    .map((chave) => {
      const [singular, plural] = ROTULOS_REMOCAO[chave];
      return `${removidos[chave]} ${removidos[chave] === 1 ? singular : plural}`;
    });
  if (partes.length === 0) return null;
  const lista = partes.length === 1 ? partes[0]! : `${partes.slice(0, -1).join(", ")} e ${partes[partes.length - 1]}`;
  return `Removidos em cascata: ${lista}.`;
}
