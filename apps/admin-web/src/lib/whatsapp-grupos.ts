/**
 * Número da Máxima e Grupos de Área (ADR-0015) no Admin.
 *
 * - Normalizadores tolerantes das respostas (mesmo princípio de `normalizadores-admin.ts`):
 *   preenchem padrões seguros e descartam registros sem os campos essenciais.
 * - Regras puras das telas: situação e filtros da tabela, permissões do operador, links entre
 *   telas (detalhe do grupo, Conversas, cadastro de pessoa) e o pedido do kit sugerido.
 */
import {
  NIVEL_NAO_CADASTRADO_MAXIMO,
  NOME_GRUPO_WHATSAPP_MAX,
  PERFIL_NUMERO_MAXIMA,
  SESSAO_NUMERO_MAXIMA,
  type AreaGrupo,
  type AtualizarMembrosResultado,
  type CriarKitRequest,
  type GrupoAguardando,
  type GrupoAreaConfigRequest,
  type GrupoAreaDetalhe,
  type GrupoAreaResumo,
  type GrupoDaPessoa,
  type GruposWhatsappVisaoGeral,
  type KitGrupoSugerido,
  type KitItem,
  type KitStatus,
  type KitWhatsapp,
  type MembroSugerido,
  type NumeroMaxima,
  type OrganizacaoTipo,
  type ParticipanteGrupo,
  type PermissoesWhatsapp,
  type RemoverDosGruposResultado,
  type SituacaoParticipante,
  type SugestaoKit,
} from "@maxima/shared-types";
import { isRecord, mapearLista } from "./normalizadores-admin";

// ---------------------------------------------------------------------------
// Leitura tolerante de campos
// ---------------------------------------------------------------------------
function texto(valor: unknown): string | undefined {
  return typeof valor === "string" && valor.trim().length > 0 ? valor : undefined;
}

function textoOuNull(valor: unknown): string | null {
  return texto(valor) ?? null;
}

function booleano(valor: unknown, padrao: boolean): boolean {
  return typeof valor === "boolean" ? valor : padrao;
}

function contagem(valor: unknown): number {
  return typeof valor === "number" && Number.isFinite(valor) ? Math.max(0, Math.round(valor)) : 0;
}

function textos(valor: unknown): string[] {
  return Array.isArray(valor) ? valor.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
}

function umDe<T extends string>(valor: unknown, opcoes: readonly T[], padrao: T): T {
  return typeof valor === "string" && (opcoes as readonly string[]).includes(valor) ? (valor as T) : padrao;
}

function lista<T>(valor: unknown, normalizar: (item: unknown) => T | null): T[] {
  return Array.isArray(valor) ? mapearLista(valor, normalizar) : [];
}

/** Nível de quem não tem cadastro: inteiro entre 0 e 2 (padrão 0 · Leitura). */
export function nivelNaoCadastrado(valor: unknown): number {
  if (typeof valor !== "number" || !Number.isFinite(valor)) return 0;
  return Math.min(NIVEL_NAO_CADASTRADO_MAXIMO, Math.max(0, Math.round(valor)));
}

// ---------------------------------------------------------------------------
// Normalizadores
// ---------------------------------------------------------------------------
const STATUS_NUMERO = ["STOPPED", "STARTING", "SCAN_QR_CODE", "WORKING", "FAILED", "UNKNOWN"] as const;

export function normalizarNumeroMaxima(raw: unknown): NumeroMaxima | null {
  if (!isRecord(raw)) return null;
  const status = umDe(raw.status, STATUS_NUMERO, "UNKNOWN");
  const driver = raw.driver === "evolution" || raw.driver === "waha" || raw.driver === "in-memory" ? raw.driver : null;
  return {
    configurado: booleano(raw.configurado, false),
    organizationId: textoOuNull(raw.organizationId),
    sessionName: texto(raw.sessionName) ?? SESSAO_NUMERO_MAXIMA,
    status,
    conectado: booleano(raw.conectado, status === "WORKING"),
    phoneNumber: textoOuNull(raw.phoneNumber),
    pushName: textoOuNull(raw.pushName),
    lid: textoOuNull(raw.lid),
    lastError: textoOuNull(raw.lastError),
    ultimoEventoEm: textoOuNull(raw.ultimoEventoEm),
    driver,
    perfilNome: texto(raw.perfilNome) ?? PERFIL_NUMERO_MAXIMA,
  };
}

