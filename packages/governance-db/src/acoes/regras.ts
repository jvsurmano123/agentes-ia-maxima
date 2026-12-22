/**
 * Regras das ações, puras e síncronas. A memória e o Postgres só leem o `Estado` e gravam o `Rascunho`; a
 * decisão é a mesma nos dois.
 */
import { randomUUID } from "node:crypto";
import {
  AcaoDetalheSchema,
  CobrancaAcaoSchema,
  InteracaoPendenteSchema,
  PedidoAcaoSchema,
  PlanoAcaoSchema,
  ProvaAcaoSchema,
  escaladaSuspensa,
  hojeNoFuso,
  mesmaHoraNoProximoDiaUtil,
  tipoProvaCombinada,
  type AcaoDetalhe,
  type AcaoPlano,
  type AcaoRef,
  type CobrancaAcao,
  type InteracaoPendente,
  type MotivoDuvida,
  type PedidoAcao,
  type PlanoAcao,
  type ProvaAcao,
  type ResultadoCobrancaAcao,
} from "@maxima/shared-types";
import type { z } from "zod";
import { GovernanceError } from "../rules.js";
import type { AppendAuditLogInput, UsuarioRecord } from "../types.js";

export const EVENTO_PLANO_ACAO = "plano_acao.evento";
/** Cobranças guardadas no retrato, por ação. */
export const MAX_COBRANCAS_NO_RETRATO = 10;

export type RetratoPlano = PlanoAcao & { versao: number };
export type PessoaDaOrganizacao = Pick<UsuarioRecord, "id" | "nome" | "ativo">;

/** Quem fez. `nome` vai no evento do plano; nos outros registros fica só o id. */
export interface AutorAcoes {
  correlationId: string;
  userId: string | null;
  agentId: string | null;
  nome: string;
}

export interface RegistrosAcoes {
  acoesDetalhe: AcaoDetalhe;
  provasAcao: ProvaAcao;
  solicitacoesAcao: PedidoAcao;
  cobrancasAcao: CobrancaAcao;
  interacoesPendentes: InteracaoPendente;
}
export type TabelaAcoes = keyof RegistrosAcoes;
type Linhas = { [K in TabelaAcoes]: RegistrosAcoes[K][] };

/** O que o banco lê, já com a trava, antes de decidir. */
export interface Consulta {
  planoIds?: readonly string[];
  /** Procura a mesma mensagem ou o mesmo arquivo em qualquer ação da Organização. */
  provaIgual?: { sha256?: string | null; sessao: string; providerMessageId: string };
  /** Traz as cobranças do dia dos planos pedidos. */
  diaDasCobrancas?: string;
  /** Traz estas cobranças e os planos delas. */
  cobrancaIds?: readonly string[];
  interacaoId?: string;
  interacoesDe?: string;
}

export interface Estado extends Linhas {
  planos: RetratoPlano[];
  usuarios: PessoaDaOrganizacao[];
  ultimoCodigoDeAcao: number;
  ultimoCodigoDePedido: number;
}

/** O que gravar, na ordem: linha alterada antes da que toma o lugar dela. */
export interface Rascunho {
  linhas: { [K in TabelaAcoes]: Map<string, RegistrosAcoes[K]> };
  auditoria: AppendAuditLogInput[];
}

const naAcao = (ref: AcaoRef) => (x: AcaoRef) => x.planoId === ref.planoId && x.acaoId === ref.acaoId;
const normalizar = (nome: string) => nome.normalize("NFD").replace(/\p{M}/gu, "").trim().replace(/\s+/g, " ").toLowerCase();
export const acaoAberta = (acao: Pick<AcaoPlano, "status">) => acao.status === "aberta" || acao.status === "em_andamento";
const recusar = (mensagem: string) => new GovernanceError("ENTRADA_INVALIDA", mensagem);

function validar<T>(schema: z.ZodType<T>, valor: unknown): T {
  const r = schema.safeParse(valor);
  // Só o nome do campo: o valor pode ter dado pessoal.
  if (!r.success) throw recusar(`Campo inválido: ${r.error.issues[0]?.path.join(".") || "registro"}.`);
  return r.data;
}

