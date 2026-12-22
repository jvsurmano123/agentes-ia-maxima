/** Negativas e atendimento que a matriz de níveis não cobre (ADR-0023). */
import { randomUUID } from "node:crypto";
import type { GovernanceStore } from "@maxima/governance-db";
import { afterAll, beforeAll, expect, it } from "vitest";
import { criarInstancia, criarOperador, emCadaStore, pedir, semearOrganizacoes, type Instancia } from "./autorizacao-harness.js";

emCadaStore("negativas e atendimento", (novoAmbiente) => {
  let store: GovernanceStore;
  let instancia: Instancia;
  let orgs: { maxima: string; agua: string; luzia: string };

  beforeAll(async () => {
    store = (await novoAmbiente()).stores[0];
    instancia = await criarInstancia(store);
    orgs = await semearOrganizacoes(instancia, store);
  });
  afterAll(() => instancia.runtime.stop());

  const negativas = async () =>
    (await store.listAuditLogs(orgs.maxima, { eventType: "admin.autorizacao_nivel", limit: 500 })).map((l) => l.payload).filter((p) => p.decisao === "negado");

  it("operador desativado, de cliente ou login sem usuário: 403, nada gravado e negativa na trilha da Máxima", async () => {
    const inativo = await criarOperador(store, orgs.maxima, 4);
    await store.updateUsuario(orgs.maxima, inativo.id, { ativo: false });
    const deCliente = await criarOperador(store, orgs.agua, 4);
    const antes = await store.listPapeis(orgs.maxima);
    const rota = `/api/admin/organizacoes/${orgs.maxima}/papeis`;
    for (const [login, esperado] of [
      [inativo.login, { motivo: "operador_inativo_ou_de_fora", operadorId: inativo.id }],
      [deCliente.login, { motivo: "operador_inativo_ou_de_fora", operadorId: deCliente.id }],
      [randomUUID(), { motivo: "login_sem_usuario" }],
    ] as const) {
      const total = (await negativas()).length;
      expect((await pedir(instancia.app, login, "POST", rota, { nome: "Papel", nivelPermissao: 4 })).status).toBe(403);
      const depois = await negativas();
      expect(depois).toHaveLength(total + 1);
      expect(depois).toContainEqual(expect.objectContaining({ ...esperado, metodo: "POST", rota }));
      // O login recebido não vai para a trilha.
      expect(JSON.stringify(depois)).not.toContain(login);
    }
    expect(await store.listPapeis(orgs.maxima)).toEqual(antes);
  });

  it("papel recortado por Unidade continua atendendo as conversas da Máxima, e só elas", async () => {
    const unidade = await store.createUnidade(orgs.maxima, { nome: "Sede de teste", tipo: "filial" });
    const pessoa = await criarOperador(store, orgs.maxima, 0);
    const conversa = async (org: string) =>
      (await store.registrarMensagemWhatsapp(org, { sessionName: "numero-teste", chatId: "5500099999999@s.whatsapp.net", canal: "whatsapp_dm", direcao: "inbound", texto: "Oi" })).conversa.id;
    const alterar = async (org: string, id: string) =>
      (await pedir(instancia.app, pessoa.login, "PATCH", `/api/admin/organizacoes/${org}/whatsapp-conversas/${id}`, { agentePausado: true })).status;
    const [daMaxima, daFazenda] = [await conversa(orgs.maxima), await conversa(orgs.agua)];
    expect(await alterar(orgs.maxima, daMaxima)).toBe(403);
    const papel = await store.createPapel(orgs.maxima, { nome: "Atendimento de teste", nivelPermissao: 2, unidadeIds: [unidade.id] });
    await store.atribuirPapel(orgs.maxima, pessoa.id, papel.id);
    expect(await alterar(orgs.maxima, daMaxima)).toBe(200);
    expect(await alterar(orgs.agua, daFazenda)).toBe(403);
    // O recorte segue valendo para o resto.
    const grupo = await pedir(instancia.app, pessoa.login, "POST", `/api/admin/organizacoes/${orgs.maxima}/grupos`, { nome: "Grupo" });
    expect(grupo.status).toBe(403);
  });
});
