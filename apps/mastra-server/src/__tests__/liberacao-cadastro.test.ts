/** Cadastro por dois operadores pelas rotas do Admin e pela conversa (SAA-120, SAA-121): A16, K03, K06, K08, M01, M02, M04. */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEXTOS_DO_CADASTRO, tentarPosse } from "../liberacao/cadastro.js";
import { HORA, montar } from "./liberacao-ambiente.js";

const NOVO = "5520987770001";
let a: Awaited<ReturnType<typeof montar>>;
beforeEach(async () => {
  a = await montar();
});
afterEach(async () => {
  await a.runtime.stop();
});

const trocaDoDono = (telefoneNovo = NOVO) => ({ tipo: "telefone", usuarioId: a.dono.usuarioId, telefoneNovo, justificativa: "Trocou de aparelho" });
async function confirmada(telefoneNovo = NOVO) {
  const proposta = await a.chamar(a.ana, "POST", "/mudancas", trocaDoDono(telefoneNovo));
  expect(proposta.status, JSON.stringify(proposta.corpo)).toBe(201);
  const r = await a.chamar(a.beto, "POST", `/mudancas/${proposta.corpo.id}/confirmar`);
  expect(r.status, JSON.stringify(r.corpo)).toBe(200);
  return { id: proposta.corpo.id as string, ...r.corpo } as { id: string; codigoDePosse: string; pedidosCaidos: number; mudanca: { resumo: string } };
}
const listada = async (id: string) => (await a.chamar(a.ana, "GET", "/mudancas")).corpo.mudancas.find((m: { id: string }) => m.id === id);

describe("dois operadores", () => {
  it("K06: troca de número pede outro operador, avisa o número antigo, prova o novo e espera 24 h", async () => {
    const pedido = await a.abrir();
    const { id, codigoDePosse, pedidosCaidos } = await confirmada();
    expect(pedidosCaidos).toBe(1);
    expect(a.operacao.avisos.caidos).toHaveBeenCalledWith(a.fazenda, [expect.objectContaining({ pedido: expect.objectContaining({ id: pedido.id }) })]);
    // O aviso sai para o número que ainda está no cadastro.
    expect(a.operacao.pedidos).toEqual([
      expect.objectContaining({ classe: "liberacao", destino: { tipo: "pessoa", usuarioId: a.dono.usuarioId }, sensivel: true }),
    ]);
    expect(a.driver.getSentMessages().map((m) => m.chatId)).toEqual([`${a.dono.telefone}@s.whatsapp.net`]);
    expect((await listada(id)).resumo).toContain("O número antigo foi avisado.");

    expect(await tentarPosse(a, a.mensagem(NOVO, ` ${codigoDePosse.toLowerCase()} `))).toEqual({ textos: [TEXTOS_DO_CADASTRO.posse_confirmada()], sigilosa: true });
    const mudou = (await a.store.getUsuario(a.fazenda, a.dono.usuarioId))!;
    expect(mudou.telefoneWhatsapp).toBe(NOVO);
    expect(new Date(mudou.elegivelEm!).getTime()).toBe(a.relogio.agora.getTime() + 24 * HORA);
  });

  it("K08: quem propôs não confirma, e o resumo diz a cada um se pode confirmar", async () => {
    const { corpo } = await a.chamar(a.ana, "POST", "/mudancas", trocaDoDono());
    expect(corpo).toMatchObject({ situacao: "aguardando_confirmacao", propostaPor: "Ana Operadora", possoConfirmar: false });
    expect((await a.chamar(a.ana, "POST", `/mudancas/${corpo.id}/confirmar`)).status).toBe(409);
    expect((await a.chamar(a.beto, "GET", "/mudancas")).corpo.mudancas[0].possoConfirmar).toBe(true);
    expect((await a.chamar(a.beto, "POST", `/mudancas/${corpo.id}/cancelar`)).corpo.situacao).toBe("cancelada");
    expect((await a.chamar(a.beto, "POST", `/mudancas/${corpo.id}/confirmar`)).status).toBe(409);
    expect(a.driver.getSentMessages()).toEqual([]);
  });

  it("K08: quem confirma lê o que muda nas regras; sem quem decida, não confirma com a liberação ligada", async () => {
    await a.ligar();
    const nova = { tipo: "configuracao", responsaveis: { dono: [a.ref(a.gerente)] }, limiteCentavos: 1_000_000, justificativa: "Novo responsável" };
    const { corpo } = await a.chamar(a.ana, "POST", "/mudancas", nova);
    expect(corpo.resumo).toContain("dono: Gerente Exemplo");
    expect(corpo.resumo).toMatch(/acima de R\$\s10\.000,00/);
    const r = await a.chamar(a.beto, "POST", `/mudancas/${corpo.id}/confirmar`);
    expect(r).toMatchObject({ status: 409, corpo: { impedimentos: expect.arrayContaining([expect.stringContaining("Gerente Exemplo (dono)")]) } });
  });

  it("K03: sem operador identificado, nada é proposto, confirmado nem ligado", async () => {
    const corpo = JSON.stringify(trocaDoDono());
    const headers = { authorization: "Bearer test-admin-token", "content-type": "application/json" };
    const base = `/api/admin/organizacoes/${a.fazenda}`;
    for (const [metodo, rota, body] of [["POST", "/mudancas", corpo], ["PUT", "/liberacao/chave", '{"ligada":false}']] as const) {
      expect((await a.app.request(`${base}${rota}`, { method: metodo, headers, body })).status).toBe(403);
    }
    expect(await a.store.liberacao.listarMudancas(a.fazenda)).toEqual([]);
  });
});