/** Lê um evento de plano. Retrato que esta versão não entende, ou de outra Organização, não vale. */
export function lerRetrato(organizationId: string, planoId: string, versao: unknown, plano: unknown): RetratoPlano | null {
  const lido = PlanoAcaoSchema.safeParse(plano);
  if (typeof versao !== "number" || !lido.success) return null;
  if (lido.data.organizationId !== organizationId || lido.data.id !== planoId) return null;
  return { ...lido.data, versao };
}

/**
 * Dono da ação, sempre por usuário ativo cadastrado. O id anotado pode ter nascido do nome: havendo outra pessoa
 * com o mesmo nome, só vale depois de confirmado. `null` = sem dono confirmado, e ninguém altera nem recebe.
 */
export function donoDaAcao(
  acao: Pick<AcaoPlano, "quem">,
  detalhe: Pick<AcaoDetalhe, "donoId"> | undefined,
  usuarios: readonly PessoaDaOrganizacao[],
): string | null {
  const dono = usuarios.find((u) => u.id === acao.quem.usuarioId);
  if (!dono?.ativo) return null;
  if (detalhe?.donoId === dono.id) return dono.id;
  const nomes = [normalizar(dono.nome), normalizar(acao.quem.nome)];
  return usuarios.some((u) => u.id !== dono.id && nomes.includes(normalizar(u.nome))) ? null : dono.id;
}

/**
 * Dúvidas por regra fixa. `outras` = provas da mesma mensagem ou do mesmo arquivo em qualquer ação, inclusive nesta:
 * o arquivo que o gestor recusou, ou ainda confere, não conclui sozinho quando volta.
 */
export function duvidasDaProva(
  prova: Pick<ProvaAcao, "planoId" | "acaoId" | "tipo" | "mensagemEm">,
  combinada: AcaoDetalhe["tipoProva"],
  planoCriadoEm: string,
  outras: readonly (AcaoRef & Pick<ProvaAcao, "situacao">)[],
): MotivoDuvida[] {
  const duvidas: MotivoDuvida[] = [];
  if (combinada === "indefinido") duvidas.push("tipo_indefinido");
  else if (combinada !== "livre" && combinada !== prova.tipo && !(combinada === "texto" && prova.tipo === "numero")) duvidas.push("tipo_diferente");
  if (outras.some((o) => !naAcao(prova)(o) || o.situacao !== "aceita")) duvidas.push("repetida");
  // A hora da mensagem do WhatsApp vem em segundos inteiros.
  if (Date.parse(prova.mensagemEm) < Math.floor(Date.parse(planoCriadoEm) / 1000) * 1000) duvidas.push("anterior");
  return duvidas;
}

export type NovaProva = AcaoRef &
  Pick<ProvaAcao, "usuarioId" | "tipo" | "sessao" | "providerMessageId" | "mensagemEm"> &
  Partial<Pick<ProvaAcao, "texto" | "sha256" | "arquivoChave" | "mime" | "bytes">> & {
    arquivoStatus?: ProvaAcao["arquivoStatus"];
    /** O modelo só acrescenta dúvida; nunca tira nem reprova. */
    duvidaDoModelo?: boolean;
  };

export type NovoPedidoAcao = AcaoRef & {
  solicitanteId: string;
  /** `null` = sem gestor cadastrado. */
  gestorId: string | null;
  fuso: string;
} & ({ tipo: "prazo"; quando: string } | { tipo: "passar"; paraUsuarioId: string } | { tipo: "prova"; provaId: string });

export type DecisaoPedidoAcao =
  | { ok: true; pedido: PedidoAcao }
  | { ok: false; motivo: "inexistente" | "nao_autorizado" }
  | { ok: false; motivo: "ja_decidido" | "caiu"; pedido: PedidoAcao };

/**
 * Uma mudança em andamento, com a Organização travada. O que for feito aqui é gravado junto, ao fim da função;
 * se ela lançar, nada é gravado.
 */
export class EdicaoAcoes {
  readonly rascunho: Rascunho = {
    linhas: { acoesDetalhe: new Map(), provasAcao: new Map(), solicitacoesAcao: new Map(), cobrancasAcao: new Map(), interacoesPendentes: new Map() },
    auditoria: [],
  };