export function normalizarGrupoArea(raw: unknown): GrupoAreaResumo | null {
  if (!isRecord(raw)) return null;
  const id = texto(raw.id) ?? texto(raw.grupoId);
  const organizationId = texto(raw.organizationId);
  const wahaGroupId = texto(raw.wahaGroupId);
  if (!id || !organizationId || !wahaGroupId) return null;
  const areas = textos(raw.areas);
  const nomesInformados = textos(raw.areasNomes);
  const todasAreas = booleano(raw.todasAreas, false);
  return {
    id,
    organizationId,
    organizationNome: texto(raw.organizationNome) ?? "",
    organizationTipo: raw.organizationTipo === "interna" ? "interna" : "cliente",
    unidadeId: textoOuNull(raw.unidadeId),
    unidadeNome: textoOuNull(raw.unidadeNome),
    wahaGroupId,
    nome: texto(raw.nome) ?? wahaGroupId,
    sessionId: texto(raw.sessionId) ?? SESSAO_NUMERO_MAXIMA,
    ativo: booleano(raw.ativo, true),
    areas,
    areasNomes: areas.map((area, indice) => nomesInformados[indice] ?? area),
    todasAreas,
    nivelNaoCadastrado: nivelNaoCadastrado(raw.nivelNaoCadastrado),
    numeroEAdmin: booleano(raw.numeroEAdmin, false),
    configurado: booleano(raw.configurado, todasAreas || areas.length > 0),
    configuradoPor: textoOuNull(raw.configuradoPor),
    configuradoEm: textoOuNull(raw.configuradoEm),
    participantes: contagem(raw.participantes),
    naoCadastrados: contagem(raw.naoCadastrados),
    ultimaMensagemEm: textoOuNull(raw.ultimaMensagemEm),
    chamadas7d: contagem(raw.chamadas7d),
    ...(texto(raw.aviso) ? { aviso: texto(raw.aviso)! } : {}),
  };
}

export function normalizarGrupoAguardando(raw: unknown): GrupoAguardando | null {
  if (!isRecord(raw)) return null;
  const wahaGroupId = texto(raw.wahaGroupId) ?? texto(raw.id);
  if (!wahaGroupId) return null;
  return {
    wahaGroupId,
    nome: texto(raw.nome) ?? texto(raw.subject) ?? wahaGroupId,
    participantes: contagem(raw.participantes),
  };
}

export const PERMISSOES_VAZIAS: PermissoesWhatsapp = { gerenciarNumero: false, todasOrganizacoes: false, organizacoes: [] };

export function normalizarPermissoes(raw: unknown): PermissoesWhatsapp {
  if (!isRecord(raw)) return PERMISSOES_VAZIAS;
  return {
    gerenciarNumero: booleano(raw.gerenciarNumero, false),
    todasOrganizacoes: booleano(raw.todasOrganizacoes, false),
    organizacoes: textos(raw.organizacoes),
  };
}

const STATUS_ITEM_KIT = ["pendente", "criando", "criado", "falhou"] as const;
const STATUS_KIT = ["em_andamento", "concluido", "concluido_com_falhas", "falhou"] as const;

export function normalizarKitItem(raw: unknown): KitItem | null {
  if (!isRecord(raw)) return null;
  const nome = texto(raw.nome);
  if (!nome) return null;
  return {
    nome,
    areas: textos(raw.areas),
    todasAreas: booleano(raw.todasAreas, false),
    membros: textos(raw.membros),
    status: umDe(raw.status, STATUS_ITEM_KIT, "pendente"),
    wahaGroupId: textoOuNull(raw.wahaGroupId),
    grupoId: textoOuNull(raw.grupoId),
    conviteUrl: textoOuNull(raw.conviteUrl),
    naoAdicionados: textos(raw.naoAdicionados),
    erro: textoOuNull(raw.erro),
  };
}

/** Status do kit quando o servidor não informa um conhecido: deduzido dos itens. */
function statusPelosItens(itens: KitItem[]): KitStatus {
  if (itens.some((item) => item.status === "pendente" || item.status === "criando")) return "em_andamento";
  const falhas = itens.filter((item) => item.status === "falhou").length;
  if (itens.length > 0 && falhas === itens.length) return "falhou";
  return falhas > 0 ? "concluido_com_falhas" : "concluido";
}

