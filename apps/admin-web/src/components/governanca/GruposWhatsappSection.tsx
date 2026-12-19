"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, MessagesSquare, RefreshCw } from "lucide-react";
import type { GrupoAreaResumo } from "@maxima/shared-types";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { formatarDataHora } from "@/lib/labels";
import type { ApiErrorInfo } from "@/lib/types";
import {
  SITUACAO_GRUPO_LABELS,
  TOM_SITUACAO_GRUPO,
  formatarQuando,
  linkDetalheGrupo,
  rotuloParticipantes,
  rotulosAreas,
  situacaoDoGrupo,
} from "@/lib/whatsapp-grupos";
import { LinhasCarregando } from "./OrganizacoesTab";

const MOTIVO_OFFLINE = "mastra-server indisponível: pausar e retomar o Max fica bloqueado.";

/**
 * Grupos de Área da Organização ativa (ADR-0015): Áreas, situação e participantes, com
 * pausar/retomar o Max. Configuração, membros e participantes ficam no detalhe em /whatsapp.
 */
export function GruposWhatsappSection() {
  const { activeOrg, source } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;
  const offline = source !== "live";

  const [grupos, setGrupos] = useState<GrupoAreaResumo[] | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [alternando, setAlternando] = useState<Set<string>>(() => new Set());

  const carregar = useCallback(async () => {
    setCarregando(true);
    const resposta = await api.listGruposArea(orgId);
    setCarregando(false);
    if (resposta.ok) {
      setGrupos(resposta.data);
      setErro(null);
    } else {
      setErro(resposta.error);
    }
  }, [orgId]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function alternarAtivo(grupo: GrupoAreaResumo) {
    if (offline || alternando.has(grupo.id)) return;
    const ativo = !grupo.ativo;
    const aplicar = (valor: GrupoAreaResumo) =>
      setGrupos((atual) => (atual ? atual.map((item) => (item.id === grupo.id ? valor : item)) : atual));
    aplicar({ ...grupo, ativo });
    setAlternando((atual) => new Set(atual).add(grupo.id));
    const resposta = await api.atualizarGrupoArea(orgId, grupo.id, { ativo });
    setAlternando((atual) => {
      const proximo = new Set(atual);
      proximo.delete(grupo.id);
      return proximo;
    });
    if (!resposta.ok) {
      aplicar(grupo);
      toast.error(ativo ? "Não foi possível retomar o Max" : "Não foi possível pausar o Max", resumoErro(resposta.error));
      return;
    }
    aplicar(resposta.data);
    toast.success(resposta.data.ativo ? "Max retomado no grupo" : "Max pausado no grupo", resposta.data.nome);
  }

  return (
    <section className="section">
      <div className="section-head">
        <div className="grow">
          <h2 className="section-title">Grupos de Área</h2>
          <p className="section-desc">
            Grupos do WhatsApp de {activeOrg.nome} atendidos pelo Max pelo Número da Máxima. Configuração, participantes
            e membros ficam no detalhe de cada grupo, na página WhatsApp.
          </p>
        </div>
        <button
          type="button"
          className="icon-btn"
          onClick={() => void carregar()}
          disabled={carregando}
          title="Atualizar os grupos"
          aria-label="Atualizar os grupos"
        >
          <RefreshCw size={14} className={carregando ? "spin" : undefined} />
        </button>
        <Link className="btn btn-sm" href="/whatsapp">
          Abrir WhatsApp <ArrowUpRight size={13} />
        </Link>
      </div>
      {erro ? (
        <div className="stack">
          <ErrorAlert erro={erro} titulo="Não foi possível carregar os grupos" />
          <div>
            <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
              <RefreshCw size={12} /> Tentar novamente
            </button>
          </div>
        </div>
      ) : (
        <div className="card">
          {grupos === null ? (
            <LinhasCarregando quantidade={2} />
          ) : grupos.length === 0 ? (
            <div className="empty">
              <MessagesSquare size={20} />
              <span className="empty-title">Nenhum Grupo de Área nesta Organização</span>
              <span>
                Crie os grupos em WhatsApp → Criar grupos, ou adicione o Número da Máxima a um grupo do WhatsApp e
                configure-o lá.
              </span>
            </div>
          ) : (
            grupos.map((grupo) => {
              const situacao = situacaoDoGrupo(grupo);
              return (
                <div key={grupo.id} className="card-row is-compact" data-grupo-id={grupo.id}>
                  <span className="card-row-icon" aria-hidden="true">
                    <MessagesSquare size={15} />
                  </span>
                  <div className="card-row-main">
                    <div className="card-row-title">
                      <span className="truncate">{grupo.nome}</span>
                      {grupo.unidadeNome ? <span className="badge">{grupo.unidadeNome}</span> : null}
                      <span className={`badge ${TOM_SITUACAO_GRUPO[situacao]}`}>{SITUACAO_GRUPO_LABELS[situacao]}</span>
                    </div>
                    <div className="card-row-desc row-wrap" style={{ gap: 6 }}>
                      {grupo.configurado ? (
                        <span className="wa-chips">
                          {rotulosAreas(grupo).map((area) => (
                            <span key={area} className={`wa-chip${grupo.todasAreas ? " is-todas" : ""}`}>
                              {area}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span>Sem Áreas</span>
                      )}
                      <span>· {rotuloParticipantes(grupo.participantes, grupo.naoCadastrados)} participantes</span>
                      <span title={grupo.ultimaMensagemEm ? formatarDataHora(grupo.ultimaMensagemEm) : undefined}>
                        · última mensagem {formatarQuando(grupo.ultimaMensagemEm)}
                      </span>
                    </div>
                  </div>
                  <span className="card-row-control">
                    {grupo.configurado ? (
                      <button
                        type="button"
                        role="switch"
                        className="toggle"
                        aria-checked={grupo.ativo}
                        aria-label={grupo.ativo ? `Pausar o Max em ${grupo.nome}` : `Retomar o Max em ${grupo.nome}`}
                        title={
                          offline
                            ? MOTIVO_OFFLINE
                            : grupo.ativo
                              ? "Max ativo: responde quando é chamado"
                              : "Max pausado: não responde neste grupo"
                        }
                        disabled={offline || alternando.has(grupo.id)}
                        onClick={() => void alternarAtivo(grupo)}
                      />
                    ) : null}
                    <Link className="btn btn-sm" href={linkDetalheGrupo(grupo.id, grupo.organizationId)}>
                      Abrir
                    </Link>
                  </span>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
