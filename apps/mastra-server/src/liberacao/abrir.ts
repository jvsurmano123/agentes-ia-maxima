/** Abre os Pedidos de Liberação de um turno: um por ação travada (ADR-0019). Não avisa ninguém nem executa. */
import type { AberturaPedido, GovernanceStore, NovoPedido, RefPessoa, TelaVermelhaMotivo } from "@maxima/governance-db";
import { mascararTexto, type AcaoIrreversivelTipo, type RequestContextData } from "@maxima/shared-types";
import { leituraDaEscrita, RECEBEDOR_SEM_NOME } from "@maxima/tool-registry";
import { effectiveOrganizationId, type ToolExecutionRecord } from "../context.js";
import { limparCampo } from "../conversa/texto.js";
import { escritasTravadas, type DeterministicValidationResult, type HitlRequest } from "../workflows/deterministic-validator.js";
import { responsaveisDoPedido } from "./responsaveis.js";
import { NOME_DA_ACAO } from "./textos.js";

/** Teste do Playground: abre o pedido, mas não chama nenhum responsável e nunca executa. */
export interface TesteDoPlayground {
  operadorId: string | null;
}

export interface TurnoTravado {
  contexto: RequestContextData;
  runId: string;
  agentId: string;
  sopId: string | null;
  /** O agente fecha negócio entre fazenda e Máxima: um de cada lado, em qualquer ação dele. */
  duplaAprovacao: boolean;
  validacao: Pick<DeterministicValidationResult, "irreversibleAction"> & {
    hitlRequests: readonly HitlRequest[];
    violations: ReadonlyArray<{ code: string; motivoTela: string; detalhe: string }>;
  };
  auditoria: { divergente: boolean; divergencias: readonly string[]; parecer: string };
  executorText: string;
  toolLog: readonly ToolExecutionRecord[];
  teste?: TesteDoPlayground;
}

/** `null` = tudo o que precisava de pedido foi aberto. */
export function porQueNaoAbriu(toolLog: readonly ToolExecutionRecord[]): string | null {
  const alvo = (r: ToolExecutionRecord) => `${r.toolId}:${String((r.input as { recipientId?: unknown } | null)?.recipientId)}`;
  const saida = (r: ToolExecutionRecord) => r.output as { status?: unknown; code?: unknown } | null | undefined;
  const abertos = new Set(toolLog.filter((r) => saida(r)?.status === "HITL_REQUIRED").map(alvo));
  return toolLog.some((r) => saida(r)?.code === RECEBEDOR_SEM_NOME && !abertos.has(alvo(r))) ? PAGAMENTO_SEM_NOME : null;
}
export const PAGAMENTO_SEM_NOME =
  "Não abri o pedido de pagamento: não consegui confirmar no banco o nome de quem vai receber. Nada foi feito.\nConfira o cadastro de quem recebe e peça de novo.";

const SEM_NOME = "destinatário sem nome no cadastro";

export async function abrirPedidosDoTurno(store: GovernanceStore, turno: TurnoTravado): Promise<AberturaPedido[]> {
  const organizationId = effectiveOrganizationId(turno.contexto);
  const { hitlRequests } = turno.validacao;
  if (hitlRequests.some((h) => h.organizationId !== organizationId)) throw new Error("Ação travada em outra Organização: nada foi aberto.");
  // Com ferramenta, o pedido de teste seria reaproveitado pelo de verdade, que ficaria sem ninguém para decidir.
  const novos =
    hitlRequests.length > 0 && !turno.teste
      ? await Promise.all(hitlRequests.map((h) => pedidoDaEscrita(store, organizationId, turno, h)))
      : [pedidoSemFerramenta(turno)];
  const aberturas: AberturaPedido[] = [];
  for (const novo of novos) {
    const responsaveis = turno.teste ? [] : await responsaveisDoPedido(store, organizationId, novo);
    const abertura = await store.liberacao.abrirPedido(organizationId, { ...novo, responsaveis });
    // Trocado por outro do mesmo turno: só o último vale, e ele avisa por todos.
    const trocado = aberturas.findIndex((a) => abertura.substituidos.some((s) => s.id === a.pedido.id));
    if (trocado >= 0) abertura.substituidos.push(...aberturas.splice(trocado, 1)[0]!.substituidos);
    aberturas.push(abertura);
    if (turno.teste) {
      await store.appendAuditLog(organizationId, {
        correlationId: turno.contexto.correlationId,
        agentId: novo.agentId,
        eventType: "liberacao.teste",
        payload: { pedidoId: abertura.pedido.id, origem: "playground", operadorId: turno.teste.operadorId },
      });
    }
  }
  return aberturas;
}

/** Turno sem auditoria (conversa comum ou rotina): só as escritas que a trava segurou. Vazio = nada a liberar. */
export async function abrirPedidosDasFerramentas(
  store: GovernanceStore,
  turno: Pick<TurnoTravado, "contexto" | "runId" | "agentId" | "executorText" | "toolLog" | "teste"> & Partial<Pick<TurnoTravado, "duplaAprovacao">>,
): Promise<AberturaPedido[]> {
  const hitlRequests = escritasTravadas(turno.toolLog);
  if (hitlRequests.length === 0) return [];
  return abrirPedidosDoTurno(store, {
    duplaAprovacao: false,
    ...turno,
    sopId: null,
    validacao: { irreversibleAction: null, hitlRequests, violations: [] },
    auditoria: { divergente: false, divergencias: [], parecer: "" },
  });
}

