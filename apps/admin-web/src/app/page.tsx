"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Bot,
  CheckCircle2,
  ChevronRight,
  FlaskConical,
  Lock,
  MessageCircle,
  RefreshCw,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { EffectiveAgent, SkillCatalogEntry, TelaVermelha } from "@maxima/shared-types";
import { PageFrame } from "@/components/Topbar";
import { useOrg } from "@/components/OrgContext";
import { StatusDot } from "@/components/studio/StudioBadges";
import { api, motivoSemAcesso } from "@/lib/api";
import { ROTULOS_FRONT, ROTULOS_MOTIVO_TELA, formatarDataHora } from "@/lib/labels";
import { linkTelaVermelha } from "@/lib/playground";
import { construirOrganograma, contarPorStatus } from "@/lib/studio";
import type { HealthBlock, HealthStatus } from "@/lib/types";

const LIMITE_TELAS = 6;

interface Dados {
  telas: TelaVermelha[];
  /** Motivo do 403 das Telas Vermelhas (`null` quando o operador pode lê-las). */
  telasSemAcesso: string | null;
  agentes: EffectiveAgent[];
  skills: SkillCatalogEntry[];
}

interface Atalho {
  href: string;
  titulo: string;
  descricao: string;
  icone: LucideIcon;
}

const ATALHOS: readonly Atalho[] = [
  {
    href: "/hierarquia",
    titulo: "Studio de Agentes",
    descricao: "Hierarquia, treinamento e POPs de cada agente",
    icone: Bot,
  },
  {
    href: "/playground",
    titulo: "Playground",
    descricao: "Simule conversas de WhatsApp com qualquer persona",
    icone: FlaskConical,
  },
  {
    href: "/whatsapp",
    titulo: "WhatsApp",
    descricao: "Sessões WAHA, QR Code e fila de pacing",
    icone: MessageCircle,
  },
  {
    href: "/ferramentas",
    titulo: "Ferramentas",
    descricao: "Concessões de Ferramenta Externa e credenciais",
    icone: Wrench,
  },
];

/** "há 5 min", "há 3 h", "ontem", "há 4 d" ou "12 dez" para datas mais antigas. */
function tempoRelativo(iso: string): string {
  const data = new Date(iso);
  const ms = Date.now() - data.getTime();
  if (Number.isNaN(ms)) return "—";
  const minutos = Math.floor(ms / 60_000);
  if (minutos < 1) return "agora";
  if (minutos < 60) return `há ${minutos} min`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `há ${horas} h`;
  const dias = Math.floor(horas / 24);
  if (dias === 1) return "ontem";
  if (dias < 7) return `há ${dias} d`;
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "numeric", month: "short" })
    .format(data)
    .replace(".", "");
}

function estadoApi(health: HealthStatus, alcancavel: boolean): { rotulo: string; dot: string } {
  if (!alcancavel || health.status === "offline") return { rotulo: "Indisponível", dot: "is-red" };
  if (health.status === "degraded") return { rotulo: "Instável", dot: "is-amber" };
  return { rotulo: "Operacional", dot: "is-green" };
}

const DOT_BLOCO: Record<HealthBlock["status"], string> = { ok: "is-green", degraded: "is-amber", offline: "is-red" };
const ROTULO_BLOCO: Record<HealthBlock["status"], string> = {
  ok: "Operacional",
  degraded: "Atenção",
  offline: "Offline",
};

