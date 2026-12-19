"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, UserMinus, XCircle } from "lucide-react";
import type { GrupoDaPessoa, RemoverDosGruposResultado } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ErrorAlert } from "@/components/ErrorAlert";
import { api } from "@/lib/api";
import type { ApiErrorInfo } from "@/lib/types";
import { gruposMarcadosIniciais } from "@/lib/whatsapp-grupos";

export const AVISO_NUMERO_NAO_ADMIN = "o Número da Máxima não é administrador: remova pelo WhatsApp";

export interface PedidoRemocaoGrupos {
  orgId: string;
  usuario: { id: string; nome: string };
  grupos: GrupoDaPessoa[];
  /** `true`: confirmar também desativa a pessoa. `false`: ela já foi desativada (pelo modal de edição). */
  desativar: boolean;
}

export interface ConclusaoRemocao {
  desativado: boolean;
  resultado: RemoverDosGruposResultado | null;
}

/**
 * "Remover também dos grupos": ao desativar uma pessoa que está em Grupos de Área, o Número
 * da Máxima a tira dos grupos que ele administra; os outros ficam listados para remover pelo WhatsApp.
 */
export function RemoverDosGruposDialog({
  pedido,
  bloqueado,
  motivoBloqueio,
  onClose,
  onConcluido,
}: {
  pedido: PedidoRemocaoGrupos | null;
  bloqueado: boolean;
  motivoBloqueio?: string;
  onClose: (conclusao: ConclusaoRemocao) => void;
  onConcluido: (conclusao: ConclusaoRemocao) => void;
}) {
  const [marcados, setMarcados] = useState<Set<string>>(() => new Set());
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [desativado, setDesativado] = useState(false);
  const [resultado, setResultado] = useState<RemoverDosGruposResultado | null>(null);

  useEffect(() => {
    if (!pedido) return;
    setMarcados(gruposMarcadosIniciais(pedido.grupos));
    setEnviando(false);
    setErro(null);
    setDesativado(!pedido.desativar);
    setResultado(null);
  }, [pedido]);

  const removiveis = useMemo(() => pedido?.grupos.filter((grupo) => grupo.podeRemover) ?? [], [pedido]);
  const naoRemoviveis = useMemo(() => pedido?.grupos.filter((grupo) => !grupo.podeRemover) ?? [], [pedido]);
  const escolhidos = removiveis.filter((grupo) => marcados.has(grupo.grupoId));

  if (!pedido) return null;
  const { usuario } = pedido;
  const precisaDesativar = pedido.desativar && !desativado;

  function alternar(grupoId: string) {
    setMarcados((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(grupoId)) proximo.delete(grupoId);
      else proximo.add(grupoId);
      return proximo;
    });
  }

  function fechar() {
    if (enviando) return;
    const conclusao = { desativado: pedido!.desativar ? desativado : true, resultado };
    if (resultado || (pedido!.desativar && desativado)) onConcluido(conclusao);
    else onClose(conclusao);
  }

  async function confirmar() {
    if (!pedido || enviando || bloqueado) return;
    setErro(null);
    setEnviando(true);
    let jaDesativado = desativado;
    if (precisaDesativar) {
      const resposta = await api.atualizarUsuario(pedido.orgId, usuario.id, { ativo: false });
      if (!resposta.ok) {
        setEnviando(false);
        setErro(resposta.error);
        return;
      }
      jaDesativado = true;
      setDesativado(true);
    }
    if (escolhidos.length === 0) {
      setEnviando(false);
      onConcluido({ desativado: jaDesativado, resultado: null });
      return;
    }
    const resposta = await api.removerDosGrupos(pedido.orgId, usuario.id, {
      grupos: escolhidos.map((grupo) => ({ organizationId: grupo.organizationId, grupoId: grupo.grupoId })),
    });
    setEnviando(false);
    if (!resposta.ok) {
      setErro(resposta.error);
      return;
    }
    setResultado(resposta.data);
  }

  const rotuloConfirmar = precisaDesativar
    ? escolhidos.length === 0
      ? "Só desativar"
      : `Desativar e remover de ${escolhidos.length} ${escolhidos.length === 1 ? "grupo" : "grupos"}`
    : `Remover de ${escolhidos.length} ${escolhidos.length === 1 ? "grupo" : "grupos"}`;

  const total = pedido.grupos.length;

  return (
    <Modal
      open
      title={
        resultado
          ? pedido.desativar
            ? "Cadastro desativado"
            : "Resultado da remoção"
          : pedido.desativar
            ? `Desativar ${usuario.nome}?`
            : `Remover ${usuario.nome} dos grupos?`
      }
      subtitle={
        resultado
          ? usuario.nome
          : `${usuario.nome} está em ${total} ${total === 1 ? "grupo" : "grupos"} do WhatsApp atendidos pelo Max.`
      }
      size="md"
      onClose={fechar}
      footer={
        resultado ? (
          <button type="button" className="btn btn-primary" onClick={fechar} data-autofocus>
            Fechar
          </button>
        ) : (
          <>
            <button type="button" className="btn" onClick={fechar} disabled={enviando}>
              {pedido.desativar && !desativado ? "Cancelar" : "Agora não"}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void confirmar()}
              disabled={enviando || bloqueado || (!precisaDesativar && escolhidos.length === 0)}
              title={bloqueado ? motivoBloqueio : undefined}
              data-autofocus
            >
              {enviando ? <Loader2 size={14} className="spin" /> : <UserMinus size={14} />}
              {rotuloConfirmar}
            </button>
          </>
        )
      }
    >
      <div className="form-stack">
        {erro ? <ErrorAlert erro={erro} /> : null}

        {resultado ? (
          <>
            {pedido.desativar ? (
              <p className="text-sm text-2">
                O cadastro de {usuario.nome} foi desativado: o Max deixa de atender essa pessoa.
              </p>
            ) : null}
            {resultado.removidos.length > 0 ? (
              <div className="stack-sm">
                <div className="wa-drawer-section-title">
                  Saiu de {resultado.removidos.length} {resultado.removidos.length === 1 ? "grupo" : "grupos"}
                </div>
                <ul className="stack-sm" style={{ margin: 0, paddingLeft: 0, listStyle: "none" }}>
                  {resultado.removidos.map((grupo) => (
                    <li key={grupo.grupoId} className="row text-sm" style={{ gap: 6 }}>
                      <CheckCircle2 size={14} style={{ color: "var(--green-text)", flex: "0 0 auto" }} aria-hidden="true" />
                      {grupo.nome}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {resultado.falhas.length > 0 ? (
              <div className="stack-sm">
                <div className="wa-drawer-section-title">
                  Não deu para remover de {resultado.falhas.length} {resultado.falhas.length === 1 ? "grupo" : "grupos"}
                </div>
                <ul className="stack-sm" style={{ margin: 0, paddingLeft: 0, listStyle: "none" }}>
                  {resultado.falhas.map((falha) => (
                    <li key={falha.grupoId} className="row text-sm" style={{ gap: 6, alignItems: "flex-start" }}>
                      <XCircle size={14} style={{ color: "var(--red-text)", flex: "0 0 auto", marginTop: 2 }} aria-hidden="true" />
                      <span>
                        <span className="fw-500">{falha.nome}</span>: {falha.erro}
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="text-sm text-2">Remova a pessoa desses grupos pelo WhatsApp.</p>
              </div>
            ) : null}
            {naoRemoviveis.length > 0 ? (
              <p className="text-sm text-2">
                Ainda falta remover pelo WhatsApp: {naoRemoviveis.map((grupo) => grupo.nome).join(", ")}.
              </p>
            ) : null}
          </>
        ) : (
          <>
            {pedido.desativar ? (
              <p className="text-sm text-2">
                Com o cadastro desativado, o Max deixa de atender essa pessoa. Tire-a também dos grupos para que não veja
                mais as conversas da equipe.
              </p>
            ) : (
              <p className="text-sm text-2">
                O cadastro de {usuario.nome} foi desativado. Tire a pessoa também dos grupos para que não veja mais as
                conversas da equipe.
              </p>
            )}

            {removiveis.length > 0 ? (
              <div className="stack-sm">
                <div className="wa-drawer-section-title">Remover também dos grupos</div>
                <div className="wa-opcoes" role="group" aria-label="Grupos de onde remover">
                  {removiveis.map((grupo) => (
                    <label key={grupo.grupoId} className="check">
                      <input
                        type="checkbox"
                        checked={marcados.has(grupo.grupoId)}
                        onChange={() => alternar(grupo.grupoId)}
                        disabled={enviando}
                      />
                      <span className="fw-500">{grupo.nome}</span>
                      <span className="text-3 text-sm">{grupo.organizationNome}</span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}

            {naoRemoviveis.length > 0 ? (
              <div className="alert alert-warn">
                <AlertTriangle size={15} />
                <div className="alert-body">
                  <div className="alert-title">Estes grupos ficam para remover pelo WhatsApp</div>
                  <ul style={{ margin: "4px 0 0", paddingLeft: 16 }}>
                    {naoRemoviveis.map((grupo) => (
                      <li key={grupo.grupoId}>
                        <span className="fw-500">{grupo.nome}</span> ({grupo.organizationNome}): {AVISO_NUMERO_NAO_ADMIN}.
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}
