import { PedidosView } from "@/components/pedidos/PedidosView";

export default async function PedidosPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await searchParams;
  // `?id=<pedidoId>` abre o pedido (link do Studio depois de criar o agente pedido).
  return <PedidosView pedidoInicial={typeof id === "string" ? id : null} />;
}
