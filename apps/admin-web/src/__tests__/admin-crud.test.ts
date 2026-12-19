import { describe, expect, it, vi } from "vitest";
import { UpdateOrganizacaoRequestSchema, type Organizacao } from "@maxima/shared-types";
import { PREVIEW_AVISO, createApiClient } from "../lib/api";
import {
  MOTIVO_INTERNA_NAO_DESATIVA,
  formParametrosDe,
  jsonEstavel,
  lerNumero,
  montarParametrosMetodologia,
  montarPatchOrganizacao,
  novaOrganizacaoCliente,
  podeApagarOrganizacao,
  podeDesativarOrganizacao,
  resumoRemocaoOrganizacao,
} from "../lib/organizacoes";
import type { FetchLike } from "../lib/types";

const BASE = "http://mastra.local:4111";
const ORG = "org cliente/1";
const ORG_PATH = `${BASE}/api/admin/organizacoes/${encodeURIComponent(ORG)}`;
const AGORA = new Date("2026-12-17T14:00:00.000Z");

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function cliente(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn(async (url: string, init?: RequestInit) => handler(url, init));
  return {
    mock,
    client: createApiClient({ baseUrl: BASE, adminToken: "t", fetchImpl: mock as unknown as FetchLike, now: () => AGORA }),
  };
}

function chamada(mock: ReturnType<typeof cliente>["mock"], indice = 0) {
  const [url, init] = mock.mock.calls[indice] ?? [];
  return {
    url: url as string,
    method: init?.method ?? "GET",
    body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined,
  };
}

const ORG_CLIENTE: Organizacao = {
  id: "org-santa-clara",
  slug: "santa-clara",
  nome: "Grupo Santa Clara",
  tipo: "cliente",
  ativa: true,
  parametrosMetodologia: { margemMinimaPct: 12.5, horarioBriefing: "06:30", fusoHorario: "America/Cuiaba" },
  criadoEm: "2026-01-01T00:00:00.000Z",
};
const ORG_INTERNA: Organizacao = { ...ORG_CLIENTE, id: "org-maxima", slug: "maxima", nome: "Máxima", tipo: "interna" };

const CONFLITO_ORG = {
  error: "CONFLITO",
  mensagem: "A Organização ainda tem histórico de auditoria. Desative-a em vez de apagar.",
};
const INTERNA_PROTEGIDA = {
  error: "ORGANIZACAO_INTERNA_PROTEGIDA",
  mensagem: "A Organização interna não pode ser apagada.",
};

