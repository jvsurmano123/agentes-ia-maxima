/**
 * Admin do Número da Máxima e dos Grupos de Área (ADR-0015), pelas rotas HTTP:
 * visão geral (com os grupos que aguardam configuração), configuração, participantes com a
 * situação de cada pessoa, membros e convite, kit sugerido criado em segundo plano, saída dos
 * grupos de quem é desativado, permissões (Nível 4 e CLC) e falhas do provedor (502).
 */
import { describe, expect, it, vi } from "vitest";
import { InMemoryChannelDriver, InMemoryMessageQueue } from "@maxima/channel-whatsapp";
import { InMemoryGovernanceStore, PREFIXO_CORRELACAO_APRESENTACAO, type SessaoWahaStatus } from "@maxima/governance-db";
import { mascararContato } from "@maxima/shared-types";
import type {
  AreaGrupo,
  AtualizarMembrosResultado,
  GrupoAreaDetalhe,
  GrupoAreaResumo,
  GrupoDaPessoa,
  GruposWhatsappVisaoGeral,
  InboundChannelMessage,
  KitItem,
  KitWhatsapp,
  NivelPermissao,
  NumeroMaxima,
  RemoverDosGruposResultado,
  SugestaoKit,
} from "@maxima/shared-types";
import { createApp } from "../app.js";
import { createTestConfig } from "../config.js";
import { createMaximaRuntime } from "../runtime.js";
import { rotuloDaArea, textoApresentacao } from "../whatsapp/admin.js";
import { dadosDoNumeroInformados, numeroDaMaxima, respondeMensagemDoNumero } from "../whatsapp/grupos.js";

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------
const BOT = "5562900000000";
const TEL = {
  marcelo: "5562999990001", // Máxima — Diretoria (Nível 4), sem Água Chapada na Carteira
  renan: "5562999990002", // Máxima — Consultor (Nível 2), CLC de Água Chapada
  paula: "5562999990003", // Máxima — Consultora (Nível 2), sem Carteira
  vitor: "5527999990010", // Água Chapada — Produtor (Nível 4)
  joana: "5527999990020", // Água Chapada — só no Organograma
  estranho: "5527999990099",
  bloqueado: "5527999990077", // privacidade: só entra por convite
  novo: "5527999990055",
};
const LOGIN = {
  marcelo: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  renan: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  paula: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
};
const GRUPO_PEC = "120363000000000001@g.us";
const GRUPO_SEM_ADMIN = "120363000000000002@g.us";
const LOGO = "https://cdn.maxima.test/logo-max.png";

const jid = (telefone: string) => `${telefone}@s.whatsapp.net`;
const membro = (telefone: string, nome: string | null = null, admin: "superadmin" | "admin" | null = null) => ({
  id: jid(telefone),
  phone: telefone,
  name: nome,
  admin,
});

interface Fixture {
  maxima: string;
  agua: string;
  luzia: string;
  retiro: string;
  users: { marcelo: string; renan: string; paula: string; vitor: string };
}

async function semear(store: InMemoryGovernanceStore): Promise<Fixture> {
  const maxima = await store.createOrganizacao({ slug: "maxima", nome: "Máxima Agronegócios", tipo: "interna" });
  const agua = await store.createOrganizacao({ slug: "agua-chapada", nome: "Fazenda Água Chapada", tipo: "cliente" });
  const luzia = await store.createOrganizacao({ slug: "santa-luzia", nome: "Fazenda Santa Luzia", tipo: "cliente" });
  const retiro = await store.createUnidade(agua.id, { nome: "Retiro Velho", tipo: "fazenda" });
  const papel = async (org: string, nome: string, nivel: NivelPermissao) => (await store.createPapel(org, { nome, nivelPermissao: nivel })).id;
  const pessoa = async (org: string, nome: string, telefone: string, papelId: string, login?: string) => {
    const u = await store.createUsuario(org, { nome, telefoneWhatsapp: telefone });
    await store.atribuirPapel(org, u.id, papelId);
    if (login) await store.updateUsuario(org, u.id, { authUserId: login });
    return u.id;
  };
  const consultor = await papel(maxima.id, "Consultor", 2);
  const marcelo = await pessoa(maxima.id, "Marcelo (Diretoria)", TEL.marcelo, await papel(maxima.id, "Diretor", 4), LOGIN.marcelo);
  const renan = await pessoa(maxima.id, "Renan (CLC)", TEL.renan, consultor, LOGIN.renan);
  const paula = await pessoa(maxima.id, "Paula (Consultora)", TEL.paula, consultor, LOGIN.paula);
  const vitor = await pessoa(agua.id, "Vitor (Produtor)", TEL.vitor, await papel(agua.id, "Produtor", 4));
  await store.createCarteira(maxima.id, { usuarioId: renan, targetOrganizationId: agua.id, nivelPermissao: 2 });
  await store.createCarteira(maxima.id, { usuarioId: marcelo, targetOrganizationId: luzia.id, nivelPermissao: 4 });
  await store.updateOrganizacao(agua.id, {
    parametrosMetodologia: { organograma: [{ cargo: "Capataz", nome: "Joana Capataz", telefone: TEL.joana }] },
  });
  return { maxima: maxima.id, agua: agua.id, luzia: luzia.id, retiro: retiro.id, users: { marcelo, renan, paula, vitor } };
}

interface Harness {
  app: ReturnType<typeof createApp>;
  store: InMemoryGovernanceStore;
  driver: InMemoryChannelDriver;
  fx: Fixture;
  /** Espera o trabalho em segundo plano (criação do kit) terminar. */
  segundoPlano: () => Promise<void>;
  pendentes: () => number;
}

