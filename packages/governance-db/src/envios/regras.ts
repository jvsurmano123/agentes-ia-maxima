/** Regras do porteiro comuns à memória e ao Postgres: funções puras e síncronas, sem acesso a dados. */
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { GovernanceError, assertUuid } from "../rules.js";
import type { AppendAuditLogInput } from "../types.js";
import {
  CLASSES_ENVIO,
  MODOS_ENVIO,
  type ClasseEnvio,
  type ComandoDeEnvio,
  type ConfiguracaoEnvio,
  type ConteudoDoEnvio,
  type DecisaoDeEnvio,
  type DestinoDoEnvio,
  type EnvioComConteudo,
  type EnvioRecord,
  type EstadoDoEnvio,
  type NovoEnvio,
  type ParecerDeEnvio,
  type PessoaRef,
  type PreferenciaEnvio,
  type ReciboDeEnvio,
  type ReservaDeEnvio,
  type ResultadoDaEntrega,
  type ResumoDeVolume,
} from "./tipos.js";

/** Reserva sem fim por mais que isto = processo caído. Maior que o limite da função (300 s). */
export const RESERVA_ENTREGA_MS = 6 * 60_000;
export const MAX_TENTATIVAS_ENTREGA = 3;
export const ESPERA_ENTRE_TENTATIVAS_MS = 5 * 60_000;
export const DIA_MS = 24 * 60 * 60_000;
export const SEMANA_MS = 7 * DIA_MS;
export const HORA_MS = 60 * 60_000;
export const LIMITE_LISTA = 200;
const MENSAGENS_PARA_SILENCIO = 5;

/** O texto traz o código do pedido: não é guardado, nem o hash dele, que deixaria descobrir o código. */
const ehLiberacao = (classe: ClasseEnvio) => classe === "liberacao" || classe === "liberacao_relogio";
/** A cobrança é refeita pela próxima execução da rotina; o operador vê o erro e decide. */
const REPETEM: readonly ClasseEnvio[] = ["aviso_sistema", "follow_up", "rotina"];
/** Só saem com a Organização em `aplicar`. */
export const CLASSES_QUE_DEPENDEM_DO_MODO: readonly ClasseEnvio[] = ["cobranca", "follow_up", "rotina"];
export const podeSairNoModo = (classe: ClasseEnvio, modo: ConfiguracaoEnvio["modo"]) => modo === "aplicar" || !CLASSES_QUE_DEPENDEM_DO_MODO.includes(classe);
const prioridade = (classe: ClasseEnvio) => CLASSES_ENVIO.indexOf(classe);

/** Linha da tabela, com o texto. É a mesma forma nos dois repositórios. */
export type LinhaDeEnvio = EnvioRecord & { conteudo: ConteudoDoEnvio | null };
export type MudancaDeEnvio = Partial<LinhaDeEnvio>;

export function semConteudo({ conteudo: _texto, ...registro }: LinhaDeEnvio): EnvioRecord {
  return registro;
}
export const temConteudo = (linha: LinhaDeEnvio): linha is EnvioComConteudo => linha.conteudo !== null;

const invalida = (mensagem: string) => new GovernanceError("ENTRADA_INVALIDA", mensagem);
const mais = (data: Date, ms: number) => new Date(data.getTime() + ms);

// ---------------------------------------------------------------------------
// Configuração (chave `envio` da Ficha)
// ---------------------------------------------------------------------------
const ConfiguracaoSchema = z.object({
  modo: z.enum(MODOS_ENVIO),
  horario: z
    .strictObject({ abre: z.number().int().min(0).max(1439), fecha: z.number().int().min(1).max(1440) })
    .refine(({ abre, fecha }) => abre < fecha)
    .optional(),
});

export function configuracaoDaFicha(ficha: Record<string, unknown> | null | undefined): ConfiguracaoEnvio {
  const lida = ConfiguracaoSchema.safeParse(ficha?.envio);
  return lida.success ? lida.data : { modo: "registrar" };
}