describe("AdminApiClient · Organizações e Unidades (migration 0004)", () => {
  it("atualizarOrganizacao faz PUT com o patch limpo e normaliza a Organização", async () => {
    const { client, mock } = cliente(() =>
      json({ ...ORG_CLIENTE, id: ORG, nome: "Santa Clara Agro", parametrosMetodologia: { metaConsumoPctPv: 2.4 } }),
    );
    const resposta = await client.atualizarOrganizacao(ORG, {
      nome: "  Santa Clara Agro ",
      ativa: undefined,
      parametrosMetodologia: { metaConsumoPctPv: 2.4 },
    });
    expect(chamada(mock)).toEqual({
      url: ORG_PATH,
      method: "PUT",
      body: { nome: "Santa Clara Agro", parametrosMetodologia: { metaConsumoPctPv: 2.4 } },
    });
    expect(resposta.ok).toBe(true);
    if (!resposta.ok) return;
    expect(resposta.data).toMatchObject({ id: ORG, nome: "Santa Clara Agro", parametrosMetodologia: { metaConsumoPctPv: 2.4 } });
  });

  it("o corpo enviado por atualizarOrganizacao passa no schema .strict() do contrato", async () => {
    const { client, mock } = cliente(() => json(ORG_CLIENTE));
    await client.atualizarOrganizacao(ORG, { ativa: false });
    expect(UpdateOrganizacaoRequestSchema.safeParse(chamada(mock).body).success).toBe(true);
  });

  it("atualizarOrganizacao propaga 422 ORGANIZACAO_INTERNA_PROTEGIDA com a mensagem do servidor", async () => {
    const { client } = cliente(() =>
      json({ error: "ORGANIZACAO_INTERNA_PROTEGIDA", mensagem: "A Organização interna não pode ser desativada." }, 422),
    );
    const resposta = await client.atualizarOrganizacao(ORG, { ativa: false });
    expect(resposta.ok).toBe(false);
    if (resposta.ok) return;
    expect(resposta.error).toMatchObject({
      status: 422,
      code: "ORGANIZACAO_INTERNA_PROTEGIDA",
      offline: false,
      mensagem: "A Organização interna não pode ser desativada.",
    });
  });

  it("Organização nova é sempre cliente: o pedido de criação não oferece 'interna'", async () => {
    expect(novaOrganizacaoCliente("Grupo Silva", "grupo-silva")).toEqual({ nome: "Grupo Silva", slug: "grupo-silva", tipo: "cliente" });
    const { client, mock } = cliente(() => json({ ...ORG_CLIENTE, id: "org-silva", slug: "grupo-silva", nome: "Grupo Silva" }, 201));
    await client.createOrganizacao(novaOrganizacaoCliente("Grupo Silva", "grupo-silva"));
    expect(chamada(mock)).toMatchObject({
      url: `${BASE}/api/admin/organizacoes`,
      method: "POST",
      body: { nome: "Grupo Silva", slug: "grupo-silva", tipo: "cliente" },
    });
  });

  it("createOrganizacao propaga 422 ORGANIZACAO_INTERNA_UNICA; sem mensagem, usa o texto padrão", async () => {
    const mensagem = "A Máxima já é a Organização interna da plataforma: toda Organização nova é cliente.";
    const comMensagem = await cliente(() => json({ error: "ORGANIZACAO_INTERNA_UNICA", mensagem }, 422)).client.createOrganizacao({
      nome: "Máxima 2",
      slug: "maxima-2",
      tipo: "interna",
    });
    expect(!comMensagem.ok && comMensagem.error).toMatchObject({ status: 422, code: "ORGANIZACAO_INTERNA_UNICA", mensagem });
    const semMensagem = await cliente(() => json({ error: "ORGANIZACAO_INTERNA_UNICA" }, 422)).client.createOrganizacao({
      nome: "Máxima 2",
      slug: "maxima-2",
      tipo: "interna",
    });
    expect(!semMensagem.ok && semMensagem.error.mensagem).toBe(mensagem);
  });

  it("excluirOrganizacao faz DELETE e normaliza as contagens da cascata", async () => {
    const { client, mock } = cliente(() =>
      json({ ok: true, organizationId: ORG, slug: "santa-clara", removidos: { unidades: 2, papeis: 1, concessoes: "x" } }),
    );
    const resposta = await client.excluirOrganizacao(ORG);
    expect(chamada(mock)).toEqual({ url: ORG_PATH, method: "DELETE", body: undefined });
    expect(resposta.ok).toBe(true);
    if (!resposta.ok) return;
    expect(resposta.data).toEqual({
      organizationId: ORG,
      slug: "santa-clara",
      removidos: {
        unidades: 2,
        papeis: 1,
        concessoes: 0,
        provedoresLlm: 0,
        agendamentos: 0,
        agentesDinamicos: 0,
        skillsDinamicas: 0,
      },
    });
  });

  it("excluirOrganizacao propaga 422 da interna e 409 CONFLITO com a orientação do servidor", async () => {
    const protegida = await cliente(() => json(INTERNA_PROTEGIDA, 422)).client.excluirOrganizacao(ORG);
    expect(!protegida.ok && protegida.error).toMatchObject({
      status: 422,
      code: "ORGANIZACAO_INTERNA_PROTEGIDA",
      mensagem: INTERNA_PROTEGIDA.mensagem,
    });
    const conflito = await cliente(() => json(CONFLITO_ORG, 409)).client.excluirOrganizacao(ORG);
    expect(!conflito.ok && conflito.error).toMatchObject({ status: 409, code: "CONFLITO", mensagem: CONFLITO_ORG.mensagem });
  });

  it("422 ORGANIZACAO_INTERNA_PROTEGIDA sem mensagem usa o texto padrão em PT-BR", async () => {
    const resposta = await cliente(() => json({ error: "ORGANIZACAO_INTERNA_PROTEGIDA" }, 422)).client.excluirOrganizacao(ORG);
    expect(!resposta.ok && resposta.error.mensagem).toBe(
      "A Organização interna Máxima é protegida: não pode ser apagada nem desativada.",
    );
  });

  it("atualizarUnidade e excluirUnidade usam a rota com ids codificados", async () => {
    const { client, mock } = cliente((_url, init) =>
      init?.method === "DELETE"
        ? json({ ok: true })
        : json({ id: "u/1", organizationId: ORG, nome: "Fábrica Norte", tipo: "fabrica", ativa: false }),
    );
    const atualizada = await client.atualizarUnidade(ORG, "u/1", { nome: " Fábrica Norte ", tipo: "fabrica", ativa: false });
    expect(chamada(mock, 0)).toEqual({
      url: `${ORG_PATH}/unidades/u%2F1`,
      method: "PUT",
      body: { nome: "Fábrica Norte", tipo: "fabrica", ativa: false },
    });
    expect(atualizada.ok && atualizada.data).toEqual({
      id: "u/1",
      organizationId: ORG,
      nome: "Fábrica Norte",
      tipo: "fabrica",
      ativa: false,
    });
    const removida = await client.excluirUnidade(ORG, "u/1");
    expect(chamada(mock, 1)).toEqual({ url: `${ORG_PATH}/unidades/u%2F1`, method: "DELETE", body: undefined });
    expect(removida).toEqual({ ok: true, data: null, source: "live" });
  });

  it("excluirUnidade referenciada devolve 409 CONFLITO com a mensagem real", async () => {
    const mensagem = "A Unidade é usada por 2 grupos WhatsApp.";
    const resposta = await cliente(() => json({ error: "CONFLITO", mensagem }, 409)).client.excluirUnidade(ORG, "u-1");
    expect(!resposta.ok && resposta.error).toMatchObject({ status: 409, code: "CONFLITO", mensagem });
  });
});

