"use client";

import { AlertCircle, WifiOff } from "lucide-react";
import type { ApiErrorInfo } from "@/lib/types";

/** Alerta inline com o erro REAL do mastra-server (código, HTTP e issues de validação). */
export function ErrorAlert({ erro, titulo }: { erro: ApiErrorInfo; titulo?: string }) {
  const Icone = erro.offline ? WifiOff : AlertCircle;
  return (
    <div className="alert alert-error" role="alert">
      <Icone size={15} />
      <div className="alert-body">
        <div className="alert-title">
          {titulo ?? (erro.offline ? "mastra-server inacessível" : "Não foi possível concluir")}
          <span className="text-3" style={{ fontWeight: 400 }}>
            {" "}
            · {erro.code}
            {erro.status ? ` · HTTP ${erro.status}` : ""}
          </span>
        </div>
        <div>{erro.mensagem}</div>
        {erro.issues && erro.issues.length > 0 ? (
          <ul>
            {erro.issues.slice(0, 6).map((issue, indice) => (
              <li key={indice}>
                {issue.path ? <code>{issue.path}</code> : null} {issue.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

/** Resumo curto do erro para toasts. */
export function resumoErro(erro: ApiErrorInfo): string {
  return `${erro.mensagem}${erro.status ? ` (HTTP ${erro.status} · ${erro.code})` : ` (${erro.code})`}`;
}
