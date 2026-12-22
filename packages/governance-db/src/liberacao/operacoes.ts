/** Operações do Pedido de Liberação sobre um livro carregado. Síncronas: ler, decidir e gravar de uma vez. */
import { createHash, randomUUID } from "node:crypto";
import { mascararContato, mascararTexto } from "@maxima/shared-types";
import { mesmoEmail } from "../cadastro.js";
import { GovernanceError, assertTexto, assertUuid, isUuid } from "../rules.js";
import type { Livro } from "./livro.js";
import {
  AVISO_TARDIO_MS,
  ESPERA_MS,
  JANELA_TENTATIVAS_MS,
  POSSE_MS,
  QUARENTENA_MS,
  REENVIO_MS,
  TENTATIVAS_ATE_ALERTA,
  comoJson,
  conteudoConfere,
  ehB2b,
  ehOperadorPleno,
  faltaOCliente,
  gerarCodigoDePosse,
  hashDoConteudo,
  identidadeDoConteudo,
  impedimentos,
  jaContou,
  juntarResultado,
  liberacaoCompleta,
  liberacoesExigidas,
  limparMotivo,
  mesmaPessoa,
  motivoDaRecusa,
  normalizarCodigo,
  podeDecidirPeloAdmin,
  recusaDoCadastro,
  responsaveisDaFase,
  somar,
  telefoneCanonico,
  validarNovoPedido,
  valorDoPedido,
} from "./regras.js";
import {
  type AberturaPedido,
  type AprovacaoPedido,
  type ConfigLiberacao,
  ConfiguracaoPropostaSchema,
  type ConfirmacaoMudanca,
  type DecisaoAdmin,
  type Execucao,
  type Impedimento,
  type MotivoEncerramento,
  type MotivoRecusa,
  type Mudanca,
  type MudancaCadastro,
  type NovaMudanca,
  type NovoPedido,
  type Pedido,
  type PedidoCaido,
  type PessoaRelida,
  type RefPessoa,
  type Reserva,
  type ResultadoAdmin,
  type ResultadoComando,
  type ResultadoExecucao,
  type Responsavel,
  type StatusPedido,
  type TipoAviso,
  type TrabalhoDoRelogio,
} from "./tipos.js";

/** Recusa interna: quem chama registra a tentativa e responde a frase neutra. */
export type Recusa = { recusa: MotivoRecusa };

const minutos = (n: number) => n * 60_000;

function auditar(l: Livro, p: Pedido, evento: string, userId: string | null, payload: Record<string, unknown> = {}): void {
  l.auditar({
    correlationId: p.workflowRunId,
    eventType: `liberacao.${evento}`,
    userId,
    agentId: p.agentId,
    sopId: p.sopId,
    payload: { pedidoId: p.id, fase: p.fase, ...payload },
  });
}

function exigirOrganizacao(l: Livro): void {
  if (!l.organizacao) throw new GovernanceError("NAO_ENCONTRADO", "Organização não encontrada.");
}

function exigirOperador(l: Livro, operador: RefPessoa): void {
  if (!ehOperadorPleno(l.pessoa(operador))) {
    throw new GovernanceError("NAO_AUTORIZADO", "Exige operador ativo da Máxima com Nível 4.");
  }
}

// ---- Fim de um pedido --------------------------------------------------------
function encerrarEsperas(l: Livro, p: Pedido, soDe?: RefPessoa): void {
  for (const e of l.esperas.todas()) {
    if (e.pedidoId !== p.id || e.encerradaEm || e.tipo !== "confirmar") continue;
    if (!soDe || soDe.usuarioId === e.pessoaId) l.esperas.mudar(e, { encerradaEm: l.agora });
  }
}

function encerrar(l: Livro, p: Pedido, status: StatusPedido, motivo: MotivoEncerramento | null, substituidaPor: string | null = null): void {
  l.pedidos.mudar(p, { status, motivoEncerramento: motivo, substituidaPor });
  // Vence em vez de fechar: o `SIM` que chegar logo depois ainda recebe a explicação do que houve com o pedido.
  for (const e of l.esperas.todas()) {
    if (e.pedidoId === p.id && !e.encerradaEm && e.tipo === "confirmar" && l.agora < e.expiraEm) l.esperas.mudar(e, { expiraEm: l.agora });
  }
}

const vencido = (l: Livro, p: Pedido): boolean => l.agora >= p.expiraEm;

/** O prazo vale na hora da decisão, com ou sem relógio rodando. */
function vencer(l: Livro, p: Pedido): boolean {
  if (p.status !== "aberta" || !vencido(l, p)) return false;
  encerrar(l, p, "expirada", "prazo");
  auditar(l, p, "expirada", null);
  return true;
}

function cair(l: Livro, p: Pedido, motivo: MotivoEncerramento, novo: Pedido | null = null): PedidoCaido {
  encerrar(l, p, "substituida", motivo, novo?.id ?? null);
  auditar(l, p, "substituida", null, { motivo, novoPedidoId: novo?.id ?? null });
  return { pedido: p, novo };
}

const abertos = (l: Livro): Pedido[] => l.pedidos.todas().filter((p) => p.status === "aberta" && !vencer(l, p));

