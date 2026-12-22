import type { ConteudoDoEnvio, EnvioRecord, PessoaRef, ResultadoDaEntrega } from "@maxima/governance-db";
import type { WhatsAppChannelAdapter } from "@maxima/channel-whatsapp";
import type { OutboundChannelMessage } from "@maxima/shared-types";
import { textoDoErro } from "../env.js";
import { lerFuso, marcar, marcarPessoas, resolverDestino, type DepsDoContexto, type DestinoResolvido } from "./contexto.js";
import { HORARIO_PADRAO, type ClasseDeEnvio, type PedidoDeEnvio } from "./contrato.js";
import { darParecer } from "./modo.js";
import { conteudoConjunto } from "./conjunta.js";
import type { Ganchos, ResultadoDoPorteiro } from "./porta.js";

/** Mensagem que o canal aceitou, para o histórico da conversa. Nunca é de liberação. */
export interface MensagemEntregue {
  organizationId: string;
  envioId: string;
  classe: ClasseDeEnvio;
  origem: string;
  correlationId: string;
  referencia: Record<string, unknown> | null;
  sessao: string;
  chatId: string;
  canal: "whatsapp_group" | "whatsapp_dm";
  titulo: string | null;
  grupoId: string | null;
  pessoa: PessoaRef | null;
  texto: string;
  providerMessageId: string | null;
  enviadoEm: Date;
}

export interface DepsDoPorteiro extends DepsDoContexto {
  canal: Pick<WhatsAppChannelAdapter, "sendNow">;
  /** Esperar o ritmo do número antes de cada envio (gateway real). */
  espacar: boolean;
  /** `MAXIMA_ROTINAS_MODO` em `real`? Sem isso, rotina, cobrança e follow-up não saem. */
  rotinasLigadas(): boolean;
  registrarNoHistorico(mensagem: MensagemEntregue): Promise<void>;
  /** Aplica o recibo que chegou antes do código (`criarRecibos().aposConcluir`). */
  aposConcluir?(entrega: { sessao: string; providerMessageId: string }): Promise<void>;
  /**
   * A mensagem que esperou ainda faz sentido? Rotina com a mesma versão e em `real`, ação ainda aberta.
   * Vale para a adiada e para a repetição, que não trazem ganchos. Ausente = sim.
   */
  aindaVale?(envio: EnvioRecord): Promise<boolean>;
}

class Veto extends Error {}
/** O horário fechou durante o ritmo do número. */
class Espera extends Error {
  constructor(readonly ate: Date, readonly motivo: string) {
    super(motivo);
  }
}
class NaoComecou extends Error {}

/** Respostas do provedor que não garantem nada: 408 é demora, e a Evolution devolve 400 até depois de entregar. */
const STATUS_EM_DUVIDA: ReadonlySet<number> = new Set([400, 408]);

/** O provedor recusou ou nem foi alcançado. Na dúvida, `false`. */
export function recusaCerta(error: unknown): boolean {
  for (let e = error, i = 0; e instanceof Error && i < 5; e = e.cause, i += 1) {
    const { status, code } = e as { status?: unknown; code?: unknown };
    if (typeof status === "number") return status >= 400 && status < 500 && !STATUS_EM_DUVIDA.has(status);
    if (typeof code === "string" && /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT)$/.test(code)) return true;
  }
  return false;
}

export const ehDeLiberacao = (classe: ClasseDeEnvio): boolean => classe === "liberacao" || classe === "liberacao_relogio";

/**
 * O que impede o pedido de sair agora, pelo banco deste instante. `espera`: pode voltar a valer (horário,
 * modo desligado); `ate`: quando o horário abre. Não repete a decisão gravada: serve de veto.
 */
export async function impedimentoAgora(
  deps: DepsDoPorteiro,
  pedido: PedidoDeEnvio,
): Promise<{ destino: DestinoResolvido | null; impedimento: { motivo: string; espera: boolean; ate?: Date } | null }> {
  const org = await deps.store.getOrganizacao(pedido.organizationId);
  if (!org) return { destino: null, impedimento: { motivo: "destino_invalido", espera: false } };
  const destino = await resolverDestino(deps, org, pedido);
  const { pessoa } = destino;
  const [configuracao, preferencia] = await Promise.all([
    deps.store.envios.lerConfiguracaoEnvio(org.id),
    pessoa ? deps.store.envios.lerPreferencia(pessoa.organizationId, pessoa.id) : null,
  ]);
  const contexto = {
    operadorAutenticado: pedido.classe === "operador_manual",
    registroAnterior: null,
    destino: destino.cadastro,
    chatEhGrupo: destino.chatEhGrupo,
    preferencia,
    horario: configuracao.horario ?? HORARIO_PADRAO,
    fuso: lerFuso(org.parametrosMetodologia),
    enviosNaUltimaHora: 0,
  };
  const parecer = darParecer(pedido, contexto, { modo: configuracao.modo, rotinasLigadas: deps.rotinasLigadas() }, deps.now());
  const { decisao } = parecer;
  if (decisao.tipo === "bloquear") return { destino, impedimento: { motivo: decisao.motivo, espera: false } };
  if (!parecer.efetivo) return { destino, impedimento: { motivo: "envio_desligado", espera: true } };
  if (decisao.tipo === "adiar") return { destino, impedimento: { motivo: decisao.motivo, espera: true, ate: decisao.ate } };
  return { destino, impedimento: null };
}