export function novaConfiguracao(
  atual: ConfiguracaoEnvio,
  patch: { modo?: ConfiguracaoEnvio["modo"]; horario?: ConfiguracaoEnvio["horario"] | null },
): ConfiguracaoEnvio {
  const horario = patch.horario === undefined ? atual.horario : (patch.horario ?? undefined);
  const nova = ConfiguracaoSchema.safeParse({ modo: patch.modo ?? atual.modo, ...(horario ? { horario } : {}) });
  if (!nova.success) throw invalida("Configuração de envio inválida.");
  return nova.data;
}

export const auditDaConfiguracao = (
  organizationId: string,
  operadorId: string,
  anterior: ConfiguracaoEnvio,
  nova: ConfiguracaoEnvio,
): AppendAuditLogInput => ({
  correlationId: `governance:${organizationId}`,
  userId: operadorId,
  eventType: "ficha.envio",
  payload: { anterior, nova },
});

// ---------------------------------------------------------------------------
// Reserva
// ---------------------------------------------------------------------------
/** Primeira trava da transação: serializa decisão, freio e saída das adiadas do mesmo destino. */
export const travaDoDestino = (organizationId: string, { tipo, id }: DestinoDoEnvio) => `envio:${organizationId}:${tipo}:${id}`;

export function validarDestino({ tipo, id }: DestinoDoEnvio): void {
  if (tipo !== "teste") assertUuid(id, "destino.id");
  else if (!/^[0-9a-f]{64}$/.test(id)) throw invalida("destino de teste deve ser o HMAC em hexadecimal.");
}

export function validarNovo(novo: NovoEnvio): NovoEnvio {
  for (const campo of ["chaveIdempotencia", "origem", "correlationId"] as const) {
    if (!/\S/.test(novo[campo])) throw invalida(`${campo} é obrigatório.`);
  }
  if (!CLASSES_ENVIO.includes(novo.classe)) throw invalida("classe de envio inválida.");
  validarDestino(novo.destino);
  const pessoas = [...(novo.pessoa ? [novo.pessoa] : []), ...(novo.mencionados ?? [])];
  for (const p of pessoas) {
    assertUuid(p.id, "pessoa.id");
    assertUuid(p.organizationId, "pessoa.organizationId");
  }
  if (novo.destino.tipo === "pessoa" && novo.pessoa?.id !== novo.destino.id) throw invalida("pessoa deve ser a do destino.");
  if ((novo.conteudo.assunto?.length ?? 0) > 160) throw invalida("assunto passa de 160 caracteres.");
  if (novo.valorReais != null && !(Math.abs(novo.valorReais) < 1e12)) throw invalida("valorReais inválido.");
  return novo;
}

type Gravacao = { tipo: "inserir"; linha: LinhaDeEnvio } | { tipo: "atualizar"; linha: LinhaDeEnvio; mudanca: MudancaDeEnvio };
export interface PlanoDeReserva {
  gravacao: Gravacao | null;
  resposta: ReservaDeEnvio;
  auditoria: AppendAuditLogInput | null;
}

export function auditDaDecisao(linha: EnvioRecord, decisao: string, calculada?: DecisaoDeEnvio): AppendAuditLogInput {
  return {
    correlationId: linha.correlationId,
    eventType: "porteiro.decisao",
    payload: {
      envioId: linha.id,
      classe: linha.classe,
      origem: linha.origem,
      chave: linha.chaveIdempotencia,
      destinoTipo: linha.destinoTipo,
      destinoId: linha.destinoId,
      modo: linha.modo,
      efetivo: linha.efetivo,
      decisao,
      motivo: linha.motivo,
      adiadoAte: linha.adiadoAte?.toISOString() ?? null,
      agrupadaEm: linha.agrupadaEm,
      calculada: calculada ? { tipo: calculada.tipo, motivo: "motivo" in calculada ? calculada.motivo : null } : null,
      textoHash: linha.textoHash,
      textoTamanho: linha.textoTamanho,
    },
  };
}

const RESPOSTA = { adiar: "adiado", bloquear: "bloqueado" } as const;

function recusarDuplicado(decisao: DecisaoDeEnvio): Exclude<DecisaoDeEnvio, { tipo: "duplicado" }> {
  if (decisao.tipo === "duplicado") throw invalida("A repetição da chave é decidida na reserva.");
  return decisao;
}

