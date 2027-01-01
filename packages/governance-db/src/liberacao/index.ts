import type { ContextoMemoria, ContextoPostgres } from "../contexto.js";
import { GovernanceError, isUuid } from "../rules.js";
import type { Alcance, Livro, Motor } from "./livro.js";
import { motorMemoria } from "./memoria.js";
import * as op from "./operacoes.js";
import { motorPostgres } from "./postgres.js";
import { ESPERA_MS, somar, validarNovoPedido, validarResponsaveis } from "./regras.js";
import type { ComandoDaPessoa, LiberacaoStore, PedidoCaido, RefPessoa, ResultadoComando } from "./tipos.js";

export * from "./tipos.js";
export {
  NIVEL_MINIMO_DO_PAPEL,
  conteudoConfere,
  ehB2b,
  faltaOCliente,
  gerarCodigo,
  hashDoConteudo,
  lerResultado,
  lerValorCentavos,
  liberacoesExigidas,
  telefoneCanonico,
} from "./regras.js";

export const criarLiberacaoMemoria = (ctx: ContextoMemoria): LiberacaoStore => criarLiberacao(motorMemoria(ctx));
export const criarLiberacaoPostgres = (ctx: ContextoPostgres): LiberacaoStore => criarLiberacao(motorPostgres(ctx));

function exigirId(mudancaId: string): void {
  if (!isUuid(mudancaId)) throw new GovernanceError("NAO_ENCONTRADO", "Mudança não encontrada nesta Organização.");
}

