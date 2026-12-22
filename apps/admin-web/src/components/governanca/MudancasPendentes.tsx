"use client";

import { useCallback, useState } from "react";
import { Check, X } from "lucide-react";
import type { ConfirmacaoMudancaResposta, MudancaResumo } from "@maxima/shared-types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { AvisoDesatualizado, Carregando, ErroDeLeitura } from "@/components/operacao/Estados";
import { api } from "@/lib/api";
import { plural } from "@/lib/envios";
import { comErroHonesto } from "@/lib/liberacoes";
import { EFEITO_CONFIRMAR, emAndamento } from "@/lib/mudancas";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import { useLeitura } from "@/lib/useLeitura";
import { CodigoDePosseModal } from "./CodigoDePosseModal";
import { ItemMudanca } from "./PartesMudancas";

/** Mudanças em andamento. Recarregue trocando a `key` depois de propor uma nova. */
export function MudancasPendentes({
  orgId,
  tipos,
  offline,
  onMudou,
}: {
  orgId: string;
  tipos: ReadonlyArray<MudancaResumo["tipo"]>;
  offline: boolean;
  onMudou?: () => void;
}) {
  const toast = useToast();
  const { nivel4Interno } = useOrg();
  const { dados, erro, recarregar } = useLeitura(useCallback(() => api.listMudancas(orgId), [orgId]));
  const [confirmando, setConfirmando] = useState<MudancaResumo | null>(null);
  const [cancelando, setCancelando] = useState<MudancaResumo | null>(null);
  const [posse, setPosse] = useState<{ codigo: string; mudanca: MudancaResumo } | null>(null);
  useAtualizacaoPeriodica(recarregar, 30_000);

  // Quem não é Nível 4 da Máxima não muda nada aqui; a recusa do servidor não vira erro na página.
  if (!nivel4Interno || (dados === null && erro?.status === 403)) return null;

  const pendentes = (dados ?? []).filter((mudanca) => tipos.includes(mudanca.tipo) && emAndamento(mudanca));
  const depois = () => {
    void recarregar();
    onMudou?.();
  };

  function aoConfirmar({ mudanca, codigoDePosse, pedidosCaidos }: ConfirmacaoMudancaResposta) {
    setConfirmando(null);
    depois();
    if (codigoDePosse) setPosse({ codigo: codigoDePosse, mudanca });
    toast.success(
      "Mudança confirmada",
      pedidosCaidos > 0 ? `${plural(pedidosCaidos, "pedido aberto perdeu", "pedidos abertos perderam")} a validade.` : undefined,
    );
  }

  return (
    <section className="section" aria-label="Aguardando segundo operador">
      <h2 className="section-title">
        Aguardando segundo operador {dados ? <span className="text-3">{pendentes.length}</span> : null}
      </h2>
      {dados === null ? (
        erro ? (
          <ErroDeLeitura
            erro={erro}
            titulo="Não foi possível carregar as mudanças"
            nivel="Nível 4 da Máxima"
            onTentar={() => void recarregar()}
          />
        ) : (
          <Carregando rotulo="Carregando mudanças…" linhas={1} />
        )
      ) : (
        <>
          {erro ? <AvisoDesatualizado onTentar={() => void recarregar()} /> : null}
          {pendentes.length === 0 ? (
            <p className="op-vazio">Nenhuma mudança em andamento.</p>
          ) : (
            <ul className="card op-lista">
              {pendentes.map((mudanca) => (
                <ItemMudanca
                  key={mudanca.id}
                  mudanca={mudanca}
                  offline={offline || Boolean(erro?.offline)}
                  onConfirmar={() => setConfirmando(mudanca)}
                  onCancelar={() => setCancelando(mudanca)}
                />
              ))}
            </ul>
          )}
        </>
      )}

      <ConfirmDialog<ConfirmacaoMudancaResposta>
        open={confirmando !== null}
        titulo="Confirmar a mudança?"
        descricao={confirmando?.resumo}
        rotuloConfirmar="Confirmar mudança"
        icone={<Check size={14} aria-hidden="true" />}
        focoInicial="cancelar"
        onClose={() => {
          setConfirmando(null);
          depois();
        }}
        onConfirmar={() => comErroHonesto(api.confirmarMudanca(orgId, confirmando!.id))}
        onConcluido={aoConfirmar}
      >
        <p>{confirmando ? EFEITO_CONFIRMAR[confirmando.tipo] : null}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={cancelando !== null}
        titulo="Cancelar esta mudança?"
        descricao={cancelando?.resumo}
        rotuloConfirmar="Cancelar mudança"
        icone={<X size={14} aria-hidden="true" />}
        focoInicial="cancelar"
        onClose={() => {
          setCancelando(null);
          depois();
        }}
        onConfirmar={() => comErroHonesto(api.cancelarMudanca(orgId, cancelando!.id))}
        onConcluido={() => {
          setCancelando(null);
          toast.success("Mudança cancelada");
          depois();
        }}
      >
        <p>Para mudar depois, será preciso pedir de novo.</p>
      </ConfirmDialog>

      {posse ? <CodigoDePosseModal codigo={posse.codigo} mudanca={posse.mudanca} onClose={() => setPosse(null)} /> : null}
    </section>
  );
}