export default function VisaoGeralPage() {
  const { activeOrg, health, healthSource, refreshHealth, refreshTelas } = useOrg();
  const [dados, setDados] = useState<Dados | null>(null);
  const [atualizando, setAtualizando] = useState(false);

  const carregar = useCallback(async (orgId: string) => {
    const [telasRes, agentesRes, skillsRes] = await Promise.all([
      api.listTelasVermelhas(orgId),
      api.listAgentes(orgId),
      api.listSkills(orgId),
    ]);
    return { telas: telasRes.data, telasSemAcesso: motivoSemAcesso(telasRes), agentes: agentesRes.data.agentes, skills: skillsRes.data };
  }, []);

  useEffect(() => {
    let ativo = true;
    void carregar(activeOrg.id).then((resultado) => {
      if (ativo) setDados(resultado);
    });
    return () => {
      ativo = false;
    };
  }, [activeOrg.id, carregar]);

  async function atualizar() {
    setAtualizando(true);
    const [resultado] = await Promise.all([carregar(activeOrg.id), refreshHealth(), refreshTelas()]);
    setDados(resultado);
    setAtualizando(false);
  }

  const telasAbertas = useMemo(
    () =>
      (dados?.telas ?? [])
        .filter((tela) => tela.status === "aberta")
        .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm)),
    [dados],
  );
  const statusAgentes = useMemo(() => contarPorStatus(dados?.agentes ?? []), [dados]);
  const organograma = useMemo(() => construirOrganograma(dados?.agentes ?? []), [dados]);
  const totalSkills = dados ? dados.skills.length : (health.skills ?? null);
  const skillsComOverride = dados?.skills.filter((skill) => skill.hasOverride).length ?? 0;

  const estado = estadoApi(health, healthSource === "live");
  const subApi = [
    health.governanceStore ? `GovernanceStore ${health.governanceStore}` : null,
    health.memoria ? `memória ${health.memoria}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const carregando = dados === null;

  return (
    <PageFrame
      crumbs={[{ label: "Visão Geral" }]}
      actions={
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void atualizar()} disabled={atualizando}>
          <RefreshCw size={13} className={atualizando ? "spin" : undefined} />
          {atualizando ? "Atualizando…" : "Atualizar"}
        </button>
      }
    >
      <div className="page ov">
        <header className="page-head">
          <div className="grow">
            <h1 className="page-title">Visão Geral</h1>
            <p className="page-desc">
              Saúde do mastra-server, agentes efetivos e pendências de Aprovação Humana de {activeOrg.nome}.
            </p>
          </div>
        </header>

        <section className="stat-strip" aria-label="Indicadores">
          <div className="stat">
            <span className="stat-label">API</span>
            <span className="stat-value ov-stat-status">
              <span className={`dot ${estado.dot}`} aria-hidden="true" />
              {estado.rotulo}
            </span>
            <span className="stat-sub truncate" title={subApi || undefined}>
              {subApi || (healthSource === "live" ? "Sondagem ao vivo" : "mastra-server sem resposta")}
            </span>
          </div>

          <div className="stat">
            <span className="stat-label">Agentes</span>
            {carregando ? (
              <span className="skeleton ov-skel-value" />
            ) : (
              <span className="stat-value">{dados.agentes.length}</span>
            )}
            <span className="stat-sub">
              {carregando ? "Carregando…" : `${statusAgentes.ativo} ativos · ${statusAgentes.sandbox} sandbox`}
            </span>
          </div>

          <div className="stat">
            <span className="stat-label">Skills / POPs</span>
            {totalSkills === null ? (
              <span className="skeleton ov-skel-value" />
            ) : (
              <span className="stat-value">{totalSkills}</span>
            )}
            <span className="stat-sub">
              {carregando
                ? "Carregando…"
                : skillsComOverride > 0
                  ? `${skillsComOverride} com override nesta Organização`
                  : "Catálogo canônico do Git"}
            </span>
          </div>

          <Link href="/telas-vermelhas" className="stat ov-stat-link">
            <span className="stat-label">
              Telas Vermelhas abertas
              <ChevronRight size={13} className="ov-stat-chevron" aria-hidden="true" />
            </span>
            {carregando ? (
              <span className="skeleton ov-skel-value" />
            ) : (
              <span className={`stat-value${telasAbertas.length > 0 ? " ov-is-alert" : ""}`}>
                {dados.telasSemAcesso ? "—" : telasAbertas.length}
              </span>
            )}
            <span className="stat-sub">
              {carregando
                ? "Carregando…"
                : dados.telasSemAcesso
                  ? "Sem acesso nesta Organização"
                  : telasAbertas.length > 0
                  ? "Aguardando Aprovação Humana"
                  : "Nenhuma pendência"}
            </span>
          </Link>
        </section>

        <section className="section">
          <div className="section-head">
            <div className="grow">
              <h2 className="section-title">Telas Vermelhas abertas</h2>
              <p className="section-desc">Execuções bloqueadas até a decisão de um aprovador Nível 4.</p>
            </div>
            {telasAbertas.length > 0 ? (
              <Link href="/telas-vermelhas" className="btn btn-ghost btn-sm">
                Ver todas <span className="text-3">{telasAbertas.length}</span>
              </Link>
            ) : null}
          </div>

          <div className="card ov-list">
            {carregando ? (
              <SkeletonLinhas quantidade={3} />
            ) : dados.telasSemAcesso ? (
              <div className="ov-empty">
                <Lock size={15} aria-hidden="true" />
                <span>Sem acesso às Telas Vermelhas desta Organização: pode haver pendência aberta. {dados.telasSemAcesso}</span>
              </div>
            ) : telasAbertas.length === 0 ? (
              <div className="ov-empty">
                <CheckCircle2 size={15} className="text-green" aria-hidden="true" />
                <span>Nenhuma Tela Vermelha aberta nesta Organização.</span>
              </div>
            ) : (
              telasAbertas.slice(0, LIMITE_TELAS).map((tela) => (
                <Link key={tela.id} href={linkTelaVermelha(tela.id)} className="list-row ov-row">
                  <span className="dot is-red" aria-hidden="true" />
                  <span className="row-title">
                    {ROTULOS_MOTIVO_TELA[tela.motivo]}
                    <span className="ov-row-resumo"> · {tela.resumo}</span>
                  </span>
                  <span className="row-meta">
                    <span className="chip is-mono">{tela.agentId}</span>
                  </span>
                  <span className="row-date ov-row-date" title={formatarDataHora(tela.criadoEm)}>
                    {tempoRelativo(tela.criadoEm)}
                  </span>
                </Link>
              ))
            )}
          </div>
        </section>

        <div className="ov-grid">
          <section className="section">
            <div className="section-head">
              <div className="grow">
                <h2 className="section-title">Agentes ativos</h2>
                <p className="section-desc">Hierarquia efetiva da Organização · Diretores e seus especialistas.</p>
              </div>
              <Link href="/hierarquia" className="btn btn-ghost btn-sm">
                Abrir Studio
              </Link>
            </div>

            <div className="card ov-list">
              {carregando ? (
                <SkeletonLinhas quantidade={6} />
              ) : organograma.total === 0 ? (
                <div className="ov-empty">
                  <Bot size={15} aria-hidden="true" />
                  <span>Nenhum agente efetivo nesta Organização.</span>
                </div>
              ) : (
                <>
                  {organograma.estruturais.length > 0 ? (
                    <div className="list-group">
                      <div className="list-group-header ov-group-header">
                        <span className="list-group-title">Nível 0 · Estrutural</span>
                        <span className="list-group-count">{organograma.estruturais.length}</span>
                      </div>
                      {organograma.estruturais.map((agente) => (
                        <LinhaAgente key={agente.id} agente={agente} meta={ROTULOS_FRONT[agente.front]} />
                      ))}
                    </div>
                  ) : null}
                  {organograma.diretores.length > 0 ? (
                    <div className="list-group">
                      <div className="list-group-header ov-group-header">
                        <span className="list-group-title">Nível 1 · Diretores de Domínio</span>
                        <span className="list-group-count">{organograma.diretores.length}</span>
                      </div>
                      {organograma.diretores.map(({ diretor, subordinados }) => {
                        const ativos = subordinados.filter((agente) => agente.status === "ativo").length;
                        return (
                          <LinhaAgente
                            key={diretor.id}
                            agente={diretor}
                            meta={
                              subordinados.length === 0
                                ? "Sem especialistas"
                                : `${subordinados.length} ${subordinados.length === 1 ? "especialista" : "especialistas"}${
                                    ativos < subordinados.length ? ` · ${ativos} ativos` : ""
                                  }`
                            }
                          />
                        );
                      })}
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </section>

          <div className="ov-side">
            {health.blocks.length > 0 ? (
              <section className="section">
                <div className="section-head">
                  <div className="grow">
                    <h2 className="section-title">Infraestrutura</h2>
                    <p className="section-desc">Última sondagem: {formatarDataHora(health.consultadoEm)}</p>
                  </div>
                </div>
                <div className="card">
                  {health.blocks.map((bloco) => (
                    <div key={bloco.id} className="card-row is-compact">
                      <span className={`dot ${DOT_BLOCO[bloco.status]}`} aria-hidden="true" />
                      <div className="card-row-main">
                        <div className="card-row-title">{bloco.nome}</div>
                        <div className="card-row-desc truncate" title={bloco.detalhe}>
                          {bloco.detalhe}
                        </div>
                      </div>
                      <span className="card-row-control text-sm">{ROTULO_BLOCO[bloco.status]}</span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="section">
              <div className="section-head">
                <h2 className="section-title">Atalhos</h2>
              </div>
              <nav className="card" aria-label="Atalhos">
                {ATALHOS.map((atalho) => {
                  const Icone = atalho.icone;
                  return (
                    <Link key={atalho.href} href={atalho.href} className="card-row is-compact is-link">
                      <span className="card-row-icon">
                        <Icone size={15} />
                      </span>
                      <div className="card-row-main">
                        <div className="card-row-title">{atalho.titulo}</div>
                        <div className="card-row-desc truncate">{atalho.descricao}</div>
                      </div>
                      <ChevronRight size={15} className="text-3" aria-hidden="true" />
                    </Link>
                  );
                })}
              </nav>
            </section>
          </div>
        </div>
      </div>
    </PageFrame>
  );
}

function LinhaAgente({ agente, meta }: { agente: EffectiveAgent; meta: string }) {
  return (
    <Link href={`/agentes/${encodeURIComponent(agente.id)}`} className="list-row ov-row">
      <StatusDot status={agente.status} />
      <span className="row-title">{agente.nome}</span>
      <span className="row-meta text-sm text-3">{meta}</span>
      <ChevronRight size={14} className="text-3" aria-hidden="true" />
    </Link>
  );
}

function SkeletonLinhas({ quantidade }: { quantidade: number }) {
  return (
    <div className="ov-skeleton" aria-busy="true" aria-label="Carregando">
      {Array.from({ length: quantidade }, (_, indice) => (
        <div key={indice} className="ov-skeleton-row">
          <span className="skeleton" style={{ width: 8, height: 8, borderRadius: "50%" }} />
          <span className="skeleton" style={{ height: 10, width: `${62 - indice * 6}%` }} />
          <span className="spacer" />
          <span className="skeleton" style={{ height: 10, width: 56 }} />
        </div>
      ))}
    </div>
  );
}