export const adiadaVencida = (linha: EnvioRecord, agora: Date) =>
  linha.decisao === "adiar" && linha.efetivo && linha.adiadoDesde !== null && agora.getTime() - linha.adiadoDesde.getTime() >= SEMANA_MS;

const bloquear = (motivo: string, agora: Date): MudancaDeEnvio => ({ decisao: "bloquear", motivo, decididoEm: agora, conteudo: null });
export const mudancaDeExpiracao = (agora: Date) => bloquear("expirado", agora);

const reservaDeEntrega = (agora: Date, valeAte: Date): MudancaDeEnvio => ({
  decisao: "enviar",
  motivo: null,
  decididoEm: agora,
  entrega: "pendente",
  reservaAte: mais(agora, RESERVA_ENTREGA_MS),
  valeAte,
});

/** Mudança de uma adiada depois da decisão nova. O texto só fica se ela puder voltar sozinha. */
function mudancaDaAdiada(
  linha: LinhaDeEnvio,
  decisao: Exclude<DecisaoDeEnvio, { tipo: "duplicado" }>,
  modo: ConfiguracaoEnvio["modo"],
  agora: Date,
  valeAte: Date,
): MudancaDeEnvio {
  if (decisao.tipo === "bloquear") return { modo, ...bloquear(decisao.motivo, agora) };
  if (decisao.tipo === "adiar") return { modo, motivo: decisao.motivo, adiadoAte: decisao.ate, decididoEm: agora };
  return { modo, ...reservaDeEntrega(agora, valeAte), conteudo: linha.repete ? linha.conteudo : null };
}

const podeTentarDeNovo = (linha: EnvioRecord, agora: Date) =>
  linha.entrega === "falhou" &&
  linha.tentativas < MAX_TENTATIVAS_ENTREGA &&
  agora < linha.valeAte &&
  (linha.proximaTentativaEm === null || linha.proximaTentativaEm <= agora);

