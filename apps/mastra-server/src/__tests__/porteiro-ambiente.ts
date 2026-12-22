/** Montagem comum dos testes da porta: fazenda fictícia, driver em memória e relógio parado. */
import { randomBytes, randomUUID } from "node:crypto";
import { InMemoryChannelDriver, InMemoryMessageQueue, WhatsAppChannelAdapter } from "@maxima/channel-whatsapp";
import type { GovernanceStore, OrganizacaoRecord } from "@maxima/governance-db";
import { segredoDeTesteDe } from "../porteiro/contexto.js";
import type { PedidoDeEnvio } from "../porteiro/contrato.js";
import { credencialDoOperador } from "../porteiro/credencial.js";
import type { DepsDoPorteiro, MensagemEntregue } from "../porteiro/porteiro.js";
import { criarPorteiro } from "../porteiro/porteiro.js";

export const MEIO_DIA = new Date("2026-12-21T15:00:00Z"); // 12h em Brasília
export const NOITE = new Date("2026-12-21T23:00:00Z"); // 20h
export const SETE_DA_MANHA = new Date("2026-12-22T10:00:00Z");
export const MIN = 60_000;
export const SESSAO = "numero-maxima";
export const sempre = () => true;

let telefones = 5_000;
export const novoTelefone = () => `55000${String((telefones += 1)).padStart(8, "0")}`;

export async function criarAmbiente([a, b]: readonly [GovernanceStore, GovernanceStore]) {
  const relogio = { agora: MEIO_DIA };
  const s = randomBytes(4).toString("hex");
  const interna = await a.createOrganizacao({ slug: `interna-${s}`, nome: "Máxima", tipo: "interna" });
  const org = await a.createOrganizacao({ slug: `fazenda-${s}`, nome: "Fazenda", tipo: "cliente" });
  const outra = await a.createOrganizacao({ slug: `outra-${s}`, nome: "Outra", tipo: "cliente" });
  const sessao = `${SESSAO}-${s}`;
  await a.registrarSessaoWaha(interna.id, { sessionName: sessao, riskProfile: "internal" });
  await a.registrarSessaoWaha(outra.id, { sessionName: `numero-outra-${s}`, riskProfile: "farm" });
  const operadorId = (await a.createUsuario(interna.id, { nome: "Operadora", telefoneWhatsapp: novoTelefone() })).id;

  const pessoa = async (nome = "Ana", nivel: 0 | 1 | 2 | 3 | 4 = 2, naOrg: OrganizacaoRecord = org) => {
    const telefone = novoTelefone();
    const { id } = await a.createUsuario(naOrg.id, { nome, telefoneWhatsapp: telefone });
    const papel = await a.createPapel(naOrg.id, { nome: `Papel ${telefone}`, nivelPermissao: nivel });
    await a.atribuirPapel(naOrg.id, id, papel.id);
    return { id, telefone, chat: `${telefone}@c.us` };
  };
  const grupo = async (sessionId = sessao) => {
    const wahaGroupId = `12036300${String((telefones += 1)).padStart(8, "0")}@g.us`;
    return a.registrarGrupoWhatsapp(org.id, { wahaGroupId, nome: "Compras", sessionId, todasAreas: true });
  };

  const sessions = { [sessao]: "internal" as const, [`numero-outra-${s}`]: "farm" as const };
  const driver = new InMemoryChannelDriver({ sessions });
  const historico: MensagemEntregue[] = [];
  /** Uma instância do servidor: adaptador próprio, mesmo provedor e mesmo banco. */
  const abrirPorta = (store: GovernanceStore, extra: Partial<DepsDoPorteiro> = {}) =>
    criarPorteiro({
      store,
      canal: new WhatsAppChannelAdapter({ driver, queue: new InMemoryMessageQueue(), sessions }),
      now: () => relogio.agora,
      espacar: false,
      rotinasLigadas: () => true,
      registrarNoHistorico: async (m) => void historico.push(m),
      enderecoPrivado: async (_org, telefone) => ({ sessao, chatId: `${telefone}@c.us` }),
      segredoDeTeste: segredoDeTesteDe("ab".repeat(32)),
      ...extra,
    });

  const ana = await pessoa();
  const pedido = (extra: Partial<PedidoDeEnvio> = {}): PedidoDeEnvio => ({
    organizationId: org.id,
    classe: "rotina",
    destino: { tipo: "pessoa", usuarioId: ana.id },
    conteudo: { texto: "Bom dia" },
    sensivel: false,
    nivelMinimo: 0,
    chaveIdempotencia: `k:${randomUUID()}`,
    origem: `rotina:${randomUUID()}`,
    correlationId: "correlacao",
    ...extra,
  });
  return {
    store: a, stores: [a, b] as const, relogio, interna, org, outra, sessao, sessaoDaOutra: `numero-outra-${s}`, operadorId, ana, pessoa, grupo, driver, historico, pedido,
    abrirPorta,
    porta: abrirPorta(a),
    porta2: abrirPorta(b),
    credencial: () => credencialDoOperador({ get: (() => ({ tipo: "equipe", ref: { userId: operadorId, organizationId: interna.id }, nome: "Operadora", nivelInterno: 4 })) as never }),
    aplicar: () => a.envios.definirConfiguracaoEnvio(org.id, { modo: "aplicar" }, operadorId),
    enviadas: () => driver.getSentMessages(),
    linhas: () => a.envios.listarEnvios(org.id, { limite: 200 }),
    auditoria: async (eventType: string) => (await a.listAuditLogs(org.id, { eventType, limit: 200 })).map((l) => l.payload),
  };
}
export type AmbienteDaPorta = Awaited<ReturnType<typeof criarAmbiente>>;
/** Erro do provedor com o código HTTP informado. */
export const erroHttp = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