// ---- Abertura -----------------------------------------------------------------
const prazos = (config: ConfigLiberacao, agora: Date) => ({
  criadoEm: agora,
  lembreteEm: somar(agora, minutos(config.prazos.lembreteMin)),
  subidaEm: somar(agora, minutos(config.prazos.subidaMin)),
  expiraEm: somar(agora, minutos(config.prazos.expiracaoMin)),
});

/** Pedido novo com o mesmo conteúdo: aprovações não passam de um para o outro. O código sai na gravação. */
function repetir(l: Livro, p: Pedido, campos: Partial<Pedido>): Pedido {
  return l.pedidos.incluir({
    ...structuredClone(p),
    id: randomUUID(),
    codigo: "",
    status: "aberta",
    motivoEncerramento: null,
    substituidaPor: null,
    aprovacoes: [],
    ...campos,
  });
}

/** Rotina não tem quem pediu, e é a mesma de ontem. Duas pessoas sem cadastro não são a mesma. */
const mesmoSolicitante = (a: Pick<NovoPedido, "solicitante" | "origem">, b: Pick<NovoPedido, "solicitante" | "origem">): boolean =>
  a.solicitante && b.solicitante ? mesmaPessoa(a.solicitante, b.solicitante) : !a.solicitante && !b.solicitante && a.origem === "rotina" && b.origem === "rotina";

export function abrirPedido(l: Livro, novo: NovoPedido): AberturaPedido {
  validarNovoPedido(novo);
  exigirOrganizacao(l);
  const payload = comoJson(novo.payload);
  const payloadHash = hashDoConteudo(payload);
  const fase = novo.auditorDivergiu ? "auditor" : "cliente";
  const referencia = novo.referencia ?? null;
  const acaoIrreversivel = novo.acaoIrreversivel ?? null;

  const daMesmaAcao = abertos(l).filter((p) =>
    novo.ferramenta === null ? p.ferramenta === null && p.workflowRunId === novo.workflowRunId : p.ferramenta === novo.ferramenta,
  );
  // Um pedido do cliente que nunca passou pelo auditor não serve para quem agora discordou.
  const identidade = (conteudo: unknown) => identidadeDoConteudo(conteudo, novo.textosDoModelo);
  const mesmoConteudo = (p: Pedido) => identidade(p.payload) === identidade(payload);
  const igual = daMesmaAcao.find((p) => mesmoConteudo(p) && (fase === "cliente" || p.auditorDivergiu));
  if (igual) {
    const pedidoDeOutro = !mesmoSolicitante(igual, novo);
    return { pedido: igual, reutilizado: true, ...(pedidoDeOutro ? { pedidoDeOutro } : {}), substituidos: [], aptos: aptosDaFase(l, igual) };
  }
  /** Sem referência dos dois lados, só dá para supor que é o mesmo negócio quando agente e solicitante são os mesmos. */
  const mesmoNegocio = (p: Pedido) =>
    referencia !== null ? p.referencia === referencia : novo.ferramenta !== null && p.referencia === null && p.agentId === novo.agentId && mesmoSolicitante(p, novo);

  const valor = valorDoPedido({ ...novo, payload });
  const pedido = l.pedidos.incluir({
    id: randomUUID(),
    organizationId: l.organizationId,
    workflowRunId: novo.workflowRunId,
    agentId: novo.agentId,
    sopId: novo.sopId ?? null,
    motivo: novo.motivo,
    acaoIrreversivel,
    resumo: novo.resumo,
    parecerAuditor: novo.parecerAuditor ?? null,
    codigo: "",
    ferramenta: novo.ferramenta,
    payload,
    payloadHash,
    referencia,
    valor,
    liberacoesExigidas:
      fase === "auditor" ? 1 : liberacoesExigidas(valor, ehB2b({ motivo: novo.motivo, acaoIrreversivel }), l.config.limiteCentavos),
    fase,
    auditorDivergiu: novo.auditorDivergiu,
    responsaveis: structuredClone(novo.responsaveis),
    aprovacoes: [],
    apresentacao: { ...novo.apresentacao },
    solicitante: novo.solicitante && { ...novo.solicitante },
    origem: novo.origem,
    pedidoAnteriorId: null,
    substituidaPor: null,
    status: "aberta",
    motivoEncerramento: null,
    ...prazos(l.config, l.agora),
  });
  const substituidos = daMesmaAcao
    .filter((p) => mesmoConteudo(p) || mesmoNegocio(p))
    .map((p) => cair(l, p, "conteudo_mudou", pedido).pedido);
  auditar(l, pedido, "aberta", novo.solicitante?.usuarioId ?? null, {
    motivo: pedido.motivo,
    acaoIrreversivel,
    valorSituacao: valor.situacao,
    liberacoesExigidas: pedido.liberacoesExigidas,
  });
  return { pedido, reutilizado: false, substituidos, aptos: aptosDaFase(l, pedido) };
}

const aptosDaFase = (l: Livro, p: Pedido) =>
  responsaveisDaFase(p).filter((r) => !r.superior && motivoDaRecusa(p, l.pessoa(r), null, l.agora) === null);

// ---- Comandos -------------------------------------------------------------------
export interface Comando {
  pessoa: RefPessoa;
  telefone: string;
  /** Do código à linha em duas transações: na segunda, o código é conferido de novo. */
  codigo: string | null;
}

