/** Mudança de cadastro por dois operadores (ADR-0019 §4): proposta, confirmação, aviso ao número antigo e posse do novo. */
import {
  GovernanceError,
  type GovernanceStore,
  type Impedimento,
  type MudancaCadastro,
  type NovaMudanca,
  type PedidoCaido,
  type RefPessoa,
} from "@maxima/governance-db";
import { ehChatDeGrupo, type InboundChannelMessage, type NovaMudancaEntrada } from "@maxima/shared-types";
import type { EntradaDaConversa, RespostaDaConversa } from "../conversa/contrato.js";
import { dobrar, emLinha } from "../conversa/texto.js";
import type { Porteiro } from "../porteiro/porta.js";
import { ALFABETO_DO_CODIGO } from "./codigo.js";
import type { AvisosDeLiberacao } from "./contrato.js";
import { podeDecidir } from "./gramatica.js";

export interface DepsDoCadastro {
  store: Pick<GovernanceStore, "liberacao" | "appendAuditLog" | "listAuditLogs">;
  porteiro: Pick<Porteiro, "enviar">;
  avisos: Pick<AvisosDeLiberacao, "caidos">;
}

/** O que houve com o aviso ao número antigo. `null` = a mudança não tira número de ninguém. */
export type AvisoAoNumeroAntigo = "avisado" | "incerto" | "nao_avisado" | null;

export type ConfirmacaoDoCadastro =
  | { ok: true; mudanca: MudancaCadastro; codigoDePosse: string | null; pedidosCaidos: number; avisoAoNumeroAntigo: AvisoAoNumeroAntigo }
  | { ok: false; impedimentos: Impedimento[] };

export const TEXTOS_DO_CADASTRO = {
  numero_antigo: () =>
    "O número de WhatsApp do seu cadastro na Máxima vai mudar, e este número já não libera pedidos.\nSe você não pediu essa troca, fale agora com a equipe Máxima.",
  posse_confirmada: () => "Número confirmado. Por segurança, ele passa a valer para liberações daqui a 24 horas.",
  /** Igual para código errado, vencido, de outra pessoa ou inexistente. */
  posse_recusada: () =>
    "Não consegui confirmar esse código. Confira com quem passou o código para você e digite de novo, em uma mensagem nova.",
};

const EVENTO_DO_AVISO = "cadastro.aviso_numero_antigo";

export function proporNoCadastro(deps: DepsDoCadastro, organizationId: string, entrada: NovaMudancaEntrada, operador: RefPessoa): Promise<MudancaCadastro> {
  const quem = { operador: operador.usuarioId, organizacaoDoOperador: operador.organizationId, justificativa: entrada.justificativa };
  const nova = ((): NovaMudanca => {
    switch (entrada.tipo) {
      case "telefone":
        return { ...quem, tipo: "telefone", usuarioId: entrada.usuarioId, telefoneNovo: entrada.telefoneNovo };
      case "nivel4":
        return { ...quem, tipo: "nivel4", usuarioId: entrada.usuarioId, papelId: entrada.papelId };
      case "carteira4":
        return { ...quem, tipo: "nivel4", usuarioId: entrada.usuarioId, carteiraDe: entrada.carteiraDe };
      case "configuracao": {
        const { responsaveis, limiteCentavos, prazos } = entrada;
        const configuracao = Object.fromEntries(Object.entries({ responsaveis, limiteCentavos, prazos }).filter(([, v]) => v !== undefined));
        return { ...quem, tipo: "configuracao", configuracao };
      }
    }
  })();
  return deps.store.liberacao.proporMudanca(organizationId, nova);
}

/**
 * Confirma e avisa. O aviso sai na hora, enquanto o cadastro ainda guarda o número antigo; se não sair, a
 * mudança continua confirmada e a falta do aviso fica à vista em `avisosAoNumeroAntigo`.
 */
export async function confirmarNoCadastro(
  deps: DepsDoCadastro,
  organizationId: string,
  mudancaId: string,
  operador: RefPessoa,
): Promise<ConfirmacaoDoCadastro> {
  const r = await deps.store.liberacao.confirmarMudanca(organizationId, mudancaId, operador);
  if (!r.ok) return r;
  let avisoAoNumeroAntigo: AvisoAoNumeroAntigo = null;
  if (r.telefoneAntigo && r.mudanca.usuarioId) {
    avisoAoNumeroAntigo = await avisarNumeroAntigo(deps, organizationId, mudancaId, r.mudanca.usuarioId);
    await deps.store.appendAuditLog(organizationId, {
      correlationId: `mudanca:${mudancaId}`,
      eventType: EVENTO_DO_AVISO,
      userId: operador.usuarioId,
      payload: { mudancaId, situacao: avisoAoNumeroAntigo },
    });
  }
  await avisarCaidos(deps.avisos, r.caidos);
  return { ok: true, mudanca: r.mudanca, codigoDePosse: r.codigoDePosse, pedidosCaidos: r.caidos.length, avisoAoNumeroAntigo };
}

