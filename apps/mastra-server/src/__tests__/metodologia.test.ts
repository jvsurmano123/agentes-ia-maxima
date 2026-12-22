/**
 * Metodologia Máxima no runtime (ADR-0011): instruções em camadas, Ficha da Organização,
 * Plano de Ação por eventos e cobrança ativa.
 */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryGovernanceStore } from "@maxima/governance-db";
import { lerFichaOrganizacao, type NivelPermissao, type RequestContextData } from "@maxima/shared-types";
import type { AnyTool } from "@maxima/tool-registry";
import { buildMastraRequestContext } from "../context.js";
import { getAgentDefinition } from "../hierarchy/catalog.js";
import { defaultTrainingConfigFor } from "../hierarchy/default-training.js";
import {
  acoesParaCobrar,
  atualizarAcao,
  createMetodologiaTools,
  EnvioNaoAutorizadoError,
  executarCobrancaPlanos,
  listarPlanos,
  NUCLEO_MAXIMA,
  PLANO_ACAO_EVENT_TYPE,
  registrarCobrancas,
  renderContextoOrganizacao,
  renderIdentidade,
  renderQuemFala,
  resolverDestinatarios,
  resumoCobranca,
} from "../metodologia/index.js";

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------
interface Fx {
  store: InMemoryGovernanceStore;
  org: string;
  gerente: string;
  vaqueiro: string;
}

async function fixture(): Promise<Fx> {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const org = await store.createOrganizacao({ slug: "fazenda-teste", nome: "Fazenda Teste", tipo: "cliente" });
  const gerente = await store.createUsuario(org.id, { nome: "Carla Gerente", telefoneWhatsapp: "5565900000101" });
  const vaqueiro = await store.createUsuario(org.id, { nome: "Dudu", telefoneWhatsapp: "5565900000102" });
  return { store, org: org.id, gerente: gerente.id, vaqueiro: vaqueiro.id };
}

function ctxDe(fx: Fx, opts: { userId: string; userName: string; nivel: NivelPermissao; channel?: RequestContextData["channelType"]; phone?: string }) {
  const data: RequestContextData = {
    correlationId: `t-${Math.random().toString(36).slice(2)}`,
    organizationId: fx.org,
    organizationSlug: "fazenda-teste",
    organizationTipo: "cliente",
    targetOrganizationId: null,
    userId: opts.userId,
    userName: opts.userName,
    ...(opts.phone ? { userPhone: opts.phone } : {}),
    channelType: opts.channel ?? "whatsapp_dm",
    groupId: null,
    unitId: null,
    papeis: [],
    maxNivelPermissao: opts.nivel,
    unitScopes: [],
    costCenterScopes: [],
    carteira: [],
  };
  return { requestContext: buildMastraRequestContext(data) };
}

const NOW = new Date("2026-12-18T12:00:00Z"); // 09:00 em São Paulo
let fx: Fx;
let tools: Record<string, AnyTool>;
const exec = (id: string, input: unknown, ctx: unknown) => tools[id]!.execute!(input as never, ctx as never) as Promise<Record<string, unknown>>;

beforeEach(async () => {
  fx = await fixture();
  tools = createMetodologiaTools({ store: fx.store, agentId: "fazenda-pdca-resultado", now: () => NOW });
});

const gerente = () => ctxDe(fx, { userId: fx.gerente, userName: "Carla Gerente", nivel: 2, phone: "5565900000101" });
const vaqueiro = () => ctxDe(fx, { userId: fx.vaqueiro, userName: "Dudu", nivel: 1, phone: "5565900000102" });

// ---------------------------------------------------------------------------
describe("Ficha da Organização", () => {
  it("grava meta só com Nível 2 e confirmação explícita; regrava pela chave indicador+escopo+período", async () => {
    const meta = { indicador: "gmd", valor: 0.6, unidade: "kg/dia", sentido: "maior_melhor", escopo: "Recria a pasto", tolerancia: { tipo: "percentual", valor: 10 } };
    expect(await exec("registrar_na_ficha", { tipo: "meta", meta, confirmado: true }, vaqueiro())).toMatchObject({ status: "NEGADO", code: "NIVEL_INSUFICIENTE" });
    expect(await exec("registrar_na_ficha", { tipo: "meta", meta, confirmado: false }, gerente())).toMatchObject({ status: "NEGADO", code: "CONFIRMACAO_PENDENTE" });

    expect(await exec("registrar_na_ficha", { tipo: "meta", meta, confirmado: true }, gerente())).toMatchObject({ status: "OK", gravado: "meta" });
    await exec("registrar_na_ficha", { tipo: "meta", meta: { ...meta, valor: 0.65, escopo: "recria a pasto" }, confirmado: true }, gerente());

    const { ficha } = lerFichaOrganizacao((await fx.store.getOrganizacao(fx.org))!.parametrosMetodologia);
    expect(ficha.metas).toHaveLength(1);
    expect(ficha.metas[0]).toMatchObject({ indicador: "gmd", valor: 0.65, confirmadoPor: "Carla Gerente" });
    const audit = await fx.store.listAuditLogs(fx.org, { eventType: "ficha.meta" });
    expect(audit).toHaveLength(2);
    expect(audit[0]!.agentId).toBe("fazenda-pdca-resultado");

    const consulta = await exec("consultar_ficha_organizacao", { secao: "metas", indicador: "gmd" }, vaqueiro());
    expect(consulta).toMatchObject({ status: "OK", metas: [expect.objectContaining({ indicador: "gmd", indicadorNome: "GMD (ganho médio diário)" })] });
    expect(await exec("consultar_ficha_organizacao", { secao: "metas", indicador: "custo_arroba_produzida" }, vaqueiro())).toHaveProperty("semMeta");
  });

  it("rotina agendada (cron) nunca grava na Ficha", async () => {
    const cron = ctxDe(fx, { userId: fx.gerente, userName: "Agendador", nivel: 3, channel: "cron" });
    const r = await exec("registrar_na_ficha", { tipo: "estilo", estilo: { tom: "proximo" }, confirmado: true }, cron);
    expect(r).toMatchObject({ status: "NEGADO", code: "SEM_CONFIRMACAO_HUMANA" });
  });

  it("organograma: vincula o usuário pelo telefone e só mostra telefones a partir do Nível 2", async () => {
    await exec(
      "registrar_na_ficha",
      { tipo: "pessoa", pessoa: { cargo: "Gerente", nome: "Carla Gerente", telefone: "5565900000101", responsabilidades: ["Rotina da fazenda"] }, confirmado: true },
      gerente(),
    );
    const r = (await exec(
      "registrar_na_ficha",
      { tipo: "pessoa", pessoa: { cargo: "Vaqueiro", nome: "Dudu", telefone: "5565900000102", reportaA: "Gerente" }, confirmado: true },
      gerente(),
    )) as { status: string; pessoa: { telefone?: string } };
    expect(r.status).toBe("OK");
    expect(r.pessoa.telefone).toBe("***0102"); // audit/retorno com telefone mascarado

    const { ficha } = lerFichaOrganizacao((await fx.store.getOrganizacao(fx.org))!.parametrosMetodologia);
    expect(ficha.organograma.find((p) => p.nome === "Dudu")).toMatchObject({ usuarioId: fx.vaqueiro, reportaA: "Gerente" });

    const visaoVaqueiro = (await exec("consultar_ficha_organizacao", { secao: "organograma" }, vaqueiro())) as { organograma: Array<Record<string, unknown>> };
    expect(visaoVaqueiro.organograma.every((p) => p.telefone === undefined && typeof p.temTelefone === "boolean")).toBe(true);
    const visaoGerente = (await exec("consultar_ficha_organizacao", { secao: "organograma" }, gerente())) as { organograma: Array<Record<string, unknown>> };
    expect(visaoGerente.organograma.some((p) => p.telefone === "5565900000102")).toBe(true);

    expect(await exec("registrar_na_ficha", { tipo: "remover_pessoa", removerPessoa: { nome: "dudu" }, confirmado: true }, gerente())).toMatchObject({
      status: "OK",
      removidos: ["Dudu (Vaqueiro)"],
    });
  });

  it("preserva itens inválidos já existentes (o Admin corrige) e respeita o limite de 64 KB", async () => {
    await fx.store.updateOrganizacao(fx.org, { parametrosMetodologia: { metas: [{ indicador: "X inválido" }], margemMinimaPct: 18 } });
    await exec("registrar_na_ficha", { tipo: "fonte", fonte: { area: "pesagens", fonte: "Balança FarmTell" }, confirmado: true }, gerente());
    const p = (await fx.store.getOrganizacao(fx.org))!.parametrosMetodologia;
    expect(p.metas).toEqual([{ indicador: "X inválido" }]);
    expect(p.margemMinimaPct).toBe(18);
    expect(lerFichaOrganizacao(p).descartados).toEqual(["metas[0]"]);

    // O Admin pode ter gravado algo grande; a IA nunca deixa passar de 64 KB.
    await fx.store.updateOrganizacao(fx.org, { parametrosMetodologia: { ...p, notas: "x".repeat(70_000) } });
    expect(await exec("registrar_na_ficha", { tipo: "estilo", estilo: { tom: "proximo" }, confirmado: true }, gerente())).toMatchObject({
      status: "NEGADO",
      code: "FICHA_INVALIDA",
    });
  });
});