/** Conferências comuns a todo comando. Quem não pode decidir não fica sabendo nem que o pedido existe. */
function receber(l: Livro, pedidoId: string, c: Comando): Pedido | Recusa | Extract<ResultadoComando, { tipo: "encerrado" }> {
  if (!l.config.ligada) return { recusa: "liberacao_desligada" };
  const p = l.pedidos.obter(pedidoId);
  if (!p || (c.codigo !== null && p.codigo !== normalizarCodigo(c.codigo))) return { recusa: "codigo_desconhecido" };
  const recusa = motivoDaRecusa(p, l.pessoa(c.pessoa), c.telefone, l.agora);
  if (recusa) {
    encerrarEsperas(l, p, c.pessoa);
    return { recusa };
  }
  vencer(l, p);
  if (p.status === "aberta" && !conteudoConfere(p)) cair(l, p, "conteudo_mudou");
  return p.status === "aberta" ? p : { tipo: "encerrado", pedido: p };
}

const ehPedido = (r: Pedido | Recusa | { tipo: "encerrado" }): r is Pedido => "payloadHash" in r;

export function registrarLibera(l: Livro, pedidoId: string, c: Comando): ResultadoComando | Recusa {
  const p = receber(l, pedidoId, c);
  if (!ehPedido(p)) return p;
  if (jaContou(p, c.pessoa)) return { tipo: "falta_outra", pedido: p };
  const espera = { criadaEm: l.agora, expiraEm: somar(l.agora, ESPERA_MS) };
  const aberta = l.esperas
    .todas()
    .find((e) => e.pedidoId === p.id && e.pessoaId === c.pessoa.usuarioId && e.tipo === "confirmar" && !e.encerradaEm);
  if (aberta) l.esperas.mudar(aberta, espera);
  else incluirEspera(l, p, c.pessoa, "confirmar");
  auditar(l, p, "confirmacao_pedida", c.pessoa.usuarioId);
  return { tipo: "confirmar", pedido: p };
}

function incluirEspera(l: Livro, p: Pedido, pessoa: RefPessoa, tipo: "confirmar" | "motivo"): void {
  l.esperas.incluir({
    id: randomUUID(),
    organizationId: l.organizationId,
    pedidoId: p.id,
    pessoaId: pessoa.usuarioId,
    pessoaOrganizationId: pessoa.organizationId,
    tipo,
    criadaEm: l.agora,
    expiraEm: somar(l.agora, ESPERA_MS),
    encerradaEm: null,
    motivo: null,
  });
}

export function confirmarSim(l: Livro, pedidoId: string, c: Comando): ResultadoComando | Recusa {
  const p = receber(l, pedidoId, c);
  if (!ehPedido(p)) {
    const encerrado = l.pedidos.obter(pedidoId);
    if (encerrado && encerrado.status !== "aberta") encerrarEsperas(l, encerrado, c.pessoa);
    return p;
  }
  const espera = l.esperas
    .todas()
    .find((e) => e.pedidoId === p.id && e.pessoaId === c.pessoa.usuarioId && e.tipo === "confirmar" && !e.encerradaEm);
  if (!espera) return { tipo: "sem_espera" };
  l.esperas.mudar(espera, { encerradaEm: l.agora });
  if (l.agora >= espera.expiraEm) return { tipo: "confirmacao_vencida", pedido: p };
  return aprovar(l, p, l.pessoa(c.pessoa)!, "whatsapp");
}

export function negarPedido(l: Livro, pedidoId: string, c: Comando): ResultadoComando | Recusa {
  const p = receber(l, pedidoId, c);
  if (!ehPedido(p)) return p;
  encerrarEsperas(l, p, c.pessoa); // quem negou não tem mais o que confirmar
  rejeitar(l, p, l.pessoa(c.pessoa)!, "whatsapp");
  incluirEspera(l, p, c.pessoa, "motivo");
  return { tipo: "negado", pedido: p };
}

export function consultarDetalhes(l: Livro, pedidoId: string, c: Comando): ResultadoComando | Recusa {
  const p = receber(l, pedidoId, c);
  return ehPedido(p) ? { tipo: "detalhes", pedido: p } : p;
}

export function meusPedidos(l: Livro, pessoa: RefPessoa, telefone: string): Pedido[] {
  if (!l.config.ligada) return [];
  return abertos(l).filter((p) => !jaContou(p, pessoa) && motivoDaRecusa(p, l.pessoa(pessoa), telefone, l.agora) === null);
}

export function cancelarConfirmacao(l: Livro, pedidoId: string, pessoa: RefPessoa): Pedido | null {
  const p = l.pedidos.obter(pedidoId);
  if (!p) return null;
  encerrarEsperas(l, p, pessoa);
  return p;
}

export function registrarMotivo(l: Livro, esperaId: string, pessoa: RefPessoa, texto: string): { pedido: Pedido; motivo: string } | null {
  const espera = l.esperas.obter(esperaId);
  const pedido = espera && l.pedidos.obter(espera.pedidoId);
  const motivo = limparMotivo(texto);
  if (!espera || !pedido || espera.pessoaId !== pessoa.usuarioId || espera.encerradaEm || l.agora >= espera.expiraEm || !motivo) return null;
  l.esperas.mudar(espera, { encerradaEm: l.agora, motivo });
  auditar(l, pedido, "motivo_recebido", pessoa.usuarioId);
  return { pedido, motivo };
}