describe("AdminApiClient · Usuários, Papéis e Carteiras (migration 0004)", () => {
  it("excluirUsuario faz DELETE em /usuarios/:userId", async () => {
    const { client, mock } = cliente(() => json({ ok: true }));
    const resposta = await client.excluirUsuario(ORG, "user#9");
    expect(chamada(mock)).toEqual({ url: `${ORG_PATH}/usuarios/user%239`, method: "DELETE", body: undefined });
    expect(resposta.ok).toBe(true);
  });

  it("atualizarPapel envia só os campos informados (centroCustoIds preservado) e normaliza", async () => {
    const { client, mock } = cliente(() =>
      json({ id: "p-1", organizationId: ORG, nome: "Gerente", nivelPermissao: 3, unidadeIds: ["u-2"], centroCustoIds: ["cc-1"] }),
    );
    const resposta = await client.atualizarPapel(ORG, "p-1", { nome: "Gerente ", nivelPermissao: 3, unidadeIds: ["u-2"] });
    expect(chamada(mock)).toEqual({
      url: `${ORG_PATH}/papeis/p-1`,
      method: "PUT",
      body: { nome: "Gerente", nivelPermissao: 3, unidadeIds: ["u-2"] },
    });
    expect(chamada(mock).body).not.toHaveProperty("centroCustoIds");
    expect(resposta.ok && resposta.data).toMatchObject({ nivelPermissao: 3, unidadeIds: ["u-2"], centroCustoIds: ["cc-1"] });
  });

  it("atualizarPapel com nome duplicado devolve 409 CONFLITO", async () => {
    const mensagem = "Já existe um Papel com este nome.";
    const resposta = await cliente(() => json({ error: "CONFLITO", mensagem }, 409)).client.atualizarPapel(ORG, "p-1", {
      nome: "Diretoria",
    });
    expect(!resposta.ok && resposta.error).toMatchObject({ status: 409, code: "CONFLITO", mensagem });
  });

  it("excluirPapel faz DELETE em /papeis/:papelId", async () => {
    const { client, mock } = cliente(() => json({ ok: true }));
    const resposta = await client.excluirPapel(ORG, "p 1");
    expect(chamada(mock)).toEqual({ url: `${ORG_PATH}/papeis/p%201`, method: "DELETE", body: undefined });
    expect(resposta).toEqual({ ok: true, data: null, source: "live" });
  });

  it("atualizarCarteira envia só { nivelPermissao } e normaliza a Carteira", async () => {
    const { client, mock } = cliente(() =>
      json({ id: "c-1", organizationId: ORG, usuarioId: "u-a", targetOrganizationId: "org-b", nivelPermissao: 1 }),
    );
    const resposta = await client.atualizarCarteira(ORG, "c-1", 1);
    expect(chamada(mock)).toEqual({ url: `${ORG_PATH}/carteiras/c-1`, method: "PUT", body: { nivelPermissao: 1 } });
    expect(resposta.ok && resposta.data).toMatchObject({ id: "c-1", nivelPermissao: 1, targetOrganizationId: "org-b" });
  });
});

