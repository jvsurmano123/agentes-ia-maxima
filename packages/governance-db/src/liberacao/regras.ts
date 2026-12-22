/** Regras puras do Pedido de Liberação (ADR-0019), iguais para a memória e o Postgres. */
import { createHash, randomInt } from "node:crypto";
import type { AcaoIrreversivelTipo } from "@maxima/shared-types";
import { GovernanceError, assertTexto, assertUuid, gerarVariantesTelefoneBr, normalizarTelefone } from "../rules.js";
import {
  CONFIG_PADRAO,
  type ConfigLiberacao,
  ConfigLiberacaoSchema,
  type ConfirmacaoNoBanco,
  type Impedimento,
  type MotivoRecusa,
  type NovoPedido,
  PAPEIS_DE_RESPONSAVEL,
  type PapelDeResponsavel,
  type Pedido,
  type PessoaRelida,
  type RefPessoa,
  type Responsavel,
  type Valor,
} from "./tipos.js";

const MINUTO = 60_000;
export const ESPERA_MS = 10 * MINUTO;
export const REENVIO_MS = 10 * MINUTO;
export const JANELA_TENTATIVAS_MS = 60 * MINUTO;
export const TENTATIVAS_ATE_ALERTA = 5;
export const QUARENTENA_MS = 24 * 60 * MINUTO;
export const POSSE_MS = 24 * 60 * MINUTO;
export const REUSO_CODIGO_MS = 30 * 24 * 60 * MINUTO;
/** Aviso de fim (expirou, resultado) que não saiu em 24 h não sai mais. */
export const AVISO_TARDIO_MS = 24 * 60 * MINUTO;
export const LIMITE_MOTIVO = 160;

export const somar = (d: Date, ms: number): Date => new Date(d.getTime() + ms);
export const mesmaPessoa = (a: RefPessoa, b: RefPessoa): boolean =>
  a.usuarioId === b.usuarioId && a.organizationId === b.organizationId;

// ---- Código ----------------------------------------------------------------
const ALFABETO = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const sortear = (n: number): string => Array.from({ length: n }, () => ALFABETO[randomInt(ALFABETO.length)]).join("");
/** Só letras, só números, ação (`A234`) ou pedido ao gestor (`P234`): a leitura da conversa não os toma por código. */
const CONFUNDE = /^(?:\D+|\d+|[AP]\d+)$/;
/** Código do pedido: 4 caracteres. */
export function gerarCodigo(): string {
  for (;;) {
    const codigo = sortear(4);
    if (!CONFUNDE.test(codigo)) return codigo;
  }
}
/** Código de posse: 6 caracteres, com letra e número, para não ser confundido com o de um pedido nem com uma palavra. */
export function gerarCodigoDePosse(): string {
  for (;;) {
    const codigo = sortear(6);
    if (/\d/.test(codigo) && /\D/.test(codigo)) return codigo;
  }
}
export const normalizarCodigo = (codigo: string): string => codigo.trim().toUpperCase();

