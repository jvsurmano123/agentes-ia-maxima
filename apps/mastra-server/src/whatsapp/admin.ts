/**
 * Número da Máxima e Grupos de Área no Admin (ADR-0015).
 *
 * - Visão geral do número e dos grupos de todas as Organizações, inclusive os que aguardam
 *   configuração.
 * - Configuração de um grupo (Organização, Unidade, Áreas, Nível de quem não tem cadastro).
 * - Participantes com a situação de cada pessoa.
 * - Membros e convite.
 * - Kit sugerido: o próprio número cria os grupos, em segundo plano, com intervalo entre eles.
 * - Saída dos grupos quando uma pessoa é desativada.
 */
import type { ChannelDriver } from "@maxima/channel-whatsapp";
import {
  GovernanceError,
  PREFIXO_CORRELACAO_APRESENTACAO,
  gerarVariantesTelefoneBr,
  maxNivelDosPapeis,
  type GovernanceStore,
  type GrupoWhatsappRecord,
  type KitWhatsappRecord,
  type OrganizacaoRecord,
  type ParticipanteWhatsappRecord,
  type SessaoWahaRecord,
  type UsuarioRecord,
} from "@maxima/governance-db";
import {
  ehUrlDeMidiaPublica,
  lerFichaOrganizacao,
  NOME_GRUPO_WHATSAPP_MAX,
  PERFIL_NUMERO_MAXIMA,
  SESSAO_NUMERO_MAXIMA,
  type AreaGrupo,
  type AtualizarMembrosResultado,
  type GrupoAguardando,
  type GrupoAreaDetalhe,
  type GrupoAreaResumo,
  type GrupoDaPessoa,
  type GruposWhatsappVisaoGeral,
  type KitItem,
  type KitStatus,
  type KitWhatsapp,
  type MembroSugerido,
  type NumeroMaxima,
  type ParticipanteGrupo,
  type PermissoesWhatsapp,
  type RemoverDosGruposResultado,
  type SituacaoParticipante,
  type SugestaoKit,
  mascararContato,
} from "@maxima/shared-types";
import { textoDoErro } from "../env.js";
import type { MaximaAgentDefinition } from "../hierarchy/catalog.js";
import type { PedidoDeEnvio } from "../porteiro/contrato.js";
import type { CredencialOperador, Porteiro, ResultadoDoPorteiro } from "../porteiro/porta.js";
import { temDadoSensivel } from "../porteiro/sensivel.js";
import { dadosDoNumeroInformados, numeroDaMaxima, recusaDoNumeroDoGrupo, rotuloDaArea, sincronizarParticipantesDoGrupo } from "./grupos.js";

export { rotuloDaArea };

// ---------------------------------------------------------------------------
// Dependências e constantes
// ---------------------------------------------------------------------------
export interface WhatsappAdminDeps {
  store: GovernanceStore;
  driver: ChannelDriver;
  porteiro: Pick<Porteiro, "enviar" | "enviarComoOperador">;
  /** Equipe efetiva da Organização: os Diretores são as Áreas. */
  catalogo: (organizationId: string) => Promise<{ definitions: readonly MaximaAgentDefinition[] }>;
  now: () => Date;
  /** Logo da Máxima (URL https): foto dos grupos criados pelo kit. */
  logoUrl?: string | null;
  /** Espera entre um grupo e outro do kit (contra banimento). */
  intervaloKitMs?: number;
}

/** Espera padrão entre a criação de um grupo e a do próximo. */
export const INTERVALO_KIT_MS = 15_000;
/** Reserva de um kit por uma execução: passa do tempo máximo de uma função na Vercel (60 s). */
export const RESERVA_KIT_MS = 75_000;
const JANELA_CHAMADAS_MS = 7 * 24 * 60 * 60_000;
const WAHA_GROUP_RE = /^[0-9]{5,40}(-[0-9]{5,20})?@g\.us$/;

/** Falha do provedor de WhatsApp (Evolution/WAHA): a rota responde 502 com a mensagem. */
export class ErroGatewayWhatsapp extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroGatewayWhatsapp";
  }
}

/** Mensagem de erro sem segredos e curta, para tela e auditoria. */
export function mensagemSegura(error: unknown): string {
  return textoDoErro(error).slice(0, 300);
}

async function noProvedor<T>(acao: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof GovernanceError || error instanceof ErroGatewayWhatsapp) throw error;
    throw new ErroGatewayWhatsapp(`${acao}: ${mensagemSegura(error)}`);
  }
}

const digitos = (s: string | null | undefined) => (s ?? "").replace(/\D/g, "");
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mesmoTelefone(a: string | null | undefined, b: string | null | undefined): boolean {
  const da = digitos(a);
  const db = digitos(b);
  if (da.length < 8 || db.length < 8) return false;
  const variantes = gerarVariantesTelefoneBr(db);
  return gerarVariantesTelefoneBr(da).some((v) => variantes.includes(v));
}

function cortar(texto: string, max: number): string {
  return texto.length <= max ? texto : `${texto.slice(0, max - 1).trimEnd()}…`;
}

function listaNatural(itens: readonly string[]): string {
  if (itens.length <= 1) return itens[0] ?? "";
  return `${itens.slice(0, -1).join(", ")} e ${itens[itens.length - 1]}`;
}

// ---------------------------------------------------------------------------
// Áreas
// ---------------------------------------------------------------------------
/** Áreas que um grupo da Organização pode atender: os Diretores da equipe efetiva. */
export async function areasDaOrganizacao(deps: Pick<WhatsappAdminDeps, "catalogo">, organizationId: string): Promise<AreaGrupo[]> {
  const catalogo = await deps.catalogo(organizationId);
  return catalogo.definitions.filter((d) => d.tier === 1).map((d) => ({ id: d.id, nome: rotuloDaArea(d) }));
}

// ---------------------------------------------------------------------------
// Número da Máxima
// ---------------------------------------------------------------------------
export function visaoDoNumero(sessao: SessaoWahaRecord | null, driverKind: string | undefined): NumeroMaxima {
  const driver = sessao?.driver ?? (driverKind === "evolution" || driverKind === "waha" ? driverKind : "in-memory");
  return {
    configurado: sessao !== null,
    organizationId: sessao?.organizationId ?? null,
    sessionName: sessao?.sessionName ?? SESSAO_NUMERO_MAXIMA,
    status: sessao?.status ?? "UNKNOWN",
    conectado: sessao?.status === "WORKING",
    phoneNumber: sessao?.phoneNumber ?? null,
    pushName: sessao?.pushName ?? null,
    lid: sessao?.lid ?? null,
    lastError: sessao?.lastError ?? null,
    ultimoEventoEm: sessao?.ultimoEventoEm ?? null,
    driver,
    perfilNome: sessao?.pushName ?? PERFIL_NUMERO_MAXIMA,
  };
}

/**
 * Situação da sessão no provedor (só com gateway real). `gravar` guarda o que mudou; sem ele, a
 * situação nova só aparece na resposta (consulta de quem não cuida do número).
 */
