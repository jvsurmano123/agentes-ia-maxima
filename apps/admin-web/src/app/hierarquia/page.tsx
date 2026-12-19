"use client";

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ChevronDown,
  Copy,
  FileText,
  FlaskConical,
  Layers,
  List,
  Lock,
  Network,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Users,
  Wrench,
  X,
} from "lucide-react";
import type { AgenteOculto, DiretoriaAgente, EffectiveAgent, Equipe, Organizacao, SkillCatalogEntry } from "@maxima/shared-types";
import { useOrg } from "@/components/OrgContext";
import { Tabs } from "@/components/Tabs";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { CloneAgentModal, DeleteAgentModal } from "@/components/studio/AgentActions";
import { AgentesOcultosPanel } from "@/components/studio/AgentesOcultosPanel";
import { MapaHierarquia } from "@/components/studio/MapaHierarquia";
import { NovoAgenteModal, type PresetNovoAgente } from "@/components/studio/NovoAgenteModal";
import { TestarNaFazendaModal } from "@/components/studio/PromoverAgenteModal";
import { HerancaBadge, OrigemAgenteBadge, StatusDot } from "@/components/studio/StudioBadges";
import { api } from "@/lib/api";
import { resumoErro } from "@/components/ErrorAlert";
import {
  DESCRICOES_EQUIPE,
  ROTULOS_EQUIPE,
  ROTULO_SEGMENTO_DIRETORIA,
  descricaoRestauracao,
  diretoriasDoCatalogo,
  equipeDaCamada,
  escopoDaUrl,
  hrefAgenteNaCamada,
  type EscopoStudio,
} from "@/lib/equipes";
import { assinaturaAgentes } from "@/lib/mapa-hierarquia";
import { linkPlaygroundAgente } from "@/lib/playground";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import {
  FILTRO_AGENTES_PADRAO,
  construirOrganograma,
  filtrarOrganograma,
  rotuloModeloDoAgente,
  segueModeloPadrao,
  type FiltroAgentes,
} from "@/lib/studio";

type Visao = "lista" | "mapa";

/** Intervalo da busca periódica: mudanças de outro operador/Arquiteto aparecem em até ~15 s. */
const INTERVALO_ATUALIZACAO_MS = 15_000;

/** Segmento da lista: todos, uma Diretoria do catálogo exibido (ADR-0012) ou os em Sandbox. */
type Segmento = "todos" | "sandbox" | DiretoriaAgente;

function filtroDoSegmento(segmento: Segmento, busca: string): FiltroAgentes {
  const base = { ...FILTRO_AGENTES_PADRAO, busca };
  if (segmento === "todos") return base;
  if (segmento === "sandbox") return { ...base, status: "sandbox" };
  return { ...base, diretoria: segmento };
}

function contarSegmento(agentes: readonly EffectiveAgent[], segmento: Segmento): number {
  if (segmento === "todos") return agentes.length;
  if (segmento === "sandbox") return agentes.filter((a) => a.status === "sandbox").length;
  return agentes.filter((a) => a.diretoria === segmento).length;
}

/** Pedido de criação vindo da fila de Pedidos das fazendas (`?novo=arquiteto&demanda=…`). */
interface PedidoNaUrl {
  demanda: string;
  pedidoId: string | null;
}

function parar(event: MouseEvent) {
  event.stopPropagation();
}

