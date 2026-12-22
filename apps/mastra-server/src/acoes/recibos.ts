/**
 * O que aconteceu com cada cobrança depois do envio: canal aceitou, entregou, a pessoa leu, respondeu, ou falhou.
 * O envio do porteiro é a fonte; a cobrança só acompanha, e só avança.
 */
import type { MessageReceiptEvent } from "@maxima/channel-whatsapp";
import type { AcoesStore, AutorAcoes, EnvioRecord, EnviosStore, ReciboDeEnvio } from "@maxima/governance-db";
import type { CobrancaAcao, ResultadoCobrancaAcao } from "@maxima/shared-types";

export interface StoreDeCobrancas {
  acoes: AcoesStore;
  envios: EnviosStore;
}

/** Adiadas que saem juntas: só as primeiras entram com assunto na mensagem (o mesmo `MAX_ASSUNTOS` do porteiro). */
const ASSUNTOS_NA_MENSAGEM_CONJUNTA = 3;

const autorDoEnvio = (envio: EnvioRecord): AutorAcoes => ({
  correlationId: envio.correlationId,
  userId: null,
  agentId: null,
  nome: "Cobrança automática",
});

const listaDeIds = (valor: unknown): string[] => (Array.isArray(valor) ? valor.filter((v): v is string => typeof v === "string") : []);
/** Envios das adiadas que esta mensagem juntou, na ordem da mensagem. */
export const enviosJuntados = (envio: EnvioRecord): string[] => listaDeIds(envio.referencia?.envios);

/** O que o envio diz da cobrança. Entrega confirmada vence o aviso de falha. */
export function resultadoDaCobranca(envio: EnvioRecord): ResultadoCobrancaAcao {
  if (envio.decisao === "bloquear") return "bloqueada";
  // Só medição: nada saiu.
  if (!envio.efetivo) return "falhou";
  if (envio.falhouEm && !envio.entregueEm) return "falhou";
  switch (envio.entrega) {
    case "aceita":
    case "incerta":
    case "falhou":
      return envio.entrega;
    case "cancelada":
      return "falhou";
    default:
      return "aguardando";
  }
}

export interface CobrancaConferida {
  cobranca: CobrancaAcao;
  /** A mensagem que levou (ou vai levar) a cobrança; `null` = nenhum envio encontrado. */
  envio: EnvioRecord | null;
  resultado: ResultadoCobrancaAcao;
}

/** Só leitura. A cobrança que entrou apenas em "e mais N" de uma mensagem conjunta não foi feita. */
export async function conferirCobrancas(
  { envios }: Pick<StoreDeCobrancas, "envios">,
  org: string,
  cobrancas: readonly CobrancaAcao[],
): Promise<CobrancaConferida[]> {
  const lidos = new Map<string, Promise<EnvioRecord | null>>();
  const ler = (id: string) => {
    if (!lidos.has(id)) lidos.set(id, envios.obterEnvio(org, id));
    return lidos.get(id)!;
  };
  /** Queda entre o envio e a gravação do resultado: a cobrança ficou sem o id, mas o envio cita a cobrança. */
  const procurar = async (c: CobrancaAcao) =>
    (await envios.listarEnvios(org, { pessoaId: c.destinatarioId, desde: new Date(c.em), limite: 200 })).find((e) =>
      listaDeIds(e.referencia?.cobrancas).includes(c.id),
    ) ?? null;

  const saida: CobrancaConferida[] = [];
  for (const cobranca of cobrancas) {
    // Estado final: a nova tentativa do dia reusa o mesmo envio, mas é outra cobrança.
    const encerrada = cobranca.resultado === "falhou" || cobranca.resultado === "bloqueada";
    const proprio = cobranca.envioId ? await ler(cobranca.envioId) : await procurar(cobranca);
    const envio = proprio?.agrupadaEm ? await ler(proprio.agrupadaEm) : proprio;
    const ficouDeFora = proprio?.agrupadaEm && envio && enviosJuntados(envio).indexOf(proprio.id) >= ASSUNTOS_NA_MENSAGEM_CONJUNTA;
    const resultado = encerrada || !envio ? cobranca.resultado : ficouDeFora ? "falhou" : resultadoDaCobranca(envio);
    saida.push({ cobranca, envio, resultado });
  }
  return saida;
}

