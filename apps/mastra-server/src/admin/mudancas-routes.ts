/** Mudanças de cadastro que exigem dois operadores (ADR-0019 §4): propor, confirmar, cancelar e acompanhar. */
import type { MudancaCadastro, RefPessoa } from "@maxima/governance-db";
import {
  mascararTexto,
  NovaMudancaSchema,
  type ConfirmacaoMudancaResposta,
  type MudancaResumo,
  type PapelResponsavel,
} from "@maxima/shared-types";
import type { Context, Hono } from "hono";
import {
  avisosAoNumeroAntigo,
  confirmarNoCadastro,
  proporNoCadastro,
  type AvisoAoNumeroAntigo,
} from "../liberacao/cadastro.js";
import type { MaximaRuntime } from "../runtime.js";
import { descreverImpedimentos, leitorDePessoas, nomeDoPapel, operadorIdentificado, type OperacaoRoutesDeps } from "./liberacao-routes.js";
import type { BodyReader } from "./product-routes.js";
import { requireLeitura, requireNivel } from "./require-nivel.js";

const reais = (centavos: number): string => (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const SOBRE_O_AVISO: Record<NonNullable<AvisoAoNumeroAntigo>, string> = {
  avisado: "O número antigo foi avisado.",
  incerto: "Não dá para saber se o aviso ao número antigo saiu.",
  nao_avisado: "O número antigo não foi avisado: confirme com a pessoa por outro meio.",
};

export function registerMudancasRoutes(
  admin: Hono,
  runtime: Pick<MaximaRuntime, "store" | "agentManager">,
  body: BodyReader,
  { now, requireOrg, operacao }: OperacaoRoutesDeps,
): void {
  const { store } = runtime;
  const { liberacao } = store;
  const nivelDeps = { store, manager: runtime.agentManager };
  const deps = { store, porteiro: operacao.porteiro, avisos: operacao.avisos };

  /** Monta os resumos de uma Organização com uma leitura por pessoa. */
  async function resumidor(c: Context, orgId: string) {
    const pessoas = leitorDePessoas(store);
    const operador = c.get("operadorResolvido");
    const eu = operador?.tipo === "equipe" && operador.nivelInterno === 4 ? operador.ref.userId : null;
    const organizacoes = await store.listAllOrganizacoes();
    const internas = organizacoes.filter((o) => o.tipo === "interna");
    const papeis = await store.listPapeis(orgId);
    const avisos = await avisosAoNumeroAntigo(store, orgId);

    const nomeDoOperador = async (usuarioId: string): Promise<string> => {
      for (const { id } of internas) {
        const u = await pessoas.usuario({ organizationId: id, usuarioId });
        if (u) return u.nome;
      }
      return "Pessoa excluída";
    };
    const nomes = async (refs: RefPessoa[]) => (await Promise.all(refs.map(pessoas.resumo))).map((p) => p.nome).join(", ") || "ninguém";

    async function oQueMuda(m: MudancaCadastro, nome: string): Promise<string> {
      const email = m.tipo === "nivel4" && m.usuarioId ? (await pessoas.usuario({ organizationId: orgId, usuarioId: m.usuarioId }))?.email : null;
      if (m.tipo === "telefone") return `Número de WhatsApp de ${nome}: passa a ser ${m.telefoneNovo}.`;
      if (m.tipo === "nivel4") {
        const onde = m.carteiraDe
          ? `na Carteira de ${organizacoes.find((o) => o.id === m.carteiraDe)?.nome ?? "Organização excluída"}`
          : `pelo Papel ${papeis.find((p) => p.id === m.papelId)?.nome ?? "excluído"}`;
        // Quem confirma confere de quem é o login que ganha o acesso.
        return `Nível 4 para ${nome} ${onde}. ${email ? `E-mail de login: ${email}.` : "Sem e-mail no cadastro."}`;
      }
      const { responsaveis, limiteCentavos, prazos } = m.configuracao ?? {};
      const partes: string[] = [];
      for (const [papel, refs] of Object.entries(responsaveis ?? {}) as [PapelResponsavel, RefPessoa[]][]) {
        partes.push(`${nomeDoPapel(papel)}: ${await nomes(refs)}`);
      }
      if (limiteCentavos !== undefined) partes.push(`duas pessoas acima de ${reais(limiteCentavos)}`);
      if (prazos) partes.push(`lembrete em ${prazos.lembreteMin} min, superior em ${prazos.subidaMin} min, prazo final em ${prazos.expiracaoMin} min`);
      return `Regras da liberação. ${partes.join("; ")}.`;
    }

    return async (m: MudancaCadastro): Promise<MudancaResumo> => {
      const pessoa = m.usuarioId ? await pessoas.resumo({ organizationId: orgId, usuarioId: m.usuarioId }) : null;
      const aviso = avisos.get(m.id);
      // O prazo do código passa antes de o relógio marcar.
      const venceu = m.situacao === "aguardando_posse" && m.codigoExpiraEm !== null && now() >= m.codigoExpiraEm;
      return {
        id: m.id,
        tipo: m.tipo,
        situacao: venceu ? "expirada" : m.situacao,
        resumo: [await oQueMuda(m, pessoa?.nome ?? ""), `Motivo: ${mascararTexto(m.justificativa)}`, ...(aviso ? [SOBRE_O_AVISO[aviso]] : [])].join("\n"),
        pessoa,
        propostaPor: await nomeDoOperador(m.propostaPor),
        possoConfirmar: m.situacao === "aguardando_confirmacao" && eu !== null && eu !== m.propostaPor,
        confirmadaPor: m.confirmadaPor && (await nomeDoOperador(m.confirmadaPor)),
        criadaEm: m.criadaEm.toISOString(),
        codigoExpiraEm: m.codigoExpiraEm?.toISOString() ?? null,
        valeEm: m.valeEm?.toISOString() ?? null,
      };
    };
  }
  const resumir = async (c: Context, orgId: string, m: MudancaCadastro) => (await resumidor(c, orgId))(m);

  admin.get("/organizacoes/:orgId/mudancas", requireLeitura(nivelDeps, "Listar mudanças de cadastro"), async (c) => {
    const orgId = c.req.param("orgId");
    await requireOrg(orgId);
    const um = await resumidor(c, orgId);
    const mudancas: MudancaResumo[] = [];
    for (const m of await liberacao.listarMudancas(orgId)) mudancas.push(await um(m));
    return c.json({ mudancas });
  });

  admin.post("/organizacoes/:orgId/mudancas", requireNivel(4, nivelDeps, { acao: "Propor mudança de cadastro" }), async (c) => {
    const orgId = c.req.param("orgId");
    const operador = operadorIdentificado(c);
    const entrada = await body(c, NovaMudancaSchema);
    await requireOrg(orgId);
    return c.json(await resumir(c, orgId, await proporNoCadastro(deps, orgId, entrada, operador)), 201);
  });

  admin.post("/organizacoes/:orgId/mudancas/:id/confirmar", requireNivel(4, nivelDeps, { acao: "Confirmar mudança de cadastro" }), async (c) => {
    const orgId = c.req.param("orgId");
    const operador = operadorIdentificado(c);
    await requireOrg(orgId);
    const r = await confirmarNoCadastro(deps, orgId, c.req.param("id"), operador);
    if (!r.ok) {
      const impedimentos = await descreverImpedimentos(leitorDePessoas(store), r.impedimentos);
      return c.json({ error: "CONFLITO", mensagem: "Com estas regras a liberação deixaria de ter quem decida.", impedimentos }, 409);
    }
    const resposta: ConfirmacaoMudancaResposta = {
      mudanca: await resumir(c, orgId, r.mudanca),
      codigoDePosse: r.codigoDePosse,
      pedidosCaidos: r.pedidosCaidos,
    };
    return c.json(resposta);
  });

  admin.post("/organizacoes/:orgId/mudancas/:id/cancelar", requireNivel(4, nivelDeps, { acao: "Cancelar mudança de cadastro" }), async (c) => {
    const orgId = c.req.param("orgId");
    const operador = operadorIdentificado(c);
    await requireOrg(orgId);
    return c.json(await resumir(c, orgId, await liberacao.cancelarMudanca(orgId, c.req.param("id"), operador)));
  });
}