async function criarHarness(opcoes: { semNumero?: boolean; status?: SessaoWahaStatus; logoUrl?: string } = {}): Promise<Harness> {
  const base = createTestConfig();
  const config = createTestConfig({ cronTickMs: 0, whatsapp: { ...base.whatsapp, logoUrl: opcoes.logoUrl ?? LOGO } });
  const store = new InMemoryGovernanceStore({ vaultKey: config.encryptionKey, cadastroInicial: true });
  const fx = await semear(store);
  const driver = new InMemoryChannelDriver({ sessions: config.waha.sessions, botPhone: BOT });
  const runtime = await createMaximaRuntime({
    config,
    store,
    channel: { driver, queue: new InMemoryMessageQueue() },
    knownOrganizationIds: [fx.maxima, fx.agua, fx.luzia],
    enableMemory: false,
    enableObservability: false,
  });
  if (!opcoes.semNumero) {
    await store.registrarSessaoWaha(fx.maxima, { sessionName: "maxima", riskProfile: "internal" });
    await store.atualizarStatusSessaoWaha("maxima", opcoes.status ?? "WORKING", new Date(), { phoneNumber: BOT });
    runtime.registerWhatsappSession("maxima", "internal");
    driver.setGroupMetadata("maxima", {
      id: GRUPO_PEC,
      subject: "Água Chapada · Pecuária",
      size: 7,
      participants: [
        membro(BOT, "Max · Máxima", "superadmin"),
        membro(TEL.vitor, "Vitor"),
        membro(TEL.renan, "Renan"),
        membro(TEL.paula, "Paula"),
        membro(TEL.marcelo, "Marcelo"),
        membro(TEL.joana, "Joana"),
        membro(TEL.estranho, "Fulano"),
      ],
    });
    driver.setGroupMetadata("maxima", {
      id: GRUPO_SEM_ADMIN,
      subject: "Água Chapada · Antigo",
      size: 3,
      participants: [membro(BOT, "Max · Máxima"), membro(TEL.vitor, "Vitor"), membro(TEL.estranho, "Fulano", "superadmin")],
    });
  }
  const trabalhos: Promise<unknown>[] = [];
  const app = createApp(runtime, { whatsapp: { emSegundoPlano: (t) => void trabalhos.push(t), intervaloKitMs: 0 } });
  return {
    app,
    store,
    driver,
    fx,
    segundoPlano: async () => {
      while (trabalhos.length > 0) await Promise.all(trabalhos.splice(0));
    },
    pendentes: () => trabalhos.length,
  };
}

const AUTH = { Authorization: "Bearer test-admin-token", "content-type": "application/json" };

async function call<T = unknown>(
  h: Harness,
  method: string,
  path: string,
  payload?: unknown,
  operador?: string,
): Promise<{ status: number; body: T }> {
  const res = await h.app.request(`/api/admin${path}`, {
    method,
    headers: { ...AUTH, ...(operador ? { "x-operator-id": operador } : {}) },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
}

const grupoPath = (wahaGroupId: string) => `/whatsapp/grupos/${encodeURIComponent(wahaGroupId)}`;
const orgPath = (org: string, rest = "") => `/organizacoes/${org}${rest}`;

async function areasDe(h: Harness, org: string): Promise<AreaGrupo[]> {
  const r = await call<{ areas: AreaGrupo[] }>(h, "GET", orgPath(org, "/whatsapp/areas"));
  expect(r.status).toBe(200);
  expect(r.body.areas.length).toBeGreaterThan(1);
  return r.body.areas;
}

async function configurar(
  h: Harness,
  wahaGroupId: string,
  input: Record<string, unknown>,
  operador?: string,
): Promise<{ status: number; body: GrupoAreaResumo & { error?: string; mensagem?: string } }> {
  return call(h, "PUT", grupoPath(wahaGroupId), input, operador);
}

// ===========================================================================
describe("Admin do WhatsApp — regras puras", () => {
  it("rótulo curto da Área: sem parênteses nem 'da Fazenda'", () => {
    const def = (area: string) => ({ nome: "Diretor", metodologia: { area } }) as unknown as Parameters<typeof rotuloDaArea>[0];
    expect(rotuloDaArea(def("Pecuária (produção animal)"))).toBe("Pecuária");
    expect(rotuloDaArea(def("Administrativo & Financeiro da Fazenda"))).toBe("Administrativo & Financeiro");
    expect(rotuloDaArea({ nome: "Diretor de RH" } as Parameters<typeof rotuloDaArea>[0])).toBe("Diretor de RH");
  });

  it("telefone e nome vindos do provedor: vazio não apaga o que está gravado", () => {
    expect(dadosDoNumeroInformados({ phoneNumber: null, pushName: null })).toEqual({});
    expect(dadosDoNumeroInformados({})).toEqual({});
    expect(dadosDoNumeroInformados({ phoneNumber: BOT, pushName: "Max · Máxima" })).toEqual({ phoneNumber: BOT, pushName: "Max · Máxima" });
  });

  it("apresentação do Max diz o tema do grupo e como chamá-lo", () => {
    expect(textoApresentacao(["Pecuária", "Financeiro", "RH"])).toContain("respondo sobre Pecuária, Financeiro e RH.");
    expect(textoApresentacao(null)).toContain("respondo sobre todas as áreas.");
    expect(textoApresentacao(null)).toContain('comece a mensagem com "Max, …"');
  });
});

// ===========================================================================
describe("Admin do WhatsApp — Número da Máxima", () => {
  it("sem número: o card mostra o perfil padrão; só o Nível 4 registra; registrar de novo devolve o mesmo", async () => {
    const h = await criarHarness({ semNumero: true });
    const antes = await call<NumeroMaxima>(h, "GET", "/whatsapp/numero");
    expect(antes.status).toBe(200);
    expect(antes.body).toMatchObject({ configurado: false, conectado: false, sessionName: "maxima", perfilNome: "Max · Máxima" });

    const clc = await call<{ error: string }>(h, "POST", "/whatsapp/numero/registrar", {}, LOGIN.renan);
    expect(clc.status).toBe(403);
    expect(clc.body.error).toBe("NIVEL_INSUFICIENTE");

    // Sem número, nenhum grupo pode ser configurado.
    const semNumero = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true }, LOGIN.marcelo);
    expect(semNumero.status).toBe(409);

    const novo = await call<NumeroMaxima>(h, "POST", "/whatsapp/numero/registrar", {}, LOGIN.marcelo);
    expect(novo.status).toBe(201);
    expect(novo.body).toMatchObject({ configurado: true, organizationId: h.fx.maxima, sessionName: "maxima" });
    expect(await h.store.findSessaoWahaByName("maxima")).toMatchObject({ organizationId: h.fx.maxima, riskProfile: "internal" });
    expect(h.driver.getSessionRiskProfile("maxima")).toBe("internal");
    const audit = await h.store.listAuditLogs(h.fx.maxima, { eventType: "whatsapp.numero_registrado" });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload).toMatchObject({ sessionName: "maxima", por: "Marcelo (Diretoria)" });

    const deNovo = await call<NumeroMaxima>(h, "POST", "/whatsapp/numero/registrar", {}, LOGIN.marcelo);
    expect(deNovo.status).toBe(200);
    expect(await h.store.listAuditLogs(h.fx.maxima, { eventType: "whatsapp.numero_registrado" })).toHaveLength(1);
  });

  it("perfil do número: Nível 4 troca nome e foto; o CLC não", async () => {
    const h = await criarHarness();
    const clc = await call(h, "PUT", "/whatsapp/numero/perfil", { nome: "Max" }, LOGIN.renan);
    expect(clc.status).toBe(403);
    const r = await call<NumeroMaxima>(h, "PUT", "/whatsapp/numero/perfil", { nome: "Max · Máxima", fotoUrl: LOGO }, LOGIN.marcelo);
    expect(r.status).toBe(200);
    expect(r.body.perfilNome).toBe("Max · Máxima");
    expect(h.driver.getProfile("maxima")).toEqual({ name: "Max · Máxima", picture: LOGO });
  });
});