describe("AdminApiClient · Grupos WhatsApp e Sessões WAHA (migration 0004)", () => {
  it("atualizarGrupoWhatsapp envia unidadeId null (Organização inteira) e normaliza o grupo", async () => {
    const { client, mock } = cliente(() =>
      json({ id: "g-1", organizationId: ORG, unidadeId: null, wahaGroupId: "1203@g.us", nome: "Operação", sessionId: "fazendas-01", ativo: false }),
    );
    const resposta = await client.atualizarGrupoWhatsapp(ORG, "g-1", { unidadeId: null, ativo: false, nome: undefined });
    expect(chamada(mock)).toEqual({
      url: `${ORG_PATH}/grupos/g-1`,
      method: "PUT",
      body: { unidadeId: null, ativo: false },
    });
    expect(resposta.ok && resposta.data).toMatchObject({ id: "g-1", unidadeId: null, ativo: false, sessionId: "fazendas-01" });
  });

  it("atualizarSessaoWaha faz PUT e devolve a sessão com registradoNoCanal", async () => {
    const { client, mock } = cliente(() =>
      json({
        id: "s-1",
        organizationId: ORG,
        sessionName: "fazendas_01",
        riskProfile: "commercial",
        status: "STOPPED",
        ultimoEventoEm: null,
        registradoNoCanal: true,
      }),
    );
    const resposta = await client.atualizarSessaoWaha(ORG, "fazendas_01", { riskProfile: "commercial", status: "STOPPED" });
    expect(chamada(mock)).toEqual({
      url: `${ORG_PATH}/sessoes-waha/fazendas_01`,
      method: "PUT",
      body: { riskProfile: "commercial", status: "STOPPED" },
    });
    expect(resposta.ok).toBe(true);
    if (!resposta.ok) return;
    expect(resposta.data).toMatchObject({
      sessionName: "fazendas_01",
      riskProfile: "commercial",
      status: "STOPPED",
      registradoNoCanal: true,
      hourlyLimit: 60,
    });
  });

  it("atualizarSessaoWaha sem registradoNoCanal na resposta devolve null nesse campo", async () => {
    const resposta = await cliente(() => json({ sessionName: "s", riskProfile: "farm", status: "WORKING" })).client.atualizarSessaoWaha(
      ORG,
      "s",
      { status: "WORKING" },
    );
    expect(resposta.ok && resposta.data?.registradoNoCanal).toBeNull();
  });

  it("excluirSessaoWaha codifica o nome e propaga 409 quando grupos usam a sessão", async () => {
    const mensagem = "A sessão é usada por 1 grupo WhatsApp.";
    const { client, mock } = cliente(() => json({ error: "CONFLITO", mensagem }, 409));
    const resposta = await client.excluirSessaoWaha(ORG, "sessão 1");
    expect(chamada(mock)).toEqual({
      url: `${ORG_PATH}/sessoes-waha/${encodeURIComponent("sessão 1")}`,
      method: "DELETE",
      body: undefined,
    });
    expect(!resposta.ok && resposta.error).toMatchObject({ status: 409, code: "CONFLITO", mensagem });
  });

  it("404 NAO_ENCONTRADO chega à UI com a mensagem do servidor", async () => {
    const mensagem = "Sessão WAHA não encontrada nesta Organização.";
    const resposta = await cliente(() => json({ error: "NAO_ENCONTRADO", mensagem }, 404)).client.atualizarSessaoWaha(
      ORG,
      "x",
      { status: "STOPPED" },
    );
    expect(!resposta.ok && resposta.error).toMatchObject({ status: 404, code: "NAO_ENCONTRADO", mensagem });
  });
});

