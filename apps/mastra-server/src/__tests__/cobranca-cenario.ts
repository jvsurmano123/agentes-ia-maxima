/** Fazenda fictícia para os testes de cobrança: Bento (vaqueiro) responde a Carla (gerente), que responde a Otto (dono). */
import { randomBytes } from "node:crypto";
import { InMemoryGovernanceStore, type ReciboDeEnvio } from "@maxima/governance-db";
import type { AcaoPlano, PessoaOrganograma } from "@maxima/shared-types";
import { criarPlano, executarCobrancaPlanos, listarPlanos, type CobrancaInput } from "../metodologia/index.js";
import { aplicarPessoa } from "../metodologia/ficha.js";
import { CREDENCIAL, porteiroFalso, type EnviadaPeloFalso } from "./cobranca-porteiro-falso.js";

/** Meio-dia UTC = 9h em São Paulo. 18/12/2026 é sexta. */
export const dia = (d: number, hora = 12) => new Date(Date.UTC(2026, 11, d, hora));
export const autor = { correlationId: "teste", userId: null, agentId: null, nome: "Teste" };

export async function cenario() {
  let relogio = dia(18);
  const store = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now: () => relogio });
  const org = (await store.createOrganizacao({ slug: "fazenda", nome: "Fazenda Teste", tipo: "cliente" })).id;
  await store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, "00000000-0000-4000-8000-0000000000aa");
  let fone = 0;
  const usuario = async (nome: string) => (await store.createUsuario(org, { nome, telefoneWhatsapp: `55000${String(++fone).padStart(8, "0")}` })).id;
  const noOrganograma = async (pessoa: Partial<PessoaOrganograma> & Pick<PessoaOrganograma, "cargo" | "nome">) => {
    const atual = (await store.getOrganizacao(org))!.parametrosMetodologia;
    await store.updateOrganizacao(org, { parametrosMetodologia: aplicarPessoa(atual, { responsabilidades: [], falaComIa: true, ...pessoa }).parametros });
  };
  const otto = await usuario("Otto Dono");
  const carla = await usuario("Carla Gerente");
  const bento = await usuario("Bento Vaqueiro");
  await noOrganograma({ cargo: "Dono", nome: "Otto Dono", usuarioId: otto });
  await noOrganograma({ cargo: "Gerente", nome: "Carla Gerente", usuarioId: carla, reportaA: "Dono" });
  await noOrganograma({ cargo: "Vaqueiro", nome: "Bento Vaqueiro", usuarioId: bento, reportaA: "Gerente" });

  const criar = (acoes: Array<Pick<AcaoPlano, "oQue" | "quem"> & Partial<AcaoPlano>>) =>
    criarPlano(store, org, { titulo: "Bebedouros", problema: "Meta não atingida", acoes: acoes.map((a) => ({ quando: "2026-12-18", prioridade: "alta" as const, ...a })) }, autor, dia(18));
  const doBento = { nome: "Bento Vaqueiro", usuarioId: bento };

  let canal: ((m: EnviadaPeloFalso) => Promise<void> | void) | undefined;
  const recibos: ReciboDeEnvio[] = [];
  const falso = porteiroFalso(store, {
    agora: () => relogio,
    canal: (m) => canal?.(m),
    aposConcluir: async (m) => {
      for (const r of recibos.filter((x) => x.sessao === m.sessao && x.providerMessageId === m.providerMessageId)) await store.envios.registrarRecibo(r);
    },
  });
  const cobrar = (extra: Partial<CobrancaInput> & { autorizar?: () => Promise<boolean>; mostrar?: (m: { chatId: string; text: string }) => Promise<void> } = {}) => {
    const { autorizar, mostrar, ...input } = extra;
    return executarCobrancaPlanos(
      { store, porteiro: falso.porteiro, ...(autorizar ? { autorizar } : {}), ...(mostrar ? { mostrar } : {}) },
      { organizationId: org, correlationId: "c", userId: "00000000-0000-4000-8000-00000000c120", agentId: "agente", agora: relogio, sessionId: "s", origem: "cobranca:teste", ...input },
    );
  };
  return {
    store, org, otto, carla, bento, doBento, usuario, noOrganograma, criar, cobrar, falso,
    enviadas: falso.enviadas,
    recibos,
    agora: () => relogio,
    as: (d: Date) => void (relogio = d),
    noCanal: (f: typeof canal) => void (canal = f),
    /** Mesmo contrato de `criarRecibos().receber`, do porteiro. */
    receber: async (r: ReciboDeEnvio) => {
      const achado = await store.envios.registrarRecibo(r);
      if (achado) return achado;
      recibos.push(r);
      return store.envios.registrarRecibo(r);
    },
    cobrancas: () => store.acoes.listarCobrancas(org, {}),
    noRetrato: async () => (await listarPlanos(store, org)).flatMap((p) => p.acoes.flatMap((a) => a.cobrancas)),
    credencial: CREDENCIAL,
  };
}
export type Cenario = Awaited<ReturnType<typeof cenario>>;
