import { Suspense } from "react";
import { LiberacoesView } from "@/components/liberacoes/LiberacoesView";
import { Carregando } from "@/components/operacao/Estados";

export default function LiberacoesPage() {
  return (
    <Suspense fallback={<Carregando rotulo="Carregando pedidos de liberação…" />}>
      <LiberacoesView />
    </Suspense>
  );
}