/** Conta a recusa e diz se é a que alerta a equipe: a 5ª em 1 h, uma vez por janela. Nunca bloqueia a pessoa. */
export function registrarTentativa(l: Livro, pessoa: RefPessoa, motivo: MotivoRecusa): boolean {
  if (!l.organizacao) return false;
  const daJanela = l.tentativas
    .todas()
    .filter((t) => t.pessoaId === pessoa.usuarioId && l.agora.getTime() - t.criadaEm.getTime() < JANELA_TENTATIVAS_MS);
  const alertar = daJanela.length + 1 >= TENTATIVAS_ATE_ALERTA && !daJanela.some((t) => t.alertou > 0);
  const id = randomUUID();
  l.tentativas.incluir({
    id,
    organizationId: l.organizationId,
    pessoaId: pessoa.usuarioId,
    criadaEm: l.agora,
    alertou: alertar ? 1 : 0,
  });
  l.auditar({
    correlationId: `liberacao:${id}`,
    eventType: "liberacao.comando_recusado",
    userId: pessoa.usuarioId,
    payload: { motivo, alerta: alertar },
  });
  return alertar;
}

// ---- Decisão ----------------------------------------------------------------------
type Via = AprovacaoPedido["via"];

function anotar(l: Livro, p: Pedido, pessoa: PessoaRelida, decisao: "aprovada" | "rejeitada", via: Via, justificativa?: string): void {
  const registro: AprovacaoPedido = {
    userId: pessoa.usuarioId,
    organizationId: pessoa.organizationId,
    decisao,
    nivelPermissaoEfetivo: pessoa.nivel!,
    decididoEm: l.agora.toISOString(),
    via,
    ...(justificativa ? { justificativa: limparMotivo(justificativa) } : {}),
  };
  l.pedidos.mudar(p, { aprovacoes: [...p.aprovacoes, registro] });
}

function aindaVale(l: Livro, p: Pedido, a: AprovacaoPedido): boolean {
  const pessoa = l.pessoa({ organizationId: a.organizationId, usuarioId: a.userId });
  return a.via === "admin" ? podeDecidirPeloAdmin(pessoa) : motivoDaRecusa(p, pessoa, null, l.agora) === null;
}

function aprovar(
  l: Livro,
  p: Pedido,
  pessoa: PessoaRelida,
  via: Via,
  justificativa?: string,
): Extract<ResultadoComando, { tipo: "encerrado" | "falta_outra" | "liberado" }> {
  if (jaContou(p, pessoa)) return { tipo: "falta_outra", pedido: p };
  // Quem liberou antes pode ter perdido a validade: a segunda liberação não completa a dele.
  if (!p.aprovacoes.every((a) => aindaVale(l, p, a))) {
    cair(l, p, "responsavel_mudou");
    return { tipo: "encerrado", pedido: p };
  }
  anotar(l, p, pessoa, "aprovada", via, justificativa);
  const completa = liberacaoCompleta(p);
  auditar(l, p, "liberada", pessoa.usuarioId, { via, completa });
  if (!completa) return { tipo: "falta_outra", pedido: p };
  encerrar(l, p, "aprovada", null);
  if (!faltaOCliente(p)) return { tipo: "liberado", pedido: p, proximo: null };
  const proximo = repetir(l, p, {
    fase: "cliente",
    pedidoAnteriorId: p.id,
    liberacoesExigidas: liberacoesExigidas(p.valor, ehB2b(p), l.config.limiteCentavos),
    ...prazos(l.config, l.agora),
  });
  auditar(l, proximo, "aberta", null, { pedidoAnteriorId: p.id, liberacoesExigidas: proximo.liberacoesExigidas });
  return { tipo: "liberado", pedido: p, proximo };
}

/** Uma negativa derruba tudo, inclusive de quem já tinha liberado. */
function rejeitar(l: Livro, p: Pedido, pessoa: PessoaRelida, via: Via, justificativa?: string): void {
  anotar(l, p, pessoa, "rejeitada", via, justificativa);
  encerrar(l, p, "rejeitada", null);
  auditar(l, p, "negada", pessoa.usuarioId, { via });
}

export function decidirPeloAdmin(l: Livro, d: DecisaoAdmin): ResultadoAdmin {
  if (l.config.ligada) return { tipo: "decide_no_whatsapp" };
  const p = l.pedidos.obter(d.pedidoId);
  if (!p) return { tipo: "nao_encontrado" };
  const pessoa = l.pessoa(d.operador);
  if (!pessoa || !podeDecidirPeloAdmin(pessoa)) return { tipo: "sem_permissao" };
  vencer(l, p);
  if (p.status === "aberta" && !conteudoConfere(p)) cair(l, p, "conteudo_mudou");
  if (p.status !== "aberta") return { tipo: "encerrado", pedido: p };
  if (ehB2b(p) && p.fase === "cliente") return { tipo: "b2b_parado", pedido: p };
  if (d.decisao === "aprovada") return aprovar(l, p, pessoa, "admin", d.justificativa);
  rejeitar(l, p, pessoa, "admin", d.justificativa);
  return { tipo: "negado", pedido: p };
}

