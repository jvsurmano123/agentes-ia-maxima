/** O que a pessoa administradora precisa saber de uma concessão: chamadas recusadas e `config` que não carrega. */
import { GovernanceError, type GovernanceStore } from "@maxima/governance-db";
import { camposDaLiberacaoQueFaltam, motivoDoConfigInvalido, type RecusaDaConcessao } from "@maxima/tool-registry";

export const EVENTO_RECUSA = "concessao.chamada_recusada";
const JANELA_MS = 24 * 60 * 60_000;
/** Teto da consulta: acima disso, o aviso diz "500 ou mais". */
const LIMITE = 500;

/** Um evento por chamada recusada, com o código e sem o que foi pedido. */
export const registrarRecusa =
  (store: GovernanceStore) =>
  async ({ organizationId, concessaoId, toolId, code }: RecusaDaConcessao): Promise<void> => {
    await store.appendAuditLog(organizationId, {
      correlationId: `concessao:${concessaoId}`,
      eventType: EVENTO_RECUSA,
      payload: { concessaoId, toolId, code },
    });
  };

const MOTIVOS: Readonly<Record<RecusaDaConcessao["code"], string>> = {
  ESCOPO_NAO_RESOLVIDO: "campo sem declaração em camposDoModelo ou sem valor em escopoServidor",
  ESCOPO_DO_SERVIDOR: "a chamada tentou escolher a fazenda ou a Organização",
  CREDENCIAL_NAO_RESTRITA: "consulta livre sem credencialRestrita",
  CAMPO_NAO_DECLARADO: "campo que a integração não tem",
  TEXTO_LONGO_DEMAIS: "texto acima do limite",
};

export interface AvisoDeConcessao {
  concessaoId: string;
  /** Recusas nas últimas 24 h. `parcial`: há mais do que as contadas. */
  recusadas: number;
  parcial: boolean;
  /** Do mais frequente ao menos frequente. */
  motivos: string[];
  configInvalida: string | null;
  /** Escritas que abrem pedido de liberação incompleto, com os campos de `config.liberacao` que faltam. */
  liberacaoIncompleta: string[];
}

export async function avisosDasConcessoes(store: GovernanceStore, organizationId: string, agora: Date): Promise<AvisoDeConcessao[]> {
  const eventos = await store.listAuditLogs(organizationId, { eventType: EVENTO_RECUSA, limit: LIMITE });
  const recentes = eventos.filter((e) => Date.parse(e.criadoEm) > agora.getTime() - JANELA_MS);
  const parcial = recentes.length === LIMITE;
  return (await store.listConcessoes(organizationId))
    .map((concessao) => {
      const porCodigo = new Map<string, number>();
      for (const { payload } of recentes) {
        if (payload.concessaoId === concessao.id) porCodigo.set(String(payload.code), (porCodigo.get(String(payload.code)) ?? 0) + 1);
      }
      const codigos = [...porCodigo].sort((a, b) => b[1] - a[1]);
      return {
        concessaoId: concessao.id,
        recusadas: codigos.reduce((total, [, n]) => total + n, 0),
        parcial,
        motivos: codigos.map(([code]) => MOTIVOS[code as RecusaDaConcessao["code"]] ?? code),
        configInvalida: motivoDoConfigInvalido(concessao),
        liberacaoIncompleta: camposDaLiberacaoQueFaltam(concessao),
      };
    })
    .filter((aviso) => aviso.recusadas > 0 || aviso.configInvalida !== null || aviso.liberacaoIncompleta.length > 0);
}

/** Antes de gravar: `config` que não carregaria responde 400 com o motivo. */
export function exigirConfigValido(concessao: Parameters<typeof motivoDoConfigInvalido>[0]): void {
  const motivo = motivoDoConfigInvalido(concessao);
  if (motivo) throw new GovernanceError("ENTRADA_INVALIDA", `Configuração da concessão inválida; nada foi gravado. ${motivo}`);
}
