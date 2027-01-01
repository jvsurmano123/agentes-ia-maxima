import type { PlaygroundEventoGravado } from "@maxima/shared-types";
import { enxugarParaAndamento } from "./escritorio.js";

const INTERVALO_MS = 800;

/**
 * Grava o andamento de um atendimento no máximo uma vez a cada 800 ms, uma gravação por vez, sem que o
 * atendimento espere. `encerrar` apaga o rascunho, porque a resposta já guarda a lista completa.
 */
export function criarAndamento(gravar: (eventos: PlaygroundEventoGravado[]) => Promise<boolean>, intervaloMs = INTERVALO_MS) {
  let pendente: readonly PlaygroundEventoGravado[] | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let emCurso: Promise<void> = Promise.resolve();
  let gravou = false;
  let encerrado = false;

  const descarregar = () => {
    timer = null;
    const lista = pendente;
    pendente = null;
    if (!lista || encerrado) return;
    emCurso = emCurso
      .then(async () => {
        if (!encerrado && (await gravar(enxugarParaAndamento(lista)))) gravou = true;
      })
      .catch(() => undefined);
  };

  return {
    avisar(eventos: readonly PlaygroundEventoGravado[]): void {
      if (encerrado) return;
      pendente = eventos;
      if (timer) return;
      timer = setTimeout(descarregar, intervaloMs);
      timer.unref?.();
    },
    async encerrar(): Promise<void> {
      encerrado = true;
      if (timer) clearTimeout(timer);
      await emCurso;
      if (gravou) await gravar([]).catch(() => undefined);
    },
  };
}
