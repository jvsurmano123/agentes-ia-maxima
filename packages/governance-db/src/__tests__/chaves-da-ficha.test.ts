import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { InMemoryGovernanceStore } from "../index.js";

it("chaves reservadas da Ficha não entram nem mudam por criação ou edição da Organização", async () => {
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex") });
  const { id, parametrosMetodologia } = await store.createOrganizacao({
    slug: `ficha-${randomUUID().slice(0, 8)}`,
    nome: "Fazenda de teste",
    tipo: "cliente",
    parametrosMetodologia: { meta: 1, envio: { modo: "aplicar" }, liberacao: { ligada: true } },
  });
  expect(parametrosMetodologia).toEqual({ meta: 1 });
  const depois = await store.updateOrganizacao(id, { parametrosMetodologia: { meta: 2, liberacao: { ligada: true } } });
  expect(depois.parametrosMetodologia).toEqual({ meta: 2 });
});
