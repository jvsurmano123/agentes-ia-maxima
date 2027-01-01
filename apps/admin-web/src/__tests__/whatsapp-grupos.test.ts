import { describe, expect, it, vi } from "vitest";
import type { GrupoAreaResumo, KitWhatsapp, PermissoesWhatsapp, SugestaoKit } from "@maxima/shared-types";
import { createApiClient } from "../lib/api";
import {
  FILTRO_GRUPOS_INICIAL,
  MOTIVO_FORA_DA_CARTEIRA,
  MOTIVO_ORG_INTERNA,
  PERMISSOES_VAZIAS,
  estadoInicialKit,
  filtrarGrupos,
  formatarQuando,
  formatarTelefone,
  gruposMarcadosIniciais,
  lerPedidoCadastro,
  lerTelefones,
  linkCadastrar,
  linkConversa,
  linkDetalheGrupo,
  montarConfigGrupo,
  montarPedidoKit,
  motivoSemPermissao,
  normalizarDetalheGrupo,
  normalizarGrupoArea,
  normalizarKit,
  normalizarNumeroMaxima,
  normalizarParticipante,
  normalizarResultadoRemocao,
  normalizarVisaoGeral,
  normalizarTelefoneDigitado,
  numeroDesconectado,
  organizacoesDosGrupos,
  organizacoesPermitidas,
  podeCadastrarParticipante,
  podeGerenciarOrganizacao,
  progressoKit,
  rotuloParticipantes,
  rotulosAreas,
  situacaoDoGrupo,
  situacaoNumero,
  validarConfigGrupo,
  validarKit,
  type FormConfigGrupo,
} from "../lib/whatsapp-grupos";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_INTERNA = "33333333-3333-4333-8333-333333333333";
const GRUPO_1 = "44444444-4444-4444-8444-444444444444";
const GRUPO_2 = "55555555-5555-4555-8555-555555555555";
const KIT_ID = "66666666-6666-4666-8666-666666666666";
const USUARIO_ID = "77777777-7777-4777-8777-777777777777";
const UNIDADE_ID = "88888888-8888-4888-8888-888888888888";
const WAHA_GROUP = "120363041234567890@g.us";

function grupo(parcial: Partial<GrupoAreaResumo> = {}): GrupoAreaResumo {
  return {
    id: GRUPO_1,
    organizationId: ORG_A,
    organizationNome: "Fazenda Boa Esperança",
    organizationTipo: "cliente",
    unidadeId: null,
    unidadeNome: null,
    wahaGroupId: WAHA_GROUP,
    nome: "Pecuária · Boa Esperança",
    sessionId: "maxima",
    ativo: true,
    areas: ["fazenda-diretor-pecuaria"],
    areasNomes: ["Pecuária"],
    todasAreas: false,
    nivelNaoCadastrado: 0,
    numeroEAdmin: true,
    configurado: true,
    configuradoPor: "ana@maxima.agr.br",
    configuradoEm: "2026-12-18T12:00:00.000Z",
    participantes: 12,
    naoCadastrados: 3,
    ultimaMensagemEm: "2026-12-19T13:00:00.000Z",
    chamadas7d: 4,
    ...parcial,
  };
}

function kit(parcial: Partial<KitWhatsapp> = {}): KitWhatsapp {
  const item = {
    nome: "Geral · Boa Esperança",
    areas: [],
    todasAreas: true,
    membros: ["5565999990001"],
    status: "pendente" as const,
    wahaGroupId: null,
    grupoId: null,
    conviteUrl: null,
    naoAdicionados: [],
    erro: null,
  };
  return {
    id: KIT_ID,
    organizationId: ORG_A,
    unidadeId: null,
    nivelNaoCadastrado: 0,
    administradores: [],
    status: "em_andamento",
    solicitadoPor: "ana@maxima.agr.br",
    itens: [
      { ...item, status: "criado", wahaGroupId: WAHA_GROUP, grupoId: GRUPO_1 },
      { ...item, nome: "Pecuária", todasAreas: false, areas: ["fazenda-diretor-pecuaria"], status: "falhou", erro: "Limite do WhatsApp" },
      { ...item, nome: "Financeiro", todasAreas: false, areas: ["fazenda-diretor-financeiro"], status: "criando" },
      { ...item, nome: "RH", todasAreas: false, areas: ["fazenda-diretor-rh"] },
    ],
    proximoEm: null,
    criadoEm: "2026-12-19T12:00:00.000Z",
    atualizadoEm: "2026-12-19T12:01:00.000Z",
    ...parcial,
  };
}

