import { Suspense } from "react";
import { ConversasWhatsappView } from "@/components/whatsapp/ConversasWhatsappView";

export default function ConversasWhatsappPage() {
  return (
    <Suspense fallback={<div className="empty">Carregando histórico de conversas WhatsApp…</div>}>
      <ConversasWhatsappView />
    </Suspense>
  );
}