// ---------------------------------------------------------------------------
describe("Plano de Ação", () => {
  const plano = (quando: string) => ({
    titulo: "Bebedouros do retiro 2",
    problema: "GMD da recria 20% abaixo da meta em novembro",
    causaRaiz: "Bebedouros sujos e com vazão baixa",
    indicador: "gmd",
    acoes: [
      { oQue: "Lavar os bebedouros do retiro 2", quem: { nome: "Dudu" }, quando, prioridade: "alta", evidenciaEsperada: "foto do bebedouro lavado" },
      { oQue: "Revisar a boia e a vazão", quem: { nome: "Carla Gerente" }, quando, prioridade: "media" },
    ],
    confirmado: true,
  });

  it("registra com confirmação, completa o responsável pelo cadastro e lista as ações abertas", async () => {
    expect(await exec("registrar_plano_acao", { ...plano("2026-12-20"), confirmado: false }, gerente())).toMatchObject({ code: "CONFIRMACAO_PENDENTE" });
    expect(await exec("registrar_plano_acao", plano("2026-12-17"), gerente())).toMatchObject({ code: "PRAZO_NO_PASSADO" });
    expect(await exec("registrar_plano_acao", plano("2026-12-20"), vaqueiro())).toMatchObject({ code: "NIVEL_INSUFICIENTE" });

    const r = (await exec("registrar_plano_acao", plano("2026-12-20"), gerente())) as { status: string; planoId: string; avisos?: string[] };
    expect(r.status).toBe("OK");
    expect(r.avisos?.some((a) => a.includes("não está no organograma"))).toBe(true);

    const [salvo] = await listarPlanos(fx.store, fx.org);
    expect(salvo!.acoes.map((a) => a.id)).toEqual(["A1", "A2"]);
    expect(salvo!.acoes[0]!.quem).toEqual({ nome: "Dudu", usuarioId: fx.vaqueiro });

    const minhas = (await exec("consultar_planos_acao", { somenteMinhas: true }, vaqueiro())) as { planos: Array<{ acoes: Array<{ acaoId: string }> }> };
    expect(minhas.planos[0]!.acoes.map((a) => a.acaoId)).toEqual(["A1"]);
  });

  it("Nível 1 só atualiza a própria ação; concluir só abre o pedido de prova; prazo e cancelamento exigem Nível 2", async () => {
    const { planoId } = (await exec("registrar_plano_acao", plano("2026-12-20"), gerente())) as { planoId: string };
    expect(await exec("atualizar_acao_plano", { planoId, acaoId: "A2", status: "concluida" }, vaqueiro())).toMatchObject({ code: "NIVEL_INSUFICIENTE" });
    expect(await exec("atualizar_acao_plano", { planoId, acaoId: "A1", status: "concluida" }, vaqueiro())).toMatchObject({ status: "PROVA_PENDENTE", situacao: "aberta" });
    expect(await exec("atualizar_acao_plano", { planoId, acaoId: "A1", quando: "2026-12-30" }, vaqueiro())).toMatchObject({ code: "NIVEL_INSUFICIENTE" });

    // Evidência escrita pelo modelo não conclui nem fica no plano.
    const escrita = await exec("atualizar_acao_plano", { planoId, acaoId: "a1", status: "concluida", evidencia: "foto do bebedouro lavado enviada às 8h" }, vaqueiro());
    expect(escrita).toMatchObject({ status: "PROVA_PENDENTE", situacao: "aberta" });
    expect((await listarPlanos(fx.store, fx.org))[0]).toMatchObject({ versao: 1, acoes: [{ status: "aberta", evidencias: [] }, {}] });
    await atualizarAcao(fx.store, fx.org, planoId, "A1", { status: "concluida" }, { correlationId: "c", userId: null, agentId: null, nome: "Prova conferida" }, NOW);
    expect(await exec("atualizar_acao_plano", { planoId, acaoId: "A1", quando: "2026-12-30" }, gerente())).toMatchObject({ code: "TRANSICAO_INVALIDA" });
    expect(await exec("atualizar_acao_plano", { planoId, acaoId: "A2", status: "cancelada" }, gerente())).toMatchObject({ status: "OK", situacao: "cancelada" });

    const [atual] = await listarPlanos(fx.store, fx.org);
    expect(atual!.versao).toBe(3);
    expect(atual!.acoes.map((a) => a.status)).toEqual(["concluida", "cancelada"]);
    const eventos = await fx.store.listAuditLogs(fx.org, { eventType: PLANO_ACAO_EVENT_TYPE });
    expect(eventos.map((e) => e.payload.tipo)).toEqual(["acao_atualizada", "acao_atualizada", "plano_criado"]);
  });

  it("gestor troca o responsável (férias, saída): completa pelo cadastro, avisa fora do organograma; prazo novo não pode ser no passado", async () => {
    const { planoId } = (await exec("registrar_plano_acao", plano("2026-12-20"), gerente())) as { planoId: string };
    expect(await exec("atualizar_acao_plano", { planoId, acaoId: "A1", quem: { nome: "Carla Gerente" } }, vaqueiro())).toMatchObject({
      code: "NIVEL_INSUFICIENTE",
    });
    expect(await exec("atualizar_acao_plano", { planoId, acaoId: "A1", quando: "2026-12-17" }, gerente())).toMatchObject({ code: "PRAZO_NO_PASSADO" });

    const r = await exec("atualizar_acao_plano", { planoId, acaoId: "A1", quem: { nome: "Carla Gerente" } }, gerente());
    expect(r).toMatchObject({ status: "OK", acaoId: "A1", quem: "Carla Gerente" });
    expect((r.avisos as string[]).some((a) => a.includes("não está no organograma"))).toBe(true);

    const [atual] = await listarPlanos(fx.store, fx.org);
    expect(atual!.acoes[0]!.quem).toEqual({ nome: "Carla Gerente", usuarioId: fx.gerente });
    expect(atual!.acoes[0]!.cobrancaDesde).toBe(NOW.toISOString());
    const [ultimo] = await fx.store.listAuditLogs(fx.org, { eventType: PLANO_ACAO_EVENT_TYPE });
    expect(ultimo!.payload).toMatchObject({ tipo: "acao_atualizada", acaoId: "A1", detalhe: { quem: "Carla Gerente" } });
  });

  it("a leitura usa o retrato de maior versão e ignora retratos de outra Organização", async () => {
    const { planoId } = (await exec("registrar_plano_acao", plano("2026-12-20"), gerente())) as { planoId: string };
    const [p] = await listarPlanos(fx.store, fx.org);
    await fx.store.appendAuditLog(fx.org, {
      correlationId: "forjado",
      eventType: PLANO_ACAO_EVENT_TYPE,
      payload: { tipo: "acao_atualizada", planoId, versao: 99, plano: { ...p, organizationId: "00000000-0000-4000-8000-000000000999" } },
    });
    const [lido] = await listarPlanos(fx.store, fx.org);
    expect(lido!.versao).toBe(1);
  });
});

