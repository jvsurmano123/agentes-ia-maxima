"use client";

import { useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Building2, ChevronRight, Factory, Loader2, MapPin, Pencil, Plus, Trash2 } from "lucide-react";
import type { Organizacao, Unidade } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { iniciaisOrg } from "@/components/Sidebar";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import {
  ROTULOS_TIPO_ORGANIZACAO,
  ROTULOS_TIPO_UNIDADE,
  formatarData,
  formatarIntervaloMs,
} from "@/lib/labels";
import {
  MOTIVO_INTERNA_NAO_APAGA,
  MOTIVO_INTERNA_NAO_DESATIVA,
  PARAMETROS_NUMERICOS,
  formParametrosDe,
  montarPatchOrganizacao,
  podeApagarOrganizacao,
  podeDesativarOrganizacao,
  resumoRemocaoOrganizacao,
  type FormParametros,
} from "@/lib/organizacoes";
import type { ApiErrorInfo } from "@/lib/types";

const AVISO_OFFLINE = "mastra-server indisponível — criar Organizações fica bloqueado até a conexão voltar.";
const AVISO_OFFLINE_EDICAO = "mastra-server indisponível — editar e apagar fica bloqueado até a conexão voltar.";

function IconeUnidade({ tipo }: { tipo: Unidade["tipo"] }) {
  if (tipo === "fazenda") return <MapPin size={15} />;
  if (tipo === "fabrica") return <Factory size={15} />;
  return <Building2 size={15} />;
}

export function OrgAvatar({ org }: { org: Pick<Organizacao, "nome" | "tipo"> }) {
  return (
    <span className={`ws-avatar is-lg${org.tipo === "cliente" ? " is-cliente" : ""}`} aria-hidden="true">
      {iniciaisOrg(org.nome)}
    </span>
  );
}

function slugificar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 55);
}

// ---------------------------------------------------------------------------
// Parâmetros de Metodologia: rótulo legível + valor formatado
// ---------------------------------------------------------------------------
const ROTULOS_PARAMETRO: Record<string, string> = {
  toleranciaBalancoKg: "Tolerância de balanço",
  toleranciaBalancaKg: "Tolerância da balança",
  margemMinimaPercentual: "Margem mínima",
  margemMinimaPct: "Margem mínima",
  fusoHorario: "Fuso horário",
  janelaPacingComercialMs: "Janela de pacing comercial",
  inicioRotinaCampo: "Início da rotina de campo",
  horarioRotinaCampo: "Horário da rotina de campo",
  horarioBriefing: "Horário do briefing",
  diasAlertaEstoqueNucleo: "Alerta de estoque de núcleo",
  regraDesvioColheitaPercentual: "Desvio de colheita tolerado",
  metaConsumoPctPv: "Meta de consumo (% PV)",
};

function rotuloParametro(chave: string): string {
  const conhecido = ROTULOS_PARAMETRO[chave];
  if (conhecido) return conhecido;
  const palavras = chave
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return palavras.charAt(0).toUpperCase() + palavras.slice(1);
}

