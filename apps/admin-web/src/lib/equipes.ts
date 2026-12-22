/**
 * Equipes por tipo de Organização e Modelo Fazenda no Admin (ADR-0012). Lógica pura (sem DOM):
 * camada do Studio (Máxima, Modelo Fazenda ou fazenda), selos de herança, "Voltar ao Modelo",
 * frentes e segmentos por equipe, prévia de impacto e a fila de Pedidos das fazendas.
 */
import {
  frentesEditaveis,
  tipoDaEquipe,
  type AgentFront,
  type AuthMeResponse,
  type DiretoriaAgente,
  type EffectiveAgent,
  type Equipe,
  type EscopoRegistro,
  type EstadoHeranca,
  type FazendaImpactada,
  type HerancaAgente,
  type ImpactoModelo,
  type Organizacao,
  type OrganizacaoTipo,
  type PedidoAgenteStatus,
  type SecaoTreinamento,
} from "@maxima/shared-types";
import { ROTULOS_CAMPOS_AGENTE } from "./studio";
import type { OperadorSessao } from "./types";

/** Camada do Studio: a própria Organização ou, só na Máxima, o Modelo Fazenda. */
export type EscopoStudio = EscopoRegistro;

/** Equipe exibida no Studio para o tipo da Organização ativa e a camada escolhida. */
export function equipeDaCamada(tipo: OrganizacaoTipo, escopo: EscopoStudio): Equipe {
  if (tipo !== "interna") return "fazenda";
  return escopo === "modelo_fazenda" ? "modelo_fazenda" : "maxima";
}

/** Camada pedida na URL (`?escopo=modelo_fazenda`); fazendas não têm Modelo. */
export function escopoDaUrl(search: string | URLSearchParams | null | undefined, tipo: OrganizacaoTipo): EscopoStudio {
  if (tipo !== "interna" || !search) return "organizacao";
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  return params.get("escopo") === "modelo_fazenda" ? "modelo_fazenda" : "organizacao";
}

/** Query que preserva a camada em links do Studio. */
export function queryEscopo(escopo: EscopoStudio): string {
  return escopo === "modelo_fazenda" ? "?escopo=modelo_fazenda" : "";
}

export function hrefStudio(escopo: EscopoStudio): string {
  return `/hierarquia${queryEscopo(escopo)}`;
}

export function hrefAgenteNaCamada(agentId: string, escopo: EscopoStudio): string {
  return `/agentes/${encodeURIComponent(agentId)}${queryEscopo(escopo)}`;
}

export const ROTULOS_EQUIPE: Record<Equipe, string> = {
  maxima: "Agentes da Máxima",
  modelo_fazenda: "Modelo Fazenda",
  fazenda: "Equipe da fazenda",
};

/** Explica, em uma frase, o que a equipe exibida é. */
export const DESCRICOES_EQUIPE: Record<Equipe, string> = {
  maxima: "Equipe interna da Máxima: Max, Auditor, Arquiteto e as Diretorias de Operações e de Expansão.",
  modelo_fazenda:
    "Padrão da equipe de todas as fazendas: Max, Auditor, as áreas da Fazenda e a Ponte B2B. Mudanças aqui valem na hora para todas as fazendas.",
  fazenda: "Equipe desta fazenda: herda o Modelo Fazenda. Ajustes feitos aqui valem só para ela.",
};

// ---------------------------------------------------------------------------
// Selos de herança
// ---------------------------------------------------------------------------

const ROTULOS_HERANCA: Record<Equipe, Record<EstadoHeranca, string>> = {
  maxima: { padrao: "Padrão", ajustado: "Ajustado na Máxima", exclusivo: "Criado na Máxima" },
  modelo_fazenda: { padrao: "Padrão", ajustado: "Ajustado no Modelo", exclusivo: "Criado no Modelo" },
  fazenda: { padrao: "Herdado do Modelo", ajustado: "Ajustado nesta fazenda", exclusivo: "Exclusivo desta fazenda" },
};

export function rotuloHeranca(estado: EstadoHeranca, equipe: Equipe): string {
  return ROTULOS_HERANCA[equipe][estado];
}