  constructor(
    private readonly organizationId: string,
    private readonly estado: Estado,
    private readonly consulta: Consulta,
    private readonly autor: AutorAcoes,
    readonly agora: Date,
  ) {
    for (const plano of [...estado.planos].sort((a, b) => a.criadoEm.localeCompare(b.criadoEm) || a.id.localeCompare(b.id))) this.darCodigos(plano);
  }

  // ---- Leitura -------------------------------------------------------------
  get usuarios(): readonly PessoaDaOrganizacao[] {
    return this.estado.usuarios;
  }
  get detalhes(): readonly AcaoDetalhe[] {
    return this.estado.acoesDetalhe;
  }
  plano(planoId: string): RetratoPlano | undefined {
    return this.estado.planos.find((p) => p.id === planoId);
  }
  acao(ref: AcaoRef): AcaoPlano | undefined {
    return this.plano(ref.planoId)?.acoes.find((a) => a.id === ref.acaoId);
  }
  detalhe(ref: AcaoRef): AcaoDetalhe | undefined {
    return this.estado.acoesDetalhe.find(naAcao(ref));
  }
  dono(ref: AcaoRef): string | null {
    const acao = this.acao(ref);
    return acao ? donoDaAcao(acao, this.detalhe(ref), this.estado.usuarios) : null;
  }
  pedidos(ref: AcaoRef): PedidoAcao[] {
    return this.estado.solicitacoesAcao.filter(naAcao(ref));
  }
  provas(ref: AcaoRef): ProvaAcao[] {
    return this.estado.provasAcao.filter(naAcao(ref));
  }

  // ---- Plano ---------------------------------------------------------------
  /** Grava o novo retrato. O plano precisa estar entre os `planoIds` pedidos, mesmo quando é novo. */
  gravarPlano(plano: PlanoAcao, evento: { tipo: string; acaoId?: string; detalhe?: Record<string, unknown> }): RetratoPlano {
    if (!this.plano(plano.id) && !this.consulta.planoIds?.includes(plano.id)) throw recusar("Plano fora desta mudança.");
    const atual = this.plano(plano.id);
    const versao = (atual?.versao ?? 0) + 1;
    // O telefone vem do cadastro. Plano antigo pode trazê-lo: continua legível, mas o retrato novo não o repete.
    const { acoes, ...dados } = validar(PlanoAcaoSchema, plano);
    const retrato: PlanoAcao = { ...dados, acoes: acoes.map(({ quem: { telefone: _telefone, ...quem }, ...acao }) => ({ ...acao, quem })) };
    if (retrato.organizationId !== this.organizationId) throw recusar("Plano de outra Organização.");
    this.auditar(EVENTO_PLANO_ACAO, {
      tipo: evento.tipo,
      planoId: retrato.id,
      versao,
      ...(evento.acaoId ? { acaoId: evento.acaoId } : {}),
      ...(evento.detalhe ? { detalhe: evento.detalhe } : {}),
      por: this.autor.nome,
      plano: retrato,
    });
    const gravado = { ...retrato, versao };
    this.estado.planos = [...this.estado.planos.filter((p) => p.id !== plano.id), gravado];
    this.darCodigos(gravado);
    return gravado;
  }

  /** Uma pessoa autorizada disse de quem é a ação. O retrato já precisa apontar para esse usuário. */
  confirmarDono(ref: AcaoRef, usuarioId: string, porUsuarioId: string): AcaoDetalhe {
    const detalhe = this.exigirAcaoAberta(ref).detalhe;
    if (this.acao(ref)!.quem.usuarioId !== usuarioId || !this.ativo(usuarioId)) throw recusar("O dono confirmado não é o responsável cadastrado da ação.");
    this.auditar("acao.dono_confirmado", { ...so(ref), usuarioId });
    return this.gravar("acoesDetalhe", { ...detalhe, donoId: usuarioId, donoConfirmadoPor: porUsuarioId, donoConfirmadoEm: this.agora.toISOString() });
  }