export function planejarReserva(entrada: {
  organizationId: string;
  novo: NovoEnvio;
  anterior: LinhaDeEnvio | null;
  estado: Omit<EstadoDoEnvio, "registroAnterior">;
  decidir: (estado: EstadoDoEnvio) => ParecerDeEnvio;
}): PlanoDeReserva {
  const { organizationId, novo, anterior, estado, decidir } = entrada;
  const { agora } = novo;
  if (anterior && anterior.decisao !== "adiar") {
    if (podeTentarDeNovo(anterior, agora)) {
      return { gravacao: null, auditoria: null, resposta: { tipo: "enviar", envio: semConteudo(anterior), conteudo: anterior.conteudo ?? novo.conteudo } };
    }
    return { gravacao: null, auditoria: auditDaDecisao(anterior, "duplicado"), resposta: { tipo: "duplicado", envio: semConteudo(anterior) } };
  }

  const { modo } = estado.configuracao;
  const mudar = (linha: LinhaDeEnvio, mudanca: MudancaDeEnvio, conteudo: ConteudoDoEnvio, calculada?: DecisaoDeEnvio): PlanoDeReserva => {
    const depois = { ...linha, ...mudanca };
    const envio = semConteudo(depois);
    return {
      gravacao: { tipo: "atualizar", linha, mudanca },
      auditoria: auditDaDecisao(depois, depois.decisao, calculada),
      resposta: depois.decisao === "enviar" ? { tipo: "enviar", envio, conteudo } : { tipo: RESPOSTA[depois.decisao], envio },
    };
  };
  if (anterior && adiadaVencida(anterior, agora)) return mudar(anterior, mudancaDeExpiracao(agora), novo.conteudo);

  const parecer = decidir({
    ...estado,
    registroAnterior: anterior ? { id: anterior.id, modo: anterior.modo, decisao: "adiar", adiadoDesde: anterior.adiadoDesde! } : null,
  });
  const decisao = recusarDuplicado(parecer.decisao);
  if (anterior) {
    if (!parecer.efetivo) return { gravacao: null, auditoria: null, resposta: { tipo: "adiado", envio: semConteudo(anterior) } };
    return mudar(anterior, mudancaDaAdiada(anterior, decisao, modo, agora, novo.valeAte), anterior.conteudo ?? novo.conteudo, parecer.calculada);
  }

  const { texto, assunto, mediaUrl } = novo.conteudo;
  const repete = REPETEM.includes(novo.classe);
  const sai = parecer.efetivo && decisao.tipo === "enviar";
  const guarda = parecer.efetivo && !ehLiberacao(novo.classe) && (decisao.tipo === "adiar" || (sai && repete));
  const linha: LinhaDeEnvio = {
    id: randomUUID(),
    organizationId,
    chaveIdempotencia: novo.chaveIdempotencia,
    classe: novo.classe,
    origem: novo.origem,
    correlationId: novo.correlationId,
    destinoTipo: novo.destino.tipo,
    destinoId: novo.destino.id,
    pessoaId: novo.pessoa?.id ?? null,
    pessoaOrganizationId: novo.pessoa?.organizationId ?? null,
    mencionados: (novo.mencionados ?? []).map(({ id, organizationId: org }) => ({ id, organizationId: org })),
    sensivel: novo.sensivel,
    nivelMinimo: novo.nivelMinimo,
    valorReais: novo.valorReais == null ? null : Math.round(novo.valorReais * 100) / 100,
    referencia: novo.referencia ?? null,
    modo,
    efetivo: parecer.efetivo,
    decisao: decisao.tipo,
    motivo: decisao.tipo === "enviar" ? null : decisao.motivo,
    decididoEm: agora,
    adiadoDesde: decisao.tipo === "adiar" ? agora : null,
    adiadoAte: decisao.tipo === "adiar" ? decisao.ate : null,
    agrupadaEm: null,
    repete,
    entrega: null,
    tentativas: 0,
    reservaAte: null,
    proximaTentativaEm: null,
    valeAte: novo.valeAte,
    sessao: null,
    providerMessageId: null,
    enviadoEm: null,
    entregueEm: null,
    lidaEm: null,
    falhouEm: null,
    textoHash: ehLiberacao(novo.classe) ? null : createHash("sha256").update(texto).digest("hex"),
    textoTamanho: texto.length,
    conteudo: guarda ? { texto, ...(assunto ? { assunto } : {}), ...(mediaUrl ? { mediaUrl } : {}) } : null,
    criadoEm: agora,
    ...(sai ? reservaDeEntrega(agora, novo.valeAte) : {}),
  };
  const envio = semConteudo(linha);
  let resposta: ReservaDeEnvio;
  if (!parecer.efetivo) resposta = { tipo: "registrado", envio };
  else if (decisao.tipo === "enviar") resposta = { tipo: "enviar", envio, conteudo: novo.conteudo };
  else resposta = { tipo: RESPOSTA[decisao.tipo], envio };
  return { gravacao: { tipo: "inserir", linha }, auditoria: auditDaDecisao(linha, decisao.tipo, parecer.calculada), resposta };
}

// ---------------------------------------------------------------------------
// Entrega
// ---------------------------------------------------------------------------
export const auditDaEntrega = (linha: EnvioRecord): AppendAuditLogInput => ({
  correlationId: linha.correlationId,
  eventType: "porteiro.entrega",
  payload: {
    envioId: linha.id,
    classe: linha.classe,
    entrega: linha.entrega,
    motivo: linha.motivo,
    tentativa: linha.tentativas,
    proximaTentativaEm: linha.proximaTentativaEm?.toISOString() ?? null,
  },
});

export function mudancaAoIniciar(linha: LinhaDeEnvio, agora: Date): MudancaDeEnvio | null {
  const pendente = linha.entrega === "pendente" && agora < linha.valeAte;
  if (!pendente && !podeTentarDeNovo(linha, agora)) return null;
  return {
    entrega: "enviando",
    motivo: null,
    tentativas: linha.tentativas + 1,
    proximaTentativaEm: null,
    reservaAte: mais(agora, RESERVA_ENTREGA_MS),
    conteudo: linha.repete ? linha.conteudo : null,
  };
}

