"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Users,
  X,
} from "lucide-react";
import {
  KIT_STATUS_LABELS,
  type GrupoAreaResumo,
  type GruposWhatsappVisaoGeral,
  type KitStatus,
  type KitWhatsapp,
  type NumeroMaxima,
  type Organizacao,
} from "@maxima/shared-types";
import { PageFrame, Topbar } from "@/components/Topbar";
import { ErrorAlert } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { ConfigurarGrupoModal, type AlvoConfiguracao } from "@/components/whatsapp/ConfigurarGrupoModal";
import { GrupoDetalhePainel } from "@/components/whatsapp/GrupoDetalhePainel";
import { KitProgressoModal } from "@/components/whatsapp/KitProgressoModal";
import { KitWizard } from "@/components/whatsapp/KitWizard";
import { NumeroMaximaCard } from "@/components/whatsapp/NumeroMaximaCard";
import { SessoesLegadoSection } from "@/components/whatsapp/SessoesLegadoSection";
import { api } from "@/lib/api";
import { formatarDataHora } from "@/lib/labels";
import type { ApiErrorInfo } from "@/lib/types";
import {
  FILTRO_GRUPOS_INICIAL,
  PERMISSOES_VAZIAS,
  SITUACAO_GRUPO_LABELS,
  SITUACOES_GRUPO,
  TOM_SITUACAO_GRUPO,
  avisarNumeroAtualizado,
  filtrarGrupos,
  formatarQuando,
  linkDetalheGrupo,
  organizacoesDosGrupos,
  organizacoesPermitidas,
  progressoKit,
  rotuloParticipantes,
  rotulosAreas,
  type FiltroGrupos,
  type LinhaGrupo,
  type SituacaoGrupo,
} from "@/lib/whatsapp-grupos";

const CRUMBS = [{ label: "WhatsApp" }] as const;

/** Cada consulta ao kit também o faz andar: o Admin consulta enquanto houver kit criando grupos. */
const INTERVALO_KIT_MS = 4_000;

const MOTIVO_OFFLINE = "mastra-server indisponível: as ações de WhatsApp ficam bloqueadas até a conexão voltar.";
const MOTIVO_SEM_ORGANIZACAO =
  "Você não configura grupos de nenhuma Organização: só o Nível 4 da Máxima e o CLC de cada Carteira configuram.";

interface KitAcompanhado {
  kit: KitWhatsapp;
  organizacaoNome: string;
}

interface AlvoDetalhe {
  organizationId: string;
  grupoId: string;
}

function nomeDaOrganizacao(
  organizationId: string,
  organizacoes: readonly Organizacao[],
  grupos: readonly GrupoAreaResumo[],
): string {
  return (
    organizacoes.find((org) => org.id === organizationId)?.nome ??
    grupos.find((grupo) => grupo.organizationId === organizationId)?.organizationNome ??
    "Organização"
  );
}

/** A leitura mais nova do mesmo kit (a visão geral e a consulta do kit podem chegar fora de ordem). */
function maisRecente(atual: KitWhatsapp, novo: KitWhatsapp): KitWhatsapp {
  return Date.parse(novo.atualizadoEm) >= Date.parse(atual.atualizadoEm) ? novo : atual;
}