/** Classe do selo: herdado neutro, ajustado em destaque, criado/exclusivo em verde. */
export function classeHeranca(estado: EstadoHeranca): string {
  if (estado === "ajustado") return "badge is-accent";
  if (estado === "exclusivo") return "badge is-green";
  return "badge";
}

/** "Voltar ao Modelo" na fazenda; "Voltar ao padrão" na Máxima e no Modelo (o padrão é o Git). */
export function rotuloVoltar(equipe: Equipe): string {
  return equipe === "fazenda" ? "Voltar ao Modelo" : "Voltar ao padrão";
}

/** Onde uma mudança feita no Studio fica gravada ("nesta fazenda", "no Modelo Fazenda", "na Máxima"). */
export function ondeNaCamada(equipe: Equipe): string {
  if (equipe === "fazenda") return "nesta fazenda";
  if (equipe === "modelo_fazenda") return "no Modelo Fazenda";
  return "na Máxima";
}

/** Tooltip do selo de herança de um POP. */
export function descricaoHerancaPop(estado: EstadoHeranca, equipe: Equipe, ajustadoNoModelo = false): string {
  if (equipe === "fazenda") {
    if (estado === "exclusivo") return "POP criado só para esta fazenda.";
    if (estado === "ajustado") return "Versão própria desta fazenda. As outras fazendas seguem o Modelo.";
    return ajustadoNoModelo ? "Segue a versão do Modelo Fazenda." : "Segue o Modelo Fazenda (POP do repositório).";
  }
  if (equipe === "modelo_fazenda") {
    if (estado === "exclusivo") return "POP criado no Modelo: vale para todas as fazendas.";
    if (estado === "ajustado") return "Versão do Modelo: vale para as fazendas sem versão própria.";
    return "POP do repositório (Git), sem versão do Modelo.";
  }
  if (estado === "exclusivo") return "POP criado na Máxima.";
  if (estado === "ajustado") return "Versão da Máxima sobre o POP do repositório.";
  return "POP do repositório (Git).";
}

/** Texto do aviso depois de restaurar um agente oculto, conforme o que ele volta a ser. */
export function descricaoRestauracao(heranca: HerancaAgente | undefined, equipe: Equipe): string {
  const estado = heranca?.estado ?? "padrao";
  if (estado === "ajustado") return "Volta a atender com o ajuste que tinha antes de ser ocultado.";
  if (estado === "exclusivo") return `Volta a atender ${ondeNaCamada(equipe)}.`;
  if (equipe === "fazenda") return "Volta a atender, igual ao Modelo Fazenda.";
  return "Volta a atender, igual ao padrão do repositório.";
}

export const ROTULOS_SECOES_TREINAMENTO: Record<SecaoTreinamento, string> = {
  systemInstructions: "Instruções",
  toneRules: "Tom de voz",
  antiOverflowRules: "Anti-transbordamento",
  fewShotExamples: "Exemplos",
  customParameters: "Parâmetros",
};

/** Partes ajustadas nesta camada, com rótulos legíveis (campos, seções e status). */
export function partesAjustadas(heranca: HerancaAgente | undefined): string[] {
  if (!heranca) return [];
  return [
    ...heranca.camposAjustados.map((campo) => ROTULOS_CAMPOS_AGENTE[campo] ?? campo),
    ...heranca.secoesAjustadas.map((secao) => ROTULOS_SECOES_TREINAMENTO[secao as SecaoTreinamento] ?? secao),
    ...(heranca.statusAjustado ? ["Status"] : []),
  ];
}

/** Tem algo para "Voltar ao Modelo/Padrão" nesta camada? */
export function temAjuste(heranca: HerancaAgente | undefined): boolean {
  return heranca?.estado === "ajustado" && partesAjustadas(heranca).length > 0;
}