// ---------------------------------------------------------------------------
describe("Cobrança ativa", () => {
  async function preparar(opts: { vaqueiroFalaComIa?: boolean } = {}) {
    await exec(
      "registrar_na_ficha",
      { tipo: "pessoa", pessoa: { cargo: "Gerente", nome: "Carla Gerente", telefone: "5565900000101" }, confirmado: true },
      gerente(),
    );
    await exec(
      "registrar_na_ficha",
      {
        tipo: "pessoa",
        pessoa: { cargo: "Vaqueiro", nome: "Dudu", telefone: "5565900000102", reportaA: "Gerente", falaComIa: opts.vaqueiroFalaComIa ?? true },
        confirmado: true,
      },
      gerente(),
    );
    await exec(
      "registrar_plano_acao",
      {
        titulo: "Bebedouros do retiro 2",
        problema: "GMD abaixo da meta",
        acoes: [{ oQue: "Lavar os bebedouros do retiro 2", quem: { nome: "Dudu" }, quando: "2026-12-18", prioridade: "alta", evidenciaEsperada: "foto do bebedouro" }],
        confirmado: true,
      },
      gerente(),
    );
  }

  function rodar(agora: Date, enviados: Array<{ chatId: string; text: string }>) {
    return executarCobrancaPlanos(
      { store: fx.store, send: async (m) => void enviados.push({ chatId: m.chatId, text: m.text }) },
      { organizationId: fx.org, correlationId: `cron-${agora.toISOString()}`, userId: "00000000-0000-4000-8000-00000000c120", agentId: "fazenda-pdca-resultado", agora, sessionId: "sessao-fazenda" },
    );
  }

  it("cobra no dia do prazo, não repete no mesmo dia e escala ao superior a partir da 3ª cobrança", async () => {
    await preparar();
    const enviados: Array<{ chatId: string; text: string }> = [];

    const d1 = await rodar(NOW, enviados);
    expect(d1).toMatchObject({ hoje: "2026-12-18", pendentes: 1, enviadas: [expect.objectContaining({ para: "Dudu", escalada: false })] });
    expect(enviados[0]).toMatchObject({ chatId: "5565900000102@c.us" });
    expect(enviados[0]!.text).toContain("o prazo é hoje (18/12)");
    expect((await rodar(new Date("2026-12-18T20:00:00Z"), enviados)).pendentes).toBe(0);

    await rodar(new Date("2026-12-19T12:00:00Z"), enviados); // 2ª cobrança (atrasada)
    expect(enviados.at(-1)!.text).toContain("1 dia de atraso");
    const d3 = await rodar(new Date("2026-12-20T12:00:00Z"), enviados); // 3ª: escala
    expect(d3.enviadas.map((e) => [e.para, e.escalada])).toEqual([
      ["Dudu", false],
      ["Carla Gerente", true],
    ]);
    expect(enviados.at(-1)).toMatchObject({ chatId: "5565900000101@c.us" });
    expect(enviados.at(-1)!.text).toContain("preciso do seu apoio");
    expect(resumoCobranca(d3)).toContain("1 escalada(s) ao superior");

    const [p] = await listarPlanos(fx.store, fx.org);
    expect(p!.acoes[0]!.cobrancas).toHaveLength(4);
  });

  it("prazo repactuado recomeça a contagem: o primeiro dia do novo prazo não escala ao superior", async () => {
    await preparar();
    const enviados: Array<{ chatId: string; text: string }> = [];
    await rodar(NOW, enviados); // 18/12: 1ª cobrança
    await rodar(new Date("2026-12-19T12:00:00Z"), enviados); // 19/12: 2ª (atrasada)
    const [p] = await listarPlanos(fx.store, fx.org);
    const depoisDaCobranca = createMetodologiaTools({ store: fx.store, agentId: "fazenda-pdca-resultado", now: () => new Date("2026-12-19T15:00:00Z") });
    expect(
      await depoisDaCobranca["atualizar_acao_plano"]!.execute!({ planoId: p!.id, acaoId: "A1", quando: "2026-12-21" } as never, gerente() as never),
    ).toMatchObject({ status: "OK", quando: "2026-12-21" });

    expect((await rodar(new Date("2026-12-20T12:00:00Z"), enviados)).pendentes).toBe(0); // dentro do novo prazo
    const d21 = await rodar(new Date("2026-12-21T12:00:00Z"), enviados);
    expect(d21.enviadas).toEqual([expect.objectContaining({ para: "Dudu", escalada: false })]);

    // O histórico fica (3 cobranças), mas só o ciclo atual conta para escalar.
    const [depois] = await listarPlanos(fx.store, fx.org);
    expect(depois!.acoes[0]!.cobrancas).toHaveLength(3);
    expect(acoesParaCobrar([depois!], "2026-12-22")[0]!.escalar).toBe(false);
    const semCiclo = { ...depois!, acoes: depois!.acoes.map(({ cobrancaDesde: _ciclo, ...a }) => a) };
    expect(acoesParaCobrar([semCiclo], "2026-12-22")[0]!.escalar).toBe(true);
  });

  it("no Grupo de Área do assunto: cobra no grupo marcando a pessoa; fora do grupo, no privado; a escalada vai no privado", async () => {
    await preparar();
    const grupo = await fx.store.registrarGrupoWhatsapp(fx.org, {
      wahaGroupId: "120363000000000301@g.us",
      nome: "Fazenda Teste · Gestão",
      sessionId: "maxima",
      areas: ["dir-resultado-fazenda"],
    });
    const dudu = { participante: "5565900000102@s.whatsapp.net", telefone: "5565900000102", nome: "Dudu" };
    await fx.store.substituirParticipantesGrupo(fx.org, grupo.id, [dudu]);
    const enviados: Array<{ sessionId: string; chatId: string; text: string; mentions?: string[] }> = [];
    const areasConsultadas: string[] = [];
    const rodarComGrupos = (agora: Date) =>
      executarCobrancaPlanos(
        {
          store: fx.store,
          send: async (m) => void enviados.push({ sessionId: m.sessionId, chatId: m.chatId, text: m.text, ...(m.mentions ? { mentions: m.mentions } : {}) }),
          areaDoAgente: async (agentId) => {
            areasConsultadas.push(agentId);
            return "dir-resultado-fazenda";
          },
          chatPrivado: (telefone) => `${telefone}@s.whatsapp.net`,
        },
        {
          organizationId: fx.org,
          correlationId: `cron-${agora.toISOString()}`,
          userId: "00000000-0000-4000-8000-00000000c120",
          agentId: "fazenda-pdca-resultado",
          agora,
          sessionId: "sessao-fazenda",
        },
      );

    const d1 = await rodarComGrupos(NOW);
    expect(enviados).toEqual([
      { sessionId: "maxima", chatId: "120363000000000301@g.us", text: expect.stringContaining("@5565900000102"), mentions: ["5565900000102"] },
    ]);
    expect(enviados[0]!.text).toContain("o prazo é hoje (18/12)");
    expect(d1.enviadas).toEqual([expect.objectContaining({ para: "Dudu", escalada: false, grupo: "Fazenda Teste · Gestão" })]);
    expect(resumoCobranca(d1)).toContain("1 no grupo da área");
    expect(areasConsultadas).toEqual(["fazenda-pdca-resultado"]);

    // Fora do grupo: no privado, no formato do provedor.
    await fx.store.substituirParticipantesGrupo(fx.org, grupo.id, []);
    await rodarComGrupos(new Date("2026-12-19T12:00:00Z"));
    expect(enviados.at(-1)).toEqual({ sessionId: "sessao-fazenda", chatId: "5565900000102@s.whatsapp.net", text: expect.stringContaining("1 dia de atraso") });

    // 3ª cobrança com o Dudu de volta ao grupo: ele é marcado lá; a escalada ao superior vai no privado.
    await fx.store.substituirParticipantesGrupo(fx.org, grupo.id, [dudu]);
    const d3 = await rodarComGrupos(new Date("2026-12-20T12:00:00Z"));
    expect(d3.enviadas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ para: "Dudu", escalada: false, grupo: "Fazenda Teste · Gestão" }),
        expect.objectContaining({ para: "Carla Gerente", escalada: true }),
      ]),
    );
    expect(d3.enviadas.find((e) => e.escalada)?.grupo).toBeUndefined();
    expect(enviados.slice(-2).map((e) => e.chatId).sort()).toEqual(["120363000000000301@g.us", "5565900000101@s.whatsapp.net"]);
  });

  describe("uma mensagem por pessoa (SAA-264)", () => {
    const FONE = { gerente: "5565900000101" };
    const pessoa = (nome: string, telefone: string, extra: Record<string, unknown> = {}) =>
      exec("registrar_na_ficha", { tipo: "pessoa", pessoa: { cargo: nome, nome, telefone, reportaA: "Gerente", falaComIa: true, ...extra }, confirmado: true }, gerente());
    const plano = async (titulo: string, acoes: Array<{ oQue: string; quem: string; telefone?: string }>, agentId?: string) => {
      const r = await exec(
        "registrar_plano_acao",
        {
          titulo,
          problema: "Meta não atingida",
          acoes: acoes.map(({ oQue, quem }) => ({ oQue, quem: { nome: quem }, quando: "2026-12-18", prioridade: "media", evidenciaEsperada: "foto" })),
          confirmado: true,
          ...(agentId ? { agentId } : {}),
        },
        gerente(),
      );
      if (!acoes.some((a) => a.telefone)) return;
      // Plano gravado pela versão anterior: o evento ainda traz o telefone de quem não tem cadastro.
      const antigo = (await listarPlanos(fx.store, fx.org)).find((p) => p.id === r.planoId)!;
      const comTelefone = antigo.acoes.map((a, n) => ({ ...a, quem: { ...a.quem, telefone: acoes[n]!.telefone } }));
      await fx.store.appendAuditLog(fx.org, {
        correlationId: "antigo",
        eventType: PLANO_ACAO_EVENT_TYPE,
        payload: { tipo: "acao_atualizada", planoId: antigo.id, versao: antigo.versao + 1, plano: { ...antigo, acoes: comTelefone } },
      });
    };
    const acoes = (quem: string, n: number, prefixo = "Ação") => Array.from({ length: n }, (_, i) => ({ oQue: `${prefixo} ${i + 1} de ${quem}`, quem }));
    type Enviada = { chatId: string; text: string };
    const cobrar = async (agora: Date, extra: { maxPessoas?: number; simular?: boolean } = {}, send?: (m: Enviada) => Promise<void>) => {
      const enviados: Enviada[] = [];
      const r = await executarCobrancaPlanos(
        {
          store: fx.store,
          send: async (m) => {
            await send?.(m);
            enviados.push({ chatId: m.chatId, text: m.text });
          },
        },
        { organizationId: fx.org, correlationId: "c", userId: "00000000-0000-4000-8000-00000000c120", agentId: "fazenda-pdca-resultado", agora, sessionId: "s", ...extra },
      );
      return { r, enviados };
    };
    const D = (dia: number) => new Date(`2026-12-${dia}T12:00:00Z`);
    const listadas = (texto: string) => texto.split("\n").filter((l) => /^\d+\. /.test(l)).map((l) => l.replace(/^\d+\. /, "").split(/,| \(/)[0]);

    beforeEach(async () => {
      await pessoa("Gerente", FONE.gerente, { reportaA: undefined });
    });

    it("7 ações: uma mensagem com 5 e 'mais 2'; só as 5 contam como cobradas e as outras abrem a lista seguinte", async () => {
      await pessoa("Dudu", "5565900000102");
      await plano("Plano A", acoes("Dudu", 4, "A"));
      await plano("Plano B", acoes("Dudu", 3, "B"));
      const { r, enviados } = await cobrar(D(18));
      expect(enviados).toHaveLength(1);
      expect(enviados[0]!.chatId).toBe("5565900000102@c.us");
      const primeira = listadas(enviados[0]!.text);
      expect(primeira).toHaveLength(5);
      expect(enviados[0]!.text).toContain("mais 2");
      expect(r).toMatchObject({ mensagens: 1, pendentes: 7, adiadas: 0 });
      const cobradas = async () =>
        (await listarPlanos(fx.store, fx.org)).flatMap((p) => p.acoes.filter((a) => a.cobrancas.length > 0).map((a) => a.oQue)).sort();
      expect(await cobradas()).toEqual([...primeira].sort());

      const dia2 = listadas((await cobrar(D(19))).enviados[0]!.text);
      expect(dia2.slice(0, 2).some((a) => primeira.includes(a!))).toBe(false);
      expect(await cobradas()).toHaveLength(7);
    });

    it.each([
      ["0 e DDD", "065900000102"],
      ["00 e país", "005565900000102"],
      ["país, 0 e DDD", "55065900000102"],
      ["DDD sem zeros", "65900000102"],
    ])("telefone escrito com %s é o mesmo telefone: uma mensagem só", async (_caso, escrito) => {
      await pessoa("Gerente", FONE.gerente, { reportaA: undefined });
      await plano("Plano A", [
        { oQue: "Conferir o cocho", quem: "Beto", telefone: "5565900000102" },
        { oQue: "Conferir a aguada", quem: "Beto", telefone: escrito },
      ]);
      const { enviados } = await cobrar(D(18));
      expect(enviados.map((e) => e.chatId)).toEqual(["5565900000102@c.us"]);
      expect(listadas(enviados[0]!.text)).toHaveLength(2);
    });

    it("telefone de outro país escrito com 00 não recebe o código do Brasil", async () => {
      await plano("Plano A", [{ oQue: "Conferir o embarque", quem: "Beto", telefone: "00351912345678" }]);
      expect((await cobrar(D(18))).enviados.map((e) => e.chatId)).toEqual(["351912345678@c.us"]);
    });

    it("o superior recebe uma mensagem só, com as ações de toda a equipe", async () => {
      await pessoa("Ana", "5565900000103", { falaComIa: false });
      await pessoa("Beto", "5565900000104", { falaComIa: false });
      await plano("Plano A", [...acoes("Ana", 2), ...acoes("Beto", 1)]);
      const { r, enviados } = await cobrar(D(18));
      expect(enviados.map((e) => e.chatId)).toEqual([`${FONE.gerente}@c.us`]);
      expect(listadas(enviados[0]!.text)).toHaveLength(3);
      expect(enviados[0]!.text).toContain("de Ana");
      expect(r.enviadas.every((e) => e.escalada && e.para === "Gerente")).toBe(true);
    });

    it("quem é responsável e superior ao mesmo tempo recebe uma mensagem só, com lugar para a equipe", async () => {
      await pessoa("Ana", "5565900000103", { falaComIa: false });
      await plano("Plano A", [...acoes("Gerente", 6), ...acoes("Ana", 3)]);
      const { enviados } = await cobrar(D(18));
      expect(enviados).toHaveLength(1);
      expect(listadas(enviados[0]!.text)).toHaveLength(5);
      expect(listadas(enviados[0]!.text).filter((a) => a!.includes("Ana"))).toHaveLength(2);
      expect(enviados[0]!.text).toContain("mais 4");
    });

    it("12 pessoas: a execução automática cobra 10 e, na seguinte, começa por quem ficou de fora", async () => {
      const nomes = Array.from({ length: 12 }, (_, i) => `Pessoa${String(i + 1).padStart(2, "0")}`);
      for (const [i, n] of nomes.entries()) await pessoa(n, `55659000002${String(i).padStart(2, "0")}`, { reportaA: undefined });
      await plano("Plano A", nomes.slice(0, 6).map((quem) => ({ oQue: `Tarefa de ${quem}`, quem })));
      await plano("Plano B", nomes.slice(6).map((quem) => ({ oQue: `Tarefa de ${quem}`, quem })));
      const d1 = await cobrar(D(18), { maxPessoas: 10 });
      expect(d1.enviados).toHaveLength(10);
      expect(d1.r.adiadas).toBe(2);
      const cobrados = new Set(d1.enviados.map((e) => e.chatId));
      const d2 = await cobrar(D(19), { maxPessoas: 10 });
      expect(d2.enviados).toHaveLength(10);
      expect(d2.enviados.slice(0, 2).every((e) => !cobrados.has(e.chatId))).toBe(true);
      // "Executar agora" não tem limite.
      expect((await cobrar(D(20))).enviados).toHaveLength(12);
    });

    it("quem já foi cobrado em datas diferentes: vem primeiro quem está há mais tempo sem cobrança", async () => {
      // Ordem do cadastro e das ações diferente da ordem das cobranças. A Ana tem a cobrança mais antiga
      // de todas, mas também a mais recente: vale a última.
      const cobradaEm: Record<string, number[]> = { Ana: [14, 20], Beto: [18], Caio: [19], Duda: [17] };
      for (const [i, nome] of Object.keys(cobradaEm).entries()) await pessoa(nome, `556590000030${i}`, { reportaA: undefined });
      await plano("Plano A", Object.keys(cobradaEm).flatMap((nome) => acoes(nome, 1)));
      const [p] = await listarPlanos(fx.store, fx.org);
      const autor = { correlationId: "c", userId: null, agentId: null, nome: "Teste" };
      for (const a of p!.acoes) {
        const para = a.quem.nome;
        for (const dia of cobradaEm[para]!) {
          await registrarCobrancas(fx.store, fx.org, [{ planoId: p!.id, acaoId: a.id, escalada: false }], { para, resultado: "enviada" }, autor, D(dia));
        }
      }
      const cobrados = async (dia: number, maxPessoas?: number) =>
        (await cobrar(D(dia), { simular: maxPessoas === undefined, ...(maxPessoas ? { maxPessoas } : {}) })).r.enviadas.map((e) => e.para);
      expect(await cobrados(21)).toEqual(["Duda", "Beto", "Caio", "Ana"]);
      // Com limite, a vez roda: quem ficou de fora abre o dia seguinte.
      expect(await cobrados(21, 2)).toEqual(["Duda", "Beto"]);
      expect(await cobrados(22, 2)).toEqual(["Caio", "Ana"]);
    });

    it("simulação monta as mesmas mensagens e não conta como cobrança", async () => {
      await pessoa("Dudu", "5565900000102");
      await plano("Plano A", acoes("Dudu", 2));
      const simulada = await cobrar(D(18), { simular: true });
      expect((await listarPlanos(fx.store, fx.org)).flatMap((p) => p.acoes.flatMap((a) => a.cobrancas))).toEqual([]);
      expect((await cobrar(D(18))).enviados).toEqual(simulada.enviados);
    });

    it("falha de uma pessoa não para as outras; envio não autorizado para tudo", async () => {
      await pessoa("Dudu", "5565900000102", { reportaA: undefined });
      await pessoa("Ana", "5565900000103", { reportaA: undefined });
      await plano("Plano A", [...acoes("Dudu", 2), ...acoes("Ana", 1)]);
      const { r, enviados } = await cobrar(D(18), {}, async (m) => {
        if (m.chatId.startsWith("5565900000102")) throw new Error("fora do ar");
      });
      expect(enviados.map((e) => e.chatId)).toEqual(["5565900000103@c.us"]);
      expect(r.falhas).toHaveLength(2);
      await expect(
        cobrar(D(19), {}, async () => {
          throw new EnvioNaoAutorizadoError();
        }),
      ).rejects.toThrow(EnvioNaoAutorizadoError);
    });

    it("o mesmo celular com e sem o 9º dígito é uma pessoa só: uma mensagem com tudo", async () => {
      await plano("Plano A", acoes("Beto", 1, "A").map((a) => ({ ...a, telefone: "5562999990000" })));
      await plano("Plano B", acoes("Beto", 1, "B").map((a) => ({ ...a, telefone: "556299990000" })));
      const { r, enviados } = await cobrar(D(18));
      expect(enviados).toHaveLength(1);
      expect(r.enviadas).toHaveLength(2);
      expect((await cobrar(D(18))).enviados).toEqual([]);
    });

    it("quem foi desativado não recebe, mesmo anotado sem o 9º dígito", async () => {
      const u = await fx.store.createUsuario(fx.org, { nome: "Outro Nome", telefoneWhatsapp: "5562999990001" });
      await fx.store.updateUsuario(fx.org, u.id, { ativo: false });
      await plano("Plano A", acoes("Beto", 1).map((a) => ({ ...a, telefone: "556299990001" })));
      expect((await cobrar(D(18))).enviados).toEqual([]);
    });

    describe("cobrança nunca se repete no mesmo dia", () => {
      type Envio = (m: Enviada, antesDeSair: () => Promise<void>) => Promise<void>;
      const executar = (agora: Date, send: Envio, extra: { haTempo?: () => boolean; maxPessoas?: number } = {}) => {
        const { haTempo, ...entrada } = extra;
        return executarCobrancaPlanos(
          { store: fx.store, send, ...(haTempo ? { haTempo } : {}) },
          { organizationId: fx.org, correlationId: "c", userId: "00000000-0000-4000-8000-00000000c120", agentId: "fazenda-pdca-resultado", agora, sessionId: "s", ...entrada },
        );
      };
      const cobrancas = async () => (await listarPlanos(fx.store, fx.org)).flatMap((p) => p.acoes.flatMap((a) => a.cobrancas));
      const erroHttp = (status: number) => Object.assign(new Error(`provedor respondeu ${status}`), { status });
      const falhar =
        (erro: Error): Envio =>
        async (_m, antesDeSair) => {
          await antesDeSair();
          throw erro;
        };
      const naoEnviar: Envio = async () => {
        throw new Error("não deveria enviar");
      };

      it("o registro existe antes da mensagem sair: um evento por plano com todas as ações dele", async () => {
        await pessoa("Dudu", "5565900000102");
        await plano("Plano A", acoes("Dudu", 2, "A"));
        await plano("Plano B", acoes("Dudu", 2, "B"));
        let naHora = -1;
        await executar(D(18), async (_m, antesDeSair) => {
          await antesDeSair();
          naHora = (await cobrancas()).length;
        });
        expect(naHora).toBe(4);
        expect(await cobrancas()).toHaveLength(4);
        const tipos = (await fx.store.listAuditLogs(fx.org, { eventType: "plano_acao.evento" })).map((l) => l.payload.tipo);
        expect(tipos.filter((t) => t === "cobranca_registrada")).toHaveLength(2);
      });

      it("sem conseguir registrar, a mensagem não sai", async () => {
        await pessoa("Dudu", "5565900000102");
        await plano("Plano A", acoes("Dudu", 1));
        let saiu = false;
        const gravar = vi.spyOn(fx.store.acoes, "mutar").mockRejectedValueOnce(new Error("banco fora"));
        const r = await executar(D(18), async (_m, antesDeSair) => {
          await antesDeSair();
          saiu = true;
        });
        gravar.mockRestore();
        expect([saiu, r.mensagens, r.falhas.length]).toEqual([false, 0, 1]);
      });

      it("resposta perdida fica como incerta: não repete hoje, volta amanhã e não conta para escalar", async () => {
        await pessoa("Dudu", "5565900000102");
        await plano("Plano A", acoes("Dudu", 1));
        for (const [dia, erro] of [[18, new Error("tempo esgotado")], [19, erroHttp(502)], [20, erroHttp(408)], [21, erroHttp(400)]] as const) {
          const r = await executar(D(dia), falhar(erro));
          expect(r.falhas).toMatchObject([{ incerta: true }]);
          expect(resumoCobranca(r)).toContain("sem confirmação");
          expect((await executar(D(dia), naoEnviar)).pendentes).toBe(0);
        }
        expect((await cobrancas()).map((c) => c.resultado)).toEqual(["incerta", "incerta", "incerta", "incerta"]);
        const d5 = await cobrar(D(22));
        expect(d5.r.enviadas).toMatchObject([{ para: "Dudu", escalada: false }]);
      });

      it.each([
        ["chave recusada pelo provedor", erroHttp(401)],
        ["instância inexistente", erroHttp(404)],
        ["provedor fora do ar", new TypeError("fetch failed", { cause: Object.assign(new Error("recusada"), { code: "ECONNREFUSED" }) })],
      ])("%s: certamente não saiu, então dá para tentar de novo no mesmo dia", async (_caso, erro) => {
        await pessoa("Dudu", "5565900000102");
        await plano("Plano A", acoes("Dudu", 1));
        const r = await executar(D(18), falhar(erro));
        expect(r.falhas).toEqual([expect.not.objectContaining({ incerta: true })]);
        expect((await cobrar(D(18))).enviados).toHaveLength(1);
        expect((await cobrancas()).map((c) => c.resultado)).toEqual([undefined]);
      });

      it("número com defeito não segura a vez dos outros", async () => {
        for (const [n, fone] of [["Dudu", "5565900000102"], ["Ana", "5565900000103"]] as const) await pessoa(n, fone, { reportaA: undefined });
        await plano("Plano A", [...acoes("Dudu", 1), ...acoes("Ana", 1)]);
        await executar(D(18), falhar(erroHttp(400)), { maxPessoas: 1 });
        const { enviados } = await cobrar(D(19), { maxPessoas: 1 });
        expect(enviados.map((e) => e.chatId)).toEqual(["5565900000103@c.us"]);
      });

      it("acabou o tempo: para antes da próxima pessoa e o resto abre a execução seguinte", async () => {
        for (const [n, fone] of [["Dudu", "5565900000102"], ["Ana", "5565900000103"]] as const) await pessoa(n, fone, { reportaA: undefined });
        await plano("Plano A", [...acoes("Dudu", 1), ...acoes("Ana", 1)]);
        const chats: string[] = [];
        const send: Envio = async (m) => void chats.push(m.chatId);
        const r = await executar(D(18), send, { haTempo: () => chats.length === 0 });
        expect(r).toMatchObject({ mensagens: 1, adiadas: 1 });
        await executar(D(19), send, { maxPessoas: 1 });
        expect(new Set(chats).size).toBe(2);
      });

      it("ação concluída ou repassada durante a execução sai da mensagem", async () => {
        for (const [n, fone] of [["Bia", "5565900000182"], ["Ana", "5565900000183"], ["Caio", "5565900000184"]] as const) await pessoa(n, fone, { reportaA: undefined });
        await plano("Plano A", [...acoes("Ana", 1), ...acoes("Bia", 3)]);
        const [p] = await listarPlanos(fx.store, fx.org);
        const daBia = p!.acoes.filter((a) => a.quem.nome === "Bia").map((a) => a.id);
        const autor = { correlationId: "c", userId: null, agentId: null, nome: "Teste" };
        const enviados: Enviada[] = [];
        await executar(D(18), async (m, antesDeSair) => {
          await antesDeSair();
          enviados.push(m);
          if (enviados.length > 1) return;
          await atualizarAcao(fx.store, fx.org, p!.id, daBia[0]!, { status: "concluida" }, autor, D(18));
          await atualizarAcao(fx.store, fx.org, p!.id, daBia[1]!, { quem: { nome: "Caio" } }, autor, D(18));
        });
        expect(enviados.map((m) => m.chatId)).toEqual(["5565900000183@c.us", "5565900000182@c.us"]);
        expect(enviados[1]!.text).toContain("Ação 3 de Bia");
        expect(enviados[1]!.text).not.toMatch(/Ação [12] de Bia/);
      });

      it("o mesmo telefone com e sem o 55 é uma pessoa; dois ativos com o mesmo nome não recebem no palpite", async () => {
        await pessoa("Bia", "5565900000182", { reportaA: undefined });
        await exec(
          "registrar_plano_acao",
          {
            titulo: "Plano A",
            problema: "Meta não atingida",
            acoes: ["5565900000182", "65900000182"].map((telefone, i) => ({ oQue: `Ação ${i + 1} de Bia`, quem: { nome: "Bia", telefone }, quando: "2026-12-18", prioridade: "media" })),
            confirmado: true,
          },
          gerente(),
        );
        expect((await cobrar(D(18))).enviados.map((e) => e.chatId)).toEqual(["5565900000182@c.us"]);
        for (const telefoneWhatsapp of ["5565900000191", "5565900000192"]) await fx.store.createUsuario(fx.org, { nome: "João Silva", telefoneWhatsapp });
        const [homonimo] = acoesParaCobrar(await listarPlanos(fx.store, fx.org), "2026-12-19");
        const item = { ...homonimo!, acao: { ...homonimo!.acao, quem: { nome: "João Silva" } } };
        const usuarios = await fx.store.listUsuarios(fx.org);
        expect(resolverDestinatarios(item, null, usuarios).responsavel).toBeNull();
        const comId = { ...item, acao: { ...item.acao, quem: { nome: "João Silva", usuarioId: usuarios.find((u) => u.telefoneWhatsapp.endsWith("192"))!.id } } };
        expect(resolverDestinatarios(comId, null, usuarios).responsavel?.telefone).toBe("5565900000192");
      });

      it("quem foi desativado não recebe, nem se isso acontecer durante a execução", async () => {
        const [bia, ana] = await Promise.all(
          [["Bia", "5565900000182"], ["Ana", "5565900000183"]].map(([nome, telefoneWhatsapp]) => fx.store.createUsuario(fx.org, { nome: nome!, telefoneWhatsapp: telefoneWhatsapp! })),
        );
        for (const [n, fone] of [["Bia", "5565900000182"], ["Ana", "5565900000183"]] as const) await pessoa(n, fone, { reportaA: undefined });
        await plano("Plano A", [...acoes("Bia", 1), ...acoes("Ana", 1)]);
        const chats: string[] = [];
        const r = await executar(D(18), async (m) => {
          chats.push(m.chatId);
          await fx.store.updateUsuario(fx.org, (m.chatId.startsWith("5565900000182") ? ana : bia)!.id, { ativo: false });
        });
        expect(chats).toHaveLength(1);
        expect(r).toMatchObject({ dispensadas: 1, falhas: [] });
        const seguinte = await executar(D(19), async (m) => void chats.push(m.chatId));
        expect(seguinte.semContato).toHaveLength(1);
        expect(new Set(chats).size).toBe(1);
      });
    });

    it("quem o porteiro não deixa receber sai antes do limite de pessoas", async () => {
      await pessoa("Dudu", "5565900000102", { reportaA: undefined });
      await pessoa("Ana", "5565900000103", { reportaA: undefined });
      await plano("Plano A", [...acoes("Dudu", 1), ...acoes("Ana", 1)]);
      const enviados: string[] = [];
      await executarCobrancaPlanos(
        { store: fx.store, send: async (m) => void enviados.push(m.chatId), podeReceber: async (c) => c.nome !== "Dudu" },
        { organizationId: fx.org, correlationId: "c", userId: "00000000-0000-4000-8000-00000000c120", agentId: "fazenda-pdca-resultado", agora: D(18), sessionId: "s", maxPessoas: 1 },
      );
      expect(enviados).toEqual(["5565900000103@c.us"]);
    });
  });

  it("quem não conversa com a IA é cobrado via o superior", async () => {
    await preparar({ vaqueiroFalaComIa: false });
    const enviados: Array<{ chatId: string; text: string }> = [];
    const r = await rodar(NOW, enviados);
    expect(r.enviadas).toEqual([expect.objectContaining({ para: "Carla Gerente", escalada: true })]);
    expect(enviados[0]!.text).toContain("é de Dudu");
  });

  it("ação concluída sai da cobrança; sem sessão WhatsApp nada é enviado", async () => {
    await preparar();
    const [p] = await listarPlanos(fx.store, fx.org);
    expect(acoesParaCobrar([p!], "2026-12-17")).toHaveLength(0);
    expect(acoesParaCobrar([p!], "2026-12-18")).toHaveLength(1);
    const semSessao = await executarCobrancaPlanos(
      { store: fx.store, send: async () => undefined },
      { organizationId: fx.org, correlationId: "c", userId: "00000000-0000-4000-8000-00000000c120", agentId: "fazenda-pdca-resultado", agora: NOW },
    );
    expect(semSessao.semSessao).toBe(true);
    await atualizarAcao(fx.store, fx.org, p!.id, "A1", { status: "concluida" }, { correlationId: "c", userId: null, agentId: null, nome: "Prova conferida" }, NOW);
    expect(acoesParaCobrar(await listarPlanos(fx.store, fx.org), "2026-12-19")).toHaveLength(0);
  });

  it("'já cobrada hoje' é medido no fuso da Organização (23h30 em Brasília = dia seguinte em UTC)", async () => {
    await preparar();
    const [p] = await listarPlanos(fx.store, fx.org);
    const cobradaTarde = {
      ...p!,
      acoes: p!.acoes.map((a) => ({ ...a, cobrancas: [{ em: "2026-12-19T02:30:00.000Z", para: "Dudu", escalada: false }] })),
    };
    expect(acoesParaCobrar([cobradaTarde], "2026-12-18")).toHaveLength(0);
    expect(acoesParaCobrar([cobradaTarde], "2026-12-19")).toHaveLength(1);
    expect(acoesParaCobrar([cobradaTarde], "2026-12-19", { timeZone: "UTC" })).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
describe("Instruções em camadas", () => {
  it("núcleo traz PDCA, número com origem, plano de ação e governança", () => {
    for (const trecho of ["PDCA", "Número tem origem", "QUEM", "pedido de liberação", "balde não pode transbordar"]) expect(NUCLEO_MAXIMA).toContain(trecho);
  });

  it("identidade do especialista vem do organograma; treinamento padrão traz roteiro, voz da frente e exemplo", () => {
    const def = getAgentDefinition("fazenda-confinamento")!;
    const ident = renderIdentidade(def);
    expect(ident).toContain('especialista de Nível 2 "fazenda-confinamento"');
    expect(ident).toContain("Posição no organograma: Fazenda");
    expect(ident).toContain("auditoria-diaria-confinamento");
    expect(ident).toContain("avaliarDesvioMeta");
    const treino = defaultTrainingConfigFor(def);
    expect(treino.systemInstructions).toContain("consultar_ficha_organizacao");
    expect(treino.toneRules.join(" ")).toContain("amigo do produtor");
    expect(treino.fewShotExamples.length).toBeGreaterThan(0);
  });

  it("quem fala é casado com o organograma (perfil e formato) e a Ficha entra com metas e tolerâncias", () => {
    const ficha = {
      metas: [{ indicador: "mortalidade", valor: 1.5, unidade: "%", sentido: "menor_melhor" as const, fonte: "gestor" as const, tolerancia: { tipo: "absoluta" as const, valor: 0.2 } }],
      organograma: [
        { cargo: "Vaqueiro", nome: "Dudu", telefone: "5565900000102", reportaA: "Gerente", responsabilidades: ["Trato"], falaComIa: true, perfilComportamental: "estavel" as const, formatoPreferido: "audio" as const },
      ],
      fontesDados: [],
    };
    const ctx = ctxDe(fx, { userId: fx.vaqueiro, userName: "Eduardo", nivel: 1, phone: "+55 65 90000-0102" }).requestContext.get("maxima") as RequestContextData;
    const quem = renderQuemFala(ctx, ficha, "Fazenda Teste");
    expect(quem).toContain("No organograma: Vaqueiro (responde a Gerente)");
    expect(quem).toContain("perfil estável");
    expect(quem).toContain("Formato preferido: audio");
    const contexto = renderContextoOrganizacao(ficha, { orgNome: "Fazenda Teste" });
    expect(contexto).toContain("- Mortalidade: ≤ 1,5 %; tolerância 0,2 % [fonte: gestor]");
    expect(renderContextoOrganizacao({ metas: [], organograma: [], fontesDados: [] })).toContain("Nenhuma meta cadastrada");
  });
});