const FIM: MudancaDeEnvio = { motivo: null, reservaAte: null, proximaTentativaEm: null, conteudo: null };

function falhar(linha: LinhaDeEnvio, agora: Date): MudancaDeEnvio {
  const proxima = mais(agora, ESPERA_ENTRE_TENTATIVAS_MS);
  const volta = linha.repete && linha.conteudo !== null && linha.tentativas < MAX_TENTATIVAS_ENTREGA && proxima < linha.valeAte;
  return { ...FIM, entrega: "falhou", ...(volta ? { proximaTentativaEm: proxima, conteudo: linha.conteudo } : {}) };
}

export function mudancaAoConcluir(linha: LinhaDeEnvio, resultado: ResultadoDaEntrega, agora: Date): MudancaDeEnvio | null {
  const { entrega } = linha;
  // `incerta` ainda aceita a resposta que chegou tarde; o contrário (dúvida virar nova tentativa) nunca.
  const chamouOCanal = entrega === "enviando" || entrega === "incerta";
  switch (resultado.tipo) {
    case "aceita":
      if (!chamouOCanal) return null;
      return {
        ...FIM,
        entrega: "aceita",
        enviadoEm: agora,
        sessao: resultado.sessao,
        providerMessageId: resultado.providerMessageId?.trim() || null,
      };
    case "incerta":
      return entrega === "enviando" ? { ...FIM, entrega: "incerta" } : null;
    case "falhou":
      return chamouOCanal || entrega === "pendente" ? falhar(linha, agora) : null;
    case "cancelada":
      return chamouOCanal || entrega === "pendente" ? { ...FIM, entrega: "cancelada", motivo: resultado.motivo } : null;
    case "adiada":
      if (entrega !== "enviando") return null;
      return {
        ...FIM,
        entrega: null,
        tentativas: 0,
        decisao: "adiar",
        motivo: resultado.motivo,
        decididoEm: agora,
        adiadoDesde: linha.adiadoDesde ?? agora,
        adiadoAte: resultado.ate,
        conteudo: ehLiberacao(linha.classe) ? null : resultado.conteudo,
      };
  }
}

/** Entrega parada ou repetição que perdeu o prazo; `null` se ainda vale. */
export function mudancaDoVencimento(linha: LinhaDeEnvio, agora: Date): MudancaDeEnvio | null {
  if (linha.reservaAte && linha.reservaAte <= agora) {
    if (linha.entrega === "pendente") return { ...falhar(linha, agora), motivo: "interrompida" };
    if (linha.entrega === "enviando") return { ...FIM, entrega: "incerta", motivo: "interrompida" };
  }
  if (linha.proximaTentativaEm && linha.valeAte <= agora) return { ...FIM, motivo: "sem_prazo" };
  return null;
}

/** Estado só avança; a entrega confirmada vence o aviso de falha, em qualquer ordem de chegada. */
export function mudancaDoRecibo(linha: EnvioRecord, { estado, em }: ReciboDeEnvio): MudancaDeEnvio | null {
  const cedo = (atual: Date | null) => (atual && atual <= em ? atual : em);
  if (estado === "falhou") return linha.entregueEm || linha.lidaEm || linha.falhouEm ? null : { falhouEm: em };
  return { entregueEm: cedo(linha.entregueEm), falhouEm: null, ...(estado === "lida" ? { lidaEm: cedo(linha.lidaEm) } : {}) };
}

export function validarRecibo(recibo: ReciboDeEnvio): ReciboDeEnvio {
  const providerMessageId = recibo.providerMessageId.trim();
  if (!recibo.sessao || !providerMessageId) throw invalida("Recibo sem sessão ou sem identificador da mensagem.");
  return { ...recibo, providerMessageId };
}

/** Recibo guardado antes disto já não é lido: `maxima_app` não apaga linhas. */
export const reciboValeDesde = (agora: Date) => mais(agora, -SEMANA_MS);
export const porOcorrencia = (a: ReciboDeEnvio, b: ReciboDeEnvio) => a.em.getTime() - b.em.getTime() || (a.estado < b.estado ? -1 : 1);

