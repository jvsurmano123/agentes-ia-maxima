/**
 * Livro: o que uma operação lê e grava, dentro de uma transação. A operação é síncrona e a mesma para os
 * dois repositórios; cada um só sabe carregar o livro e gravar o que mudou. Se a operação lançar, nada grava.
 */
import type { AppendAuditLogInput } from "../types.js";
import type {
  Aviso,
  ConfigLiberacao,
  Espera,
  Execucao,
  Mudanca,
  Pedido,
  PedidoDetalhado,
  FiltroPedidos,
  PessoaRelida,
  RefPessoa,
  Tentativa,
} from "./tipos.js";

export class Folha<T extends { id: string }> {
  private readonly linhas: Map<string, T>;
  private readonly mudadas = new Set<string>();
  private readonly novas = new Set<string>();

  constructor(linhas: T[]) {
    this.linhas = new Map(linhas.map((l) => [l.id, l]));
  }
  obter(id: string): T | undefined {
    return this.linhas.get(id);
  }
  todas(): T[] {
    return [...this.linhas.values()];
  }
  incluir(linha: T): T {
    this.linhas.set(linha.id, linha);
    this.novas.add(linha.id);
    return linha;
  }
  mudar(linha: T, campos: Partial<T>): T {
    Object.assign(linha, campos);
    if (!this.novas.has(linha.id)) this.mudadas.add(linha.id);
    return linha;
  }
  incluidas(): T[] {
    return [...this.novas].map((id) => this.linhas.get(id)!);
  }
  alteradas(): T[] {
    return [...this.mudadas].map((id) => this.linhas.get(id)!);
  }
}

/** Gravação fora das tabelas do módulo. */
export type Efeito =
  | { tipo: "configuracao"; valor: ConfigLiberacao }
  | {
      tipo: "usuario";
      usuarioId: string;
      campos: { telefoneWhatsapp?: string; telefoneVerificado: string | null; telefoneVerificadoEm: Date | null; elegivelEm: Date | null };
    }
  | { tipo: "papel"; usuarioId: string; papelId: string }
  | { tipo: "carteira"; usuarioId: string; carteiraDe: string };

export interface Livro {
  organizationId: string;
  agora: Date;
  /** `null` = Organização inexistente. */
  organizacao: { interna: boolean } | null;
  config: ConfigLiberacao;
  /** Os abertos, os nomeados no alcance e, no relógio, os que ainda têm algo a fazer. O código do novo sai na gravação. */
  pedidos: Folha<Pedido>;
  esperas: Folha<Espera>;
  execucoes: Folha<Execucao>;
  avisos: Folha<Aviso>;
  tentativas: Folha<Tentativa>;
  mudancas: Folha<Mudanca>;
  /** Papéis de Nível 4 desta Organização. */
  papeisNivel4: Set<string>;
  /** Quem já usa o telefone pedido no alcance, em qualquer Organização e com ou sem o 9º dígito. */
  donosDoTelefone: RefPessoa[];
  pessoa(ref: RefPessoa): PessoaRelida | undefined;
  efeito(e: Efeito): void;
  auditar(evento: AppendAuditLogInput): void;
}

/** O que carregar além de configuração, pedidos abertos e das pessoas citadas neles. */
export interface Alcance {
  pedidoId?: string;
  pessoas?: RefPessoa[];
  relogio?: boolean;
  tentativasDe?: string;
  mudancas?: boolean;
  mudancaId?: string;
  telefone?: string;
}

export interface Motor {
  agora(): Date;
  /** Uma transação, sozinha na Organização. */
  rodar<T>(organizationId: string, alcance: Alcance, operacao: (l: Livro) => T): Promise<T>;
  /** Leitura avulsa, sem trava: quem decide relê a configuração dentro de `rodar`. */
  lerConfiguracao(organizationId: string): Promise<ConfigLiberacao>;
  /** A própria e, para quem é da Máxima, as da Carteira. */
  organizacoesDaPessoa(pessoa: RefPessoa): Promise<string[]>;
  /** Pedido aberto com o código ou, sem ele, o mais recente já encerrado. */
  acharCodigo(organizacoes: string[], codigo: string): Promise<{ organizationId: string; pedidoId: string } | null>;
  /** Esperas ainda não encerradas da pessoa, em qualquer Organização. */
  esperasDaPessoa(pessoa: RefPessoa, tipo: Espera["tipo"]): Promise<Espera[]>;
  /** Mudanças que aguardam posse deste número, em qualquer Organização. */
  mudancasDoTelefone(telefone: string): Promise<{ organizationId: string; mudancaId: string }[]>;
  consultar(organizationId: string, filtro: FiltroPedidos & { pedidoId?: string }): Promise<PedidoDetalhado[]>;
  consultarMudancas(organizationId: string): Promise<Mudanca[]>;
}