const filhaDaParte = async ({ store }: DepsDoPorteiro, conjunta: EnvioRecord, envioId: string): Promise<EnvioRecord | null> => {
  const filha = await store.envios.obterEnvio(conjunta.organizationId, envioId);
  return filha?.agrupadaEm === conjunta.id ? filha : null;
};

/** A conjunta vale enquanto alguma parte valer. */
export async function envioAindaVale(deps: DepsDoPorteiro, envio: EnvioRecord, { partes }: ConteudoDoEnvio): Promise<boolean> {
  if (!deps.aindaVale) return true;
  if (!partes) return deps.aindaVale(envio);
  for (const { envioId } of partes) {
    const filha = await filhaDaParte(deps, envio, envioId);
    if (filha && (await deps.aindaVale(filha))) return true;
  }
  return false;
}

/** Tira da conjunta só as partes que deixaram de valer. Sem nenhuma, veta. */
async function soAsQueValem(deps: DepsDoPorteiro, conjunta: EnvioRecord, conteudo: ConteudoDoEnvio): Promise<ConteudoDoEnvio> {
  const partes: NonNullable<ConteudoDoEnvio["partes"]> = [];
  const saem: { id: string; motivo: string }[] = [];
  for (const parte of conteudo.partes ?? []) {
    const filha = await filhaDaParte(deps, conjunta, parte.envioId);
    if (!filha) continue;
    const { impedimento } = await impedimentoAgora(deps, pedidoDaLinha(filha, { texto: parte.texto }));
    // O horário é o mesmo para todas e já foi conferido na conjunta.
    if (impedimento && !impedimento.ate) saem.push({ id: filha.id, motivo: impedimento.motivo });
    else if (deps.aindaVale && !(await deps.aindaVale(filha))) saem.push({ id: filha.id, motivo: "deixou_de_valer" });
    else partes.push(parte);
  }
  if (partes.length === 0) throw new Veto(saem[0]?.motivo ?? "deixou_de_valer");
  if (saem.length > 0) await deps.store.envios.tirarDaConjunta(conjunta.organizationId, conjunta.id, saem, deps.now());
  return conteudoConjunto(partes, conteudo.resto ?? 0);
}