export async function sincronizarSessao(
  deps: Pick<WhatsappAdminDeps, "store" | "driver">,
  sessao: SessaoWahaRecord,
  opcoes: { gravar: boolean } = { gravar: true },
): Promise<SessaoWahaRecord> {
  const kind = deps.driver.driverKind;
  if (kind !== "evolution" && kind !== "waha") return sessao;
  try {
    const snap = await deps.driver.getSessionStatus(sessao.sessionName);
    if (snap.status === "UNKNOWN") return sessao;
    const informados = dadosDoNumeroInformados(snap);
    const mudou =
      snap.status !== sessao.status ||
      (informados.phoneNumber !== undefined && informados.phoneNumber !== sessao.phoneNumber) ||
      (informados.pushName !== undefined && informados.pushName !== sessao.pushName) ||
      (snap.status === "WORKING" && sessao.lastError !== null);
    if (!mudou) return sessao;
    if (!opcoes.gravar) {
      return { ...sessao, ...informados, status: snap.status, ...(snap.status === "WORKING" ? { lastError: null } : {}) };
    }
    const atualizada = await deps.store.atualizarStatusSessaoWaha(sessao.sessionName, snap.status, new Date(snap.updatedAt), {
      ...informados,
      driver: kind,
      ...(snap.status === "WORKING" ? { lastError: null } : {}),
    });
    return atualizada ?? sessao;
  } catch {
    return sessao;
  }
}

export async function numeroAtual(
  deps: Pick<WhatsappAdminDeps, "store" | "driver">,
  opcoes: { gravar: boolean },
): Promise<{ sessao: SessaoWahaRecord | null; numero: NumeroMaxima }> {
  let sessao = await numeroDaMaxima(deps.store);
  if (sessao) sessao = await sincronizarSessao(deps, sessao, opcoes);
  return { sessao, numero: visaoDoNumero(sessao, deps.driver.driverKind) };
}

/** Nome e foto do perfil do Número da Máxima. */
export async function atualizarPerfilDoNumero(
  deps: Pick<WhatsappAdminDeps, "store" | "driver" | "now">,
  perfil: { nome: string; fotoUrl?: string | undefined },
): Promise<NumeroMaxima> {
  const sessao = await numeroDaMaxima(deps.store);
  if (!sessao) throw new GovernanceError("CONFLITO", "Registre o Número da Máxima antes de editar o perfil.");
  const { updateProfileName, updateProfilePicture } = deps.driver;
  if (!updateProfileName) throw new GovernanceError("CONFLITO", "O provedor de WhatsApp configurado não altera o perfil do número.");
  await noProvedor("Não foi possível atualizar o perfil do número", async () => {
    await updateProfileName.call(deps.driver, sessao.sessionName, perfil.nome);
    if (perfil.fotoUrl && updateProfilePicture) await updateProfilePicture.call(deps.driver, sessao.sessionName, perfil.fotoUrl);
  });
  const atualizada = await deps.store.atualizarStatusSessaoWaha(sessao.sessionName, sessao.status, deps.now(), { pushName: perfil.nome });
  return visaoDoNumero(atualizada ?? { ...sessao, pushName: perfil.nome }, deps.driver.driverKind);
}

// ---------------------------------------------------------------------------
// Participantes: quem é cada pessoa
// ---------------------------------------------------------------------------
class IndiceTelefone<T> {
  private readonly mapa = new Map<string, T>();

  adicionar(telefone: string | null | undefined, valor: T): void {
    const d = digitos(telefone);
    if (d.length < 8) return;
    for (const v of gerarVariantesTelefoneBr(d)) if (!this.mapa.has(v)) this.mapa.set(v, valor);
  }

  achar(telefone: string | null | undefined): T | undefined {
    const d = digitos(telefone);
    if (d.length < 8) return undefined;
    for (const v of gerarVariantesTelefoneBr(d)) {
      const achado = this.mapa.get(v);
      if (achado !== undefined) return achado;
    }
    return undefined;
  }
}

export interface ContextoParticipantes {
  usuarios: IndiceTelefone<UsuarioRecord>;
  equipeMaxima: IndiceTelefone<UsuarioRecord>;
  /** Nome no Organograma (Ficha da Organização) por telefone. */
  organograma: IndiceTelefone<string>;
  numero: SessaoWahaRecord | null;
  /**
   * Equipe Máxima atendida pelo próprio Nível nesta Organização (Carteira ou Nível 4 interno).
   * `null` = não calculado (a lista geral não precisa).
   */
  reconhecidos: ReadonlySet<string> | null;
}

async function contextoParticipantes(
  store: GovernanceStore,
  org: OrganizacaoRecord,
  interna: OrganizacaoRecord | null,
  numero: SessaoWahaRecord | null,
  opcoes: { reconhecimento: boolean },
): Promise<ContextoParticipantes> {
  const usuarios = new IndiceTelefone<UsuarioRecord>();
  for (const u of await store.listUsuarios(org.id)) if (u.ativo) usuarios.adicionar(u.telefoneWhatsapp, u);
  const equipeMaxima = new IndiceTelefone<UsuarioRecord>();
  let reconhecidos: Set<string> | null = null;
  if (interna && interna.id !== org.id) {
    const daMaxima = (await store.listUsuarios(interna.id)).filter((u) => u.ativo);
    for (const u of daMaxima) equipeMaxima.adicionar(u.telefoneWhatsapp, u);
    if (opcoes.reconhecimento) {
      const carteiras = await store.listCarteirasDaOrg(interna.id).catch(() => []);
      reconhecidos = new Set(carteiras.filter((c) => c.targetOrganizationId === org.id).map((c) => c.usuarioId));
      for (const u of daMaxima) {
        if (reconhecidos.has(u.id)) continue;
        const papeis = await store.listPapeisDoUsuario(interna.id, u.id).catch(() => []);
        if (maxNivelDosPapeis(papeis) === 4) reconhecidos.add(u.id);
      }
    }
  }
  const organograma = new IndiceTelefone<string>();
  const { ficha } = lerFichaOrganizacao(org.parametrosMetodologia);
  for (const pessoa of ficha?.organograma ?? []) if (pessoa.telefone) organograma.adicionar(pessoa.telefone, pessoa.nome);
  return { usuarios, equipeMaxima, organograma, numero, reconhecidos };
}

function ehONumero(p: Pick<ParticipanteWhatsappRecord, "participante" | "telefone">, numero: SessaoWahaRecord | null): boolean {
  if (!numero) return false;
  if (numero.lid && p.participante === numero.lid) return true;
  return digitos(numero.phoneNumber).length >= 10 && mesmoTelefone(p.telefone, numero.phoneNumber);
}

/** Situação de um participante: Número da Máxima, cadastrado, Equipe Máxima, Organograma ou sem cadastro. */
export function classificarParticipante(p: ParticipanteWhatsappRecord, ctx: ContextoParticipantes): ParticipanteGrupo {
  const base: ParticipanteGrupo = {
    participante: p.participante,
    telefone: p.telefone,
    nome: p.nome,
    papel: p.papel,
    situacao: "nao_cadastrado",
    usuarioId: null,
    usuarioNome: null,
    organogramaNome: null,
    observacao: null,
  };
  if (ehONumero(p, ctx.numero)) return { ...base, situacao: "numero_maxima" };
  const daOrg = ctx.usuarios.achar(p.telefone);
  if (daOrg) return { ...base, situacao: "cadastrado", usuarioId: daOrg.id, usuarioNome: daOrg.nome };
  const daMaxima = ctx.equipeMaxima.achar(p.telefone);
  if (daMaxima) {
    const semAcesso = ctx.reconhecidos !== null && !ctx.reconhecidos.has(daMaxima.id);
    return {
      ...base,
      situacao: "equipe_maxima",
      usuarioId: daMaxima.id,
      usuarioNome: daMaxima.nome,
      observacao: semAcesso ? "Sem esta Organização na Carteira: o Max a atende como quem não tem cadastro." : null,
    };
  }
  const noOrganograma = ctx.organograma.achar(p.telefone);
  if (noOrganograma) return { ...base, situacao: "organograma_sem_cadastro", organogramaNome: noOrganograma };
  return base;
}

const precisaCadastro = (s: SituacaoParticipante) => s === "nao_cadastrado" || s === "organograma_sem_cadastro";

