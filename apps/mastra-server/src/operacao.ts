/**
 * Junta as peças da operação pelo WhatsApp: porta de saída, recibos, avisos da liberação e o que a conversa
 * trata sem o agente. O runtime cria uma só e todos usam a mesma.
 */
import { resolveMediaBytes, type ChannelDriver, type MessageReactionEvent, type MessageReceiptEvent } from "@maxima/channel-whatsapp";
import type { EnvioRecord, GovernanceStore, UsuarioRecord } from "@maxima/governance-db";
import type { NivelPermissao } from "@maxima/shared-types";
import { previaDoAviso, responderAviso } from "./acoes/avisar.js";
import type { GuardaDeProvas } from "./acoes/guarda.js";
import type { DuvidaDoModelo } from "./acoes/prova.js";
import { tratarRecibo } from "./acoes/recibos.js";
import { acoesDaCitacao } from "./acoes/resposta.js";
import { avisoPeloPorteiro, reencaminharPedidos } from "./acoes/servico.js";
import type { DepsDaConversaDeAcoes } from "./acoes/atender.js";
import { criarEntrada, type DepsDaEntrada } from "./conversa/entrada.js";
import type { PessoaDaConversa, RespostaDaConversa } from "./conversa/contrato.js";
import { textoDoErro } from "./env.js";
import { criarAvisos } from "./liberacao/avisar.js";
import type { ExecutorDeLiberacao } from "./liberacao/contrato.js";
import { lerReacao } from "./liberacao/leitor.js";
import { rodarPrazos } from "./liberacao/prazos.js";
import { cobrancaAindaVale } from "./metodologia/cobranca.js";
import { segredoDeTesteDe } from "./porteiro/contexto.js";
import type { DepsDoPorteiro, MensagemEntregue } from "./porteiro/entrega.js";
import { criarPorteiro } from "./porteiro/porteiro.js";
import { criarRecibos, type GuardaDeRecibos } from "./porteiro/recibos.js";
import { tratarEsperas } from "./scheduler/ciclo.js";
import { numeroDaMaxima } from "./whatsapp/grupos.js";

export interface DepsDaOperacao {
  store: GovernanceStore;
  canal: DepsDoPorteiro["canal"];
  driver: ChannelDriver;
  now(): Date;
  /** Esperar o ritmo do número antes de cada envio (gateway real). */
  espacar: boolean;
  /** `MAXIMA_ROTINAS_MODO` em `real`? */
  rotinasLigadas(): boolean;
  chaveDoCofre: string;
  chatPrivado(telefone: string): string;
  recibos: GuardaDeRecibos;
}

/** O que só existe depois que o runtime montou os agentes. */
export interface LigacaoDaConversa {
  executor: ExecutorDeLiberacao;
  guarda: GuardaDeProvas;
  duvidaDoModelo?: DuvidaDoModelo;
  escolhaDeFazenda: DepsDaEntrada["escolhaDeFazenda"];
  responderNoPrivado: DepsDaConversaDeAcoes["responderNoPrivado"];
}

export const origemDaRotina = (agendamentoId: string): string => `rotina:${agendamentoId}`;