// ---- Execução ------------------------------------------------------------------------
export function reservarExecucao(l: Livro, pedidoId: string, leaseAte: Date): Reserva | null {
  const p = l.pedidos.obter(pedidoId);
  if (!p || p.status !== "aprovada" || faltaOCliente(p) || l.execucoes.todas().some((e) => e.pedidoId === p.id)) return null;
  const solicitanteSaiu = p.solicitante !== null && !l.pessoa(p.solicitante)?.ativa;
  const recusa = !conteudoConfere(p) ? "conteudo_nao_confere" : solicitanteSaiu ? "solicitante_inativo" : null;
  const situacao = recusa ? "falhou" : p.ferramenta === null ? "sem_acao" : "executando";
  const execucao = l.execucoes.incluir({
    id: randomUUID(),
    organizationId: l.organizationId,
    pedidoId: p.id,
    situacao,
    iniciadaEm: l.agora,
    leaseAte,
    finalizadaEm: situacao === "executando" ? null : l.agora,
    resultado: recusa,
  });
  auditar(l, p, "execucao", null, { situacao });
  return situacao === "executando" ? { tipo: "executar", pedido: p } : { tipo: "encerrada", execucao, pedido: p };
}

export function finalizarExecucao(l: Livro, pedidoId: string, r: ResultadoExecucao): boolean {
  const p = l.pedidos.obter(pedidoId);
  const e = l.execucoes.todas().find((x) => x.pedidoId === pedidoId);
  if (!p || !e || e.situacao !== "executando") return false;
  concluir(l, p, e, r);
  return true;
}

function concluir(l: Livro, p: Pedido, e: Execucao, r: ResultadoExecucao): void {
  const texto = r.resultado === undefined ? null : mascararTexto(r.resultado).slice(0, 500);
  const resultado = r.confirmacao ? juntarResultado(texto ?? "", r.confirmacao) : texto;
  l.execucoes.mudar(e, { situacao: r.situacao, finalizadaEm: l.agora, resultado });
  auditar(l, p, "execucao", null, { situacao: r.situacao });
}

// ---- Avisos e relógio ------------------------------------------------------------------
const reservado = (l: Livro, pedidoId: string, pessoaId: string, tipo: TipoAviso): boolean =>
  l.avisos.todas().some((a) => a.pedidoId === pedidoId && a.pessoaId === pessoaId && a.tipo === tipo);

function incluirAviso(l: Livro, pedidoId: string, pessoaId: string, tipo: TipoAviso, ordem: number): void {
  l.avisos.incluir({ id: randomUUID(), organizationId: l.organizationId, pedidoId, pessoaId, tipo, ordem, reservadoEm: l.agora });
}

export function reservarAviso(l: Livro, pedidoId: string, pessoaId: string, tipo: TipoAviso): boolean {
  assertUuid(pessoaId, "pessoaId");
  if (!l.config.ligada || !l.pedidos.obter(pedidoId) || reservado(l, pedidoId, pessoaId, tipo)) return false;
  incluirAviso(l, pedidoId, pessoaId, tipo, 0);
  return true;
}

export function reservarReenvio(l: Livro, pedidoId: string, operadorId: string): number | null {
  assertUuid(operadorId, "operadorId");
  const p = l.pedidos.obter(pedidoId);
  if (!l.config.ligada || !p || p.status !== "aberta" || vencido(l, p)) return null;
  const anteriores = l.avisos.todas().filter((a) => a.pedidoId === pedidoId && a.tipo === "reenvio");
  if (anteriores.some((a) => l.agora < somar(a.reservadoEm, REENVIO_MS))) return null;
  const ordem = anteriores.length + 1;
  incluirAviso(l, pedidoId, operadorId, "reenvio", ordem);
  auditar(l, p, "aviso_reenviado", operadorId, { ordem });
  return ordem;
}

export function trabalhoDoRelogio(l: Livro): TrabalhoDoRelogio[] {
  for (const p of l.pedidos.todas()) vencer(l, p);
  for (const e of l.execucoes.todas()) {
    const p = l.pedidos.obter(e.pedidoId);
    if (p && e.situacao === "executando" && l.agora >= e.leaseAte) concluir(l, p, e, { situacao: "incerto", resultado: "sem resposta no prazo" });
  }
  avancarMudancas(l);
  return l.pedidos.todas().flatMap((p) => trabalhoDoPedido(l, p));
}

