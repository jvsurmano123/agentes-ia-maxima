/**
 * Execução do que foi liberado (ADR-0019 §7): reserva única no banco, conferência e um só disparo, com o
 * conteúdo gravado no pedido. `falhou` = comprovadamente não aconteceu. Na dúvida, `incerto`. Nada repete.
 */
import type { AgenteDinamicoRecord, ConfirmacaoNoBanco, GovernanceStore, Pedido, RefPessoa, ResultadoExecucao, SkillDinamicaRecord } from "@maxima/governance-db";
import type { EscopoRegistro, NivelPermissao, RequestContextData } from "@maxima/shared-types";
import { hashPayload, type HitlApproval, type HitlApprovalVerifier, type ToolSet } from "@maxima/tool-registry";
import type { DesfechoDaExecucao, ExecutorDeLiberacao } from "./contrato.js";

/** `incerto` com este resultado: a solicitação foi criada e o titular ainda confirma no banco. */
export const RESULTADO_AGUARDA_BANCO = "aguardando_banco";
export const FERRAMENTA_ATIVAR_AGENTE = "ativar_agente";
export const NIVEL_PARA_ATIVAR_AGENTE = 4;

/** Abaixo dos 300 s da função; a reserva vence depois, já com folga para gravar o resultado. */
const LIMITE_MS = 120_000;
const FOLGA_DA_RESERVA_MS = 60_000;

export interface DepsDoExecutor {
  store: GovernanceStore;
  now: () => Date;
  /** Ferramentas do agente relidas agora: concessão, agente, nível e segredo do momento. `{}` = agente não existe mais. */
  ferramentas: (args: { agentId: string; contexto: RequestContextData; aprovacao: HitlApproval }) => Promise<ToolSet>;
  aoAtivarAgente?: (organizationId: string) => void;
  limiteMs?: number;
}

export function criarExecutorDeLiberacao(deps: DepsDoExecutor): ExecutorDeLiberacao {
  const { store, now, limiteMs = LIMITE_MS } = deps;

  async function executar(organizationId: string, pedidoId: string): Promise<DesfechoDaExecucao | null> {
    const leaseAte = new Date(now().getTime() + limiteMs + FOLGA_DA_RESERVA_MS);
    const reserva = await store.liberacao.reservarExecucao(organizationId, pedidoId, leaseAte);
    if (!reserva) return null;
    if (reserva.tipo === "encerrada") return { pedido: reserva.pedido, execucao: reserva.execucao };
    await store.liberacao.finalizarExecucao(organizationId, pedidoId, await rodar(reserva.pedido));
    // Relido: se a reserva venceu no meio, vale o `incerto` que o relógio gravou.
    const atual = await store.liberacao.obterPedido(organizationId, pedidoId);
    return atual?.execucao ? { pedido: atual.pedido, execucao: atual.execucao } : null;
  }

  async function rodar(pedido: Pedido): Promise<ResultadoExecucao> {
    if (hashPayload(pedido.payload) !== pedido.payloadHash) return falhou("o conteúdo mudou depois do pedido");
    if (pedido.fase === "auditor") return falhou("faltou a liberação do responsável pela ação");
    return pedido.motivo === "aprovacao_agente_sandbox" ? ativarAgente(deps, pedido) : chamarFerramenta(pedido);
  }

  async function chamarFerramenta(pedido: Pedido): Promise<ResultadoExecucao> {
    let comecou = false;
    let encerrada = false;
    const confere = verificadorDeReserva(store, now);
    const aprovacao: HitlApproval = {
      ...aprovacaoDoPedido(pedido),
      confirmarReserva: async () => {
        if (!(await confere(aprovacao)) || encerrada) return false;
        comecou = true;
        return true;
      },
    };
    const chamada = (async (): Promise<ResultadoExecucao> => {
      const contextos = await contextosDeQuemPediu(store, pedido);
      if (contextos.length === 0) return falhou("quem pediu não tem mais acesso a esta Organização");
      for (const contexto of contextos) {
        const ferramenta = (await deps.ferramentas({ agentId: pedido.agentId, contexto, aprovacao }))[pedido.ferramenta!];
        if (!ferramenta?.execute) continue;
        const saida: unknown = await ferramenta.execute(structuredClone(pedido.payload) as never, {} as never);
        return comecou ? lerSaida(saida) : falhou("a ferramenta não aceitou o conteúdo liberado");
      }
      return falhou("a ferramenta não está mais liberada para esta ação");
    })();
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const limite = new Promise<ResultadoExecucao>((resolve) => {
      relogio = setTimeout(() => {
        encerrada = true;
        resolve(comecou ? incerto("o sistema não respondeu a tempo") : falhou("a ferramenta não ficou disponível a tempo"));
      }, limiteMs);
    });
    try {
      return await Promise.race([chamada, limite]);
    } catch {
      // O erro pode trazer dado do sistema externo: não vai para log nem para a pessoa.
      return comecou ? incerto("a conexão com o sistema caiu") : falhou("não foi possível preparar a ferramenta");
    } finally {
      encerrada = true;
      clearTimeout(relogio);
    }
  }

  return {
    executar: (organizationId, pedidoId) =>
      executar(organizationId, pedidoId).catch(() => {
        // Sem reserva, o relógio tenta de novo; com reserva, ela vence e vira `incerto`.
        console.error(`[maxima] execução do pedido ${pedidoId} interrompida por falha interna`);
        return null;
      }),
  };
}