export function criarOperacao(deps: DepsDaOperacao) {
  const { store, now, driver } = deps;
  const recibos = criarRecibos(store, deps.recibos);

  /** Rotina que esperou só sai com a mesma versão e ainda em `real`; cobrança, com as ações ainda devidas. */
  async function aindaVale(envio: EnvioRecord): Promise<boolean> {
    if (envio.classe === "cobranca") return cobrancaAindaVale(store, envio, now());
    if (envio.classe !== "rotina") return true;
    const { agendamentoId, versao } = envio.referencia ?? {};
    const rotina = (await store.listAgendamentos(envio.organizationId, { somenteAtivos: true })).find((a) => a.id === agendamentoId);
    return rotina?.modoEnvio === "real" && rotina.versaoLiberada !== null && rotina.versaoLiberada === versao;
  }

  /** A mensagem entregue aparece na conversa do Admin e pode ser citada. Teste de envio não é conversa. */
  async function registrarNoHistorico(m: MensagemEntregue): Promise<void> {
    if (m.origem === "admin:whatsapp-teste") return;
    const [sessao, usuario] = await Promise.all([
      store.findSessaoWahaByName(m.sessao),
      m.pessoa ? store.getUsuario(m.pessoa.organizationId, m.pessoa.id) : null,
    ]);
    const deRotina = m.classe === "rotina" || m.classe === "cobranca" || m.classe === "follow_up" || m.origem.startsWith("admin:executar:");
    const { agentId } = m.referencia ?? {};
    await store.registrarMensagemWhatsapp(m.organizationId, {
      sessionName: m.sessao,
      chatId: m.chatId,
      canal: m.canal,
      ...(m.titulo ? { titulo: m.titulo } : {}),
      // Só cadastro da própria Organização entra na conversa dela.
      ...(usuario && m.canal === "whatsapp_dm"
        ? {
            contatoNome: usuario.nome,
            contatoTelefone: usuario.telefoneWhatsapp,
            ...(usuario.organizationId === m.organizationId ? { usuarioId: usuario.id } : {}),
          }
        : {}),
      ...(m.grupoId ? { grupoId: m.grupoId } : {}),
      ...(sessao ? { riskProfile: sessao.riskProfile } : {}),
      direcao: deRotina ? "outbound_rotina" : m.classe === "operador_manual" ? "outbound_operador" : "outbound_agente",
      providerMessageId: m.providerMessageId,
      correlationId: m.correlationId,
      texto: m.texto,
      statusEntrega: "enviada",
      ...(deRotina ? { statusExecucao: "respondido" } : {}),
      ...(typeof agentId === "string" ? { agenteId: agentId } : {}),
      enviadoEm: m.enviadoEm.toISOString(),
    });
  }

  const porteiro = criarPorteiro({
    store,
    canal: deps.canal,
    now,
    espacar: deps.espacar,
    rotinasLigadas: deps.rotinasLigadas,
    segredoDeTeste: segredoDeTesteDe(deps.chaveDoCofre),
    enderecoPrivado: async (_organizationId, telefone) => {
      const numero = await numeroDaMaxima(store);
      return numero && { sessao: numero.sessionName, chatId: deps.chatPrivado(telefone) };
    },
    aposConcluir: recibos.aposConcluir,
    aindaVale,
    registrarNoHistorico,
  });
  const avisos = criarAvisos({ store, porteiro, agora: now });

  /** O que continua depois da resposta (execução demorada). A função agendada ou o webhook espera por elas. */
  const tarefas = new Set<Promise<unknown>>();
  const emSegundoPlano = (tarefa: Promise<unknown>): void => {
    const seguida = tarefa.catch((erro: unknown) => console.error(`[operacao] tarefa em segundo plano falhou: ${textoDoErro(erro)}`));
    tarefas.add(seguida);
    void seguida.finally(() => tarefas.delete(seguida));
  };

  function ligarConversa({ executor, guarda, duvidaDoModelo, escolhaDeFazenda, responderNoPrivado }: LigacaoDaConversa) {
    const acoes: DepsDaConversaDeAcoes = {
      store,
      guarda,
      baixarMidia: async (msg) => {
        const midia = await resolveMediaBytes(driver, msg);
        return midia && { bytes: new Uint8Array(midia.buffer), mimeType: midia.mimeType };
      },
      avisar: avisoPeloPorteiro(porteiro),
      ...(duvidaDoModelo ? { duvidaDoModelo } : {}),
      responderNoPrivado,
      acoesDaCitacao: (organizationId, usuarioId, msg) => acoesDaCitacao({ store, now }, organizationId, usuarioId, msg),
      avisos: {
        previa: previaDoAviso,
        responder: ({ pessoa, organizationId, correlationId, agora }, interacao, resposta) =>
          responderAviso(
            { store, porteiro },
            { organizationId: organizationId ?? pessoa!.organizationId, pessoa: pessoa!, interacaoId: interacao.id, resposta, correlationId, agora },
          ),
      },
    };
    const entrada = criarEntrada({
      store,
      leitor: { store, porteiro, avisos, executor, emSegundoPlano },
      acoes,
      escolhaDeFazenda,
    });

    return {
      entrada,
      reacao: async (evento: MessageReactionEvent, correlationId: string): Promise<RespostaDaConversa | null> => {
        const usuario = evento.remetenteResolvido ? await store.findUsuarioByTelefone(evento.senderPhone) : null;
        return lerReacao(entrada.leitor, evento, usuario?.ativo ? pessoaDaConversa(usuario, evento.senderPhone, 0) : null, correlationId);
      },
      /** Prazos da liberação, repetições e adiadas: o começo de todo ciclo do relógio. */
      antesDasRotinas: (organizationIds: readonly string[], haTempo: () => boolean): Promise<void> =>
        tratarEsperas(
          {
            store,
            porteiro,
            prazos: async (organizationId, tempo) => {
              // Pedido de ação com o gestor inativo passa adiante; falhar aqui não segura os prazos da liberação.
              await reencaminharPedidos(acoes, { organizationId, correlationId: "relogio:pedidos", agora: now() }).catch((erro: unknown) =>
                console.error(`[operacao] pedidos sem gestor: ${textoDoErro(erro)}`),
              );
              await rodarPrazos({ store, avisos, executor }, organizationId, tempo);
            },
            now,
            onError: (erro, onde) => console.error(`[operacao] ${JSON.stringify(onde)} ${textoDoErro(erro)}`),
          },
          organizationIds,
          haTempo,
        ),
    };
  }

  return {
    porteiro,
    avisos,
    ligarConversa,
    aoReceberRecibo: (evento: MessageReceiptEvent): Promise<void> => tratarRecibo({ store, receber: recibos.receber, now }, evento),
    async esperarTarefas(): Promise<void> {
      while (tarefas.size > 0) await Promise.all(tarefas);
    },
  };
}
export type Operacao = ReturnType<typeof criarOperacao>;
export type ConversaLigada = ReturnType<Operacao["ligarConversa"]>;

export const pessoaDaConversa = (
  usuario: Pick<UsuarioRecord, "id" | "organizationId" | "nome">,
  telefone: string,
  nivel: NivelPermissao,
): PessoaDaConversa => ({ usuarioId: usuario.id, organizationId: usuario.organizationId, nome: usuario.nome, telefone, nivel });