export const limiteDaLista = (limite = 50) => Math.max(1, Math.min(LIMITE_LISTA, Math.trunc(limite)));

// ---------------------------------------------------------------------------
// Saída das adiadas
// ---------------------------------------------------------------------------
/** Maior valor primeiro, sem valor por último; empate por classe e antiguidade. */
export const porValor = (a: EnvioRecord, b: EnvioRecord): number => {
  if (a.valorReais !== b.valorReais) return a.valorReais === null ? 1 : b.valorReais === null ? -1 : b.valorReais - a.valorReais;
  return prioridade(a.classe) - prioridade(b.classe) || a.criadoEm.getTime() - b.criadoEm.getTime() || (a.id < b.id ? -1 : 1);
};
export const porFila = (a: EnvioRecord, b: EnvioRecord): number =>
  prioridade(a.classe) - prioridade(b.classe) || a.criadoEm.getTime() - b.criadoEm.getTime() || (a.id < b.id ? -1 : 1);

/** Com anexo, ou já conjunta e adiada de novo. */
export const saiSozinha = ({ mediaUrl, partes }: ConteudoDoEnvio): boolean => mediaUrl !== undefined || partes !== undefined;

export const mudancaAoTirar = (motivo: string, agora: Date): MudancaDeEnvio => ({ ...bloquear(motivo, agora), agrupadaEm: null });
export function semAsTiradas({ referencia }: LinhaDeEnvio, tiradas: readonly string[]): MudancaDeEnvio {
  const envios = Array.isArray(referencia?.envios) ? referencia.envios : [];
  return { referencia: { ...referencia, envios: envios.filter((id) => !tiradas.includes(id as string)) } };
}

export interface PlanoDeSaida {
  mudancas: { linha: LinhaDeEnvio; mudanca: MudancaDeEnvio }[];
  conjunto: LinhaDeEnvio | null;
  saida: { envio: EnvioRecord; conteudo: ConteudoDoEnvio; filhas: EnvioRecord[] } | null;
}

export function planejarSaida(entrada: {
  /** Adiadas do destino que já podem sair. */
  linhas: LinhaDeEnvio[];
  agora: Date;
  valeAte: Date;
  estadoDe: (linha: EnvioRecord) => Omit<EstadoDoEnvio, "registroAnterior">;
  reavaliar: (envio: EnvioComConteudo, estado: EstadoDoEnvio) => DecisaoDeEnvio;
  montar: (envios: EnvioComConteudo[]) => { quantas: number; conteudo: ConteudoDoEnvio };
}): PlanoDeSaida {
  const { agora, valeAte, estadoDe, reavaliar, montar } = entrada;
  const mudancas: PlanoDeSaida["mudancas"] = [];
  const prontas: EnvioComConteudo[] = [];
  for (const linha of entrada.linhas.filter(temConteudo).sort(porValor)) {
    if (adiadaVencida(linha, agora)) {
      mudancas.push({ linha, mudanca: mudancaDeExpiracao(agora) });
      continue;
    }
    const estado = estadoDe(linha);
    const registroAnterior = { id: linha.id, modo: linha.modo, decisao: "adiar" as const, adiadoDesde: linha.adiadoDesde! };
    const decisao = recusarDuplicado(reavaliar(structuredClone(linha), { ...estado, registroAnterior }));
    if (decisao.tipo === "enviar") prontas.push(linha);
    else mudancas.push({ linha, mudanca: mudancaDaAdiada(linha, decisao, estado.configuracao.modo, agora, valeAte) });
  }
  const primeira = prontas[0];
  if (!primeira) return { mudancas, conjunto: null, saida: null };

  const candidatas = saiSozinha(primeira.conteudo) ? [primeira] : prontas.filter((p) => !saiSozinha(p.conteudo));
  const montagem = candidatas.length > 1 ? montar(structuredClone(candidatas)) : null;
  const juntas = candidatas.slice(0, montagem?.quantas ?? 1);
  const { modo } = estadoDe(primeira).configuracao;
  if (!montagem || juntas.length === 1) {
    const mudanca = mudancaDaAdiada(primeira, { tipo: "enviar" }, modo, agora, valeAte);
    mudancas.push({ linha: primeira, mudanca });
    const envio = semConteudo({ ...primeira, ...mudanca });
    return { mudancas, conjunto: null, saida: { envio, conteudo: primeira.conteudo, filhas: [envio] } };
  }

  const { conteudo } = montagem;
  const id = randomUUID();
  const conjunto: LinhaDeEnvio = {
    ...primeira,
    id,
    chaveIdempotencia: `adiadas:${id}`,
    classe: [...juntas].sort(porFila)[0]!.classe,
    origem: "adiadas",
    mencionados: [...new Map(juntas.flatMap((j) => j.mencionados).map((m) => [m.id, m])).values()],
    sensivel: juntas.some((j) => j.sensivel),
    nivelMinimo: Math.max(...juntas.map((j) => j.nivelMinimo)),
    valorReais: null,
    referencia: { envios: juntas.map((j) => j.id) },
    modo,
    adiadoDesde: null,
    adiadoAte: null,
    repete: true,
    textoHash: createHash("sha256").update(conteudo.texto).digest("hex"),
    textoTamanho: conteudo.texto.length,
    conteudo,
    criadoEm: agora,
    ...reservaDeEntrega(agora, valeAte),
  };
  const filhas = juntas.map((linha) => {
    const mudanca: MudancaDeEnvio = { modo, decisao: "enviar", motivo: null, decididoEm: agora, agrupadaEm: id, conteudo: null };
    mudancas.push({ linha, mudanca });
    return semConteudo({ ...linha, ...mudanca });
  });
  return { mudancas, conjunto, saida: { envio: semConteudo(conjunto), conteudo, filhas } };
}

