"use client";

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  Copy,
  FileText,
  FlaskConical,
  List,
  Lock,
  Network,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type { EffectiveAgent, SkillCatalogEntry } from "@maxima/shared-types";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { CloneAgentModal, DeleteAgentModal } from "@/components/studio/AgentActions";
import { MapaHierarquia } from "@/components/studio/MapaHierarquia";
import { NovoAgenteModal, type PresetNovoAgente } from "@/components/studio/NovoAgenteModal";
import { OrigemAgenteBadge, StatusDot } from "@/components/studio/StudioBadges";
import { api } from "@/lib/api";
import { assinaturaAgentes } from "@/lib/mapa-hierarquia";
import { linkPlaygroundAgente } from "@/lib/playground";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import {
  FILTRO_AGENTES_PADRAO,
  construirOrganograma,
  filtrarOrganograma,
  rotuloModelo,
  type FiltroAgentes,
} from "@/lib/studio";

type Visao = "lista" | "mapa";

/** Intervalo da busca periódica: mudanças de outro operador/Arquiteto aparecem em até ~15 s. */
const INTERVALO_ATUALIZACAO_MS = 15_000;

type Segmento = "todos" | "interna" | "fazendas" | "ponte" | "sandbox";

const SEGMENTOS: ReadonlyArray<{ id: Segmento; label: string }> = [
  { id: "todos", label: "Todos" },
  { id: "interna", label: "Interna" },
  { id: "fazendas", label: "Fazendas" },
  { id: "ponte", label: "Ponte B2B" },
  { id: "sandbox", label: "Sandbox" },
];

function filtroDoSegmento(segmento: Segmento, busca: string): FiltroAgentes {
  const base = { ...FILTRO_AGENTES_PADRAO, busca };
  if (segmento === "interna") return { ...base, frente: "interna" };
  if (segmento === "fazendas") return { ...base, frente: "cliente" };
  if (segmento === "ponte") return { ...base, frente: "ponte_b2b" };
  if (segmento === "sandbox") return { ...base, status: "sandbox" };
  return base;
}

function contarSegmento(agentes: readonly EffectiveAgent[], segmento: Segmento): number {
  if (segmento === "todos") return agentes.length;
  if (segmento === "sandbox") return agentes.filter((a) => a.status === "sandbox").length;
  const frente = segmento === "interna" ? "interna" : segmento === "fazendas" ? "cliente" : "ponte_b2b";
  return agentes.filter((a) => a.front === frente).length;
}

function hrefAgente(agentId: string): string {
  return `/agentes/${encodeURIComponent(agentId)}`;
}

function parar(event: MouseEvent) {
  event.stopPropagation();
}