async function avisarNumeroAntigo(deps: DepsDoCadastro, organizationId: string, mudancaId: string, usuarioId: string): Promise<"avisado" | "incerto" | "nao_avisado"> {
  try {
    const r = await deps.porteiro.enviar({
      organizationId,
      classe: "liberacao",
      destino: { tipo: "pessoa", usuarioId },
      conteudo: { texto: TEXTOS_DO_CADASTRO.numero_antigo() },
      referencia: { mudancaId },
      sensivel: true,
      nivelMinimo: 0,
      chaveIdempotencia: `cadastro:numero-antigo:${mudancaId}`,
      origem: "liberacao:cadastro",
      correlationId: `mudanca:${mudancaId}`,
    });
    if (r.tipo === "enviado" || (r.tipo === "duplicado" && r.entrega === "aceita")) return "avisado";
    return r.tipo === "incerto" ? "incerto" : "nao_avisado";
  } catch {
    // Quem confirmou precisa receber o código de posse mesmo com o canal fora.
    return "nao_avisado";
  }
}

/** Avisa por Organização. Falha de aviso não desfaz o que o cadastro já gravou. */
export async function avisarCaidos(avisos: Pick<AvisosDeLiberacao, "caidos">, caidos: PedidoCaido[]): Promise<void> {
  const organizacoes = [...new Set(caidos.map((c) => c.pedido.organizationId))];
  await Promise.allSettled(organizacoes.map((org) => avisos.caidos(org, caidos.filter((c) => c.pedido.organizationId === org))));
}

/** Situação do aviso de cada mudança que tirou um número, pelo id dela. */
export async function avisosAoNumeroAntigo(store: Pick<GovernanceStore, "listAuditLogs">, organizationId: string): Promise<Map<string, AvisoAoNumeroAntigo>> {
  const eventos = await store.listAuditLogs(organizationId, { eventType: EVENTO_DO_AVISO, limit: 500 });
  return new Map(eventos.map((e) => [String(e.payload.mudancaId), e.payload.situacao as AvisoAoNumeroAntigo]));
}

const CARA_DE_CODIGO = new RegExp(`^(?=.*\\d)(?=.*[A-Z])[${ALFABETO_DO_CODIGO}]{6}$`);

const foiDigitadaPeloDono = (m: InboundChannelMessage, agora: Date): boolean =>
  podeDecidir(
    {
      procedencia: m.procedencia ?? "desconhecida",
      temCitacao: m.quoted !== undefined || m.isReplyToBot,
      temMidia: m.media !== undefined,
      privado: true,
      horarioDoProvedor: m.horarioDoProvedor === true,
      idDoProvedor: m.idDoProvedor ?? null,
      remetenteResolvido: m.remetenteResolvido === true,
      enviadaEm: new Date(m.timestamp),
    },
    agora,
  ).ok;

/**
 * Código de posse vindo do número novo, que ainda não está em cadastro nenhum. Rode antes de recusar quem não
 * tem cadastro. `null` = não parece código de posse. A resposta é a mesma para qualquer recusa, e nada daqui
 * vai para log: nem o número, nem o código.
 */
export async function tentarPosse(deps: { store: Pick<GovernanceStore, "liberacao"> }, { msg, agora }: EntradaDaConversa): Promise<RespostaDaConversa | null> {
  const codigo = dobrar(emLinha(msg.text)).replace(/[.!]+$/, "");
  if (!CARA_DE_CODIGO.test(codigo) || msg.isGroup || ehChatDeGrupo(msg.chatId)) return null;
  const recusada: RespostaDaConversa = { textos: [TEXTOS_DO_CADASTRO.posse_recusada()], sigilosa: true };
  if (!foiDigitadaPeloDono(msg, agora)) return recusada;
  try {
    const mudanca = await deps.store.liberacao.provarPosse({ telefone: msg.senderPhone, codigo });
    return mudanca ? { textos: [TEXTOS_DO_CADASTRO.posse_confirmada()], sigilosa: true } : recusada;
  } catch (erro) {
    if (erro instanceof GovernanceError) return recusada;
    // O erro do banco traz os parâmetros da consulta: número e código não podem chegar a um log.
    throw new Error("Falha ao conferir um código de posse.");
  }
}
