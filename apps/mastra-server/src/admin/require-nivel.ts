/**
 * Autorização por Nível de Permissão no Admin (ADR-0023, SAA-99).
 *
 * Regra única: lê o operador resolvido pelo SAA-95a no contexto (`operadorResolvido`) e
 * aplica `DynamicAgentManager.nivelDoOperador`, a mesma regra do Studio: própria Organização
 * interna, Carteira ou Nível 4 interno. Sem `organizationId`, avalia o nível interno (rotas de
 * plataforma). Em desenvolvimento sem login (`dev`), é isento como as demais regras do Admin.
 * Toda decisão com operador resolvido é auditada; `NIVEL_INSUFICIENTE` responde 403.
 */
import { randomUUID } from "node:crypto";
import { GovernanceError, type EscopoNivel, type GovernanceStore } from "@maxima/governance-db";
import type { NivelPermissao } from "@maxima/shared-types";
import type { Context, MiddlewareHandler } from "hono";
import type { DynamicAgentManager } from "../agents/dynamic-manager.js";

export interface RequireNivelDeps {
  store: Pick<GovernanceStore, "appendAuditLog">;
  manager: Pick<DynamicAgentManager, "nivelDoOperador" | "resolverOperador">;
}

export interface RequireNivelOptions {
  /** Organização cujo nível efetivo vale; omitido = nível interno (rotas de plataforma). */
  readonly organizationId?: string | ((c: Context) => string);
  /** Alvo de Unidade/Centro de Custo (ADR-0023); omitido = plataforma/Organização inteira (só Papéis irrestritos). */
  readonly escopo?: EscopoNivel | ((c: Context) => EscopoNivel | undefined);
  /** Nome da ação para a auditoria e a mensagem de 403 (padrão: método + rota). */
  readonly acao?: string;
}

export function requireNivel(nivel: NivelPermissao, deps: RequireNivelDeps, opts: RequireNivelOptions = {}): MiddlewareHandler {
  return async (c, next) => {
    const operador = c.get("operadorResolvido") ?? (await deps.manager.resolverOperador(null));
    if (operador.tipo === "dev") {
      await next();
      return;
    }
    const organizationId =
      typeof opts.organizationId === "function" ? opts.organizationId(c) : (opts.organizationId ?? operador.ref.organizationId);
    const escopoAlvo = typeof opts.escopo === "function" ? opts.escopo(c) : opts.escopo;
    const nivelEfetivo = await deps.manager.nivelDoOperador(operador, organizationId, escopoAlvo);
    const permitido = nivelEfetivo >= nivel;
    const acao = opts.acao ?? `${c.req.method} ${c.req.path}`;
    const escopo = organizationId === operador.ref.organizationId ? "interno" : "organizacao";
    await deps.store.appendAuditLog(organizationId, {
      correlationId: `admin:autorizacao-nivel:${randomUUID()}`,
      userId: operador.ref.userId,
      eventType: "admin.autorizacao_nivel",
      payload: {
        operadorId: operador.ref.userId,
        operador: operador.nome,
        decisao: permitido ? "permitido" : "negado",
        nivelExigido: nivel,
        nivelEfetivo,
        escopo,
        organizationId,
        ...(escopoAlvo?.unidadeId !== undefined ? { unidadeId: escopoAlvo.unidadeId } : {}),
        ...(escopoAlvo?.centroCustoId !== undefined ? { centroCustoId: escopoAlvo.centroCustoId } : {}),
        metodo: c.req.method,
        rota: c.req.path,
        acao,
      },
    });
    if (!permitido) {
      throw new GovernanceError(
        "NIVEL_INSUFICIENTE",
        `${acao} exige Nível de Permissão ${nivel}${escopo === "interno" ? " interno" : ""} (o operador tem Nível ${nivelEfetivo}).`,
      );
    }
    await next();
  };
}