describe("AdminApiClient · mutações 0004 em modo preview/offline", () => {
  it("nunca simulam sucesso: offline vira erro com o aviso de preview", async () => {
    const { client } = cliente(() => {
      throw new TypeError("fetch failed");
    });
    const chamadas = [
      client.atualizarOrganizacao(ORG, { nome: "X Y" }),
      client.excluirOrganizacao(ORG),
      client.atualizarUnidade(ORG, "u", { ativa: false }),
      client.excluirUnidade(ORG, "u"),
      client.excluirUsuario(ORG, "u"),
      client.atualizarPapel(ORG, "p", { nivelPermissao: 2 }),
      client.excluirPapel(ORG, "p"),
      client.atualizarCarteira(ORG, "c", 2),
      client.atualizarGrupoWhatsapp(ORG, "g", { ativo: true }),
      client.atualizarSessaoWaha(ORG, "s", { status: "STOPPED" }),
      client.excluirSessaoWaha(ORG, "s"),
    ];
    const respostas = await Promise.all(chamadas);
    expect(respostas).toHaveLength(11);
    for (const resposta of respostas) {
      expect(resposta.ok).toBe(false);
      if (resposta.ok) continue;
      expect(resposta.error.offline).toBe(true);
      expect(resposta.error.code).toBe("OFFLINE");
      expect(resposta.error.mensagem).toContain(PREVIEW_AVISO);
      expect(resposta.error.mensagem).toContain("a alteração não foi persistida");
    }
  });

  it("proxy sem mastra-server (502 MASTRA_INACESSIVEL) também conta como offline", async () => {
    const resposta = await cliente(() =>
      json({ error: "MASTRA_INACESSIVEL", mensagem: "mastra-server inacessível em http://127.0.0.1:4111." }, 502),
    ).client.excluirPapel(ORG, "p");
    expect(!resposta.ok && resposta.error).toMatchObject({ offline: true, code: "MASTRA_INACESSIVEL" });
  });
});