// ---------------------------------------------------------------------------
// Preferência da pessoa
// ---------------------------------------------------------------------------
export const preferenciaVazia = (usuarioId: string): PreferenciaEnvio => ({
  usuarioId,
  paradoEm: null,
  pausadoAte: null,
  soTarde: false,
  comandoEm: null,
  ultimaMensagemEm: null,
});

/** Vale o último comando, pela hora da mensagem; `null` se `em` é anterior ao que já vale. */
export function aplicarComando(atual: PreferenciaEnvio, comando: ComandoDeEnvio, em: Date): PreferenciaEnvio | null {
  if (atual.comandoEm && em < atual.comandoEm) return null;
  const base = { ...atual, comandoEm: em, paradoEm: null, pausadoAte: null };
  switch (comando) {
    case "parar":
      return { ...base, paradoEm: em };
    case "pausar":
      return { ...base, pausadoAte: mais(em, SEMANA_MS) };
    case "so_tarde":
      return { ...base, soTarde: true };
    case "voltar":
      return { ...base, soTarde: false };
  }
}

export const auditDaPreferencia = (preferencia: PreferenciaEnvio, comando: ComandoDeEnvio): AppendAuditLogInput => ({
  correlationId: `governance:${preferencia.usuarioId}`,
  userId: preferencia.usuarioId,
  eventType: "preferencia.envio",
  payload: { comando, em: preferencia.comandoEm?.toISOString() ?? null, pausadoAte: preferencia.pausadoAte?.toISOString() ?? null },
});

/** "Parar" não alcança liberação nem o que a equipe escreve à mão. */
export function mudancaAoParar(linha: LinhaDeEnvio, agora: Date): MudancaDeEnvio | null {
  if (ehLiberacao(linha.classe) || linha.classe === "operador_manual" || !linha.efetivo) return null;
  if (linha.decisao === "adiar") return bloquear("pessoa_pediu_parar", agora);
  if (linha.entrega === "falhou" && linha.proximaTentativaEm) return { ...FIM, entrega: "cancelada", motivo: "pessoa_pediu_parar" };
  return null;
}

/** Sem entrega, a mudança foi de decisão (caiu, ou voltou a esperar); com ela, é fim da entrega. */
export const auditDaMudanca = (linha: EnvioRecord) => (linha.entrega ? auditDaEntrega(linha) : auditDaDecisao(linha, linha.decisao));