function LinhaAgente({
  agente,
  pops,
  onClonar,
  onApagar,
}: {
  agente: EffectiveAgent;
  pops: number;
  onClonar: (agente: EffectiveAgent) => void;
  onApagar: (agente: EffectiveAgent) => void;
}) {
  const router = useRouter();
  const abrir = () => router.push(hrefAgente(agente.id));
  return (
    <div
      className={`list-row${agente.status === "inativo" ? " is-dim" : ""}`}
      data-agent-id={agente.id}
      role="link"
      tabIndex={0}
      aria-label={`Abrir ${agente.nome}`}
      onClick={abrir}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Enter") abrir();
      }}
    >
      <StatusDot status={agente.status} />
      <span className="row-id" title={agente.id}>
        {agente.id}
      </span>
      <span className="row-title">{agente.nome}</span>
      <span className="row-meta">
        {agente.source !== "canonical" ? <OrigemAgenteBadge source={agente.source} /> : null}
        {agente.requiresCrossModelAudit ? (
          <span className="chip" title="Auditoria Cross-Model obrigatória">
            <ShieldCheck size={12} /> Auditoria
          </span>
        ) : null}
        <span className="chip is-mono" title={agente.defaultModel}>
          {rotuloModelo(agente.defaultModel)}
        </span>
        <span className="chip" title="Ferramentas Determinísticas">
          <Wrench size={12} /> {agente.deterministicToolIds.length}
        </span>
        <span className="chip" title="POPs (SKILL.md)">
          <FileText size={12} /> {pops}
        </span>
      </span>
      <span className="row-actions" onClick={parar}>
        <Link href={hrefAgente(agente.id)} className="icon-btn is-sm" title="Editar" aria-label={`Editar ${agente.nome}`}>
          <Pencil size={13} />
        </Link>
        <button
          type="button"
          className="icon-btn is-sm"
          title={agente.isStructural ? "Agentes estruturais não podem ser clonados" : "Clonar"}
          aria-label={`Clonar ${agente.nome}`}
          disabled={agente.isStructural}
          onClick={() => onClonar(agente)}
        >
          <Copy size={13} />
        </button>
        <Link
          href={linkPlaygroundAgente(agente.id)}
          className="icon-btn is-sm"
          title="Testar no Playground"
          aria-label={`Testar ${agente.nome} no Playground`}
        >
          <FlaskConical size={13} />
        </Link>
        <button
          type="button"
          className="icon-btn is-sm"
          title={agente.isStructural ? "Agente estrutural de Nível 0: protegido" : "Apagar"}
          aria-label={`Apagar ${agente.nome}`}
          disabled={agente.isStructural}
          onClick={() => onApagar(agente)}
        >
          {agente.isStructural ? <Lock size={13} /> : <Trash2 size={13} />}
        </button>
      </span>
    </div>
  );
}