function trabalhoDoPedido(l: Livro, p: Pedido): TrabalhoDoRelogio[] {
  const execucao = l.execucoes.todas().find((e) => e.pedidoId === p.id) ?? null;
  if (p.status === "aprovada" && !execucao) return faltaOCliente(p) ? [] : [{ tipo: "executar", pedido: p }];
  if (!l.config.ligada) return [];

  const item = (tipo: "aviso" | "lembrete" | "subida" | "expiracao" | "resultado", pessoas: RefPessoa[]): TrabalhoDoRelogio[] => {
    const faltam = pessoas
      .filter((r, i) => pessoas.findIndex((x) => mesmaPessoa(x, r)) === i && !reservado(l, p.id, r.usuarioId, tipo))
      .map(({ organizationId, usuarioId }) => ({ organizationId, usuarioId }));
    return faltam.length > 0 ? [{ tipo, pedido: p, pessoas: faltam, execucao }] : [];
  };
  const alcancavel = (r: RefPessoa) => {
    const pessoa = l.pessoa(r);
    return pessoa !== undefined && recusaDoCadastro(pessoa, l.agora) === null;
  };
  const avisado = (r: RefPessoa) => reservado(l, p.id, r.usuarioId, "aviso");
  const responsaveis = responsaveisDaFase(p).filter(alcancavel);
  const solicitante = p.solicitante && l.pessoa(p.solicitante)?.ativa ? [p.solicitante] : [];

  if (p.status === "aberta") {
    const esperando = responsaveis.filter((r) => !jaContou(p, r));
    const primeiros = esperando.filter((r) => !r.superior);
    const itens = item("aviso", primeiros);
    if (l.agora >= p.subidaEm) itens.push(...item("subida", esperando.filter((r) => r.superior || avisado(r))));
    else if (l.agora >= p.lembreteEm) itens.push(...item("lembrete", primeiros.filter(avisado)));
    return itens;
  }
  if (p.status === "expirada") {
    if (l.agora >= somar(p.expiraEm, AVISO_TARDIO_MS)) return [];
    const souberam = responsaveis.filter((r) => avisado(r) || reservado(l, p.id, r.usuarioId, "subida"));
    return item("expiracao", [...souberam, ...solicitante]);
  }
  if (p.status === "aprovada" && execucao?.finalizadaEm && l.agora < somar(execucao.finalizadaEm, AVISO_TARDIO_MS)) {
    const aprovadores = p.aprovacoes.map((a) => ({ organizationId: a.organizationId, usuarioId: a.userId }));
    return item("resultado", [...aprovadores, ...solicitante]);
  }
  return [];
}

// ---- Chave e invalidação -----------------------------------------------------------------
const impedidos = (l: Livro, config: ConfigLiberacao): Impedimento[] => impedimentos(l.organizationId, config, l.pessoa, l.agora);

export const impedimentosParaLigar = (l: Livro): Impedimento[] => impedidos(l, l.config);

export function definirChave(
  l: Livro,
  ligada: boolean,
  operador: RefPessoa,
  responsaveis: ReadonlyMap<string, Responsavel[]> = new Map(),
): { ok: true; caidos: PedidoCaido[] } | { ok: false; impedimentos: Impedimento[] } {
  exigirOrganizacao(l);
  exigirOperador(l, operador);
  if (l.config.ligada === ligada) return { ok: true, caidos: [] };
  const faltam = ligada ? impedidos(l, l.config) : [];
  if (faltam.length > 0) return { ok: false, impedimentos: faltam };
  l.efeito({ tipo: "configuracao", valor: { ...l.config, ligada } });
  l.auditar({
    correlationId: `liberacao:chave:${l.organizationId}`,
    eventType: "ficha.liberacao",
    userId: operador.usuarioId,
    payload: { campos: ["ligada"], ligada },
  });
  // Mesmo prazo: ligar e desligar não pode esticar um pedido. Aprovação parcial não passa de um caminho ao outro.
  // Quem decide é relido: o cadastro pode ter mudado desde a abertura. Sem leitura nova, vale a do próprio pedido.
  const relido = (p: Pedido) => structuredClone(responsaveis.get(p.id) ?? p.responsaveis);
  return { ok: true, caidos: abertos(l).map((p) => cair(l, p, "chave_mudou", repetir(l, p, { responsaveis: relido(p) }))) };
}

export function invalidarPorPessoa(l: Livro, pessoa: RefPessoa): PedidoCaido[] {
  return abertos(l)
    .filter(
      (p) =>
        p.responsaveis.some((r) => mesmaPessoa(r, pessoa)) ||
        p.aprovacoes.some((a) => a.userId === pessoa.usuarioId && a.organizationId === pessoa.organizationId),
    )
    .map((p) => cair(l, p, "responsavel_mudou"));
}

// ---- Mudanças de cadastro --------------------------------------------------------------------
export const semSegredo = ({ codigoHash: _, ...m }: Mudanca): MudancaCadastro => ({
  ...m,
  telefoneNovo: m.telefoneNovo && mascararContato(m.telefoneNovo),
});

function auditarMudanca(l: Livro, m: Mudanca, passo: string, operador: string | null): void {
  l.auditar({
    correlationId: `mudanca:${m.id}`,
    eventType: `cadastro.${passo}`,
    userId: operador,
    payload: { mudancaId: m.id, tipo: m.tipo, usuarioId: m.usuarioId },
  });
}

function exigirTelefoneLivre(l: Livro, usuarioId: string): void {
  if (l.donosDoTelefone.some((d) => d.usuarioId !== usuarioId)) {
    throw new GovernanceError("CONFLITO", "Este número já está em outro cadastro.");
  }
}