// ===========================================================================
describe("Admin do WhatsApp — visão geral e configuração", () => {
  it("visão geral: número, grupos aguardando configuração e permissões de quem pede", async () => {
    const h = await criarHarness();
    const r = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral", undefined, LOGIN.renan);
    expect(r.status).toBe(200);
    expect(r.body.numero).toMatchObject({ configurado: true, conectado: true, phoneNumber: BOT, perfilNome: "Max · Máxima" });
    expect(r.body.grupos).toEqual([]);
    expect(r.body.aguardando.map((g) => g.wahaGroupId)).toEqual([GRUPO_SEM_ADMIN, GRUPO_PEC]);
    expect(r.body.aguardando.find((g) => g.wahaGroupId === GRUPO_PEC)).toMatchObject({ nome: "Água Chapada · Pecuária", participantes: 6 }); // sem o próprio número
    expect(r.body.erroAoVivo).toBeNull();
    expect(r.body.kitsEmAndamento).toEqual([]);
    expect(r.body.permissoes).toEqual({ gerenciarNumero: false, todasOrganizacoes: false, organizacoes: [h.fx.agua] });

    const n4 = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral", undefined, LOGIN.marcelo);
    expect(n4.body.permissoes).toEqual({ gerenciarNumero: true, todasOrganizacoes: true, organizacoes: [] });
  });

  it("número desconectado: sem lista ao vivo, com o aviso para conectar", async () => {
    const h = await criarHarness({ status: "STOPPED" });
    const r = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral");
    expect(r.body.numero.conectado).toBe(false);
    expect(r.body.aguardando).toEqual([]);
    expect(r.body.erroAoVivo).toBe("Conecte o Número da Máxima para ver os grupos que aguardam configuração.");
  });

  it("sem a sessão 'maxima', o número é uma sessão fixa da Máxima: cair não troca o número por outra sessão", async () => {
    const h = await criarHarness({ semNumero: true });
    await h.store.registrarSessaoWaha(h.fx.maxima, { sessionName: "maxima-comercial", riskProfile: "commercial" });
    await h.store.atualizarStatusSessaoWaha("maxima-comercial", "WORKING", new Date(), { phoneNumber: "5562988887777" });
    await h.store.registrarSessaoWaha(h.fx.maxima, { sessionName: "maxima-interno", riskProfile: "internal" });
    await h.store.atualizarStatusSessaoWaha("maxima-interno", "STOPPED", new Date(), { phoneNumber: BOT });

    expect((await numeroDaMaxima(h.store))?.sessionName).toBe("maxima-interno");
    const r = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral");
    expect(r.body.numero).toMatchObject({ sessionName: "maxima-interno", conectado: false, phoneNumber: BOT });

    // Registrada a sessão "maxima", ela é o número, conectada ou não.
    await h.store.registrarSessaoWaha(h.fx.maxima, { sessionName: "maxima", riskProfile: "internal" });
    expect((await numeroDaMaxima(h.store))?.sessionName).toBe("maxima");
  });

  it("configurar: grupo novo vira Grupo de Área, o Max se apresenta uma vez só e a resposta à apresentação chama o Max", async () => {
    const h = await criarHarness();
    const [area1, area2] = await areasDe(h, h.fx.agua);
    expect((await areasDe(h, h.fx.agua)).every((a) => !a.nome.includes("("))).toBe(true);

    const r = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, areas: [area1!.id], nivelNaoCadastrado: 1 }, LOGIN.renan);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      organizationId: h.fx.agua,
      organizationNome: "Fazenda Água Chapada",
      wahaGroupId: GRUPO_PEC,
      nome: "Água Chapada · Pecuária",
      sessionId: "maxima",
      ativo: true,
      areas: [area1!.id],
      areasNomes: [area1!.nome],
      todasAreas: false,
      nivelNaoCadastrado: 1,
      numeroEAdmin: true,
      configurado: true,
      configuradoPor: "Renan (CLC)",
      participantes: 6,
      naoCadastrados: 2,
    });

    const enviadas = h.driver.getSentMessages("maxima");
    expect(enviadas).toHaveLength(1);
    expect(enviadas[0]).toMatchObject({ chatId: GRUPO_PEC });
    expect(enviadas[0]!.text).toContain(`respondo sobre ${area1!.nome}.`);
    const guardadas = await h.store.listMensagensRecentesWhatsapp(h.fx.agua, "maxima", GRUPO_PEC);
    expect(guardadas).toHaveLength(1);
    expect(guardadas[0]).toMatchObject({ direcao: "outbound_operador", statusEntrega: "enviada", correlationId: `${PREFIXO_CORRELACAO_APRESENTACAO}${r.body.id}` });
    expect(await h.store.envios.listarEnvios(h.fx.agua)).toMatchObject([
      { classe: "operador_manual", origem: "admin:whatsapp-apresentacao", entrega: "aceita", referencia: { operadorId: h.fx.users.renan } },
    ]);
    const resposta = { sessionId: "maxima", chatId: GRUPO_PEC, isGroup: true, quoted: { messageId: guardadas[0]!.providerMessageId } } as unknown as InboundChannelMessage;
    expect(await respondeMensagemDoNumero({ store: h.store, driver: h.driver }, resposta)).toBe(true);
    expect(guardadas[0]!.providerMessageId).toMatch(/^inmem_/);

    const audit = await h.store.listAuditLogs(h.fx.agua, { eventType: "whatsapp.grupo_configurado" });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.payload).toMatchObject({ wahaGroupId: mascararContato(GRUPO_PEC), areas: [area1!.id], nivelNaoCadastrado: 1, por: "Renan (CLC)" });

    // Mudar a configuração não repete a apresentação.
    const edit = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, areas: [area1!.id, area2!.id], unidadeId: h.fx.retiro }, LOGIN.renan);
    expect(edit.status).toBe(200);
    expect(edit.body).toMatchObject({ areas: [area1!.id, area2!.id], unidadeId: h.fx.retiro, unidadeNome: "Retiro Velho", nivelNaoCadastrado: 0 });
    expect(h.driver.getSentMessages("maxima")).toHaveLength(1);

    // Agora o grupo aparece na lista, e não mais entre os que aguardam.
    const visao = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral");
    expect(visao.body.grupos.map((g) => g.wahaGroupId)).toEqual([GRUPO_PEC]);
    expect(visao.body.aguardando.map((g) => g.wahaGroupId)).toEqual([GRUPO_SEM_ADMIN]);
    // A apresentação conta como última mensagem, mas não como chamada ao Max.
    expect(visao.body.grupos[0]!.ultimaMensagemEm).not.toBeNull();
    expect(visao.body.grupos[0]!.chamadas7d).toBe(0);
    const daOrg = await call<{ grupos: GrupoAreaResumo[] }>(h, "GET", orgPath(h.fx.agua, "/whatsapp/grupos"));
    expect(daOrg.body.grupos.map((g) => g.id)).toEqual([r.body.id]);
  });

  it.each([
    ["recusou", Object.assign(new Error("HTTP 422"), { status: 422 })],
    ["não confirmou", new Error("tempo esgotado")],
  ])("quando o canal %s a apresentação, o grupo não consta como apresentado", async (_caso, erro) => {
    const h = await criarHarness();
    h.driver.failNextSend(erro);
    const r = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true }, LOGIN.renan);
    expect(r.status).toBe(200);
    expect((await h.store.findGrupoByWahaGroupId(GRUPO_PEC))?.apresentacaoEnviadaEm).toBeNull();

    h.driver.failNextSend(erro);
    const kit = await h.store.criarKitWhatsapp(h.fx.agua, { itens: [itemPendente("AC · Geral")] });
    await call(h, "GET", "/whatsapp/visao-geral");
    await h.segundoPlano();
    const [item] = (await h.store.getKitWhatsapp(h.fx.agua, kit.id))!.itens;
    expect(item).toMatchObject({ status: "criado", erro: expect.stringContaining("a apresentação do Max") });
    expect((await h.store.findGrupoByWahaGroupId(item!.wahaGroupId!))?.apresentacaoEnviadaEm).toBeNull();
  });

  it("kit fora do horário permitido: a apresentação espera e sai depois, sem virar falha", async () => {
    const h = await criarHarness();
    const minuto = Number(new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false }).slice(0, 2)) * 60;
    const fechado = minuto >= 720 ? { abre: 60, fecha: 120 } : { abre: 1320, fecha: 1380 };
    await h.store.envios.definirConfiguracaoEnvio(h.fx.agua, { modo: "aplicar", horario: fechado }, h.fx.users.marcelo);
    const kit = await h.store.criarKitWhatsapp(h.fx.agua, { itens: [itemPendente("AC · Geral")] });
    await call(h, "GET", "/whatsapp/visao-geral");
    await h.segundoPlano();
    const [item] = (await h.store.getKitWhatsapp(h.fx.agua, kit.id))!.itens;
    expect(item).toMatchObject({ status: "criado", erro: null });
    expect(h.driver.getSentMessages("maxima")).toEqual([]);
    expect((await h.store.findGrupoByWahaGroupId(item!.wahaGroupId!))?.apresentacaoEnviadaEm).toBeNull();
    expect(await h.store.envios.listarEnvios(h.fx.agua)).toMatchObject([{ decisao: "adiar", origem: "aviso:apresentacao" }]);
  });

  it("configurar sem apresentação; validações de grupo, Área e Organização", async () => {
    const h = await criarHarness();
    const [area1] = await areasDe(h, h.fx.agua);
    const quieto = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    expect(quieto.status).toBe(200);
    expect(quieto.body).toMatchObject({ todasAreas: true, areas: [], areasNomes: [] });
    expect(h.driver.getSentMessages("maxima")).toHaveLength(0);

    const invalido = await configurar(h, "nao-e-grupo", { organizationId: h.fx.agua, todasAreas: true });
    expect(invalido.status).toBe(400);
    const foraDaEquipe = await configurar(h, GRUPO_SEM_ADMIN, { organizationId: h.fx.agua, areas: ["dir-que-nao-existe"] });
    expect(foraDaEquipe.status).toBe(400);
    expect(foraDaEquipe.body.mensagem).toContain("dir-que-nao-existe");
    const semArea = await configurar(h, GRUPO_SEM_ADMIN, { organizationId: h.fx.agua, areas: [] });
    expect(semArea.status).toBe(400);

    // Grupo já configurado em outra Organização.
    const outra = await configurar(h, GRUPO_PEC, { organizationId: h.fx.luzia, areas: [area1!.id] });
    expect(outra.status).toBe(409);
    expect(outra.body.mensagem).toContain("Fazenda Água Chapada");
  });

  it("participantes: cadastrado, Equipe Máxima (com e sem acesso), Organograma, sem cadastro e o próprio número", async () => {
    const h = await criarHarness();
    const r = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    const d = await call<GrupoAreaDetalhe>(h, "GET", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`));
    expect(d.status).toBe(200);
    const por = (telefone: string) => d.body.participantes.find((p) => p.telefone === telefone)!;
    expect(por(BOT)).toMatchObject({ situacao: "numero_maxima", papel: "superadmin" });
    expect(por(TEL.vitor)).toMatchObject({ situacao: "cadastrado", usuarioId: h.fx.users.vitor, usuarioNome: "Vitor (Produtor)", observacao: null });
    expect(por(TEL.renan)).toMatchObject({ situacao: "equipe_maxima", usuarioId: h.fx.users.renan, observacao: null });
    expect(por(TEL.marcelo)).toMatchObject({ situacao: "equipe_maxima", observacao: null }); // Nível 4 da Máxima
    expect(por(TEL.paula).situacao).toBe("equipe_maxima");
    expect(por(TEL.paula).observacao).toContain("Sem esta Organização na Carteira");
    expect(por(TEL.joana)).toMatchObject({ situacao: "organograma_sem_cadastro", organogramaNome: "Joana Capataz" });
    expect(por(TEL.estranho)).toMatchObject({ situacao: "nao_cadastrado", usuarioId: null, nome: "Fulano" });
    expect(d.body.participantesAtualizadosEm).not.toBeNull();
    expect(d.body.grupo).toMatchObject({ participantes: 6, naoCadastrados: 2 });

    // Sincronizar relê o WhatsApp.
    h.driver.setGroupMetadata("maxima", {
      id: GRUPO_PEC,
      subject: "Água Chapada · Pecuária",
      size: 2,
      participants: [membro(BOT, null, "superadmin"), membro(TEL.vitor)],
    });
    const s = await call<GrupoAreaDetalhe>(h, "POST", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}/sincronizar`));
    expect(s.status).toBe(200);
    expect(s.body.participantes.map((p) => p.telefone).sort()).toEqual([TEL.vitor, BOT].sort());
    expect(s.body.grupo).toMatchObject({ participantes: 1, naoCadastrados: 0 });
  });

  it("desconectar pelo Admin mantém o telefone: o card mostra o número a reconectar e o número segue reconhecido nos grupos", async () => {
    const h = await criarHarness();
    const r = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    const sair = await call(h, "POST", orgPath(h.fx.maxima, "/sessoes-waha/maxima/desconectar"));
    expect(sair.status).toBe(200);
    const visao = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral");
    expect(visao.body.numero).toMatchObject({ sessionName: "maxima", conectado: false, phoneNumber: BOT });
    const d = await call<GrupoAreaDetalhe>(h, "GET", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`));
    expect(d.body.participantes.find((p) => p.telefone === BOT)?.situacao).toBe("numero_maxima");
    expect(d.body.grupo).toMatchObject({ participantes: 6, naoCadastrados: 2 });
  });

  it("pausar, retomar e tirar a configuração (o grupo volta a aguardar)", async () => {
    const h = await criarHarness();
    const r = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    const pausa = await call<GrupoAreaResumo>(h, "PATCH", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`), { ativo: false }, LOGIN.renan);
    expect(pausa.status).toBe(200);
    expect(pausa.body.ativo).toBe(false);
    expect(await h.store.listAuditLogs(h.fx.agua, { eventType: "whatsapp.grupo_pausado" })).toHaveLength(1);
    const volta = await call<GrupoAreaResumo>(h, "PATCH", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`), { ativo: true, nome: "Pecuária AC" });
    expect(volta.body).toMatchObject({ ativo: true, nome: "Pecuária AC" });
    const vazio = await call(h, "PATCH", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`), {});
    expect(vazio.status).toBe(400);

    const fora = await call(h, "DELETE", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`), undefined, LOGIN.paula);
    expect(fora.status).toBe(403);
    // Tirar a configuração exige Nível 4: o CLC com Carteira Nível 2 não tira.
    const clc = await call(h, "DELETE", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`), undefined, LOGIN.renan);
    expect(clc.status).toBe(403);
    expect(await h.store.findGrupoByWahaGroupId(GRUPO_PEC)).not.toBeNull();
    const del = await call<{ ok: boolean }>(h, "DELETE", orgPath(h.fx.agua, `/whatsapp/grupos/${r.body.id}`), undefined, LOGIN.marcelo);
    expect(del.body).toEqual({ ok: true });
    expect(await h.store.findGrupoByWahaGroupId(GRUPO_PEC)).toBeNull();
    expect(await h.store.listAuditLogs(h.fx.agua, { eventType: "whatsapp.grupo_configuracao_removida" })).toHaveLength(1);
    const visao = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral");
    expect(visao.body.aguardando.map((g) => g.wahaGroupId)).toContain(GRUPO_PEC);
  });
});

