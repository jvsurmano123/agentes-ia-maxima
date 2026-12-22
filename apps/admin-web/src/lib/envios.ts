/** Envios no Admin (SAA-257): textos de exceção, volume, modo e horário. */
import type { ConfiguracaoEnvioResposta, DestinatariosResposta, ExcecaoCobranca, VolumeResposta } from "@maxima/shared-types";

export const MOTIVOS_SEM_DESTINO: Record<ExcecaoCobranca["motivo"], string> = {
  sem_cadastro: "Sem cadastro ativo",
  pediu_parar: "Pediu para parar",
  pausou: "Pausou as mensagens",
  sem_superior: "Sem superior cadastrado",
  superior_parou: "O superior também pediu para parar",
  sem_dono_confirmado: "Responsável não confirmado",
};

export function plural(total: number, um: string, varios: string): string {
  return `${total} ${total === 1 ? um : varios}`;
}

export function resumoVolume({ emAlerta, recebedores }: Pick<VolumeResposta, "emAlerta" | "recebedores">): string {
  if (recebedores === 0) return "Ninguém recebeu mensagem automática nos últimos 7 dias.";
  const pct = ((emAlerta / recebedores) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
  return `${emAlerta} de ${plural(recebedores, "pessoa que recebeu", "pessoas que receberam")} em 7 dias: ${pct}%.`;
}

export const MODOS_ENVIO: Record<ConfiguracaoEnvioResposta["modo"], { rotulo: string; efeito: string }> = {
  registrar: { rotulo: "Registrar", efeito: "O Max só anota o que enviaria. Rotina, cobrança e lembrete não saem." },
  aplicar: { rotulo: "Aplicar", efeito: "Rotina, cobrança e lembrete podem sair, dentro do horário." },
};

export const TRAVA_ROTINAS: Record<ConfiguracaoEnvioResposta["rotinasModo"], string> = {
  desligado: "Desligada: nenhuma rotina roda no horário, mesmo em Aplicar.",
  simulacao: "Em simulação: as rotinas rodam no horário, mas não enviam.",
  real: "Ligada: as rotinas podem enviar.",
};

/** 1440 (meia-noite do fim do dia) aparece como 24:00. */
export function horaDoDia(minutos: number): string {
  return `${String(Math.floor(minutos / 60)).padStart(2, "0")}:${String(minutos % 60).padStart(2, "0")}`;
}

export type LeituraHorario = { ok: true; horario: { abre: number; fecha: number } } | { ok: false; erro: string };

/** Fecha em 00:00 quer dizer fim do dia. */
export function lerHorario(abreTexto: string, fechaTexto: string): LeituraHorario {
  const [abre, fecha] = [abreTexto, fechaTexto].map((texto) => {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(texto);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  });
  if (abre === null || abre === undefined || fecha === null || fecha === undefined) return { ok: false, erro: "Informe os dois horários." };
  const fim = fecha === 0 ? 1440 : fecha;
  if (abre >= fim) return { ok: false, erro: "O início precisa vir antes do fim." };
  return { ok: true, horario: { abre, fecha: fim } };
}

/** Avisos antes de "Executar agora", na ordem em que importam. */
export function avisosDestinatarios({ parados, pausados }: DestinatariosResposta): string[] {
  const nomes = (pessoas: DestinatariosResposta["parados"]) => pessoas.map((pessoa) => pessoa.nome).join(", ");
  return [
    ...(parados.length > 0 ? [`${plural(parados.length, "pessoa pediu", "pessoas pediram")} para parar: ${nomes(parados)}.`] : []),
    ...(pausados.length > 0 ? [`${plural(pausados.length, "pessoa pausou", "pessoas pausaram")} as mensagens: ${nomes(pausados)}.`] : []),
  ];
}