/** Texto do selo (tooltip): de onde vem o agente e o que foi ajustado aqui. */
export function descricaoHeranca(heranca: HerancaAgente, equipe: Equipe): string {
  const partes = partesAjustadas(heranca);
  const lista = partes.length > 0 ? ` em: ${partes.join(", ")}` : "";
  if (equipe === "fazenda") {
    if (heranca.estado === "exclusivo") return "Criado só para esta fazenda. Um Nível 4 pode promovê-lo para o Modelo Fazenda.";
    if (heranca.estado === "ajustado") return `Herdado do Modelo Fazenda, com ajuste desta fazenda${lista}. O resto segue o Modelo.`;
    return "Segue o Modelo Fazenda: mudanças no Modelo valem aqui na hora.";
  }
  const onde = equipe === "modelo_fazenda" ? "no Modelo" : "na Máxima";
  if (heranca.estado === "exclusivo") {
    return equipe === "modelo_fazenda"
      ? "Criado no Modelo Fazenda: vale para todas as fazendas."
      : "Criado na Máxima pelo Studio.";
  }
  if (heranca.estado === "ajustado") return `Padrão do repositório, com ajuste ${onde}${lista}.`;
  return "Igual ao padrão versionado no repositório (Git).";
}

// ---------------------------------------------------------------------------
// Frentes e segmentos por equipe
// ---------------------------------------------------------------------------

/** Frentes que um agente de Nível 1/2 pode ter na equipe exibida. */
export function frentesDaEquipe(equipe: Equipe): Array<Exclude<AgentFront, "estrutural">> {
  return frentesEditaveis(tipoDaEquipe(equipe)) as Array<Exclude<AgentFront, "estrutural">>;
}

/** A frente vale nesta equipe? (frente fora da equipe é recusada pelo servidor). */
export function frenteNaEquipe(front: AgentFront, equipe: Equipe): boolean {
  return front === "estrutural" || frentesDaEquipe(equipe).includes(front);
}

export const ROTULO_SEGMENTO_DIRETORIA: Record<DiretoriaAgente, string> = {
  Estrutural: "Estruturais",
  "Máxima — Diretoria de Operações": "Operações",
  "Máxima — Diretoria de Expansão": "Expansão",
  Fazenda: "Fazenda",
  "Ponte B2B": "Ponte B2B",
  Outros: "Outros",
};

const ORDEM_SEGMENTOS: readonly DiretoriaAgente[] = [
  "Máxima — Diretoria de Operações",
  "Máxima — Diretoria de Expansão",
  "Fazenda",
  "Ponte B2B",
  "Outros",
];

/** Diretorias presentes no catálogo exibido, na ordem do organograma (sem os estruturais). */
export function diretoriasDoCatalogo(agentes: readonly EffectiveAgent[]): DiretoriaAgente[] {
  const presentes = new Set(agentes.map((agente) => agente.diretoria).filter((d): d is DiretoriaAgente => Boolean(d)));
  return ORDEM_SEGMENTOS.filter((diretoria) => presentes.has(diretoria));
}

// ---------------------------------------------------------------------------
// Consultoria da Máxima (atende fazendas com os dados delas)
// ---------------------------------------------------------------------------

export const DIRETOR_CONSULTORIA = "dir-consultoria";

/** Especialistas da Consultoria da Máxima: rodam no grafo da Máxima com os dados da fazenda. */
export function agentesDaConsultoria(agentesDaMaxima: readonly EffectiveAgent[]): EffectiveAgent[] {
  return agentesDaMaxima.filter((agente) => agente.parentDirectorId === DIRETOR_CONSULTORIA);
}

// ---------------------------------------------------------------------------
// Prévia de impacto (mudança no Modelo Fazenda)
// ---------------------------------------------------------------------------

/** O que uma fazenda com ajuste próprio deixa de receber. */
export function partesDaFazenda(fazenda: FazendaImpactada): string {
  if (fazenda.oculto) return "ocultou este agente (não recebe nada)";
  if (fazenda.pop) return "tem versão própria deste POP";
  const partes = [
    ...fazenda.campos.map((campo) => ROTULOS_CAMPOS_AGENTE[campo] ?? campo),
    ...fazenda.secoes.map((secao) => ROTULOS_SECOES_TREINAMENTO[secao as SecaoTreinamento] ?? secao),
    ...(fazenda.status ? ["Status"] : []),
  ];
  return partes.length > 0 ? `ajuste próprio em: ${partes.join(", ")}` : "ajuste próprio";
}

