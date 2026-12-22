/** Uma fazenda fictícia para os testes das ações pela conversa. O árbitro roda antes, como na conversa de verdade. */
import { randomBytes, randomUUID } from "node:crypto";
import type { GovernanceStore } from "@maxima/governance-db";
import type { AcaoRef, InboundChannelMessage, NivelPermissao } from "@maxima/shared-types";
import { atenderAcoes, interacoesParaArbitro, responderInteracao, type DepsDaConversaDeAcoes } from "../acoes/atender.js";
import { criarGuardaMemoria } from "../acoes/guarda.js";
import type { AvisoDeAcao, ResultadoDoAviso } from "../acoes/servico.js";
import { arbitrar, textoDaPergunta } from "../conversa/arbitro.js";
import type { PessoaDaConversa } from "../conversa/contrato.js";
import { criarPlano } from "../metodologia/plano-acao.js";

/** Sexta-feira, 16h em São Paulo. */
export const AGORA = new Date("2026-12-18T19:00:00.000Z");
export const HOJE = "2026-12-18";
export const depois = (min: number): Date => new Date(AGORA.getTime() + min * 60_000);

/** JPEG mínimo; `semente` muda o conteúdo. Com `gps`, traz um segmento EXIF. */
export function jpeg(semente: string, gps = false): Uint8Array {
  const segmento = (marca: number, dados: Buffer) => Buffer.concat([Buffer.from([0xff, marca, (dados.length + 2) >> 8, (dados.length + 2) & 255]), dados]);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      ...(gps ? [segmento(0xe1, Buffer.from("Exif\0\0GPS-LATITUDE-15.6")), segmento(0xfe, Buffer.from("lat -15.6"))] : []),
      segmento(0xdb, Buffer.from(semente)),
      segmento(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
      Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd0, 4]),
      Buffer.from([0xff, 0xd9]),
    ]),
  );
}

let fone = 0;
export type Pessoa = PessoaDaConversa;
export type Envio = Partial<InboundChannelMessage> & { agora?: Date; em?: GovernanceStore; organizationId?: string; correlationId?: string };

