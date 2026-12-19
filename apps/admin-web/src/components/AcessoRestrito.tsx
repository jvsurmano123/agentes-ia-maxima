"use client";

import { useState } from "react";
import { Loader2, LogOut, ShieldOff } from "lucide-react";
import { sairDoConsole } from "@/lib/auth/browser";
import type { AcessoAdmin } from "@/lib/equipes";

/**
 * O Admin é só da equipe Máxima (ADR-0012). Login de fazenda, ou conta ainda sem vínculo
 * com um usuário da equipe, vê esta tela em vez do console.
 */
export function AcessoRestrito({ acesso }: { acesso: Extract<AcessoAdmin, { tipo: "restrito" }> }) {
  const [saindo, setSaindo] = useState(false);
  const conta = acesso.email ? <strong>{acesso.email}</strong> : "Sua conta";
  return (
    <main className="acesso-restrito">
      <div className="acesso-restrito-card" role="alert">
        <span className="agent-icon" aria-hidden="true">
          <ShieldOff size={17} />
        </span>
        <h1>Acesso restrito à equipe Máxima</h1>
        {acesso.motivo === "fazenda" ? (
          <>
            <p>
              O Admin é usado pela equipe da Máxima para cuidar dos agentes. {conta} é de uma fazenda, então não tem acesso a ele.
            </p>
            <p>Para pedir um agente novo ou ajustar algo, fale com o Max no WhatsApp: o pedido chega para a equipe Máxima.</p>
          </>
        ) : (
          <>
            <p>{conta} ainda não está vinculada a um usuário da equipe Máxima.</p>
            <p>Peça a um Nível 4 da Máxima para cadastrar este e-mail em Organizações &amp; Acessos e entre de novo.</p>
          </>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => {
            setSaindo(true);
            void sairDoConsole();
          }}
          disabled={saindo}
        >
          {saindo ? <Loader2 size={14} className="spin" /> : <LogOut size={14} />} Sair
        </button>
      </div>
    </main>
  );
}
