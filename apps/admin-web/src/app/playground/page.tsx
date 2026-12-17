import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { Topbar } from "@/components/Topbar";
import { PlaygroundView } from "@/components/studio/PlaygroundView";

function PlaygroundCarregando() {
  return (
    <>
      <Topbar crumbs={[{ label: "Playground" }]} />
      <div className="loading-row">
        <Loader2 size={14} className="spin" /> Carregando o Playground…
      </div>
    </>
  );
}

export default function PlaygroundPage() {
  return (
    <Suspense fallback={<PlaygroundCarregando />}>
      <PlaygroundView />
    </Suspense>
  );
}