// ---------------------------------------------------------------------------
// Resumo dos grupos
// ---------------------------------------------------------------------------
interface DadosDaOrganizacao {
  org: OrganizacaoRecord;
  unidades: Map<string, string>;
  areas: AreaGrupo[];
  atividade: Map<string, { ultimaMensagemEm: string | null; chamadas: number; conversaId: string }>;
  ctx: ContextoParticipantes;
}

async function dadosDaOrganizacao(
  deps: WhatsappAdminDeps,
  org: OrganizacaoRecord,
  interna: OrganizacaoRecord | null,
  numero: SessaoWahaRecord | null,
  opcoes: { reconhecimento: boolean },
): Promise<DadosDaOrganizacao> {
  const desde = new Date(deps.now().getTime() - JANELA_CHAMADAS_MS).toISOString();
  const [unidades, areas, atividade, ctx] = await Promise.all([
    deps.store.listUnidades(org.id).catch(() => []),
    areasDaOrganizacao(deps, org.id).catch(() => []),
    deps.store.listAtividadeGruposWhatsapp(org.id, desde).catch(() => []),
    contextoParticipantes(deps.store, org, interna, numero, opcoes),
  ]);
  return {
    org,
    unidades: new Map(unidades.map((u) => [u.id, u.nome])),
    areas,
    atividade: new Map(atividade.map((a) => [a.chatId, a])),
    ctx,
  };
}

function resumoDoGrupo(dados: DadosDaOrganizacao, grupo: GrupoWhatsappRecord, participantes: readonly ParticipanteGrupo[]): GrupoAreaResumo {
  const atividade = dados.atividade.get(grupo.wahaGroupId);
  return {
    id: grupo.id,
    organizationId: grupo.organizationId,
    organizationNome: dados.org.nome,
    organizationTipo: dados.org.tipo,
    unidadeId: grupo.unidadeId,
    unidadeNome: grupo.unidadeId ? (dados.unidades.get(grupo.unidadeId) ?? null) : null,
    wahaGroupId: grupo.wahaGroupId,
    nome: grupo.nome,
    sessionId: grupo.sessionId,
    ativo: grupo.ativo,
    areas: [...grupo.areas],
    areasNomes: grupo.areas.map((id) => dados.areas.find((a) => a.id === id)?.nome ?? id),
    todasAreas: grupo.todasAreas,
    nivelNaoCadastrado: grupo.nivelNaoCadastrado,
    numeroEAdmin: grupo.numeroEAdmin,
    configurado: grupo.configuradoEm !== null,
    configuradoPor: grupo.configuradoPor,
    configuradoEm: grupo.configuradoEm,
    participantes: participantes.filter((p) => p.situacao !== "numero_maxima").length,
    naoCadastrados: participantes.filter((p) => precisaCadastro(p.situacao)).length,
    ultimaMensagemEm: atividade?.ultimaMensagemEm ?? null,
    chamadas7d: atividade?.chamadas ?? 0,
  };
}

async function participantesClassificados(
  store: GovernanceStore,
  dados: DadosDaOrganizacao,
  grupo: GrupoWhatsappRecord,
): Promise<ParticipanteGrupo[]> {
  const lista = await store.listParticipantesGrupo(grupo.organizationId, grupo.id).catch(() => []);
  return lista.map((p) => classificarParticipante(p, dados.ctx));
}

const ordemGrupos = (a: GrupoAreaResumo, b: GrupoAreaResumo) =>
  a.organizationNome.localeCompare(b.organizationNome, "pt-BR") || a.nome.localeCompare(b.nome, "pt-BR");

async function organizacoes(store: GovernanceStore): Promise<{ todas: OrganizacaoRecord[]; interna: OrganizacaoRecord | null }> {
  const todas = await store.listAllOrganizacoes();
  return { todas, interna: todas.find((o) => o.tipo === "interna") ?? null };
}

async function organizacaoAtiva(store: GovernanceStore, organizationId: string): Promise<OrganizacaoRecord> {
  const org = await store.getOrganizacao(organizationId);
  if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
  if (!org.ativa) throw new GovernanceError("CONFLITO", "Esta Organização está desativada.");
  return org;
}

async function grupoDaOrganizacao(
  store: GovernanceStore,
  organizationId: string,
  grupoId: string,
): Promise<{ org: OrganizacaoRecord; grupo: GrupoWhatsappRecord }> {
  const org = await store.getOrganizacao(organizationId);
  if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
  const grupo = (await store.listGruposWhatsapp(org.id)).find((g) => g.id === grupoId);
  if (!grupo) throw new GovernanceError("NAO_ENCONTRADO", "Grupo de Área não encontrado nesta Organização.");
  return { org, grupo };
}

/** O número do grupo atende a Organização dele? */
const numeroAtende = (store: GovernanceStore, grupo: GrupoWhatsappRecord): Promise<boolean> =>
  store.sessaoAtendeOrganizacao(grupo.organizationId, grupo.sessionId);

/**
 * Grupo em que se vai agir pelo WhatsApp: o número dele precisa atender a Organização. Ver, renomear, pausar
 * e tirar a configuração não usam o número e continuam valendo, para dar para corrigir o cadastro.
 */
async function grupoParaAgir(store: GovernanceStore, organizationId: string, grupoId: string) {
  const achado = await grupoDaOrganizacao(store, organizationId, grupoId);
  if (!(await numeroAtende(store, achado.grupo))) throw new GovernanceError("CONFLITO", recusaDoNumeroDoGrupo(achado.grupo.nome));
  return achado;
}

export function paraKit(k: KitWhatsappRecord): KitWhatsapp {
  return {
    id: k.id,
    organizationId: k.organizationId,
    unidadeId: k.unidadeId,
    nivelNaoCadastrado: k.nivelNaoCadastrado,
    administradores: [...k.administradores],
    status: k.status,
    solicitadoPor: k.solicitadoPor,
    itens: k.itens.map((i) => ({ ...i, areas: [...i.areas], membros: [...i.membros], naoAdicionados: [...i.naoAdicionados] })),
    proximoEm: k.proximoEm,
    criadoEm: k.criadoEm,
    atualizadoEm: k.atualizadoEm,
  };
}

async function gruposAguardando(
  deps: Pick<WhatsappAdminDeps, "driver">,
  sessao: SessaoWahaRecord | null,
  conhecidos: ReadonlySet<string>,
): Promise<{ aguardando: GrupoAguardando[]; erroAoVivo: string | null }> {
  if (!sessao) return { aguardando: [], erroAoVivo: null };
  if (sessao.status !== "WORKING") {
    return { aguardando: [], erroAoVivo: "Conecte o Número da Máxima para ver os grupos que aguardam configuração." };
  }
  if (!deps.driver.listGroups) return { aguardando: [], erroAoVivo: null };
  try {
    const aoVivo = await deps.driver.listGroups(sessao.sessionName);
    // O tamanho do grupo inclui o próprio número; a lista conta só as pessoas, como nos configurados.
    const aguardando = aoVivo
      .filter((g) => WAHA_GROUP_RE.test(g.id) && !conhecidos.has(g.id))
      .map((g) => ({ wahaGroupId: g.id, nome: g.subject?.trim() || g.id, participantes: Math.max(0, (g.size ?? 0) - 1) }))
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    return { aguardando, erroAoVivo: null };
  } catch (error) {
    return {
      aguardando: [],
      erroAoVivo: `Não foi possível ler os grupos do número agora (${mensagemSegura(error)}): os que aguardam configuração podem estar faltando.`,
    };
  }
}

