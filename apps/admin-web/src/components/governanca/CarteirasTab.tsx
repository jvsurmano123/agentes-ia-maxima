"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ArrowRight, Loader2, Plus, RefreshCw, Trash2, Wallet } from "lucide-react";
import type { CarteiraDetalhada, UsuarioComPapeis } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { DESCRICOES_NIVEL, NIVEIS_PERMISSAO, ROTULOS_NIVEL_CURTO } from "@/lib/labels";
import type { ApiErrorInfo, NivelPermissao } from "@/lib/types";
import { LinhasCarregando, OrgAvatar } from "./OrganizacoesTab";
import { PedirMudancaModal, type PedidoMudanca } from "./PedirMudancaModal";

const MOTIVO_OFFLINE = "mastra-server indisponível — editar Carteiras fica bloqueado.";

export function CarteirasTab() {
  const { activeOrg, organizacoes, setActiveOrgId, source, nivel4Interno } = useOrg();
  const toast = useToast();
  const orgId = activeOrg.id;
  const offline = source !== "live";
  const ehInterna = activeOrg.tipo === "interna";
  const organizacaoInterna = organizacoes.find((org) => org.tipo === "interna");

  const [carteiras, setCarteiras] = useState<CarteiraDetalhada[] | null>(null);
  const [usuarios, setUsuarios] = useState<UsuarioComPapeis[]>([]);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [novaAberta, setNovaAberta] = useState(false);
  const [removendo, setRemovendo] = useState<CarteiraDetalhada | null>(null);
  const [pedido, setPedido] = useState<PedidoMudanca | null>(null);
  const [salvandoNivel, setSalvandoNivel] = useState<Set<string>>(() => new Set());

  const carregar = useCallback(async () => {
    if (!ehInterna) return;
    const resposta = await api.listCarteirasDetalhadas(orgId);
    if (resposta.ok) {
      setCarteiras(resposta.data);
      setErro(null);
    } else {
      setErro(resposta.error);
    }
  }, [orgId, ehInterna]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    if (!ehInterna) return;
    let ativo = true;
    void api.listUsuarios(orgId).then((resposta) => {
      if (ativo && resposta.ok) setUsuarios(resposta.data);
    });
    return () => {
      ativo = false;
    };
  }, [orgId, ehInterna]);

  function pedirNivel4(pessoa: { id: string; nome: string }, cliente: { id: string; nome: string }) {
    setPedido({ tipo: "carteira4", pessoa, carteiraDe: cliente.id, organizacao: cliente.nome });
  }

  /** Troca o Nível na hora (otimista) e desfaz visualmente se o servidor recusar. */
  async function alterarNivel(carteira: CarteiraDetalhada, nivel: NivelPermissao) {
    if (offline || nivel === carteira.nivelPermissao || salvandoNivel.has(carteira.id)) return;
    if (nivel === 4) {
      pedirNivel4({ id: carteira.usuarioId, nome: carteira.usuarioNome }, { id: carteira.targetOrganizationId, nome: carteira.targetOrganizationNome });
      return;
    }
    const anterior = carteira.nivelPermissao;
    const aplicar = (valor: NivelPermissao) =>
      setCarteiras((atual) =>
        atual ? atual.map((item) => (item.id === carteira.id ? { ...item, nivelPermissao: valor } : item)) : atual,
      );
    aplicar(nivel);
    setSalvandoNivel((atual) => new Set(atual).add(carteira.id));
    const resposta = await api.atualizarCarteira(orgId, carteira.id, nivel);
    setSalvandoNivel((atual) => {
      const proximo = new Set(atual);
      proximo.delete(carteira.id);
      return proximo;
    });
    if (!resposta.ok) {
      aplicar(anterior);
      toast.error("Não foi possível alterar o Nível", resumoErro(resposta.error));
      return;
    }
    if (resposta.data) aplicar(resposta.data.nivelPermissao);
    toast.success(
      "Nível da Carteira atualizado",
      `${carteira.usuarioNome} → ${carteira.targetOrganizationNome} · Nível ${ROTULOS_NIVEL_CURTO[resposta.data?.nivelPermissao ?? nivel]}`,
    );
  }

  const grupos = useMemo(() => {
    const mapa = new Map<string, { nome: string; itens: CarteiraDetalhada[] }>();
    for (const carteira of carteiras ?? []) {
      const grupo = mapa.get(carteira.usuarioId) ?? { nome: carteira.usuarioNome, itens: [] };
      grupo.itens.push(carteira);
      mapa.set(carteira.usuarioId, grupo);
    }
    return [...mapa.entries()]
      .map(([usuarioId, grupo]) => ({
        usuarioId,
        nome: grupo.nome,
        itens: grupo.itens.sort((a, b) => a.targetOrganizationNome.localeCompare(b.targetOrganizationNome, "pt-BR")),
      }))
      .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }, [carteiras]);

  if (!ehInterna) {
    return (
      <section className="section">
        <div className="card">
          <div className="card-row">
            <span className="card-row-icon">
              <Wallet size={15} />
            </span>
            <div className="card-row-main">
              <div className="card-row-title">Acesso restrito à própria Organização</div>
              <div className="card-row-desc">
                {activeOrg.nome} é cliente. Carteiras cross-tenant são definidas apenas pela Organização interna Máxima.
              </div>
            </div>
            {organizacaoInterna ? (
              <span className="card-row-control">
                <button type="button" className="btn btn-sm" onClick={() => setActiveOrgId(organizacaoInterna.id)}>
                  Ver Carteiras da {organizacaoInterna.nome}
                </button>
              </span>
            ) : null}
          </div>
        </div>
      </section>
    );
  }

  return (
    <>
      <section className="section">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title">Carteiras</h2>
            <p className="section-desc">
              Organizações clientes que cada consultor da Máxima pode atender, com o Nível de Permissão concedido. Sem
              Carteira, o Orquestrador nunca consulta dados da cliente.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setNovaAberta(true)}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            <Plus size={14} /> Nova Carteira
          </button>
        </div>
        {erro ? (
          <div className="stack">
            <ErrorAlert erro={erro} titulo="Não foi possível carregar as Carteiras" />
            <div>
              <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
                <RefreshCw size={12} /> Tentar novamente
              </button>
            </div>
          </div>
        ) : carteiras === null ? (
          <div className="card">
            <LinhasCarregando quantidade={3} />
          </div>
        ) : grupos.length === 0 ? (
          <div className="card">
            <div className="empty">
              <Wallet size={20} />
              <span className="empty-title">Nenhuma Carteira</span>
              <span>Vincule um consultor da Máxima a uma Organização cliente.</span>
            </div>
          </div>
        ) : (
          grupos.map((grupo, indice) => (
            <div key={grupo.usuarioId}>
              <div className={`op-subhead${indice === 0 ? " is-first" : ""}`}>
                {grupo.nome}
                <span className="count">{grupo.itens.length}</span>
              </div>
              <div className="card">
                {grupo.itens.map((carteira) => (
                  <div key={carteira.id} className="card-row is-compact" data-carteira-id={carteira.id}>
                    <OrgAvatar org={{ nome: carteira.targetOrganizationNome, tipo: "cliente" }} />
                    <div className="card-row-main">
                      <div className="card-row-title">
                        <span className="text-2" style={{ fontWeight: 450 }}>
                          {carteira.usuarioNome}
                        </span>
                        <ArrowRight size={12} className="text-3" aria-hidden="true" />
                        <span className="truncate">{carteira.targetOrganizationNome}</span>
                      </div>
                      <div className="card-row-desc">
                        <span className="id-mono">{carteira.targetOrganizationSlug || carteira.targetOrganizationId}</span>
                      </div>
                    </div>
                    <span className="card-row-control">
                      {salvandoNivel.has(carteira.id) ? (
                        <Loader2 size={13} className="spin text-3" aria-label="Salvando Nível…" />
                      ) : null}
                      <select
                        className="select input-sm gov-nivel-select"
                        value={carteira.nivelPermissao}
                        onChange={(event) => void alterarNivel(carteira, Number(event.target.value) as NivelPermissao)}
                        disabled={offline || salvandoNivel.has(carteira.id)}
                        aria-label={`Nível de Permissão de ${carteira.usuarioNome} em ${carteira.targetOrganizationNome}`}
                        aria-busy={salvandoNivel.has(carteira.id)}
                        title={offline ? MOTIVO_OFFLINE : DESCRICOES_NIVEL[carteira.nivelPermissao]}
                      >
                        {NIVEIS_PERMISSAO.map((item) => (
                          <option key={item} value={item} disabled={item === 4 && carteira.nivelPermissao !== 4 && !nivel4Interno}>
                            {item === 4 && carteira.nivelPermissao !== 4 ? "Pedir Nível 4" : `Nível ${ROTULOS_NIVEL_CURTO[item]}`}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="icon-btn is-sm"
                        title="Remover da Carteira"
                        aria-label={`Remover ${carteira.targetOrganizationNome} da Carteira de ${carteira.usuarioNome}`}
                        disabled={offline}
                        onClick={() => setRemovendo(carteira)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </section>

      <NovaCarteiraModal
        open={novaAberta}
        orgId={orgId}
        usuarios={usuarios}
        clientes={organizacoes.filter((org) => org.tipo === "cliente")}
        existentes={carteiras ?? []}
        offline={offline}
        podePedir={nivel4Interno}
        onPedirNivel4={(pessoa, cliente) => {
          setNovaAberta(false);
          pedirNivel4(pessoa, cliente);
        }}
        onClose={() => setNovaAberta(false)}
        onCriada={(descricao) => {
          setNovaAberta(false);
          toast.success("Carteira criada", descricao);
          void carregar();
        }}
      />
      <PedirMudancaModal
        pedido={pedido}
        orgId={orgId}
        offline={offline}
        onClose={() => setPedido(null)}
        onPedida={() => {
          setPedido(null);
          toast.success("Mudança pedida", "Outro operador confirma em Usuários.");
        }}
      />
      <ConfirmDialog
        open={removendo !== null}
        titulo={removendo ? `Remover ${removendo.targetOrganizationNome} da Carteira?` : "Remover Carteira"}
        descricao={
          removendo
            ? `${removendo.usuarioNome} deixa de acessar os dados de ${removendo.targetOrganizationNome} imediatamente.`
            : undefined
        }
        rotuloConfirmar="Remover acesso"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setRemovendo(null)}
        onConfirmar={() => api.removerCarteira(orgId, removendo!.id)}
        onConcluido={() => {
          const alvo = removendo;
          setRemovendo(null);
          if (alvo) {
            setCarteiras((atual) => (atual ? atual.filter((item) => item.id !== alvo.id) : atual));
            toast.success("Acesso removido", `${alvo.usuarioNome} → ${alvo.targetOrganizationNome}`);
          }
        }}
      />
    </>
  );
}

function NovaCarteiraModal({
  open,
  orgId,
  usuarios,
  clientes,
  existentes,
  offline,
  podePedir,
  onPedirNivel4,
  onClose,
  onCriada,
}: {
  open: boolean;
  orgId: string;
  usuarios: UsuarioComPapeis[];
  clientes: Array<{ id: string; nome: string; slug: string }>;
  existentes: CarteiraDetalhada[];
  offline: boolean;
  podePedir: boolean;
  onPedirNivel4: (pessoa: { id: string; nome: string }, cliente: { id: string; nome: string }) => void;
  onClose: () => void;
  onCriada: (descricao: string) => void;
}) {
  const [usuarioId, setUsuarioId] = useState("");
  const [targetOrganizationId, setTarget] = useState("");
  const [nivel, setNivel] = useState<NivelPermissao>(2);
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!open) return;
    setUsuarioId("");
    setTarget("");
    setNivel(2);
    setErroLocal(null);
    setErroApi(null);
  }, [open]);

  const ativos = usuarios.filter((usuario) => usuario.ativo).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

  async function criar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando || offline) return;
    if (!usuarioId) return setErroLocal("Escolha o consultor da Máxima.");
    if (!targetOrganizationId) return setErroLocal("Escolha a Organização cliente.");
    if (existentes.some((item) => item.usuarioId === usuarioId && item.targetOrganizationId === targetOrganizationId)) {
      return setErroLocal("Este consultor já tem esta Organização na Carteira.");
    }
    if (nivel === 4) {
      const pessoa = usuarios.find((item) => item.id === usuarioId);
      const alvo = clientes.find((item) => item.id === targetOrganizationId);
      if (pessoa && alvo) onPedirNivel4(pessoa, alvo);
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await api.criarCarteira(orgId, { usuarioId, targetOrganizationId, nivelPermissao: nivel });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    const usuario = usuarios.find((item) => item.id === usuarioId)?.nome ?? "Consultor";
    const cliente = clientes.find((item) => item.id === targetOrganizationId)?.nome ?? "cliente";
    onCriada(`${usuario} → ${cliente} · Nível ${nivel}`);
  }

  return (
    <Modal
      open={open}
      title="Nova Carteira"
      subtitle="Autoriza um Usuário da Organização interna a atender uma Organização cliente."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-carteira"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {nivel === 4 ? "Pedir Nível 4" : "Criar Carteira"}
          </button>
        </>
      }
    >
      <form id="form-carteira" className="form-stack" onSubmit={criar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="carteira-usuario" className="field-label">
            Consultor (Usuário interno)
          </label>
          <select
            id="carteira-usuario"
            className="select"
            value={usuarioId}
            onChange={(event) => setUsuarioId(event.target.value)}
            disabled={enviando}
            data-autofocus
          >
            <option value="">{ativos.length === 0 ? "Nenhum Usuário ativo" : "Selecione…"}</option>
            {ativos.map((usuario) => (
              <option key={usuario.id} value={usuario.id}>
                {usuario.nome}
                {usuario.maxNivelPermissao !== null ? ` · Nível ${usuario.maxNivelPermissao}` : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="carteira-cliente" className="field-label">
            Organização cliente
          </label>
          <select
            id="carteira-cliente"
            className="select"
            value={targetOrganizationId}
            onChange={(event) => setTarget(event.target.value)}
            disabled={enviando}
          >
            <option value="">{clientes.length === 0 ? "Nenhuma Organização cliente" : "Selecione…"}</option>
            {clientes.map((org) => (
              <option key={org.id} value={org.id}>
                {org.nome}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="carteira-nivel" className="field-label">
            Nível de Permissão na cliente
          </label>
          <select
            id="carteira-nivel"
            className="select"
            value={nivel}
            onChange={(event) => setNivel(Number(event.target.value) as NivelPermissao)}
            disabled={enviando}
          >
            {NIVEIS_PERMISSAO.map((item) => (
              <option key={item} value={item} disabled={item === 4 && !podePedir}>
                {ROTULOS_NIVEL_CURTO[item]}
              </option>
            ))}
          </select>
          <p className="field-hint">{nivel === 4 ? "Nível 4 pede dois operadores." : DESCRICOES_NIVEL[nivel]}</p>
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}