// ---------------------------------------------------------------------------
// Normalizadores
// ---------------------------------------------------------------------------
describe("WhatsApp · normalizadores tolerantes", () => {
  it("Número da Máxima: padrões de sessão e perfil, conectado deduzido do status", () => {
    expect(normalizarNumeroMaxima("x")).toBeNull();
    const numero = normalizarNumeroMaxima({ configurado: true, status: "WORKING", phoneNumber: "5565999990000" });
    expect(numero).toMatchObject({
      configurado: true,
      sessionName: "maxima",
      perfilNome: "Max · Máxima",
      status: "WORKING",
      conectado: true,
      driver: null,
      organizationId: null,
    });
    expect(normalizarNumeroMaxima({ status: "QUALQUER" })).toMatchObject({ status: "UNKNOWN", conectado: false, configurado: false });
    expect(normalizarNumeroMaxima({ status: "WORKING", conectado: false })?.conectado).toBe(false);
  });

  it("Grupo de Área: exige id, Organização e grupo do WhatsApp; preenche nomes das Áreas e o nível", () => {
    expect(normalizarGrupoArea({ id: GRUPO_1, organizationId: ORG_A })).toBeNull();
    expect(normalizarGrupoArea({ id: GRUPO_1, organizationId: ORG_A, wahaGroupId: WAHA_GROUP, aviso: "Falta o número." })).toMatchObject({ aviso: "Falta o número." });
    const lido = normalizarGrupoArea({
      id: GRUPO_1,
      organizationId: ORG_A,
      wahaGroupId: WAHA_GROUP,
      areas: ["fazenda-diretor-pecuaria", "fazenda-diretor-financeiro"],
      areasNomes: ["Pecuária"],
      nivelNaoCadastrado: 7,
      organizationTipo: "outro",
      participantes: -3,
    });
    expect(lido).toMatchObject({
      nome: WAHA_GROUP,
      sessionId: "maxima",
      ativo: true,
      areasNomes: ["Pecuária", "fazenda-diretor-financeiro"],
      nivelNaoCadastrado: 2,
      organizationTipo: "cliente",
      configurado: true,
      participantes: 0,
      numeroEAdmin: false,
    });
    expect(normalizarGrupoArea({ id: GRUPO_1, organizationId: ORG_A, wahaGroupId: WAHA_GROUP })?.configurado).toBe(false);
    expect(normalizarGrupoArea({ id: GRUPO_1, organizationId: ORG_A, wahaGroupId: WAHA_GROUP, todasAreas: true })?.configurado).toBe(true);
  });

  it("visão geral: exige o número; descarta itens inválidos e usa permissões vazias por padrão", () => {
    expect(normalizarVisaoGeral({ grupos: [] })).toBeNull();
    const visao = normalizarVisaoGeral({
      numero: { configurado: true, status: "STOPPED", conectado: false },
      grupos: [grupo(), { id: "sem-org" }],
      aguardando: [{ wahaGroupId: "999@g.us", subject: "Grupo novo", participantes: 5 }, { nome: "sem id" }],
      kitsEmAndamento: [kit(), { id: "sem-org" }],
      erroAoVivo: "",
    });
    expect(visao?.grupos).toHaveLength(1);
    expect(visao?.aguardando).toEqual([{ wahaGroupId: "999@g.us", nome: "Grupo novo", participantes: 5 }]);
    expect(visao?.kitsEmAndamento).toHaveLength(1);
    expect(visao?.erroAoVivo).toBeNull();
    expect(visao?.permissoes).toEqual(PERMISSOES_VAZIAS);
  });

  it("participante: guarda a observação do servidor e usa padrões seguros", () => {
    const participante = normalizarParticipante({
      participante: "5565999990001@s.whatsapp.net",
      telefone: "5565999990001",
      situacao: "equipe_maxima",
      papel: "admin",
      observacao: "Sem esta Organização na Carteira: o Max a atende como quem não tem cadastro.",
    });
    expect(participante).toMatchObject({ situacao: "equipe_maxima", papel: "admin", nome: null });
    expect(participante?.observacao).toContain("Sem esta Organização na Carteira");
    expect(normalizarParticipante({ telefone: "5565999990002", situacao: "?", papel: "?" })).toMatchObject({
      participante: "5565999990002",
      situacao: "nao_cadastrado",
      papel: "membro",
      observacao: null,
    });
    expect(normalizarParticipante({})).toBeNull();
  });

  it("detalhe do grupo: exige o grupo e lista só participantes válidos", () => {
    expect(normalizarDetalheGrupo({ participantes: [] })).toBeNull();
    const detalhe = normalizarDetalheGrupo({ grupo: grupo(), participantes: [{ telefone: "5565999990001" }, 3], conversaId: "" });
    expect(detalhe?.participantes).toHaveLength(1);
    expect(detalhe?.conversaId).toBeNull();
  });

  it("kit: status desconhecido é deduzido dos itens", () => {
    const base = { id: KIT_ID, organizationId: ORG_A };
    expect(normalizarKit({ ...base, itens: [{ nome: "A", status: "criado" }, { nome: "B", status: "criando" }] })?.status).toBe("em_andamento");
    expect(normalizarKit({ ...base, itens: [{ nome: "A", status: "criado" }, { nome: "B", status: "falhou" }] })?.status).toBe(
      "concluido_com_falhas",
    );
    expect(normalizarKit({ ...base, itens: [{ nome: "A", status: "falhou" }] })?.status).toBe("falhou");
    expect(normalizarKit({ ...base, status: "concluido", itens: [] })?.status).toBe("concluido");
    expect(normalizarKit({ id: KIT_ID })).toBeNull();
  });

  it("resultado da remoção: precisa de removidos ou falhas", () => {
    expect(normalizarResultadoRemocao({ ok: true })).toBeNull();
    expect(normalizarResultadoRemocao({ falhas: [{ grupoId: GRUPO_2, nome: "RH" }, { nome: "sem id" }] })).toEqual({
      removidos: [],
      falhas: [{ grupoId: GRUPO_2, nome: "RH", erro: "O WhatsApp não informou o motivo." }],
    });
  });
});