// ===========================================================================
describe("Admin do WhatsApp — membros, convite e saída dos grupos", () => {
  it("adiciona, remove e devolve o convite para quem a privacidade barrou; sem ser administrador, recusa", async () => {
    const h = await criarHarness();
    h.driver.setPrivacyBlocked([TEL.bloqueado]);
    const pec = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    const r = await call<AtualizarMembrosResultado>(
      h,
      "POST",
      orgPath(h.fx.agua, `/whatsapp/grupos/${pec.body.id}/membros`),
      { adicionar: [`+${TEL.novo}`, TEL.bloqueado], remover: [TEL.estranho] },
      LOGIN.renan,
    );
    expect(r.status).toBe(200);
    expect(r.body.adicionados).toEqual([TEL.novo]);
    expect(r.body.naoAdicionados).toEqual([TEL.bloqueado]);
    expect(r.body.removidos).toEqual([TEL.estranho]);
    expect(r.body.conviteUrl).toMatch(/^https:\/\/chat\.whatsapp\.com\//);
    const d = await call<GrupoAreaDetalhe>(h, "GET", orgPath(h.fx.agua, `/whatsapp/grupos/${pec.body.id}`));
    const telefones = d.body.participantes.map((p) => p.telefone);
    expect(telefones).toContain(TEL.novo);
    expect(telefones).not.toContain(TEL.estranho);
    expect(await h.store.listAuditLogs(h.fx.agua, { eventType: "whatsapp.grupo_membros" })).toHaveLength(1);

    const convite = await call<{ conviteUrl: string }>(h, "GET", orgPath(h.fx.agua, `/whatsapp/grupos/${pec.body.id}/convite`), undefined, LOGIN.renan);
    expect(convite.status).toBe(200);
    expect(convite.body.conviteUrl).toMatch(/^https:\/\/chat\.whatsapp\.com\//);

    const semAdmin = await configurar(h, GRUPO_SEM_ADMIN, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    expect(semAdmin.body.numeroEAdmin).toBe(false);
    const recusa = await call<{ error: string }>(h, "POST", orgPath(h.fx.agua, `/whatsapp/grupos/${semAdmin.body.id}/membros`), { adicionar: [TEL.novo] });
    expect(recusa.status).toBe(409);
    expect((await call(h, "GET", orgPath(h.fx.agua, `/whatsapp/grupos/${semAdmin.body.id}/convite`))).status).toBe(409);
  });

  it("falha do provedor vira 502 com a mensagem", async () => {
    const h = await criarHarness();
    const pec = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    h.driver.failNextGroupOperation(new Error("Evolution respondeu 500"));
    const r = await call<{ error: string; mensagem: string }>(h, "POST", orgPath(h.fx.agua, `/whatsapp/grupos/${pec.body.id}/membros`), {
      adicionar: [TEL.novo],
    });
    expect(r.status).toBe(502);
    expect(r.body.error).toBe("GATEWAY_WHATSAPP_ERRO");
    expect(r.body.mensagem).toContain("Não foi possível adicionar as pessoas");
    expect(r.body.mensagem).toContain("Evolution respondeu 500");

    // Grupo registrado que o número não enxerga mais: a leitura dos participantes falha.
    const sumido = await h.store.registrarGrupoWhatsapp(h.fx.agua, {
      wahaGroupId: "120363000000000099@g.us",
      nome: "Sumido",
      sessionId: "maxima",
      todasAreas: true,
    });
    const s = await call<{ error: string }>(h, "POST", orgPath(h.fx.agua, `/whatsapp/grupos/${sumido.id}/sincronizar`));
    expect(s.status).toBe(502);
    expect(s.body.error).toBe("GATEWAY_WHATSAPP_ERRO");
  });

  it("o número do grupo precisa atender a Organização: ações pelo WhatsApp são recusadas e o cadastro continua editável", async () => {
    const h = await criarHarness();
    const pec = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    await h.store.registrarSessaoWaha(h.fx.luzia, { sessionName: "numero-vizinho", riskProfile: "farm" });
    await h.store.updateGrupoWhatsapp(h.fx.agua, pec.body.id, { sessionId: "numero-vizinho" });
    const [antes, leitura] = [h.driver.getGroupOperations().length, vi.spyOn(h.driver, "getGroupParticipants")];
    const caminho = orgPath(h.fx.agua, `/whatsapp/grupos/${pec.body.id}`);
    for (const [metodo, rota, corpo] of [
      ["POST", "/sincronizar", undefined],
      ["GET", "/convite", undefined],
      ["POST", "/membros", { adicionar: [TEL.novo] }],
    ] as const) {
      const r = await call<{ mensagem: string }>(h, metodo, `${caminho}${rota}`, corpo);
      expect(r.status, rota).toBe(409);
      expect(r.body.mensagem, rota).toContain("não atende esta Organização");
      expect(JSON.stringify(r.body), rota).not.toMatch(/numero-vizinho|Santa Luzia/);
    }
    const saida = await call<RemoverDosGruposResultado>(h, "POST", orgPath(h.fx.agua, `/usuarios/${h.fx.users.vitor}/remover-dos-grupos`), {
      grupos: [{ organizationId: h.fx.agua, grupoId: pec.body.id }],
    });
    expect(saida.body).toMatchObject({ removidos: [], falhas: [{ grupoId: pec.body.id, erro: expect.stringContaining("não atende esta Organização") }] });
    expect(h.driver.getGroupOperations()).toHaveLength(antes);
    expect(leitura).not.toHaveBeenCalled();

    // Reconfigurar salva, e a resposta diz que falta corrigir o número.
    const salvo = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, nome: "Pecuária", apresentar: true });
    expect(salvo).toMatchObject({ status: 200, body: { nome: "Pecuária", aviso: expect.stringContaining("não atende esta Organização") } });
    expect(pec.body).not.toHaveProperty("aviso");
    expect(leitura).not.toHaveBeenCalled();
    expect(h.driver.getSentMessages()).toEqual([]);

    expect((await call(h, "GET", caminho)).status).toBe(200);
    expect((await call(h, "PATCH", caminho, { ativo: false })).status).toBe(200);
    expect((await call(h, "DELETE", caminho)).status).toBe(200);
  });

  it("pessoa desativada: lista os grupos dela e remove onde o número é administrador", async () => {
    const h = await criarHarness();
    const pec = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    const antigo = await configurar(h, GRUPO_SEM_ADMIN, { organizationId: h.fx.agua, todasAreas: true, apresentar: false });
    const lista = await call<{ grupos: GrupoDaPessoa[] }>(h, "GET", orgPath(h.fx.agua, `/usuarios/${h.fx.users.vitor}/grupos-whatsapp`));
    expect(lista.status).toBe(200);
    expect(lista.body.grupos).toEqual([
      expect.objectContaining({ grupoId: antigo.body.id, nome: "Água Chapada · Antigo", podeRemover: false }),
      expect.objectContaining({ grupoId: pec.body.id, nome: "Água Chapada · Pecuária", podeRemover: true, organizationNome: "Fazenda Água Chapada" }),
    ]);

    const alvos = { grupos: [{ organizationId: h.fx.agua, grupoId: pec.body.id }, { organizationId: h.fx.agua, grupoId: antigo.body.id }] };
    const semCarteira = await call(h, "POST", orgPath(h.fx.agua, `/usuarios/${h.fx.users.vitor}/remover-dos-grupos`), alvos, LOGIN.paula);
    expect(semCarteira.status).toBe(403);
    // Remover pessoa dos grupos exige Nível 4: o CLC com Carteira Nível 2 não remove.
    const clc = await call(h, "POST", orgPath(h.fx.agua, `/usuarios/${h.fx.users.vitor}/remover-dos-grupos`), alvos, LOGIN.renan);
    expect(clc.status).toBe(403);
    expect(h.driver.getGroupOperations().filter((o) => o.op === "participants")).toHaveLength(0);
    const r = await call<RemoverDosGruposResultado>(h, "POST", orgPath(h.fx.agua, `/usuarios/${h.fx.users.vitor}/remover-dos-grupos`), alvos, LOGIN.marcelo);
    expect(r.status).toBe(200);
    expect(r.body.removidos).toEqual([{ grupoId: pec.body.id, nome: "Água Chapada · Pecuária" }]);
    expect(r.body.falhas).toHaveLength(1);
    expect(r.body.falhas[0]).toMatchObject({ grupoId: antigo.body.id });
    expect(r.body.falhas[0]!.erro).toContain("não é administrador");
    const depois = await call<{ grupos: GrupoDaPessoa[] }>(h, "GET", orgPath(h.fx.agua, `/usuarios/${h.fx.users.vitor}/grupos-whatsapp`));
    expect(depois.body.grupos.map((g) => g.grupoId)).toEqual([antigo.body.id]);
    expect(await h.store.listAuditLogs(h.fx.agua, { eventType: "whatsapp.pessoa_removida_do_grupo" })).toHaveLength(1);
  });
});

// ===========================================================================
describe("Admin do WhatsApp — kit sugerido", () => {
  it("sugestão: Geral + um grupo por Área, com a Unidade no nome e os membros já marcados", async () => {
    const h = await criarHarness();
    const areas = await areasDe(h, h.fx.agua);
    const r = await call<SugestaoKit>(h, "GET", orgPath(h.fx.agua, "/whatsapp/kit/sugestao"), undefined, LOGIN.renan);
    expect(r.status).toBe(200);
    expect(r.body.numeroConectado).toBe(true);
    expect(r.body.grupos[0]).toMatchObject({ nome: "Fazenda Água Chapada · Geral", todasAreas: true, areas: [], jaExiste: false });
    expect(r.body.grupos.slice(1)).toEqual(
      areas.map((a) => ({ nome: `Fazenda Água Chapada · ${a.nome}`, areas: [a.id], todasAreas: false, rotulo: a.nome, jaExiste: false })),
    );
    expect(r.body.membros).toEqual([
      { telefone: TEL.vitor, nome: "Vitor (Produtor)", origem: "cadastrado", marcado: true },
      { telefone: TEL.renan, nome: "Renan (CLC)", origem: "clc", marcado: true },
    ]);

    // O Nível 4 sem Carteira entra como Equipe Máxima; a Unidade entra no nome.
    const n4 = await call<SugestaoKit>(h, "GET", orgPath(h.fx.agua, `/whatsapp/kit/sugestao?unidadeId=${h.fx.retiro}`), undefined, LOGIN.marcelo);
    expect(n4.body.unidadeNome).toBe("Retiro Velho");
    expect(n4.body.grupos[0]!.nome).toBe("Fazenda Água Chapada · Retiro Velho · Geral");
    expect(n4.body.membros.map((m) => m.origem)).toEqual(["cadastrado", "clc", "equipe_maxima"]);

    // Área que já tem grupo aparece como existente.
    await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, areas: [areas[0]!.id], apresentar: false });
    const depois = await call<SugestaoKit>(h, "GET", orgPath(h.fx.agua, "/whatsapp/kit/sugestao"));
    expect(depois.body.grupos.find((g) => g.areas[0] === areas[0]!.id)?.jaExiste).toBe(true);
    expect(depois.body.grupos[0]!.jaExiste).toBe(false);
  });

  it("criar o kit: grupos criados pelo número em segundo plano, com foto, administradores, convite e apresentação", async () => {
    const h = await criarHarness();
    h.driver.setPrivacyBlocked([TEL.bloqueado]);
    const [area1] = await areasDe(h, h.fx.agua);
    const r = await call<KitWhatsapp>(
      h,
      "POST",
      orgPath(h.fx.agua, "/whatsapp/kits"),
      {
        nivelNaoCadastrado: 1,
        administradores: [TEL.renan],
        grupos: [
          { nome: "Fazenda Água Chapada · Geral", todasAreas: true, membros: [TEL.vitor, TEL.renan, TEL.bloqueado] },
          { nome: "Fazenda Água Chapada · Pecuária", areas: [area1!.id], membros: [TEL.vitor, TEL.renan] },
        ],
      },
      LOGIN.renan,
    );
    expect(r.status).toBe(201);
    expect(r.body.status).toBe("em_andamento");
    expect(r.body.itens.map((i) => i.status)).toEqual(["pendente", "pendente"]);
    expect(h.pendentes()).toBe(1);
    await h.segundoPlano();

    const kit = await call<KitWhatsapp>(h, "GET", orgPath(h.fx.agua, `/whatsapp/kits/${r.body.id}`));
    expect(kit.status).toBe(200);
    expect(kit.body.status).toBe("concluido");
    const [geral, pec] = kit.body.itens as [KitItem, KitItem];
    expect(geral).toMatchObject({ status: "criado", naoAdicionados: [TEL.bloqueado], erro: null });
    expect(geral.conviteUrl).toMatch(/^https:\/\/chat\.whatsapp\.com\//);
    expect(geral.wahaGroupId).toMatch(/@g\.us$/);
    expect(pec).toMatchObject({ status: "criado", naoAdicionados: [], conviteUrl: null, erro: null });

    const ops = h.driver.getGroupOperations();
    expect(ops.filter((o) => o.op === "create")).toHaveLength(2);
    expect(ops.filter((o) => o.op === "setting" && o.detail === "locked")).toHaveLength(2);
    expect(ops.filter((o) => o.op === "picture")).toHaveLength(2);
    const promocoes = ops.filter((o) => o.op === "participants" && (o.detail as { action: string }).action === "promote");
    expect(promocoes.map((o) => (o.detail as { participants: string[] }).participants)).toEqual([[jid(TEL.renan)], [jid(TEL.renan)]]);
    expect(h.driver.getSentMessages("maxima").map((m) => m.chatId)).toEqual([geral.wahaGroupId, pec.wahaGroupId]);

    // Em segundo plano não há operador: a apresentação sai como aviso do sistema.
    const envios = await h.store.envios.listarEnvios(h.fx.agua);
    expect(envios.map((e) => [e.classe, e.origem, e.entrega])).toEqual(Array(2).fill(["aviso_sistema", "aviso:apresentacao", "aceita"]));

    const grupos = await call<{ grupos: GrupoAreaResumo[] }>(h, "GET", orgPath(h.fx.agua, "/whatsapp/grupos"));
    expect(grupos.body.grupos.map((g) => g.nome)).toEqual(["Fazenda Água Chapada · Geral", "Fazenda Água Chapada · Pecuária"]);
    for (const g of grupos.body.grupos) {
      expect(g).toMatchObject({ configurado: true, numeroEAdmin: true, nivelNaoCadastrado: 1, configuradoPor: "Renan (CLC)" });
    }
    const detalhe = await call<GrupoAreaDetalhe>(h, "GET", orgPath(h.fx.agua, `/whatsapp/grupos/${geral.grupoId}`));
    expect(detalhe.body.participantes.find((p) => p.telefone === TEL.renan)?.papel).toBe("admin");
    expect(await h.store.listAuditLogs(h.fx.agua, { eventType: "whatsapp.kit_concluido" })).toHaveLength(1);
  });

  it("kit: falha numa criação segue com os outros grupos; um kit por vez; validações", async () => {
    const h = await criarHarness();
    const [area1] = await areasDe(h, h.fx.agua);
    const pedido = {
      grupos: [
        { nome: "AC · Geral", todasAreas: true, membros: [TEL.vitor] },
        { nome: "AC · Área", areas: [area1!.id], membros: [TEL.vitor] },
      ],
    };
    const duplicado = await call(h, "POST", orgPath(h.fx.agua, "/whatsapp/kits"), {
      grupos: [pedido.grupos[0], { ...pedido.grupos[1], nome: "ac · geral" }],
    });
    expect(duplicado.status).toBe(400);
    const semMembros = await call(h, "POST", orgPath(h.fx.agua, "/whatsapp/kits"), { grupos: [{ nome: "AC · Geral", todasAreas: true }] });
    expect(semMembros.status).toBe(400);
    const outraOrg = await call(h, "POST", orgPath(h.fx.luzia, "/whatsapp/kits"), pedido, LOGIN.renan);
    expect(outraOrg.status).toBe(403);
    const daMaxima = await call(h, "GET", orgPath(h.fx.maxima, "/whatsapp/kit/sugestao"), undefined, LOGIN.renan);
    expect(daMaxima.status).toBe(403);

    h.driver.failNextGroupOperation(new Error("rate-overlimit"));
    const r = await call<KitWhatsapp>(h, "POST", orgPath(h.fx.agua, "/whatsapp/kits"), pedido);
    expect(r.status).toBe(201);
    await h.segundoPlano();
    const kit = await call<KitWhatsapp>(h, "GET", orgPath(h.fx.agua, `/whatsapp/kits/${r.body.id}`));
    expect(kit.body.status).toBe("concluido_com_falhas");
    expect(kit.body.itens[0]).toMatchObject({ status: "falhou", wahaGroupId: null });
    expect(kit.body.itens[0]!.erro).toContain("rate-overlimit");
    expect(kit.body.itens[1]!.status).toBe("criado");

    // Com um kit em andamento, outro espera.
    await h.store.criarKitWhatsapp(h.fx.agua, { itens: [itemPendente("AC · Outro")] });
    const segundo = await call<{ error: string }>(h, "POST", orgPath(h.fx.agua, "/whatsapp/kits"), pedido);
    expect(segundo.status).toBe(409);
  });

  it("kit parado volta a andar pela visão geral; criação interrompida não cria o grupo de novo", async () => {
    const h = await criarHarness();
    const parado = await h.store.criarKitWhatsapp(h.fx.agua, { solicitadoPor: "Renan (CLC)", itens: [itemPendente("AC · Geral")] });
    const visao = await call<GruposWhatsappVisaoGeral>(h, "GET", "/whatsapp/visao-geral");
    expect(visao.body.kitsEmAndamento.map((k) => k.id)).toEqual([parado.id]);
    expect(h.pendentes()).toBe(1);
    await h.segundoPlano();
    expect((await h.store.getKitWhatsapp(h.fx.agua, parado.id))?.status).toBe("concluido");

    const interrompido = await h.store.criarKitWhatsapp(h.fx.luzia, { itens: [{ ...itemPendente("SL · Geral"), status: "criando" }] });
    const criadosAntes = h.driver.getGroupOperations().filter((o) => o.op === "create").length;
    const poll = await call<KitWhatsapp>(h, "GET", orgPath(h.fx.luzia, `/whatsapp/kits/${interrompido.id}`));
    expect(poll.status).toBe(200);
    await h.segundoPlano();
    const kit = await h.store.getKitWhatsapp(h.fx.luzia, interrompido.id);
    expect(kit?.status).toBe("falhou");
    expect(kit?.itens[0]?.erro).toContain("interrompida");
    expect(h.driver.getGroupOperations().filter((o) => o.op === "create")).toHaveLength(criadosAntes);
  });

  it.each([
    ["público", LOGO, [LOGO]],
    ["da própria máquina", "https://127.0.0.1/logo.png", []],
    ["da rede interna", "https://10.0.0.5/logo.png", []],
    ["de metadados", "https://169.254.169.254/logo.png", []],
    ["sem https", "http://cdn.maxima.test/logo.png", []],
  ])("kit: foto do grupo em endereço %s", async (_caso, logoUrl, fotos) => {
    const h = await criarHarness({ logoUrl });
    const trocarFoto = vi.spyOn(h.driver, "updateGroupPicture");
    const kit = await h.store.criarKitWhatsapp(h.fx.agua, { itens: [itemPendente("AC · Geral")] });
    await call(h, "GET", "/whatsapp/visao-geral");
    await h.segundoPlano();
    // O grupo sai do mesmo jeito; sem endereço público, só fica sem foto.
    expect((await h.store.getKitWhatsapp(h.fx.agua, kit.id))?.itens).toMatchObject([{ status: "criado", erro: null }]);
    expect(trocarFoto.mock.calls.map((argumentos) => argumentos[2])).toEqual(fotos);
  });

  it("quem não pode criar o kit também não o faz andar", async () => {
    const h = await criarHarness();
    const parado = await h.store.criarKitWhatsapp(h.fx.agua, { solicitadoPor: "Renan (CLC)", itens: [itemPendente("AC · Geral")] });
    const negado = await call<{ error: string }>(h, "GET", orgPath(h.fx.agua, `/whatsapp/kits/${parado.id}`), undefined, LOGIN.paula);
    expect(negado).toMatchObject({ status: 403, body: { error: "NIVEL_INSUFICIENTE" } });
    expect((await call(h, "GET", "/whatsapp/visao-geral", undefined, LOGIN.paula)).status).toBe(200);
    expect(h.pendentes()).toBe(0);
    expect((await call(h, "GET", "/whatsapp/visao-geral", undefined, LOGIN.renan)).status).toBe(200);
    expect(h.pendentes()).toBe(1);
    await h.segundoPlano();
  });

  it("kit exige o número conectado", async () => {
    const h = await criarHarness({ status: "STOPPED" });
    const r = await call<{ error: string; mensagem: string }>(h, "POST", orgPath(h.fx.agua, "/whatsapp/kits"), {
      grupos: [{ nome: "AC · Geral", todasAreas: true, membros: [TEL.vitor] }],
    });
    expect(r.status).toBe(409);
    expect(r.body.mensagem).toContain("Conecte o Número da Máxima");
  });
});