export function normalizarKit(raw: unknown): KitWhatsapp | null {
  if (!isRecord(raw)) return null;
  const id = texto(raw.id) ?? texto(raw.kitId);
  const organizationId = texto(raw.organizationId);
  if (!id || !organizationId) return null;
  const itens = lista(raw.itens, normalizarKitItem);
  const criadoEm = texto(raw.criadoEm) ?? new Date(0).toISOString();
  return {
    id,
    organizationId,
    unidadeId: textoOuNull(raw.unidadeId),
    nivelNaoCadastrado: nivelNaoCadastrado(raw.nivelNaoCadastrado),
    administradores: textos(raw.administradores),
    status: umDe(raw.status, STATUS_KIT, statusPelosItens(itens)),
    solicitadoPor: textoOuNull(raw.solicitadoPor),
    itens,
    proximoEm: textoOuNull(raw.proximoEm),
    criadoEm,
    atualizadoEm: texto(raw.atualizadoEm) ?? criadoEm,
  };
}

export function normalizarVisaoGeral(raw: unknown): GruposWhatsappVisaoGeral | null {
  if (!isRecord(raw)) return null;
  const numero = normalizarNumeroMaxima(raw.numero);
  if (!numero) return null;
  return {
    numero,
    grupos: lista(raw.grupos, normalizarGrupoArea),
    aguardando: lista(raw.aguardando, normalizarGrupoAguardando),
    erroAoVivo: textoOuNull(raw.erroAoVivo),
    kitsEmAndamento: lista(raw.kitsEmAndamento, normalizarKit),
    permissoes: normalizarPermissoes(raw.permissoes),
  };
}

const SITUACOES_PARTICIPANTE = [
  "cadastrado",
  "equipe_maxima",
  "organograma_sem_cadastro",
  "nao_cadastrado",
  "numero_maxima",
] as const;
const PAPEIS_PARTICIPANTE = ["membro", "admin", "superadmin"] as const;

export function normalizarParticipante(raw: unknown): ParticipanteGrupo | null {
  if (!isRecord(raw)) return null;
  const telefone = textoOuNull(raw.telefone);
  const participante = texto(raw.participante) ?? texto(raw.jid) ?? telefone;
  if (!participante) return null;
  return {
    participante,
    telefone,
    nome: textoOuNull(raw.nome),
    papel: umDe(raw.papel, PAPEIS_PARTICIPANTE, "membro"),
    situacao: umDe(raw.situacao, SITUACOES_PARTICIPANTE, "nao_cadastrado"),
    usuarioId: textoOuNull(raw.usuarioId),
    usuarioNome: textoOuNull(raw.usuarioNome),
    organogramaNome: textoOuNull(raw.organogramaNome),
    observacao: textoOuNull(raw.observacao),
  };
}

export function normalizarDetalheGrupo(raw: unknown): GrupoAreaDetalhe | null {
  if (!isRecord(raw)) return null;
  const grupo = normalizarGrupoArea(raw.grupo);
  if (!grupo) return null;
  return {
    grupo,
    participantes: lista(raw.participantes, normalizarParticipante),
    participantesAtualizadosEm: textoOuNull(raw.participantesAtualizadosEm),
    conversaId: textoOuNull(raw.conversaId),
  };
}

export function normalizarAreaGrupo(raw: unknown): AreaGrupo | null {
  if (!isRecord(raw)) return null;
  const id = texto(raw.id) ?? texto(raw.agentId);
  if (!id) return null;
  return { id, nome: texto(raw.nome) ?? texto(raw.rotulo) ?? id };
}

const ORIGENS_MEMBRO = ["cadastrado", "clc", "equipe_maxima"] as const;

export function normalizarMembroSugerido(raw: unknown): MembroSugerido | null {
  if (!isRecord(raw)) return null;
  const telefone = texto(raw.telefone);
  if (!telefone) return null;
  return {
    telefone,
    nome: texto(raw.nome) ?? telefone,
    origem: umDe(raw.origem, ORIGENS_MEMBRO, "cadastrado"),
    marcado: booleano(raw.marcado, false),
  };
}

export function normalizarKitGrupoSugerido(raw: unknown): KitGrupoSugerido | null {
  if (!isRecord(raw)) return null;
  const nome = texto(raw.nome);
  if (!nome) return null;
  const areas = textos(raw.areas);
  const todasAreas = booleano(raw.todasAreas, areas.length === 0);
  return {
    nome,
    areas,
    todasAreas,
    rotulo: texto(raw.rotulo) ?? (todasAreas ? "Geral" : nome),
    jaExiste: booleano(raw.jaExiste, false),
  };
}

export function normalizarSugestaoKit(raw: unknown): SugestaoKit | null {
  if (!isRecord(raw)) return null;
  const organizationId = texto(raw.organizationId);
  if (!organizationId) return null;
  return {
    organizationId,
    organizacaoNome: texto(raw.organizacaoNome) ?? texto(raw.organizationNome) ?? "",
    unidadeId: textoOuNull(raw.unidadeId),
    unidadeNome: textoOuNull(raw.unidadeNome),
    grupos: lista(raw.grupos, normalizarKitGrupoSugerido),
    membros: lista(raw.membros, normalizarMembroSugerido),
    numeroConectado: booleano(raw.numeroConectado, false),
  };
}