function formatarNumero(valor: number): string {
  return valor.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

function formatarParametro(chave: string, valor: unknown): string {
  if (valor === null || valor === undefined) return "—";
  if (typeof valor === "boolean") return valor ? "Sim" : "Não";
  if (typeof valor === "number") {
    if (/(Percentual|Pct|PctPv)$/.test(chave)) return `${formatarNumero(valor)}%`;
    if (/Kg$/.test(chave)) return `${formatarNumero(valor)} kg`;
    if (/Ms$/.test(chave)) return formatarIntervaloMs(valor);
    if (/^dias/.test(chave)) return `${formatarNumero(valor)} ${valor === 1 ? "dia" : "dias"}`;
    return formatarNumero(valor);
  }
  if (typeof valor === "string") return valor;
  try {
    return JSON.stringify(valor);
  } catch {
    return String(valor);
  }
}

// ---------------------------------------------------------------------------
// Página
// ---------------------------------------------------------------------------
interface FormOrganizacao {
  nome: string;
  slug: string;
  tipo: Organizacao["tipo"];
}

const FORM_INICIAL: FormOrganizacao = { nome: "", slug: "", tipo: "cliente" };

export function OrganizacoesTab() {
  const {
    activeOrg,
    activeOrgId,
    setActiveOrgId,
    organizacoes,
    registrarOrganizacao,
    atualizarOrganizacaoLocal,
    removerOrganizacaoLocal,
    source,
  } = useOrg();
  const toast = useToast();
  const offline = source === "preview";

  const [unidades, setUnidades] = useState<Unidade[] | null>(null);
  const [recarregarUnidades, setRecarregarUnidades] = useState(0);
  const [modalUnidade, setModalUnidade] = useState(false);
  const [editandoUnidade, setEditandoUnidade] = useState<Unidade | null>(null);
  const [apagandoUnidade, setApagandoUnidade] = useState<Unidade | null>(null);
  const [editandoOrg, setEditandoOrg] = useState<Organizacao | null>(null);
  const [apagandoOrg, setApagandoOrg] = useState<Organizacao | null>(null);

  const [modalAberta, setModalAberta] = useState(false);
  const [form, setForm] = useState<FormOrganizacao>(FORM_INICIAL);
  const [slugEditado, setSlugEditado] = useState(false);
  const [erroValidacao, setErroValidacao] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let ativo = true;
    const orgId = activeOrg.id;
    void api.listUnidades(orgId).then((resposta) => {
      if (ativo) setUnidades(resposta.data);
    });
    return () => {
      ativo = false;
    };
  }, [activeOrg.id, recarregarUnidades]);
  const parametros = Object.entries(activeOrg.parametrosMetodologia ?? {});

  function abrirModal() {
    setForm(FORM_INICIAL);
    setSlugEditado(false);
    setErroValidacao(null);
    setErroApi(null);
    setModalAberta(true);
  }

  function fecharModal() {
    if (!enviando) setModalAberta(false);
  }

  async function criarOrganizacao(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (offline || enviando) return;
    const nome = form.nome.trim();
    const slug = form.slug.trim();
    if (nome.length < 2) {
      setErroValidacao("Informe o nome da Organização com pelo menos 2 caracteres.");
      return;
    }
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) {
      setErroValidacao("O slug deve ter de 2 a 63 caracteres: letras minúsculas, números e hífen.");
      return;
    }
    if (organizacoes.some((org) => org.slug === slug)) {
      setErroValidacao("Já existe uma Organização com este slug.");
      return;
    }
    setErroValidacao(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.createOrganizacao({ nome, slug, tipo: form.tipo });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    setModalAberta(false);
    toast.success("Organização criada", `${resposta.data.nome} agora é a Organização ativa.`);
    registrarOrganizacao(resposta.data);
  }

  return (
    <>

        {/* Organizações */}
        <section className="section">
          <div className="section-head">
            <div className="grow">
              <h2 className="section-title">Organizações</h2>
              <p className="section-desc">
                {organizacoes.length} {organizacoes.length === 1 ? "Organização" : "Organizações"} neste ambiente.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={abrirModal}
              disabled={offline}
              title={offline ? AVISO_OFFLINE : undefined}
            >
              <Plus size={14} /> Nova Organização
            </button>
          </div>
          <div className="card">
            {organizacoes.map((org) => {
              const ativa = org.id === activeOrgId;
              const apagavel = podeApagarOrganizacao(org);
              const motivoApagar = offline ? AVISO_OFFLINE_EDICAO : apagavel ? `Apagar ${org.nome}` : MOTIVO_INTERNA_NAO_APAGA;
              return (
                <div key={org.id} className={`card-row${ativa ? "" : " is-link"}`}>
                  <button
                    type="button"
                    className={`gov-row-select${ativa ? " is-current" : ""}`}
                    onClick={() => {
                      if (!ativa) setActiveOrgId(org.id);
                    }}
                    aria-current={ativa ? "true" : undefined}
                    title={ativa ? undefined : `Tornar ${org.nome} a Organização ativa`}
                  >
                    <OrgAvatar org={org} />
                    <span className="card-row-main">
                      <span className="card-row-title">
                        <span className="truncate">{org.nome}</span>
                        <span className={`badge${org.tipo === "interna" ? " is-accent" : ""}`}>
                          {ROTULOS_TIPO_ORGANIZACAO[org.tipo]}
                        </span>
                        {!org.ativa ? <span className="badge">Inativa</span> : null}
                      </span>
                      <span className="card-row-desc gov-row-desc">
                        <span className="id-mono">{org.slug}</span>
                        <span className="text-3">·</span>
                        <span>criada em {formatarData(org.criadoEm)}</span>
                      </span>
                    </span>
                  </button>
                  <span className="card-row-control">
                    {ativa ? (
                      <span className="chip">
                        <span className="dot is-green" aria-hidden="true" />
                        Ativa
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title={offline ? AVISO_OFFLINE_EDICAO : "Editar Organização"}
                      aria-label={`Editar ${org.nome}`}
                      disabled={offline}
                      onClick={() => setEditandoOrg(org)}
                    >
                      <Pencil size={13} />
                    </button>
                    <span className="gov-tooltip-alvo" title={motivoApagar}>
                      <button
                        type="button"
                        className="icon-btn is-sm"
                        aria-label={apagavel ? `Apagar ${org.nome}` : `Apagar ${org.nome} — ${MOTIVO_INTERNA_NAO_APAGA}`}
                        disabled={offline || !apagavel}
                        onClick={() => setApagandoOrg(org)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </span>
                    {ativa ? null : <ChevronRight size={15} className="text-3" aria-hidden="true" />}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        {/* Unidades */}
        <section className="section">
          <div className="section-head">
            <div className="grow">
              <h2 className="section-title">Unidades</h2>
              <p className="section-desc">Subdivisões físicas ou jurídicas de {activeOrg.nome}.</p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setModalUnidade(true)}
              disabled={offline}
              title={offline ? AVISO_OFFLINE : undefined}
            >
              <Plus size={14} /> Nova Unidade
            </button>
          </div>
          <div className="card">
            {unidades === null ? (
              <LinhasCarregando quantidade={2} />
            ) : unidades.length === 0 ? (
              <div className="card-row is-compact">
                <span className="card-row-desc">Nenhuma Unidade cadastrada para esta Organização.</span>
              </div>
            ) : (
              unidades.map((unidade) => (
                <div key={unidade.id} className="card-row is-compact">
                  <span className="card-row-icon">
                    <IconeUnidade tipo={unidade.tipo} />
                  </span>
                  <div className="card-row-main">
                    <div className="card-row-title">{unidade.nome}</div>
                    <div className="card-row-desc">{ROTULOS_TIPO_UNIDADE[unidade.tipo]}</div>
                  </div>
                  <span className="card-row-control text-sm">
                    {unidade.ativa ? "Ativa" : <span className="badge">Inativa</span>}
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title={offline ? AVISO_OFFLINE_EDICAO : "Editar Unidade"}
                      aria-label={`Editar ${unidade.nome}`}
                      disabled={offline}
                      onClick={() => setEditandoUnidade(unidade)}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title={offline ? AVISO_OFFLINE_EDICAO : "Apagar Unidade"}
                      aria-label={`Apagar ${unidade.nome}`}
                      disabled={offline}
                      onClick={() => setApagandoUnidade(unidade)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Parâmetros de Metodologia */}
        <section className="section">
          <div className="section-head">
            <div className="grow">
              <h2 className="section-title">Parâmetros de Metodologia</h2>
              <p className="section-desc">
                Valores aplicados pelos agentes e ferramentas determinísticas desta Organização.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setEditandoOrg(activeOrg)}
              disabled={offline}
              title={offline ? AVISO_OFFLINE_EDICAO : `Editar os parâmetros de ${activeOrg.nome}`}
            >
              <Pencil size={13} /> Editar parâmetros
            </button>
          </div>
          <div className="card">
            {parametros.length === 0 ? (
              <div className="card-row is-compact">
                <span className="card-row-desc">
                  Nenhum parâmetro definido — os agentes usam os padrões da metodologia.
                </span>
              </div>
            ) : (
              parametros.map(([chave, valor]) => {
                const texto = formatarParametro(chave, valor);
                return (
                  <div key={chave} className="card-row is-compact">
                    <div className="card-row-main">
                      <div className="card-row-title">{rotuloParametro(chave)}</div>
                      <div className="card-row-desc">
                        <span className="id-mono">{chave}</span>
                      </div>
                    </div>
                    <span className="card-row-control mono gov-param-value" title={texto}>
                      {texto}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </section>

      <Modal
        open={modalAberta}
        title="Nova Organização"
        subtitle="Nasce ativa, isolada por RLS e sem Unidades, Papéis ou Concessões herdadas."
        size="sm"
        onClose={fecharModal}
        footer={
          <>
            <button type="button" className="btn" onClick={fecharModal} disabled={enviando}>
              Cancelar
            </button>
            <button
              type="submit"
              form="form-nova-organizacao"
              className="btn btn-primary"
              disabled={enviando || offline}
              title={offline ? AVISO_OFFLINE : undefined}
            >
              {enviando ? <Loader2 size={14} className="spin" /> : null}
              {enviando ? "Criando…" : "Criar Organização"}
            </button>
          </>
        }
      >
        <form id="form-nova-organizacao" className="form-stack" onSubmit={criarOrganizacao} noValidate>
          <div className="field">
            <label htmlFor="org-nome" className="field-label">
              Nome
            </label>
            <input
              id="org-nome"
              className="input"
              type="text"
              value={form.nome}
              onChange={(event) => {
                const nome = event.target.value;
                setForm((prev) => ({ ...prev, nome, slug: slugEditado ? prev.slug : slugificar(nome) }));
              }}
              placeholder="Grupo Pecuário Santa Clara"
              disabled={enviando}
              autoComplete="off"
            />
          </div>
          <div className="field">
            <label htmlFor="org-slug" className="field-label">
              Slug
            </label>
            <input
              id="org-slug"
              className="input input-mono"
              type="text"
              value={form.slug}
              onChange={(event) => {
                setSlugEditado(true);
                setForm((prev) => ({ ...prev, slug: event.target.value }));
              }}
              placeholder="santa-clara"
              disabled={enviando}
              autoComplete="off"
              spellCheck={false}
            />
            <p className="field-hint">Identificador estável: letras minúsculas, números e hífen.</p>
          </div>
          <div className="field">
            <label htmlFor="org-tipo" className="field-label">
              Tipo
            </label>
            <select
              id="org-tipo"
              className="select"
              value={form.tipo}
              onChange={(event) => setForm((prev) => ({ ...prev, tipo: event.target.value as Organizacao["tipo"] }))}
              disabled={enviando}
            >
              <option value="cliente">{ROTULOS_TIPO_ORGANIZACAO.cliente}</option>
              <option value="interna">{ROTULOS_TIPO_ORGANIZACAO.interna}</option>
            </select>
            <p className="field-hint">Somente a Organização interna Máxima possui Carteira cross-tenant.</p>
          </div>
          {erroValidacao ? <p className="field-error">{erroValidacao}</p> : null}
          {erroApi ? <ErrorAlert erro={erroApi} titulo="Não foi possível criar a Organização" /> : null}
        </form>
      </Modal>

      <NovaUnidadeModal
        open={modalUnidade}
        orgId={activeOrg.id}
        orgNome={activeOrg.nome}
        offline={offline}
        onClose={() => setModalUnidade(false)}
        onCriada={(nome) => {
          setModalUnidade(false);
          toast.success("Unidade criada", nome);
          setRecarregarUnidades((valor) => valor + 1);
        }}
      />

      <EditarUnidadeModal
        unidade={editandoUnidade}
        orgId={activeOrg.id}
        offline={offline}
        onClose={() => setEditandoUnidade(null)}
        onSalva={(atualizada, nome) => {
          setEditandoUnidade(null);
          toast.success("Unidade atualizada", nome);
          if (atualizada) {
            setUnidades((atual) => (atual ? atual.map((item) => (item.id === atualizada.id ? atualizada : item)) : atual));
          }
          setRecarregarUnidades((valor) => valor + 1);
        }}
      />
      <ConfirmDialog
        open={apagandoUnidade !== null}
        titulo={apagandoUnidade ? `Apagar a Unidade “${apagandoUnidade.nome}”?` : "Apagar Unidade"}
        descricao={apagandoUnidade ? `A Unidade sai de ${activeOrg.nome}. Esta ação não pode ser desfeita.` : undefined}
        rotuloConfirmar="Apagar Unidade"
        bloqueado={offline}
        motivoBloqueio={AVISO_OFFLINE_EDICAO}
        onClose={() => setApagandoUnidade(null)}
        onConfirmar={() => api.excluirUnidade(activeOrg.id, apagandoUnidade!.id)}
        onConcluido={() => {
          const alvo = apagandoUnidade;
          setApagandoUnidade(null);
          if (alvo) {
            setUnidades((atual) => (atual ? atual.filter((item) => item.id !== alvo.id) : atual));
            toast.success("Unidade apagada", alvo.nome);
          }
        }}
      >
        <p className="text-2 text-sm">
          Se algum grupo WhatsApp ou Papel ainda estiver ligado a esta Unidade, a exclusão é recusada: ajuste-os antes
          ou apenas desative a Unidade em Editar.
        </p>
      </ConfirmDialog>

      <EditarOrganizacaoModal
        org={editandoOrg}
        offline={offline}
        onClose={() => setEditandoOrg(null)}
        onSalva={(atualizada, nome) => {
          setEditandoOrg(null);
          atualizarOrganizacaoLocal(atualizada);
          toast.success("Organização atualizada", nome);
        }}
      />
      <ConfirmDialog
        open={apagandoOrg !== null}
        titulo={apagandoOrg ? `Apagar a Organização “${apagandoOrg.nome}”?` : "Apagar Organização"}
        descricao={
          apagandoOrg
            ? `Remove ${apagandoOrg.nome} (${apagandoOrg.slug}) e, em cascata, todas as Unidades, Usuários, Papéis, Carteiras vinculadas, grupos WhatsApp, sessões WAHA, Concessões, Provedores de IA, Rotinas, Telas Vermelhas, agentes e POPs dinâmicos.`
            : undefined
        }
        rotuloConfirmar="Apagar Organização"
        bloqueado={offline || (apagandoOrg !== null && !podeApagarOrganizacao(apagandoOrg))}
        motivoBloqueio={offline ? AVISO_OFFLINE_EDICAO : MOTIVO_INTERNA_NAO_APAGA}
        onClose={() => setApagandoOrg(null)}
        onConfirmar={() => api.excluirOrganizacao(apagandoOrg!.id)}
        onConcluido={(resultado) => {
          const alvo = apagandoOrg;
          setApagandoOrg(null);
          if (!alvo) return;
          const eraAtiva = alvo.id === activeOrgId;
          const cascata = resultado ? resumoRemocaoOrganizacao(resultado.removidos) : null;
          toast.success(
            "Organização apagada",
            [alvo.nome, cascata, eraAtiva ? "A Organização ativa passou para a interna Máxima." : null]
              .filter(Boolean)
              .join(" · "),
          );
          removerOrganizacaoLocal(alvo.id);
        }}
      >
        <div className="alert alert-warn">
          <AlertTriangle size={15} />
          <div className="alert-body">
            Todos os cadastros operacionais desta Organização cliente serão removidos em cascata. O histórico de
            auditoria permanece preservado de forma imutável. Se quiser apenas pausar o acesso, desative em Editar.
          </div>
        </div>
        <p className="text-2 text-sm">Esta ação não pode ser desfeita.</p>
      </ConfirmDialog>
    </>
  );
}

const TIPOS_UNIDADE: Unidade["tipo"][] = ["fazenda", "fabrica", "filial", "holding"];

function NovaUnidadeModal({
  open,
  orgId,
  orgNome,
  offline,
  onClose,
  onCriada,
}: {
  open: boolean;
  orgId: string;
  orgNome: string;
  offline: boolean;
  onClose: () => void;
  onCriada: (nome: string) => void;
}) {
  const [nome, setNome] = useState("");
  const [tipo, setTipo] = useState<Unidade["tipo"]>("fazenda");
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!open) return;
    setNome("");
    setTipo("fazenda");
    setErroLocal(null);
    setErroApi(null);
  }, [open]);

  async function criar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando || offline) return;
    if (nome.trim().length < 2) {
      setErroLocal("Informe o nome da Unidade com pelo menos 2 caracteres.");
      return;
    }
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.criarUnidade(orgId, { nome: nome.trim(), tipo });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onCriada(nome.trim());
  }

  return (
    <Modal
      open={open}
      title="Nova Unidade"
      subtitle={`Fazenda, fábrica, filial ou holding de ${orgNome}.`}
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-nova-unidade"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? AVISO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Criar Unidade
          </button>
        </>
      }
    >
      <form id="form-nova-unidade" className="form-stack" onSubmit={criar} noValidate>
        <div className="field">
          <label htmlFor="unidade-nome" className="field-label">
            Nome
          </label>
          <input
            id="unidade-nome"
            className="input"
            value={nome}
            onChange={(event) => {
              setNome(event.target.value);
              setErroLocal(null);
            }}
            placeholder="Fazenda Santa Clara"
            disabled={enviando}
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label htmlFor="unidade-tipo" className="field-label">
            Tipo
          </label>
          <select
            id="unidade-tipo"
            className="select"
            value={tipo}
            onChange={(event) => setTipo(event.target.value as Unidade["tipo"])}
            disabled={enviando}
          >
            {TIPOS_UNIDADE.map((item) => (
              <option key={item} value={item}>
                {ROTULOS_TIPO_UNIDADE[item]}
              </option>
            ))}
          </select>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
        {erroApi ? <ErrorAlert erro={erroApi} titulo="Não foi possível criar a Unidade" /> : null}
      </form>
    </Modal>
  );
}

function EditarUnidadeModal({
  unidade,
  orgId,
  offline,
  onClose,
  onSalva,
}: {
  unidade: Unidade | null;
  orgId: string;
  offline: boolean;
  onClose: () => void;
  onSalva: (atualizada: Unidade | null, nome: string) => void;
}) {
  const [nome, setNome] = useState("");
  const [tipo, setTipo] = useState<Unidade["tipo"]>("fazenda");
  const [ativa, setAtiva] = useState(true);
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!unidade) return;
    setNome(unidade.nome);
    setTipo(unidade.tipo);
    setAtiva(unidade.ativa);
    setErroLocal(null);
    setErroApi(null);
  }, [unidade]);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!unidade || enviando || offline) return;
    const nomeLimpo = nome.trim();
    if (nomeLimpo.length < 2 || nomeLimpo.length > 160) {
      setErroLocal("Informe o nome da Unidade com 2 a 160 caracteres.");
      return;
    }
    const patch = {
      ...(nomeLimpo !== unidade.nome ? { nome: nomeLimpo } : {}),
      ...(tipo !== unidade.tipo ? { tipo } : {}),
      ...(ativa !== unidade.ativa ? { ativa } : {}),
    };
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.atualizarUnidade(orgId, unidade.id, patch);
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalva(resposta.data, nomeLimpo);
  }

  return (
    <Modal
      open={unidade !== null}
      title="Editar Unidade"
      subtitle={unidade ? `Ajuste nome, tipo e status de ${unidade.nome}.` : undefined}
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-editar-unidade"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? AVISO_OFFLINE_EDICAO : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            Salvar alterações
          </button>
        </>
      }
    >
      <form id="form-editar-unidade" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} titulo="Não foi possível salvar a Unidade" /> : null}
        <div className="field">
          <label htmlFor="editar-unidade-nome" className="field-label">
            Nome <span className="req">*</span>
          </label>
          <input
            id="editar-unidade-nome"
            className="input"
            value={nome}
            onChange={(event) => {
              setNome(event.target.value);
              setErroLocal(null);
            }}
            disabled={enviando}
            autoComplete="off"
            data-autofocus
          />
        </div>
        <div className="field">
          <label htmlFor="editar-unidade-tipo" className="field-label">
            Tipo
          </label>
          <select
            id="editar-unidade-tipo"
            className="select"
            value={tipo}
            onChange={(event) => setTipo(event.target.value as Unidade["tipo"])}
            disabled={enviando}
          >
            {TIPOS_UNIDADE.map((item) => (
              <option key={item} value={item}>
                {ROTULOS_TIPO_UNIDADE[item]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <span className="field-label" id="editar-unidade-status">
            Status
          </span>
          <span className="row" style={{ gap: 8, minHeight: 32 }}>
            <button
              type="button"
              role="switch"
              className="toggle"
              aria-checked={ativa}
              aria-labelledby="editar-unidade-status"
              onClick={() => setAtiva((valor) => !valor)}
              disabled={enviando}
            />
            <span className="text-sm text-2">{ativa ? "Ativa" : "Inativa — preservada no histórico, fora da operação"}</span>
          </span>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}

function EditarOrganizacaoModal({
  org,
  offline,
  onClose,
  onSalva,
}: {
  org: Organizacao | null;
  offline: boolean;
  onClose: () => void;
  onSalva: (atualizada: Organizacao, nome: string) => void;
}) {
  const [nome, setNome] = useState("");
  const [ativa, setAtiva] = useState(true);
  const [parametros, setParametros] = useState<FormParametros>(() => formParametrosDe({}));
  const [erros, setErros] = useState<string[]>([]);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!org) return;
    setNome(org.nome);
    setAtiva(org.ativa);
    setParametros(formParametrosDe(org.parametrosMetodologia));
    setErros([]);
    setErroApi(null);
  }, [org]);

  const protegida = org !== null && !podeDesativarOrganizacao(org);

  function alterarParametro(chave: keyof FormParametros, valor: string) {
    setParametros((atual) => ({ ...atual, [chave]: valor }));
    setErros([]);
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!org || enviando || offline) return;
    const resultado = montarPatchOrganizacao(org, { nome, ativa, parametros });
    if (!resultado.ok) {
      setErros(resultado.erros);
      return;
    }
    if (resultado.patch === null) {
      onClose();
      return;
    }
    setErros([]);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.atualizarOrganizacao(org.id, resultado.patch);
    let atualizada = resposta.ok ? resposta.data : null;
    if (resposta.ok && !atualizada) {
      // Corpo em formato inesperado: o sucesso HTTP vale — relê a lista para refletir o estado real.
      const lista = await api.listOrganizacoes();
      atualizada =
        (lista.source === "live" ? lista.data.find((item) => item.id === org.id) : undefined) ?? {
          ...org,
          ...(resultado.patch.nome !== undefined ? { nome: resultado.patch.nome } : {}),
          ...(resultado.patch.ativa !== undefined ? { ativa: resultado.patch.ativa } : {}),
          ...(resultado.patch.parametrosMetodologia !== undefined
            ? { parametrosMetodologia: resultado.patch.parametrosMetodologia }
            : {}),
        };
    }
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalva(atualizada!, atualizada!.nome);
  }

  return (
    <Modal
      open={org !== null}
      title={org ? `Editar ${org.nome}` : "Editar Organização"}
      subtitle={
        org ? (
          <>
            <span className="id-mono">{org.slug}</span> · {ROTULOS_TIPO_ORGANIZACAO[org.tipo]} — slug e tipo não mudam
            depois da criação.
          </>
        ) : undefined
      }
      size="md"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-editar-organizacao"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? AVISO_OFFLINE_EDICAO : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {enviando ? "Salvando…" : "Salvar alterações"}
          </button>
        </>
      }
    >
      <form id="form-editar-organizacao" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} titulo="Não foi possível salvar a Organização" /> : null}
        <div className="field">
          <label htmlFor="editar-org-nome" className="field-label">
            Nome <span className="req">*</span>
          </label>
          <input
            id="editar-org-nome"
            className="input"
            value={nome}
            onChange={(event) => {
              setNome(event.target.value);
              setErros([]);
            }}
            disabled={enviando}
            autoComplete="off"
            data-autofocus
          />
        </div>
        <div className="field">
          <span className="field-label" id="editar-org-status">
            Status
          </span>
          <span className="row" style={{ gap: 8, minHeight: 32 }}>
            <button
              type="button"
              role="switch"
              className="toggle"
              aria-checked={ativa}
              aria-labelledby="editar-org-status"
              aria-describedby={protegida ? "editar-org-status-hint" : undefined}
              onClick={() => setAtiva((valor) => !valor)}
              disabled={enviando || protegida}
              title={protegida ? MOTIVO_INTERNA_NAO_DESATIVA : undefined}
            />
            <span className="text-sm text-2">
              {ativa ? "Ativa" : "Inativa — os agentes deixam de atender esta Organização"}
            </span>
          </span>
          {protegida ? (
            <p className="field-hint" id="editar-org-status-hint">
              {MOTIVO_INTERNA_NAO_DESATIVA}
            </p>
          ) : (
            <p className="field-hint">Desativar preserva Usuários, grupos e histórico — use no lugar de apagar.</p>
          )}
        </div>

        <div className="field">
          <span className="field-label">Parâmetros de Metodologia</span>
          <p className="field-hint">
            Campos vazios removem o parâmetro e os agentes voltam ao padrão da metodologia.
          </p>
        </div>
        <div className="form-grid">
          {PARAMETROS_NUMERICOS.map((item) => (
            <div className="field" key={item.chave}>
              <label htmlFor={`editar-org-${item.chave}`} className="field-label">
                {item.rotulo} ({item.unidade})
              </label>
              <input
                id={`editar-org-${item.chave}`}
                className="input input-mono"
                inputMode="decimal"
                value={parametros[item.chave]}
                onChange={(event) => alterarParametro(item.chave, event.target.value)}
                placeholder="—"
                disabled={enviando}
                autoComplete="off"
              />
              <p className="field-hint">
                <span className="id-mono">{item.chave}</span> · {item.min} a {item.max.toLocaleString("pt-BR")}
              </p>
            </div>
          ))}
          <div className="field">
            <label htmlFor="editar-org-horarioBriefing" className="field-label">
              Horário do briefing (HH:MM)
            </label>
            <input
              id="editar-org-horarioBriefing"
              className="input input-mono"
              inputMode="numeric"
              value={parametros.horarioBriefing}
              onChange={(event) => alterarParametro("horarioBriefing", event.target.value)}
              placeholder="06:30"
              maxLength={5}
              disabled={enviando}
              autoComplete="off"
            />
            <p className="field-hint">
              <span className="id-mono">horarioBriefing</span> · 24h
            </p>
          </div>
        </div>
        <div className="field">
          <label htmlFor="editar-org-extras" className="field-label">
            Parâmetros adicionais (JSON)
          </label>
          <textarea
            id="editar-org-extras"
            className="textarea input-mono"
            value={parametros.extrasJson}
            onChange={(event) => alterarParametro("extrasJson", event.target.value)}
            placeholder={'{\n  "fusoHorario": "America/Cuiaba"\n}'}
            rows={6}
            spellCheck={false}
            disabled={enviando}
          />
          <p className="field-hint">
            Objeto JSON com as demais chaves da Organização — as existentes são preservadas. Deixe vazio se não houver.
          </p>
        </div>
        {erros.length > 0 ? (
          <ul className="field-error" role="alert" style={{ margin: 0, paddingLeft: 16 }}>
            {erros.map((erro) => (
              <li key={erro}>{erro}</li>
            ))}
          </ul>
        ) : null}
      </form>
    </Modal>
  );
}

export function LinhasCarregando({ quantidade }: { quantidade: number }) {
  return (
    <div aria-busy="true" aria-label="Carregando">
      {Array.from({ length: quantidade }, (_, indice) => (
        <div key={indice} className="card-row is-compact">
          <span className="skeleton" style={{ width: 32, height: 32 }} />
          <div className="card-row-main stack-sm">
            <span className="skeleton" style={{ height: 10, width: `${46 - indice * 8}%` }} />
            <span className="skeleton" style={{ height: 9, width: "22%" }} />
          </div>
        </div>
      ))}
    </div>
  );
}