export default function StudioAgentesPage() {
  const router = useRouter();
  const toast = useToast();
  const { activeOrg, source } = useOrg();
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [skills, setSkills] = useState<SkillCatalogEntry[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [segmento, setSegmento] = useState<Segmento>("todos");
  const [visao, setVisao] = useState<Visao>("lista");
  const [busca, setBusca] = useState("");
  const [recolhidos, setRecolhidos] = useState<Set<string>>(() => new Set());
  const [novoAberto, setNovoAberto] = useState(false);
  const [preset, setPreset] = useState<PresetNovoAgente | null>(null);
  const [clonando, setClonando] = useState<EffectiveAgent | null>(null);
  const [apagando, setApagando] = useState<EffectiveAgent | null>(null);

  const carregar = useCallback(async () => {
    const [lista, catalogo] = await Promise.all([api.listarAgentes(activeOrg.id), api.listarSkills(activeOrg.id)]);
    const novos = lista.data.agentes;
    // Só troca o estado quando algo mudou: evita reaquecer o Mapa a cada busca periódica.
    setAgentes((atual) => (assinaturaAgentes(atual) === assinaturaAgentes(novos) ? atual : novos));
    setSkills(catalogo.data);
    setCarregando(false);
  }, [activeOrg.id]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useAtualizacaoPeriodica(carregar, INTERVALO_ATUALIZACAO_MS);

  // Visão inicial pela URL (?visao=mapa) para link direto; sem useSearchParams (evita Suspense).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("visao") === "mapa") setVisao("mapa");
  }, []);

  function trocarVisao(proxima: Visao) {
    setVisao(proxima);
    const url = new URL(window.location.href);
    if (proxima === "mapa") url.searchParams.set("visao", "mapa");
    else url.searchParams.delete("visao");
    window.history.replaceState(window.history.state, "", url);
  }

  const popsPorAgente = useMemo(() => {
    const mapa = new Map<string, number>();
    for (const skill of skills) mapa.set(skill.agentId, (mapa.get(skill.agentId) ?? 0) + 1);
    return mapa;
  }, [skills]);

  const organograma = useMemo(() => construirOrganograma(agentes), [agentes]);
  const filtro = useMemo(() => filtroDoSegmento(segmento, busca), [segmento, busca]);
  const visivel = useMemo(() => filtrarOrganograma(organograma, filtro), [organograma, filtro]);

  function alternarGrupo(id: string) {
    setRecolhidos((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(id)) proximo.delete(id);
      else proximo.add(id);
      return proximo;
    });
  }

  function abrirNovo(novoPreset: PresetNovoAgente | null) {
    setPreset(novoPreset);
    setNovoAberto(true);
  }

  const offline = source !== "live";
  const linha = (agente: EffectiveAgent) => (
    <LinhaAgente
      key={agente.id}
      agente={agente}
      pops={popsPorAgente.get(agente.id) ?? 0}
      onClonar={setClonando}
      onApagar={setApagando}
    />
  );

  const semResultados = !carregando && visivel.total === 0;

  return (
    <>
      <Topbar
        crumbs={[{ label: "Studio de Agentes" }]}
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => abrirNovo(null)}
            disabled={offline}
            title={offline ? "mastra-server indisponível" : undefined}
          >
            <Plus size={14} /> Novo agente
          </button>
        }
      />
      <div className="view-bar">
        <div className="pill-tabs" role="tablist" aria-label="Filtrar agentes">
          {SEGMENTOS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={segmento === item.id}
              className={`pill-tab${segmento === item.id ? " is-active" : ""}`}
              onClick={() => setSegmento(item.id)}
            >
              {item.label}
              <span className="pill-count">{contarSegmento(agentes, item.id)}</span>
            </button>
          ))}
        </div>
        <span className="spacer" />
        <div className="segmented" role="tablist" aria-label="Visão">
          <button
            type="button"
            role="tab"
            aria-selected={visao === "lista"}
            className={`segmented-item${visao === "lista" ? " is-active" : ""}`}
            onClick={() => trocarVisao("lista")}
          >
            <List size={13} /> Lista
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={visao === "mapa"}
            className={`segmented-item${visao === "mapa" ? " is-active" : ""}`}
            onClick={() => trocarVisao("mapa")}
          >
            <Network size={13} /> Mapa
          </button>
        </div>
        <label className="search-input">
          <Search size={13} />
          <input
            className="input"
            placeholder="Filtrar por nome, ID ou ferramenta…"
            value={busca}
            onChange={(event) => setBusca(event.target.value)}
            aria-label="Filtrar agentes"
          />
        </label>
        {busca ? (
          <button type="button" className="icon-btn" aria-label="Limpar filtro" onClick={() => setBusca("")}>
            <X size={14} />
          </button>
        ) : null}
      </div>

      {visao === "mapa" && !carregando ? (
        <MapaHierarquia agentes={agentes} filtro={filtro} />
      ) : (
      <div className="canvas-scroll">
        {carregando ? (
          <div className="list">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="skeleton" style={{ height: i % 3 === 0 ? 34 : 26, margin: "8px 10px" }} />
            ))}
          </div>
        ) : semResultados ? (
          <div className="empty">
            <Search size={20} />
            <span className="empty-title">Nenhum agente corresponde ao filtro</span>
            <span>Ajuste a busca ou troque o segmento.</span>
          </div>
        ) : (
          <div className="list">
            {visivel.estruturais.length > 0 ? (
              <section className="list-group" aria-label="Nível 0 · Estruturais">
                <div className="list-group-header">
                  <button
                    type="button"
                    className={`collapse-btn${recolhidos.has("nivel-0") ? " is-collapsed" : ""}`}
                    aria-label="Recolher grupo"
                    aria-expanded={!recolhidos.has("nivel-0")}
                    onClick={() => alternarGrupo("nivel-0")}
                  >
                    <ChevronDown size={14} />
                  </button>
                  <span className="list-group-title">
                    <Lock size={13} className="text-3" />
                    Nível 0 · Estruturais
                  </span>
                  <span className="list-group-count">{visivel.estruturais.length}</span>
                  <span className="list-group-sub">· protegidos contra exclusão</span>
                </div>
                {!recolhidos.has("nivel-0") ? visivel.estruturais.map(linha) : null}
              </section>
            ) : null}

            {visivel.diretores.map(({ diretor, subordinados }) => {
              const recolhido = recolhidos.has(diretor.id);
              return (
                <section className="list-group" key={diretor.id} aria-label={diretor.nome}>
                  <div className="list-group-header" data-agent-id={diretor.id}>
                    <button
                      type="button"
                      className={`collapse-btn${recolhido ? " is-collapsed" : ""}`}
                      aria-label={recolhido ? "Expandir grupo" : "Recolher grupo"}
                      aria-expanded={!recolhido}
                      onClick={() => alternarGrupo(diretor.id)}
                    >
                      <ChevronDown size={14} />
                    </button>
                    <StatusDot status={diretor.status} />
                    <span className="list-group-title truncate">
                      <Link href={hrefAgente(diretor.id)} className="truncate">
                        {diretor.nome}
                      </Link>
                    </span>
                    <span className="list-group-count">{subordinados.length}</span>
                    <span className="id-mono" style={{ fontSize: 11.5 }}>
                      {diretor.id}
                    </span>
                    <span className="list-group-actions">
                      <Link
                        href={hrefAgente(diretor.id)}
                        className="icon-btn is-sm"
                        title="Abrir Diretor no Inspector"
                        aria-label={`Abrir ${diretor.nome}`}
                      >
                        <Pencil size={13} />
                      </Link>
                      <button
                        type="button"
                        className="icon-btn is-sm"
                        title={`Novo especialista sob ${diretor.nome}`}
                        aria-label={`Novo especialista sob ${diretor.nome}`}
                        disabled={offline}
                        onClick={() =>
                          abrirNovo({
                            tier: 2,
                            parentDirectorId: diretor.id,
                            ...(diretor.front !== "estrutural" ? { front: diretor.front } : {}),
                          })
                        }
                      >
                        <Plus size={14} />
                      </button>
                    </span>
                  </div>
                  {!recolhido ? (
                    subordinados.length > 0 ? (
                      subordinados.map(linha)
                    ) : (
                      <div className="list-empty">Nenhum especialista vigente sob este Diretor.</div>
                    )
                  ) : null}
                </section>
              );
            })}

            {visivel.orfaos.length > 0 ? (
              <section className="list-group" aria-label="Sem Diretor">
                <div className="list-group-header">
                  <span className="list-group-title">Sem Diretor vigente</span>
                  <span className="list-group-count">{visivel.orfaos.length}</span>
                </div>
                {visivel.orfaos.map(linha)}
              </section>
            ) : null}
          </div>
        )}
      </div>
      )}

      <NovoAgenteModal
        open={novoAberto}
        onClose={() => setNovoAberto(false)}
        orgId={activeOrg.id}
        agentes={agentes}
        preset={preset}
        onCriado={(agente) => {
          setNovoAberto(false);
          setAgentes((atual) => [...atual.filter((item) => item.id !== agente.id), agente]);
          setSegmento("todos");
          setBusca("");
          void carregar();
          toast.success(`Agente “${agente.nome}” criado`, `${agente.id} · ${agente.status === "sandbox" ? "Sandbox" : "Ativo"}`, {
            rotulo: "Abrir no Inspector",
            onClick: () => router.push(hrefAgente(agente.id)),
          });
        }}
        onPropostaCriada={(rascunho) => {
          setNovoAberto(false);
          void carregar();
          toast.success(
            "Proposta do Arquiteto criada em Sandbox",
            `${rascunho.nome} aguarda Aprovação Humana Nível 4.`,
          );
        }}
      />
      <CloneAgentModal
        agente={clonando}
        agentes={agentes}
        onClose={() => setClonando(null)}
        onClonado={(clone) => {
          setClonando(null);
          setAgentes((atual) => [...atual, clone]);
          void carregar();
          toast.success(`Clone “${clone.nome}” criado em Sandbox`, clone.id, {
            rotulo: "Abrir no Inspector",
            onClick: () => router.push(hrefAgente(clone.id)),
          });
        }}
      />
      <DeleteAgentModal
        agente={apagando}
        agentes={agentes}
        onClose={() => setApagando(null)}
        onApagado={(resultado, agente) => {
          setApagando(null);
          setAgentes((atual) => atual.filter((item) => item.id !== agente.id));
          void carregar();
          toast.success(
            resultado.modo === "tombstone" ? `“${agente.nome}” ocultado nesta Organização` : `“${agente.nome}” apagado`,
          );
        }}
      />
    </>
  );
}