/**
 * Número, grupos das Organizações que o operador pode ler (`podeLer`), grupos aguardando configuração
 * (só para quem configura grupos em alguma Organização) e kits em andamento.
 */
export async function visaoGeral(
  deps: WhatsappAdminDeps,
  permissoes: PermissoesWhatsapp,
  acesso: { podeLer: (organizationId: string) => Promise<boolean>; gravarSessao: boolean },
): Promise<GruposWhatsappVisaoGeral> {
  const { sessao, numero } = await numeroAtual(deps, { gravar: acesso.gravarSessao });
  const { todas, interna } = await organizacoes(deps.store);
  const conhecidos = new Set<string>();
  const porOrg = await Promise.all(
    todas.map(async (org) => {
      const [grupos, kits] = await Promise.all([
        deps.store.listGruposWhatsapp(org.id).catch(() => []),
        org.ativa ? deps.store.listKitsWhatsapp(org.id, 10).catch(() => []) : Promise.resolve([]),
      ]);
      for (const g of grupos) conhecidos.add(g.wahaGroupId);
      if (!(await acesso.podeLer(org.id))) return { resumos: [] as GrupoAreaResumo[], kitsEmAndamento: [] };
      const kitsEmAndamento = kits.filter((k) => k.status === "em_andamento");
      if (!org.ativa || grupos.length === 0) return { resumos: [] as GrupoAreaResumo[], kitsEmAndamento };
      const dados = await dadosDaOrganizacao(deps, org, interna, sessao, { reconhecimento: false });
      const resumos = await Promise.all(
        grupos.map(async (g) => resumoDoGrupo(dados, g, await participantesClassificados(deps.store, dados, g))),
      );
      return { resumos, kitsEmAndamento };
    }),
  );
  const configura = permissoes.todasOrganizacoes || permissoes.organizacoes.length > 0;
  const { aguardando, erroAoVivo } = configura
    ? await gruposAguardando(deps, sessao, conhecidos)
    : { aguardando: [], erroAoVivo: null };
  return {
    numero,
    grupos: porOrg.flatMap((p) => p.resumos).sort(ordemGrupos),
    aguardando,
    erroAoVivo,
    kitsEmAndamento: porOrg.flatMap((p) => p.kitsEmAndamento).map(paraKit),
    permissoes,
  };
}

/** Grupos de Área de uma Organização (governança, destino de rotina, Playground). */
export async function gruposDaOrganizacao(deps: WhatsappAdminDeps, organizationId: string): Promise<GrupoAreaResumo[]> {
  const org = await deps.store.getOrganizacao(organizationId);
  if (!org) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
  const grupos = await deps.store.listGruposWhatsapp(org.id);
  if (grupos.length === 0) return [];
  const [{ interna }, sessao] = await Promise.all([organizacoes(deps.store), numeroDaMaxima(deps.store)]);
  const dados = await dadosDaOrganizacao(deps, org, interna, sessao, { reconhecimento: false });
  const resumos = await Promise.all(grupos.map(async (g) => resumoDoGrupo(dados, g, await participantesClassificados(deps.store, dados, g))));
  return resumos.sort(ordemGrupos);
}

/** Detalhe do grupo com os participantes e a situação de cada um. */
export async function detalheDoGrupo(deps: WhatsappAdminDeps, organizationId: string, grupoId: string): Promise<GrupoAreaDetalhe> {
  const { org, grupo } = await grupoDaOrganizacao(deps.store, organizationId, grupoId);
  return detalheDe(deps, org, grupo);
}

async function detalheDe(deps: WhatsappAdminDeps, org: OrganizacaoRecord, grupo: GrupoWhatsappRecord): Promise<GrupoAreaDetalhe> {
  const [{ interna }, sessao] = await Promise.all([organizacoes(deps.store), numeroDaMaxima(deps.store)]);
  const dados = await dadosDaOrganizacao(deps, org, interna, sessao, { reconhecimento: true });
  const participantes = await participantesClassificados(deps.store, dados, grupo);
  return {
    grupo: resumoDoGrupo(dados, grupo, participantes),
    participantes,
    participantesAtualizadosEm: grupo.participantesAtualizadosEm,
    conversaId: dados.atividade.get(grupo.wahaGroupId)?.conversaId ?? null,
  };
}

/** Relê os participantes no WhatsApp e devolve o detalhe atualizado. */
export async function sincronizarGrupo(deps: WhatsappAdminDeps, organizationId: string, grupoId: string): Promise<GrupoAreaDetalhe> {
  const { org, grupo } = await grupoParaAgir(deps.store, organizationId, grupoId);
  const atualizado = await noProvedor("Não foi possível ler os participantes do grupo", () => sincronizarParticipantesDoGrupo(deps, grupo));
  return detalheDe(deps, org, atualizado);
}

// ---------------------------------------------------------------------------
// Configuração do grupo
// ---------------------------------------------------------------------------
export interface ConfigurarGrupoInput {
  organizationId: string;
  unidadeId?: string | null | undefined;
  nome?: string | undefined;
  areas: string[];
  todasAreas: boolean;
  nivelNaoCadastrado: number;
  apresentar: boolean;
}

/** `aviso`: a configuração foi salva e falta algo para o Max atender no grupo. */
export type GrupoAreaConfigurado = GrupoAreaResumo & { aviso?: string };

/** Texto com que o Max se apresenta num grupo recém-configurado. */
export function textoApresentacao(areasNomes: readonly string[] | null): string {
  const tema = areasNomes && areasNomes.length > 0 ? `sobre ${listaNatural(areasNomes)}` : "sobre todas as áreas";
  return [
    `Olá! Eu sou o Max, o assistente da Máxima. Neste grupo eu respondo ${tema}.`,
    "",
    'Para falar comigo, me marque (@Max), comece a mensagem com "Max, …" ou responda a uma mensagem minha.',
    "Áudio: mande o áudio e depois me marque.",
    "Assunto pessoal (salário, saúde, férias…) eu trato no privado, com quem tem cadastro.",
  ].join("\n");
}

/** Descrição padrão dos grupos criados pelo kit. */
export function descricaoDoGrupo(organizacaoNome: string): string {
  return cortar(
    `Grupo de ${organizacaoNome} com o Max, o assistente da Máxima. Para chamar o Max: marque @Max, comece com "Max, …" ou responda a uma mensagem dele.`,
    500,
  );
}

/** O correlationId faz a resposta à apresentação chamar o Max sem contar como chamada. */
async function apresentarNoGrupo(
  deps: WhatsappAdminDeps,
  grupo: GrupoWhatsappRecord,
  areas: readonly AreaGrupo[],
  credencial: CredencialOperador | null,
): Promise<{ grupo: GrupoWhatsappRecord; resultado: ResultadoDoPorteiro["tipo"] }> {
  const texto = textoApresentacao(grupo.todasAreas ? null : grupo.areas.map((id) => areas.find((a) => a.id === id)?.nome ?? id));
  const comum = {
    organizationId: grupo.organizationId,
    destino: { tipo: "grupo", grupoId: grupo.id },
    conteudo: { texto },
    sensivel: temDadoSensivel(texto),
    nivelMinimo: 0,
    chaveIdempotencia: `apresentacao:${grupo.id}`,
    correlationId: `${PREFIXO_CORRELACAO_APRESENTACAO}${grupo.id}`,
  } satisfies Partial<PedidoDeEnvio>;
  const resultado = credencial
    ? await deps.porteiro.enviarComoOperador(credencial, { ...comum, classe: "operador_manual", origem: "admin:whatsapp-apresentacao" })
    : await deps.porteiro.enviar({ ...comum, classe: "aviso_sistema", origem: "aviso:apresentacao" });
  if (resultado.tipo !== "enviado") return { grupo, resultado: resultado.tipo };
  const apresentado = await deps.store.updateGrupoWhatsapp(grupo.organizationId, grupo.id, { apresentacaoEnviadaEm: deps.now().toISOString() });
  return { grupo: apresentado, resultado: "enviado" };
}

