/**
 * Autorização por Nível de Permissão no Admin (ADR-0023, SAA-99).
 *
 * Regra única: lê o operador resolvido pelo SAA-95a no contexto (`operadorResolvido`) e
 * aplica `DynamicAgentManager.nivelDoOperador`, a mesma regra do Studio: própria Organização
 * interna, Carteira ou Nível 4 interno. Sem `organizationId`, avalia o nível interno (rotas de
 * plataforma). Em desenvolvimento sem login (`dev`), é isento como as demais regras do Admin.
 * Toda decisão com operador resolvido é auditada; `NIVEL_INSUFICIENTE` responde 403 e Organização
 * inexistente responde 404.
 *
 * `requireNivel` é o middleware das rotas; `exigirNivel` é a mesma regra para quando a Organização
 * só é conhecida depois de validar o corpo.
 */
import { randomUUID } from "node:crypto";
import { GovernanceError, isUuid, nivelMaximoDosPapeis, type EscopoNivel, type GovernanceStore } from "@maxima/governance-db";
import { mascararTexto, type NivelPermissao } from "@maxima/shared-types";
import type { Context, MiddlewareHandler } from "hono";
import type { DynamicAgentManager, OperadorStudio } from "../agents/dynamic-manager.js";

type OperadorEquipe = Extract<OperadorStudio, { tipo: "equipe" }>;

export interface RequireNivelDeps {
  store: Pick<GovernanceStore, "appendAuditLog" | "getOrganizacao" | "resolverNivelEfetivo" | "listPapeisDoUsuario">;
  manager: Pick<DynamicAgentManager, "nivelDoOperador" | "resolverOperador">;
}

export interface RequireNivelOptions {
  /** Organização cujo nível efetivo vale; omitido = nível interno (rotas de plataforma). */
  readonly organizationId?: string | ((c: Context) => string);
  /** Nível exigido quando `organizationId` é a própria Organização interna; omitido = o mesmo `nivel`. */
  readonly nivelNaInterna?: NivelPermissao;
  /**
   * `operador` (padrão) = `nivelDoOperador`; `efetivo` = `resolverNivelEfetivo` do store, em que o
   * Nível 4 interno sem Carteira não vale na Organização cliente (`E4` do ADR-0023); `atendimento` =
   * `operador`, mas na Máxima vale também o Papel recortado por Unidade: a conversa não tem Unidade, e
   * quem já atende não pode perder o atendimento por causa do recorte.
   */
  readonly regra?: "operador" | "efetivo" | "atendimento";
  /** Leitura que a tela repete sozinha: audita só a recusa, para a trilha não virar ruído. */
  readonly soNegativas?: boolean;
  /** Alvo de Unidade/Centro de Custo (ADR-0023); omitido = plataforma/Organização inteira (só Papéis irrestritos). */
  readonly escopo?: EscopoNivel | ((c: Context) => EscopoNivel | undefined);
  /** Nome da ação para a auditoria e a mensagem de 403 (padrão: método + rota). */
  readonly acao?: string | ((c: Context) => string);
  /** Campos extras da auditoria da decisão (ex.: origem e `correlationId` do turno do Playground). */
  readonly detalhes?: Readonly<Record<string, string>>;
}

export interface DecisaoNivel {
  readonly organizationId: string;
  readonly nivelExigido: NivelPermissao;
  readonly nivelEfetivo: number;
  readonly permitido: boolean;
  readonly acao: string;
  /** Campos extras do payload (rota, alvo, motivo). */
  readonly extras?: Readonly<Record<string, string>>;
}

/**
 * Caminho pedido, como vai para a auditoria: o id de conversa ou de grupo, que traz telefone, sai mascarado.
 * Os ids internos (UUID) ficam. Cada trecho é decodificado antes, senão `%40` esconderia o contato da máscara.
 */
export function rotaParaAuditoria(c: Context): string {
  return c.req.path.split("/").map((trecho) => {
    let texto = trecho;
    try {
      for (let i = 0; i < 3 && texto.includes("%"); i += 1) texto = decodeURIComponent(texto);
    } catch {
      return "***";
    }
    return mascararTexto(texto).slice(0, 200);
  }).join("/");
}

const escopoDaDecisao = (operador: OperadorEquipe, organizationId: string): "interno" | "organizacao" =>
  organizationId === operador.ref.organizationId ? "interno" : "organizacao";

/** Grava `admin.autorizacao_nivel` na Organização do escopo. Falha da auditoria impede a ação. */
export async function auditarDecisaoNivel(
  store: Pick<GovernanceStore, "appendAuditLog">,
  operador: OperadorEquipe,
  decisao: DecisaoNivel,
): Promise<void> {
  await store.appendAuditLog(decisao.organizationId, {
    correlationId: `admin:autorizacao-nivel:${randomUUID()}`,
    userId: operador.ref.userId,
    eventType: "admin.autorizacao_nivel",
    payload: {
      operadorId: operador.ref.userId,
      operador: operador.nome,
      decisao: decisao.permitido ? "permitido" : "negado",
      nivelExigido: decisao.nivelExigido,
      nivelEfetivo: decisao.nivelEfetivo,
      escopo: escopoDaDecisao(operador, decisao.organizationId),
      organizationId: decisao.organizationId,
      acao: decisao.acao,
      ...decisao.extras,
    },
  });
}

/** Organização pelo id do caminho ou do corpo; id malformado vale como inexistente. */
async function organizacaoExiste(store: RequireNivelDeps["store"], organizationId: string): Promise<boolean> {
  if (!isUuid(organizationId)) return false;
  return (await store.getOrganizacao(organizationId)) !== null;
}