export function normalizarResultadoMembros(raw: unknown): AtualizarMembrosResultado | null {
  if (!isRecord(raw)) return null;
  return {
    adicionados: textos(raw.adicionados),
    removidos: textos(raw.removidos),
    naoAdicionados: textos(raw.naoAdicionados),
    conviteUrl: textoOuNull(raw.conviteUrl),
  };
}

export function normalizarGrupoDaPessoa(raw: unknown): GrupoDaPessoa | null {
  if (!isRecord(raw)) return null;
  const grupoId = texto(raw.grupoId) ?? texto(raw.id);
  const organizationId = texto(raw.organizationId);
  if (!grupoId || !organizationId) return null;
  const wahaGroupId = texto(raw.wahaGroupId) ?? "";
  return {
    grupoId,
    organizationId,
    organizationNome: texto(raw.organizationNome) ?? "",
    nome: texto(raw.nome) ?? (wahaGroupId || "Grupo sem nome"),
    wahaGroupId,
    podeRemover: booleano(raw.podeRemover, false),
  };
}

export function normalizarResultadoRemocao(raw: unknown): RemoverDosGruposResultado | null {
  if (!isRecord(raw) || (!Array.isArray(raw.removidos) && !Array.isArray(raw.falhas))) return null;
  const removidos = (Array.isArray(raw.removidos) ? raw.removidos : []).filter(isRecord).flatMap((item) => {
    const grupoId = texto(item.grupoId);
    return grupoId ? [{ grupoId, nome: texto(item.nome) ?? "Grupo sem nome" }] : [];
  });
  const falhas = (Array.isArray(raw.falhas) ? raw.falhas : []).filter(isRecord).flatMap((item) => {
    const grupoId = texto(item.grupoId);
    return grupoId
      ? [{ grupoId, nome: texto(item.nome) ?? "Grupo sem nome", erro: texto(item.erro) ?? "O WhatsApp não informou o motivo." }]
      : [];
  });
  return { removidos, falhas };
}

// ---------------------------------------------------------------------------
// Tabela de Grupos de Área: situação, filtros e rótulos
// ---------------------------------------------------------------------------
export type SituacaoGrupo = "configurado" | "pausado" | "sem_configuracao" | "aguardando";

export const SITUACAO_GRUPO_LABELS: Record<SituacaoGrupo, string> = {
  configurado: "Configurado",
  pausado: "Max pausado",
  sem_configuracao: "Sem configuração",
  aguardando: "Aguardando configuração",
};

export const SITUACOES_GRUPO: readonly SituacaoGrupo[] = ["configurado", "pausado", "sem_configuracao", "aguardando"];

/** Classe do `.badge` de cada situação. */
export const TOM_SITUACAO_GRUPO: Record<SituacaoGrupo, string> = {
  configurado: "is-green",
  pausado: "",
  sem_configuracao: "is-amber",
  aguardando: "is-amber",
};

export function situacaoDoGrupo(grupo: Pick<GrupoAreaResumo, "configurado" | "ativo">): Exclude<SituacaoGrupo, "aguardando"> {
  if (!grupo.configurado) return "sem_configuracao";
  return grupo.ativo ? "configurado" : "pausado";
}

export type LinhaGrupo =
  | { tipo: "grupo"; chave: string; grupo: GrupoAreaResumo; situacao: Exclude<SituacaoGrupo, "aguardando"> }
  | { tipo: "aguardando"; chave: string; grupo: GrupoAguardando; situacao: "aguardando" };

export interface FiltroGrupos {
  /** Vazio = todas as Organizações. */
  organizationId: string;
  /** Vazio = todas as situações. */
  situacao: SituacaoGrupo | "";
  busca: string;
}

export const FILTRO_GRUPOS_INICIAL: FiltroGrupos = { organizationId: "", situacao: "", busca: "" };