function validarAreas(areas: readonly string[], todasAreas: boolean, validas: readonly AreaGrupo[]): string[] {
  if (todasAreas) return [];
  const unicas = [...new Set(areas.map((a) => a.trim()).filter(Boolean))];
  const fora = unicas.filter((a) => !validas.some((v) => v.id === a));
  if (fora.length > 0) throw new GovernanceError("ENTRADA_INVALIDA", `Área fora da equipe desta Organização: ${fora.join(", ")}.`);
  if (unicas.length === 0) throw new GovernanceError("ENTRADA_INVALIDA", "Escolha ao menos uma Área ou marque Todas.");
  return unicas;
}

/**
 * Configura um grupo em que o número está (cria o registro, se for novo) ou muda a configuração.
 * Na primeira configuração o Max se apresenta, se pedido.
 */
export async function configurarGrupo(
  deps: WhatsappAdminDeps,
  wahaGroupId: string,
  input: ConfigurarGrupoInput,
  ator: string,
  /** De quem configura. `null` = sem operador identificado (desenvolvimento). */
  credencial: CredencialOperador | null,
): Promise<GrupoAreaConfigurado> {
  if (!WAHA_GROUP_RE.test(wahaGroupId)) {
    throw new GovernanceError("ENTRADA_INVALIDA", "Grupo do WhatsApp inválido (esperado o id terminado em @g.us).");
  }
  const org = await organizacaoAtiva(deps.store, input.organizationId);
  const validas = await areasDaOrganizacao(deps, org.id);
  const areas = validarAreas(input.areas, input.todasAreas, validas);
  const existente = await deps.store.findGrupoByWahaGroupId(wahaGroupId);
  let grupo: GrupoWhatsappRecord;
  let primeira: boolean;
  if (existente) {
    if (existente.organizationId !== org.id) {
      const outra = await deps.store.getOrganizacao(existente.organizationId).catch(() => null);
      throw new GovernanceError(
        "CONFLITO",
        `Este grupo está configurado em ${outra?.nome ?? "outra Organização"}. Tire a configuração lá antes de trocar a Organização.`,
      );
    }
    primeira = existente.configuradoEm === null;
    grupo = await deps.store.updateGrupoWhatsapp(org.id, existente.id, {
      areas,
      todasAreas: input.todasAreas,
      nivelNaoCadastrado: input.nivelNaoCadastrado,
      ...(input.unidadeId !== undefined ? { unidadeId: input.unidadeId } : {}),
      ...(input.nome ? { nome: input.nome } : {}),
      configuradoPor: ator,
    });
  } else {
    const sessao = await numeroDaMaxima(deps.store);
    if (!sessao) throw new GovernanceError("CONFLITO", "Registre o Número da Máxima antes de configurar grupos.");
    const aoVivo = deps.driver.getGroupInfo
      ? await deps.driver.getGroupInfo(sessao.sessionName, wahaGroupId).catch(() => null)
      : null;
    primeira = true;
    grupo = await deps.store.registrarGrupoWhatsapp(org.id, {
      wahaGroupId,
      nome: cortar((input.nome ?? aoVivo?.subject ?? "").trim() || wahaGroupId, 160),
      sessionId: sessao.sessionName,
      unidadeId: input.unidadeId ?? null,
      areas,
      todasAreas: input.todasAreas,
      nivelNaoCadastrado: input.nivelNaoCadastrado,
      configuradoPor: ator,
    });
  }
  await deps.store
    .appendAuditLog(org.id, {
      correlationId: `whatsapp:grupo:${grupo.id}`,
      eventType: "whatsapp.grupo_configurado",
      payload: {
        grupoId: grupo.id,
        wahaGroupId: mascararContato(wahaGroupId),
        areas,
        todasAreas: input.todasAreas,
        nivelNaoCadastrado: input.nivelNaoCadastrado,
        unidadeId: grupo.unidadeId,
        por: ator,
      },
    })
    .catch(() => undefined);
  if (!(await numeroAtende(deps.store, grupo))) {
    return { ...(await detalheDe(deps, org, grupo)).grupo, aviso: `Configuração salva, mas o Max não atende neste grupo. ${recusaDoNumeroDoGrupo(grupo.nome)}` };
  }
  // Participantes ao vivo e se o número é administrador (melhor esforço: o número pode estar fora).
  grupo = await sincronizarParticipantesDoGrupo(deps, grupo).catch(() => grupo);
  if (input.apresentar && primeira && grupo.apresentacaoEnviadaEm === null && grupo.ativo) {
    grupo = (await apresentarNoGrupo(deps, grupo, validas, credencial).catch(() => null))?.grupo ?? grupo;
  }
  return (await detalheDe(deps, org, grupo)).grupo;
}

/** Pausar ou retomar o Max no grupo, ou renomear o grupo na plataforma. */
export async function atualizarGrupo(
  deps: WhatsappAdminDeps,
  organizationId: string,
  grupoId: string,
  patch: { ativo?: boolean | undefined; nome?: string | undefined },
  ator: string,
): Promise<GrupoAreaResumo> {
  const { org, grupo } = await grupoDaOrganizacao(deps.store, organizationId, grupoId);
  const atualizado = await deps.store.updateGrupoWhatsapp(org.id, grupo.id, {
    ...(patch.ativo !== undefined ? { ativo: patch.ativo } : {}),
    ...(patch.nome !== undefined ? { nome: patch.nome } : {}),
  });
  if (patch.ativo !== undefined && patch.ativo !== grupo.ativo) {
    await deps.store
      .appendAuditLog(org.id, {
        correlationId: `whatsapp:grupo:${grupo.id}`,
        eventType: patch.ativo ? "whatsapp.grupo_retomado" : "whatsapp.grupo_pausado",
        payload: { grupoId: grupo.id, wahaGroupId: mascararContato(grupo.wahaGroupId), por: ator },
      })
      .catch(() => undefined);
  }
  return (await detalheDe(deps, org, atualizado)).grupo;
}