  // ---- Prova ---------------------------------------------------------------
  /**
   * Guarda a prova com as dúvidas da regra fixa: sem dúvida nasce `aceita`, com dúvida fica `em_analise`. Não
   * conclui a ação: use `provaConclui`. A mesma mensagem, reenviada, devolve a prova que já existe.
   */
  registrarProva(n: NovaProva): { prova: ProvaAcao; nova: boolean } {
    const repetida = this.provas(n).find((p) => p.sessao === n.sessao && p.providerMessageId === n.providerMessageId);
    if (repetida) return { prova: repetida, nova: false };
    const { detalhe } = this.exigirAcaoAberta(n);
    if (!this.ativo(n.usuarioId)) throw new GovernanceError("NAO_AUTORIZADO", "Só usuário ativo da Organização manda prova.");
    const busca = this.consulta.provaIgual;
    if (busca?.sessao !== n.sessao || busca.providerMessageId !== n.providerMessageId || (busca.sha256 ?? null) !== (n.sha256 ?? null)) {
      throw recusar("A mudança precisa pedir `provaIgual` desta mesma prova.");
    }
    const outras = this.estado.provasAcao.filter(
      (p) => (p.sessao === n.sessao && p.providerMessageId === n.providerMessageId) || (n.sha256 && p.sha256 === n.sha256),
    );
    const duvidas = duvidasDaProva(n, detalhe.tipoProva, this.plano(n.planoId)!.criadoEm, outras);
    if (n.duvidaDoModelo) duvidas.push("modelo");
    const guardarAte = new Date(this.agora);
    guardarAte.setUTCFullYear(guardarAte.getUTCFullYear() + 1);
    const prova = this.gravar("provasAcao", {
      ...this.nova(),
      ...so(n),
      usuarioId: n.usuarioId,
      tipo: n.tipo,
      sessao: n.sessao,
      providerMessageId: n.providerMessageId,
      mensagemEm: n.mensagemEm,
      texto: n.texto ?? null,
      sha256: n.sha256 ?? null,
      arquivoChave: n.arquivoChave ?? null,
      arquivoStatus: n.arquivoStatus ?? "sem_arquivo",
      mime: n.mime ?? null,
      bytes: n.bytes ?? null,
      duvidas,
      situacao: duvidas.length > 0 ? "em_analise" : "aceita",
      guardarAte: guardarAte.toISOString(),
    });
    this.auditar("acao.prova_recebida", { ...so(n), provaId: prova.id, usuarioId: n.usuarioId, tipo: n.tipo, duvidas });
    return { prova, nova: true };
  }

  /** O arquivo que estava `pendente` foi guardado. */
  arquivoGuardado(ref: AcaoRef, provaId: string, arquivoChave: string): ProvaAcao {
    const prova = this.provas(ref).find((p) => p.id === provaId);
    if (!prova) throw new GovernanceError("NAO_ENCONTRADO", "Prova não encontrada nesta ação.");
    return this.gravar("provasAcao", { ...prova, arquivoChave, arquivoStatus: "guardado" });
  }

