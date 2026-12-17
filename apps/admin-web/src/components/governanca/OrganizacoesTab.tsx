"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Building2, ChevronRight, Factory, Loader2, MapPin, Plus } from "lucide-react";
import type { Organizacao, Unidade } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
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
import type { ApiErrorInfo } from "@/lib/types";

const AVISO_OFFLINE = "mastra-server indisponível — criar Organizações fica bloqueado até a conexão voltar.";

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
  const { activeOrg, activeOrgId, setActiveOrgId, organizacoes, registrarOrganizacao, source } = useOrg();
  const toast = useToast();
  const offline = source === "preview";

  const [unidades, setUnidades] = useState<Unidade[] | null>(null);
  const [recarregarUnidades, setRecarregarUnidades] = useState(0);
  const [modalUnidade, setModalUnidade] = useState(false);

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
              return (
                <button
                  key={org.id}
                  type="button"
                  className={`card-row gov-row-btn${ativa ? " is-current" : " is-link"}`}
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
                  <span className="card-row-control">
                    {ativa ? (
                      <span className="chip">
                        <span className="dot is-green" aria-hidden="true" />
                        Ativa
                      </span>
                    ) : (
                      <ChevronRight size={15} className="text-3" aria-hidden="true" />
                    )}
                  </span>
                </button>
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
                  <span className="card-row-control text-sm">{unidade.ativa ? "Ativa" : "Inativa"}</span>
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
