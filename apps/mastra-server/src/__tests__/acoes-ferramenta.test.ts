/** O que o agente pode e não pode fazer com ação e Ficha pelas ferramentas (SAA-257, itens 21 e 22). */
import { beforeEach, expect, it } from "vitest";
import type { NivelPermissao, RequestContextData } from "@maxima/shared-types";
import { buildMastraRequestContext } from "../context.js";
import { createMetodologiaTools } from "../metodologia/index.js";
import { AGORA, cenario, jpeg, type Cenario, type Pessoa } from "./acoes-cenario.js";
import { emCadaStore } from "./autorizacao-harness.js";

emCadaStore("ferramentas de ação do agente", (novoAmbiente) => {
  let c: Cenario;
  beforeEach(async () => {
    c = await cenario(...(await novoAmbiente()).stores);
  });
  const usa = (p: Pessoa, id: string, entrada: object, channelType: RequestContextData["channelType"] = "whatsapp_dm") => {
    const requestContext = buildMastraRequestContext({
      correlationId: "conversa", organizationId: c.org, organizationSlug: "fazenda", organizationTipo: "cliente", targetOrganizationId: null,
      userId: p.usuarioId, userName: p.nome, userPhone: p.telefone, channelType, groupId: null, unitId: null, papeis: [],
      maxNivelPermissao: p.nivel as NivelPermissao, unitScopes: [], costCenterScopes: [], carteira: [],
    });
    const tools = createMetodologiaTools({ store: c.store, agentId: "agente-teste", now: () => AGORA });
    return tools[id]!.execute!(entrada as never, { requestContext } as never) as Promise<Record<string, unknown>>;
  };
  const acoesVistas = async (p: Pessoa, entrada: object = {}) =>
    ((await usa(p, "consultar_planos_acao", entrada)).planos as { acoes: { codigo: string }[] }[]).flatMap((x) => x.acoes.map((a) => a.codigo));

  it("concluir só abre o pedido de prova; quem conclui é a mensagem da pessoa", async () => {
    const [a] = await c.plano({ prova: "foto do bebedouro" });
    const r = await usa(c.dudu, "atualizar_acao_plano", { ...a!.ref, status: "concluida", evidencia: "foto recebida", observacao: "feito" });
    expect(r).toMatchObject({ status: "PROVA_PENDENTE", codigo: "A1", situacao: "aberta", diga: expect.stringContaining("foto do bebedouro") });
    expect(await c.estado(a!.ref)).toMatchObject({ status: "aberta", evidencias: [] });
    expect(await c.provas(a!.ref)).toEqual([]);
    expect(await c.foto(c.dudu, jpeg("x"))).toContain("*A1* concluída");
    expect(await usa(c.dudu, "atualizar_acao_plano", { ...a!.ref, status: "concluida" })).toMatchObject({ status: "NEGADO", code: "TRANSICAO_INVALIDA" });
  });

  it("nem o gestor conclui a ação de outro pela ferramenta; no grupo, a prova é pedida no privado", async () => {
    const [a] = await c.plano({});
    expect(await usa(c.carla, "atualizar_acao_plano", { ...a!.ref, status: "concluida" })).toMatchObject({ status: "NEGADO", code: "SO_O_DONO_CONCLUI" });
    expect((await usa(c.dudu, "atualizar_acao_plano", { ...a!.ref, status: "concluida" }, "whatsapp_group")).diga).toContain("Mande no privado.");
    expect((await c.estado(a!.ref)).status).toBe("aberta");
  });

  it("homônimo não vê nem atualiza a ação do outro; Nível 1 só vê as próprias", async () => {
    const dudu2 = await c.pessoa("Dudu Lima", 1);
    const [a] = await c.plano({}, { de: c.ana });
    expect(await usa(dudu2, "atualizar_acao_plano", { ...a!.ref, status: "em_andamento" })).toMatchObject({ status: "NEGADO", code: "NIVEL_INSUFICIENTE" });
    expect(await acoesVistas(dudu2)).toEqual([]);
    expect(await acoesVistas(dudu2, { planoId: a!.ref.planoId, filtro: "todas" })).toEqual([]);
    expect(await acoesVistas(c.dudu)).toEqual(["A1"]);
    expect(await acoesVistas(c.carla)).toEqual(["A1", "A2"]);
    expect((await c.estado(a!.ref)).status).toBe("aberta");
  });

  it("Nível 1 não reabre a própria ação concluída, nem por `em_andamento`", async () => {
    const [a] = await c.plano({ prova: "foto" });
    await c.foto(c.dudu, jpeg("x"), "feito A1");
    for (const status of ["aberta", "em_andamento"]) {
      expect(await usa(c.dudu, "atualizar_acao_plano", { ...a!.ref, status })).toMatchObject({ status: "NEGADO", code: "NIVEL_INSUFICIENTE" });
    }
    expect((await c.estado(a!.ref)).status).toBe("concluida");
  });

  it("nome repetido não vira dono, nem em plano novo nem em troca; com cargo, liga à pessoa certa", async () => {
    const m1 = await c.pessoa("Maria Alves", 1);
    const m2 = await c.pessoa("Maria Alves", 1);
    await c.organograma(c.linha(m1, "Vaqueira", "Gerente"), c.linha(m2, "Tratorista", "Gerente"), c.linha(c.carla, "Gerente"));
    const [a] = await c.plano({});
    const novo = (quem: object) => ({
      titulo: "Plano novo", problema: "Desvio", confirmado: true,
      acoes: [{ oQue: "Conferir a cerca", quem, quando: "2026-12-28", prioridade: "media" }],
    });
    const negado = { status: "NEGADO", code: "HOMONIMO", mensagem: expect.stringMatching(/Vaqueira[\s\S]*Tratorista/) };
    const recusas = [
      await usa(c.carla, "registrar_plano_acao", novo({ nome: "Maria" })),
      await usa(c.carla, "atualizar_acao_plano", { ...a!.ref, quem: { nome: "Maria Alves" } }),
    ];
    for (const r of recusas) expect({ ...r, mensagem: Object.values(r).join(" ") }).toMatchObject(negado);
    expect(await c.store.acoes.listarRetratos(c.org)).toHaveLength(1);
    expect((await c.estado(a!.ref)).quem.usuarioId).toBe(c.dudu.usuarioId);

    expect(await usa(c.carla, "atualizar_acao_plano", { ...a!.ref, quem: { nome: "Maria Alves", cargo: "Tratorista" } })).toMatchObject({ status: "OK" });
    expect((await c.estado(a!.ref)).quem.usuarioId).toBe(m2.usuarioId);
    expect(await c.manda(m2, "pendências")).toContain("A1");
    expect(await usa(c.carla, "registrar_plano_acao", novo({ nome: "Maria", cargo: "Vaqueira", usuarioId: m2.usuarioId, telefone: "5500000000999" }))).toMatchObject({ status: "OK" });
    expect(await acoesVistas(m1)).toEqual(["A2"]);
    expect(JSON.stringify(await c.store.listAuditLogs(c.org, { limit: 200 }))).not.toContain("5500000000999");
  });

  it("gravar na Ficha não cria nem muda `envio` e `liberacao`, e não liga pessoa por id dito", async () => {
    const pessoa = { nome: "Ana Reis", cargo: "Cozinheira", usuarioId: c.rui.usuarioId, reportaA: "Gerente" };
    const antes = (await c.store.getOrganizacao(c.org))!.parametrosMetodologia as Record<string, unknown>;
    const estilo = { tom: "proximo", envio: { modo: "aplicar" }, liberacao: { ligada: true } };
    const semCadastro = { nome: "Zeca Sem Cadastro", cargo: "Diarista", usuarioId: c.rui.usuarioId };
    for (const entrada of [{ tipo: "estilo", estilo }, { tipo: "pessoa", pessoa }, { tipo: "pessoa", pessoa: semCadastro }]) {
      expect(await usa(c.carla, "registrar_na_ficha", { ...entrada, envio: { modo: "aplicar" }, liberacao: { ligada: true }, confirmado: true })).toMatchObject({ status: "OK" });
    }
    const parametros = (await c.store.getOrganizacao(c.org))!.parametrosMetodologia as Record<string, unknown>;
    expect([parametros.envio, parametros.liberacao]).toEqual([antes.envio, antes.liberacao]);
    const ligado = (nome: string) => (parametros.organograma as { nome: string; usuarioId?: string }[]).find((p) => p.nome === nome)!.usuarioId;
    expect([ligado("Ana Reis"), ligado("Zeca Sem Cadastro")]).toEqual([c.ana.usuarioId, undefined]);
  });
});