/** Tira a configuração: o Max fica em silêncio no grupo; o grupo continua no WhatsApp. */
export async function tirarConfiguracao(deps: WhatsappAdminDeps, organizationId: string, grupoId: string, ator: string): Promise<void> {
  const { org, grupo } = await grupoDaOrganizacao(deps.store, organizationId, grupoId);
  await deps.store.deleteGrupoWhatsapp(org.id, grupo.id);
  await deps.store
    .appendAuditLog(org.id, {
      correlationId: `whatsapp:grupo:${grupo.id}`,
      eventType: "whatsapp.grupo_configuracao_removida",
      payload: { grupoId: grupo.id, wahaGroupId: mascararContato(grupo.wahaGroupId), nome: grupo.nome, por: ator },
    })
    .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Membros e convite
// ---------------------------------------------------------------------------
function exigirNumeroAdmin(grupo: GrupoWhatsappRecord): void {
  if (!grupo.numeroEAdmin) {
    throw new GovernanceError(
      "CONFLITO",
      "O Número da Máxima não é administrador deste grupo: peça a um administrador para promovê-lo, ou mude os membros pelo WhatsApp.",
    );
  }
}

export async function linkDeConvite(deps: WhatsappAdminDeps, organizationId: string, grupoId: string): Promise<string> {
  const { grupo } = await grupoParaAgir(deps.store, organizationId, grupoId);
  exigirNumeroAdmin(grupo);
  const { getGroupInviteLink } = deps.driver;
  if (!getGroupInviteLink) throw new GovernanceError("CONFLITO", "O provedor de WhatsApp configurado não gera link de convite.");
  return noProvedor("Não foi possível gerar o link de convite", () =>
    getGroupInviteLink.call(deps.driver, grupo.sessionId, grupo.wahaGroupId),
  );
}

/** Adiciona e remove pessoas (o número precisa ser administrador do grupo). */
export async function atualizarMembros(
  deps: WhatsappAdminDeps,
  organizationId: string,
  grupoId: string,
  pedido: { adicionar: readonly string[]; remover: readonly string[] },
  ator: string,
): Promise<AtualizarMembrosResultado> {
  const { org, grupo } = await grupoParaAgir(deps.store, organizationId, grupoId);
  exigirNumeroAdmin(grupo);
  const { updateGroupParticipants, getGroupInviteLink } = deps.driver;
  if (!updateGroupParticipants) throw new GovernanceError("CONFLITO", "O provedor de WhatsApp configurado não altera os membros dos grupos.");
  const adicionar = [...new Set(pedido.adicionar.map(digitos).filter((t) => t.length >= 10))];
  const remover = [...new Set(pedido.remover.map(digitos).filter((t) => t.length >= 10))];
  if (adicionar.length + remover.length === 0) throw new GovernanceError("ENTRADA_INVALIDA", "Informe telefones com DDI e DDD.");
  const resultado: AtualizarMembrosResultado = { adicionados: [], removidos: [], naoAdicionados: [], conviteUrl: null };
  if (adicionar.length > 0) {
    const r = await noProvedor("Não foi possível adicionar as pessoas", () =>
      updateGroupParticipants.call(deps.driver, grupo.sessionId, grupo.wahaGroupId, "add", adicionar),
    );
    for (const t of adicionar) {
      const item = r.find((x) => mesmoTelefone(x.participant, t));
      if (item && (item.outcome === "ok" || item.outcome === "already")) resultado.adicionados.push(t);
      else resultado.naoAdicionados.push(t);
    }
  }
  if (remover.length > 0) {
    const presentes = await deps.store.listParticipantesGrupo(org.id, grupo.id).catch(() => []);
    const alvos = new Map(remover.map((t) => [presentes.find((p) => mesmoTelefone(p.telefone, t))?.participante ?? t, t]));
    const r = await noProvedor("Não foi possível remover as pessoas", () =>
      updateGroupParticipants.call(deps.driver, grupo.sessionId, grupo.wahaGroupId, "remove", [...alvos.keys()]),
    );
    for (const item of r) {
      const telefone = alvos.get(item.participant);
      if (telefone && (item.outcome === "ok" || item.outcome === "not_found")) resultado.removidos.push(telefone);
    }
  }
  if (resultado.naoAdicionados.length > 0 && getGroupInviteLink) {
    resultado.conviteUrl = await getGroupInviteLink.call(deps.driver, grupo.sessionId, grupo.wahaGroupId).catch(() => null);
  }
  await sincronizarParticipantesDoGrupo(deps, grupo).catch(() => grupo);
  await deps.store
    .appendAuditLog(org.id, {
      correlationId: `whatsapp:grupo:${grupo.id}`,
      eventType: "whatsapp.grupo_membros",
      payload: {
        grupoId: grupo.id,
        adicionados: resultado.adicionados.length,
        removidos: resultado.removidos.length,
        naoAdicionados: resultado.naoAdicionados.length,
        por: ator,
      },
    })
    .catch(() => undefined);
  return resultado;
}

// ---------------------------------------------------------------------------
// Pessoa desativada: sair dos grupos
// ---------------------------------------------------------------------------
/** Grupos em que o telefone da pessoa está, nas Organizações que o operador pode ler. */
export async function gruposDaPessoa(
  deps: WhatsappAdminDeps,
  usuario: UsuarioRecord,
  podeLer: (organizationId: string) => Promise<boolean>,
): Promise<GrupoDaPessoa[]> {
  const telefone = digitos(usuario.telefoneWhatsapp);
  if (telefone.length < 10) return [];
  const { todas } = await organizacoes(deps.store);
  const porOrg = await Promise.all(
    todas.map(async (org) => {
      if (!(await podeLer(org.id))) return [];
      const participacoes = await deps.store.listParticipacoesPorTelefone(org.id, telefone).catch(() => []);
      if (participacoes.length === 0) return [];
      const grupos = await deps.store.listGruposWhatsapp(org.id).catch(() => []);
      const vistos = new Set<string>();
      return participacoes.flatMap((p): GrupoDaPessoa[] => {
        const g = grupos.find((x) => x.id === p.grupoId);
        if (!g || vistos.has(g.id)) return [];
        vistos.add(g.id);
        return [
          {
            grupoId: g.id,
            organizationId: org.id,
            organizationNome: org.nome,
            nome: g.nome,
            wahaGroupId: g.wahaGroupId,
            podeRemover: g.numeroEAdmin,
          },
        ];
      });
    }),
  );
  return porOrg
    .flat()
    .sort((a, b) => a.organizationNome.localeCompare(b.organizationNome, "pt-BR") || a.nome.localeCompare(b.nome, "pt-BR"));
}

/** Remove a pessoa dos grupos escolhidos (onde o número é administrador). */
export async function removerDosGrupos(
  deps: WhatsappAdminDeps,
  usuario: UsuarioRecord,
  alvos: readonly { organizationId: string; grupoId: string }[],
  ator: string,
): Promise<RemoverDosGruposResultado> {
  const telefone = digitos(usuario.telefoneWhatsapp);
  const resultado: RemoverDosGruposResultado = { removidos: [], falhas: [] };
  const { updateGroupParticipants } = deps.driver;
  for (const alvo of alvos) {
    const grupo = (await deps.store.listGruposWhatsapp(alvo.organizationId).catch(() => [])).find((g) => g.id === alvo.grupoId);
    if (!grupo) {
      resultado.falhas.push({ grupoId: alvo.grupoId, nome: "Grupo não encontrado", erro: "Grupo não encontrado." });
      continue;
    }
    if (!grupo.numeroEAdmin || !updateGroupParticipants) {
      resultado.falhas.push({
        grupoId: grupo.id,
        nome: grupo.nome,
        erro: "O Número da Máxima não é administrador deste grupo: remova a pessoa pelo WhatsApp.",
      });
      continue;
    }
    const participacao = (await deps.store.listParticipacoesPorTelefone(alvo.organizationId, telefone).catch(() => [])).find(
      (p) => p.grupoId === grupo.id,
    );
    if (!participacao) {
      resultado.removidos.push({ grupoId: grupo.id, nome: grupo.nome });
      continue;
    }
    if (!(await numeroAtende(deps.store, grupo))) {
      resultado.falhas.push({ grupoId: grupo.id, nome: grupo.nome, erro: recusaDoNumeroDoGrupo(grupo.nome) });
      continue;
    }
    try {
      const [r] = await updateGroupParticipants.call(deps.driver, grupo.sessionId, grupo.wahaGroupId, "remove", [participacao.participante]);
      if (r && (r.outcome === "ok" || r.outcome === "not_found")) {
        await deps.store
          .aplicarParticipantesGrupo(alvo.organizationId, grupo.id, "remove", [
            { participante: participacao.participante, telefone: participacao.telefone },
          ])
          .catch(() => undefined);
        resultado.removidos.push({ grupoId: grupo.id, nome: grupo.nome });
        await deps.store
          .appendAuditLog(alvo.organizationId, {
            correlationId: `whatsapp:grupo:${grupo.id}`,
            eventType: "whatsapp.pessoa_removida_do_grupo",
            payload: { grupoId: grupo.id, usuarioId: usuario.id, por: ator },
          })
          .catch(() => undefined);
      } else {
        resultado.falhas.push({ grupoId: grupo.id, nome: grupo.nome, erro: `O WhatsApp recusou a remoção (código ${r?.status ?? "desconhecido"}).` });
      }
    } catch (error) {
      resultado.falhas.push({ grupoId: grupo.id, nome: grupo.nome, erro: mensagemSegura(error) });
    }
  }
  return resultado;
}

// ---------------------------------------------------------------------------
// Kit sugerido
// ---------------------------------------------------------------------------
/** Kit sugerido: Geral + um grupo por Área, com os membros já marcados. */
export async function sugerirKit(
  deps: WhatsappAdminDeps,
  organizationId: string,
  unidadeId: string | null,
  operadorUsuarioId: string | null,
): Promise<SugestaoKit> {
  const org = await organizacaoAtiva(deps.store, organizationId);
  const [unidades, areas, grupos, { interna }, { numero }] = await Promise.all([
    deps.store.listUnidades(org.id),
    areasDaOrganizacao(deps, org.id),
    deps.store.listGruposWhatsapp(org.id),
    organizacoes(deps.store),
    numeroAtual(deps, { gravar: false }),
  ]);
  const unidade = unidadeId ? unidades.find((u) => u.id === unidadeId) : null;
  if (unidadeId && !unidade) throw new GovernanceError("NAO_ENCONTRADO", "Unidade não encontrada nesta Organização.");
  const existentes = grupos.filter((g) => g.ativo && g.configuradoEm !== null && (g.unidadeId ?? null) === (unidade?.id ?? null));
  const base = [org.nome, unidade?.nome].filter(Boolean).join(" · ");
  const nome = (rotulo: string) => cortar(`${base} · ${rotulo}`, NOME_GRUPO_WHATSAPP_MAX);

  const membros: MembroSugerido[] = [];
  const vistos = new IndiceTelefone<true>();
  const adicionar = (telefone: string, pessoa: string, origem: MembroSugerido["origem"], marcado: boolean) => {
    const d = digitos(telefone);
    if (d.length < 10 || vistos.achar(d)) return;
    vistos.adicionar(d, true);
    membros.push({ telefone: d, nome: pessoa, origem, marcado });
  };
  for (const u of await deps.store.listUsuarios(org.id)) if (u.ativo) adicionar(u.telefoneWhatsapp, u.nome, "cadastrado", true);
  if (interna && interna.id !== org.id) {
    const daMaxima = (await deps.store.listUsuarios(interna.id)).filter((u) => u.ativo);
    const comCarteira = new Set(
      (await deps.store.listCarteirasDaOrg(interna.id).catch(() => []))
        .filter((c) => c.targetOrganizationId === org.id)
        .map((c) => c.usuarioId),
    );
    for (const u of daMaxima) if (comCarteira.has(u.id)) adicionar(u.telefoneWhatsapp, u.nome, "clc", true);
    const eu = operadorUsuarioId ? daMaxima.find((u) => u.id === operadorUsuarioId) : undefined;
    if (eu) adicionar(eu.telefoneWhatsapp, eu.nome, "equipe_maxima", true);
  }

  return {
    organizationId: org.id,
    organizacaoNome: org.nome,
    unidadeId: unidade?.id ?? null,
    unidadeNome: unidade?.nome ?? null,
    grupos: [
      { nome: nome("Geral"), areas: [], todasAreas: true, rotulo: "Geral", jaExiste: existentes.some((g) => g.todasAreas) },
      ...areas.map((a) => ({
        nome: nome(a.nome),
        areas: [a.id],
        todasAreas: false,
        rotulo: a.nome,
        jaExiste: existentes.some((g) => !g.todasAreas && g.areas.includes(a.id)),
      })),
    ],
    membros,
    numeroConectado: numero.conectado,
  };
}

export interface CriarKitInput {
  unidadeId?: string | null | undefined;
  nivelNaoCadastrado: number;
  grupos: readonly { nome: string; areas: readonly string[]; todasAreas: boolean; membros: readonly string[] }[];
  administradores: readonly string[];
}

/** Registra o kit; a criação dos grupos segue em segundo plano (`avancarKit`). */
export async function criarKit(
  deps: WhatsappAdminDeps,
  organizationId: string,
  input: CriarKitInput,
  solicitadoPor: string,
): Promise<KitWhatsappRecord> {
  const org = await organizacaoAtiva(deps.store, organizationId);
  const { numero } = await numeroAtual(deps, { gravar: true });
  if (!numero.configurado) throw new GovernanceError("CONFLITO", "Registre e conecte o Número da Máxima antes de criar grupos.");
  if (!numero.conectado) throw new GovernanceError("CONFLITO", "Conecte o Número da Máxima antes de criar grupos.");
  if (!deps.driver.createGroup) throw new GovernanceError("CONFLITO", "O provedor de WhatsApp configurado não cria grupos.");
  const validas = await areasDaOrganizacao(deps, org.id);
  const nomes = new Set<string>();
  const itens: KitItem[] = input.grupos.map((g) => {
    const nome = g.nome.trim();
    const chave = nome.toLocaleLowerCase("pt-BR");
    if (nomes.has(chave)) throw new GovernanceError("ENTRADA_INVALIDA", `Dois grupos do kit têm o nome "${nome}".`);
    nomes.add(chave);
    const membros = [...new Set(g.membros.map(digitos).filter((t) => t.length >= 10))];
    if (membros.length === 0) {
      throw new GovernanceError("ENTRADA_INVALIDA", `O grupo "${nome}" precisa de ao menos uma pessoa além do Max.`);
    }
    return {
      nome,
      areas: validarAreas(g.areas, g.todasAreas, validas),
      todasAreas: g.todasAreas,
      membros,
      status: "pendente",
      wahaGroupId: null,
      grupoId: null,
      conviteUrl: null,
      naoAdicionados: [],
      erro: null,
    };
  });
  const emAndamento = (await deps.store.listKitsWhatsapp(org.id, 10).catch(() => [])).find((k) => k.status === "em_andamento");
  if (emAndamento) throw new GovernanceError("CONFLITO", "Já há um kit criando grupos nesta Organização. Aguarde ele terminar.");
  const kit = await deps.store.criarKitWhatsapp(org.id, {
    unidadeId: input.unidadeId ?? null,
    nivelNaoCadastrado: input.nivelNaoCadastrado,
    administradores: [...new Set(input.administradores.map(digitos).filter((t) => t.length >= 10))],
    solicitadoPor,
    itens,
  });
  return kit;
}

function statusFinal(itens: readonly KitItem[]): KitStatus {
  const criados = itens.filter((i) => i.status === "criado").length;
  if (criados === itens.length) return "concluido";
  return criados === 0 ? "falhou" : "concluido_com_falhas";
}

/** Cria no WhatsApp e configura um grupo do kit. Falhas depois da criação viram aviso. */
async function processarItem(deps: WhatsappAdminDeps, kit: KitWhatsappRecord, indice: number): Promise<KitItem> {
  const item = kit.itens[indice]!;
  if (item.status === "criando" && !item.wahaGroupId) {
    return { ...item, status: "falhou", erro: "A criação foi interrompida. Confira no WhatsApp se o grupo existe antes de criar de novo." };
  }
  const org = await deps.store.getOrganizacao(kit.organizationId);
  const sessao = await numeroDaMaxima(deps.store);
  if (!org) return { ...item, status: "falhou", erro: "Organização não encontrada." };
  if (!sessao) return { ...item, status: "falhou", erro: "O Número da Máxima não está configurado." };
  const marcar = (patch: Partial<KitItem>) =>
    deps.store.atualizarKitWhatsapp(kit.organizationId, kit.id, {
      itens: kit.itens.map((i, n) => (n === indice ? { ...i, ...patch } : i)),
    });

  let wahaGroupId = item.wahaGroupId;
  if (!wahaGroupId) {
    const { createGroup } = deps.driver;
    if (!createGroup) return { ...item, status: "falhou", erro: "O provedor de WhatsApp configurado não cria grupos." };
    // "criando" antes de chamar o WhatsApp: uma execução interrompida nunca cria o grupo duas vezes.
    await marcar({ status: "criando" });
    try {
      const meta = await createGroup.call(deps.driver, sessao.sessionName, {
        subject: item.nome,
        participants: item.membros,
        description: descricaoDoGrupo(org.nome),
      });
      wahaGroupId = meta.id;
    } catch (error) {
      return { ...item, status: "falhou", erro: mensagemSegura(error) };
    }
    await marcar({ status: "criando", wahaGroupId });
  }

  let grupo = await deps.store.findGrupoByWahaGroupId(wahaGroupId).catch(() => null);
  try {
    if (!grupo) {
      grupo = await deps.store.registrarGrupoWhatsapp(kit.organizationId, {
        wahaGroupId,
        nome: item.nome,
        sessionId: sessao.sessionName,
        unidadeId: kit.unidadeId,
        areas: item.todasAreas ? [] : item.areas,
        todasAreas: item.todasAreas,
        nivelNaoCadastrado: kit.nivelNaoCadastrado,
        numeroEAdmin: true,
        configuradoPor: kit.solicitadoPor,
      });
    }
  } catch (error) {
    return {
      ...item,
      status: "falhou",
      wahaGroupId,
      erro: `O grupo foi criado no WhatsApp, mas não foi configurado na plataforma: ${mensagemSegura(error)}`,
    };
  }

  const avisos: string[] = [];
  const { updateGroupSetting, updateGroupPicture, updateGroupParticipants, getGroupInviteLink } = deps.driver;
  // Só administradores editam os dados do grupo.
  if (updateGroupSetting) {
    await updateGroupSetting.call(deps.driver, sessao.sessionName, wahaGroupId, "locked").catch(() => avisos.push("as permissões"));
  }
  const logo = deps.logoUrl && ehUrlDeMidiaPublica(deps.logoUrl) ? deps.logoUrl : null;
  if (logo && updateGroupPicture) {
    await updateGroupPicture.call(deps.driver, sessao.sessionName, wahaGroupId, logo).catch(() => avisos.push("a foto"));
  }
  grupo = await sincronizarParticipantesDoGrupo(deps, grupo).catch(() => grupo!);
  let presentes = await deps.store.listParticipantesGrupo(kit.organizationId, grupo.id).catch(() => []);
  const promover = presentes.filter((p) => p.papel === "membro" && kit.administradores.some((t) => mesmoTelefone(p.telefone, t)));
  if (promover.length > 0 && updateGroupParticipants) {
    try {
      const r = await updateGroupParticipants.call(
        deps.driver,
        sessao.sessionName,
        wahaGroupId,
        "promote",
        promover.map((p) => p.participante),
      );
      const ok = promover.filter((p) => r.some((x) => x.participant === p.participante && x.outcome === "ok"));
      if (ok.length > 0) {
        await deps.store.aplicarParticipantesGrupo(
          kit.organizationId,
          grupo.id,
          "promote",
          ok.map((p) => ({ participante: p.participante, telefone: p.telefone, nome: p.nome, papel: "admin" as const })),
        );
        presentes = await deps.store.listParticipantesGrupo(kit.organizationId, grupo.id).catch(() => presentes);
      }
      if (ok.length < promover.length) avisos.push("os administradores");
    } catch {
      avisos.push("os administradores");
    }
  }
  const naoAdicionados = item.membros.filter((t) => !presentes.some((p) => mesmoTelefone(p.telefone, t)));
  let conviteUrl: string | null = null;
  if (naoAdicionados.length > 0 && getGroupInviteLink) {
    conviteUrl = await getGroupInviteLink.call(deps.driver, sessao.sessionName, wahaGroupId).catch(() => null);
  }
  if (grupo.apresentacaoEnviadaEm === null) {
    const areas = await areasDaOrganizacao(deps, kit.organizationId).catch(() => []);
    const apresentacao = await apresentarNoGrupo(deps, grupo, areas, null).catch(() => null);
    if (apresentacao) grupo = apresentacao.grupo;
    // Fora do horário permitido ela sai sozinha depois.
    if (apresentacao?.resultado !== "enviado" && apresentacao?.resultado !== "adiado") avisos.push("a apresentação do Max");
  }
  return {
    ...item,
    status: "criado",
    wahaGroupId,
    grupoId: grupo.id,
    conviteUrl,
    naoAdicionados,
    erro: avisos.length > 0 ? `Grupo criado, mas não foi possível ajustar ${listaNatural(avisos)}.` : null,
  };
}

/**
 * Faz o kit andar: cria o próximo grupo pendente quando o intervalo já passou. Com
 * `orcamentoMs`, segue criando (esperando o intervalo) enquanto couber no tempo; sem ele, cria
 * no máximo um grupo. Uma execução por vez (reserva no banco).
 */
export async function avancarKit(
  deps: WhatsappAdminDeps,
  organizationId: string,
  kitId: string,
  opcoes: { orcamentoMs?: number } = {},
): Promise<KitWhatsappRecord | null> {
  const inicio = Date.now();
  const orcamento = Math.max(0, opcoes.orcamentoMs ?? 0);
  const intervalo = Math.max(0, deps.intervaloKitMs ?? INTERVALO_KIT_MS);
  for (;;) {
    const atual = await deps.store.getKitWhatsapp(organizationId, kitId);
    if (!atual || atual.status !== "em_andamento") return atual;
    const espera = atual.proximoEm ? Date.parse(atual.proximoEm) - deps.now().getTime() : 0;
    if (espera > 0) {
      if (espera > orcamento - (Date.now() - inicio)) return atual;
      await dormir(espera);
    }
    const kit = await deps.store.reivindicarKitWhatsapp(
      organizationId,
      kitId,
      new Date(deps.now().getTime() + RESERVA_KIT_MS).toISOString(),
    );
    if (!kit) return deps.store.getKitWhatsapp(organizationId, kitId);
    const indice = kit.itens.findIndex((i) => i.status === "pendente" || i.status === "criando");
    if (indice < 0) {
      return deps.store.atualizarKitWhatsapp(organizationId, kitId, {
        status: statusFinal(kit.itens),
        processandoAte: null,
        proximoEm: null,
      });
    }
    let item: KitItem;
    try {
      item = await processarItem(deps, kit, indice);
    } catch (error) {
      item = { ...kit.itens[indice]!, status: "falhou", erro: mensagemSegura(error) };
    }
    const itens = kit.itens.map((i, n) => (n === indice ? item : i));
    const resta = itens.some((i) => i.status === "pendente" || i.status === "criando");
    // O fim do kit (mudança de status) é auditado pelo próprio store.
    const salvo = await deps.store.atualizarKitWhatsapp(organizationId, kitId, {
      itens,
      processandoAte: null,
      proximoEm: resta ? new Date(deps.now().getTime() + intervalo).toISOString() : null,
      ...(resta ? {} : { status: statusFinal(itens) }),
    });
    if (!resta || orcamento <= 0 || Date.now() - inicio >= orcamento) return salvo;
  }
}