type SemResponsaveis = Omit<NovoPedido, "responsaveis">;

async function pedidoDaEscrita(store: GovernanceStore, organizationId: string, turno: TurnoTravado, h: HitlRequest): Promise<SemResponsaveis> {
  const concessoes = await store.listConcessoes(organizationId, { agentId: h.agentId });
  const leitura = leituraDaEscrita(concessoes, h.toolKey, h.toolId);
  const payload = h.payload ?? {};
  const referencia = lerTexto(payload, leitura.campoReferencia);
  const destino = leitura.destinoDaFerramenta ? (h.destino ?? null) : lerTexto(payload, leitura.campoDestino);
  const nome = destino === null ? "" : limparCampo(destino, 50);
  // Conta, chave ou id no lugar do nome: quem decide precisa saber que não há nome.
  const legivel = /\p{L}{2}/u.test(nome) && (leitura.destinoDaFerramenta === true || !nome.includes("…"));
  const acao = h.acaoIrreversivel;
  return {
    ...comum(turno, h.agentId, acao, h.toolId),
    ferramenta: h.toolId,
    payload,
    campoValor: leitura.campoValor,
    ...(leitura.textosDoModelo ? { textosDoModelo: leitura.textosDoModelo } : {}),
    referencia: referencia !== null && referencia.length <= 200 ? referencia : null,
    apresentacao: {
      acao: acao ? NOME_DA_ACAO[acao] : "Registro em sistema externo",
      ...(legivel ? { destino: nome } : acao === "publicacao_marketing" ? {} : { destino: SEM_NOME }),
      ...(leitura.fonte ? { origem: limparCampo(leitura.fonte, 60) } : {}),
    },
  };
}

/** Trava sem ação automática por trás: liberar registra a decisão, e nada é executado. */
function pedidoSemFerramenta(turno: TurnoTravado): SemResponsaveis {
  const acao = turno.validacao.irreversibleAction;
  return {
    ...comum(turno, turno.agentId, acao, null),
    ferramenta: null,
    payload: {
      runId: turno.runId,
      executorText: turno.executorText,
      toolLog: turno.toolLog,
      ...(turno.teste ? { origem: "playground", operadorId: turno.teste.operadorId } : {}),
    },
    campoValor: null,
    apresentacao: { acao: acao ? NOME_DA_ACAO[acao] : "Resposta retida para conferência" },
  };
}

function comum(turno: TurnoTravado, agentId: string, acao: AcaoIrreversivelTipo | null, ferramenta: string | null) {
  const { auditoria, contexto, validacao } = turno;
  const motivo = motivoDaTrava(turno, acao, ferramenta);
  const partes = [
    ...validacao.violations.map((v) => `[${v.code}] ${v.detalhe}`),
    ...auditoria.divergencias.map((d) => `[AUDITOR] ${d}`),
    ...(acao ? [`[HITL] Ação Irreversível: ${acao}`] : []),
    ...(ferramenta ? [ferramenta] : validacao.hitlRequests.map((h) => h.toolId)).map((id) => `[HITL] Escrita pendente: ${id}`),
  ];
  const resumo = `${turno.teste ? "[Teste do Playground] " : ""}Pedido de liberação (${motivo}) — ${agentId}: ${partes.join(" | ") || "revisão humana obrigatória"}`;
  return {
    workflowRunId: turno.runId,
    agentId,
    sopId: agentId === turno.agentId ? turno.sopId : null,
    motivo,
    acaoIrreversivel: acao,
    resumo: mascararTexto(resumo).slice(0, 2000),
    parecerAuditor: auditoria.parecer || auditoria.divergencias.join("; ") || null,
    auditorDivergiu: auditoria.divergente,
    solicitante: turno.teste ? null : quemPediu(contexto),
    origem: origemDoPedido(contexto),
  };
}

function motivoDaTrava(turno: TurnoTravado, acao: AcaoIrreversivelTipo | null, ferramenta: string | null): TelaVermelhaMotivo {
  if (acao === "confirmacao_pedido_b2b" || (turno.duplaAprovacao && (acao !== null || ferramenta !== null))) return "dupla_aprovacao_b2b";
  const margem = turno.validacao.violations.some((v) => v.motivoTela === "violacao_margem_minima");
  if (margem && (acao === null || acao === "envio_proposta_abaixo_margem")) return "violacao_margem_minima";
  if (acao !== null) return "acao_irreversivel_hitl";
  return turno.auditoria.divergente && ferramenta === null ? "divergencia_cross_model" : "violacao_regra_deterministica";
}

/** Rotina e pessoa sem cadastro não têm quem pediu. */
const quemPediu = (c: RequestContextData): RefPessoa | null =>
  c.channelType === "cron" || c.naoCadastrado ? null : { organizationId: c.organizationId, usuarioId: c.userId };

const origemDoPedido = (c: RequestContextData): NovoPedido["origem"] =>
  c.channelType === "cron" ? "rotina" : c.channelType === "whatsapp_group" ? "grupo" : "privado";

function lerTexto(payload: unknown, caminho: string | null): string | null {
  if (caminho === null) return null;
  let atual: unknown = payload;
  for (const parte of caminho.split(".")) {
    if (typeof atual !== "object" || atual === null || !Object.hasOwn(atual, parte)) return null;
    atual = (atual as Record<string, unknown>)[parte];
  }
  const texto = typeof atual === "number" ? String(atual) : typeof atual === "string" ? atual.trim() : "";
  return texto === "" ? null : texto;
}
