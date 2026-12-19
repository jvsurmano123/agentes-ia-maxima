"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Info, Loader2, Plus, WifiOff } from "lucide-react";
import {
  NIVEL_NAO_CADASTRADO_LABELS,
  NOME_GRUPO_WHATSAPP_MAX,
  type KitWhatsapp,
  type Organizacao,
  type SugestaoKit,
  type Unidade,
} from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ErrorAlert } from "@/components/ErrorAlert";
import { api } from "@/lib/api";
import type { ApiErrorInfo } from "@/lib/types";
import {
  MAX_ADMINISTRADORES_KIT,
  MAX_GRUPOS_KIT,
  ORIGEM_MEMBRO_LABELS,
  estadoInicialKit,
  formatarTelefone,
  montarPedidoKit,
  validarKit,
  type EstadoKit,
  type KitGrupoEscolhido,
  type KitMembroEscolhido,
} from "@/lib/whatsapp-grupos";
import { NIVEIS_NAO_CADASTRADO } from "./ConfigurarGrupoModal";

type Passo = 1 | 2 | 3;

const PASSOS: ReadonlyArray<{ passo: Passo; rotulo: string }> = [
  { passo: 1, rotulo: "Organização" },
  { passo: 2, rotulo: "Grupos e pessoas" },
  { passo: 3, rotulo: "Confirmar" },
];

const MOTIVO_NUMERO_DESCONECTADO =
  "O Número da Máxima está desconectado: é ele que cria os grupos e adiciona as pessoas. Conecte-o no cartão do número e tente de novo.";

const TOM_ORIGEM: Record<KitMembroEscolhido["origem"], string> = {
  cadastrado: "",
  clc: "is-accent",
  equipe_maxima: "is-green",
};

/**
 * Assistente "Criar grupos": o Número da Máxima cria, em segundo plano, um grupo Geral e um
 * grupo por Área da Organização (ou da Unidade), já configurados e com as pessoas marcadas.
 */