export function semAcentos(valor: string): string {
  return valor.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

/**
 * Linhas da tabela: primeiro os grupos aguardando configuração (pedem ação e ainda não têm
 * Organização, por isso somem quando o filtro de Organização está ativo), depois os Grupos
 * de Área por Organização, Unidade e nome.
 */
export function filtrarGrupos(
  grupos: readonly GrupoAreaResumo[],
  aguardando: readonly GrupoAguardando[],
  filtro: FiltroGrupos,
): LinhaGrupo[] {
  const busca = semAcentos(filtro.busca);
  const linhas: LinhaGrupo[] = [];
  if (!filtro.organizationId && (!filtro.situacao || filtro.situacao === "aguardando")) {
    for (const item of aguardando) {
      if (busca && !semAcentos(item.nome).includes(busca)) continue;
      linhas.push({ tipo: "aguardando", chave: `aguardando:${item.wahaGroupId}`, grupo: item, situacao: "aguardando" });
    }
  }
  const ordenados = [...grupos].sort(
    (a, b) =>
      a.organizationNome.localeCompare(b.organizationNome, "pt-BR") ||
      (a.unidadeNome ?? "").localeCompare(b.unidadeNome ?? "", "pt-BR") ||
      a.nome.localeCompare(b.nome, "pt-BR"),
  );
  for (const grupo of ordenados) {
    const situacao = situacaoDoGrupo(grupo);
    if (filtro.organizationId && grupo.organizationId !== filtro.organizationId) continue;
    if (filtro.situacao && filtro.situacao !== situacao) continue;
    if (busca) {
      const alvo = semAcentos([grupo.nome, grupo.unidadeNome ?? "", grupo.organizationNome].join(" "));
      if (!alvo.includes(busca)) continue;
    }
    linhas.push({ tipo: "grupo", chave: grupo.id, grupo, situacao });
  }
  return linhas;
}

/** Organizações que aparecem nos grupos (opções do filtro), por nome. */
export function organizacoesDosGrupos(
  grupos: readonly Pick<GrupoAreaResumo, "organizationId" | "organizationNome">[],
): Array<{ id: string; nome: string }> {
  const porId = new Map<string, string>();
  for (const grupo of grupos) if (!porId.has(grupo.organizationId)) porId.set(grupo.organizationId, grupo.organizationNome);
  return [...porId.entries()]
    .map(([id, nome]) => ({ id, nome }))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

const FUSO = "America/Sao_Paulo";

function diaNoFuso(data: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(data);
}

/** Data curta para a tabela: "hoje, 14:30", "ontem, 09:05", "12/12" ou "12/12/25" (outro ano). */
export function formatarQuando(iso: string | null | undefined, agora: Date = new Date()): string {
  if (!iso) return "—";
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return "—";
  const horario = new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" }).format(data);
  const dia = diaNoFuso(data);
  if (dia === diaNoFuso(agora)) return `hoje, ${horario}`;
  if (dia === diaNoFuso(new Date(agora.getTime() - 86_400_000))) return `ontem, ${horario}`;
  const mesmoAno = dia.slice(0, 4) === diaNoFuso(agora).slice(0, 4);
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: FUSO,
    day: "2-digit",
    month: "2-digit",
    ...(mesmoAno ? {} : { year: "2-digit" as const }),
  }).format(data);
}

/** "12 · 3 não cadastrados" (ou só "12" quando todos têm cadastro). */
export function rotuloParticipantes(total: number, naoCadastrados: number): string {
  if (naoCadastrados <= 0) return String(total);
  return `${total} · ${naoCadastrados} ${naoCadastrados === 1 ? "não cadastrado" : "não cadastrados"}`;
}

/** Chips de Áreas do grupo: `["Todas"]` quando atende todas. */
export function rotulosAreas(grupo: Pick<GrupoAreaResumo, "todasAreas" | "areasNomes" | "areas">): string[] {
  if (grupo.todasAreas) return ["Todas"];
  return grupo.areasNomes.length > 0 ? grupo.areasNomes : grupo.areas;
}

/** Participantes que ainda podem ganhar cadastro pela tela de Usuários. */
export function podeCadastrarParticipante(situacao: SituacaoParticipante): boolean {
  return situacao === "nao_cadastrado" || situacao === "organograma_sem_cadastro";
}

// ---------------------------------------------------------------------------
// Permissões do operador
// ---------------------------------------------------------------------------
export const MOTIVO_SO_NIVEL_4_NUMERO = "Só o Nível 4 da Máxima gerencia o Número da Máxima.";
export const MOTIVO_ORG_INTERNA = "Só o Nível 4 da Máxima configura os grupos da Organização interna.";
export const MOTIVO_FORA_DA_CARTEIRA =
  "Esta Organização não está na sua Carteira: só o Nível 4 ou o CLC dela configura os grupos.";

export function podeGerenciarOrganizacao(
  permissoes: PermissoesWhatsapp,
  organizationId: string,
  organizationTipo?: OrganizacaoTipo | null,
): boolean {
  if (permissoes.todasOrganizacoes) return true;
  if (organizationTipo === "interna") return false;
  return permissoes.organizacoes.includes(organizationId);
}

