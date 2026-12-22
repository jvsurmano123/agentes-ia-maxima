/** Fazenda fictícia para os testes de cobrança: Bento (vaqueiro) responde a Carla (gerente), que responde a Otto (dono). */
import { randomBytes } from "node:crypto";
import { InMemoryGovernanceStore, type GovernanceStore } from "@maxima/governance-db";
import type { AcaoPlano, PessoaOrganograma } from "@maxima/shared-types";
import { criarPlano, executarCobrancaPlanos, listarPlanos, type CobrancaInput } from "../metodologia/index.js";
import { aplicarPessoa } from "../metodologia/ficha.js";
import { portaDeTeste, type EnviadaNoTeste } from "./cobranca-porta.js";

/** Meio-dia UTC = 9h em São Paulo. 18/12/2026 é sexta. */
export const dia = (d: number, hora = 12) => new Date(Date.UTC(2026, 11, d, hora));
export const autor = { correlationId: "teste", userId: null, agentId: null, nome: "Teste" };

let relogio = dia(18);
/** O relógio do cenário, para o store que nasce fora dele (`emCadaStore`). */
export const now = () => relogio;

export async function cenario(store: GovernanceStore = new InMemoryGovernanceStore({ vaultKey: randomBytes(32).toString("hex"), now })) {
  relogio = dia(18);
  const org = (await store.createOrganizacao({ slug: "fazenda", nome: "Fazenda Teste", tipo: "cliente" })).id;
  await store.envios.definirConfiguracaoEnvio(org, { modo: "aplicar" }, "00000000-0000-4000-8000-0000000000aa");
  let fone = 0;
  const pessoas: Record<string, string> = {};
  const usuario = async (nome: string) => {
    const telefone = `55000${String(++fone).padStart(8, "0")}`;
    return (pessoas[`${telefone}@c.us`] = (await store.createUsuario(org, { nome, telefoneWhatsapp: telefone })).id);
  };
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

  let canal: ((m: EnviadaNoTeste) => Promise<void> | void) | undefined;
  const porta = await portaDeTeste(store, { agora: () => relogio, canal: (m) => canal?.(m) });
  const cobrar = (extra: Partial<CobrancaInput> & { autorizar?: () => Promise<boolean>; mostrar?: (m: { chatId: string; text: string }) => Promise<void> } = {}) => {
    const { autorizar, mostrar, ...input } = extra;
    return executarCobrancaPlanos(
      { store, porteiro: porta.porteiro, ...(autorizar ? { autorizar } : {}), ...(mostrar ? { mostrar } : {}) },
      { organizationId: org, correlationId: "c", userId: "00000000-0000-4000-8000-00000000c120", agentId: "agente", agora: relogio, sessionId: "s", origem: "cobranca:teste", ...input },
    );
  };
  return {
    store, org, otto, carla, bento, doBento, usuario, noOrganograma, criar, cobrar, porta,
    enviadas: porta.enviadas,
    /** Quem recebeu, na ordem. */
    paraQuem: () => porta.enviadas.map((m) => pessoas[m.chatId]),
    agora: () => relogio,
    as: (d: Date) => void (relogio = d),
    noCanal: (f: typeof canal) => void (canal = f),
    receber: porta.receber,
    cobrancas: () => store.acoes.listarCobrancas(org, {}),
    noRetrato: async () => (await listarPlanos(store, org)).flatMap((p) => p.acoes.flatMap((a) => a.cobrancas)),
    credencial: porta.credencial,
  };
}
export type Cenario = Awaited<ReturnType<typeof cenario>>;