export function KitWizard({
  open,
  organizacoes,
  orgInicial,
  numeroConectado,
  bloqueado,
  onClose,
  onCriado,
}: {
  open: boolean;
  /** Organizações em que o operador cria grupos. */
  organizacoes: readonly Organizacao[];
  orgInicial?: string | null;
  /** Leitura da página; a sugestão traz a leitura do servidor no momento. */
  numeroConectado: boolean;
  bloqueado: boolean;
  onClose: () => void;
  onCriado: (kit: KitWhatsapp, organizacaoNome: string) => void;
}) {
  const [passo, setPasso] = useState<Passo>(1);
  const [orgId, setOrgId] = useState("");
  const [unidadeId, setUnidadeId] = useState("");
  const [unidades, setUnidades] = useState<Unidade[] | null>(null);
  const [sugestao, setSugestao] = useState<SugestaoKit | null>(null);
  const [estado, setEstado] = useState<EstadoKit | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [erroLocal, setErroLocal] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const inicial =
      orgInicial && organizacoes.some((org) => org.id === orgInicial)
        ? orgInicial
        : organizacoes.length === 1
          ? organizacoes[0]!.id
          : "";
    setPasso(1);
    setOrgId(inicial);
    setUnidadeId("");
    setSugestao(null);
    setEstado(null);
    setErroApi(null);
    setErroLocal(null);
    // Reinicia só ao abrir.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || !orgId) {
      setUnidades(null);
      return;
    }
    let ativo = true;
    setUnidades(null);
    void api.listUnidades(orgId).then((resposta) => {
      if (ativo) setUnidades(resposta.source === "live" ? resposta.data : []);
    });
    return () => {
      ativo = false;
    };
  }, [open, orgId]);

  const sugestaoValeParaEscolha =
    sugestao !== null && sugestao.organizationId === orgId && (sugestao.unidadeId ?? "") === unidadeId;
  const conectadoAgora = sugestao ? sugestao.numeroConectado : numeroConectado;

  const resumo = useMemo(() => {
    if (!estado) return null;
    const grupos = estado.grupos.filter((grupo) => grupo.incluir);
    const membros = estado.membros.filter((membro) => membro.marcado);
    return { grupos, membros, administradores: membros.filter((membro) => membro.administrador) };
  }, [estado]);

  function fechar() {
    if (enviando) return;
    onClose();
  }

  async function verSugestao() {
    if (!orgId || carregando || bloqueado) return;
    setErroApi(null);
    setErroLocal(null);
    if (sugestaoValeParaEscolha && estado) {
      setPasso(2);
      return;
    }
    setCarregando(true);
    const resposta = await api.getSugestaoKit(orgId, unidadeId || null);
    setCarregando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    setSugestao(resposta.data);
    setEstado(estadoInicialKit(resposta.data));
    setPasso(2);
  }

  function atualizarGrupo(indice: number, parcial: Partial<KitGrupoEscolhido>) {
    setEstado((atual) =>
      atual ? { ...atual, grupos: atual.grupos.map((grupo, i) => (i === indice ? { ...grupo, ...parcial } : grupo)) } : atual,
    );
    setErroLocal(null);
  }

  function atualizarMembro(indice: number, parcial: Partial<KitMembroEscolhido>) {
    setEstado((atual) =>
      atual
        ? { ...atual, membros: atual.membros.map((membro, i) => (i === indice ? { ...membro, ...parcial } : membro)) }
        : atual,
    );
    setErroLocal(null);
  }

  function marcarTodos(marcado: boolean) {
    setEstado((atual) => (atual ? { ...atual, membros: atual.membros.map((membro) => ({ ...membro, marcado })) } : atual));
    setErroLocal(null);
  }

  function irParaConfirmar() {
    if (!estado) return;
    const erro = validarKit(estado);
    if (erro) {
      setErroLocal(erro);
      return;
    }
    setErroLocal(null);
    setPasso(3);
  }

  async function criar() {
    if (!estado || !sugestao || enviando || bloqueado || !sugestao.numeroConectado) return;
    const erro = validarKit(estado);
    if (erro) {
      setErroLocal(erro);
      setPasso(2);
      return;
    }
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.criarKitWhatsapp(sugestao.organizationId, montarPedidoKit(estado));
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onCriado(resposta.data, sugestao.organizacaoNome);
  }

  const totalGrupos = resumo?.grupos.length ?? 0;

  const rodape =
    passo === 1 ? (
      <>
        <button type="button" className="btn" onClick={fechar}>
          Cancelar
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void verSugestao()}
          disabled={!orgId || carregando || bloqueado}
          title={bloqueado ? "mastra-server indisponível: criar grupos fica bloqueado até a conexão voltar." : undefined}
        >
          {carregando ? <Loader2 size={14} className="spin" /> : null}
          {sugestaoValeParaEscolha ? "Continuar" : "Ver sugestão"}
          {carregando ? null : <ArrowRight size={14} />}
        </button>
      </>
    ) : passo === 2 ? (
      <>
        <button type="button" className="btn" onClick={() => setPasso(1)}>
          <ArrowLeft size={14} /> Voltar
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={irParaConfirmar}
          disabled={!conectadoAgora || totalGrupos === 0}
          title={!conectadoAgora ? MOTIVO_NUMERO_DESCONECTADO : totalGrupos === 0 ? "Escolha ao menos um grupo." : undefined}
        >
          Continuar <ArrowRight size={14} />
        </button>
      </>
    ) : (
      <>
        <button type="button" className="btn" onClick={() => setPasso(2)} disabled={enviando}>
          <ArrowLeft size={14} /> Voltar
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void criar()}
          disabled={enviando || bloqueado || !conectadoAgora}
          title={!conectadoAgora ? MOTIVO_NUMERO_DESCONECTADO : undefined}
          data-autofocus
        >
          {enviando ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
          {totalGrupos === 1 ? "Criar 1 grupo" : `Criar ${totalGrupos} grupos`}
        </button>
      </>
    );

  return (
    <Modal
      open={open}
      title="Criar grupos"
      subtitle="O Número da Máxima cria um grupo Geral e um grupo por Área, já configurados, e adiciona as pessoas escolhidas."
      size="lg"
      onClose={fechar}
      footer={rodape}
    >
      <div className="form-stack">
        <ol className="wa-passos" aria-label="Etapas">
          {PASSOS.map((item) => (
            <li
              key={item.passo}
              className={`wa-passo${item.passo === passo ? " is-ativo" : item.passo < passo ? " is-feito" : ""}`}
              aria-current={item.passo === passo ? "step" : undefined}
            >
              <span className="wa-passo-num">{item.passo}</span>
              {item.rotulo}
            </li>
          ))}
        </ol>

        {erroApi ? <ErrorAlert erro={erroApi} /> : null}

        {passo === 1 ? (
          <>
            {!numeroConectado ? (
              <div className="alert alert-warn">
                <WifiOff size={15} />
                <div className="alert-body">
                  O Número da Máxima está desconectado: dá para ver a sugestão, mas os grupos só são criados com ele
                  conectado.
                </div>
              </div>
            ) : null}
            <div className="form-grid">
              <div className="field">
                <label htmlFor="kit-org" className="field-label">
                  Organização <span className="req">*</span>
                </label>
                <select
                  id="kit-org"
                  className="select"
                  value={orgId}
                  onChange={(event) => {
                    setOrgId(event.target.value);
                    setUnidadeId("");
                    setErroApi(null);
                  }}
                  data-autofocus
                >
                  <option value="">Escolha a Organização…</option>
                  {organizacoes.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.nome}
                    </option>
                  ))}
                </select>
                {organizacoes.length === 0 ? (
                  <p className="field-hint">Você não cria grupos em nenhuma Organização.</p>
                ) : null}
              </div>
              <div className="field">
                <label htmlFor="kit-unidade" className="field-label">
                  Unidade
                </label>
                <select
                  id="kit-unidade"
                  className="select"
                  value={unidadeId}
                  onChange={(event) => {
                    setUnidadeId(event.target.value);
                    setErroApi(null);
                  }}
                  disabled={!orgId || unidades === null}
                >
                  <option value="">{orgId && unidades === null ? "Carregando…" : "Organização inteira"}</option>
                  {(unidades ?? []).map((unidade) => (
                    <option key={unidade.id} value={unidade.id}>
                      {unidade.nome}
                    </option>
                  ))}
                </select>
                <p className="field-hint">Opcional: grupos só de uma fazenda, por exemplo.</p>
              </div>
            </div>
            <p className="text-sm text-2">
              A sugestão traz um grupo Geral (todas as Áreas) e um grupo por Área da Equipe de Agentes, com as pessoas
              cadastradas, o CLC da Carteira e a Equipe Máxima. Você ajusta tudo antes de criar.
            </p>
          </>
        ) : null}

        {passo === 2 && sugestao && estado ? (
          <>
            {!sugestao.numeroConectado ? (
              <div className="alert alert-error" role="alert">
                <WifiOff size={15} />
                <div className="alert-body">
                  <div className="alert-title">Não dá para criar grupos agora</div>
                  <div>{MOTIVO_NUMERO_DESCONECTADO}</div>
                </div>
              </div>
            ) : null}

            <section>
              <div className="wa-drawer-section-head">
                <span className="wa-drawer-section-title grow">
                  Grupos · {sugestao.organizacaoNome}
                  {sugestao.unidadeNome ? ` · ${sugestao.unidadeNome}` : ""}
                </span>
                <span className="text-3 text-sm">
                  {totalGrupos} de {estado.grupos.length} · no máximo {MAX_GRUPOS_KIT}
                </span>
              </div>
              {estado.grupos.length === 0 ? (
                <div className="card">
                  <div className="empty" style={{ padding: "20px 16px" }}>
                    <span>Nenhum grupo sugerido para esta Organização.</span>
                  </div>
                </div>
              ) : (
                <div className="wa-kit-lista">
                  {estado.grupos.map((grupo, indice) => (
                    <div key={`${grupo.rotulo}:${indice}`} className={`wa-kit-item${grupo.incluir ? "" : " is-desmarcado"}`}>
                      <input
                        type="checkbox"
                        checked={grupo.incluir}
                        onChange={(event) => atualizarGrupo(indice, { incluir: event.target.checked })}
                        aria-label={`Criar o grupo ${grupo.rotulo}`}
                      />
                      <div className="wa-kit-item-main">
                        <input
                          className="input"
                          value={grupo.nome}
                          maxLength={NOME_GRUPO_WHATSAPP_MAX}
                          onChange={(event) => atualizarGrupo(indice, { nome: event.target.value })}
                          disabled={!grupo.incluir}
                          aria-label={`Nome do grupo ${grupo.rotulo} no WhatsApp`}
                        />
                        <div className="wa-kit-item-sub" style={{ marginTop: 3 }}>
                          {grupo.todasAreas ? "Todas as áreas (grupo Geral)" : `Área: ${grupo.rotulo}`}
                          {grupo.jaExiste ? " · já existe um grupo configurado para isto" : ""}
                        </div>
                      </div>
                      {grupo.jaExiste ? <span className="badge is-amber">Já existe</span> : null}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section>
              <div className="wa-drawer-section-head">
                <span className="wa-drawer-section-title grow">
                  Pessoas · {resumo?.membros.length ?? 0} de {estado.membros.length} marcadas
                </span>
                {estado.membros.length > 0 ? (
                  <>
                    <button type="button" className="link-btn text-sm" onClick={() => marcarTodos(true)}>
                      Marcar todas
                    </button>
                    <span className="text-3">·</span>
                    <button type="button" className="link-btn text-sm" onClick={() => marcarTodos(false)}>
                      Desmarcar todas
                    </button>
                  </>
                ) : null}
              </div>
              {estado.membros.length === 0 ? (
                <p className="text-sm text-2">
                  Nenhuma pessoa sugerida: os grupos nascem só com o Número da Máxima. Depois, adicione as pessoas pelo
                  detalhe do grupo ou mande o link de convite.
                </p>
              ) : (
                <div className="wa-kit-lista">
                  {estado.membros.map((membro, indice) => (
                    <div key={`${membro.telefone}:${indice}`} className={`wa-kit-item${membro.marcado ? "" : " is-desmarcado"}`}>
                      <input
                        type="checkbox"
                        checked={membro.marcado}
                        onChange={(event) => atualizarMembro(indice, { marcado: event.target.checked })}
                        aria-label={`Adicionar ${membro.nome} aos grupos`}
                      />
                      <div className="wa-kit-item-main">
                        <div className="row" style={{ gap: 6 }}>
                          <span className="text-sm fw-500 truncate">{membro.nome}</span>
                          <span className={`badge ${TOM_ORIGEM[membro.origem]}`}>{ORIGEM_MEMBRO_LABELS[membro.origem]}</span>
                        </div>
                        <div className="wa-kit-item-sub mono">{formatarTelefone(membro.telefone)}</div>
                      </div>
                      <label className="wa-kit-admin" title="Administrador do grupo no WhatsApp (além do Número da Máxima)">
                        <input
                          type="checkbox"
                          checked={membro.marcado && membro.administrador}
                          onChange={(event) => atualizarMembro(indice, { administrador: event.target.checked })}
                          disabled={!membro.marcado}
                        />
                        Administrador
                      </label>
                    </div>
                  ))}
                </div>
              )}
              <p className="field-hint" style={{ marginTop: 6 }}>
                As pessoas marcadas entram em todos os grupos escolhidos. Até {MAX_ADMINISTRADORES_KIT} administradores;
                o CLC já vem como administrador. Quem bloqueia convites de grupo recebe o link no fim.
              </p>
            </section>

            <div className="field" style={{ maxWidth: 360 }}>
              <label htmlFor="kit-nivel" className="field-label">
                Nível de quem não tem cadastro
              </label>
              <select
                id="kit-nivel"
                className="select"
                value={estado.nivelNaoCadastrado}
                onChange={(event) => setEstado((atual) => (atual ? { ...atual, nivelNaoCadastrado: Number(event.target.value) } : atual))}
              >
                {NIVEIS_NAO_CADASTRADO.map((nivel) => (
                  <option key={nivel} value={nivel}>
                    {NIVEL_NAO_CADASTRADO_LABELS[nivel]}
                  </option>
                ))}
              </select>
              <p className="field-hint">Vale para todos os grupos do kit; dá para mudar depois em cada grupo.</p>
            </div>

            {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
          </>
        ) : null}

        {passo === 3 && sugestao && estado && resumo ? (
          <>
            <dl className="kv">
              <dt>Organização</dt>
              <dd>{sugestao.organizacaoNome}</dd>
              <dt>Unidade</dt>
              <dd>{sugestao.unidadeNome ?? "Organização inteira"}</dd>
              <dt>Grupos</dt>
              <dd>
                <ul className="stack-sm" style={{ margin: 0, paddingLeft: 16 }}>
                  {resumo.grupos.map((grupo, indice) => (
                    <li key={`${grupo.rotulo}:${indice}`}>
                      <span className="fw-500">{grupo.nome.trim()}</span>{" "}
                      <span className="text-3">· {grupo.todasAreas ? "Todas as áreas" : grupo.rotulo}</span>
                    </li>
                  ))}
                </ul>
              </dd>
              <dt>Pessoas</dt>
              <dd>
                {resumo.membros.length === 0
                  ? "Só o Número da Máxima"
                  : `${resumo.membros.length} ${resumo.membros.length === 1 ? "pessoa" : "pessoas"} em cada grupo`}
                {resumo.administradores.length > 0
                  ? ` · administradores: ${resumo.administradores.map((membro) => membro.nome).join(", ")}`
                  : ""}
              </dd>
              <dt>Sem cadastro</dt>
              <dd>Atendidos até o nível {NIVEL_NAO_CADASTRADO_LABELS[estado.nivelNaoCadastrado] ?? estado.nivelNaoCadastrado}</dd>
            </dl>
            <div className="alert alert-info">
              <Info size={15} />
              <div className="alert-body">
                Os grupos são criados um de cada vez, com um intervalo entre eles para o WhatsApp não bloquear o número.
                Pode levar alguns minutos: mantenha a página de WhatsApp aberta (o andamento aparece no topo dela); se
                sair, a criação retoma quando a página for aberta de novo.
              </div>
            </div>
            {!sugestao.numeroConectado ? (
              <div className="alert alert-error" role="alert">
                <AlertTriangle size={15} />
                <div className="alert-body">{MOTIVO_NUMERO_DESCONECTADO}</div>
              </div>
            ) : null}
            {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