function WhatsappView() {
  const { organizacoes, activeOrgId, source } = useOrg();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const grupoDaUrl = params.get("grupo");
  const orgDaUrl = params.get("org");

  const [visao, setVisao] = useState<GruposWhatsappVisaoGeral | null>(null);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [filtro, setFiltro] = useState<FiltroGrupos>(FILTRO_GRUPOS_INICIAL);
  const [configurando, setConfigurando] = useState<AlvoConfiguracao | null>(null);
  const [detalhe, setDetalhe] = useState<AlvoDetalhe | null>(null);
  const [criandoKit, setCriandoKit] = useState(false);
  const [kits, setKits] = useState<KitAcompanhado[]>([]);
  const [kitEmFoco, setKitEmFoco] = useState<string | null>(null);

  const bloqueado = source !== "live";
  const permissoes = visao?.permissoes ?? PERMISSOES_VAZIAS;
  const permitidas = useMemo(() => organizacoesPermitidas(organizacoes, permissoes), [organizacoes, permissoes]);
  const grupos = useMemo(() => visao?.grupos ?? [], [visao]);
  const aguardando = useMemo(() => visao?.aguardando ?? [], [visao]);
  const linhas = useMemo(() => filtrarGrupos(grupos, aguardando, filtro), [grupos, aguardando, filtro]);
  const opcoesOrganizacao = useMemo(() => organizacoesDosGrupos(grupos), [grupos]);
  const filtrando = filtro.busca.trim() !== "" || filtro.organizationId !== "" || filtro.situacao !== "";

  // Nomes das Organizações para os kits retomados (lidos dentro do carregamento).
  const contextoNomesRef = useRef({ organizacoes, grupos });
  contextoNomesRef.current = { organizacoes, grupos };

  const carregar = useCallback(async (opcoes?: { silencioso?: boolean }) => {
    if (!opcoes?.silencioso) setCarregando(true);
    const resposta = await api.getWhatsappVisaoGeral();
    setCarregando(false);
    if (!resposta.ok) {
      setErro(resposta.error);
      return;
    }
    setErro(null);
    setVisao(resposta.data);
    avisarNumeroAtualizado(resposta.data.numero);
    // Retoma o acompanhamento dos kits que ainda estão criando grupos.
    const { organizacoes: orgs } = contextoNomesRef.current;
    setKits((atuais) => {
      const proximos = [...atuais];
      for (const kit of resposta.data.kitsEmAndamento) {
        const indice = proximos.findIndex((item) => item.kit.id === kit.id);
        if (indice >= 0) {
          proximos[indice] = { ...proximos[indice]!, kit: maisRecente(proximos[indice]!.kit, kit) };
        } else {
          proximos.push({ kit, organizacaoNome: nomeDaOrganizacao(kit.organizationId, orgs, resposta.data.grupos) });
        }
      }
      return proximos;
    });
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  // Kits criando grupos: consulta a cada 4 s (também com a janela do kit fechada).
  const chaveKits = kits
    .filter((item) => item.kit.status === "em_andamento")
    .map((item) => `${item.kit.organizationId}/${item.kit.id}`)
    .join("|");
  const consultandoKitsRef = useRef(false);
  useEffect(() => {
    if (!chaveKits || bloqueado) return;
    const alvos = chaveKits.split("|").map((par) => {
      const [organizationId = "", kitId = ""] = par.split("/");
      return { organizationId, kitId };
    });
    const timer = window.setInterval(() => {
      if (consultandoKitsRef.current) return;
      consultandoKitsRef.current = true;
      void Promise.all(alvos.map((alvo) => api.getKitWhatsapp(alvo.organizationId, alvo.kitId)))
        .then((respostas) => {
          const novos = respostas.flatMap((resposta) => (resposta.ok ? [resposta.data] : []));
          if (novos.length === 0) return;
          setKits((atuais) =>
            atuais.map((item) => {
              const novo = novos.find((kit) => kit.id === item.kit.id);
              return novo ? { ...item, kit: maisRecente(item.kit, novo) } : item;
            }),
          );
        })
        .finally(() => {
          consultandoKitsRef.current = false;
        });
    }, INTERVALO_KIT_MS);
    return () => window.clearInterval(timer);
  }, [chaveKits, bloqueado]);

  // Kit que terminou: avisa e recarrega a tabela com os grupos novos.
  const statusDosKitsRef = useRef(new Map<string, KitStatus>());
  useEffect(() => {
    let terminou = false;
    for (const { kit, organizacaoNome } of kits) {
      const anterior = statusDosKitsRef.current.get(kit.id);
      statusDosKitsRef.current.set(kit.id, kit.status);
      if (anterior !== "em_andamento" || kit.status === "em_andamento") continue;
      terminou = true;
      const progresso = progressoKit(kit);
      if (kit.status === "concluido") {
        toast.success("Grupos criados", `${organizacaoNome} · ${progresso.rotulo}`);
      } else if (kit.status === "concluido_com_falhas") {
        toast.info(
          "Kit concluído com falhas",
          `${organizacaoNome} · ${progresso.criados} ${progresso.criados === 1 ? "grupo criado" : "grupos criados"}, ${progresso.falhas} com falha`,
        );
      } else {
        toast.error("O kit falhou", `${organizacaoNome}: veja o motivo no andamento do kit.`);
      }
    }
    if (terminou) void carregar({ silencioso: true });
  }, [kits, toast, carregar]);

  // `?grupo=<id>&org=<orgId>` abre o detalhe (links da governança e de Conversas).
  useEffect(() => {
    if (!grupoDaUrl) return;
    const achado = visao?.grupos.find((grupo) => grupo.id === grupoDaUrl);
    // Sem `org` (o shell tira o parâmetro no primeiro carregamento e ativa a Organização), espera a lista.
    const organizationId = achado?.organizationId ?? orgDaUrl ?? (visao ? activeOrgId : null);
    if (!organizationId) return;
    setDetalhe((atual) =>
      atual && atual.grupoId === grupoDaUrl && atual.organizationId === organizationId
        ? atual
        : { organizationId, grupoId: grupoDaUrl },
    );
  }, [grupoDaUrl, orgDaUrl, visao, activeOrgId]);

  const abrirDetalhe = useCallback(
    (grupo: Pick<GrupoAreaResumo, "id" | "organizationId">) => {
      setDetalhe({ organizationId: grupo.organizationId, grupoId: grupo.id });
      router.replace(linkDetalheGrupo(grupo.id, grupo.organizationId), { scroll: false });
    },
    [router],
  );

  const fecharDetalhe = useCallback(() => {
    setDetalhe(null);
    if (grupoDaUrl || orgDaUrl) router.replace("/whatsapp", { scroll: false });
  }, [router, grupoDaUrl, orgDaUrl]);

  function atualizarNumero(numero: NumeroMaxima) {
    setVisao((atual) => (atual ? { ...atual, numero } : atual));
    avisarNumeroAtualizado(numero);
  }

  function configurarAguardando(linha: Extract<LinhaGrupo, { tipo: "aguardando" }>) {
    if (bloqueado || permitidas.length === 0) return;
    setConfigurando({
      tipo: "aguardando",
      wahaGroupId: linha.grupo.wahaGroupId,
      nome: linha.grupo.nome,
      participantes: linha.grupo.participantes,
    });
  }

  function dispensarKit(kitId: string) {
    setKits((atuais) => atuais.filter((item) => item.kit.id !== kitId));
    if (kitEmFoco === kitId) setKitEmFoco(null);
  }

  const kitAberto = kits.find((item) => item.kit.id === kitEmFoco) ?? null;
  const motivoConfigurar = bloqueado ? MOTIVO_OFFLINE : permitidas.length === 0 ? MOTIVO_SEM_ORGANIZACAO : null;
  const motivoCriarGrupos = bloqueado
    ? MOTIVO_OFFLINE
    : !visao
      ? carregando
        ? "Carregando…"
        : "Não foi possível ler suas permissões de WhatsApp: atualize a página."
      : motivoConfigurar;
  const orgInicialKit =
    filtro.organizationId || (permitidas.some((org) => org.id === activeOrgId) ? activeOrgId : null);

  return (
    <PageFrame
      crumbs={CRUMBS}
      actions={
        <>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void carregar()}
            disabled={carregando}
            title="Atualizar o número e os grupos"
            aria-label="Atualizar o número e os grupos"
          >
            <RefreshCw size={15} className={carregando ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setCriandoKit(true)}
            disabled={motivoCriarGrupos !== null}
            title={motivoCriarGrupos ?? "O Número da Máxima cria um grupo Geral e um por Área"}
          >
            <Plus size={14} /> Criar grupos
          </button>
        </>
      }
    >
      <div className="wa-page">
        <header className="page-head">
          <div className="grow">
            <h1 className="page-title">WhatsApp</h1>
            <p className="page-desc">
              Um só número, o Número da Máxima, atende os Grupos de Área de todas as Organizações. Em cada grupo o Max
              responde só quando é chamado e só sobre as Áreas escolhidas; quem não tem cadastro é atendido até o nível
              do grupo.
            </p>
          </div>
        </header>

        {erro && !visao ? (
          <div className="stack" style={{ marginBottom: 24 }}>
            <ErrorAlert erro={erro} titulo="Não foi possível carregar o WhatsApp" />
            <div>
              <button type="button" className="btn btn-sm" onClick={() => void carregar()} disabled={carregando}>
                <RefreshCw size={12} className={carregando ? "spin" : undefined} /> Tentar novamente
              </button>
            </div>
          </div>
        ) : null}

        {visao ? (
          <section className="section">
            <NumeroMaximaCard
              numero={visao.numero}
              permissoes={permissoes}
              bloqueado={bloqueado}
              onNumero={atualizarNumero}
              onAtualizar={() => void carregar({ silencioso: true })}
            />
          </section>
        ) : carregando ? (
          <div className="loading-row">
            <Loader2 size={14} className="spin" /> Carregando o Número da Máxima e os grupos…
          </div>
        ) : null}

        {kits.length > 0 ? (
          <section className="section" aria-label="Criação de grupos">
            {kits.map(({ kit, organizacaoNome }) => {
              const progresso = progressoKit(kit);
              const porcentagem = progresso.total > 0 ? Math.round((progresso.feitos / progresso.total) * 100) : 0;
              return (
                <div key={kit.id} className="wa-kit-banner" role="status">
                  {!progresso.terminou ? (
                    <Loader2 size={15} className="spin" aria-hidden="true" />
                  ) : kit.status === "concluido" ? (
                    <CheckCircle2 size={15} style={{ color: "var(--green-text)" }} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={15} style={{ color: "var(--amber-text)" }} aria-hidden="true" />
                  )}
                  <div className="wa-kit-banner-main">
                    <span className="fw-500">{KIT_STATUS_LABELS[kit.status]}</span> · {organizacaoNome} ·{" "}
                    {progresso.rotulo}
                    {progresso.falhas > 0 ? ` · ${progresso.falhas} com falha` : ""}
                  </div>
                  {!progresso.terminou ? (
                    <div className={`wa-progress${progresso.falhas > 0 ? " is-falha" : ""}`} aria-hidden="true">
                      <div className="wa-progress-bar" style={{ width: `${porcentagem}%` }} />
                    </div>
                  ) : null}
                  <button type="button" className="btn btn-sm" onClick={() => setKitEmFoco(kit.id)}>
                    {progresso.terminou ? "Ver resultado" : "Ver andamento"}
                  </button>
                  {progresso.terminou ? (
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      onClick={() => dispensarKit(kit.id)}
                      title="Dispensar"
                      aria-label={`Dispensar o aviso do kit de ${organizacaoNome}`}
                    >
                      <X size={13} />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </section>
        ) : null}

        <section className="section">
          <div className="section-head">
            <div className="grow">
              <h2 className="section-title">Grupos de Área</h2>
              <p className="section-desc">
                Clique num grupo para ver participantes, membros e configuração. Grupos em que o número entrou e que
                ninguém configurou aparecem como “Aguardando configuração”.
              </p>
            </div>
          </div>

          {visao?.erroAoVivo ? (
            <p className="wa-aviso-discreto">
              <AlertTriangle size={13} />
              {/* O servidor já manda a frase completa (número desconectado ou falha ao ler os grupos). */}
              <span>{visao.erroAoVivo}</span>
            </p>
          ) : null}

          <div className="wa-filtros">
            <label className="search-input">
              <Search size={13} />
              <input
                className="input"
                placeholder="Buscar grupo, Unidade ou Organização…"
                value={filtro.busca}
                onChange={(event) => setFiltro((atual) => ({ ...atual, busca: event.target.value }))}
                aria-label="Buscar grupos"
              />
            </label>
            <select
              className="select"
              value={filtro.organizationId}
              onChange={(event) => setFiltro((atual) => ({ ...atual, organizationId: event.target.value }))}
              aria-label="Filtrar por Organização"
            >
              <option value="">Todas as Organizações</option>
              {opcoesOrganizacao.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.nome}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={filtro.situacao}
              onChange={(event) => setFiltro((atual) => ({ ...atual, situacao: event.target.value as SituacaoGrupo | "" }))}
              aria-label="Filtrar por situação"
            >
              <option value="">Todas as situações</option>
              {SITUACOES_GRUPO.map((situacao) => (
                <option key={situacao} value={situacao}>
                  {SITUACAO_GRUPO_LABELS[situacao]}
                </option>
              ))}
            </select>
            {filtrando ? (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setFiltro(FILTRO_GRUPOS_INICIAL)}>
                <X size={12} /> Limpar filtros
              </button>
            ) : null}
            <span className="spacer" />
            {visao ? (
              <span className="text-3 text-sm">
                {grupos.length} {grupos.length === 1 ? "grupo" : "grupos"}
                {aguardando.length > 0 ? ` · ${aguardando.length} aguardando` : ""}
              </span>
            ) : null}
          </div>

          {!visao ? (
            carregando ? null : (
              <div className="card">
                <div className="empty" style={{ padding: "28px 20px" }}>
                  <span>Os grupos aparecem aqui quando o mastra-server responder.</span>
                </div>
              </div>
            )
          ) : grupos.length === 0 && aguardando.length === 0 ? (
            <div className="card">
              <div className="empty" style={{ padding: "36px 24px" }}>
                <Users size={20} />
                <span className="empty-title">Nenhum grupo ainda</span>
                <span style={{ maxWidth: 520 }}>
                  Use “Criar grupos” para o Número da Máxima criar o kit de grupos de uma Organização, ou adicione o
                  número a um grupo do WhatsApp: ele aparece aqui como “Aguardando configuração”.
                </span>
              </div>
            </div>
          ) : linhas.length === 0 ? (
            <div className="card">
              <div className="empty" style={{ padding: "28px 20px" }}>
                <span>Nenhum grupo com esses filtros.</span>
                <button type="button" className="link-btn" onClick={() => setFiltro(FILTRO_GRUPOS_INICIAL)}>
                  Limpar filtros
                </button>
              </div>
            </div>
          ) : (
            <div className="wa-tabela" role="table" aria-label="Grupos de Área">
              <div className="wa-tabela-head" role="row">
                <span role="columnheader">Grupo</span>
                <span role="columnheader">Organização</span>
                <span role="columnheader">Áreas</span>
                <span role="columnheader">Participantes</span>
                <span role="columnheader">Situação</span>
                <span role="columnheader">Última mensagem</span>
                <span role="columnheader" className="wa-th-num" title="Respostas do Max nos últimos 7 dias">
                  Chamadas 7d
                </span>
                <span role="columnheader">
                  <span className="sr-only">Ações</span>
                </span>
              </div>
              {linhas.map((linha) =>
                linha.tipo === "aguardando" ? (
                  <div
                    key={linha.chave}
                    className="wa-tabela-row is-aguardando"
                    role="row"
                    onClick={() => configurarAguardando(linha)}
                  >
                    <div className="wa-cell-grupo" role="cell">
                      <strong title={linha.grupo.nome}>{linha.grupo.nome}</strong>
                      <span className="wa-cell-sub">Sem Organização · o Max não responde</span>
                    </div>
                    <div className="wa-cell wa-col-opcional text-3" role="cell">
                      —
                    </div>
                    <div className="wa-cell wa-col-opcional text-3" role="cell">
                      —
                    </div>
                    <div className="wa-cell wa-col-opcional" role="cell">
                      {linha.grupo.participantes}
                    </div>
                    <div className="wa-cell wa-col-opcional" role="cell">
                      <span className={`badge ${TOM_SITUACAO_GRUPO.aguardando}`}>{SITUACAO_GRUPO_LABELS.aguardando}</span>
                    </div>
                    <div className="wa-cell wa-col-opcional text-3" role="cell">
                      —
                    </div>
                    <div className="wa-cell wa-cell-num wa-col-opcional text-3" role="cell">
                      —
                    </div>
                    <div className="wa-cell-acoes" role="cell">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={(event) => {
                          event.stopPropagation();
                          configurarAguardando(linha);
                        }}
                        disabled={motivoConfigurar !== null}
                        title={motivoConfigurar ?? `Configurar “${linha.grupo.nome}”`}
                      >
                        <Settings2 size={12} /> Configurar
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    key={linha.chave}
                    className={`wa-tabela-row${detalhe?.grupoId === linha.grupo.id ? " is-selecionada" : ""}`}
                    role="row"
                    onClick={() => abrirDetalhe(linha.grupo)}
                  >
                    <div className="wa-cell-grupo" role="cell">
                      <strong title={linha.grupo.nome}>{linha.grupo.nome}</strong>
                      <span className="wa-cell-sub">{linha.grupo.unidadeNome ?? "Organização inteira"}</span>
                    </div>
                    <div className="wa-cell wa-col-opcional truncate" role="cell" title={linha.grupo.organizationNome}>
                      {linha.grupo.organizationNome}
                    </div>
                    <div className="wa-cell wa-col-opcional" role="cell">
                      {linha.grupo.configurado ? (
                        <span className="wa-chips">
                          {rotulosAreas(linha.grupo).map((area) => (
                            <span key={area} className={`wa-chip${linha.grupo.todasAreas ? " is-todas" : ""}`} title={area}>
                              {area}
                            </span>
                          ))}
                        </span>
                      ) : (
                        <span className="text-3">—</span>
                      )}
                    </div>
                    <div className="wa-cell wa-col-opcional" role="cell">
                      {rotuloParticipantes(linha.grupo.participantes, linha.grupo.naoCadastrados)}
                    </div>
                    <div className="wa-cell wa-col-opcional" role="cell">
                      <span className={`badge ${TOM_SITUACAO_GRUPO[linha.situacao]}`}>{SITUACAO_GRUPO_LABELS[linha.situacao]}</span>
                    </div>
                    <div
                      className="wa-cell wa-col-opcional"
                      role="cell"
                      title={linha.grupo.ultimaMensagemEm ? formatarDataHora(linha.grupo.ultimaMensagemEm) : undefined}
                    >
                      {formatarQuando(linha.grupo.ultimaMensagemEm)}
                    </div>
                    <div className="wa-cell wa-cell-num wa-col-opcional" role="cell">
                      {linha.grupo.chamadas7d}
                    </div>
                    <div className="wa-cell-acoes" role="cell">
                      <button
                        type="button"
                        className="icon-btn is-sm"
                        onClick={(event) => {
                          event.stopPropagation();
                          abrirDetalhe(linha.grupo);
                        }}
                        title="Abrir o detalhe do grupo"
                        aria-label={`Abrir o detalhe de ${linha.grupo.nome}`}
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  </div>
                ),
              )}
            </div>
          )}
        </section>

        <section className="section">
          <SessoesLegadoSection
            numeroMaxima={visao ? { organizationId: visao.numero.organizationId, sessionName: visao.numero.sessionName } : null}
          />
        </section>
      </div>

      <GrupoDetalhePainel
        alvo={detalhe}
        permissoes={permissoes}
        organizacoesPermitidas={permitidas}
        bloqueado={bloqueado}
        onClose={fecharDetalhe}
        onAlterado={() => void carregar({ silencioso: true })}
      />

      <ConfigurarGrupoModal
        alvo={configurando}
        organizacoes={permitidas}
        bloqueado={bloqueado}
        onClose={() => setConfigurando(null)}
        onSalvo={(grupo, primeira) => {
          setConfigurando(null);
          const abrir = { rotulo: "Abrir", onClick: () => abrirDetalhe(grupo) };
          if (grupo.aviso) toast.info(grupo.nome, grupo.aviso);
          else toast.success(primeira ? "Grupo configurado" : "Configuração salva", grupo.nome, abrir);
          void carregar({ silencioso: true });
        }}
      />

      <KitWizard
        open={criandoKit}
        organizacoes={permitidas}
        orgInicial={orgInicialKit}
        numeroConectado={visao?.numero.conectado ?? false}
        bloqueado={bloqueado}
        onClose={() => setCriandoKit(false)}
        onCriado={(kit, organizacaoNome) => {
          setCriandoKit(false);
          statusDosKitsRef.current.set(kit.id, kit.status);
          setKits((atuais) => [...atuais.filter((item) => item.kit.id !== kit.id), { kit, organizacaoNome }]);
          setKitEmFoco(kit.id);
          toast.success("Criação dos grupos começou", `${organizacaoNome} · ${progressoKit(kit).rotulo}`);
        }}
      />

      <KitProgressoModal
        kit={kitAberto?.kit ?? null}
        organizacaoNome={kitAberto?.organizacaoNome ?? null}
        onClose={() => setKitEmFoco(null)}
      />
    </PageFrame>
  );
}

export default function WhatsappPage() {
  return (
    <Suspense
      fallback={
        <>
          <Topbar crumbs={CRUMBS} />
          <div className="loading-row">
            <Loader2 size={14} className="spin" /> Carregando o WhatsApp…
          </div>
        </>
      }
    >
      <WhatsappView />
    </Suspense>
  );
}