/** Frase-resumo da prévia: quantas fazendas recebem na hora e quantas têm ajuste próprio. */
export function resumoImpacto(impacto: ImpactoModelo): string {
  const total = impacto.totalFazendas;
  if (total === 0) return "Nenhuma fazenda cadastrada ainda: a mudança vale para as próximas.";
  const proprio = impacto.comAjusteProprio.length;
  const recebem = impacto.recebem.length;
  const deTotal = total === 1 ? "da 1 fazenda" : `das ${total} fazendas`;
  if (proprio === 0) return total === 1 ? "Vale na hora para a única fazenda." : `Vale na hora para as ${total} fazendas.`;
  return `Vale na hora para ${recebem} ${deTotal}; ${proprio === 1 ? "1 tem" : `${proprio} têm`} ajuste próprio nestas partes.`;
}

// ---------------------------------------------------------------------------
// Pedidos das fazendas
// ---------------------------------------------------------------------------

export const ROTULOS_STATUS_PEDIDO: Record<PedidoAgenteStatus, string> = {
  novo: "Novo",
  em_analise: "Em análise",
  atendido: "Atendido",
  recusado: "Recusado",
};

export function classeStatusPedido(status: PedidoAgenteStatus): string {
  if (status === "novo") return "badge is-accent";
  if (status === "em_analise") return "badge is-amber";
  if (status === "atendido") return "badge is-green";
  return "badge";
}

/** Protocolo curto mostrado a quem pediu (o mesmo que o Max informa no WhatsApp). */
export function protocoloPedido(id: string): string {
  return id.slice(0, 8).toUpperCase();
}

/** Pedido ainda na fila (não concluído). */
export function pedidoAberto(status: PedidoAgenteStatus): boolean {
  return status === "novo" || status === "em_analise";
}

/** Link do Studio para criar o agente a partir de um pedido (no Modelo ou exclusivo da fazenda). */
export function hrefCriarAgenteDoPedido(destino: "modelo" | "fazenda", demanda: string, pedidoId: string): string {
  const params = new URLSearchParams({ novo: "arquiteto", demanda, pedido: pedidoId });
  if (destino === "modelo") params.set("escopo", "modelo_fazenda");
  return `/hierarquia?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Acesso ao Admin (só equipe Máxima) e Organizações visíveis ao operador
// ---------------------------------------------------------------------------

/** Liberado, ou restrito: login de fazenda ou conta ainda sem vínculo com a equipe Máxima. */
export type AcessoAdmin =
  | { tipo: "liberado" }
  | { tipo: "restrito"; motivo: "fazenda" | "sem_vinculo"; email: string | null; nome: string | null };

/**
 * O Admin é só da equipe Máxima. Sem login (dev) ou com falha ao ler o perfil, a tela não bloqueia:
 * o servidor recusa as chamadas de quem não é da equipe.
 */
export function acessoDoOperador(operador: OperadorSessao | null): AcessoAdmin {
  if (!operador || operador.authDesabilitada || !operador.perfil) return { tipo: "liberado" };
  if (operador.perfil.acessoAdmin) return { tipo: "liberado" };
  return {
    tipo: "restrito",
    motivo: operador.perfil.usuario ? "fazenda" : "sem_vinculo",
    email: operador.email,
    nome: operador.nome,
  };
}

/** Nível 4 da Máxima: muda chaves, modo de envio e cadastro sensível. Sem perfil (dev), sim. O servidor confere de novo. */
export function ehNivel4Interno(perfil: AuthMeResponse | null | undefined): boolean {
  if (!perfil) return true;
  return perfil.organizacoes.some((org) => org.tipo === "interna" && org.via === "propria" && org.nivelPermissao === 4);
}

/**
 * Organizações do seletor: a Máxima e as fazendas da Carteira do operador. Nível 4 da Máxima vê
 * todas (inclusive inativas, para reativar em Governança). Sem perfil (dev), a lista inteira.
 */
export function organizacoesDoOperador(todas: readonly Organizacao[], perfil: AuthMeResponse | null | undefined): Organizacao[] {
  if (!perfil || !perfil.acessoAdmin) return [...todas];
  if (ehNivel4Interno(perfil)) return [...todas];
  const visiveis = new Set(perfil.organizacoes.map((org) => org.id));
  return todas.filter((org) => visiveis.has(org.id));
}