describe("portas laterais do cadastro", () => {
  it("K08: trocar número, atribuir, criar ou subir para Nível 4 respondem 409 e apontam o fluxo", async () => {
    const outraOrg = (await a.store.createOrganizacao({ slug: "outra-teste", nome: "Outra Fazenda", tipo: "cliente" })).id;
    const portas: [string, string, unknown, string?][] = [
      ["PUT", `/usuarios/${a.dono.usuarioId}`, { telefoneWhatsapp: NOVO }],
      ["POST", `/usuarios/${a.gerente.usuarioId}/papeis`, { papelId: a.papeis.dono }],
      ["POST", "/papeis", { nome: "Outro topo", nivelPermissao: 4 }],
      ["PUT", `/papeis/${a.papeis.gerente}`, { nivelPermissao: 4 }],
      ["POST", "/carteiras", { usuarioId: a.ana.usuarioId, targetOrganizationId: outraOrg, nivelPermissao: 4 }, a.maxima],
    ];
    for (const [metodo, rota, corpo, org] of portas) {
      const r = await a.chamar(a.ana, metodo, rota, corpo, org);
      expect(r, rota).toMatchObject({ status: 409, corpo: { mensagem: expect.stringContaining("outro operador de Nível 4 confirma") } });
    }
  });

  it("login e e-mail de quem decide não mudam pela edição, e o primeiro acesso segue pelo e-mail do cadastro", async () => {
    const login = randomUUID();
    const mudar = (usuarioId: string, corpo: unknown) => a.chamar(a.ana, "PUT", `/usuarios/${usuarioId}`, corpo, a.maxima);
    for (const corpo of [{ authUserId: login }, { authUserId: null }, { email: null, authUserId: login }]) {
      const r = await mudar(a.beto.usuarioId, corpo);
      expect(r).toMatchObject({ status: 409, corpo: { mensagem: expect.stringContaining("não mudam por aqui") } });
    }
    const nova = await a.chamar(a.ana, "POST", "/usuarios", { nome: "Nova Operadora", telefoneWhatsapp: NOVO, email: "nova@exemplo.test", authUserId: login }, a.maxima);
    expect(nova).toMatchObject({ status: 201, corpo: { authUserId: null } });
    const proposta = await a.chamar(a.ana, "POST", "/mudancas", { tipo: "nivel4", usuarioId: nova.corpo.id, papelId: a.papeis.maxima, justificativa: "Entrou na equipe" }, a.maxima);
    expect(proposta.corpo.resumo).toContain("E-mail de login: nova@exemplo.test.");
    expect((await mudar(nova.corpo.id, { email: "outra@exemplo.test" })).status).toBe(409);

    const entrar = async (authUserId: string, email: string) =>
      (await (await a.app.request(`/api/admin/auth/me?authUserId=${authUserId}&email=${email}`, { headers: { authorization: "Bearer test-admin-token" } })).json()) as { usuario: { id: string } | null };
    expect((await entrar(login, "outra@exemplo.test")).usuario).toBeNull();
    expect((await entrar(login, "Nova@exemplo.test")).usuario?.id).toBe(nova.corpo.id);
    expect((await entrar(randomUUID(), "nova@exemplo.test")).usuario).toBeNull();
  });

  it("pedido antigo de ativação: a resposta diz que só a decisão foi registrada", async () => {
    await a.store.abrirTelaVermelha(a.fazenda, { workflowRunId: "run-antiga", agentId: "agente-antigo", motivo: "aprovacao_agente_sandbox", resumo: "Ativar agente", payloadExecutor: {} });
    const r = await a.chamar(a.ana, "POST", "/agentes-dinamicos/agente-antigo/ativar", {});
    expect(r).toMatchObject({ status: 200, corpo: { status: "sem_workflow", mensagem: expect.stringContaining("segue em Sandbox") } });
  });

  it("K08: a edição da Organização recusa mudar as regras da liberação e o envio, e aceita a Ficha igual", async () => {
    await a.ligar();
    const ficha = (await a.store.getOrganizacao(a.fazenda))!.parametrosMetodologia!;
    const salvar = (parametrosMetodologia: unknown) => a.chamar(a.ana, "PUT", "", { parametrosMetodologia });
    expect((await salvar({ ...ficha, margemMinimaPct: 10 })).status).toBe(200);
    for (const mudada of [{ liberacao: { ligada: false } }, { envio: { modo: "aplicar" } }]) {
      expect(await salvar({ ...ficha, ...mudada })).toMatchObject({ status: 409 });
    }
    expect((await a.store.liberacao.lerConfiguracao(a.fazenda)).ligada).toBe(true);
  });

  it("A16: o mesmo número sem o 9º dígito é recusado no cadastro", async () => {
    const semNono = a.dono.telefone.slice(0, 4) + a.dono.telefone.slice(5);
    expect(await a.chamar(a.ana, "POST", "/usuarios", { nome: "Repetida", telefoneWhatsapp: semNono })).toMatchObject({ status: 409 });
    expect((await a.chamar(a.ana, "POST", "/mudancas", { ...trocaDoDono(a.gerente.telefone) })).status).toBe(409);
  });

  it("M04: desativar, tirar Papel ou Carteira derruba os pedidos da pessoa e avisa, uma vez cada", async () => {
    const vaga = (p: typeof a.dono) => ({ ...a.ref(p), fase: "cliente" as const, nivelMinimo: 2 as const, superior: false });
    const casos: [string, () => ReturnType<typeof a.chamar>, typeof a.dono][] = [
      ["Carteira", () => a.chamar(a.ana, "DELETE", `/carteiras/${a.carteiras.beto}`, undefined, a.maxima), a.beto],
      ["Papel", () => a.chamar(a.ana, "DELETE", `/usuarios/${a.gerente.usuarioId}/papeis/${a.papeis.gerente}`), a.gerente],
      ["cadastro", () => a.chamar(a.ana, "PUT", `/usuarios/${a.dono.usuarioId}`, { ativo: false }), a.dono],
    ];
    const alheio = await a.abrir({ responsaveis: [vaga(a.ana)] });
    for (const [nome, sair, pessoa] of casos) {
      const p = await a.abrir({ responsaveis: [vaga(pessoa)] });
      a.operacao.avisos.caidos.mockClear();
      expect((await sair()).status, nome).toBe(200);
      expect(a.operacao.avisos.caidos.mock.calls.map(([org, caidos]) => [org, caidos.map((c) => c.pedido.id)]), nome).toEqual([[a.fazenda, [p.id]]]);
    }
    expect((await a.store.liberacao.obterPedido(a.fazenda, alheio.id))!.pedido.status).toBe("aberta");
  });

  it("K08: o servidor nunca liga a dispensa de semente", () => {
    const raiz = fileURLToPath(new URL("../", import.meta.url));
    const arquivos = readdirSync(raiz, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.startsWith("__tests__"));
    expect(arquivos.length).toBeGreaterThan(50);
    expect(arquivos.filter((f) => readFileSync(join(raiz, f), "utf8").includes("cadastroInicial"))).toEqual([]);
  });
});