  // ---- Pedido ao gestor ----------------------------------------------------
  /**
   * Abre o pedido; a ação não muda. Pedido igual ainda aberto é devolvido como está. Pedido diferente do mesmo tipo
   * derruba o anterior e herda a suspensão dele: pedir de novo não estica o prazo.
   */
  pedir(n: NovoPedidoAcao): { pedido: PedidoAcao; novo: boolean } {
    const { acao } = this.exigirAcaoAberta(n);
    if (this.dono(n) !== n.solicitanteId) throw new GovernanceError("NAO_AUTORIZADO", "Só o dono da ação faz este pedido.");
    if (n.gestorId !== null && (n.gestorId === n.solicitanteId || !this.ativo(n.gestorId))) throw recusar("O gestor precisa ser outro usuário ativo.");
    let valor: PedidoAcao["valor"];
    if (n.tipo === "prazo") {
      if (n.quando < hojeNoFuso(this.agora, n.fuso)) throw recusar("O novo prazo está no passado.");
      valor = { quando: n.quando };
    } else if (n.tipo === "passar") {
      if (n.paraUsuarioId === n.solicitanteId || !this.ativo(n.paraUsuarioId)) throw recusar("A ação só passa para outro usuário ativo da Organização.");
      valor = { paraUsuarioId: n.paraUsuarioId };
    } else {
      if (this.provas(n).find((p) => p.id === n.provaId)?.situacao !== "em_analise") throw recusar("A prova não está em análise nesta ação.");
      valor = { provaId: n.provaId };
    }
    const aberto = this.pedidos(n).find((p) => p.tipo === n.tipo && p.status === "aberto");
    if (aberto) {
      if (aberto.gestorId === n.gestorId && JSON.stringify(aberto.valor) === JSON.stringify(valor)) return { pedido: aberto, novo: false };
      this.derrubar(aberto, "substituido");
    }
    const suspende = n.tipo === "passar" ? null : mesmaHoraNoProximoDiaUtil(this.agora, n.fuso).toISOString();
    const pedido = this.gravar("solicitacoesAcao", {
      ...this.nova(),
      ...so(n),
      codigo: ++this.estado.ultimoCodigoDePedido,
      tipo: n.tipo,
      solicitanteId: n.solicitanteId,
      gestorId: n.gestorId,
      valor,
      prazoBase: acao.quando,
      status: "aberto",
      suspendeAte: aberto ? aberto.suspendeAte : suspende,
      decididoPor: null,
      decididoEm: null,
      motivo: null,
    });
    this.auditar("acao.pedido_aberto", { ...so(n), pedidoId: pedido.id, tipo: n.tipo, solicitanteId: n.solicitanteId, gestorId: n.gestorId });
    return { pedido, novo: true };
  }

  /**
   * Decide uma única vez. Aceitar confere de novo o dono, o prazo e quem recebe; se algo mudou, o pedido cai. Quem
   * chama confere o nível e, com `ok`, altera o plano nesta mesma edição.
   */
  decidir(codigo: number, d: { por: string; aceita: boolean; motivo?: string; fuso: string }): DecisaoPedidoAcao {
    const pedido = this.estado.solicitacoesAcao.find((p) => p.codigo === codigo);
    if (!pedido) return { ok: false, motivo: "inexistente" };
    if (d.por === pedido.solicitanteId) return { ok: false, motivo: "nao_autorizado" };
    if (pedido.gestorId !== null && (d.por !== pedido.gestorId || !this.ativo(d.por))) return { ok: false, motivo: "nao_autorizado" };
    if (pedido.status !== "aberto") return { ok: false, motivo: "ja_decidido", pedido };
    if (d.aceita) {
      const caiu = this.motivoDaQueda(pedido, d.fuso);
      if (caiu) return { ok: false, motivo: "caiu", pedido: this.derrubar(pedido, caiu) };
    }
    const decidido = this.gravar("solicitacoesAcao", {
      ...pedido,
      status: d.aceita ? "aceito" : "recusado",
      decididoPor: d.por,
      decididoEm: this.agora.toISOString(),
      motivo: d.motivo ?? null,
    });
    const prova = this.estado.provasAcao.find((p) => p.id === pedido.valor.provaId);
    if (prova) this.gravar("provasAcao", { ...prova, situacao: d.aceita ? "aceita" : "recusada" });
    this.auditar("acao.pedido_decidido", { ...so(pedido), pedidoId: pedido.id, tipo: pedido.tipo, status: decidido.status, decididoPor: d.por });
    return { ok: true, pedido: decidido };
  }

  /** Troca quem responde a um pedido aberto. `null` = ele mudou antes. A suspensão da escalada não recomeça. */
  reencaminhar(codigo: number, { de, para }: { de: string | null; para: string | null }): PedidoAcao | null {
    const pedido = this.estado.solicitacoesAcao.find((p) => p.codigo === codigo);
    if (pedido?.status !== "aberto" || pedido.gestorId !== de || de === para) return null;
    if (para !== null && (para === pedido.solicitanteId || !this.ativo(para))) throw recusar("O gestor precisa ser outro usuário ativo.");
    this.auditar("acao.pedido_reencaminhado", { ...so(pedido), pedidoId: pedido.id, tipo: pedido.tipo, de, para });
    return this.gravar("solicitacoesAcao", { ...pedido, gestorId: para });
  }

  escaladaSuspensa(ref: AcaoRef): boolean {
    return escaladaSuspensa(this.estado.solicitacoesAcao, ref, this.agora);
  }