// ---- Conteúdo --------------------------------------------------------------
/** JSON com chaves ordenadas: mesmo cálculo de `hashPayload` do `@maxima/tool-registry`. */
function canonico(valor: unknown): string {
  if (valor === null || typeof valor !== "object") return JSON.stringify(valor) ?? "null";
  if (Array.isArray(valor)) return `[${valor.map(canonico).join(",")}]`;
  const chaves = Object.entries(valor)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${chaves.map(([k, v]) => `${JSON.stringify(k)}:${canonico(v)}`).join(",")}}`;
}

export const hashDoConteudo = (payload: unknown): string => createHash("sha256").update(canonico(payload)).digest("hex");
export const conteudoConfere = (p: Pick<Pedido, "payload" | "payloadHash">): boolean =>
  hashDoConteudo(p.payload) === p.payloadHash;

/** Impressão que distingue um pedido de outro: sem os textos livres do modelo. */
export function identidadeDoConteudo(payload: unknown, textos: readonly string[] = []): string {
  if (textos.length === 0 || payload === null || typeof payload !== "object" || Array.isArray(payload)) return hashDoConteudo(payload);
  return hashDoConteudo(Object.fromEntries(Object.entries(payload).filter(([campo]) => !textos.includes(campo))));
}

// `execucao.resultado` é uma coluna só: a confirmação no banco vai na segunda linha.
export const juntarResultado = (texto: string, confirmacao: ConfirmacaoNoBanco): string => `${texto}\n${JSON.stringify(confirmacao)}`;
/** O texto do resultado, que pode ir à pessoa, e a confirmação, que não pode. */
export function lerResultado(resultado: string | null): { texto: string | null; confirmacao: ConfirmacaoNoBanco | null } {
  const [, texto, json] = /^([^\n]*)\n(\{"solicitacao":.*\})$/.exec(resultado ?? "") ?? [];
  return json ? { texto: texto!, confirmacao: JSON.parse(json) as ConfirmacaoNoBanco } : { texto: resultado, confirmacao: null };
}

/** O que o banco devolveria: sem `undefined`, datas em texto. A impressão é tirada disto. */
export const comoJson = (payload: unknown): unknown => JSON.parse(JSON.stringify(payload ?? null));

// ---- Valor -----------------------------------------------------------------
/**
 * Valor em reais do payload, em centavos inteiros e sem ponto flutuante. Só aceita número com até 2 casas:
 * ausente, texto, zero, negativo ou fração de centavo é `ilegivel`, que pede 2 pessoas.
 */
export function lerValorCentavos(payload: unknown, campo: string | null): Valor {
  const ilegivel: Valor = { situacao: "ilegivel", centavos: null };
  if (!campo) return ilegivel;
  let atual: unknown = payload;
  for (const parte of campo.split(".")) {
    if (atual === null || typeof atual !== "object" || !Object.hasOwn(atual, parte)) return ilegivel;
    atual = (atual as Record<string, unknown>)[parte];
  }
  if (typeof atual !== "number" || atual === 0) return ilegivel;
  const partes = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(atual));
  if (!partes) return ilegivel;
  const centavos = Number(partes[1]) * 100 + Number((partes[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(centavos) ? { situacao: "legivel", centavos } : ilegivel;
}

/** Ações que por natureza não têm valor. Qualquer outra sem valor legível conta como acima do limite. */
const ACOES_SEM_VALOR: ReadonlySet<AcaoIrreversivelTipo> = new Set(["publicacao_marketing", "ativacao_agente_sandbox"]);

export function valorDoPedido(novo: Pick<NovoPedido, "ferramenta" | "payload" | "campoValor" | "acaoIrreversivel">): Valor {
  const acao = novo.acaoIrreversivel ?? null;
  const semAcao = acao === null && novo.ferramenta === null;
  if (semAcao || (acao !== null && ACOES_SEM_VALOR.has(acao))) return { situacao: "nao_se_aplica", centavos: null };
  return lerValorCentavos(novo.payload, novo.campoValor);
}

export function liberacoesExigidas(valor: Valor, b2b: boolean, limiteCentavos: number): 1 | 2 {
  if (b2b) return 2;
  if (valor.situacao === "nao_se_aplica") return 1;
  return valor.centavos !== null && valor.centavos <= limiteCentavos ? 1 : 2;
}

export const ehB2b = (p: Pick<Pedido, "motivo" | "acaoIrreversivel">): boolean =>
  p.motivo === "dupla_aprovacao_b2b" || p.acaoIrreversivel === "confirmacao_pedido_b2b";

/** Discordância do auditor num pedido que age, com ação irreversível ou ferramenta: liberada pela Máxima, ainda falta o cliente. */
export const faltaOCliente = (p: Pick<Pedido, "fase" | "acaoIrreversivel" | "ferramenta">): boolean =>
  p.fase === "auditor" && (p.acaoIrreversivel !== null || p.ferramenta !== null);

// ---- Quem decide -------------------------------------------------------------
/** Uma forma por número: celular do Brasil sempre com o 9º dígito. */
export function telefoneCanonico(telefone: string): string {
  return gerarVariantesTelefoneBr(normalizarTelefone(telefone)).reduce((a, b) => (b.length > a.length ? b : a));
}

function mesmoTelefone(a: string, b: string): boolean {
  try {
    return telefoneCanonico(a) === telefoneCanonico(b);
  } catch {
    return false;
  }
}

/** Situação do cadastro para decidir por mensagem; o nível e a responsabilidade dependem do pedido. */
export function recusaDoCadastro(pessoa: PessoaRelida, agora: Date): MotivoRecusa | null {
  if (!pessoa.ativa || pessoa.nivel === null) return "pessoa_inativa";
  if (!pessoa.telefoneVerificado || !mesmoTelefone(pessoa.telefoneVerificado, pessoa.telefone)) return "telefone_nao_verificado";
  if (!pessoa.elegivelEm || agora < pessoa.elegivelEm) return "em_quarentena";
  return null;
}

export const responsaveisDaFase = (p: Pedido): Responsavel[] => p.responsaveis.filter((r) => r.fase === p.fase);

/** `null` = pode decidir este pedido agora. `telefone`: de onde veio a mensagem; `null` = só revalidar quem já aprovou. */
export function motivoDaRecusa(p: Pedido, pessoa: PessoaRelida | undefined, telefone: string | null, agora: Date): MotivoRecusa | null {
  if (!pessoa) return "pessoa_inativa";
  const vagas = responsaveisDaFase(p).filter((r) => mesmaPessoa(r, pessoa) && (!r.superior || agora >= p.subidaEm));
  if (vagas.length === 0 || (p.fase === "auditor" && !pessoa.interna)) return "nao_responsavel";
  const cadastro = recusaDoCadastro(pessoa, agora);
  if (cadastro) return cadastro;
  if (telefone !== null && !mesmoTelefone(telefone, pessoa.telefone)) return "telefone_diferente";
  return vagas.some((r) => pessoa.nivel! >= r.nivelMinimo) ? null : "nivel_insuficiente";
}

/** Operador da Máxima com Nível 4 nesta Organização (decisão com a chave desligada). */
export const podeDecidirPeloAdmin = (pessoa: PessoaRelida | undefined): boolean =>
  pessoa !== undefined && pessoa.ativa && pessoa.interna && pessoa.nivel === 4;

/** Operador da Máxima com Nível 4 na própria Organização (cadastro e regras). */
export const ehOperadorPleno = (pessoa: PessoaRelida | undefined): boolean =>
  pessoa !== undefined && pessoa.ativa && pessoa.interna && pessoa.nivelProprio === 4;

/** Conta pessoas diferentes; no B2B, uma de cada lado. */
export function liberacaoCompleta(p: Pedido): boolean {
  const aprovadas = p.aprovacoes.filter((a) => a.decisao === "aprovada");
  if (ehB2b(p) && p.fase === "cliente") {
    return [true, false].every((daFazenda) => aprovadas.some((a) => (a.organizationId === p.organizationId) === daFazenda));
  }
  return new Set(aprovadas.map((a) => a.userId)).size >= p.liberacoesExigidas;
}

/** A liberação desta pessoa não acrescenta nada: já liberou ou, no B2B, o lado dela já liberou. */
export function jaContou(p: Pedido, pessoa: RefPessoa): boolean {
  const b2b = ehB2b(p) && p.fase === "cliente";
  return p.aprovacoes.some(
    (a) => a.userId === pessoa.usuarioId || (b2b && (a.organizationId === p.organizationId) === (pessoa.organizationId === p.organizationId)),
  );
}

// ---- Configuração --------------------------------------------------------------
/** Chave ausente ou inválida = desligada, com os padrões do dono. */
export function lerConfig(ficha: Record<string, unknown> | undefined): ConfigLiberacao {
  const lida = ConfigLiberacaoSchema.safeParse(ficha?.liberacao);
  return lida.success ? lida.data : structuredClone(CONFIG_PADRAO);
}

export const NIVEL_MINIMO_DO_PAPEL: Record<PapelDeResponsavel, 2 | 3 | 4> = {
  dono: 4,
  segunda_pessoa: 3,
  gerente: 2,
  equipe_maxima: 2,
  gestor_maxima: 2,
};
const PAPEIS_DA_MAXIMA: ReadonlySet<PapelDeResponsavel> = new Set(["equipe_maxima", "gestor_maxima"]);

export function impedimentos(
  organizationId: string,
  config: Pick<ConfigLiberacao, "responsaveis">,
  pessoa: (r: RefPessoa) => PessoaRelida | undefined,
  agora: Date,
): Impedimento[] {
  const lista: Impedimento[] = [];
  for (const papel of PAPEIS_DE_RESPONSAVEL) {
    const indicadas = config.responsaveis[papel] ?? [];
    if (indicadas.length === 0 && (papel === "dono" || papel === "equipe_maxima")) lista.push({ motivo: "sem_responsavel", papel });
    for (const ref of indicadas) {
      const p = pessoa(ref);
      const doLado = PAPEIS_DA_MAXIMA.has(papel) ? p?.interna : ref.organizationId === organizationId;
      if (!p || !doLado || recusaDoCadastro(p, agora) || p.nivel! < NIVEL_MINIMO_DO_PAPEL[papel]) {
        lista.push({ motivo: "pessoa_nao_apta", papel, pessoa: ref });
      }
    }
  }
  return lista;
}

// ---- Textos ----------------------------------------------------------------------
/** Motivo repassado a quem pediu: uma linha, sem endereço nem formatação, até 160 caracteres. */
export function limparMotivo(texto: string): string {
  return texto
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/[*_~`]/g, "")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim()
    .slice(0, LIMITE_MOTIVO);
}

