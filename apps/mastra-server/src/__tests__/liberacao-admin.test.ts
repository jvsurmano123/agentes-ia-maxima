/** Rotas do Admin da liberação (SAA-120, SAA-121): K01 a K04, C e E vistos pela equipe, e o envio do operador. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Execucao } from "@maxima/governance-db";
import { LiberacaoDetalheSchema, LiberacoesRespostaSchema, ConfiguracaoLiberacaoRespostaSchema } from "@maxima/shared-types";
import { operadorSemLogin } from "../liberacao/operador-sem-login.js";
import { HORA, MIN, montar } from "./liberacao-ambiente.js";

let a: Awaited<ReturnType<typeof montar>>;
beforeEach(async () => {
  a = await montar();
});
afterEach(async () => {
  await a.runtime.stop();
});

const ver = async (id: string) => LiberacaoDetalheSchema.parse((await a.chamar(a.ana, "GET", `/liberacoes/${id}`)).corpo);
const decidir = (id: string, decisao = "aprovada", quem = a.ana) => a.chamar(quem, "POST", `/liberacoes/${id}/decidir`, { decisao });
const caso = (id: string) => a.store.liberacao.obterPedido(a.fazenda, id);

describe("quem decide", () => {
  it("K01 e K02: ligada, o Admin não decide nem oferece a decisão, e o pedido não muda", async () => {
    await a.ligar();
    const p = await a.abrir();
    expect((await ver(p.id)).acoes.decidir).toEqual({ pode: false, motivo: "Esta Organização decide pelo WhatsApp." });
    expect((await decidir(p.id)).status).toBe(409);
    expect((await caso(p.id))!.pedido).toMatchObject({ status: "aberta", aprovacoes: [] });
    expect(a.operacao.executor.executar).not.toHaveBeenCalled();
  });

  it("K02: ligada, a rota antiga também não decide o pedido", async () => {
    await a.ligar();
    const p = await a.abrir();
    const r = await a.chamar(a.ana, "POST", `/telas-vermelhas/${p.id}/decidir`, { decisao: "aprovada" });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((await caso(p.id))!.pedido).toMatchObject({ status: "aberta", aprovacoes: [] });
  });

  it("K02: desligada, decide pelo Admin, executa uma vez e avisa o resultado", async () => {
    const p = await a.abrir();
    const execucao = { id: "x", situacao: "concluido" } as Execucao;
    a.operacao.executor.executar.mockResolvedValueOnce({ pedido: p, execucao });
    expect((await ver(p.id)).acoes.decidir.pode).toBe(true);
    const r = await decidir(p.id);
    expect(r, JSON.stringify(r.corpo)).toMatchObject({ status: 200, corpo: { liberacoes: 1, situacao: "executando" } });
    expect(a.operacao.executor.executar.mock.calls).toEqual([[a.fazenda, p.id]]);
    expect(a.operacao.avisos.decisao).toHaveBeenCalledOnce();
    expect(a.operacao.avisos.resultado).toHaveBeenCalledOnce();
    expect((await decidir(p.id)).status).toBe(409);
    expect(a.operacao.executor.executar).toHaveBeenCalledOnce();
  });

  it("K02: acima do limite espera a segunda pessoa; negado não executa", async () => {
    const caro = await a.abrir({ payload: { valor: 60_000 } });
    expect((await decidir(caro.id)).corpo).toMatchObject({ situacao: "parcial", liberacoes: 1, liberacoesExigidas: 2 });
    expect(a.operacao.executor.executar).not.toHaveBeenCalled();
    await decidir(caro.id, "aprovada", a.beto);
    expect(a.operacao.executor.executar).toHaveBeenCalledOnce();
    const outro = await a.abrir();
    expect((await decidir(outro.id, "rejeitada")).corpo.situacao).toBe("negado");
    expect(a.operacao.executor.executar).toHaveBeenCalledOnce();
  });

  it("K02: falha de aviso não esconde a decisão que já vale", async () => {
    const p = await a.abrir();
    a.operacao.avisos.decisao.mockRejectedValueOnce(new Error("canal fora"));
    expect((await decidir(p.id)).status).toBe(200);
  });

  it("F09: desligada, pedido entre fazenda e fábrica fica parado", async () => {
    const p = await a.abrir({ motivo: "dupla_aprovacao_b2b", acaoIrreversivel: "confirmacao_pedido_b2b" });
    expect(await ver(p.id)).toMatchObject({ b2b: true, acoes: { decidir: { pode: false } } });
    expect((await decidir(p.id)).status).toBe(409);
    expect((await caso(p.id))!.pedido.status).toBe("aberta");
  });

  it("K03: sem operador identificado, ninguém decide nem reenvia", async () => {
    const p = await a.abrir();
    for (const [rota, body] of [["decidir", '{"decisao":"aprovada"}'], ["reenviar-aviso", "{}"]] as const) {
      const r = await a.app.request(`/api/admin/organizacoes/${a.fazenda}/liberacoes/${p.id}/${rota}`, {
        method: "POST", body, headers: { authorization: "Bearer test-admin-token", "content-type": "application/json" },
      });
      expect(r.status).toBe(403);
    }
    expect((await caso(p.id))!.pedido.aprovacoes).toEqual([]);
  });
});

describe("o que a equipe vê", () => {
  it("K04: telefone mascarado, sem código e sem o conteúdo da ação, na lista e no detalhe", async () => {
    const p = await a.abrir();
    const lista = (await a.chamar(a.ana, "GET", "/liberacoes")).corpo;
    LiberacoesRespostaSchema.parse(lista);
    const detalhe = await ver(p.id);
    expect(detalhe).toMatchObject({ solicitante: { nome: "Gerente Exemplo" }, responsaveis: [{ nome: "Dona Exemplo" }], valorCentavos: 10_000 });
    expect(detalhe.linhaDoTempo[0]).toMatchObject({ texto: "Pedido aberto", quem: "Gerente Exemplo" });
    const texto = JSON.stringify([lista, detalhe]);
    for (const segredo of [p.codigo, a.dono.telefone, a.gerente.telefone, "conteudo-cru", p.payloadHash]) expect(texto).not.toContain(segredo);
  });

  it("E10: vencido aparece vencido na hora, antes do relógio, e o filtro mantém as contagens", async () => {
    const velho = await a.abrir();
    a.avancar(12 * HORA);
    const vivo = await a.abrir();
    const r = (await a.chamar(a.ana, "GET", "/liberacoes?situacao=vencido")).corpo;
    expect(r.pedidos.map((x: { id: string }) => x.id)).toEqual([velho.id]);
    expect(r.contagens).toEqual({ vencido: 1, aguardando: 1 });
    expect((await ver(velho.id)).acoes.decidir.pode).toBe(false);
    expect((await ver(vivo.id)).situacao).toBe("aguardando");
    expect((await a.chamar(a.ana, "GET", "/liberacoes?situacao=qualquer")).status).toBe(400);
  });

  it("M02: ligada e sem número verificado, o pedido aparece sem responsável", async () => {
    await a.ligar();
    const p = await a.abrir({ responsaveis: [{ ...a.ref(a.gerente), fase: "cliente", nivelMinimo: 2, superior: false }] });
    expect(await ver(p.id)).toMatchObject({ situacao: "sem_responsavel", acoes: { reenviar: { pode: false } } });
    expect((await ver((await a.abrir()).id)).situacao).toBe("aguardando");
    // Precisa de duas pessoas e só uma pode: falta gente, e o Admin mostra.
    const vaga = (p: typeof a.dono) => ({ ...a.ref(p), fase: "cliente" as const, nivelMinimo: 2 as const, superior: false });
    const deDuas = await a.abrir({ payload: { valor: 50_000.01 }, responsaveis: [vaga(a.dono), vaga(a.gerente)] });
    expect(deDuas.liberacoesExigidas).toBe(2);
    expect((await ver(deDuas.id)).situacao).toBe("sem_responsavel");
  });

  it("conferência resolvida de uma escrita sem ação declarada: virou o pedido do cliente, não fica executando", async () => {
    const p = await a.abrir({ auditorDivergiu: true, acaoIrreversivel: null, motivo: "violacao_regra_deterministica" });
    expect((await decidir(p.id)).status).toBe(200);
    expect((await ver(p.id)).situacao).toBe("substituido");
  });

  it("pagamento criado: a equipe vê a solicitação e onde confirmar", async () => {
    const p = await a.abrir();
    await decidir(p.id);
    await a.store.liberacao.reservarExecucao(a.fazenda, p.id, new Date(a.relogio.agora.getTime() + MIN));
    const confirmacao = { solicitacao: "pr-1", endereco: "https://banco.test/x" };
    await a.store.liberacao.finalizarExecucao(a.fazenda, p.id, { situacao: "incerto", resultado: "aguardando_banco", confirmacao });
    expect(await ver(p.id)).toMatchObject({ situacao: "incerto", resultado: "A solicitação de pagamento foi criada; falta confirmar no aplicativo do banco.", confirmacaoNoBanco: confirmacao });
    expect(JSON.stringify((await a.chamar(a.ana, "GET", "/liberacoes")).corpo)).not.toContain("banco.test");
  });

  it("G04: execução que passou do prazo sem resposta aparece como incerta", async () => {
    const p = await a.abrir();
    await a.store.liberacao.decidirPeloAdmin(a.fazenda, { pedidoId: p.id, operador: a.ref(a.ana), decisao: "aprovada" });
    await a.store.liberacao.reservarExecucao(a.fazenda, p.id, new Date(a.relogio.agora.getTime() + 5 * MIN));
    expect((await ver(p.id)).situacao).toBe("executando");
    a.avancar(5 * MIN);
    expect((await ver(p.id)).situacao).toBe("incerto");
  });

  it("L01: pedido e mudança de outra Organização não aparecem nem mudam", async () => {
    const p = await a.abrir();
    const outra = (await a.store.createOrganizacao({ slug: "outra-teste", nome: "Outra Fazenda", tipo: "cliente" })).id;
    expect((await a.chamar(a.ana, "GET", `/liberacoes/${p.id}`, undefined, outra)).status).toBe(404);
    expect((await a.chamar(a.ana, "GET", "/liberacoes", undefined, outra)).corpo.pedidos).toEqual([]);
    expect((await a.chamar(a.ana, "GET", "/liberacoes/nao-e-id")).status).toBe(404);
  });
});

describe("reenvio e chave", () => {
  it("E16: reenvia uma vez a cada 10 min, só com a liberação ligada", async () => {
    const parado = await a.abrir();
    const reenviar = (id: string) => a.chamar(a.ana, "POST", `/liberacoes/${id}/reenviar-aviso`);
    expect((await reenviar(parado.id)).status).toBe(409);
    expect(a.operacao.avisos.reenviar).not.toHaveBeenCalled();
    await a.ligar();
    const p = await a.abrir();
    expect((await reenviar(p.id)).status).toBe(200);
    expect((await ver(p.id)).acoes.reenviar.pode).toBe(false);
    expect((await reenviar(p.id)).status).toBe(409);
    a.avancar(10 * MIN);
    expect((await reenviar(p.id)).status).toBe(200);
  });

  it("K08: não liga com impedimento e diz qual; ligada, troca os abertos e avisa", async () => {
    const r = await a.chamar(a.ana, "PUT", "/liberacao/chave", { ligada: true });
    expect(r).toMatchObject({ status: 409, corpo: { impedimentos: ["Falta escolher o responsável: dono.", "Falta escolher o responsável: equipe Máxima."] } });
    await a.ligar();
    const p = await a.abrir();
    const config = ConfiguracaoLiberacaoRespostaSchema.parse((await a.chamar(a.ana, "GET", "/liberacao/configuracao")).corpo);
    expect(config).toMatchObject({ ligada: true, abertos: 1, impedimentos: [] });
    expect(config.responsaveis.map((x) => [x.papel, x.pessoa.nome, x.verificado])).toEqual([["dono", "Dona Exemplo", true], ["equipe_maxima", "Beto Operador", true]]);
    expect(config.candidatos.map((x) => [x.pessoa.nome, x.interna, x.nivel, x.verificado])).toEqual(
      expect.arrayContaining([["Dona Exemplo", false, 4, true], ["Gerente Exemplo", false, 2, false], ["Ana Operadora", true, 4, false]]),
    );
    expect((await a.chamar(a.ana, "PUT", "/liberacao/chave", { ligada: false })).corpo.ligada).toBe(false);
    expect(a.operacao.avisos.caidos).toHaveBeenCalledWith(a.fazenda, [expect.objectContaining({ pedido: expect.objectContaining({ id: p.id }), novo: expect.anything() })]);
  });
});

describe("chave e responsáveis", () => {
  it("mudar a chave relê quem decide: pedido aberto sem responsável passa a ter o indicado", async () => {
    await a.ligar();
    const p = await a.abrir({ responsaveis: [] });
    await a.chamar(a.ana, "PUT", "/liberacao/chave", { ligada: false });
    const abertos = (await a.store.liberacao.listarPedidos(a.fazenda, { status: "aberta" })).map((d) => d.pedido);
    expect(abertos).toHaveLength(1);
    expect(abertos[0]!.id).not.toBe(p.id);
    expect(abertos[0]!.responsaveis.map((r) => r.usuarioId)).toContain(a.dono.usuarioId);
  });
});

describe("sem login (desenvolvimento)", () => {
  it("quem decide sozinho é um operador da Máxima com Nível 4 na Organização, nunca alguém da fazenda", async () => {
    expect(await operadorSemLogin(a.store, a.fazenda)).toEqual({ userId: a.ana.usuarioId, organizationId: a.maxima });
    const semCarteira = (await a.store.createOrganizacao({ slug: "sem-carteira", nome: "Fazenda sem Carteira", tipo: "cliente" })).id;
    const papel = (await a.store.createPapel(semCarteira, { nome: "Dono", nivelPermissao: 4 })).id;
    const { id } = await a.store.createUsuario(semCarteira, { nome: "Dono", telefoneWhatsapp: "5500099990001" });
    await a.store.atribuirPapel(semCarteira, id, papel);
    expect((await operadorSemLogin(a.store, semCarteira))?.organizationId).not.toBe(semCarteira);
  });
});

describe("mensagem escrita pelo operador", () => {
  const conversa = async (chatId: string) =>
    (
      await a.store.registrarMensagemWhatsapp(a.fazenda, {
        sessionName: "maxima", chatId, canal: chatId.endsWith("@g.us") ? "whatsapp_group" : "whatsapp_dm", direcao: "inbound", texto: "Oi", statusEntrega: "recebida",
      })
    ).conversa.id;
  const PRIVADO = "5520987770009@s.whatsapp.net";
  const GRUPO = "120363000000000077@g.us";
  const responder = async (chatId: string, texto: string) => a.chamar(a.ana, "POST", `/whatsapp-conversas/${await conversa(chatId)}/responder`, { texto });

  it("sai pelo porteiro e entra uma vez no histórico, mesmo se o porteiro não gravar", async () => {
    const r = await responder(PRIVADO, "Bom dia");
    expect(r, JSON.stringify(r.corpo)).toMatchObject({ status: 201, corpo: { mensagem: { texto: "Bom dia", direcao: "outbound_operador" } } });
    expect(a.operacao.pedidos).toEqual([expect.objectContaining({ classe: "operador_manual", origem: "admin:whatsapp-responder", sensivel: false })]);
    a.operacao.porteiro.enviarComoOperador.mockResolvedValueOnce({ tipo: "enviado", envioId: "x", sessao: "maxima", providerMessageId: "id-1" });
    expect((await responder(PRIVADO, "Boa tarde")).status).toBe(201);
    const textos = (await a.store.listMensagensRecentesWhatsapp(a.fazenda, "maxima", PRIVADO)).map((m) => m.texto);
    expect(textos.filter((t) => t === "Bom dia")).toHaveLength(1);
    expect(textos.filter((t) => t === "Boa tarde")).toHaveLength(1);
  });

  it.each(["A senha: boi123", "Pix 12345678000199", "Fale com fulano@exemplo.com", "Ligue 5500099998888"])("dado sensível não vai a grupo: %s", async (texto) => {
    expect(await responder(GRUPO, texto)).toMatchObject({ status: 409, corpo: { mensagem: expect.stringContaining("dado sensível") } });
    expect(a.driver.getSentMessages()).toEqual([]);
    expect((await responder(PRIVADO, texto)).status).toBe(201);
  });

  it("texto comum vai a grupo", async () => {
    expect((await responder(GRUPO, "Reunião amanhã às 08h, chegam 120 bois.")).status).toBe(201);
  });

  it("sem confirmação do provedor, avisa que pode ter saído; recusa responde 502", async () => {
    a.operacao.porteiro.enviarComoOperador.mockResolvedValueOnce({ tipo: "incerto", envioId: "x" });
    expect(await responder(PRIVADO, "Oi")).toMatchObject({ status: 502, corpo: { duvida: true, mensagem: expect.stringContaining("pode ter saído") } });
    a.operacao.porteiro.enviarComoOperador.mockResolvedValueOnce({ tipo: "falhou", envioId: "x", erro: "recusado 5520987770009" });
    const r = await responder(PRIVADO, "Oi");
    expect(r.status).toBe(502);
    expect(JSON.stringify(r.corpo)).not.toContain("5520987770009");
  });

  it("sem operador identificado, nem a resposta nem o teste de envio saem", async () => {
    const base = `/api/admin/organizacoes/${a.fazenda}`;
    const headers = { authorization: "Bearer test-admin-token", "content-type": "application/json" };
    const id = await conversa(PRIVADO);
    const r = await a.app.request(`${base}/whatsapp-conversas/${id}/responder`, { method: "POST", headers, body: '{"texto":"Oi"}' });
    const t = await a.app.request(`/api/admin/organizacoes/${a.maxima}/sessoes-waha/maxima/testar-envio`, { method: "POST", headers, body: '{"destino":"5520987770009"}' });
    expect([r.status, t.status]).toEqual([403, 403]);
    expect(a.driver.getSentMessages()).toEqual([]);
  });

  it("teste de envio passa pelo porteiro e não manda dado sensível a grupo", async () => {
    const testar = (corpo: unknown) => a.chamar(a.ana, "POST", "/sessoes-waha/maxima/testar-envio", corpo, a.maxima);
    expect((await testar({ destino: "5520987770009", texto: "Teste" })).status).toBe(200);
    expect(a.operacao.pedidos.at(-1)).toMatchObject({ origem: "admin:whatsapp-teste", destino: { tipo: "teste" } });
    expect((await testar({ destino: GRUPO, texto: "senha: boi123" })).status).toBe(409);
  });
});
