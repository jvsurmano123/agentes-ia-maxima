"use client";

import { Copy } from "lucide-react";
import { useToast } from "@/components/Toast";

/** Copia para a área de transferência; `false` quando o navegador não deixa (sem HTTPS, sem permissão). */
export async function copiarTexto(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    return false;
  }
}

/** Link de convite de um grupo, só leitura, com botão de copiar. */
export function ConviteCopiavel({ url, rotulo = "Link de convite do grupo" }: { url: string; rotulo?: string }) {
  const toast = useToast();

  async function copiar() {
    if (await copiarTexto(url)) toast.success("Link de convite copiado", url);
    else toast.info("Copie o link à mão", "O navegador não deixou copiar sozinho: selecione o link e copie.");
  }

  return (
    <div className="wa-convite">
      <input
        className="input input-mono grow"
        value={url}
        readOnly
        aria-label={rotulo}
        onFocus={(event) => event.currentTarget.select()}
      />
      <button type="button" className="icon-btn is-sm" onClick={() => void copiar()} title="Copiar o link" aria-label={`Copiar: ${rotulo}`}>
        <Copy size={13} />
      </button>
    </div>
  );
}