export function proporMudanca(l: Livro, nova: NovaMudanca): MudancaCadastro {
  exigirOrganizacao(l);
  exigirOperador(l, { organizationId: nova.organizacaoDoOperador, usuarioId: nova.operador });
  assertTexto(nova.justificativa, "justificativa", 5);
  avancarMudancas(l);
  const usuarioId = nova.tipo === "configuracao" ? null : nova.usuarioId;
  if (l.mudancas.todas().some((m) => !m.encerradaEm && m.tipo === nova.tipo && m.usuarioId === usuarioId)) {
    throw new GovernanceError("CONFLITO", "Já existe uma mudança igual em andamento.");
  }
  const m: Mudanca = {
    id: randomUUID(),
    organizationId: l.organizationId,
    tipo: nova.tipo,
    situacao: "aguardando_confirmacao",
    usuarioId,
    telefoneNovo: null,
    papelId: null,
    carteiraDe: null,
    configuracao: null,
    justificativa: mascararTexto(nova.justificativa.trim()).slice(0, 500),
    propostaPor: nova.operador,
    confirmadaPor: null,
    criadaEm: l.agora,
    confirmadaEm: null,
    codigoHash: null,
    codigoExpiraEm: null,
    posseEm: null,
    valeEm: null,
    encerradaEm: null,
  };
  if (nova.tipo === "configuracao") {
    const lida = ConfiguracaoPropostaSchema.safeParse(nova.configuracao);
    if (!lida.success) throw new GovernanceError("ENTRADA_INVALIDA", "Regras da liberação inválidas.");
    m.configuracao = lida.data;
  } else {
    const pessoa = l.pessoa({ organizationId: l.organizationId, usuarioId: nova.usuarioId });
    if (!pessoa) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
    if (nova.tipo === "telefone") {
      m.telefoneNovo = telefoneCanonico(nova.telefoneNovo);
      exigirTelefoneLivre(l, nova.usuarioId);
    } else {
      m.telefoneNovo = telefoneCanonico(pessoa.telefone);
      if ("papelId" in nova) {
        if (!l.papeisNivel4.has(nova.papelId)) throw new GovernanceError("ENTRADA_INVALIDA", "O Papel precisa ser de Nível 4 nesta Organização.");
        m.papelId = nova.papelId;
      } else {
        if (!l.organizacao!.interna || !isUuid(nova.carteiraDe) || nova.carteiraDe === l.organizationId) {
          throw new GovernanceError("ENTRADA_INVALIDA", "Carteira só existe para quem é da Máxima.");
        }
        m.carteiraDe = nova.carteiraDe;
      }
    }
  }
  l.mudancas.incluir(m);
  auditarMudanca(l, m, "mudanca_proposta", nova.operador);
  return semSegredo(m);
}

function obterMudanca(l: Livro, id: string): Mudanca {
  const m = l.mudancas.obter(id);
  if (!m) throw new GovernanceError("NAO_ENCONTRADO", "Mudança não encontrada nesta Organização.");
  if (m.encerradaEm) throw new GovernanceError("CONFLITO", "Esta mudança já foi encerrada.");
  return m;
}

const impressaoDaPosse = (mudancaId: string, codigo: string): string =>
  createHash("sha256").update(`${mudancaId}:${normalizarCodigo(codigo)}`).digest("hex");

export function confirmarMudanca(l: Livro, mudancaId: string, operador: RefPessoa): ConfirmacaoMudanca {
  const m = obterMudanca(l, mudancaId);
  exigirOperador(l, operador);
  if (m.situacao !== "aguardando_confirmacao") throw new GovernanceError("CONFLITO", "Esta mudança já foi confirmada.");
  if (m.propostaPor === operador.usuarioId) {
    throw new GovernanceError("APROVADOR_DUPLICADO", "Quem propôs não confirma: exige outro operador.");
  }
  const quemPropos = l.pessoa({ organizationId: operador.organizationId, usuarioId: m.propostaPor });
  if (!ehOperadorPleno(quemPropos)) {
    throw new GovernanceError("CONFLITO", "Quem propôs não é mais operador de Nível 4. Cancele e proponha de novo.");
  }
  if (mesmoEmail(quemPropos?.email, l.pessoa(operador)?.email)) {
    throw new GovernanceError("APROVADOR_DUPLICADO", "Os dois cadastros têm o mesmo e-mail: exige outra pessoa.");
  }
  const confirmada = { confirmadaPor: operador.usuarioId, confirmadaEm: l.agora };

  if (m.tipo === "configuracao") {
    const config = { ...l.config, ...m.configuracao };
    const faltam = config.ligada ? impedidos(l, config) : [];
    if (faltam.length > 0) return { ok: false, impedimentos: faltam };
    l.efeito({ tipo: "configuracao", valor: config });
    l.mudancas.mudar(m, { ...confirmada, situacao: "aplicada", valeEm: l.agora, encerradaEm: l.agora });
    auditarMudanca(l, m, "mudanca_confirmada", operador.usuarioId);
    l.auditar({
      correlationId: `mudanca:${m.id}`,
      eventType: "ficha.liberacao",
      userId: operador.usuarioId,
      payload: { campos: Object.keys(m.configuracao ?? {}) },
    });
    const caidos = abertos(l).map((p) => cair(l, p, "regra_mudou"));
    return { ok: true, mudanca: semSegredo(m), codigoDePosse: null, telefoneAntigo: null, caidos };
  }

  const ref = { organizationId: l.organizationId, usuarioId: m.usuarioId! };
  const pessoa = l.pessoa(ref);
  if (!pessoa) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
  if (m.tipo === "telefone") {
    exigirTelefoneLivre(l, ref.usuarioId);
    // O número antigo para de decidir já; o novo só depois da posse e de 24 h.
    l.efeito({ tipo: "usuario", usuarioId: ref.usuarioId, campos: { telefoneVerificado: null, telefoneVerificadoEm: null, elegivelEm: null } });
  }
  const codigo = gerarCodigoDePosse();
  l.mudancas.mudar(m, {
    ...confirmada,
    situacao: "aguardando_posse",
    codigoHash: impressaoDaPosse(m.id, codigo),
    codigoExpiraEm: somar(l.agora, POSSE_MS),
  });
  auditarMudanca(l, m, "mudanca_confirmada", operador.usuarioId);
  return {
    ok: true,
    mudanca: semSegredo(m),
    codigoDePosse: codigo,
    telefoneAntigo: m.tipo === "telefone" && telefoneCanonico(pessoa.telefone) !== m.telefoneNovo ? pessoa.telefone : null,
    caidos: invalidarPorPessoa(l, ref),
  };
}