// ---------------------------------------------------------------------------
// Cliente da API (fetch simulado)
// ---------------------------------------------------------------------------
interface Chamada {
  url: string;
  method: string;
  body: unknown;
}

function json(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

function clienteSimulado(responder: (chamada: Chamada) => Response) {
  const chamadas: Chamada[] = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const chamada = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    chamadas.push(chamada);
    return responder(chamada);
  });
  const client = createApiClient({ baseUrl: "/api/studio", fetchImpl: fetchMock as unknown as typeof fetch });
  return { client, chamadas };
}

const BASE = "/api/studio/api/admin";

describe("WhatsApp · cliente da API", () => {
  it("número: visão geral, leitura, perfil e registro", async () => {
    const numero = { configurado: true, organizationId: ORG_INTERNA, sessionName: "maxima", status: "WORKING", conectado: true };
    const { client, chamadas } = clienteSimulado(({ url }) => {
      if (url.endsWith("/whatsapp/visao-geral")) {
        return json({ numero, grupos: [grupo()], aguardando: [], erroAoVivo: null, kitsEmAndamento: [], permissoes: { gerenciarNumero: true, todasOrganizacoes: true, organizacoes: [] } });
      }
      return json(numero, url.endsWith("/registrar") ? 201 : 200);
    });

    const visao = await client.getWhatsappVisaoGeral();
    expect(visao.ok && visao.data.permissoes.gerenciarNumero).toBe(true);
    expect(visao.ok && visao.data.grupos[0]?.id).toBe(GRUPO_1);

    expect((await client.getNumeroMaxima()).ok).toBe(true);
    await client.atualizarPerfilNumero({ nome: "  Max · Máxima ", fotoUrl: "  " });
    await client.registrarNumeroMaxima();

    expect(chamadas.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/whatsapp/visao-geral`,
      `GET ${BASE}/whatsapp/numero`,
      `PUT ${BASE}/whatsapp/numero/perfil`,
      `POST ${BASE}/whatsapp/numero/registrar`,
    ]);
    expect(chamadas[2]?.body).toEqual({ nome: "Max · Máxima" });
  });

  it("grupos: configurar, listar, detalhar, sincronizar, pausar, tirar configuração, membros e convite", async () => {
    const detalhe = { grupo: grupo(), participantes: [], participantesAtualizadosEm: null, conversaId: null };
    const { client, chamadas } = clienteSimulado(({ url, method }) => {
      if (method === "PUT" || method === "PATCH") return json(grupo({ ativo: false }));
      if (method === "DELETE") return json({ ok: true });
      if (url.endsWith("/membros")) {
        return json({ error: "CONFLITO", mensagem: "O Número da Máxima não é administrador deste grupo." }, 409);
      }
      if (url.endsWith("/convite")) return json({ conviteUrl: "https://chat.whatsapp.com/AbC123" });
      if (url.endsWith("/whatsapp/grupos")) return json({ grupos: [grupo(), grupo({ id: GRUPO_2, organizationId: ORG_A })] });
      return json(detalhe);
    });

    const config = await client.configurarGrupoArea(WAHA_GROUP, {
      organizationId: ORG_A,
      unidadeId: null,
      areas: [],
      todasAreas: true,
      nivelNaoCadastrado: 1,
      apresentar: true,
    });
    expect(config.ok).toBe(true);
    const lista = await client.listGruposArea(ORG_A);
    expect(lista.ok && lista.data).toHaveLength(2);
    expect((await client.getGrupoArea(ORG_A, GRUPO_1)).ok).toBe(true);
    expect((await client.sincronizarGrupoArea(ORG_A, GRUPO_1)).ok).toBe(true);
    const pausado = await client.atualizarGrupoArea(ORG_A, GRUPO_1, { ativo: false });
    expect(pausado.ok && pausado.data.ativo).toBe(false);
    const tirado = await client.removerConfiguracaoGrupo(ORG_A, GRUPO_1);
    expect(tirado).toMatchObject({ ok: true, data: null });
    const membros = await client.atualizarMembrosGrupo(ORG_A, GRUPO_1, { adicionar: ["5565999990001"], remover: [] });
    expect(membros.ok).toBe(false);
    if (!membros.ok) {
      expect(membros.error.code).toBe("CONFLITO");
      expect(membros.error.status).toBe(409);
      expect(membros.error.mensagem).toContain("não é administrador");
    }
    const convite = await client.getConviteGrupo(ORG_A, GRUPO_1);
    expect(convite.ok && convite.data).toBe("https://chat.whatsapp.com/AbC123");

    const grupos = `${BASE}/organizacoes/${ORG_A}/whatsapp/grupos`;
    expect(chamadas.map((c) => `${c.method} ${c.url}`)).toEqual([
      `PUT ${BASE}/whatsapp/grupos/${encodeURIComponent(WAHA_GROUP)}`,
      `GET ${grupos}`,
      `GET ${grupos}/${GRUPO_1}`,
      `POST ${grupos}/${GRUPO_1}/sincronizar`,
      `PATCH ${grupos}/${GRUPO_1}`,
      `DELETE ${grupos}/${GRUPO_1}`,
      `POST ${grupos}/${GRUPO_1}/membros`,
      `GET ${grupos}/${GRUPO_1}/convite`,
    ]);
    expect(chamadas[0]?.body).toMatchObject({ organizationId: ORG_A, todasAreas: true, apresentar: true });
    expect(chamadas[4]?.body).toEqual({ ativo: false });
    expect(chamadas[6]?.body).toEqual({ adicionar: ["5565999990001"], remover: [] });
  });

  it("403 de permissão chega à tela com a mensagem do servidor", async () => {
    const { client } = clienteSimulado(() =>
      json({ error: "NIVEL_INSUFICIENTE", mensagem: "Só o Nível 4 da Máxima ou o CLC da Carteira configura este grupo." }, 403),
    );
    const resposta = await client.atualizarGrupoArea(ORG_B, GRUPO_2, { ativo: true });
    expect(resposta.ok).toBe(false);
    if (!resposta.ok) {
      expect(resposta.error).toMatchObject({ status: 403, code: "NIVEL_INSUFICIENTE", offline: false });
      expect(resposta.error.mensagem).toContain("CLC da Carteira");
    }
  });

  it("kit: áreas, sugestão com e sem Unidade, criar e acompanhar", async () => {
    const sugestao: SugestaoKit = {
      organizationId: ORG_A,
      organizacaoNome: "Fazenda Boa Esperança",
      unidadeId: null,
      unidadeNome: null,
      grupos: [{ nome: "Geral", areas: [], todasAreas: true, rotulo: "Geral", jaExiste: false }],
      membros: [],
      numeroConectado: true,
    };
    const { client, chamadas } = clienteSimulado(({ url, method }) => {
      if (url.endsWith("/whatsapp/areas")) return json({ areas: [{ id: "fazenda-diretor-pecuaria", nome: "Pecuária" }] });
      if (url.includes("/kit/sugestao")) return json(sugestao);
      if (method === "POST") return json(kit(), 201);
      return json(kit({ status: "concluido" }));
    });

    const areas = await client.listAreasGrupo(ORG_A);
    expect(areas.ok && areas.data).toEqual([{ id: "fazenda-diretor-pecuaria", nome: "Pecuária" }]);
    await client.getSugestaoKit(ORG_A);
    await client.getSugestaoKit(ORG_A, UNIDADE_ID);
    const criado = await client.criarKitWhatsapp(ORG_A, { nivelNaoCadastrado: 0, grupos: [{ nome: "Geral", todasAreas: true, membros: [] }] });
    expect(criado.ok && criado.data.id).toBe(KIT_ID);
    const andamento = await client.getKitWhatsapp(ORG_A, KIT_ID);
    expect(andamento.ok && andamento.data.status).toBe("concluido");

    const org = `${BASE}/organizacoes/${ORG_A}/whatsapp`;
    expect(chamadas.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${org}/areas`,
      `GET ${org}/kit/sugestao`,
      `GET ${org}/kit/sugestao?unidadeId=${UNIDADE_ID}`,
      `POST ${org}/kits`,
      `GET ${org}/kits/${KIT_ID}`,
    ]);
  });

  it("pessoa desativada: grupos em que está e remoção", async () => {
    const { client, chamadas } = clienteSimulado(({ method }) =>
      method === "GET"
        ? json({
            grupos: [
              { grupoId: GRUPO_1, organizationId: ORG_A, organizationNome: "Boa Esperança", nome: "Pecuária", wahaGroupId: WAHA_GROUP, podeRemover: true },
              { grupoId: GRUPO_2, organizationId: ORG_A, nome: "RH" },
            ],
          })
        : json({ removidos: [{ grupoId: GRUPO_1, nome: "Pecuária" }], falhas: [] }),
    );
    const grupos = await client.listGruposDaPessoa(ORG_A, USUARIO_ID);
    expect(grupos.ok && grupos.data.map((g) => g.podeRemover)).toEqual([true, false]);
    const remocao = await client.removerDosGrupos(ORG_A, USUARIO_ID, { grupos: [{ organizationId: ORG_A, grupoId: GRUPO_1 }] });
    expect(remocao.ok && remocao.data.removidos).toHaveLength(1);
    expect(chamadas.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}/organizacoes/${ORG_A}/usuarios/${USUARIO_ID}/grupos-whatsapp`,
      `POST ${BASE}/organizacoes/${ORG_A}/usuarios/${USUARIO_ID}/remover-dos-grupos`,
    ]);
    expect(chamadas[1]?.body).toEqual({ grupos: [{ organizationId: ORG_A, grupoId: GRUPO_1 }] });
  });
});

// ---------------------------------------------------------------------------
// Tabela, permissões e links
// ---------------------------------------------------------------------------
describe("WhatsApp · tabela de Grupos de Área", () => {
  const grupos = [
    grupo({ id: GRUPO_1, nome: "Pecuária", organizationId: ORG_B, organizationNome: "Fazenda Água Clara" }),
    grupo({ id: GRUPO_2, nome: "Financeiro", ativo: false }),
    grupo({ id: "g3", nome: "Grupo antigo", areas: [], areasNomes: [], configurado: false, unidadeNome: "Sede" }),
  ];
  const aguardando = [{ wahaGroupId: "999@g.us", nome: "Gestão Água Clara", participantes: 6 }];

  it("situação do grupo", () => {
    expect(situacaoDoGrupo({ configurado: true, ativo: true })).toBe("configurado");
    expect(situacaoDoGrupo({ configurado: true, ativo: false })).toBe("pausado");
    expect(situacaoDoGrupo({ configurado: false, ativo: true })).toBe("sem_configuracao");
  });

  it("aguardando primeiro; depois por Organização, Unidade e nome", () => {
    const linhas = filtrarGrupos(grupos, aguardando, FILTRO_GRUPOS_INICIAL);
    expect(linhas.map((linha) => (linha.tipo === "aguardando" ? linha.grupo.wahaGroupId : linha.grupo.id))).toEqual([
      "999@g.us",
      GRUPO_1,
      GRUPO_2,
      "g3",
    ]);
  });

  it("filtro de Organização esconde os aguardando; filtro de situação e busca sem acento", () => {
    expect(filtrarGrupos(grupos, aguardando, { ...FILTRO_GRUPOS_INICIAL, organizationId: ORG_A }).map((l) => l.chave)).toEqual([
      GRUPO_2,
      "g3",
    ]);
    expect(filtrarGrupos(grupos, aguardando, { ...FILTRO_GRUPOS_INICIAL, situacao: "pausado" }).map((l) => l.chave)).toEqual([GRUPO_2]);
    expect(filtrarGrupos(grupos, aguardando, { ...FILTRO_GRUPOS_INICIAL, situacao: "aguardando" }).map((l) => l.tipo)).toEqual([
      "aguardando",
    ]);
    expect(filtrarGrupos(grupos, aguardando, { ...FILTRO_GRUPOS_INICIAL, busca: "agua clara" }).map((l) => l.chave)).toEqual([
      "aguardando:999@g.us",
      GRUPO_1,
    ]);
    expect(filtrarGrupos(grupos, aguardando, { ...FILTRO_GRUPOS_INICIAL, busca: "SEDE" }).map((l) => l.chave)).toEqual(["g3"]);
  });

  it("rótulos de participantes e Áreas", () => {
    expect(rotuloParticipantes(12, 3)).toBe("12 · 3 não cadastrados");
    expect(rotuloParticipantes(5, 1)).toBe("5 · 1 não cadastrado");
    expect(rotuloParticipantes(8, 0)).toBe("8");
    expect(rotulosAreas(grupo({ todasAreas: true }))).toEqual(["Todas"]);
    expect(rotulosAreas(grupo())).toEqual(["Pecuária"]);
    expect(podeCadastrarParticipante("nao_cadastrado")).toBe(true);
    expect(podeCadastrarParticipante("organograma_sem_cadastro")).toBe(true);
    expect(podeCadastrarParticipante("cadastrado")).toBe(false);
    expect(podeCadastrarParticipante("numero_maxima")).toBe(false);
  });

  it("opções de Organização do filtro saem dos grupos, sem repetir e por nome", () => {
    expect(organizacoesDosGrupos(grupos)).toEqual([
      { id: ORG_B, nome: "Fazenda Água Clara" },
      { id: ORG_A, nome: "Fazenda Boa Esperança" },
    ]);
  });

  it("data curta da última mensagem", () => {
    const agora = new Date("2026-12-19T15:00:00.000Z");
    expect(formatarQuando("2026-12-19T13:05:00.000Z", agora)).toBe("hoje, 10:05");
    expect(formatarQuando("2026-12-18T13:05:00.000Z", agora)).toBe("ontem, 10:05");
    expect(formatarQuando("2026-12-01T13:05:00.000Z", agora)).toBe("01/12");
    expect(formatarQuando("2025-11-30T13:05:00.000Z", agora)).toBe("30/11/25");
    expect(formatarQuando(null, agora)).toBe("—");
  });
});

describe("WhatsApp · permissões do operador", () => {
  const nivel4: PermissoesWhatsapp = { gerenciarNumero: true, todasOrganizacoes: true, organizacoes: [] };
  const clc: PermissoesWhatsapp = { gerenciarNumero: false, todasOrganizacoes: false, organizacoes: [ORG_A] };
  const orgs = [
    { id: ORG_A, tipo: "cliente" as const },
    { id: ORG_B, tipo: "cliente" as const },
    { id: ORG_INTERNA, tipo: "interna" as const },
  ];

  it("Nível 4 configura tudo; o CLC só a Carteira e nunca a Organização interna", () => {
    expect(podeGerenciarOrganizacao(nivel4, ORG_INTERNA, "interna")).toBe(true);
    expect(podeGerenciarOrganizacao(clc, ORG_A, "cliente")).toBe(true);
    expect(podeGerenciarOrganizacao(clc, ORG_B, "cliente")).toBe(false);
    expect(podeGerenciarOrganizacao({ ...clc, organizacoes: [ORG_INTERNA] }, ORG_INTERNA, "interna")).toBe(false);
    expect(organizacoesPermitidas(orgs, nivel4).map((org) => org.id)).toEqual([ORG_A, ORG_B, ORG_INTERNA]);
    expect(organizacoesPermitidas(orgs, clc).map((org) => org.id)).toEqual([ORG_A]);
    expect(organizacoesPermitidas(orgs, PERMISSOES_VAZIAS)).toEqual([]);
  });

  it("motivo do botão desabilitado", () => {
    expect(motivoSemPermissao(clc, ORG_A, "cliente")).toBeNull();
    expect(motivoSemPermissao(clc, ORG_B, "cliente")).toBe(MOTIVO_FORA_DA_CARTEIRA);
    expect(motivoSemPermissao(clc, ORG_INTERNA, "interna")).toBe(MOTIVO_ORG_INTERNA);
  });
});

describe("WhatsApp · links entre telas", () => {
  it("detalhe do grupo e Conversas", () => {
    expect(linkDetalheGrupo(GRUPO_1, ORG_A)).toBe(`/whatsapp?grupo=${GRUPO_1}&org=${ORG_A}`);
    expect(linkConversa(ORG_A, GRUPO_2)).toBe(`/conversas?org=${ORG_A}&conversa=${GRUPO_2}`);
  });

  it("Cadastrar participante abre o Novo Usuário preenchido (ida e volta)", () => {
    const link = linkCadastrar({ organizationId: ORG_A, nome: " João da Silva ", telefone: "+55 (65) 99999-0001" });
    expect(link.startsWith("/governanca?tab=usuarios&")).toBe(true);
    const params = new URLSearchParams(link.split("?")[1]);
    expect(lerPedidoCadastro(params)).toEqual({ organizationId: ORG_A, nome: "João da Silva", telefone: "+5565999990001" });
    const semNome = new URLSearchParams(linkCadastrar({ organizationId: ORG_A, nome: null, telefone: null }).split("?")[1]);
    expect(semNome.has("nome")).toBe(false);
    expect(lerPedidoCadastro(semNome)).toEqual({ organizationId: ORG_A, nome: "", telefone: "" });
    expect(lerPedidoCadastro(new URLSearchParams("tab=usuarios"))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Configurar grupo
// ---------------------------------------------------------------------------
describe("WhatsApp · configurar grupo", () => {
  const form: FormConfigGrupo = {
    organizationId: ORG_A,
    unidadeId: "",
    nome: "",
    areas: ["fazenda-diretor-pecuaria"],
    todasAreas: false,
    nivelNaoCadastrado: 1,
    apresentar: true,
  };

  it("valida Organização, Áreas, nome e nível", () => {
    expect(validarConfigGrupo(form)).toBeNull();
    expect(validarConfigGrupo({ ...form, organizationId: "" })).toMatch(/Organização/);
    expect(validarConfigGrupo({ ...form, areas: [] })).toMatch(/Área/);
    expect(validarConfigGrupo({ ...form, areas: [], todasAreas: true })).toBeNull();
    expect(validarConfigGrupo({ ...form, nome: "x" })).toMatch(/2 a 160/);
    expect(validarConfigGrupo({ ...form, nivelNaoCadastrado: 3 })).toMatch(/nível/);
  });

  it("primeira configuração leva a apresentação escolhida; editar nunca reapresenta", () => {
    expect(montarConfigGrupo(form, { primeiraConfiguracao: true })).toEqual({
      organizationId: ORG_A,
      unidadeId: null,
      areas: ["fazenda-diretor-pecuaria"],
      todasAreas: false,
      nivelNaoCadastrado: 1,
      apresentar: true,
    });
    expect(montarConfigGrupo({ ...form, apresentar: false }, { primeiraConfiguracao: true }).apresentar).toBe(false);
    expect(montarConfigGrupo(form, { primeiraConfiguracao: false, nomeAtual: "Pecuária" }).apresentar).toBe(false);
  });

  it("nome só vai quando muda; Todas as áreas zera a lista; Unidade vazia vira null", () => {
    expect("nome" in montarConfigGrupo({ ...form, nome: "Pecuária" }, { primeiraConfiguracao: false, nomeAtual: "Pecuária" })).toBe(false);
    expect(montarConfigGrupo({ ...form, nome: " Pecuária BE " }, { primeiraConfiguracao: false, nomeAtual: "Pecuária" }).nome).toBe(
      "Pecuária BE",
    );
    const todas = montarConfigGrupo({ ...form, todasAreas: true, unidadeId: UNIDADE_ID }, { primeiraConfiguracao: true });
    expect(todas).toMatchObject({ areas: [], todasAreas: true, unidadeId: UNIDADE_ID });
  });
});

// ---------------------------------------------------------------------------
// Kit sugerido
// ---------------------------------------------------------------------------
describe("WhatsApp · kit sugerido", () => {
  const sugestao: SugestaoKit = {
    organizationId: ORG_A,
    organizacaoNome: "Fazenda Boa Esperança",
    unidadeId: null,
    unidadeNome: null,
    grupos: [
      { nome: "Geral · Boa Esperança", areas: [], todasAreas: true, rotulo: "Geral", jaExiste: true },
      { nome: "Pecuária · Boa Esperança", areas: ["fazenda-diretor-pecuaria"], todasAreas: false, rotulo: "Pecuária", jaExiste: false },
    ],
    membros: [
      { telefone: "5565999990001", nome: "Ana (CLC)", origem: "clc", marcado: true },
      { telefone: "5565999990002", nome: "Bruno", origem: "cadastrado", marcado: true },
      { telefone: "5565999990003", nome: "Carla", origem: "clc", marcado: false },
      { telefone: "5565999990002", nome: "Bruno (duplicado)", origem: "equipe_maxima", marcado: true },
    ],
    numeroConectado: true,
  };

  it("grupos que já existem começam desmarcados; o CLC marcado vira administrador", () => {
    const estado = estadoInicialKit(sugestao);
    expect(estado.grupos.map((g) => g.incluir)).toEqual([false, true]);
    expect(estado.membros.map((m) => m.administrador)).toEqual([true, false, false, false]);
    expect(estado.nivelNaoCadastrado).toBe(0);
  });

  it("pedido: só grupos incluídos, membros sem repetição em todos os grupos, administradores marcados", () => {
    const estado = estadoInicialKit(sugestao);
    const pedido = montarPedidoKit(estado);
    expect(pedido).toEqual({
      nivelNaoCadastrado: 0,
      grupos: [
        {
          nome: "Pecuária · Boa Esperança",
          areas: ["fazenda-diretor-pecuaria"],
          todasAreas: false,
          membros: ["5565999990001", "5565999990002"],
        },
      ],
      administradores: ["5565999990001"],
    });
    expect("unidadeId" in pedido).toBe(false);
    expect(montarPedidoKit({ ...estado, unidadeId: UNIDADE_ID }).unidadeId).toBe(UNIDADE_ID);
  });

  it("validação do kit", () => {
    const estado = estadoInicialKit(sugestao);
    expect(validarKit(estado)).toBeNull();
    expect(validarKit({ ...estado, grupos: estado.grupos.map((g) => ({ ...g, incluir: false })) })).toMatch(/ao menos um grupo/);
    expect(validarKit({ ...estado, grupos: estado.grupos.map((g) => ({ ...g, nome: "x" })) })).toMatch(/Pecuária/);
    const muitosAdmins = Array.from({ length: 11 }, (_, i) => ({
      telefone: `55659999900${String(i).padStart(2, "0")}`,
      nome: `Pessoa ${i}`,
      origem: "clc" as const,
      marcado: true,
      administrador: true,
    }));
    expect(validarKit({ ...estado, membros: muitosAdmins })).toMatch(/administradores/);
  });

  it("progresso: “2 de 4” conta criados e falhos; termina quando o kit sai de em andamento", () => {
    expect(progressoKit(kit())).toEqual({ total: 4, criados: 1, falhas: 1, feitos: 2, rotulo: "2 de 4", terminou: false });
    expect(progressoKit(kit({ status: "concluido_com_falhas" })).terminou).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Telefones, número e pessoa desativada
// ---------------------------------------------------------------------------
describe("WhatsApp · telefones", () => {
  it("formata e lê telefones digitados", () => {
    expect(formatarTelefone("5565999990001")).toBe("+55 (65) 99999-0001");
    expect(formatarTelefone("556533330001")).toBe("+55 (65) 3333-0001");
    expect(formatarTelefone("14155550100")).toBe("+14155550100");
    expect(formatarTelefone(null)).toBe("");
    expect(normalizarTelefoneDigitado("(65) 99999-0001")).toBe("5565999990001");
    expect(normalizarTelefoneDigitado("+55 65 99999-0001")).toBe("5565999990001");
    expect(normalizarTelefoneDigitado("9999")).toBeNull();
    expect(lerTelefones("65 99999-0001, 65999990001\n65 3333-0001; abc")).toEqual({
      validos: ["5565999990001", "556533330001"],
      invalidos: ["abc"],
    });
  });
});

describe("WhatsApp · Número da Máxima", () => {
  it("situação e alerta de desconectado", () => {
    expect(situacaoNumero({ configurado: false, conectado: false, status: "UNKNOWN" })).toMatchObject({ rotulo: "Não registrado", alerta: false });
    expect(situacaoNumero({ configurado: true, conectado: true, status: "WORKING" })).toMatchObject({ rotulo: "Conectado", alerta: false });
    expect(situacaoNumero({ configurado: true, conectado: false, status: "SCAN_QR_CODE" })).toMatchObject({ dot: "is-amber", alerta: true });
    expect(situacaoNumero({ configurado: true, conectado: false, status: "STOPPED" })).toMatchObject({ rotulo: "Desconectado", alerta: true });
    expect(numeroDesconectado({ configurado: true, conectado: false })).toBe(true);
    expect(numeroDesconectado({ configurado: false, conectado: false })).toBe(false);
    expect(numeroDesconectado(null)).toBe(false);
  });
});

describe("WhatsApp · pessoa desativada", () => {
  it("só os grupos que o número administra começam marcados", () => {
    const marcados = gruposMarcadosIniciais([
      { grupoId: GRUPO_1, podeRemover: true },
      { grupoId: GRUPO_2, podeRemover: false },
    ]);
    expect([...marcados]).toEqual([GRUPO_1]);
  });
});