  // ---- Cobrança (usada pelo store) -----------------------------------------
  /** Reserva o dia desta pessoa. No retrato entra como `incerta`: a versão antiga não repete nem conta. */
  reservarCobrancas(r: ReservaCobranca): ResultadoReserva {
    const diaLocal = hojeNoFuso(this.agora, r.fuso);
    const em = this.agora.toISOString();
    const destinatario = this.estado.usuarios.find((u) => u.id === r.destinatarioId && u.ativo);
    const saida: ResultadoReserva = { reservadas: [], recusadas: [] };
    for (const item of r.itens) {
      const motivo = destinatario ? this.recusaDaCobranca(item, destinatario, diaLocal, r.fuso) : "sem_cadastro";
      if (motivo) {
        saida.recusadas.push({ ...so(item), motivo });
        continue;
      }
      saida.reservadas.push(
        this.gravar("cobrancasAcao", {
          ...this.nova(),
          ...so(item),
          destinatarioId: r.destinatarioId,
          escalada: item.escalada,
          diaLocal,
          em,
          envioId: null,
          resultado: "aguardando",
          respondidaEm: null,
          respostaMessageId: null,
        }),
      );
    }
    this.editarCobrancasNoRetrato(saida.reservadas, "cobranca_nao_confirmada", "incerta", (acao, c) => {
      const nova = { em, para: destinatario!.nome, escalada: c.escalada, resultado: "incerta" as const };
      return [...acao.cobrancas.filter((x) => x.para !== nova.para || x.resultado !== "falhou"), nova].slice(-MAX_COBRANCAS_NO_RETRATO);
    });
    return saida;
  }

  resolverCobrancas(ids: readonly string[], resultado: ResultadoCobrancaAcao, envioId: string | null): CobrancaAcao[] {
    const mudadas: CobrancaAcao[] = [];
    for (const c of this.estado.cobrancasAcao.filter((x) => ids.includes(x.id))) {
      if (!PROXIMOS_RESULTADOS[c.resultado].includes(resultado)) continue;
      const nova = this.gravar("cobrancasAcao", { ...c, resultado, envioId: envioId ?? c.envioId });
      if (nova.resultado !== c.resultado) mudadas.push(nova);
    }
    const tipo = resultado === "aceita" ? "cobranca_registrada" : "cobranca_nao_confirmada";
    const noRetrato = resultado === "aceita" ? undefined : resultado === "incerta" ? "incerta" : "falhou";
    this.editarCobrancasNoRetrato(mudadas, tipo, noRetrato ?? "enviada", (acao, c) =>
      acao.cobrancas.map(({ resultado: anterior, ...x }) =>
        x.em === c.em && x.escalada === c.escalada
          ? { ...x, ...(noRetrato ? { resultado: noRetrato } : {}) }
          : { ...x, ...(anterior ? { resultado: anterior } : {}) },
      ),
    );
    return this.estado.cobrancasAcao.filter((x) => ids.includes(x.id));
  }

  responderCobrancas(ids: readonly string[], mensagemId: string): CobrancaAcao[] {
    const respondidas = this.estado.cobrancasAcao.filter((c) => ids.includes(c.id) && c.respondidaEm === null);
    return respondidas.map((c) => this.gravar("cobrancasAcao", { ...c, respondidaEm: this.agora.toISOString(), respostaMessageId: mensagemId }));
  }

  // ---- Interação (usada pelo store) ----------------------------------------
  abrirInteracao(n: NovaInteracao): InteracaoPendente {
    if (!this.ativo(n.usuarioId)) throw new GovernanceError("NAO_AUTORIZADO", "Só usuário ativo da Organização tem pergunta em aberto.");
    const doTipo = this.estado.interacoesPendentes.filter((i) => i.usuarioId === n.usuarioId && i.tipo === n.tipo);
    const mesma = n.mensagemOrigem && doTipo.find((i) => i.sessao === n.sessao && i.mensagemOrigem === n.mensagemOrigem);
    if (mesma) return mesma;
    for (const i of doTipo.filter((x) => x.status === "aberta")) this.fechar(i, this.vencida(i) ? "expirada" : "substituida");
    return this.gravar("interacoesPendentes", {
      ...this.nova(),
      usuarioId: n.usuarioId,
      sessao: n.sessao,
      tipo: n.tipo,
      contexto: n.contexto,
      status: "aberta",
      expiraEm: n.expiraEm.toISOString(),
      mensagemOrigem: n.mensagemOrigem ?? null,
      fechadaEm: null,
    });
  }

