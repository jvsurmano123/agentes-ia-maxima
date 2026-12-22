/**
 * Mudança de acesso vale na requisição seguinte em qualquer instância (ADR-0023): duas instâncias
 * (app e manager próprios) sobre os mesmos dados; a mudança entra por uma e é cobrada na outra. No
 * Postgres, cada instância tem o próprio store e o próprio pool, como em dois processos.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import type { GovernanceStore } from "@maxima/governance-db";
import { criarInstancia, criarOperador, emCadaStore, pedir, semearOrganizacoes, type Instancia, type OperadorTeste } from "./autorizacao-harness.js";

emCadaStore("Acesso do operador entre instâncias", (novoAmbiente) => {
  let store: GovernanceStore;
  let a: Instancia;
  let b: Instancia;
  let orgs: { maxima: string; agua: string; luzia: string };
  let admin: OperadorTeste;

  beforeEach(async () => {
    const { stores } = await novoAmbiente();
    store = stores[0];
    a = await criarInstancia(store);
    orgs = await semearOrganizacoes(a, store);
    b = await criarInstancia(stores[1]);
    admin = await criarOperador(store, orgs.maxima, 4);
  }, 60_000);
  afterEach(async () => {
    await a?.runtime.stop();
    await b?.runtime.stop();
  });

  const org = (id: string, resto: string) => `/api/admin/organizacoes/${id}${resto}`;
  let n = 0;
  /** Escrita I4 (nível interno). */
  const criarPapel = (i: Instancia, login: string) =>
    pedir(i.app, login, "POST", org(orgs.maxima, "/papeis"), { nome: `Papel de teste ${++n}`, nivelPermissao: 0 });
  /** Escrita O3 (Carteira). */
  const criarUnidade = (i: Instancia, login: string) =>
    pedir(i.app, login, "POST", org(orgs.agua, "/unidades"), { nome: `Unidade ${++n}`, tipo: "fazenda" });

  const mudancas: Array<[string, (alvo: OperadorTeste) => [metodo: string, rota: string, corpo?: unknown]]> = [
    ["desativar o usuário", (u) => ["PUT", `/usuarios/${u.id}`, { ativo: false }]],
    ["excluir o usuário", (u) => ["DELETE", `/usuarios/${u.id}`]],
    ["desvincular o login", (u) => ["PUT", `/usuarios/${u.id}`, { authUserId: null }]],
    ["baixar o Nível do papel", (u) => ["PUT", `/papeis/${u.papelId}`, { nivelPermissao: 3 }]],
    ["tirar o papel do usuário", (u) => ["DELETE", `/usuarios/${u.id}/papeis/${u.papelId}`]],
  ];
  it.each(mudancas)("%s numa instância vale na requisição seguinte da outra e da mesma", async (_nome, mudar) => {
    const alvo = await criarOperador(store, orgs.maxima, 4);
    expect((await criarPapel(a, alvo.login)).status).toBe(201);
    expect((await criarPapel(b, alvo.login)).status).toBe(201);
    const [metodo, rota, corpo] = mudar(alvo);
    expect((await pedir(a.app, admin.login, metodo, org(orgs.maxima, rota), corpo)).status).toBe(200);
    const antes = await store.listPapeis(orgs.maxima);
    expect((await criarPapel(b, alvo.login)).status).toBe(403);
    expect((await criarPapel(a, alvo.login)).status).toBe(403);
    expect(await store.listPapeis(orgs.maxima)).toEqual(antes);
  });

  it.each([
    ["excluir a Carteira", "DELETE", undefined],
    ["baixar o Nível da Carteira", "PUT", { nivelPermissao: 2 }],
  ] as const)("%s vale na requisição seguinte da outra instância", async (_nome, metodo, corpo) => {
    const alvo = await criarOperador(store, orgs.maxima, 1, { [orgs.agua]: 3 });
    expect((await criarUnidade(b, alvo.login)).status).toBe(201);
    const carteira = (await store.listCarteirasDaOrg(orgs.maxima)).find((c) => c.usuarioId === alvo.id)!;
    expect((await pedir(a.app, admin.login, metodo, org(orgs.maxima, `/carteiras/${carteira.id}`), corpo)).status).toBe(200);
    const antes = await store.listUnidades(orgs.agua);
    expect((await criarUnidade(b, alvo.login)).status).toBe(403);
    expect(await store.listUnidades(orgs.agua)).toEqual(antes);
  });

  it("acesso concedido numa instância também vale na requisição seguinte da outra", async () => {
    const alvo = await criarOperador(store, orgs.maxima, 3);
    expect((await criarPapel(b, alvo.login)).status).toBe(403);
    expect((await pedir(a.app, admin.login, "PUT", org(orgs.maxima, `/papeis/${alvo.papelId}`), { nivelPermissao: 4 })).status).toBe(200);
    expect((await criarPapel(b, alvo.login)).status).toBe(201);
  });
});