function LinhaAgente({
  agente,
  pops,
  equipe,
  escopo,
  onClonar,
  onApagar,
  onTestar,
}: {
  agente: EffectiveAgent;
  pops: number;
  equipe: Equipe;
  escopo: EscopoStudio;
  onClonar: (agente: EffectiveAgent) => void;
  onApagar: (agente: EffectiveAgent) => void;
  onTestar: (agente: EffectiveAgent) => void;
}) {
  const router = useRouter();
  const href = hrefAgenteNaCamada(agente.id, escopo);
  const abrir = () => router.push(href);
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
        {agente.heranca ? (
          <HerancaBadge heranca={agente.heranca} equipe={equipe} ocultarPadrao />
        ) : agente.source !== "canonical" ? (
          <OrigemAgenteBadge source={agente.source} />
        ) : null}
        {agente.requiresCrossModelAudit ? (
          <span className="chip" title="Auditoria Cross-Model obrigatória">
            <ShieldCheck size={12} /> Auditoria
          </span>
        ) : null}
        <span
          className="chip is-mono"
          title={segueModeloPadrao(agente) ? "Padrão da plataforma: a Central de IA escolhe o modelo" : agente.defaultModel}
        >
          {rotuloModeloDoAgente(agente)}
        </span>
        <span className="chip" title="Ferramentas Determinísticas">
          <Wrench size={12} /> {agente.deterministicToolIds.length}
        </span>
        <span className="chip" title="POPs (SKILL.md)">
          <FileText size={12} /> {pops}
        </span>
      </span>
      <span className="row-actions" onClick={parar}>
        <Link href={href} className="icon-btn is-sm" title="Editar" aria-label={`Editar ${agente.nome}`}>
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
        <button
          type="button"
          className="icon-btn is-sm"
          title={escopo === "modelo_fazenda" ? "Testar no Playground de uma fazenda" : "Testar no Playground"}
          aria-label={`Testar ${agente.nome} no Playground`}
          onClick={() => onTestar(agente)}
        >
          <FlaskConical size={13} />
        </button>
        <button
          type="button"
          className="icon-btn is-sm"
          title={agente.isStructural ? "Agente estrutural de Nível 0: protegido" : "Apagar ou ocultar"}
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
  const { activeOrg, organizacoes, setActiveOrgId, source } = useOrg();
  const [escopo, setEscopo] = useState<EscopoStudio>("organizacao");
  const equipe = equipeDaCamada(activeOrg.tipo, escopo);
  const [agentes, setAgentes] = useState<EffectiveAgent[]>([]);
  const [ocultos, setOcultos] = useState<AgenteOculto[]>([]);
  const [skills, setSkills] = useState<SkillCatalogEntry[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [segmento, setSegmento] = useState<Segmento>("todos");
  const [visao, setVisao] = useState<Visao>("lista");
  const [busca, setBusca] = useState("");
  const [recolhidos, setRecolhidos] = useState<Set<string>>(() => new Set());
  const [novoAberto, setNovoAberto] = useState(false);
  const [preset, setPreset] = useState<PresetNovoAgente | null>(null);
  const [pedidoNaUrl, setPedidoNaUrl] = useState<PedidoNaUrl | null>(null);
  const [clonando, setClonando] = useState<EffectiveAgent | null>(null);
  const [apagando, setApagando] = useState<EffectiveAgent | null>(null);
  const [restaurando, setRestaurando] = useState<string | null>(null);
  const [testandoNoModelo, setTestandoNoModelo] = useState<EffectiveAgent | null>(null);
  /** A camada vem da URL: nada carrega antes de lê-la (evita buscar a Máxima e logo depois o Modelo). */
  const [urlLida, setUrlLida] = useState(false);

  // Camada, visão e pedido de criação pela URL (link direto); sem useSearchParams (evita Suspense).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setEscopo(escopoDaUrl(params, activeOrg.tipo));
    setUrlLida(true);
    if (params.get("visao") === "mapa") setVisao("mapa");
    const demanda = params.get("demanda");
    if (params.get("novo") === "arquiteto" && demanda) {
      setPedidoNaUrl({ demanda, pedidoId: params.get("pedido") });
      setPreset(null);
      setNovoAberto(true);
      const url = new URL(window.location.href);
      for (const chave of ["novo", "demanda", "pedido"]) url.searchParams.delete(chave);
      window.history.replaceState(window.history.state, "", url);
    }
  }, [activeOrg.tipo]);

  const carregar = useCallback(async () => {
    if (!urlLida) return;
    const [lista, catalogo] = await Promise.all([
      api.listarAgentes(activeOrg.id, escopo),
      api.listarSkills(activeOrg.id, escopo),
    ]);
    const novos = lista.data.agentes;
    // Só troca o estado quando algo mudou: evita reaquecer o Mapa a cada busca periódica.
    setAgentes((atual) => (assinaturaAgentes(atual) === assinaturaAgentes(novos) ? atual : novos));
    setOcultos(lista.data.ocultosDetalhe ?? []);
    setSkills(catalogo.data);
    setCarregando(false);
  }, [activeOrg.id, escopo, urlLida]);

  useEffect(() => {
    setCarregando(true);
    void carregar();
  }, [carregar]);

  useAtualizacaoPeriodica(carregar, INTERVALO_ATUALIZACAO_MS);

  function atualizarUrl(mudar: (url: URL) => void) {
    const url = new URL(window.location.href);
    mudar(url);
    window.history.replaceState(window.history.state, "", url);
  }

  function trocarVisao(proxima: Visao) {
    setVisao(proxima);
    atualizarUrl((url) => (proxima === "mapa" ? url.searchParams.set("visao", "mapa") : url.searchParams.delete("visao")));
  }

  function trocarEscopo(proximo: EscopoStudio) {
    if (proximo === escopo) return;
    setEscopo(proximo);
    setSegmento("todos");
    setAgentes([]);
    setOcultos([]);
    setCarregando(true);
    atualizarUrl((url) =>
      proximo === "modelo_fazenda" ? url.searchParams.set("escopo", "modelo_fazenda") : url.searchParams.delete("escopo"),
    );
  }

  const popsPorAgente = useMemo(() => {
    const mapa = new Map<string, number>();
    for (const skill of skills) mapa.set(skill.agentId, (mapa.get(skill.agentId) ?? 0) + 1);
    return mapa;
  }, [skills]);

  const segmentos = useMemo<Array<{ id: Segmento; label: string }>>(
    () => [
      { id: "todos", label: "Todos" },
      ...diretoriasDoCatalogo(agentes).map((diretoria) => ({ id: diretoria, label: ROTULO_SEGMENTO_DIRETORIA[diretoria] })),
      { id: "sandbox", label: "Sandbox" },
    ],
    [agentes],
  );

  // Segmento de uma Diretoria que sumiu do catálogo (troca de camada/Organização) volta a "Todos".
  useEffect(() => {
    if (!segmentos.some((item) => item.id === segmento)) setSegmento("todos");
  }, [segmentos, segmento]);

  const organograma = useMemo(() => construirOrganograma(agentes), [agentes]);
  const filtro = useMemo(() => filtroDoSegmento(segmento, busca), [segmento, busca]);
  const visivel = useMemo(() => filtrarOrganograma(organograma, filtro), [organograma, filtro]);
  const fazendas = useMemo<Organizacao[]>(() => organizacoes.filter((org) => org.tipo === "cliente"), [organizacoes]);

  function alternarGrupo(id: string) {
    setRecolhidos((atual) => {
      const proximo = new Set(atual);
      if (proximo.has(id)) proximo.delete(id);
      else proximo.add(id);
      return proximo;
    });
  }

  function abrirNovo(novoPreset: PresetNovoAgente | null) {
    setPedidoNaUrl(null);
    setPreset(novoPreset);
    setNovoAberto(true);
  }

  function testar(agente: EffectiveAgent) {
    if (escopo === "modelo_fazenda") {
      setTestandoNoModelo(agente);
      return;
    }
    router.push(linkPlaygroundAgente(agente.id));
  }

  async function restaurar(agentId: string) {
    setRestaurando(agentId);
    const resultado = await api.restaurarAgente(activeOrg.id, agentId, escopo);
    setRestaurando(null);
    if (!resultado.ok) {
      toast.error("Agente não restaurado", resumoErro(resultado.error));
      return;
    }
    toast.success(`“${resultado.data.nome}” restaurado`, descricaoRestauracao(resultado.data.heranca, equipe), {
      rotulo: "Abrir no Inspector",
      onClick: () => router.push(hrefAgenteNaCamada(agentId, escopo)),
    });
    void carregar();
  }

  const offline = source !== "live";
  const linha = (agente: EffectiveAgent) => (
    <LinhaAgente
      key={agente.id}
      agente={agente}
      pops={popsPorAgente.get(agente.id) ?? 0}
      equipe={equipe}
      escopo={escopo}
      onClonar={setClonando}
      onApagar={setApagando}
      onTestar={testar}
    />
  );

  const semResultados = !carregando && visivel.total === 0;
  const interna = activeOrg.tipo === "interna";

  return (
    <>
      <Topbar
        crumbs={
          escopo === "modelo_fazenda"
            ? [{ label: "Studio de Agentes", href: "/hierarquia" }, { label: "Modelo Fazenda" }]
            : [{ label: "Studio de Agentes" }]
        }
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => abrirNovo(null)}
            disabled={offline}
            title={offline ? "mastra-server indisponível" : undefined}
          >
            <Plus size={14} /> {escopo === "modelo_fazenda" ? "Novo agente no Modelo" : equipe === "fazenda" ? "Novo agente exclusivo" : "Novo agente"}
          </button>
        }
      />
      {interna ? (
        <div className="camada-bar">
          <Tabs<EscopoStudio>
            ariaLabel="Equipe exibida"
            active={escopo}
            onChange={trocarEscopo}
            tabs={[
              { id: "organizacao", label: ROTULOS_EQUIPE.maxima, icon: <Users size={14} /> },
              { id: "modelo_fazenda", label: ROTULOS_EQUIPE.modelo_fazenda, icon: <Layers size={14} /> },
            ]}
          />
          <span className="camada-desc">{DESCRICOES_EQUIPE[equipe]}</span>
        </div>
      ) : (
        <div className="camada-bar">
          <span className="camada-desc" style={{ marginLeft: 0, textAlign: "left", paddingTop: 9 }}>
            {DESCRICOES_EQUIPE.fazenda}
          </span>
        </div>
      )}
      <div className="view-bar">
        <div className="pill-tabs" role="tablist" aria-label="Filtrar agentes">
          {segmentos.map((item) => (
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
        <MapaHierarquia agentes={agentes} filtro={filtro} hrefAgente={(agentId) => hrefAgenteNaCamada(agentId, escopo)} />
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
                      <Link href={hrefAgenteNaCamada(diretor.id, escopo)} className="truncate">
                        {diretor.nome}
                      </Link>
                    </span>
                    <span className="list-group-count">{subordinados.length}</span>
                    <span className="id-mono" style={{ fontSize: 11.5 }}>
                      {diretor.id}
                    </span>
                    {diretor.heranca ? <HerancaBadge heranca={diretor.heranca} equipe={equipe} ocultarPadrao /> : null}
                    <span className="list-group-actions">
                      <Link
                        href={hrefAgenteNaCamada(diretor.id, escopo)}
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

            <AgentesOcultosPanel
              ocultos={ocultos}
              equipe={equipe}
              offline={offline}
              restaurando={restaurando}
              onRestaurar={(agentId) => void restaurar(agentId)}
            />
          </div>
        )}
      </div>
      )}

      <NovoAgenteModal
        open={novoAberto}
        onClose={() => {
          setNovoAberto(false);
          setPedidoNaUrl(null);
        }}
        orgId={activeOrg.id}
        escopo={escopo}
        equipe={equipe}
        agentes={agentes}
        preset={preset}
        demandaInicial={pedidoNaUrl?.demanda ?? null}
        onCriado={(agente) => {
          const vindoDePedido = pedidoNaUrl?.pedidoId ?? null;
          setNovoAberto(false);
          setPedidoNaUrl(null);
          setAgentes((atual) => [...atual.filter((item) => item.id !== agente.id), agente]);
          setSegmento("todos");
          setBusca("");
          void carregar();
          toast.success(
            `Agente “${agente.nome}” criado`,
            vindoDePedido
              ? `${agente.id} · ${agente.status === "sandbox" ? "Sandbox" : "Ativo"}. Depois de testar, marque o pedido como atendido.`
              : `${agente.id} · ${agente.status === "sandbox" ? "Sandbox" : "Ativo"}`,
            vindoDePedido
              ? { rotulo: "Voltar ao pedido", onClick: () => router.push(`/pedidos?id=${encodeURIComponent(vindoDePedido)}`) }
              : { rotulo: "Abrir no Inspector", onClick: () => router.push(hrefAgenteNaCamada(agente.id, escopo)) },
          );
        }}
        onPropostaCriada={(rascunho) => {
          const vindoDePedido = pedidoNaUrl?.pedidoId ?? null;
          setNovoAberto(false);
          setPedidoNaUrl(null);
          void carregar();
          toast.success(
            "Proposta do Arquiteto criada em Sandbox",
            vindoDePedido
              ? `${rascunho.nome} aguarda Aprovação Humana Nível 4. Depois, marque o pedido como atendido em Pedidos das fazendas.`
              : `${rascunho.nome} aguarda Aprovação Humana Nível 4.`,
            vindoDePedido
              ? { rotulo: "Voltar ao pedido", onClick: () => router.push(`/pedidos?id=${encodeURIComponent(vindoDePedido)}`) }
              : undefined,
          );
        }}
      />
      <CloneAgentModal
        agente={clonando}
        agentes={agentes}
        escopo={escopo}
        onClose={() => setClonando(null)}
        onClonado={(clone) => {
          setClonando(null);
          setAgentes((atual) => [...atual, clone]);
          void carregar();
          toast.success(`Clone “${clone.nome}” criado em Sandbox`, clone.id, {
            rotulo: "Abrir no Inspector",
            onClick: () => router.push(hrefAgenteNaCamada(clone.id, escopo)),
          });
        }}
      />
      <DeleteAgentModal
        agente={apagando}
        agentes={agentes}
        escopo={escopo}
        equipe={equipe}
        onClose={() => setApagando(null)}
        onApagado={(resultado, agente) => {
          setApagando(null);
          setAgentes((atual) => atual.filter((item) => item.id !== agente.id));
          void carregar();
          toast.success(
            resultado.modo === "tombstone" ? `“${agente.nome}” ocultado` : `“${agente.nome}” apagado`,
            resultado.modo === "tombstone" ? "Dá para restaurar no painel Agentes ocultos, no fim da lista." : undefined,
          );
        }}
      />
      <TestarNaFazendaModal
        open={testandoNoModelo !== null}
        fazendas={fazendas}
        agenteNome={testandoNoModelo?.nome ?? ""}
        onClose={() => setTestandoNoModelo(null)}
        onEscolher={(fazenda) => {
          const agentId = testandoNoModelo?.id;
          setTestandoNoModelo(null);
          if (!agentId) return;
          setActiveOrgId(fazenda.id);
          router.push(linkPlaygroundAgente(agentId));
        }}
      />
    </>
  );
}