/** Motivo para o `title` de um botão desabilitado; `null` quando o operador pode agir. */
export function motivoSemPermissao(
  permissoes: PermissoesWhatsapp,
  organizationId: string,
  organizationTipo?: OrganizacaoTipo | null,
): string | null {
  if (podeGerenciarOrganizacao(permissoes, organizationId, organizationTipo)) return null;
  return organizationTipo === "interna" ? MOTIVO_ORG_INTERNA : MOTIVO_FORA_DA_CARTEIRA;
}

/** Organizações em que o operador configura grupos (Nível 4: todas; CLC: a Carteira, sem a interna). */
export function organizacoesPermitidas<T extends { id: string; tipo: OrganizacaoTipo }>(
  organizacoes: readonly T[],
  permissoes: PermissoesWhatsapp,
): T[] {
  return organizacoes.filter((org) => podeGerenciarOrganizacao(permissoes, org.id, org.tipo));
}

// ---------------------------------------------------------------------------
// Links entre telas
// ---------------------------------------------------------------------------
export function linkDetalheGrupo(grupoId: string, organizationId: string): string {
  return `/whatsapp?${new URLSearchParams({ grupo: grupoId, org: organizationId }).toString()}`;
}

export function linkConversa(organizationId: string, conversaId: string): string {
  return `/conversas?${new URLSearchParams({ org: organizationId, conversa: conversaId }).toString()}`;
}

/** "Cadastrar" de um participante: abre o formulário de nova pessoa já preenchido. */
export function linkCadastrar(input: { organizationId: string; nome?: string | null; telefone?: string | null }): string {
  const params = new URLSearchParams({ tab: "usuarios", org: input.organizationId, novo: "1" });
  const nome = input.nome?.trim();
  const telefone = input.telefone?.replace(/[^\d+]/g, "");
  if (nome) params.set("nome", nome);
  if (telefone) params.set("telefone", telefone);
  return `/governanca?${params.toString()}`;
}

export interface PedidoCadastro {
  organizationId: string | null;
  nome: string;
  telefone: string;
}

/** Lê `?novo=1&org=&nome=&telefone=` (vindo do "Cadastrar" de um participante). */
export function lerPedidoCadastro(params: { get(nome: string): string | null }): PedidoCadastro | null {
  if (params.get("novo") !== "1") return null;
  return {
    organizationId: params.get("org")?.trim() || null,
    nome: (params.get("nome") ?? "").trim().slice(0, 160),
    telefone: (params.get("telefone") ?? "").replace(/[^\d+]/g, "").slice(0, 24),
  };
}

// ---------------------------------------------------------------------------
// Telefones
// ---------------------------------------------------------------------------
export function formatarTelefone(raw: string | null | undefined): string {
  if (!raw) return "";
  const d = raw.replace(/\D/g, "");
  if (d.startsWith("55") && d.length === 13) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.startsWith("55") && d.length === 12) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
  return d ? `+${d}` : raw;
}

/** Telefone digitado → só dígitos com DDI (10 ou 11 dígitos = número brasileiro sem o 55). */
export function normalizarTelefoneDigitado(valor: string): string | null {
  const d = valor.replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if (d.length >= 12 && d.length <= 15) return d;
  return null;
}

/** Vários telefones separados por vírgula, ponto e vírgula ou linha. */
export function lerTelefones(valor: string): { validos: string[]; invalidos: string[] } {
  const validos: string[] = [];
  const invalidos: string[] = [];
  for (const parte of valor.split(/[,;\n]+/)) {
    const limpo = parte.trim();
    if (!limpo) continue;
    const telefone = normalizarTelefoneDigitado(limpo);
    if (telefone) {
      if (!validos.includes(telefone)) validos.push(telefone);
    } else {
      invalidos.push(limpo);
    }
  }
  return { validos, invalidos };
}

// ---------------------------------------------------------------------------
// Configurar grupo
// ---------------------------------------------------------------------------
export interface FormConfigGrupo {
  organizationId: string;
  /** Vazio = a Organização inteira. */
  unidadeId: string;
  /** Nome na plataforma; vazio = o nome do grupo no WhatsApp. */
  nome: string;
  areas: string[];
  todasAreas: boolean;
  nivelNaoCadastrado: number;
  apresentar: boolean;
}