export function cancelarMudanca(l: Livro, mudancaId: string, operador: RefPessoa): MudancaCadastro {
  const m = obterMudanca(l, mudancaId);
  exigirOperador(l, operador);
  l.mudancas.mudar(m, { situacao: "cancelada", encerradaEm: l.agora });
  auditarMudanca(l, m, "mudanca_cancelada", operador.usuarioId);
  return semSegredo(m);
}

/** O 5º código errado em 1 h encerra a mudança: quem quer continuar propõe outra. */
function errarPosse(l: Livro, m: Mudanca): void {
  l.tentativas.incluir({ id: randomUUID(), organizationId: l.organizationId, pessoaId: m.id, criadaEm: l.agora, alertou: 0 });
  const erros = l.tentativas.todas().filter((t) => t.pessoaId === m.id && l.agora.getTime() - t.criadaEm.getTime() < JANELA_TENTATIVAS_MS);
  auditarMudanca(l, m, "posse_recusada", null);
  if (erros.length < TENTATIVAS_ATE_ALERTA) return;
  l.mudancas.mudar(m, { situacao: "expirada", encerradaEm: l.agora });
  auditarMudanca(l, m, "mudanca_expirada", null);
}

export function provarPosse(l: Livro, mudancaId: string, telefone: string, codigo: string): MudancaCadastro | null {
  const m = l.mudancas.obter(mudancaId);
  if (!m?.usuarioId || m.situacao !== "aguardando_posse" || m.telefoneNovo !== telefoneCanonico(telefone)) return null;
  if (l.agora >= m.codigoExpiraEm!) return null;
  if (m.codigoHash !== impressaoDaPosse(m.id, codigo)) {
    errarPosse(l, m);
    return null;
  }
  const pessoa = l.pessoa({ organizationId: l.organizationId, usuarioId: m.usuarioId });
  if (!pessoa?.ativa) return null;

  const valeEm = somar(l.agora, QUARENTENA_MS);
  const verificado = { telefoneVerificado: m.telefoneNovo, telefoneVerificadoEm: l.agora, elegivelEm: valeEm };
  if (m.tipo === "telefone") {
    exigirTelefoneLivre(l, m.usuarioId);
    l.efeito({ tipo: "usuario", usuarioId: m.usuarioId, campos: { telefoneWhatsapp: m.telefoneNovo, ...verificado } });
    l.mudancas.mudar(m, { situacao: "aplicada", posseEm: l.agora, valeEm, encerradaEm: l.agora });
  } else {
    if (telefoneCanonico(pessoa.telefone) !== m.telefoneNovo) return null;
    // Quem já decide com este número continua decidindo no nível atual enquanto o Nível 4 espera.
    if (recusaDoCadastro({ ...pessoa, nivel: 0 }, l.agora) !== null) l.efeito({ tipo: "usuario", usuarioId: m.usuarioId, campos: verificado });
    l.mudancas.mudar(m, { situacao: "em_espera", posseEm: l.agora, valeEm });
  }
  auditarMudanca(l, m, "posse_provada", null);
  return semSegredo(m);
}

function avancarMudancas(l: Livro): void {
  for (const m of l.mudancas.todas()) {
    if (m.situacao === "aguardando_posse" && l.agora >= m.codigoExpiraEm!) {
      l.mudancas.mudar(m, { situacao: "expirada", encerradaEm: l.agora });
      auditarMudanca(l, m, "mudanca_expirada", null);
    }
    if (m.situacao !== "em_espera" || l.agora < m.valeEm!) continue;
    const pessoa = l.pessoa({ organizationId: l.organizationId, usuarioId: m.usuarioId! });
    // O número ou o cadastro mudou durante a espera: a posse provada não vale mais.
    const vale = pessoa?.ativa && pessoa.telefoneVerificado === m.telefoneNovo && telefoneCanonico(pessoa.telefone) === m.telefoneNovo;
    if (vale && m.papelId && l.papeisNivel4.has(m.papelId)) l.efeito({ tipo: "papel", usuarioId: m.usuarioId!, papelId: m.papelId });
    else if (vale && m.carteiraDe) l.efeito({ tipo: "carteira", usuarioId: m.usuarioId!, carteiraDe: m.carteiraDe });
    else {
      l.mudancas.mudar(m, { situacao: "expirada", encerradaEm: l.agora });
      auditarMudanca(l, m, "mudanca_expirada", null);
      continue;
    }
    l.mudancas.mudar(m, { situacao: "aplicada", encerradaEm: l.agora });
    auditarMudanca(l, m, "mudanca_aplicada", null);
  }
}