/**
 * Aprovação só vale com a execução deste pedido em curso no banco. Usada pelo `ToolRegistry` em toda
 * escrita: aprovação montada por outro caminho, repetida ou de antes de um reinício não passa.
 */
export function verificadorDeReserva(store: GovernanceStore, now: () => Date): HitlApprovalVerifier {
  return async (a) => {
    const atual = await store.liberacao.obterPedido(a.organizationId, a.token);
    return (
      atual?.pedido.status === "aprovada" &&
      atual.pedido.ferramenta === a.toolId &&
      atual.pedido.payloadHash === a.payloadHash &&
      atual.execucao?.situacao === "executando" &&
      now() < atual.execucao.leaseAte
    );
  };
}

const falhou = (resultado: string): ResultadoExecucao => ({ situacao: "falhou", resultado });
const incerto = (resultado: string): ResultadoExecucao => ({ situacao: "incerto", resultado });

function aprovacaoDoPedido(pedido: Pedido): HitlApproval {
  const ultima = pedido.aprovacoes.filter((a) => a.decisao === "aprovada").at(-1);
  return {
    token: pedido.id,
    organizationId: pedido.organizationId,
    toolId: pedido.ferramenta!,
    payloadHash: pedido.payloadHash,
    approvedByUserId: ultima?.userId ?? "",
    approvedAt: ultima?.decididoEm ?? "",
  };
}

/** Nível de quem pediu, relido agora. Sem quem pediu (rotina), vale o de quem liberou. Vazio = perdeu o acesso. */
async function contextosDeQuemPediu(store: GovernanceStore, pedido: Pedido): Promise<RequestContextData[]> {
  const { organizationId, solicitante } = pedido;
  const org = await store.getOrganizacao(organizationId);
  const quem: RefPessoa | undefined =
    solicitante ?? pedido.aprovacoes.map((a) => ({ organizationId: a.organizationId, usuarioId: a.userId })).at(-1);
  if (!org?.ativa || !quem) return [];
  const nivel = solicitante
    ? await store.resolverNivelEfetivo({ organizationId: quem.organizationId, userId: quem.usuarioId }, organizationId)
    : pedido.aprovacoes.reduce<NivelPermissao>((max, a) => (a.nivelPermissaoEfetivo > max ? a.nivelPermissaoEfetivo : max), 0);
  if (nivel === null) return [];
  const contexto: RequestContextData = {
    correlationId: `liberacao:${pedido.id}`,
    organizationId,
    organizationSlug: org.slug,
    organizationTipo: org.tipo,
    targetOrganizationId: null,
    userId: quem.usuarioId,
    userName: "Pedido liberado",
    channelType: pedido.origem === "rotina" ? "cron" : pedido.origem === "grupo" ? "whatsapp_group" : "whatsapp_dm",
    groupId: null,
    unitId: null,
    papeis: [],
    maxNivelPermissao: nivel,
    unitScopes: [],
    costCenterScopes: [],
    carteira: [],
    activeAgentId: pedido.agentId,
  };
  // A Consultoria da Máxima atende a fazenda com um agente do catálogo da própria Máxima (ADR-0012).
  return quem.organizationId === organizationId ? [contexto] : [contexto, { ...contexto, agentOrganizationId: quem.organizationId }];
}