describe("helpers de Organizações (lib/organizacoes)", () => {
  it("a Organização interna nunca pode ser apagada nem desativada", () => {
    expect(podeApagarOrganizacao(ORG_INTERNA)).toBe(false);
    expect(podeDesativarOrganizacao(ORG_INTERNA)).toBe(false);
    expect(podeApagarOrganizacao(ORG_CLIENTE)).toBe(true);
    expect(podeDesativarOrganizacao(ORG_CLIENTE)).toBe(true);
  });

  it("separa chaves tipadas dos parâmetros extras (preservados como JSON)", () => {
    const form = formParametrosDe(ORG_CLIENTE.parametrosMetodologia);
    expect(form.margemMinimaPct).toBe("12,5");
    expect(form.horarioBriefing).toBe("06:30");
    expect(form.toleranciaBalancaKg).toBe("");
    expect(JSON.parse(form.extrasJson)).toEqual({ fusoHorario: "America/Cuiaba" });
    expect(formParametrosDe({}).extrasJson).toBe("");
  });

  it("lê números com vírgula ou ponto e recusa texto", () => {
    expect(lerNumero("12,5")).toBe(12.5);
    expect(lerNumero("1.234,5")).toBe(1234.5);
    expect(lerNumero(" 300 ")).toBe(300);
    expect(lerNumero("")).toBeNull();
    expect(lerNumero("abc")).toBe("invalido");
  });

  it("monta parametrosMetodologia validando faixas, HH:MM e JSON extra", () => {
    const ok = montarParametrosMetodologia({
      margemMinimaPct: "15",
      toleranciaBalancaKg: "",
      metaConsumoPctPv: "2,4",
      horarioBriefing: "06:30",
      extrasJson: '{ "fusoHorario": "America/Cuiaba", "diasAlertaEstoqueNucleo": 7 }',
    });
    expect(ok).toEqual({
      ok: true,
      parametros: {
        fusoHorario: "America/Cuiaba",
        diasAlertaEstoqueNucleo: 7,
        margemMinimaPct: 15,
        metaConsumoPctPv: 2.4,
        horarioBriefing: "06:30",
      },
    });

    const ruim = montarParametrosMetodologia({
      margemMinimaPct: "150",
      toleranciaBalancaKg: "dez",
      metaConsumoPctPv: "",
      horarioBriefing: "25:00",
      extrasJson: "[1, 2]",
    });
    expect(ruim.ok).toBe(false);
    if (ruim.ok) return;
    expect(ruim.erros).toHaveLength(4);
    expect(ruim.erros.join(" ")).toContain("HH:MM");

    const jsonQuebrado = montarParametrosMetodologia({ ...formParametrosDe({}), extrasJson: "{ fuso: 1" });
    expect(jsonQuebrado.ok).toBe(false);

    const chaveRepetida = montarParametrosMetodologia({ ...formParametrosDe({}), extrasJson: '{ "margemMinimaPct": 3 }' });
    expect(!chaveRepetida.ok && chaveRepetida.erros[0]).toContain("margemMinimaPct");
  });

  it("recusa parâmetros acima de 64 KB (mesmo limite do ParametrosMetodologiaSchema)", () => {
    const cabe = JSON.stringify({ texto: "x".repeat(17_000) });
    expect(montarParametrosMetodologia({ ...formParametrosDe({}), extrasJson: cabe }).ok).toBe(true);
    const grande = JSON.stringify({ texto: "x".repeat(66_000) });
    const resultado = montarParametrosMetodologia({ ...formParametrosDe({}), extrasJson: grande });
    expect(!resultado.ok && resultado.erros[0]).toContain("64 KB");
  });

  it("o patch só leva o que mudou e preserva as chaves extras", () => {
    const semMudanca = montarPatchOrganizacao(ORG_CLIENTE, {
      nome: ORG_CLIENTE.nome,
      ativa: true,
      parametros: formParametrosDe(ORG_CLIENTE.parametrosMetodologia),
    });
    expect(semMudanca).toEqual({ ok: true, patch: null });

    const resultado = montarPatchOrganizacao(ORG_CLIENTE, {
      nome: "Grupo Santa Clara Agro",
      ativa: false,
      parametros: { ...formParametrosDe(ORG_CLIENTE.parametrosMetodologia), margemMinimaPct: "14" },
    });
    expect(resultado).toEqual({
      ok: true,
      patch: {
        nome: "Grupo Santa Clara Agro",
        ativa: false,
        parametrosMetodologia: { fusoHorario: "America/Cuiaba", margemMinimaPct: 14, horarioBriefing: "06:30" },
      },
    });
    if (resultado.ok && resultado.patch) {
      expect(UpdateOrganizacaoRequestSchema.safeParse(resultado.patch).success).toBe(true);
    }
  });

  it("bloqueia desativar a interna antes de chamar o servidor", () => {
    const resultado = montarPatchOrganizacao(ORG_INTERNA, {
      nome: ORG_INTERNA.nome,
      ativa: false,
      parametros: formParametrosDe(ORG_INTERNA.parametrosMetodologia),
    });
    expect(resultado).toEqual({ ok: false, erros: [MOTIVO_INTERNA_NAO_DESATIVA] });
  });

  it("jsonEstavel ignora a ordem das chaves", () => {
    expect(jsonEstavel({ b: 1, a: { d: 2, c: [1, 2] } })).toBe(jsonEstavel({ a: { c: [1, 2], d: 2 }, b: 1 }));
  });

  it("resume a cascata em PT-BR com singular/plural", () => {
    expect(
      resumoRemocaoOrganizacao({
        unidades: 3,
        papeis: 1,
        concessoes: 0,
        provedoresLlm: 0,
        agendamentos: 2,
        agentesDinamicos: 0,
        skillsDinamicas: 0,
      }),
    ).toBe("Removidos em cascata: 3 Unidades, 1 Papel e 2 Rotinas.");
    expect(
      resumoRemocaoOrganizacao({
        unidades: 0,
        papeis: 0,
        concessoes: 0,
        provedoresLlm: 0,
        agendamentos: 0,
        agentesDinamicos: 0,
        skillsDinamicas: 0,
      }),
    ).toBeNull();
  });
});
