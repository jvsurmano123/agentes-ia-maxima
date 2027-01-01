import type { ContextoMemoria } from "../contexto.js";
import type { TenantBucket } from "../repository.js";
import type { BancoAcoes, Filtro } from "./index.js";
import { EVENTO_PLANO_ACAO, lerRetrato, type Estado, type RegistrosAcoes, type RetratoPlano, type TabelaAcoes } from "./regras.js";

type Tabelas = { [K in TabelaAcoes]: Map<string, RegistrosAcoes[K]> };
const vazias = (): Tabelas => ({
  acoesDetalhe: new Map(),
  provasAcao: new Map(),
  solicitacoesAcao: new Map(),
  cobrancasAcao: new Map(),
  interacoesPendentes: new Map(),
});

export function bancoMemoria(ctx: ContextoMemoria): BancoAcoes {
  // Presas aos dados da Organização: apagada a Organização, somem junto.
  const porOrganizacao = new WeakMap<Readonly<TenantBucket>, Tabelas>();
  const tabelas = (org: string) => porOrganizacao.get(ctx.ler(org)) ?? vazias();

  const lerPlanos = (org: string, planoIds?: readonly string[]): RetratoPlano[] => {
    const porPlano = new Map<string, Array<{ versao: number; ordem: number; plano: unknown }>>();
    ctx.ler(org).audit.forEach(({ eventType, payload }, ordem) => {
      const { planoId, versao, plano } = payload;
      if (eventType !== EVENTO_PLANO_ACAO || typeof planoId !== "string" || typeof versao !== "number") return;
      if (planoIds && !planoIds.includes(planoId)) return;
      porPlano.set(planoId, [...(porPlano.get(planoId) ?? []), { versao, ordem, plano }]);
    });
    return [...porPlano].flatMap(([planoId, eventos]) => {
      eventos.sort((a, b) => b.versao - a.versao || b.ordem - a.ordem);
      for (const e of eventos) {
        const retrato = lerRetrato(org, planoId, e.versao, e.plano);
        if (retrato) return [structuredClone(retrato)];
      }
      return [];
    });
  };

  const filtrar = <K extends TabelaAcoes>(org: string, tabela: K, filtro: Filtro<K>): RegistrosAcoes[K][] =>
    [...tabelas(org)[tabela].values()]
      .filter((linha) =>
        Object.entries(filtro).every(([campo, valor]) => {
          const atual = linha[campo as keyof typeof linha] as unknown;
          return valor === undefined || (Array.isArray(valor) ? valor.includes(atual) : atual === valor);
        }),
      )
      .map((linha) => structuredClone(linha));

  return {
    async retratos(org, planoIds) {
      return lerPlanos(org, planoIds);
    },
    async linhas(org, tabela, filtro) {
      return filtrar(org, tabela, filtro);
    },
    async operar(org, consulta, decidir) {
      const bucket = ctx.escrever(org);
      const todas = tabelas(org);
      const { provaIgual: igual, cobrancaIds = [], diaDasCobrancas: dia } = consulta;
      const pedidas = filtrar(org, "cobrancasAcao", { id: cobrancaIds });
      const planos = lerPlanos(org, [...(consulta.planoIds ?? []), ...pedidas.map((c) => c.planoId)]);
      const planoId = planos.map((p) => p.id);
      const maior = (linhas: Iterable<{ codigo: number }>) => Math.max(0, ...[...linhas].map((l) => l.codigo));
      const estado: Estado = {
        planos,
        usuarios: [...bucket.usuarios.values()].map(({ id, nome, ativo }) => ({ id, nome, ativo })),
        ultimoCodigoDeAcao: maior(todas.acoesDetalhe.values()),
        ultimoCodigoDePedido: maior(todas.solicitacoesAcao.values()),
        acoesDetalhe: filtrar(org, "acoesDetalhe", { planoId }),
        solicitacoesAcao: filtrar(org, "solicitacoesAcao", { planoId }),
        provasAcao: filtrar(org, "provasAcao", {}).filter(
          (p) =>
            planoId.includes(p.planoId) ||
            (igual && ((p.sessao === igual.sessao && p.providerMessageId === igual.providerMessageId) || (igual.sha256 && p.sha256 === igual.sha256))),
        ),
        cobrancasAcao: dia ? filtrar(org, "cobrancasAcao", { planoId, diaLocal: dia }) : pedidas,
        interacoesPendentes: filtrar(org, "interacoesPendentes", {}).filter((i) => i.id === consulta.interacaoId || i.usuarioId === consulta.interacoesDe),
      };
      const { rascunho, resultado } = decidir(estado);
      for (const evento of rascunho.auditoria) ctx.audit(org, evento);
      for (const tabela of Object.keys(rascunho.linhas) as TabelaAcoes[]) {
        const destino = todas[tabela] as Map<string, unknown>;
        for (const [id, linha] of rascunho.linhas[tabela]) destino.set(id, structuredClone(linha));
      }
      porOrganizacao.set(bucket, todas);
      return resultado;
    },
  };
}