// ---------------------------------------------------------------------------
// O que a resposta da ferramenta prova
// ---------------------------------------------------------------------------
/** Recusas do adaptador antes de qualquer envio. */
const NADA_FOI_ENVIADO: ReadonlySet<string> = new Set([
  "ESCRITA_NAO_CONCEDIDA",
  "PARAMETRO_AUSENTE",
  "PARAMETRO_INVALIDO",
  "URL_FORA_DO_ESCOPO",
  "VALOR_ACIMA_DO_LIMITE",
  "SEGREDO_AUSENTE",
  "SEGREDO_INVALIDO",
  "AUTH_INVALIDA",
  "CONFIG_INVALIDA",
]);
/** 408: o servidor desistiu de esperar, mas pode ter recebido. */
const recusaClara = (status: unknown): status is number => typeof status === "number" && status >= 400 && status < 500 && status !== 408;

type Json = Record<string, unknown>;
const ehObjeto = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A chamada já saiu: só vira `falhou` com prova de que nada aconteceu, e `concluido` com resposta de sucesso. */
export function lerSaida(saida: unknown): ResultadoExecucao {
  if (!ehObjeto(saida)) return incerto("o sistema não confirmou");
  if (saida.status === "ERRO_FERRAMENTA") {
    if (recusaClara(saida.httpStatus)) return falhou(`o sistema recusou o pedido (código ${saida.httpStatus})`);
    if (NADA_FOI_ENVIADO.has(String(saida.code))) return falhou("a ferramenta recusou antes de enviar");
    return incerto(saida.code === "TIMEOUT" ? "o sistema não respondeu a tempo" : "a conexão com o sistema caiu");
  }
  if (saida.status === "AGUARDANDO_CONFIRMACAO_NO_BANCO") {
    const confirmacao = lerConfirmacao(saida);
    return { ...incerto(RESULTADO_AGUARDA_BANCO), ...(confirmacao ? { confirmacao } : {}) };
  }
  const partes = [saida, saida.dados, saida.structuredContent].filter(ehObjeto);
  const situacoes = partes.flatMap((p) => [p.status, p.situacao]).filter((s) => s !== undefined && s !== null && s !== "").map(lerSituacao);
  if (situacoes.includes("recusa") && !situacoes.includes("sucesso")) return falhou("o sistema recusou o pedido");
  if (partes.some(dizQueFalhou)) return incerto("o sistema respondeu com erro");
  if (saida.httpStatus === 202) return incerto("o sistema recebeu, mas ainda não confirmou");
  if (situacoes.some((s) => s !== "sucesso")) return incerto("o sistema recebeu, mas não disse que concluiu");
  const protocolo = partes.map(lerProtocolo).find((p) => p !== null);
  return { situacao: "concluido", ...(protocolo ? { resultado: protocolo } : {}) };
}

/** Só palavras sem outra leitura. `erro` e `falhou` podem vir depois de um envio: ficam como desconhecidas. */
const SUCESSO = /^(?:ok|success|succeeded|successful|sucesso|done|completed?|paid|settled|approved|confirmed|authorized|executed|(?:concluid|confirmad|executad|efetuad|efetivad|realizad|finalizad|aprovad|autorizad|registrad|gravad|salv|pag|liquidad|emitid)[oa])$/;
const RECUSA = /^(?:refused|rejected|denied|declined|cancell?ed|not_authorized|unauthorized|(?:nao_autorizad|recusad|rejeitad|negad|denegad|cancelad)[oa])$/;
function lerSituacao(valor: unknown): "sucesso" | "recusa" | "desconhecida" {
  if (typeof valor === "number") return valor >= 200 && valor < 300 && valor !== 202 ? "sucesso" : recusaClara(valor) ? "recusa" : "desconhecida";
  if (valor === true) return "sucesso";
  if (typeof valor !== "string") return "desconhecida";
  const nome = valor.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (/^\d{3}$/.test(nome)) return lerSituacao(Number(nome));
  return SUCESSO.test(nome) ? "sucesso" : RECUSA.test(nome) ? "recusa" : "desconhecida";
}

