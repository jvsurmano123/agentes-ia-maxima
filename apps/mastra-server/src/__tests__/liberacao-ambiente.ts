/** Fazenda com dono, gerente e dois operadores da Máxima com login, sob cadastro protegido. Telefones fictícios. */
import { randomBytes, randomUUID } from "node:crypto";
import { InMemoryGovernanceStore, type NovoPedido, type Pedido, type RefPessoa } from "@maxima/governance-db";
import type { InboundChannelMessage } from "@maxima/shared-types";
import type { EntradaDaConversa } from "../conversa/contrato.js";
import { criarInstancia, pedir } from "./autorizacao-harness.js";

export const MIN = 60_000;
export const HORA = 60 * MIN;

export interface Pessoa extends RefPessoa {
  telefone: string;
  login: string;
}

export async function montar() {
  const relogio = { agora: new Date("2026-12-01T12:00:00.000Z") };
  const avancar = (ms: number) => {
    relogio.agora = new Date(relogio.agora.getTime() + ms);
  };
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now: () => relogio.agora });
  const maxima = (await store.createOrganizacao({ slug: "maxima-teste", nome: "Máxima de teste", tipo: "interna" })).id;
  const fazenda = (await store.createOrganizacao({ slug: "fazenda-teste", nome: "Fazenda Exemplo", tipo: "cliente" })).id;
  const papel = async (org: string, nivelPermissao: 1 | 2 | 3 | 4) => (await store.createPapel(org, { nome: `Papel ${nivelPermissao}`, nivelPermissao })).id;
  const papeis = { dono: await papel(fazenda, 4), gerente: await papel(fazenda, 2), maxima: await papel(maxima, 4) };
  let n = 0;
  const pessoa = async (org: string, nome: string, papelId: string): Promise<Pessoa> => {
    const telefone = `552098${String(++n).padStart(7, "0")}`;
    const { id } = await store.createUsuario(org, { nome, telefoneWhatsapp: telefone });
    await store.atribuirPapel(org, id, papelId);
    return { organizationId: org, usuarioId: id, telefone, login: randomUUID() };
  };
  const dono = await pessoa(fazenda, "Dona Exemplo", papeis.dono);
  const gerente = await pessoa(fazenda, "Gerente Exemplo", papeis.gerente);
  const ana = await pessoa(maxima, "Ana Operadora", papeis.maxima);
  const beto = await pessoa(maxima, "Beto Operador", papeis.maxima);
  const carteira = async (p: Pessoa) => (await store.createCarteira(maxima, { usuarioId: p.usuarioId, targetOrganizationId: fazenda, nivelPermissao: 4 })).id;
  const carteiras = { ana: await carteira(ana), beto: await carteira(beto) };
  // O login vem por último: a partir dele o cadastro é protegido.
  for (const p of [ana, beto]) await store.updateUsuario(maxima, p.usuarioId, { authUserId: p.login }, { primeiroAcesso: true });
  const instancia = await criarInstancia(store, { now: () => relogio.agora });
  await store.registrarSessaoWaha(maxima, { sessionName: "maxima", riskProfile: "internal", driver: "evolution" });
  instancia.runtime.registerWhatsappSession("maxima", "internal");

  const chamar = async (p: Pessoa, metodo: string, rota: string, corpo?: unknown, org = fazenda) => {
    const r = await pedir(instancia.app, p.login, metodo, `/api/admin/organizacoes/${org}${rota}`, corpo);
    return { status: r.status, corpo: r.body as Record<string, any> };
  };
  const ref = ({ organizationId, usuarioId }: RefPessoa): RefPessoa => ({ organizationId, usuarioId });
  const abrir = async (campos: Partial<NovoPedido> = {}): Promise<Pedido> =>
    (
      await store.liberacao.abrirPedido(fazenda, {
        workflowRunId: `run-${randomUUID()}`,
        agentId: "agente-teste",
        motivo: "acao_irreversivel_hitl",
        acaoIrreversivel: "pagamento_bancario",
        resumo: "Pagar título de teste",
        ferramenta: "pagar_titulo",
        payload: { valor: 100, titulo: randomUUID(), segredoDoPayload: "conteudo-cru" },
        campoValor: "valor",
        referencia: randomUUID(),
        auditorDivergiu: false,
        responsaveis: [{ ...ref(dono), fase: "cliente", nivelMinimo: 2, superior: false }],
        apresentacao: { acao: "Pagamento", destino: `Fornecedor ${dono.telefone}` },
        solicitante: ref(gerente),
        origem: "privado",
        ...campos,
      })
    ).pedido;
  /** Prova de posse do número que a pessoa já tem. Vale depois de 24 h. */
  const verificar = async (p: Pessoa) => {
    const m = await store.liberacao.proporMudanca(p.organizationId, {
      tipo: "telefone", usuarioId: p.usuarioId, telefoneNovo: p.telefone, operador: ana.usuarioId, organizacaoDoOperador: maxima, justificativa: "verificação de teste",
    });
    const r = await store.liberacao.confirmarMudanca(p.organizationId, m.id, ref(beto));
    if (!r.ok) throw new Error("confirmação recusada");
    await store.liberacao.provarPosse({ telefone: p.telefone, codigo: r.codigoDePosse! });
  };
  /** Regras com dono e equipe verificados, chave ligada. */
  const ligar = async () => {
    await verificar(dono);
    await verificar(beto);
    avancar(24 * HORA);
    const m = await store.liberacao.proporMudanca(fazenda, {
      tipo: "configuracao", configuracao: { responsaveis: { dono: [ref(dono)], equipe_maxima: [ref(beto)] } },
      operador: ana.usuarioId, organizacaoDoOperador: maxima, justificativa: "regras de teste",
    });
    await store.liberacao.confirmarMudanca(fazenda, m.id, ref(beto));
    const r = await store.liberacao.definirChave(fazenda, { ligada: true, operador: ref(ana) });
    if (!r.ok) throw new Error("não ligou");
  };
  const mensagem = (telefone: string, text: string, campos: Partial<InboundChannelMessage> = {}): EntradaDaConversa => ({
    msg: {
      messageId: randomUUID(), sessionId: "maxima", riskProfile: "internal", chatId: `${telefone}@s.whatsapp.net`, isGroup: false, senderPhone: telefone,
      text, mentionsBot: false, isReplyToBot: false, timestamp: relogio.agora.toISOString(),
      procedencia: "digitada", horarioDoProvedor: true, idDoProvedor: randomUUID(), remetenteResolvido: true, ...campos,
    },
    pessoa: null,
    organizationId: null,
    correlationId: "teste",
    agora: relogio.agora,
  });
  return Object.assign(instancia, { store, relogio, avancar, maxima, fazenda, papeis, carteiras, dono, gerente, ana, beto, chamar, abrir, verificar, ligar, ref, mensagem });
}
