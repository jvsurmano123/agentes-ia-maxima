/**
 * Fila por Organização: serializa read-modify-write da Ficha e dos Planos de Ação no
 * mesmo processo (evita que duas gravações simultâneas percam uma à outra).
 */
const filas = new Map<string, Promise<unknown>>();

export function serializarPorOrganizacao<T>(organizationId: string, tarefa: () => Promise<T>): Promise<T> {
  const anterior = filas.get(organizationId) ?? Promise.resolve();
  const atual = anterior.then(tarefa, tarefa);
  const cauda = atual.catch(() => undefined);
  filas.set(organizationId, cauda);
  void cauda.then(() => {
    if (filas.get(organizationId) === cauda) filas.delete(organizationId);
  });
  return atual;
}