export async function cenario(store: GovernanceStore, outra: GovernanceStore = store) {
  const s = randomBytes(4).toString("hex");
  const org = (await store.createOrganizacao({ slug: `fazenda-${s}`, nome: "Fazenda Exemplo", tipo: "cliente" })).id;
  const maxima = (await store.createOrganizacao({ slug: `maxima-${s}`, nome: "Máxima de teste", tipo: "interna" })).id;
  const papeis = new Map<string, string>();
  const pessoa = async (nome: string, nivel: NivelPermissao, naOrg = org): Promise<Pessoa> => {
    const telefone = `55000${String(++fone).padStart(8, "0")}`;
    const { id } = await store.createUsuario(naOrg, { nome, telefoneWhatsapp: telefone });
    const chave = `${naOrg}:${nivel}`;
    const papelId = papeis.get(chave) ?? (await store.createPapel(naOrg, { nome: `Nível ${nivel}`, nivelPermissao: nivel })).id;
    papeis.set(chave, papelId);
    await store.atribuirPapel(naOrg, id, papelId);
    return { usuarioId: id, organizationId: naOrg, nome, telefone, nivel };
  };
  const dudu = await pessoa("Dudu Lima", 1);
  const carla = await pessoa("Carla Souza", 2);
  const rui = await pessoa("Rui Prado", 3);
  const ana = await pessoa("Ana Reis", 1);
  const consultor = await pessoa("Téo Consultor", 1, maxima);
  await store.createCarteira(maxima, { usuarioId: consultor.usuarioId, targetOrganizationId: org, nivelPermissao: 2 });
  const linha = (p: Pessoa, cargo: string, reportaA?: string) => ({ nome: p.nome, cargo, usuarioId: p.usuarioId, ...(reportaA ? { reportaA } : {}) });
  const organograma = async (...linhas: ReturnType<typeof linha>[]) => {
    await store.updateOrganizacao(org, { parametrosMetodologia: { organograma: linhas } });
  };
  await organograma(linha(dudu, "Vaqueiro", "Gerente"), linha(ana, "Cozinheira", "Gerente"), linha(carla, "Gerente", "Dono"), linha(rui, "Dono"));

  const avisos: AvisoDeAcao[] = [];
  const noPrivado: string[][] = [];
  const citadas: AcaoRef[] = [];
  const midias = new Map<string, { bytes: Uint8Array; mimeType: string } | null>();
  const baixadas: InboundChannelMessage[] = [];
  const guarda = criarGuardaMemoria();
  const deps: DepsDaConversaDeAcoes = {
    store,
    guarda,
    // Como o porteiro: a mesma chave sai uma vez só.
    avisar: async (a) => {
      if (!avisos.some((x) => x.chave === a.chave)) avisos.push(a);
      return { tipo: "enviado" } satisfies ResultadoDoAviso;
    },
    baixarMidia: async (msg) => {
      baixadas.push(msg);
      return midias.get(msg.messageId) ?? null;
    },
    responderNoPrivado: async (_, textos) => {
      noPrivado.push(textos);
      return true;
    },
    acoesDaCitacao: async () => citadas,
    avisos: { previa: () => "Vou mandar para Fulano", responder: async (_, __, r) => ({ textos: [`aviso:${r}`], sigilosa: false }) },
  };

  const mensagem = (p: Pessoa, text: string, extra: Partial<InboundChannelMessage> = {}): InboundChannelMessage => ({
    messageId: randomUUID(),
    sessionId: "sessao",
    riskProfile: "farm",
    chatId: `${p.telefone}@c.us`,
    isGroup: false,
    senderPhone: p.telefone,
    text,
    mentionsBot: false,
    isReplyToBot: false,
    timestamp: depois(1).toISOString(),
    ...extra,
  });
  /** Devolve o que a pessoa lê, ou `null` se a mensagem segue para o agente. */
  const manda = async (p: Pessoa, texto: string, { agora = depois(1), em = store, organizationId = p.organizationId, correlationId = "c", ...extra }: Envio = {}): Promise<string | null> => {
    const d = { ...deps, store: em };
    const entrada = { msg: mensagem(p, texto, { timestamp: agora.toISOString(), ...extra }), pessoa: p, organizationId, correlationId, agora };
    if (!entrada.msg.media && !entrada.msg.isGroup) {
      const esperas = { liberacoes: [], interacoes: await interacoesParaArbitro(d, entrada), escolhaDeFazenda: false };
      const dono = arbitrar(texto, esperas);
      if (dono?.dono === "perguntar") return textoDaPergunta(esperas);
      if (dono?.dono === "interacao") return (await responderInteracao(d, entrada, dono)).textos.join("\n---\n");
    }
    return (await atenderAcoes(d, entrada))?.textos.join("\n---\n") ?? null;
  };
  const foto = (p: Pessoa, bytes: Uint8Array | null, legenda = "", extra: Envio = {}) => {
    const messageId = extra.messageId ?? randomUUID();
    midias.set(messageId, bytes && { bytes, mimeType: "image/jpeg" });
    return manda(p, legenda, { ...extra, messageId, media: { kind: "image", mimeType: "image/jpeg", mediaMessageId: messageId, ...extra.media } });
  };

  /** O que o Max disse à pessoa, como fica no histórico. `id` = a mensagem que ela pode citar. */
  const maxDisse = (p: Pessoa, correlationId: string, em: Date, id: string = randomUUID()) =>
    store.registrarMensagemWhatsapp(org, {
      sessionName: "sessao", chatId: `${p.telefone}@c.us`, canal: "whatsapp_dm", riskProfile: "farm", direcao: "outbound_agente",
      providerMessageId: id, correlationId, texto: "resposta do Max", statusEntrega: "enviada", enviadoEm: em.toISOString(),
    });

  const autor = { correlationId: "c", userId: carla.usuarioId, agentId: null, nome: carla.nome };
  type Nova = { oQue?: string; de?: Pessoa; quando?: string; prova?: string };
  const plano = async (...acoes: Nova[]) => {
    const p = await criarPlano(
      store,
      org,
      {
        titulo: "Plano de teste",
        problema: "Desvio de teste",
        acoes: acoes.map(({ oQue = "Lavar os bebedouros", de = dudu, quando = HOJE, prova }) => ({
          oQue, quem: { nome: de.nome, usuarioId: de.usuarioId }, quando, prioridade: "media" as const, ...(prova ? { evidenciaEsperada: prova } : {}),
        })),
      },
      autor,
      AGORA,
      { confirmarDonos: true },
    );
    const detalhes = await store.acoes.detalhes(org, [p.id], AGORA);
    return detalhes.map((d) => ({ ref: { planoId: d.planoId, acaoId: d.acaoId }, codigo: `A${d.codigo}` }));
  };
  const estado = async (ref: AcaoRef) => (await store.acoes.listarRetratos(org, { planoId: ref.planoId }))[0]!.acoes.find((a) => a.id === ref.acaoId)!;
  const cobrar = async (p: Pessoa, ...refs: AcaoRef[]) => {
    const { reservadas } = await store.acoes.reservarCobranca(org, { destinatarioId: p.usuarioId, itens: refs.map((r) => ({ ...r, escalada: false })), fuso: "America/Sao_Paulo" }, autor, AGORA);
    await store.acoes.resolverCobrancas(org, reservadas.map((c) => c.id), { resultado: "aceita", envioId: null }, autor, AGORA);
  };
  return {
    store, outra, org, maxima, deps, avisos, noPrivado, citadas, midias, baixadas, guarda, autor,
    dudu, carla, rui, ana, consultor, pessoa, linha, organograma, mensagem, manda, foto, maxDisse, plano, estado, cobrar,
    provas: (ref: AcaoRef) => store.acoes.listarProvas(org, ref.planoId),
    pedidos: () => store.acoes.listarPedidos(org),
  };
}
export type Cenario = Awaited<ReturnType<typeof cenario>>;