export function validarConfigGrupo(form: FormConfigGrupo): string | null {
  if (!form.organizationId) return "Escolha a Organização do grupo.";
  if (!form.todasAreas && form.areas.length === 0) return "Escolha ao menos uma Área ou marque Todas as áreas.";
  const nome = form.nome.trim();
  if (nome && (nome.length < 2 || nome.length > 160)) return "O nome na plataforma precisa ter de 2 a 160 caracteres.";
  if (form.nivelNaoCadastrado < 0 || form.nivelNaoCadastrado > NIVEL_NAO_CADASTRADO_MAXIMO) {
    return "Escolha um nível entre 0 e 2 para quem não tem cadastro.";
  }
  return null;
}

/**
 * Corpo do `PUT /whatsapp/grupos/:wahaGroupId`. A apresentação do Max só vai na primeira
 * configuração (grupo aguardando ou ainda sem configuração); editar nunca reapresenta.
 */
export function montarConfigGrupo(
  form: FormConfigGrupo,
  opcoes: { primeiraConfiguracao: boolean; nomeAtual?: string | null },
): GrupoAreaConfigRequest {
  const nome = form.nome.trim();
  const mudouNome = nome.length >= 2 && nome !== (opcoes.nomeAtual ?? "").trim();
  return {
    organizationId: form.organizationId,
    unidadeId: form.unidadeId || null,
    ...(mudouNome ? { nome } : {}),
    areas: form.todasAreas ? [] : form.areas,
    todasAreas: form.todasAreas,
    nivelNaoCadastrado: nivelNaoCadastrado(form.nivelNaoCadastrado),
    apresentar: opcoes.primeiraConfiguracao ? form.apresentar : false,
  };
}

// ---------------------------------------------------------------------------
// Kit sugerido
// ---------------------------------------------------------------------------
export const MAX_GRUPOS_KIT = 12;
export const MAX_ADMINISTRADORES_KIT = 10;
export const MAX_MEMBROS_KIT = 200;

export const ORIGEM_MEMBRO_LABELS: Record<MembroSugerido["origem"], string> = {
  cadastrado: "Cadastrado",
  clc: "CLC",
  equipe_maxima: "Equipe Máxima",
};

export interface KitGrupoEscolhido {
  incluir: boolean;
  nome: string;
  areas: string[];
  todasAreas: boolean;
  rotulo: string;
  jaExiste: boolean;
}

export interface KitMembroEscolhido {
  telefone: string;
  nome: string;
  origem: MembroSugerido["origem"];
  marcado: boolean;
  administrador: boolean;
}

export interface EstadoKit {
  unidadeId: string | null;
  nivelNaoCadastrado: number;
  grupos: KitGrupoEscolhido[];
  membros: KitMembroEscolhido[];
}

/** Grupos que já existem começam desmarcados; o CLC marcado entra como administrador. */
export function estadoInicialKit(sugestao: SugestaoKit): EstadoKit {
  return {
    unidadeId: sugestao.unidadeId,
    nivelNaoCadastrado: 0,
    grupos: sugestao.grupos.map((grupo) => ({
      incluir: !grupo.jaExiste,
      nome: grupo.nome.slice(0, NOME_GRUPO_WHATSAPP_MAX),
      areas: grupo.areas,
      todasAreas: grupo.todasAreas,
      rotulo: grupo.rotulo,
      jaExiste: grupo.jaExiste,
    })),
    membros: sugestao.membros.map((membro) => ({
      telefone: membro.telefone,
      nome: membro.nome,
      origem: membro.origem,
      marcado: membro.marcado,
      administrador: membro.marcado && membro.origem === "clc",
    })),
  };
}

export function validarKit(estado: EstadoKit): string | null {
  const grupos = estado.grupos.filter((grupo) => grupo.incluir);
  if (grupos.length === 0) return "Escolha ao menos um grupo para criar.";
  if (grupos.length > MAX_GRUPOS_KIT) return `Crie no máximo ${MAX_GRUPOS_KIT} grupos de uma vez.`;
  for (const grupo of grupos) {
    const nome = grupo.nome.trim();
    if (nome.length < 2) return `Dê um nome ao grupo “${grupo.rotulo}” (mínimo de 2 caracteres).`;
    if (nome.length > NOME_GRUPO_WHATSAPP_MAX) {
      return `O nome do grupo “${grupo.rotulo}” passa de ${NOME_GRUPO_WHATSAPP_MAX} caracteres.`;
    }
    if (!grupo.todasAreas && grupo.areas.length === 0) return `O grupo “${grupo.rotulo}” não tem Área.`;
  }
  const marcados = estado.membros.filter((membro) => membro.marcado);
  if (marcados.length > MAX_MEMBROS_KIT) return `Escolha no máximo ${MAX_MEMBROS_KIT} membros.`;
  const invalido = marcados.find((membro) => {
    const telefone = membro.telefone.trim();
    return telefone.length < 10 || telefone.length > 24;
  });
  if (invalido) return `O telefone de ${invalido.nome} é inválido.`;
  const administradores = marcados.filter((membro) => membro.administrador).length;
  if (administradores > MAX_ADMINISTRADORES_KIT) {
    return `Escolha no máximo ${MAX_ADMINISTRADORES_KIT} administradores.`;
  }
  return null;
}