// ===========================================================================
describe("Admin do WhatsApp — permissões", () => {
  it("CLC configura só as Organizações da Carteira; os grupos da Máxima ficam com o Nível 4", async () => {
    const h = await criarHarness();
    const [areaFazenda] = await areasDe(h, h.fx.agua);
    const [areaMaxima] = await areasDe(h, h.fx.maxima);
    const foraDaCarteira = await configurar(h, GRUPO_PEC, { organizationId: h.fx.luzia, areas: [areaFazenda!.id] }, LOGIN.renan);
    expect(foraDaCarteira.status).toBe(403);
    expect(foraDaCarteira.body.error).toBe("NIVEL_INSUFICIENTE");
    const daMaxima = await configurar(h, GRUPO_PEC, { organizationId: h.fx.maxima, areas: [areaMaxima!.id] }, LOGIN.renan);
    expect(daMaxima.status).toBe(403);
    expect(daMaxima.body.mensagem).toContain("Nível 4 da Máxima");
    const semCarteira = await configurar(h, GRUPO_PEC, { organizationId: h.fx.agua, todasAreas: true }, LOGIN.paula);
    expect(semCarteira.status).toBe(403);
    const n4 = await configurar(h, GRUPO_PEC, { organizationId: h.fx.maxima, areas: [areaMaxima!.id], apresentar: false }, LOGIN.marcelo);
    expect(n4.status).toBe(200);
    expect(n4.body.organizationTipo).toBe("interna");

    // Leitura é livre para o operador do Admin.
    expect((await call(h, "GET", orgPath(h.fx.maxima, "/whatsapp/grupos"), undefined, LOGIN.paula)).status).toBe(200);
    expect((await call(h, "GET", orgPath(h.fx.maxima, `/whatsapp/grupos/${n4.body.id}`), undefined, LOGIN.paula)).status).toBe(200);
  });
});

function itemPendente(nome: string): KitItem {
  return {
    nome,
    areas: [],
    todasAreas: true,
    membros: [TEL.vitor],
    status: "pendente",
    wahaGroupId: null,
    grupoId: null,
    conviteUrl: null,
    naoAdicionados: [],
    erro: null,
  };
}