function lerConfirmacao({ paymentRequestId: id, paymentUrl: url }: Json): ConfirmacaoNoBanco | null {
  if (typeof id !== "string" || id === "" || id.length > 200) return null;
  const seguro = typeof url === "string" && url.length <= 2000 && URL.canParse(url) && new URL(url).protocol === "https:";
  return { solicitacao: id, endereco: seguro ? url : null };
}

const dizQueFalhou = (r: Json): boolean =>
  r.isError === true || Boolean(r.error) || Boolean(r.erro) || [r.success, r.sucesso, r.ok].includes(false);

function lerProtocolo(r: Json): string | null {
  const bruto = [r.protocolo, r.comprovante, r.numero, r.id].find((v) => typeof v === "string" || typeof v === "number");
  const texto = bruto === undefined ? "" : String(bruto).trim();
  // Endereço nunca chega à pessoa (item 30 do brief).
  return texto === "" || texto.length > 60 || /:\/\/|www\./i.test(texto) ? null : texto;
}

// ---------------------------------------------------------------------------
// Ativação de agente
// ---------------------------------------------------------------------------
export interface ConteudoDaAtivacao {
  agentId: string;
  escopo: EscopoRegistro;
  skillDinamicaId: string | null;
  /** Impressão do que foi proposto: editado depois do pedido, não ativa. */
  impressao: string;
}

export const impressaoDaProposta = (agente: AgenteDinamicoRecord, skill: SkillDinamicaRecord | null): string =>
  hashPayload(
    JSON.parse(
      JSON.stringify({
        definicao: { ...agente.definition, status: null },
        pop: skill && { id: skill.id, frontmatter: skill.frontmatter, instructions: skill.instructions, references: skill.referencesJson },
      }),
    ),
  );

export async function lerProposta(store: GovernanceStore, organizationId: string, alvo: Omit<ConteudoDaAtivacao, "impressao">) {
  const agente = await store.getAgente(organizationId, alvo.agentId, { escopo: alvo.escopo });
  const skills = alvo.skillDinamicaId
    ? await store.listSkillsDinamicas(organizationId, { agentId: alvo.agentId, escopo: alvo.escopo })
    : [];
  const skill = skills.find((s) => s.id === alvo.skillDinamicaId) ?? null;
  return agente && (skill || !alvo.skillDinamicaId) ? { agente, skill, impressao: impressaoDaProposta(agente, skill) } : null;
}

async function ativarAgente({ store, aoAtivarAgente }: DepsDoExecutor, pedido: Pedido): Promise<ResultadoExecucao> {
  const { organizationId } = pedido;
  const alvo = pedido.payload as ConteudoDaAtivacao;
  const aprovacao = pedido.aprovacoes.find((a) => a.decisao === "aprovada" && a.nivelPermissaoEfetivo >= NIVEL_PARA_ATIVAR_AGENTE);
  if (!aprovacao) return falhou("a ativação exige liberação de Nível 4");
  const aprovador = { userId: aprovacao.userId, organizationId: aprovacao.organizationId };
  try {
    const proposta = await lerProposta(store, organizationId, alvo);
    if (proposta?.impressao !== alvo.impressao) return falhou("o agente mudou depois do pedido");
    // O POP primeiro: sem ele, o agente continua em teste. O store confere de novo o Nível 4 de quem liberou.
    if (alvo.skillDinamicaId) await store.definirStatusSkillDinamica(organizationId, alvo.skillDinamicaId, "ativo", aprovador);
    await store.definirStatusAgenteDinamico(organizationId, alvo.agentId, "ativo", aprovador, { escopo: alvo.escopo });
    return { situacao: "concluido" };
  } catch {
    // Efeito só no nosso banco: dá para conferir em vez de supor.
    const agente = await store.getAgente(organizationId, alvo.agentId, { escopo: alvo.escopo }).catch(() => undefined);
    if (agente === undefined) return incerto("não foi possível confirmar a ativação");
    return agente?.status === "ativo" ? { situacao: "concluido" } : falhou("a ativação foi recusada");
  } finally {
    aoAtivarAgente?.(organizationId);
  }
}
