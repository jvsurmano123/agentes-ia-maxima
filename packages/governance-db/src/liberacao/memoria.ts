import { randomUUID } from "node:crypto";
import type { NivelPermissao } from "@maxima/shared-types";
import type { ContextoMemoria } from "../contexto.js";
import { GovernanceError, assertUuid, maxNivelDosPapeis } from "../rules.js";
import type { AppendAuditLogInput, TelaVermelhaRecord } from "../types.js";
import { type Efeito, Folha, type Livro, type Motor } from "./livro.js";
import { REUSO_CODIGO_MS, gerarCodigo, lerConfig, normalizarCodigo, somar, telefoneCanonico } from "./regras.js";
import type { Aviso, Espera, Execucao, Mudanca, Pedido, PessoaRelida, RefPessoa, Tentativa } from "./tipos.js";

interface Dados {
  pedidos: Map<string, Pedido>;
  esperas: Map<string, Espera>;
  execucoes: Map<string, Execucao>;
  avisos: Map<string, Aviso>;
  tentativas: Map<string, Tentativa>;
  mudancas: Map<string, Mudanca>;
}
const novosDados = (): Dados => ({
  pedidos: new Map(),
  esperas: new Map(),
  execucoes: new Map(),
  avisos: new Map(),
  tentativas: new Map(),
  mudancas: new Map(),
});

/** A trava antiga continua listando o pedido, sem código, responsáveis nem apresentação. */
const comoTela = (p: Pedido, agora: Date): TelaVermelhaRecord => ({
  id: p.id,
  organizationId: p.organizationId,
  workflowRunId: p.workflowRunId,
  agentId: p.agentId,
  sopId: p.sopId,
  motivo: p.motivo,
  acaoIrreversivel: p.acaoIrreversivel,
  resumo: p.resumo,
  payloadExecutor: p.payload,
  parecerAuditor: p.parecerAuditor,
  status: p.status,
  requiredApprovers: p.liberacoesExigidas,
  minNivelAprovador: nivelMinimo(p),
  aprovacoes: p.aprovacoes,
  criadoEm: p.criadoEm.toISOString(),
  atualizadoEm: agora.toISOString(),
  payloadHash: p.payloadHash,
});

export const nivelMinimo = (p: Pedido): NivelPermissao =>
  p.responsaveis.filter((r) => r.fase === p.fase).reduce<NivelPermissao>((min, r) => (r.nivelMinimo < min ? r.nivelMinimo : min), 4);