// ---------------------------------------------------------------------------
// Volume
// ---------------------------------------------------------------------------
export const chaveDaPessoa = (p: PessoaRef) => `${p.organizationId}:${p.id}`;

export const pessoaDe = (linha: EnvioRecord): PessoaRef | null =>
  linha.pessoaId && linha.pessoaOrganizationId ? { id: linha.pessoaId, organizationId: linha.pessoaOrganizationId } : null;

/** Quem recebeu a mensagem: a pessoa do destino e as marcadas no grupo, uma vez cada. */
export function recebedoresDe(linha: EnvioRecord): PessoaRef[] {
  const pessoa = pessoaDe(linha);
  return [...new Map([...(pessoa ? [pessoa] : []), ...linha.mencionados].map((p) => [chaveDaPessoa(p), p])).values()];
}

export const contaNoVolume = (linha: EnvioRecord, agora: Date) =>
  linha.entrega === "aceita" &&
  linha.destinoTipo !== "teste" &&
  linha.falhouEm === null &&
  linha.enviadoEm !== null &&
  linha.enviadoEm > mais(agora, -SEMANA_MS) &&
  linha.enviadoEm <= agora;

/** `preferencias`: as da Organização e as de quem recebeu, mesmo de outra Organização. */
export function resumirVolume(
  linhas: EnvioRecord[],
  preferencias: { pessoa: PessoaRef; preferencia: PreferenciaEnvio }[],
  agora: Date,
  fuso: string,
): ResumoDeVolume {
  const dia = new Intl.DateTimeFormat("sv-SE", { timeZone: fuso });
  const porDia = new Map<string, ResumoDeVolume["porDia"][number]>();
  const pessoas = new Map<string, { pessoa: PessoaRef; quantidade: number; primeira: Date }>();
  for (const linha of linhas) {
    if (!contaNoVolume(linha, agora)) continue;
    const em = linha.enviadoEm!;
    for (const pessoa of recebedoresDe(linha)) {
      const chave = chaveDaPessoa(pessoa);
      const total = pessoas.get(chave) ?? { pessoa, quantidade: 0, primeira: em };
      pessoas.set(chave, { pessoa, quantidade: total.quantidade + 1, primeira: em < total.primeira ? em : total.primeira });
      const doDia = `${dia.format(em)}|${linha.classe}|${chave}`;
      const item = porDia.get(doDia) ?? { pessoa, classe: linha.classe, dia: dia.format(em), quantidade: 0 };
      porDia.set(doDia, { ...item, quantidade: item.quantidade + 1 });
    }
  }
  const daPessoa = new Map(preferencias.map((p) => [chaveDaPessoa(p.pessoa), p]));
  const parados = [...daPessoa.values()].flatMap(({ pessoa, preferencia }) => (preferencia.paradoEm ? [{ pessoa, em: preferencia.paradoEm }] : []));
  const silenciosas = [...pessoas.entries()]
    .filter(([chave, { quantidade, primeira }]) => {
      const ultima = daPessoa.get(chave)?.preferencia.ultimaMensagemEm;
      return quantidade >= MENSAGENS_PARA_SILENCIO && (!ultima || ultima < primeira);
    })
    .map(([, { pessoa, quantidade }]) => ({ pessoa, quantidade }));
  const emAlerta = new Set([
    ...parados.filter(({ em }) => em > mais(agora, -SEMANA_MS)).map(({ pessoa }) => chaveDaPessoa(pessoa)),
    ...silenciosas.map(({ pessoa }) => chaveDaPessoa(pessoa)),
  ]).size;
  return {
    porDia: [...porDia.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item),
    parados: parados.sort((a, b) => b.em.getTime() - a.em.getTime() || (a.pessoa.id < b.pessoa.id ? -1 : 1)),
    silenciosas: silenciosas.sort((a, b) => b.quantidade - a.quantidade || (a.pessoa.id < b.pessoa.id ? -1 : 1)),
    recebedores: pessoas.size,
    emAlerta,
    alerta: emAlerta * 10 > pessoas.size,
  };
}
