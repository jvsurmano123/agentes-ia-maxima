/** Mudanças que pedem dois operadores (SAA-257): número, Nível 4 e regras da liberação. */
import type {
  ConfiguracaoLiberacaoResposta,
  MudancaResumo,
  NovaMudancaEntrada,
  PapelResponsavel,
  UpdateUsuarioRequest,
  UsuarioComPapeis,
} from "@maxima/shared-types";
import { lerNumero } from "./organizacoes";

export const SITUACOES_MUDANCA: Record<MudancaResumo["situacao"], string> = {
  aguardando_confirmacao: "Aguardando segundo operador",
  aguardando_posse: "Aguardando prova do número",
  em_espera: "Em espera de 24 h",
  aplicada: "Aplicada",
  cancelada: "Cancelada",
  expirada: "Expirada",
};

export function emAndamento({ situacao }: Pick<MudancaResumo, "situacao">): boolean {
  return situacao === "aguardando_confirmacao" || situacao === "aguardando_posse" || situacao === "em_espera";
}

/** O que acontece ao confirmar, para a janela de confirmação. */
export const EFEITO_CONFIRMAR: Record<MudancaResumo["tipo"], string> = {
  telefone:
    "O número antigo para de decidir agora e os pedidos abertos desta pessoa perdem a validade. O número novo decide 24 h depois da prova.",
  nivel4: "Os pedidos abertos desta pessoa perdem a validade. O Nível 4 vale 24 h depois da prova do número.",
  configuracao: "As regras novas valem na hora e os pedidos abertos são trocados por outros.",
};

export const MIN_JUSTIFICATIVA = 5;

export function erroJustificativa(texto: string): string | null {
  return texto.trim().length < MIN_JUSTIFICATIVA ? `Escreva o motivo (mínimo de ${MIN_JUSTIFICATIVA} caracteres).` : null;
}

const soDigitos = (texto: string) => texto.replace(/\D/g, "");

export function lerTelefoneNovo(texto: string, atual: string): { ok: true; telefone: string } | { ok: false; erro: string } {
  const telefone = soDigitos(texto);
  if (telefone.length < 10 || telefone.length > 15) return { ok: false, erro: "Informe o WhatsApp com DDI e DDD." };
  if (telefone === soDigitos(atual)) return { ok: false, erro: "Este já é o número cadastrado." };
  return { ok: true, telefone };
}

export const temTelefone = (usuario: Pick<UsuarioComPapeis, "telefoneWhatsapp">) => soDigitos(usuario.telefoneWhatsapp).length > 0;

/** Corpo do "Salvar" em Editar Usuário. Telefone de quem já tem só muda pelo pedido de troca. */
export function corpoDaEdicao(
  usuario: Pick<UsuarioComPapeis, "telefoneWhatsapp">,
  form: { nome: string; telefone: string; email: string; ativo: boolean },
): UpdateUsuarioRequest {
  return {
    nome: form.nome,
    email: form.email || null,
    ativo: form.ativo,
    ...(!temTelefone(usuario) && form.telefone ? { telefoneWhatsapp: form.telefone } : {}),
  };
}

export const PAPEIS_DA_LIBERACAO: ReadonlyArray<{ papel: PapelResponsavel; rotulo: string; daMaxima: boolean }> = [
  { papel: "dono", rotulo: "Dono", daMaxima: false },
  { papel: "segunda_pessoa", rotulo: "Segunda pessoa", daMaxima: false },
  { papel: "gerente", rotulo: "Gerente", daMaxima: false },
  { papel: "equipe_maxima", rotulo: "Equipe Máxima", daMaxima: true },
  { papel: "gestor_maxima", rotulo: "Gestor da Máxima", daMaxima: true },
];

export interface FormRegras {
  responsaveis: Record<PapelResponsavel, string[]>;
  limite: string;
  lembrete: string;
  subida: string;
  expiracao: string;
  justificativa: string;
}

export function formRegrasDe(config: ConfiguracaoLiberacaoResposta): FormRegras {
  const doPapel = (papel: PapelResponsavel) =>
    config.responsaveis.filter((item) => item.papel === papel).map((item) => item.pessoa.id);
  return {
    responsaveis: {
      dono: doPapel("dono"),
      segunda_pessoa: doPapel("segunda_pessoa"),
      gerente: doPapel("gerente"),
      equipe_maxima: doPapel("equipe_maxima"),
      gestor_maxima: doPapel("gestor_maxima"),
    },
    limite: (config.limiteCentavos / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 }),
    lembrete: String(config.prazos.lembreteMin),
    subida: String(config.prazos.subidaMin),
    expiracao: String(config.prazos.expiracaoMin),
    justificativa: "",
  };
}

type Regras = Extract<NovaMudancaEntrada, { tipo: "configuracao" }>;
export type LeituraRegras = { ok: true; mudanca: Regras } | { ok: false; erros: string[] };

/** Só vai no pedido o que mudou, para o segundo operador conferir pouco. */
export function lerRegras(config: ConfiguracaoLiberacaoResposta, form: FormRegras): LeituraRegras {
  const erros: string[] = [];
  const antes = formRegrasDe(config);
  const mudanca: Regras = { tipo: "configuracao", justificativa: form.justificativa.trim() };

  const organizacaoDe = new Map([
    ...config.responsaveis.map((item) => [item.pessoa.id, item.organizationId] as const),
    ...config.candidatos.map((item) => [item.pessoa.id, item.organizationId] as const),
  ]);
  const responsaveis: NonNullable<Regras["responsaveis"]> = {};
  for (const { papel, rotulo } of PAPEIS_DA_LIBERACAO) {
    const ids = form.responsaveis[papel];
    if (ids.length > 10) erros.push(`${rotulo}: escolha até 10 pessoas.`);
    if ([...ids].sort().join() === [...antes.responsaveis[papel]].sort().join()) continue;
    responsaveis[papel] = ids.map((usuarioId) => ({ usuarioId, organizationId: organizacaoDe.get(usuarioId)! }));
  }
  if (Object.keys(responsaveis).length > 0) mudanca.responsaveis = responsaveis;

  const limite = lerNumero(form.limite);
  if (typeof limite !== "number" || limite < 0) erros.push("Limite: informe um valor em reais.");
  else if (Math.round(limite * 100) !== config.limiteCentavos) mudanca.limiteCentavos = Math.round(limite * 100);

  const [lembreteMin, subidaMin, expiracaoMin] = [form.lembrete, form.subida, form.expiracao].map((texto) =>
    /^\d+$/.test(texto.trim()) ? Number(texto) : 0,
  ) as [number, number, number];
  if (lembreteMin < 1 || subidaMin < 1 || expiracaoMin < 1) erros.push("Prazos: informe minutos inteiros.");
  else if (lembreteMin >= subidaMin || subidaMin >= expiracaoMin) erros.push("Prazos: lembrete, subida e vencimento precisam crescer.");
  else if (form.lembrete.trim() !== antes.lembrete || form.subida.trim() !== antes.subida || form.expiracao.trim() !== antes.expiracao) {
    mudanca.prazos = { lembreteMin, subidaMin, expiracaoMin };
  }

  const motivo = erroJustificativa(form.justificativa);
  if (motivo) erros.push(motivo);
  if (erros.length === 0 && !mudanca.responsaveis && mudanca.limiteCentavos === undefined && !mudanca.prazos) {
    erros.push("Nada mudou.");
  }
  return erros.length > 0 ? { ok: false, erros } : { ok: true, mudanca };
}