/** Corpo do `POST /whatsapp/kits`: os membros marcados entram em todos os grupos escolhidos. */
export function montarPedidoKit(estado: EstadoKit): CriarKitRequest {
  const marcados = estado.membros.filter((membro) => membro.marcado);
  const membros = [...new Set(marcados.map((membro) => membro.telefone.trim()))];
  const administradores = [
    ...new Set(marcados.filter((membro) => membro.administrador).map((membro) => membro.telefone.trim())),
  ];
  return {
    ...(estado.unidadeId ? { unidadeId: estado.unidadeId } : {}),
    nivelNaoCadastrado: nivelNaoCadastrado(estado.nivelNaoCadastrado),
    grupos: estado.grupos
      .filter((grupo) => grupo.incluir)
      .map((grupo) => ({ nome: grupo.nome.trim(), areas: grupo.areas, todasAreas: grupo.todasAreas, membros })),
    administradores,
  };
}

export interface ProgressoKit {
  total: number;
  criados: number;
  falhas: number;
  /** Criados + falhos. */
  feitos: number;
  /** "2 de 4". */
  rotulo: string;
  terminou: boolean;
}

export function progressoKit(kit: Pick<KitWhatsapp, "status" | "itens">): ProgressoKit {
  const total = kit.itens.length;
  const criados = kit.itens.filter((item) => item.status === "criado").length;
  const falhas = kit.itens.filter((item) => item.status === "falhou").length;
  const feitos = criados + falhas;
  return { total, criados, falhas, feitos, rotulo: `${feitos} de ${total}`, terminou: kit.status !== "em_andamento" };
}

// ---------------------------------------------------------------------------
// Pessoa desativada: sair dos grupos
// ---------------------------------------------------------------------------
/** Grupos marcados para a pessoa sair: os que o Número da Máxima administra. */
export function gruposMarcadosIniciais(grupos: readonly Pick<GrupoDaPessoa, "grupoId" | "podeRemover">[]): Set<string> {
  return new Set(grupos.filter((grupo) => grupo.podeRemover).map((grupo) => grupo.grupoId));
}

// ---------------------------------------------------------------------------
// Número da Máxima
// ---------------------------------------------------------------------------
export interface SituacaoNumero {
  rotulo: string;
  /** Classe do `.dot`. */
  dot: "is-green" | "is-amber" | "is-blue" | "is-red" | "is-gray";
  /** O número precisa de atenção (os grupos estão sem o Max). */
  alerta: boolean;
}

export function situacaoNumero(numero: Pick<NumeroMaxima, "configurado" | "conectado" | "status">): SituacaoNumero {
  if (!numero.configurado) return { rotulo: "Não registrado", dot: "is-gray", alerta: false };
  if (numero.conectado) return { rotulo: "Conectado", dot: "is-green", alerta: false };
  switch (numero.status) {
    case "SCAN_QR_CODE":
      return { rotulo: "Aguardando QR Code", dot: "is-amber", alerta: true };
    case "STARTING":
      return { rotulo: "Iniciando", dot: "is-blue", alerta: true };
    case "FAILED":
      return { rotulo: "Falha na sessão", dot: "is-red", alerta: true };
    case "UNKNOWN":
      return { rotulo: "Sem leitura do gateway", dot: "is-gray", alerta: true };
    default:
      return { rotulo: "Desconectado", dot: "is-red", alerta: true };
  }
}

/** O banner global aparece quando o número está registrado e não conectado. */
export function numeroDesconectado(numero: Pick<NumeroMaxima, "configurado" | "conectado"> | null | undefined): boolean {
  return Boolean(numero && numero.configurado && !numero.conectado);
}

/** Evento de janela com a leitura mais recente do número (mantém o banner global em dia). */
export const EVENTO_NUMERO_MAXIMA = "maxima:numero-maxima";

export function avisarNumeroAtualizado(numero: NumeroMaxima): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<NumeroMaxima>(EVENTO_NUMERO_MAXIMA, { detail: numero }));
}
