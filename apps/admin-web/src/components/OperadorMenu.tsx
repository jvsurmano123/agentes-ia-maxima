"use client";

import { useEffect, useState } from "react";
import { Loader2, LogOut } from "lucide-react";
import { carregarOperador, sairDoConsole } from "@/lib/auth/browser";
import { ROTULOS_NIVEL_CURTO } from "@/lib/labels";
import type { OperadorSessao } from "@/lib/types";

function inicial(texto: string): string {
  return texto.trim().charAt(0).toUpperCase() || "?";
}

/**
 * Rodapé da sidebar com o operador autenticado (via `/api/auth/me`) e o botão **Sair**.
 * Com a autenticação desabilitada, não exibe nada.
 */
export function OperadorMenu() {
  const [operador, setOperador] = useState<OperadorSessao | null>(null);
  const [saindo, setSaindo] = useState(false);

  useEffect(() => {
    let ativo = true;
    void carregarOperador().then((dados) => {
      if (ativo) setOperador(dados);
    });
    return () => {
      ativo = false;
    };
  }, []);

  if (!operador || operador.authDesabilitada) return null;

  const nome = operador.nome ?? operador.email ?? "Operador";
  const nivel = operador.perfil?.maxNivelPermissao ?? null;
  const sub = operador.perfil
    ? operador.perfil.usuario
      ? `${operador.email ?? ""}${nivel !== null ? ` · Nível ${ROTULOS_NIVEL_CURTO[nivel]}` : ""}`
      : "Sem vínculo a um Usuário"
    : operador.email ?? "";
  const titulo = [
    operador.email,
    operador.perfilErro ? `Perfil indisponível: ${operador.perfilErro.mensagem}` : null,
    operador.perfil && !operador.perfil.usuario
      ? "Conta autenticada, mas ainda não vinculada a um Usuário de Organização (peça a um Nível 4)."
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  return (
    <div className="op-user" title={titulo || undefined}>
      <span className="op-user-avatar" aria-hidden="true">
        {inicial(nome)}
      </span>
      <span className="op-user-main">
        <span className="op-user-name truncate">{nome}</span>
        {sub ? <span className="op-user-sub truncate">{sub}</span> : null}
      </span>
      <button
        type="button"
        className="icon-btn is-sm"
        onClick={() => {
          setSaindo(true);
          void sairDoConsole();
        }}
        disabled={saindo}
        title="Sair"
        aria-label="Sair do console"
      >
        {saindo ? <Loader2 size={13} className="spin" /> : <LogOut size={13} />}
      </button>
    </div>
  );
}
