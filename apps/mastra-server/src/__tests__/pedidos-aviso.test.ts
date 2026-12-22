/** Aviso de Pedido de Agente pela porta: destino pelo cadastro e "Avisar de novo" sem mandar duas vezes. */
import { beforeEach, expect, it } from "vitest";
import type { DynamicAgentManager } from "../agents/dynamic-manager.js";
import { atualizarPedido, reenviarAviso, type PedidosDeps } from "../agents/pedidos-agente.js";
import { emCadaStore } from "./autorizacao-harness.js";
import { criarAmbiente, erroHttp, MEIO_DIA, MIN, NOITE, novoTelefone, sempre, SETE_DA_MANHA, type AmbienteDaPorta } from "./porteiro-ambiente.js";

const manager = {
  autorizarAcaoStudio: async () => ({ atorUserId: null }),
  getCatalog: async () => ({ byId: new Map() }),
} as unknown as DynamicAgentManager;

emCadaStore("aviso de Pedido de Agente", (novoAmbiente) => {
  let f: AmbienteDaPorta;
  let deps: PedidosDeps;
  beforeEach(async () => {
    f = await criarAmbiente((await novoAmbiente()).stores);
    deps = { store: f.store, manager, porteiro: f.porta, now: () => f.relogio.agora };
  });
  const as = (d: Date) => void (f.relogio.agora = d);
  const depoisDe = (minutos: number) => as(new Date(MEIO_DIA.getTime() + minutos * MIN));

  type Novo = Parameters<AmbienteDaPorta["store"]["criarPedidoAgente"]>[1];
  const novo = async (extra: Partial<Novo> = {}) =>
    (await f.store.criarPedidoAgente(f.org.id, { descricao: "Agente para vacinas", canal: "whatsapp_dm", solicitanteUsuarioId: f.ana.id, solicitanteNome: "Ana", solicitanteTelefone: f.ana.telefone, ...extra })).id;
  const concluir = (id: string) => atualizarPedido(deps, f.org.id, id, { status: "recusado", motivo: "Já existe um para isso" }, null);
  const avisarDeNovo = (id: string) => reenviarAviso(deps, f.org.id, id, null);

  it("no grupo de origem, marca quem pediu pelo telefone do cadastro", async () => {
    const grupo = await f.grupo();
    const id = await novo({ canal: "whatsapp_group", chatId: grupo.wahaGroupId, solicitanteTelefone: novoTelefone() });
    expect(await concluir(id)).toMatchObject({ aviso: "enviado", avisoMotivo: null, pedido: { avisoStatus: "enviado", avisoEm: MEIO_DIA.toISOString() } });
    expect(f.enviadas()).toMatchObject([{ chatId: grupo.wahaGroupId, mentions: [f.ana.telefone] }]);
    expect(f.enviadas()[0]!.text).toMatch(new RegExp(`^@${f.ana.telefone}, aqui é o Max`));
    expect(await f.linhas()).toMatchObject([{ classe: "aviso_sistema", origem: `pedido-agente:${id}`, destinoTipo: "grupo", referencia: { pedidoAgenteId: id } }]);
    await expect(avisarDeNovo(id)).rejects.toMatchObject({ code: "CONFLITO" });
  });

  it("o grupo passou a ser de outra Organização: o aviso vai no privado e o grupo não recebe nada", async () => {
    const grupo = await f.grupo();
    const doGrupo = { canal: "whatsapp_group", chatId: grupo.wahaGroupId } as const;
    const [comCadastro, semCadastro] = [await novo(doGrupo), await novo({ ...doGrupo, descricao: "Agente para pasto", solicitanteUsuarioId: null, solicitanteTelefone: novoTelefone() })];
    await f.store.deleteGrupoWhatsapp(f.org.id, grupo.id);
    await f.store.registrarGrupoWhatsapp(f.outra.id, { wahaGroupId: grupo.wahaGroupId, nome: "Compras", sessionId: f.sessaoDaOutra, todasAreas: true });
    expect(await concluir(comCadastro)).toMatchObject({ aviso: "enviado" });
    expect(await concluir(semCadastro)).toMatchObject({ aviso: "pendente", avisoMotivo: expect.stringContaining("não tem cadastro") });
    expect(f.enviadas().map((m) => m.chatId)).toEqual([f.ana.chat]);
  });

  it("dado sensível no pedido: vai no privado, não no grupo", async () => {
    const grupo = await f.grupo();
    const id = await novo({ canal: "whatsapp_group", chatId: grupo.wahaGroupId, descricao: "Agente que use a senha: porteira" });
    expect(await concluir(id)).toMatchObject({ aviso: "enviado" });
    expect(f.enviadas().map((m) => m.chatId)).toEqual([f.ana.chat]);
    const semCadastro = await novo({ canal: "whatsapp_group", chatId: grupo.wahaGroupId, descricao: "Agente que use a senha: porteira", solicitanteUsuarioId: null, solicitanteTelefone: novoTelefone() });
    expect(await concluir(semCadastro)).toMatchObject({ aviso: "pendente", avisoMotivo: expect.stringContaining("não tem cadastro") });
    expect(f.enviadas()).toHaveLength(1);
  });

  it("quem é da Máxima e pediu por uma fazenda da Carteira recebe no privado dele", async () => {
    const consultor = await f.pessoa("Consultor", 2, f.interna);
    await f.store.createCarteira(f.interna.id, { usuarioId: consultor.id, targetOrganizationId: f.org.id, nivelPermissao: 2 });
    expect(await concluir(await novo({ solicitanteUsuarioId: consultor.id, solicitanteTelefone: consultor.telefone }))).toMatchObject({ aviso: "enviado" });
    expect(f.enviadas().map((m) => m.chatId)).toEqual([consultor.chat]);
  });

  it("sem cadastro, de outra fazenda ou com o número já de outra pessoa: nada sai", async () => {
    const deOutra = await f.pessoa("Rui", 2, f.outra);
    const bia = await f.pessoa("Bia");
    const casos: Partial<Novo>[] = [
      { solicitanteUsuarioId: null, solicitanteTelefone: novoTelefone() },
      { solicitanteUsuarioId: null, solicitanteTelefone: null },
      { solicitanteUsuarioId: deOutra.id, solicitanteTelefone: deOutra.telefone },
      { solicitanteUsuarioId: deOutra.id, solicitanteTelefone: bia.telefone },
    ];
    for (const caso of casos) {
      const r = await concluir(await novo(caso));
      expect(r).toMatchObject({ aviso: "pendente", pedido: { avisoStatus: "pendente", avisoEm: null } });
      expect(r.avisoMotivo).toContain("cadastro");
    }
    expect(f.enviadas()).toEqual([]);
  });

  it("fora do horário: diz que vai sair; depois que saiu, avisar de novo só confirma", async () => {
    await f.aplicar();
    as(NOITE);
    const [um, dois] = [await novo(), await novo({ descricao: "Agente para pasto" })];
    for (const id of [um, dois]) {
      expect(await concluir(id)).toMatchObject({ aviso: "pendente", avisoMotivo: "O aviso vai sair no horário permitido.", pedido: { avisoStatus: "pendente", avisoEm: null } });
    }
    expect(await avisarDeNovo(um)).toMatchObject({ aviso: "pendente", avisoMotivo: "O aviso vai sair no horário permitido." });
    expect(f.enviadas()).toEqual([]);

    // As duas saem juntas, numa mensagem só.
    as(SETE_DA_MANHA);
    await f.porta.sairAdiadas(f.org.id, sempre);
    expect(f.enviadas()).toHaveLength(1);
    as(new Date(SETE_DA_MANHA.getTime() + 30 * MIN));
    for (const id of [um, dois]) {
      expect(await avisarDeNovo(id)).toMatchObject({ aviso: "enviado", pedido: { avisoStatus: "enviado", avisoEm: SETE_DA_MANHA.toISOString() } });
    }
    expect(f.enviadas()).toHaveLength(1);
  });

  it("na dúvida, avisar de novo nunca repete", async () => {
    const id = await novo();
    f.driver.failNextSend(new Error("tempo esgotado"));
    for (const minutos of [0, 10, 60]) {
      depoisDe(minutos);
      expect(minutos === 0 ? await concluir(id) : await avisarDeNovo(id)).toMatchObject({ aviso: "pendente", avisoMotivo: expect.stringContaining("pode ter saído") });
    }
    expect(f.enviadas()).toEqual([]);
    expect(await f.linhas()).toHaveLength(1);
  });

  it("recusa certa: espera a repetição marcada; esgotada, avisar de novo faz uma tentativa nova", async () => {
    const id = await novo();
    f.driver.failNextSend(erroHttp(422));
    expect(await concluir(id)).toMatchObject({ aviso: "pendente", avisoMotivo: expect.stringContaining("tenta de novo") });
    expect(await avisarDeNovo(id)).toMatchObject({ aviso: "pendente", avisoMotivo: expect.stringContaining("tenta de novo") });
    expect(await f.linhas()).toHaveLength(1);
    for (const minutos of [6, 12]) {
      depoisDe(minutos);
      f.driver.failNextSend(erroHttp(422));
      await avisarDeNovo(id);
    }
    expect(await f.linhas()).toMatchObject([{ entrega: "falhou", tentativas: 3, proximaTentativaEm: null }]);
    expect(await avisarDeNovo(id)).toMatchObject({ aviso: "enviado" });
    expect(await f.linhas()).toHaveLength(2);
    expect(f.enviadas()).toHaveLength(1);
  });

  it("quem pediu para parar não recebe; se voltar, avisar de novo manda uma vez", async () => {
    const id = await novo();
    await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "parar", MEIO_DIA);
    expect(await concluir(id)).toMatchObject({ aviso: "pendente", avisoMotivo: "O aviso não saiu. A pessoa pediu para parar." });
    depoisDe(10);
    await f.store.envios.aplicarPreferencia(f.org.id, f.ana.id, "voltar", f.relogio.agora);
    const rs = await Promise.all([avisarDeNovo(id), avisarDeNovo(id)]);
    expect(rs.map((r) => r.aviso)).toContain("enviado");
    expect(f.enviadas()).toHaveLength(1);
  });
});