  fecharInteracao(id: string, usuarioId: string, desfecho: "confirmada" | "descartada"): InteracaoPendente | null {
    const i = this.estado.interacoesPendentes.find((x) => x.id === id && x.usuarioId === usuarioId && x.status === "aberta");
    if (!i) return null;
    if (this.vencida(i)) {
      this.fechar(i, "expirada");
      return null;
    }
    return this.fechar(i, desfecho);
  }

  // ---- Interno -------------------------------------------------------------
  private nova() {
    return { id: randomUUID(), organizationId: this.organizationId, criadoEm: this.agora.toISOString() };
  }
  private ativo(usuarioId: string): boolean {
    return this.estado.usuarios.some((u) => u.id === usuarioId && u.ativo);
  }
  private vencida(i: InteracaoPendente): boolean {
    return Date.parse(i.expiraEm) <= this.agora.getTime();
  }
  private fechar(i: InteracaoPendente, status: InteracaoPendente["status"]): InteracaoPendente {
    return this.gravar("interacoesPendentes", { ...i, status, fechadaEm: this.agora.toISOString() });
  }

  private exigirAcaoAberta(ref: AcaoRef): { acao: AcaoPlano; detalhe: AcaoDetalhe } {
    const acao = this.acao(ref);
    if (!acao) throw new GovernanceError("NAO_ENCONTRADO", "Ação não encontrada nesta Organização.");
    if (!acaoAberta(acao)) throw new GovernanceError("CONFLITO", "A ação já foi encerrada.");
    return { acao, detalhe: this.detalhe(ref)! };
  }

  private motivoDaQueda(p: PedidoAcao, fuso: string): string | null {
    const acao = this.acao(p);
    if (!acao || !acaoAberta(acao)) return "acao_encerrada";
    if (this.dono(p) !== p.solicitanteId) return "dono_mudou";
    if (p.valor.quando && acao.quando !== p.prazoBase) return "prazo_mudou";
    if (p.valor.quando && p.valor.quando < hojeNoFuso(this.agora, fuso)) return "prazo_no_passado";
    if (p.valor.paraUsuarioId && !this.ativo(p.valor.paraUsuarioId)) return "destinatario_inativo";
    return null;
  }

  private derrubar(p: PedidoAcao, motivo: string): PedidoAcao {
    this.auditar("acao.pedido_caiu", { ...so(p), pedidoId: p.id, tipo: p.tipo, motivo });
    return this.gravar("solicitacoesAcao", { ...p, status: "caiu", motivo });
  }

  private recusaDaCobranca(item: ItemDaCobranca, destinatario: PessoaDaOrganizacao, dia: string, fuso: string): MotivoRecusaCobranca | null {
    const acao = this.acao(item);
    if (!acao || !acaoAberta(acao)) return "encerrada";
    if (acao.quando > dia) return "fora_do_prazo";
    const dono = this.dono(item);
    if (item.escalada ? dono === destinatario.id : dono !== destinatario.id) return "nao_e_da_pessoa";
    if (item.escalada && this.escaladaSuspensa(item)) return "suspensa";
    const doDia = this.estado.cobrancasAcao.filter(naAcao(item)).filter((c) => c.destinatarioId === destinatario.id && c.diaLocal === dia);
    if (doDia.some((c) => c.resultado !== "falhou" && c.resultado !== "bloqueada")) return "ja_cobrada";
    // Cobrança feita hoje pela versão publicada, que só grava no retrato.
    const noRetrato = acao.cobrancas.some(
      (c) =>
        c.resultado !== "falhou" &&
        c.em >= (acao.cobrancaDesde ?? "") &&
        normalizar(c.para) === normalizar(destinatario.nome) &&
        !doDia.some((x) => x.em === c.em) &&
        hojeNoFuso(new Date(c.em), fuso) === dia,
    );
    return noRetrato ? "ja_cobrada" : null;
  }