/** Entrega uma linha já reservada. Nenhuma transação fica aberta durante a chamada ao canal. */
export async function entregar(
  deps: DepsDoPorteiro,
  entrada: {
    envio: EnvioRecord;
    conteudo: ConteudoDoEnvio;
    pedido: PedidoDeEnvio;
    destino: DestinoResolvido;
    ganchos?: Ganchos;
    /** Adiada ou repetição: confere também `aindaVale`. */
    esperou?: boolean;
  },
): Promise<ResultadoDoPorteiro> {
  const { envio, conteudo, pedido, destino, ganchos = {}, esperou = false } = entrada;
  const { store, now } = deps;
  const org = envio.organizationId;
  const { endereco } = destino;

  /** O resultado do canal vale mais que o registro dele: falha ao gravar não vira nova tentativa. */
  const concluir = async (resultado: ResultadoDaEntrega) => {
    try {
      return await store.envios.concluirEntrega(org, envio.id, resultado, now());
    } catch (error) {
      console.error(`[porteiro] falha ao gravar a entrega ${envio.id} (${resultado.tipo}) [correlationId=${envio.correlationId}]: ${textoDoErro(error)}`);
      return null;
    }
  };
  const cancelar = async (motivo: string): Promise<ResultadoDoPorteiro> => {
    await concluir({ tipo: "cancelada", motivo });
    return { tipo: "cancelado", envioId: envio.id, motivo };
  };
  /** Outra instância ficou com a entrega, ou o prazo acabou antes de começar. */
  const naoComecou = async (): Promise<ResultadoDoPorteiro> => {
    const atual = await store.envios.obterEnvio(org, envio.id);
    if (atual?.entrega === "pendente" && atual.valeAte <= now()) return cancelar("sem_prazo");
    return { tipo: "duplicado", envioId: envio.id, entrega: atual?.entrega ?? null };
  };

  if (!endereco) return (await store.envios.iniciarEntrega(org, envio.id, now())) ? cancelar("destino_invalido") : naoComecou();

  let { texto: aEnviar } = conteudo;
  // Parte retirada da conjunta leva junto a marcação dela.
  const mencionados = () => (pedido.mencionados ?? []).filter((id) => !conteudo.partes || aEnviar.includes(marcar(id)));
  const textoMarcado = () => marcarPessoas(deps, org, aEnviar, mencionados(), destino.chatEhGrupo);
  const mensagem: OutboundChannelMessage = {
    sessionId: endereco.sessao,
    chatId: endereco.chatId,
    text: (await textoMarcado()).texto,
    ...(conteudo.mediaUrl ? { mediaUrl: conteudo.mediaUrl } : {}),
    ...(pedido.conteudo.documento ? { documento: pedido.conteudo.documento } : {}),
    correlationId: envio.correlationId,
  };
  let etapa: "antes" | "iniciada" | "no_canal" = "antes";

  /** Colado ao envio, depois do ritmo do número. */
  const antesDeEnviar = async () => {
    if (!(await store.envios.iniciarEntrega(org, envio.id, now()))) throw new NaoComecou();
    etapa = "iniciada";
    const { destino: atual, impedimento } = await impedimentoAgora(deps, pedido);
    if (impedimento?.ate) throw new Espera(impedimento.ate, impedimento.motivo);
    if (impedimento) throw new Veto(impedimento.motivo);
    if (atual?.endereco?.chatId !== endereco.chatId || atual.endereco.sessao !== endereco.sessao) throw new Veto("destino_mudou");
    if (conteudo.partes) aEnviar = (await soAsQueValem(deps, envio, conteudo)).texto;
    else if (esperou && !(await envioAindaVale(deps, envio, conteudo))) throw new Veto("deixou_de_valer");
    if (ganchos.autorizar && !(await ganchos.autorizar())) throw new Veto("nao_autorizado");
    // Quem pediu para parar durante a espera já não é marcado.
    const { texto, mentions } = await textoMarcado();
    mensagem.text = texto;
    if (mentions.length > 0) mensagem.mentions = mentions;
    await ganchos.aoComecar?.();
    etapa = "no_canal";
  };

  let providerMessageId: string | null;
  try {
    const enviado = await deps.canal.sendNow(mensagem, { antesDeEnviar, espacar: deps.espacar });
    providerMessageId = enviado?.providerMessageId?.trim() || null;
  } catch (error) {
    if (error instanceof NaoComecou) return naoComecou();
    if (error instanceof Veto) return cancelar(error.message);
    if (error instanceof Espera) {
      const { ate, motivo } = error;
      await concluir({ tipo: "adiada", ate, motivo, conteudo });
      return { tipo: "adiado", envioId: envio.id, ate, motivo };
    }
    // Recusa antes de começar também gasta uma tentativa: sem isso, repetiria até o fim do prazo.
    if ((etapa as string) === "antes" && !(await store.envios.iniciarEntrega(org, envio.id, now()))) return naoComecou();
    if ((etapa as string) !== "no_canal" || recusaCerta(error)) {
      await concluir({ tipo: "falhou" });
      return { tipo: "falhou", envioId: envio.id, erro: textoDoErro(error).slice(0, 300) };
    }
    await concluir({ tipo: "incerta" });
    return { tipo: "incerto", envioId: envio.id };
  }

  const enviadoEm = now();
  await concluir({ tipo: "aceita", sessao: endereco.sessao, providerMessageId });
  const depois = async (oQue: string, tarefa: () => Promise<void>) => {
    try {
      await tarefa();
    } catch (error) {
      console.error(`[porteiro] ${oQue} falhou [correlationId=${envio.correlationId}]: ${textoDoErro(error)}`);
    }
  };
  if (providerMessageId && deps.aposConcluir) {
    const codigo = providerMessageId;
    await depois("recibo", () => deps.aposConcluir!({ sessao: endereco.sessao, providerMessageId: codigo }));
  }
  if (!ehDeLiberacao(envio.classe)) {
    await depois("histórico", () =>
      deps.registrarNoHistorico({
        organizationId: org,
        envioId: envio.id,
        classe: envio.classe,
        origem: envio.origem,
        correlationId: envio.correlationId,
        referencia: envio.referencia,
        ...endereco,
        canal: destino.chatEhGrupo ? "whatsapp_group" : "whatsapp_dm",
        titulo: destino.titulo,
        grupoId: destino.grupoId,
        pessoa: destino.pessoa,
        texto: mensagem.text,
        providerMessageId,
        enviadoEm,
      }),
    );
  }
  return { tipo: "enviado", envioId: envio.id, sessao: endereco.sessao, providerMessageId };
}

/** Pedido de volta a partir da linha gravada (adiada ou repetição). */
export const pedidoDaLinha = (envio: EnvioRecord, { partes, resto: _resto, ...conteudo }: ConteudoDoEnvio): PedidoDeEnvio => ({
  organizationId: envio.organizationId,
  classe: envio.classe,
  destino:
    envio.destinoTipo === "pessoa"
      ? { tipo: "pessoa", usuarioId: envio.destinoId, organizacaoDaPessoa: envio.pessoaOrganizationId ?? envio.organizationId }
      : { tipo: "grupo", grupoId: envio.destinoId },
  conteudo,
  ...(envio.mencionados.length > 0 ? { mencionados: envio.mencionados.slice(0, 20).map((m) => m.id) } : {}),
  sensivel: envio.sensivel,
  // Na conjunta, cada parte é conferida com o próprio Nível.
  nivelMinimo: partes ? 0 : envio.nivelMinimo,
  chaveIdempotencia: envio.chaveIdempotencia,
  origem: envio.origem,
  correlationId: envio.correlationId,
});