describe("aviso que não sai", () => {
  it.each([
    ["bloqueado", async () => ({ tipo: "bloqueado", envioId: null, motivo: "destino_inativo" }) as const, "não foi avisado"],
    ["canal fora", async () => Promise.reject(new Error("fora do ar")), "não foi avisado"],
    ["sem confirmação", async () => ({ tipo: "incerto", envioId: "x" }) as const, "Não dá para saber"],
  ])("K06: %s — a mudança segue confirmada, com o código, e mostra isso", async (_nome, resposta, texto) => {
    a.operacao.porteiro.enviar.mockImplementationOnce(resposta);
    const { id, codigoDePosse, mudanca } = await confirmada();
    expect(codigoDePosse).toHaveLength(6);
    expect(mudanca.resumo).toContain(texto);
    expect((await listada(id)).resumo).toContain(texto);
  });
});

describe("código de posse na conversa", () => {
  const recusada = { textos: [TEXTOS_DO_CADASTRO.posse_recusada()], sigilosa: true };

  it("M02: errado, vencido, de outro número, encaminhado e sem mudança dão a mesma resposta", async () => {
    const { codigoDePosse } = await confirmada();
    expect(await tentarPosse(a, a.mensagem(NOVO, "Z2Z2Z2"))).toEqual(recusada);
    expect(await tentarPosse(a, a.mensagem("5520987770002", codigoDePosse))).toEqual(recusada);
    expect(await tentarPosse(a, a.mensagem(NOVO, codigoDePosse, { procedencia: "encaminhada" }))).toEqual(recusada);
    a.avancar(25 * HORA);
    expect(await tentarPosse(a, a.mensagem(NOVO, codigoDePosse))).toEqual(recusada);
    expect((await a.store.getUsuario(a.fazenda, a.dono.usuarioId))!.telefoneWhatsapp).toBe(a.dono.telefone);
  });

  it("M01: depois da confirmação o número antigo já não decide, e o novo só depois da posse e de 24 h", async () => {
    await a.ligar();
    const { codigoDePosse } = await confirmada();
    const pedido = await a.abrir();
    const libera = (telefone: string) => a.store.liberacao.registrarLibera({ pessoa: a.ref(a.dono), telefone, codigo: pedido.codigo });
    expect((await libera(a.dono.telefone)).tipo).toBe("nao_encontrado");
    await tentarPosse(a, a.mensagem(NOVO, codigoDePosse));
    expect((await libera(NOVO)).tipo).toBe("nao_encontrado");
    a.avancar(24 * HORA);
    const depois = await a.abrir();
    expect((await a.store.liberacao.registrarLibera({ pessoa: a.ref(a.dono), telefone: NOVO, codigo: depois.codigo })).tipo).toBe("confirmar");
  });

  it("o que não tem cara de código, ou veio em grupo, segue para a conversa", async () => {
    for (const texto of ["banana", "123456", "K7Q2", "LIBERA K7Q2", "o código é K7Q2AB", ""]) expect(await tentarPosse(a, a.mensagem(NOVO, texto)), texto).toBeNull();
    expect(await tentarPosse(a, a.mensagem(NOVO, "K7Q2AB", { isGroup: true, chatId: "120363000000000001@g.us" }))).toBeNull();
  });

  it("falha do banco não leva número nem código no erro, e nada vai para o log", async () => {
    const saidas = (["log", "warn", "error", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    vi.spyOn(a.store.liberacao, "provarPosse").mockRejectedValueOnce(new Error(`params: ${NOVO}, K7Q2AB`));
    const erro = await tentarPosse(a, a.mensagem(NOVO, "K7Q2AB")).catch((e: Error) => e);
    expect(erro).toBeInstanceOf(Error);
    expect(`${(erro as Error).stack}${String((erro as Error).cause)}`).not.toMatch(/5520987770001|K7Q2AB/);
    await tentarPosse(a, a.mensagem(NOVO, "K7Q2AB"));
    expect(saidas.flatMap((s) => s.mock.calls)).toEqual([]);
    for (const s of saidas) s.mockRestore();
  });

  it("código de posse e telefone inteiro não ficam na auditoria nem na lista", async () => {
    const { codigoDePosse } = await confirmada();
    const tudo = JSON.stringify([await a.store.listAuditLogs(a.fazenda, { limit: 500 }), (await a.chamar(a.ana, "GET", "/mudancas")).corpo]);
    for (const segredo of [codigoDePosse, NOVO, a.dono.telefone]) expect(tudo).not.toContain(segredo);
  });
});