function criarLiberacao(motor: Motor): LiberacaoStore {
  const { rodar } = motor;

  /** Toda recusa vira a mesma resposta neutra; o motivo fica só na auditoria da Organização da pessoa. */
  async function responder(pessoa: RefPessoa, r: ResultadoComando | op.Recusa): Promise<ResultadoComando> {
    if (!("recusa" in r)) return r;
    const alertar = await rodar(pessoa.organizationId, { tentativasDe: pessoa.usuarioId }, (l) => op.registrarTentativa(l, pessoa, r.recusa));
    return { tipo: "nao_encontrado", alertar };
  }

  async function porCodigo(
    c: ComandoDaPessoa,
    operacao: (l: Livro, pedidoId: string, c: op.Comando) => ResultadoComando | op.Recusa,
  ): Promise<ResultadoComando> {
    const alvo = await motor.acharCodigo(await motor.organizacoesDaPessoa(c.pessoa), c.codigo);
    if (!alvo) return responder(c.pessoa, { recusa: "codigo_desconhecido" });
    const alcance: Alcance = { pedidoId: alvo.pedidoId, pessoas: [c.pessoa] };
    return responder(c.pessoa, await rodar(alvo.organizationId, alcance, (l) => operacao(l, alvo.pedidoId, c)));
  }

  async function invalidar(pessoa: RefPessoa, organizacoes: string[]): Promise<PedidoCaido[]> {
    const caidos: PedidoCaido[] = [];
    for (const org of new Set(organizacoes)) caidos.push(...(await rodar(org, {}, (l) => op.invalidarPorPessoa(l, pessoa))));
    return caidos;
  }

  return {
    async abrirPedido(org, novo) {
      validarNovoPedido(novo);
      const pessoas = [...novo.responsaveis, ...(novo.solicitante ? [novo.solicitante] : [])];
      return rodar(org, { pessoas }, (l) => op.abrirPedido(l, novo));
    },
    async obterPedido(org, pedidoId) {
      if (!isUuid(pedidoId)) return null;
      return (await motor.consultar(org, { pedidoId }))[0] ?? null;
    },
    listarPedidos: (org, filtro = {}) => motor.consultar(org, filtro),
    async pedidosDaPessoa(pessoa, telefone) {
      const orgs = await motor.organizacoesDaPessoa(pessoa);
      const listas = [];
      for (const org of orgs) listas.push(await rodar(org, { pessoas: [pessoa] }, (l) => op.meusPedidos(l, pessoa, telefone)));
      return listas.flat().sort((a, b) => a.expiraEm.getTime() - b.expiraEm.getTime());
    },

    registrarLibera: (c) => porCodigo(c, op.registrarLibera),
    negar: (c) => porCodigo(c, op.negarPedido),
    consultarDetalhes: (c) => porCodigo(c, op.consultarDetalhes),
    async confirmarSim({ pessoa, telefone, codigo }) {
      if (codigo !== null) return porCodigo({ pessoa, telefone, codigo }, op.confirmarSim);
      const agora = motor.agora();
      const esperas = await motor.esperasDaPessoa(pessoa, "confirmar");
      const vivas = esperas.filter((e) => agora < e.expiraEm);
      if (vivas.length > 1) {
        const pedidos = await Promise.all(vivas.map((e) => motor.consultar(e.organizationId, { pedidoId: e.pedidoId })));
        return { tipo: "ambiguo", pedidos: pedidos.flat().map((p) => p.pedido) };
      }
      // Recém-vencida ainda merece resposta; "sim" sem relação com pedido segue para a conversa.
      const espera = vivas[0] ?? esperas.filter((e) => agora < somar(e.expiraEm, ESPERA_MS)).at(-1);
      if (!espera) return { tipo: "sem_espera" };
      return responder(
        pessoa,
        await rodar(espera.organizationId, { pedidoId: espera.pedidoId, pessoas: [pessoa] }, (l) =>
          op.confirmarSim(l, espera.pedidoId, { pessoa, telefone, codigo: null }),
        ),
      );
    },
    async esperasDaPessoa(pessoa) {
      const agora = motor.agora();
      const codigos: string[] = [];
      for (const e of await motor.esperasDaPessoa(pessoa, "confirmar")) {
        if (agora >= e.expiraEm || !(await motor.lerConfiguracao(e.organizationId)).ligada) continue;
        const [achado] = await motor.consultar(e.organizationId, { pedidoId: e.pedidoId, status: "aberta" });
        if (achado && agora < achado.pedido.expiraEm) codigos.push(achado.pedido.codigo);
      }
      return codigos;
    },
    async cancelarConfirmacoes(pessoa) {
      const agora = motor.agora();
      const vivas = (await motor.esperasDaPessoa(pessoa, "confirmar")).filter((e) => agora < e.expiraEm);
      const pedidos = [];
      for (const e of vivas) {
        pedidos.push(await rodar(e.organizationId, { pedidoId: e.pedidoId }, (l) => op.cancelarConfirmacao(l, e.pedidoId, pessoa)));
      }
      return pedidos.filter((p) => p !== null);
    },
    async registrarMotivo(pessoa, texto) {
      const agora = motor.agora();
      const espera = (await motor.esperasDaPessoa(pessoa, "motivo")).filter((e) => agora < e.expiraEm).at(-1);
      if (!espera) return null;
      return rodar(espera.organizationId, { pedidoId: espera.pedidoId }, (l) => op.registrarMotivo(l, espera.id, pessoa, texto));
    },

    async decidirPeloAdmin(org, d) {
      if (!isUuid(d.pedidoId)) return { tipo: "nao_encontrado" };
      return rodar(org, { pedidoId: d.pedidoId, pessoas: [d.operador] }, (l) => op.decidirPeloAdmin(l, d));
    },
    reservarReenvio: (org, pedidoId, operadorId) => rodar(org, { pedidoId }, (l) => op.reservarReenvio(l, pedidoId, operadorId)),

    reservarExecucao: (org, pedidoId, leaseAte) => rodar(org, { pedidoId }, (l) => op.reservarExecucao(l, pedidoId, leaseAte)),
    finalizarExecucao: (org, pedidoId, r) => rodar(org, { pedidoId }, (l) => op.finalizarExecucao(l, pedidoId, r)),
    reservarAviso: (org, pedidoId, pessoaId, tipo) => rodar(org, { pedidoId }, (l) => op.reservarAviso(l, pedidoId, pessoaId, tipo)),
    trabalhoDoRelogio: (org) => rodar(org, { relogio: true, mudancas: true }, op.trabalhoDoRelogio),

    lerConfiguracao: motor.lerConfiguracao,
    caminhoDaDecisao: async (org) => ((await motor.lerConfiguracao(org)).ligada ? "whatsapp" : "admin"),
    impedimentosParaLigar: (org) => rodar(org, {}, op.impedimentosParaLigar),
    async definirChave(org, { ligada, operador, responsaveis }) {
      const relidos = [...(responsaveis?.values() ?? [])].flat();
      validarResponsaveis(relidos);
      return rodar(org, { pessoas: [operador, ...relidos] }, (l) => op.definirChave(l, ligada, operador, responsaveis));
    },

    proporMudanca(org, nova) {
      const pessoas = [{ organizationId: nova.organizacaoDoOperador, usuarioId: nova.operador }];
      if (nova.tipo !== "configuracao") pessoas.push({ organizationId: org, usuarioId: nova.usuarioId });
      const telefone = nova.tipo === "telefone" ? nova.telefoneNovo : undefined;
      return rodar(org, { mudancas: true, pessoas, telefone }, (l) => op.proporMudanca(l, nova));
    },
    async confirmarMudanca(org, mudancaId, operador) {
      exigirId(mudancaId);
      const mudanca = (await motor.consultarMudancas(org)).find((m) => m.id === mudancaId);
      const quemPropos = mudanca ? [{ organizationId: operador.organizationId, usuarioId: mudanca.propostaPor }] : [];
      const alcance: Alcance = {
        mudancas: true,
        mudancaId,
        pessoas: [operador, ...quemPropos],
        telefone: mudanca?.telefoneNovo ?? undefined,
      };
      const r = await rodar(org, alcance, (l) => op.confirmarMudanca(l, mudancaId, operador));
      if (!r.ok || !mudanca?.usuarioId) return r;
      // Pedidos de outras Organizações caem em transações próprias. Na troca de número a pessoa já não decide nenhum.
      const pessoa = { organizationId: org, usuarioId: mudanca.usuarioId };
      const outras = (await motor.organizacoesDaPessoa(pessoa)).filter((o) => o !== org);
      return { ...r, caidos: [...r.caidos, ...(await invalidar(pessoa, outras))] };
    },
    async cancelarMudanca(org, mudancaId, operador) {
      exigirId(mudancaId);
      return rodar(org, { mudancas: true, mudancaId, pessoas: [operador] }, (l) => op.cancelarMudanca(l, mudancaId, operador));
    },
    listarMudancas: async (org) => (await motor.consultarMudancas(org)).map(op.semSegredo),
    async provarPosse({ telefone, codigo }) {
      for (const { organizationId, mudancaId } of await motor.mudancasDoTelefone(telefone)) {
        const alcance: Alcance = { mudancas: true, mudancaId, telefone, tentativasDe: mudancaId };
        const m = await rodar(organizationId, alcance, (l) => op.provarPosse(l, mudancaId, telefone, codigo));
        if (m) return m;
      }
      return null;
    },
    invalidarPorPessoa: async (pessoa, organizacoes = [], soEssas = false) =>
      invalidar(pessoa, soEssas ? organizacoes : [...(await motor.organizacoesDaPessoa(pessoa)), ...organizacoes]),
  };
}
