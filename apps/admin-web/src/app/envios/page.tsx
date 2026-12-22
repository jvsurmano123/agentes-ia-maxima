import { Suspense } from "react";
import { EnviosView } from "@/components/envios/EnviosView";
import { Carregando } from "@/components/operacao/Estados";

export default function EnviosPage() {
  return (
    <Suspense fallback={<Carregando rotulo="Carregando envios…" />}>
      <EnviosView />
    </Suspense>
  );
}