export function motorMemoria(ctx: ContextoMemoria): Motor {
  const porOrg = new Map<string, Dados>();
  const vazio = novosDados();
  const dados = (org: string): Dados => {
    assertUuid(org, "organizationId");
    if (!ctx.organizacao(org)) return vazio;
    if (!porOrg.has(org)) porOrg.set(org, novosDados());
    return porOrg.get(org)!;
  };
  const existentes = () => ctx.organizacoes().map((o) => o.id);
  const copias = <T>(m: Map<string, T>): T[] => [...m.values()].map((v) => structuredClone(v));

  function reler(ref: RefPessoa, alvo: string): PessoaRelida | undefined {
    const org = ctx.organizacao(ref.organizationId);
    const bucket = ctx.ler(ref.organizationId);
    const u = bucket.usuarios.get(ref.usuarioId);
    if (!org || !u) return undefined;
    const papeis = [...bucket.usuarioPapeis.values()].filter((up) => up.usuarioId === u.id).map((up) => bucket.papeis.get(up.papelId)!);
    const nivelProprio = maxNivelDosPapeis(papeis);
    const interna = org.tipo === "interna";
    const carteira = [...bucket.carteiras.values()].find((c) => c.usuarioId === u.id && c.targetOrganizationId === alvo);
    const vinculo = ref.organizationId === alvo ? nivelProprio : interna ? (carteira?.nivelPermissao ?? null) : null;
    return {
      ...ref,
      ativa: u.ativo && org.ativa,
      interna,
      nivel: ctx.organizacao(alvo)?.ativa ? vinculo : null,
      nivelProprio,
      telefone: u.telefoneWhatsapp,
      email: u.email,
      telefoneVerificado: u.telefoneVerificado ?? null,
      elegivelEm: u.elegivelEm ? new Date(u.elegivelEm) : null,
    };
  }

  function sortearCodigo(org: string, agora: Date): string {
    const abertos = new Set(existentes().flatMap((o) => [...dados(o).pedidos.values()].filter((p) => p.status === "aberta").map((p) => p.codigo)));
    const recentes = new Set(
      [...dados(org).pedidos.values()].filter((p) => somar(p.expiraEm, REUSO_CODIGO_MS) > agora).map((p) => p.codigo),
    );
    for (let i = 0; i < 5; i++) {
      const codigo = gerarCodigo();
      if (!abertos.has(codigo) && !recentes.has(codigo)) return codigo;
    }
    throw new GovernanceError("CONFLITO", "Não foi possível gerar o código do pedido. Tente de novo.");
  }

  function aplicar(org: string, e: Efeito): void {
    if (e.tipo === "configuracao") {
      ctx.gravarChaveDaFicha(org, "liberacao", e.valor);
      return;
    }
    const bucket = ctx.escrever(org);
    if (e.tipo === "usuario") {
      const { telefoneVerificadoEm, elegivelEm, ...campos } = e.campos;
      bucket.usuarios.set(e.usuarioId, {
        ...bucket.usuarios.get(e.usuarioId)!,
        ...campos,
        telefoneVerificadoEm: telefoneVerificadoEm?.toISOString() ?? null,
        elegivelEm: elegivelEm?.toISOString() ?? null,
      });
    } else if (e.tipo === "papel") {
      const ja = [...bucket.usuarioPapeis.values()].some((up) => up.usuarioId === e.usuarioId && up.papelId === e.papelId);
      const id = randomUUID();
      if (!ja) bucket.usuarioPapeis.set(id, { id, organizationId: org, usuarioId: e.usuarioId, papelId: e.papelId });
    } else {
      const atual = [...bucket.carteiras.values()].find((c) => c.usuarioId === e.usuarioId && c.targetOrganizationId === e.carteiraDe);
      const id = atual?.id ?? randomUUID();
      bucket.carteiras.set(id, { id, organizationId: org, usuarioId: e.usuarioId, targetOrganizationId: e.carteiraDe, nivelPermissao: 4 });
    }
  }

  function gravar<T extends { id: string }>(mapa: Map<string, T>, folha: Folha<T>): void {
    for (const linha of [...folha.alteradas(), ...folha.incluidas()]) mapa.set(linha.id, structuredClone(linha));
  }

  return {
    agora: () => ctx.now(),

    async rodar(org, alcance, operacao) {
      const d = dados(org);
      const registro = ctx.organizacao(org);
      const agora = ctx.now();
      const efeitos: Efeito[] = [];
      const eventos: AppendAuditLogInput[] = [];
      const alvoTelefone = alcance.telefone && telefoneCanonico(alcance.telefone);
      const livro: Livro = {
        organizationId: org,
        agora,
        organizacao: registro && { interna: registro.tipo === "interna" },
        config: lerConfig(registro?.parametrosMetodologia),
        pedidos: new Folha(copias(d.pedidos)),
        esperas: new Folha(copias(d.esperas)),
        execucoes: new Folha(copias(d.execucoes)),
        avisos: new Folha(copias(d.avisos)),
        tentativas: new Folha(copias(d.tentativas)),
        mudancas: new Folha(copias(d.mudancas)),
        papeisNivel4: new Set([...ctx.ler(org).papeis.values()].filter((p) => p.nivelPermissao === 4).map((p) => p.id)),
        donosDoTelefone: alvoTelefone
          ? existentes().flatMap((o) =>
              [...ctx.ler(o).usuarios.values()]
                .filter((u) => telefoneCanonico(u.telefoneWhatsapp) === alvoTelefone)
                .map((u) => ({ organizationId: o, usuarioId: u.id })),
            )
          : [],
        pessoa: (ref) => reler(ref, org),
        efeito: (e) => efeitos.push(e),
        auditar: (e) => eventos.push(e),
      };
      const saida = operacao(livro);

      for (const p of livro.pedidos.incluidas()) p.codigo = sortearCodigo(org, agora);
      gravar(d.pedidos, livro.pedidos);
      gravar(d.esperas, livro.esperas);
      gravar(d.execucoes, livro.execucoes);
      gravar(d.avisos, livro.avisos);
      gravar(d.tentativas, livro.tentativas);
      gravar(d.mudancas, livro.mudancas);
      for (const p of [...livro.pedidos.alteradas(), ...livro.pedidos.incluidas()]) {
        ctx.escrever(org).telas.set(p.id, structuredClone(comoTela(p, agora)));
      }
      for (const e of efeitos) aplicar(org, e);
      for (const e of eventos) ctx.audit(org, e);
      return structuredClone(saida);
    },

    async lerConfiguracao(org) {
      return lerConfig(ctx.organizacao(org)?.parametrosMetodologia);
    },

    async organizacoesDaPessoa(pessoa) {
      const carteira = [...ctx.ler(pessoa.organizationId).carteiras.values()].filter((c) => c.usuarioId === pessoa.usuarioId);
      return [pessoa.organizationId, ...carteira.map((c) => c.targetOrganizationId)];
    },

    async acharCodigo(organizacoes, codigo) {
      const alvo = normalizarCodigo(codigo);
      const [achado] = organizacoes
        .flatMap((o) => [...dados(o).pedidos.values()].filter((p) => p.codigo === alvo))
        .sort(maisAtual);
      return achado ? { organizationId: achado.organizationId, pedidoId: achado.id } : null;
    },

    async esperasDaPessoa(pessoa, tipo) {
      return existentes()
        .flatMap((o) => copias(dados(o).esperas))
        .filter(
          (e) => e.pessoaId === pessoa.usuarioId && e.pessoaOrganizationId === pessoa.organizationId && e.tipo === tipo && !e.encerradaEm,
        );
    },

    async mudancasDoTelefone(telefone) {
      const alvo = telefoneCanonico(telefone);
      return existentes()
        .flatMap((o) => [...dados(o).mudancas.values()])
        .filter((m) => m.situacao === "aguardando_posse" && m.telefoneNovo === alvo)
        .map((m) => ({ organizationId: m.organizationId, mudancaId: m.id }));
    },

    async consultar(org, filtro) {
      const d = dados(org);
      return copias(d.pedidos)
        .filter((p) => (!filtro.pedidoId || p.id === filtro.pedidoId) && (!filtro.status || p.status === filtro.status))
        .reverse()
        .slice(0, filtro.limite ?? 100)
        .map((pedido) => ({
          pedido,
          execucao: copias(d.execucoes).find((e) => e.pedidoId === pedido.id) ?? null,
          avisos: copias(d.avisos).filter((a) => a.pedidoId === pedido.id),
        }));
    },

    async consultarMudancas(org) {
      return copias(dados(org).mudancas).sort((a, b) => b.criadaEm.getTime() - a.criadaEm.getTime() || (a.id < b.id ? 1 : -1));
    },
  };
}

/** Aberto primeiro; entre encerrados, o de prazo mais recente. */
export const maisAtual = (a: Pick<Pedido, "status" | "expiraEm">, b: Pick<Pedido, "status" | "expiraEm">): number =>
  Number(b.status === "aberta") - Number(a.status === "aberta") || b.expiraEm.getTime() - a.expiraEm.getTime();