/** Grava o que mudou desde a última leitura. */
export async function gravarConferidas(
  { acoes }: Pick<StoreDeCobrancas, "acoes">,
  org: string,
  conferidas: readonly CobrancaConferida[],
  agora: Date,
): Promise<void> {
  // Uma gravação por mensagem: um evento só no plano, com todas as ações dela.
  const porEnvio = new Map<string, { envio: EnvioRecord; envioId: string; resultado: ResultadoCobrancaAcao; ids: string[] }>();
  for (const { cobranca, envio, resultado } of conferidas) {
    if (!envio || (resultado === cobranca.resultado && cobranca.envioId)) continue;
    const envioId = cobranca.envioId ?? envio.id;
    const grupo = porEnvio.get(`${envioId}:${resultado}`) ?? { envio, envioId, resultado, ids: [] };
    grupo.ids.push(cobranca.id);
    porEnvio.set(`${envioId}:${resultado}`, grupo);
  }
  for (const { envio, envioId, resultado, ids } of porEnvio.values()) {
    await acoes.resolverCobrancas(org, ids, { resultado, envioId }, autorDoEnvio(envio), agora);
  }
}

/** Leva o estado de um envio às cobranças que ele carregou. Envio que não é de cobrança não muda nada. */
export async function atualizarCobrancasDoEnvio(store: StoreDeCobrancas, envio: EnvioRecord, agora: Date): Promise<void> {
  const org = envio.organizationId;
  const cobrancas = await store.acoes.listarCobrancas(org, { envioId: [envio.id, ...enviosJuntados(envio)] });
  await gravarConferidas(store, org, await conferirCobrancas(store, org, cobrancas), agora);
}

/**
 * Recibo do canal (`message.receipt`). `receber` grava no envio e guarda o que chegou antes do código
 * (`criarRecibos` do porteiro, que também o aplica depois da entrega).
 */
export async function tratarRecibo(
  deps: { store: StoreDeCobrancas; receber(recibo: ReciboDeEnvio): Promise<EnvioRecord | null>; now(): Date },
  { sessionId, providerMessageId, estado, em }: MessageReceiptEvent,
): Promise<void> {
  const envio = await deps.receber({ sessao: sessionId, providerMessageId, estado, em: new Date(em) });
  if (envio) await atualizarCobrancasDoEnvio(deps.store, envio, deps.now());
}

export type EstadoDaCobranca = "aguardando" | "aceita" | "entregue" | "lida" | "respondida" | "falhou" | "incerta" | "bloqueada";

export interface SituacaoDaCobranca {
  cobranca: CobrancaAcao;
  /** O ponto mais adiantado a que ela chegou. */
  estado: EstadoDaCobranca;
  /** "lida" só com aviso do provedor. `null` = a mensagem não saiu. */
  leitura: "lida" | "sem confirmação" | null;
}

export function situacaoDaCobranca({ cobranca, envio, resultado }: CobrancaConferida): SituacaoDaCobranca {
  const saiu = resultado === "aceita" || resultado === "incerta";
  const leitura = !saiu ? null : envio?.lidaEm ? "lida" : "sem confirmação";
  const estado = (): EstadoDaCobranca => {
    if (cobranca.respondidaEm) return "respondida";
    if (resultado !== "aceita") return resultado;
    return envio?.lidaEm ? "lida" : envio?.entregueEm ? "entregue" : "aceita";
  };
  return { cobranca, estado: estado(), leitura };
}

export async function situacaoDasCobrancas(
  store: StoreDeCobrancas,
  org: string,
  filtro: Parameters<AcoesStore["listarCobrancas"]>[1],
): Promise<SituacaoDaCobranca[]> {
  const cobrancas = await store.acoes.listarCobrancas(org, filtro);
  return (await conferirCobrancas(store, org, cobrancas)).map(situacaoDaCobranca);
}