  /** Um evento por plano, com todas as ações dele. */
  private editarCobrancasNoRetrato(
    cobrancas: readonly CobrancaAcao[],
    tipo: string,
    resultado: string,
    editar: (acao: AcaoPlano, c: CobrancaAcao) => AcaoPlano["cobrancas"],
  ): void {
    for (const planoId of new Set(cobrancas.map((c) => c.planoId))) {
      const plano = this.plano(planoId);
      const doPlano = cobrancas.filter((c) => c.planoId === planoId);
      if (!plano) continue;
      const acoes = plano.acoes.map((a) => {
        const c = doPlano.find((x) => x.acaoId === a.id);
        return c ? { ...a, cobrancas: editar(a, c) } : a;
      });
      const detalhe = { destinatarioId: doPlano[0]!.destinatarioId, resultado, acoes: doPlano.map(({ acaoId, escalada }) => ({ acaoId, escalada })) };
      this.gravarPlano({ ...plano, acoes }, { tipo, detalhe });
    }
  }

  private darCodigos(plano: RetratoPlano): void {
    for (const acao of plano.acoes) {
      const ref = { planoId: plano.id, acaoId: acao.id };
      if (this.detalhe(ref)) continue;
      this.gravar("acoesDetalhe", {
        ...this.nova(),
        ...ref,
        codigo: ++this.estado.ultimoCodigoDeAcao,
        tipoProva: tipoProvaCombinada(acao.evidenciaEsperada),
        donoId: null,
        donoConfirmadoPor: null,
        donoConfirmadoEm: null,
      });
    }
  }

  private gravar<K extends TabelaAcoes>(tabela: K, valor: RegistrosAcoes[K]): RegistrosAcoes[K] {
    const linha = validar(SCHEMAS[tabela] as unknown as z.ZodType<RegistrosAcoes[K]>, valor);
    const linhas = this.estado[tabela] as RegistrosAcoes[K][];
    const i = linhas.findIndex((x) => x.id === linha.id);
    if (i < 0) linhas.push(linha);
    else linhas[i] = linha;
    (this.rascunho.linhas[tabela] as Map<string, RegistrosAcoes[K]>).set(linha.id, linha);
    return linha;
  }

  private auditar(eventType: string, payload: Record<string, unknown>): void {
    const { correlationId, userId, agentId } = this.autor;
    this.rascunho.auditoria.push({ correlationId, userId, agentId, eventType, payload });
  }
}

const so = ({ planoId, acaoId }: AcaoRef): AcaoRef => ({ planoId, acaoId });

const SCHEMAS = {
  acoesDetalhe: AcaoDetalheSchema,
  provasAcao: ProvaAcaoSchema,
  solicitacoesAcao: PedidoAcaoSchema,
  cobrancasAcao: CobrancaAcaoSchema,
  interacoesPendentes: InteracaoPendenteSchema,
};

export type ItemDaCobranca = AcaoRef & { escalada: boolean };
export type MotivoRecusaCobranca = "sem_cadastro" | "encerrada" | "fora_do_prazo" | "nao_e_da_pessoa" | "suspensa" | "ja_cobrada";
export interface ReservaCobranca {
  destinatarioId: string;
  itens: readonly ItemDaCobranca[];
  fuso: string;
}
export interface ResultadoReserva {
  reservadas: CobrancaAcao[];
  recusadas: Array<AcaoRef & { motivo: MotivoRecusaCobranca }>;
}

/** `aceita` ainda pode virar `falhou`: o provedor às vezes avisa tarde. `falhou` e `bloqueada` são finais. */
const PROXIMOS_RESULTADOS: Record<ResultadoCobrancaAcao, readonly ResultadoCobrancaAcao[]> = {
  aguardando: ["aguardando", "aceita", "incerta", "falhou", "bloqueada"],
  incerta: ["incerta", "aceita", "falhou"],
  aceita: ["aceita", "falhou"],
  falhou: [],
  bloqueada: [],
};

export type NovaInteracao = Pick<InteracaoPendente, "usuarioId" | "sessao" | "tipo" | "contexto"> & { expiraEm: Date; mensagemOrigem?: string | null };
