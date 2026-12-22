import { redirect } from "next/navigation";

/** Endereço antigo: leva ao mesmo pedido em `/liberacoes`. `tela` é o nome antigo de `id`. */
export default async function TelasVermelhasPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, tela, org } = await searchParams;
  const destino = new URLSearchParams();
  const pedido = id ?? tela;
  if (typeof pedido === "string") destino.set("id", pedido);
  if (typeof org === "string") destino.set("org", org);
  redirect(`/liberacoes${destino.size > 0 ? `?${destino}` : ""}`);
}