/** `atendimento`: como `nivelDoOperador`, mas na Máxima vale também o Papel recortado por Unidade. */
async function nivelDeAtendimento(
  operador: OperadorEquipe,
  organizationId: string,
  deps: RequireNivelDeps,
  escopo?: EscopoNivel,
): Promise<number> {
  const internaId = operador.ref.organizationId;
  return organizationId === internaId
    ? nivelMaximoDosPapeis(await deps.store.listPapeisDoUsuario(internaId, operador.ref.userId))
    : deps.manager.nivelDoOperador(operador, organizationId, escopo);
}

/** Autoriza (e audita) ou lança: 403 abaixo do nível, 404 se a Organização não existe. */
export async function exigirNivel(c: Context, nivel: NivelPermissao, deps: RequireNivelDeps, opts: RequireNivelOptions = {}): Promise<void> {
  const operador = c.get("operadorResolvido") ?? (await deps.manager.resolverOperador(null));
  if (operador.tipo === "dev") return;
  const internaId = operador.ref.organizationId;
  const organizationId = typeof opts.organizationId === "function" ? opts.organizationId(c) : (opts.organizationId ?? internaId);
  const nivelExigido = organizationId === internaId ? (opts.nivelNaInterna ?? nivel) : nivel;
  const acao = (typeof opts.acao === "function" ? opts.acao(c) : opts.acao) ?? `${c.req.method} ${rotaParaAuditoria(c)}`;
  const rota = { metodo: c.req.method, rota: rotaParaAuditoria(c), ...opts.detalhes };
  if (organizationId !== internaId && !(await organizacaoExiste(deps.store, organizationId))) {
    // Sem Organização não há onde gravar: a decisão fica na trilha da interna.
    await auditarDecisaoNivel(deps.store, operador, {
      organizationId: internaId,
      nivelExigido,
      nivelEfetivo: 0,
      permitido: false,
      acao,
      extras: { ...rota, motivo: "organizacao_inexistente" },
    });
    throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
  }
  const escopoAlvo = typeof opts.escopo === "function" ? opts.escopo(c) : opts.escopo;
  const nivelEfetivo =
    opts.regra === "efetivo"
      ? ((await deps.store.resolverNivelEfetivo(operador.ref, organizationId, escopoAlvo)) ?? 0)
      : opts.regra === "atendimento"
        ? await nivelDeAtendimento(operador, organizationId, deps, escopoAlvo)
        : await deps.manager.nivelDoOperador(operador, organizationId, escopoAlvo);
  const permitido = nivelEfetivo >= nivelExigido;
  if (permitido && opts.soNegativas) return;
  await auditarDecisaoNivel(deps.store, operador, {
    organizationId,
    nivelExigido,
    nivelEfetivo,
    permitido,
    acao,
    extras: {
      ...rota,
      ...(escopoAlvo?.unidadeId !== undefined ? { unidadeId: escopoAlvo.unidadeId } : {}),
      ...(escopoAlvo?.centroCustoId !== undefined ? { centroCustoId: escopoAlvo.centroCustoId } : {}),
    },
  });
  if (!permitido) {
    const exigencia = organizationId === internaId ? `o Nível ${nivelExigido} da Máxima` : `Nível de Permissão ${nivelExigido}`;
    throw new GovernanceError("NIVEL_INSUFICIENTE", `${acao} exige ${exigencia} (o operador tem Nível ${nivelEfetivo}).`);
  }
}

export function requireNivel(nivel: NivelPermissao, deps: RequireNivelDeps, opts: RequireNivelOptions = {}): MiddlewareHandler {
  return async (c, next) => {
    await exigirNivel(c, nivel, deps, opts);
    await next();
  };
}

/** Nível de quem lê telefone ou conversa de pessoas (o mesmo de quem atende). */
const NIVEL_LEITURA: NivelPermissao = 2;

/**
 * Quais Organizações entram, para este operador, numa leitura que junta várias (mesma regra de
 * `requireLeitura`). Serve para filtrar a resposta, não para recusar: não audita.
 */
export async function leituraPermitida(c: Context, deps: RequireNivelDeps): Promise<(organizationId: string) => Promise<boolean>> {
  const operador = c.get("operadorResolvido") ?? (await deps.manager.resolverOperador(null));
  if (operador.tipo === "dev") return async () => true;
  return async (organizationId) => (await nivelDeAtendimento(operador, organizationId, deps)) >= NIVEL_LEITURA;
}

/** Quem cuida do Número da Máxima: Nível 4 interno, ou o desenvolvimento sem login. */
export async function cuidaDoNumero(c: Context, deps: Pick<RequireNivelDeps, "manager">): Promise<boolean> {
  const operador = c.get("operadorResolvido") ?? (await deps.manager.resolverOperador(null));
  return operador.tipo === "dev" || operador.nivelInterno >= 4;
}

/**
 * Leitura com telefone ou conversa de pessoas: Nível 2 na Organização da rota, também na Máxima, o mesmo
 * de quem atende (ADR-0023, item 5). A tela repete a consulta, então só a recusa é auditada.
 */
export function requireLeitura(deps: RequireNivelDeps, acao: string): MiddlewareHandler {
  return requireNivel(NIVEL_LEITURA, deps, { acao, regra: "atendimento", soNegativas: true, organizationId: (c) => c.req.param("orgId")! });
}
