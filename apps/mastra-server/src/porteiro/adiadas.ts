import { saiSozinha, type DecisaoDeEnvio, type EnvioComConteudo, type EstadoDoEnvio } from "@maxima/governance-db";
import { juntarAdiadas } from "./conjunta.js";
import { lerFuso, resolverDestino } from "./contexto.js";
import { HORARIO_PADRAO } from "./contrato.js";
import { entregar, envioAindaVale, impedimentoAgora, pedidoDaLinha, type DepsDoPorteiro } from "./entrega.js";
import { darParecer, dependeDoModo } from "./modo.js";
import type { ContagemDeSaida, ResultadoDoPorteiro } from "./porta.js";
import { valeAtePadrao } from "./prazo.js";

const novaContagem = (): ContagemDeSaida => ({ enviadas: 0, falhas: 0, bloqueadas: 0, restantes: 0 });

function contar(total: ContagemDeSaida, { tipo }: ResultadoDoPorteiro): void {
  if (tipo === "enviado") total.enviadas += 1;
  else if (tipo === "falhou" || tipo === "incerto") total.falhas += 1;
  else if (tipo === "cancelado") total.bloqueadas += 1;
}

/** Solta as adiadas na hora. Cada uma é decidida de novo; as do mesmo destino saem juntas, um texto por ciclo. */
export async function sairAdiadas(deps: DepsDoPorteiro, organizationId: string, haTempo: () => boolean): Promise<ContagemDeSaida> {
  const { store } = deps;
  const total = novaContagem();
  const org = await store.getOrganizacao(organizationId);
  if (!org) return total;
  const { adiadas } = await store.envios.trabalhoDeEnvio(organizationId, deps.now());
  const porDestino = new Map<string, EnvioComConteudo[]>();
  for (const adiada of adiadas) {
    const chave = `${adiada.destinoTipo}:${adiada.destinoId}`;
    porDestino.set(chave, [...(porDestino.get(chave) ?? []), adiada]);
  }

  for (const doDestino of porDestino.values()) {
    if (!haTempo()) {
      total.restantes += doDestino.length;
      continue;
    }
    const primeira = doDestino[0]!;
    const destino = await resolverDestino(deps, org, pedidoDaLinha(primeira, primeira.conteudo));
    // A decisão é síncrona, dentro da transação: o que depende de leitura vem pronto.
    const valem = new Map<string, boolean>();
    for (const adiada of doDestino) valem.set(adiada.id, await envioAindaVale(deps, adiada, adiada.conteudo));

    let textoSaiu = false;
    const reavaliar = (envio: EnvioComConteudo, estado: EstadoDoEnvio): DecisaoDeEnvio => {
      const vale = valem.get(envio.id);
      const esperarMais = { tipo: "adiar", ate: envio.adiadoAte!, motivo: envio.motivo! } as const;
      // Entrou na fila depois da leitura, ou as rotinas estão desligadas no servidor: fica para o próximo ciclo.
      if (vale === undefined || (dependeDoModo(envio.classe) && !deps.rotinasLigadas())) return esperarMais;
      if (textoSaiu && !saiSozinha(envio.conteudo)) return esperarMais;
      if (!vale) return { tipo: "bloquear", motivo: "deixou_de_valer" };
      return darParecer(
        pedidoDaLinha(envio, envio.conteudo),
        {
          operadorAutenticado: false,
          registroAnterior: estado.registroAnterior,
          destino: destino.cadastro,
          chatEhGrupo: destino.chatEhGrupo,
          preferencia: estado.preferencia,
          horario: estado.configuracao.horario ?? HORARIO_PADRAO,
          fuso: lerFuso(org.parametrosMetodologia),
          enviosNaUltimaHora: estado.enviosNaUltimaHora,
        },
        { modo: estado.configuracao.modo, rotinasLigadas: true },
        deps.now(),
      ).decisao;
    };

    let saidas = 0;
    for (;;) {
      if (!haTempo()) {
        total.restantes += Math.max(0, doDestino.length - saidas);
        break;
      }
      const agora = deps.now();
      let bloqueadas = 0;
      const saida = await store.envios.prepararSaida(
        organizationId,
        { destino: destino.registro, agora, valeAte: valeAtePadrao(agora, lerFuso(org.parametrosMetodologia)) },
        (envio, estado) => {
          const decisao = reavaliar(envio, estado);
          if (decisao.tipo === "bloquear") bloqueadas += 1;
          return decisao;
        },
        juntarAdiadas,
      );
      total.bloqueadas += bloqueadas;
      saidas += bloqueadas + (saida?.filhas.length ?? 0);
      if (!saida) break;
      contar(
        total,
        await entregar(deps, { envio: saida.envio, conteudo: saida.conteudo, pedido: pedidoDaLinha(saida.envio, saida.conteudo), destino, esperou: true }),
      );
      if (!saida.conteudo.mediaUrl) textoSaiu = true;
      if (textoSaiu && !doDestino.some((e) => saiSozinha(e.conteudo))) break;
    }
  }
  return total;
}

/** Tenta de novo só o que o canal recusou com certeza, sem nova decisão: as regras de agora servem de veto. */
export async function repetirRecusadas(deps: DepsDoPorteiro, organizationId: string, haTempo: () => boolean): Promise<ContagemDeSaida> {
  const total = novaContagem();
  const { aRepetir } = await deps.store.envios.trabalhoDeEnvio(organizationId, deps.now());
  for (const envio of aRepetir) {
    if (!haTempo()) {
      total.restantes += 1;
      continue;
    }
    const pedido = pedidoDaLinha(envio, envio.conteudo);
    const { destino, impedimento } = await impedimentoAgora(deps, pedido);
    // Fora do horário ou com o envio desligado, espera; se o prazo acabar antes, não sai mais.
    if (!destino || impedimento?.espera) continue;
    contar(total, await entregar(deps, { envio, conteudo: envio.conteudo, pedido, destino, esperou: true }));
  }
  return total;
}
