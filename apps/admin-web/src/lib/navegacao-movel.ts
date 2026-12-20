export const ID_GAVETA_NAVEGACAO = "gaveta-navegacao";
export type FocoInicial = "fechar" | "gatilho";
export interface EstadoGaveta { readonly aberta: boolean; readonly foco: FocoInicial | number; }
export interface PassoDeTeclado { readonly estado: EstadoGaveta; readonly moverPara: number | null; readonly prevenir: boolean; }

export const estadoInicialGaveta = (): EstadoGaveta => ({ aberta: false, foco: "gatilho" });
export const abrirGaveta = (): EstadoGaveta => ({ aberta: true, foco: "fechar" });
export const fecharGaveta = (): EstadoGaveta => ({ aberta: false, foco: "gatilho" });
export const alternarGaveta = (aberta: boolean): EstadoGaveta => (aberta ? abrirGaveta() : fecharGaveta());

/** Esc fecha; Tab/Shift+Tab prendem o foco nos focáveis da gaveta. */
export function aoTeclarNaGaveta(tecla: string, totalFocaveis: number, indiceAtual: number, shift: boolean): PassoDeTeclado {
  if (tecla === "Escape") return { estado: fecharGaveta(), moverPara: null, prevenir: true };
  if (tecla !== "Tab" || totalFocaveis <= 0) return { estado: { aberta: true, foco: indiceAtual }, moverPara: null, prevenir: false };
  if (indiceAtual < 0 || indiceAtual >= totalFocaveis) return { estado: { aberta: true, foco: 0 }, moverPara: 0, prevenir: true };
  const proximo = shift ? (indiceAtual - 1 + totalFocaveis) % totalFocaveis : (indiceAtual + 1) % totalFocaveis;
  return { estado: { aberta: true, foco: proximo }, moverPara: proximo, prevenir: true };
}