// ---- Entrada -----------------------------------------------------------------------
export function validarResponsaveis(responsaveis: readonly Responsavel[]): void {
  for (const r of responsaveis) {
    assertUuid(r.organizationId, "responsavel.organizationId");
    assertUuid(r.usuarioId, "responsavel.usuarioId");
    if (![2, 3, 4].includes(r.nivelMinimo) || !["auditor", "cliente"].includes(r.fase)) {
      throw new GovernanceError("ENTRADA_INVALIDA", "Responsável exige fase e nível mínimo entre 2 e 4.");
    }
  }
}

export function validarNovoPedido(n: NovoPedido): void {
  assertTexto(n.workflowRunId, "workflowRunId");
  assertTexto(n.agentId, "agentId", 2);
  assertTexto(n.resumo, "resumo", 5);
  if (n.ferramenta !== null) assertTexto(n.ferramenta, "ferramenta");
  if (n.payload != null && (typeof n.payload !== "object" || Array.isArray(n.payload))) {
    throw new GovernanceError("ENTRADA_INVALIDA", "O conteúdo da ação deve ser um objeto.");
  }
  if (n.referencia != null) assertTexto(n.referencia, "referencia");
  if (n.motivo === "acao_irreversivel_hitl" && !n.acaoIrreversivel) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Pedido de ação irreversível exige acaoIrreversivel.");
  }
  if (n.solicitante) {
    assertUuid(n.solicitante.organizationId, "solicitante.organizationId");
    assertUuid(n.solicitante.usuarioId, "solicitante.usuarioId");
  }
  validarResponsaveis(n.responsaveis);
  for (const v of Object.values(n.apresentacao)) {
    if (typeof v !== "string" || v.length > 500) {
      throw new GovernanceError("ENTRADA_INVALIDA", "Cada campo da apresentação é um texto de até 500 caracteres.");
    }
  }
}
