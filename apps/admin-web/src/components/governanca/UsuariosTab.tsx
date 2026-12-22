"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { KeyRound, Loader2, Pencil, Plus, RefreshCw, ShieldCheck, Trash2, UserCog, Users } from "lucide-react";
import { mascararContato, type PapelResponse, type Unidade, type UsuarioComPapeis } from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert, resumoErro } from "@/components/ErrorAlert";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { api } from "@/lib/api";
import { DESCRICOES_NIVEL, NIVEIS_PERMISSAO, ROTULOS_NIVEL_CURTO } from "@/lib/labels";
import { corpoDaEdicao, temTelefone } from "@/lib/mudancas";
import type { ApiErrorInfo, NivelPermissao } from "@/lib/types";
import { lerPedidoCadastro } from "@/lib/whatsapp-grupos";
import { RemoverDosGruposDialog, type PedidoRemocaoGrupos } from "@/components/whatsapp/RemoverDosGruposDialog";
import { MudancasPendentes } from "./MudancasPendentes";
import { LinhasCarregando } from "./OrganizacoesTab";
import { PedirMudancaModal, type PedidoMudanca } from "./PedirMudancaModal";

const MUDANCAS_DE_PESSOA = ["telefone", "nivel4"] as const;
const SO_NIVEL_4 = "Só quem tem Nível 4 da Máxima pode pedir.";
const MOTIVO_OFFLINE = "mastra-server indisponível — editar Usuários e Papéis fica bloqueado.";

function inicial(nome: string): string {
  return nome.trim().charAt(0).toUpperCase() || "?";
}

function tomNivel(nivel: NivelPermissao | null): string {
  if (nivel === 4) return "is-accent";
  if (nivel === 3) return "is-amber";
  return "";
}

/** Modal de Usuário: criar (opcionalmente já preenchido pelo "Cadastrar" de um grupo) ou editar. */
type EstadoUsuarioModal =
  | { modo: "criar"; preenchido?: { nome: string; telefone: string } }
  | { modo: "editar"; usuario: UsuarioComPapeis }
  | null;

export function UsuariosTab() {
  const { activeOrg, organizacoes, setActiveOrgId, source, nivel4Interno } = useOrg();
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const orgId = activeOrg.id;
  const offline = source !== "live";

  const [usuarios, setUsuarios] = useState<UsuarioComPapeis[] | null>(null);
  const [papeis, setPapeis] = useState<PapelResponse[] | null>(null);
  const [unidades, setUnidades] = useState<Unidade[]>([]);
  const [erro, setErro] = useState<ApiErrorInfo | null>(null);
  const [carregando, setCarregando] = useState(true);

  const [usuarioModal, setUsuarioModal] = useState<EstadoUsuarioModal>(null);
  const [remocao, setRemocao] = useState<PedidoRemocaoGrupos | null>(null);
  const [papelModal, setPapelModal] = useState<EstadoPapelModal>(null);
  const [apagandoUsuario, setApagandoUsuario] = useState<UsuarioComPapeis | null>(null);
  const [apagandoPapel, setApagandoPapel] = useState<PapelResponse | null>(null);
  const [gerenciando, setGerenciando] = useState<UsuarioComPapeis | null>(null);
  const [pedido, setPedido] = useState<PedidoMudanca | null>(null);
  const [versaoMudancas, setVersaoMudancas] = useState(0);
  const [alternando, setAlternando] = useState<Set<string>>(() => new Set());

  const carregar = useCallback(async () => {
    setCarregando(true);
    const [listaUsuarios, listaPapeis] = await Promise.all([api.listUsuarios(orgId), api.listPapeis(orgId)]);
    if (listaUsuarios.ok) setUsuarios(listaUsuarios.data);
    if (listaPapeis.ok) setPapeis(listaPapeis.data);
    setErro(!listaUsuarios.ok ? listaUsuarios.error : !listaPapeis.ok ? listaPapeis.error : null);
    setCarregando(false);
  }, [orgId]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  useEffect(() => {
    let ativo = true;
    void api.listUnidades(orgId).then((resposta) => {
      if (ativo) setUnidades(resposta.data);
    });
    return () => {
      ativo = false;
    };
  }, [orgId]);

  // "Cadastrar" de um participante de grupo: `?novo=1&org=&nome=&telefone=` abre o Novo Usuário preenchido.
  useEffect(() => {
    const pedido = lerPedidoCadastro(params);
    if (!pedido) return;
    if (pedido.organizationId && pedido.organizationId !== activeOrg.id) {
      if (organizacoes.some((org) => org.id === pedido.organizationId)) {
        // Trocar a Organização remonta a página com os mesmos parâmetros; a próxima montagem abre o formulário.
        setActiveOrgId(pedido.organizationId);
        return;
      }
      toast.error("Organização fora do seu acesso", "Escolha uma Organização da sua Carteira para cadastrar a pessoa.");
      router.replace("/governanca?tab=usuarios", { scroll: false });
      return;
    }
    setUsuarioModal({ modo: "criar", preenchido: { nome: pedido.nome, telefone: pedido.telefone } });
    router.replace("/governanca?tab=usuarios", { scroll: false });
  }, [params, activeOrg.id, organizacoes, setActiveOrgId, router, toast]);

  // Atalho de "Sem destino": `?usuario=<id>` leva o foco à linha da pessoa.
  const procurado = params.get("usuario");
  const carregou = usuarios !== null;
  useEffect(() => {
    if (!procurado || !carregou) return;
    const linha = document.querySelector<HTMLElement>(`[data-usuario-id="${CSS.escape(procurado)}"]`);
    linha?.scrollIntoView({ block: "center" });
    linha?.focus({ preventScroll: true });
  }, [procurado, carregou]);

  // Mantém o modal de Papéis sincronizado com a lista recarregada.
  useEffect(() => {
    if (!gerenciando || !usuarios) return;
    const atualizado = usuarios.find((item) => item.id === gerenciando.id);
    if (atualizado && atualizado !== gerenciando) setGerenciando(atualizado);
  }, [usuarios, gerenciando]);

  const nomeUnidade = useMemo(() => new Map(unidades.map((unidade) => [unidade.id, unidade.nome])), [unidades]);
  const usuariosPorPapel = useMemo(() => {
    const mapa = new Map<string, number>();
    for (const usuario of usuarios ?? []) {
      for (const papel of usuario.papeis) mapa.set(papel.id, (mapa.get(papel.id) ?? 0) + 1);
    }
    return mapa;
  }, [usuarios]);

  const ordenados = useMemo(
    () =>
      [...(usuarios ?? [])].sort(
        (a, b) =>
          Number(b.ativo) - Number(a.ativo) ||
          (b.maxNivelPermissao ?? -1) - (a.maxNivelPermissao ?? -1) ||
          a.nome.localeCompare(b.nome, "pt-BR"),
      ),
    [usuarios],
  );
  const papeisOrdenados = useMemo(
    () => [...(papeis ?? [])].sort((a, b) => b.nivelPermissao - a.nivelPermissao || a.nome.localeCompare(b.nome, "pt-BR")),
    [papeis],
  );

  function liberarAlternancia(usuarioId: string) {
    setAlternando((atual) => {
      const proximo = new Set(atual);
      proximo.delete(usuarioId);
      return proximo;
    });
  }

  /** Grupos de WhatsApp em que a pessoa está; `null` quando não deu para conferir. */
  async function gruposDaPessoa(usuarioId: string) {
    const resposta = await api.listGruposDaPessoa(orgId, usuarioId);
    return resposta.ok ? resposta.data : null;
  }

  async function alternarAtivo(usuario: UsuarioComPapeis) {
    if (offline || alternando.has(usuario.id)) return;
    setAlternando((atual) => new Set(atual).add(usuario.id));
    if (usuario.ativo) {
      // Desativar: se a pessoa está em Grupos de Área, pergunta se sai também dos grupos.
      const grupos = await gruposDaPessoa(usuario.id);
      if (grupos && grupos.length > 0) {
        liberarAlternancia(usuario.id);
        setRemocao({ orgId, usuario: { id: usuario.id, nome: usuario.nome }, grupos, desativar: true });
        return;
      }
      if (grupos === null) {
        toast.info(
          "Não foi possível conferir os grupos de WhatsApp",
          "O Usuário será desativado; se ele estiver em grupos, remova pelo detalhe do grupo.",
        );
      }
    }
    const resposta = await api.atualizarUsuario(orgId, usuario.id, { ativo: !usuario.ativo });
    liberarAlternancia(usuario.id);
    if (!resposta.ok) {
      toast.error("Não foi possível alterar o Usuário", resumoErro(resposta.error));
      return;
    }
    setUsuarios((atual) =>
      atual ? atual.map((item) => (item.id === usuario.id ? { ...item, ativo: !usuario.ativo } : item)) : atual,
    );
    toast.success(usuario.ativo ? "Usuário desativado" : "Usuário reativado", usuario.nome);
  }

  if (erro && usuarios === null) {
    return (
      <section className="section">
        <div className="stack">
          <ErrorAlert erro={erro} titulo="Não foi possível carregar Usuários e Papéis" />
          <div>
            <button type="button" className="btn btn-sm" onClick={() => void carregar()}>
              <RefreshCw size={12} /> Tentar novamente
            </button>
          </div>
        </div>
      </section>
    );
  }

  function pedirNivel4(usuario: UsuarioComPapeis, papel?: PapelResponse) {
    setUsuarioModal(null);
    setGerenciando(null);
    setPedido({ tipo: "nivel4", pessoa: usuario, papeis: papel ? [papel] : papeisOrdenados.filter((item) => item.nivelPermissao === 4) });
  }

  return (
    <>
      <MudancasPendentes
        key={versaoMudancas}
        orgId={orgId}
        tipos={MUDANCAS_DE_PESSOA}
        offline={offline}
        onMudou={() => void carregar()}
      />
      <section className="section">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title">Usuários</h2>
            <p className="section-desc">
              {usuarios === null
                ? "Carregando Usuários…"
                : `${usuarios.length} ${usuarios.length === 1 ? "Usuário" : "Usuários"} em ${activeOrg.nome}. O Nível de Permissão efetivo é o maior entre os Papéis atribuídos.`}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setUsuarioModal({ modo: "criar" })}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            <Plus size={14} /> Novo Usuário
          </button>
        </div>
        {erro ? <ErrorAlert erro={erro} titulo="Falha ao atualizar" /> : null}
        <div className="card" style={{ opacity: carregando && usuarios !== null ? 0.7 : 1 }}>
          {usuarios === null ? (
            <LinhasCarregando quantidade={3} />
          ) : ordenados.length === 0 ? (
            <div className="empty">
              <Users size={20} />
              <span className="empty-title">Nenhum Usuário</span>
              <span>Cadastre quem conversa com os agentes pelo WhatsApp ou opera o console.</span>
            </div>
          ) : (
            ordenados.map((usuario) => (
              <div
                key={usuario.id}
                className={`card-row is-compact${procurado === usuario.id ? " is-procurado" : ""}`}
                data-usuario-id={usuario.id}
                tabIndex={-1}
                style={usuario.ativo ? undefined : { opacity: 0.6 }}
              >
                <span className="op-user-avatar" style={{ width: 30, height: 30, fontSize: 12 }} aria-hidden="true">
                  {inicial(usuario.nome)}
                </span>
                <div className="card-row-main">
                  <div className="card-row-title">
                    <span className="truncate">{usuario.nome}</span>
                    {usuario.papeis.length === 0 ? (
                      <span className="badge">Sem Papel</span>
                    ) : (
                      usuario.papeis.slice(0, 3).map((papel) => (
                        <span key={papel.id} className="badge" title={DESCRICOES_NIVEL[papel.nivelPermissao]}>
                          {papel.nome} · {papel.nivelPermissao}
                        </span>
                      ))
                    )}
                    {usuario.papeis.length > 3 ? <span className="badge">+{usuario.papeis.length - 3}</span> : null}
                    {!usuario.ativo ? <span className="badge">Inativo</span> : null}
                  </div>
                  <div className="card-row-desc truncate">
                    <span className="mono">{usuario.telefoneWhatsapp ? mascararContato(usuario.telefoneWhatsapp) : "Sem WhatsApp"}</span>
                    {usuario.email ? ` · ${usuario.email}` : ""}
                    {usuario.authUserId ? (
                      <span className="text-3" title="Vinculado a uma conta do Supabase Auth">
                        {" "}
                        · <KeyRound size={11} style={{ verticalAlign: "-1px" }} /> login vinculado
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="card-row-control">
                  <span
                    className={`badge ${tomNivel(usuario.maxNivelPermissao)}`}
                    title={usuario.maxNivelPermissao !== null ? DESCRICOES_NIVEL[usuario.maxNivelPermissao] : "Sem Papel atribuído"}
                  >
                    {usuario.maxNivelPermissao !== null ? `Nível ${ROTULOS_NIVEL_CURTO[usuario.maxNivelPermissao]}` : "Sem nível"}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setGerenciando(usuario)}
                    disabled={offline}
                    title={offline ? MOTIVO_OFFLINE : "Atribuir ou revogar Papéis"}
                  >
                    <UserCog size={12} /> Papéis
                  </button>
                  <button
                    type="button"
                    className="icon-btn is-sm"
                    title="Editar Usuário"
                    aria-label={`Editar ${usuario.nome}`}
                    disabled={offline}
                    onClick={() => setUsuarioModal({ modo: "editar", usuario })}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn is-sm"
                    title={offline ? MOTIVO_OFFLINE : "Apagar Usuário"}
                    aria-label={`Apagar ${usuario.nome}`}
                    disabled={offline}
                    onClick={() => setApagandoUsuario(usuario)}
                  >
                    <Trash2 size={13} />
                  </button>
                  <button
                    type="button"
                    role="switch"
                    className="toggle"
                    aria-checked={usuario.ativo}
                    aria-label={usuario.ativo ? `Desativar ${usuario.nome}` : `Reativar ${usuario.nome}`}
                    title={offline ? MOTIVO_OFFLINE : usuario.ativo ? "Ativo" : "Inativo"}
                    disabled={offline || alternando.has(usuario.id)}
                    onClick={() => void alternarAtivo(usuario)}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div className="grow">
            <h2 className="section-title">Papéis</h2>
            <p className="section-desc">
              Cada Papel define um Nível de Permissão (0–4) e, opcionalmente, as Unidades em que vale.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setPapelModal({ modo: "criar" })}
            disabled={offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            <Plus size={14} /> Novo Papel
          </button>
        </div>
        <div className="card">
          {papeis === null ? (
            <LinhasCarregando quantidade={2} />
          ) : papeisOrdenados.length === 0 ? (
            <div className="card-row is-compact">
              <span className="card-row-desc">Nenhum Papel definido nesta Organização.</span>
            </div>
          ) : (
            papeisOrdenados.map((papel) => {
              const escopo =
                papel.unidadeIds.length === 0
                  ? "Toda a Organização"
                  : papel.unidadeIds.map((id) => nomeUnidade.get(id) ?? id).join(", ");
              const total = usuariosPorPapel.get(papel.id) ?? 0;
              return (
                <div key={papel.id} className="card-row is-compact">
                  <span className="card-row-icon" aria-hidden="true">
                    <ShieldCheck size={15} />
                  </span>
                  <div className="card-row-main">
                    <div className="card-row-title">{papel.nome}</div>
                    <div className="card-row-desc truncate">
                      {escopo} · {total} {total === 1 ? "Usuário" : "Usuários"}
                    </div>
                  </div>
                  <span className="card-row-control">
                    <span className={`chip ${tomNivel(papel.nivelPermissao)}`} title={DESCRICOES_NIVEL[papel.nivelPermissao]}>
                      Nível {ROTULOS_NIVEL_CURTO[papel.nivelPermissao]}
                    </span>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title={offline ? MOTIVO_OFFLINE : "Editar Papel"}
                      aria-label={`Editar o Papel ${papel.nome}`}
                      disabled={offline}
                      onClick={() => setPapelModal({ modo: "editar", papel })}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn is-sm"
                      title={offline ? MOTIVO_OFFLINE : "Apagar Papel"}
                      aria-label={`Apagar o Papel ${papel.nome}`}
                      disabled={offline}
                      onClick={() => setApagandoPapel(papel)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </span>
                </div>
              );
            })
          )}
        </div>
      </section>

      <UsuarioModal
        estado={usuarioModal}
        orgId={orgId}
        offline={offline}
        podePedir={nivel4Interno}
        onPedirTroca={(usuario) => {
          setUsuarioModal(null);
          setPedido({ tipo: "telefone", pessoa: usuario, telefoneAtual: usuario.telefoneWhatsapp });
        }}
        onPedirNivel4={(usuario) => pedirNivel4(usuario)}
        onClose={() => setUsuarioModal(null)}
        onSalvo={(titulo, nome, desativado) => {
          setUsuarioModal(null);
          toast.success(titulo, nome);
          void carregar();
          // Desativado pelo modal de edição: oferece tirar a pessoa dos grupos também.
          if (desativado) {
            void gruposDaPessoa(desativado.id).then((grupos) => {
              if (grupos && grupos.length > 0) setRemocao({ orgId, usuario: desativado, grupos, desativar: false });
            });
          }
        }}
      />
      <RemoverDosGruposDialog
        pedido={remocao}
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setRemocao(null)}
        onConcluido={({ desativado, resultado }) => {
          const alvo = remocao;
          setRemocao(null);
          if (alvo?.desativar && desativado) {
            setUsuarios((atual) =>
              atual ? atual.map((item) => (item.id === alvo.usuario.id ? { ...item, ativo: false } : item)) : atual,
            );
          }
          if (resultado) {
            const removidos = resultado.removidos.length;
            const falhas = resultado.falhas.length;
            const resumo = `${removidos} ${removidos === 1 ? "grupo" : "grupos"}${falhas > 0 ? ` · ${falhas} com falha` : ""}`;
            if (alvo?.desativar) toast.success("Usuário desativado e removido dos grupos", `${alvo.usuario.nome} · ${resumo}`);
            else toast.success("Removido dos grupos", `${alvo?.usuario.nome ?? ""} · ${resumo}`);
          } else if (alvo?.desativar && desativado) {
            toast.success("Usuário desativado", alvo.usuario.nome);
          }
          void carregar();
        }}
      />
      <PapelModal
        estado={papelModal}
        orgId={orgId}
        unidades={unidades}
        usuariosComPapel={papelModal?.modo === "editar" ? (usuariosPorPapel.get(papelModal.papel.id) ?? 0) : 0}
        offline={offline}
        onClose={() => setPapelModal(null)}
        onSalvo={(titulo, nome) => {
          setPapelModal(null);
          toast.success(titulo, nome);
          void carregar();
        }}
      />
      <ConfirmDialog
        open={apagandoUsuario !== null}
        titulo={apagandoUsuario ? `Apagar ${apagandoUsuario.nome}?` : "Apagar Usuário"}
        descricao={
          apagandoUsuario
            ? `Remove ${apagandoUsuario.nome} de ${activeOrg.nome} junto com os Papéis atribuídos e as Carteiras dele.`
            : undefined
        }
        rotuloConfirmar="Apagar Usuário"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setApagandoUsuario(null)}
        onConfirmar={() => api.excluirUsuario(orgId, apagandoUsuario!.id)}
        onConcluido={() => {
          const alvo = apagandoUsuario;
          setApagandoUsuario(null);
          if (alvo) {
            setUsuarios((atual) => (atual ? atual.filter((item) => item.id !== alvo.id) : atual));
            toast.success("Usuário apagado", alvo.nome);
          }
          void carregar();
        }}
      >
        <p className="text-2 text-sm">
          Para apenas bloquear o acesso e manter o histórico, desative o Usuário pelo interruptor da linha. Esta ação
          não pode ser desfeita.
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={apagandoPapel !== null}
        titulo={apagandoPapel ? `Apagar o Papel “${apagandoPapel.nome}”?` : "Apagar Papel"}
        descricao={
          apagandoPapel
            ? (() => {
                const total = usuariosPorPapel.get(apagandoPapel.id) ?? 0;
                return total === 0
                  ? "Nenhum Usuário tem este Papel no momento."
                  : `O Papel é desatribuído de ${total} ${total === 1 ? "Usuário" : "Usuários"}; quem ficar sem Papel perde o acesso aos agentes.`;
              })()
            : undefined
        }
        rotuloConfirmar="Apagar Papel"
        bloqueado={offline}
        motivoBloqueio={MOTIVO_OFFLINE}
        onClose={() => setApagandoPapel(null)}
        onConfirmar={() => api.excluirPapel(orgId, apagandoPapel!.id)}
        onConcluido={() => {
          const alvo = apagandoPapel;
          setApagandoPapel(null);
          if (alvo) toast.success("Papel apagado", alvo.nome);
          void carregar();
        }}
      />
      <GerenciarPapeisModal
        usuario={gerenciando}
        orgId={orgId}
        papeis={papeisOrdenados}
        nomeUnidade={nomeUnidade}
        offline={offline}
        podePedir={nivel4Interno}
        onPedirNivel4={pedirNivel4}
        onClose={() => setGerenciando(null)}
        onAlterado={(mensagem) => {
          toast.success(mensagem);
          void carregar();
        }}
      />
      <PedirMudancaModal
        pedido={pedido}
        orgId={orgId}
        offline={offline}
        onClose={() => {
          setPedido(null);
          setVersaoMudancas((valor) => valor + 1);
        }}
        onPedida={() => {
          setPedido(null);
          setVersaoMudancas((valor) => valor + 1);
          toast.success("Mudança pedida", "Falta outro operador confirmar.");
        }}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Modais
// ---------------------------------------------------------------------------
function UsuarioModal({
  estado,
  orgId,
  offline,
  podePedir,
  onPedirTroca,
  onPedirNivel4,
  onClose,
  onSalvo,
}: {
  estado: EstadoUsuarioModal;
  orgId: string;
  offline: boolean;
  podePedir: boolean;
  onPedirTroca: (usuario: UsuarioComPapeis) => void;
  onPedirNivel4: (usuario: UsuarioComPapeis) => void;
  onClose: () => void;
  /** `desativado`: o Usuário estava ativo e foi desativado nesta edição. */
  onSalvo: (titulo: string, nome: string, desativado?: { id: string; nome: string }) => void;
}) {
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [email, setEmail] = useState("");
  const [ativo, setAtivo] = useState(true);
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);
  const editando = estado?.modo === "editar";
  const cadastrado = estado?.modo === "editar" ? estado.usuario : null;
  const telefoneTravado = cadastrado !== null && temTelefone(cadastrado);

  useEffect(() => {
    if (!estado) return;
    const usuario = estado.modo === "editar" ? estado.usuario : null;
    const preenchido = estado.modo === "criar" ? estado.preenchido : undefined;
    setNome(usuario?.nome ?? preenchido?.nome ?? "");
    setTelefone(usuario ? "" : (preenchido?.telefone ?? ""));
    setEmail(usuario?.email ?? "");
    setAtivo(usuario?.ativo ?? true);
    setErroLocal(null);
    setErroApi(null);
  }, [estado]);

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!estado || enviando || offline) return;
    const nomeLimpo = nome.trim();
    const telefoneLimpo = telefone.replace(/[^\d+]/g, "");
    const emailLimpo = email.trim();
    if (nomeLimpo.length < 2) return setErroLocal("Informe o nome com pelo menos 2 caracteres.");
    const semTelefone = estado.modo === "editar" && !telefoneLimpo;
    if (!semTelefone && telefoneLimpo.replace(/\D/g, "").length < 10) {
      return setErroLocal("Informe o WhatsApp com DDI e DDD, ex.: 5565999990000.");
    }
    if (emailLimpo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailLimpo)) return setErroLocal("E-mail inválido.");
    setErroLocal(null);
    setErroApi(null);
    setEnviando(true);
    const resposta =
      estado.modo === "editar"
        ? await api.atualizarUsuario(
            orgId,
            estado.usuario.id,
            corpoDaEdicao(estado.usuario, { nome: nomeLimpo, telefone: telefoneLimpo, email: emailLimpo, ativo }),
          )
        : await api.criarUsuario(orgId, { nome: nomeLimpo, telefoneWhatsapp: telefoneLimpo, ...(emailLimpo ? { email: emailLimpo } : {}) });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    const desativou = estado.modo === "editar" && estado.usuario.ativo && !ativo;
    onSalvo(
      estado.modo === "editar" ? "Usuário atualizado" : "Usuário criado",
      nomeLimpo,
      desativou ? { id: estado.usuario.id, nome: nomeLimpo } : undefined,
    );
  }

  return (
    <Modal
      open={estado !== null}
      title={editando ? "Editar Usuário" : "Novo Usuário"}
      subtitle="O WhatsApp identifica o Usuário nas conversas; o e-mail confirmado vincula o login do console."
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button
            type="submit"
            form="form-usuario"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {editando ? "Salvar alterações" : "Criar Usuário"}
          </button>
        </>
      }
    >
      <form id="form-usuario" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="usuario-nome" className="field-label">
            Nome <span className="req">*</span>
          </label>
          <input
            id="usuario-nome"
            className="input"
            value={nome}
            onChange={(event) => setNome(event.target.value)}
            placeholder="Ana Ribeiro"
            disabled={enviando}
            autoComplete="off"
            data-autofocus
          />
        </div>
        {cadastrado && telefoneTravado ? (
          <div className="field">
            <span className="field-label">WhatsApp</span>
            <span className="gov-pedir">
              <span className="mono">{mascararContato(cadastrado.telefoneWhatsapp)}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onPedirTroca(cadastrado)}
                disabled={enviando || offline || !podePedir}
                aria-describedby="usuario-telefone-dica"
              >
                Verificar ou trocar número
              </button>
            </span>
            <p className="field-hint" id="usuario-telefone-dica">
              {podePedir ? "Trocar o número pede dois operadores." : SO_NIVEL_4}
            </p>
          </div>
        ) : (
          <div className="field">
            <label htmlFor="usuario-telefone" className="field-label">
              WhatsApp {cadastrado ? null : <span className="req">*</span>}
            </label>
            <input
              id="usuario-telefone"
              className="input input-mono"
              inputMode="tel"
              value={telefone}
              onChange={(event) => setTelefone(event.target.value)}
              placeholder="5565999990000"
              disabled={enviando}
              autoComplete="off"
            />
            <p className="field-hint">Somente números, com DDI (55) e DDD.</p>
          </div>
        )}
        {cadastrado && cadastrado.maxNivelPermissao !== 4 ? (
          <div className="field">
            <span className="field-label">Nível 4</span>
            <span className="gov-pedir">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onPedirNivel4(cadastrado)}
                disabled={enviando || offline || !podePedir}
                aria-describedby="usuario-nivel4-dica"
              >
                Pedir Nível 4
              </button>
            </span>
            <p className="field-hint" id="usuario-nivel4-dica">
              {podePedir ? "Quem tem Nível 4 aprova pedidos. Pede dois operadores." : SO_NIVEL_4}
            </p>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="usuario-email" className="field-label">
            E-mail
          </label>
          <input
            id="usuario-email"
            className="input"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="ana@fazenda.com.br"
            disabled={enviando}
            autoComplete="off"
          />
        </div>
        {editando ? (
          <div className="field">
            <span className="field-label">Status</span>
            <span className="row" style={{ gap: 8, minHeight: 32 }}>
              <button
                type="button"
                role="switch"
                className="toggle"
                aria-checked={ativo}
                aria-label="Usuário ativo"
                onClick={() => setAtivo((valor) => !valor)}
                disabled={enviando}
              />
              <span className="text-sm text-2">{ativo ? "Ativo" : "Inativo — os agentes deixam de atendê-lo"}</span>
            </span>
          </div>
        ) : null}
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}

type EstadoPapelModal = { modo: "criar" } | { modo: "editar"; papel: PapelResponse } | null;

function mesmoConjunto(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const conjunto = new Set(a);
  return b.every((item) => conjunto.has(item));
}

function PapelModal({
  estado,
  orgId,
  unidades,
  usuariosComPapel,
  offline,
  onClose,
  onSalvo,
}: {
  estado: EstadoPapelModal;
  orgId: string;
  unidades: Unidade[];
  usuariosComPapel: number;
  offline: boolean;
  onClose: () => void;
  onSalvo: (titulo: string, nome: string) => void;
}) {
  const [nome, setNome] = useState("");
  const [nivel, setNivel] = useState<NivelPermissao>(2);
  const [unidadeIds, setUnidadeIds] = useState<string[]>([]);
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);
  const editando = estado?.modo === "editar";

  useEffect(() => {
    if (!estado) return;
    const papel = estado.modo === "editar" ? estado.papel : null;
    setNome(papel?.nome ?? "");
    setNivel(papel?.nivelPermissao ?? 2);
    setUnidadeIds(papel ? [...papel.unidadeIds] : []);
    setErroLocal(null);
    setErroApi(null);
  }, [estado]);

  const subidaTravada = estado?.modo === "editar" && estado.papel.nivelPermissao !== 4 && usuariosComPapel > 0;

  // Unidades do escopo que não estão mais na lista (ex.: desativadas/removidas) continuam visíveis para poder desmarcar.
  const opcoesUnidade = useMemo(() => {
    const conhecidas = new Set(unidades.map((unidade) => unidade.id));
    const orfas = unidadeIds.filter((id) => !conhecidas.has(id)).map((id) => ({ id, nome: `Unidade ${id.slice(0, 8)}…` }));
    return [...unidades.map((unidade) => ({ id: unidade.id, nome: unidade.nome })), ...orfas];
  }, [unidades, unidadeIds]);

  function alternarUnidade(id: string) {
    setUnidadeIds((atual) => (atual.includes(id) ? atual.filter((item) => item !== id) : [...atual, id]));
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!estado || enviando || offline) return;
    const nomeLimpo = nome.trim();
    if (nomeLimpo.length < 2 || nomeLimpo.length > 120) {
      setErroLocal("Informe o nome do Papel com 2 a 120 caracteres.");
      return;
    }
    setErroLocal(null);
    setErroApi(null);
    if (estado.modo === "editar") {
      const papel = estado.papel;
      // `centroCustoIds` não é enviado: o servidor preserva a lista atual.
      const patch = {
        ...(nomeLimpo !== papel.nome ? { nome: nomeLimpo } : {}),
        ...(nivel !== papel.nivelPermissao ? { nivelPermissao: nivel } : {}),
        ...(!mesmoConjunto(unidadeIds, papel.unidadeIds) ? { unidadeIds } : {}),
      };
      if (Object.keys(patch).length === 0) {
        onClose();
        return;
      }
      setEnviando(true);
      const resposta = await api.atualizarPapel(orgId, papel.id, patch);
      setEnviando(false);
      if (!resposta.ok) {
        setErroApi(resposta.error);
        return;
      }
      onSalvo("Papel atualizado", nomeLimpo);
      return;
    }
    setEnviando(true);
    const resposta = await api.criarPapel(orgId, { nome: nomeLimpo, nivelPermissao: nivel, unidadeIds });
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalvo("Papel criado", nomeLimpo);
  }

  return (
    <Modal
      open={estado !== null}
      title={editando ? "Editar Papel" : "Novo Papel"}
      subtitle={
        editando
          ? usuariosComPapel > 0
            ? `As alterações valem imediatamente para ${usuariosComPapel} ${usuariosComPapel === 1 ? "Usuário" : "Usuários"} com este Papel.`
            : "Nenhum Usuário tem este Papel no momento."
          : "Papéis concedem um Nível de Permissão. Nível 4 aprova Ações Irreversíveis nos Pedidos de liberação."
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
            form="form-papel"
            className="btn btn-primary"
            disabled={enviando || offline}
            title={offline ? MOTIVO_OFFLINE : undefined}
          >
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {editando ? "Salvar alterações" : "Criar Papel"}
          </button>
        </>
      }
    >
      <form id="form-papel" className="form-stack" onSubmit={salvar} noValidate>
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        <div className="field">
          <label htmlFor="papel-nome" className="field-label">
            Nome <span className="req">*</span>
          </label>
          <input
            id="papel-nome"
            className="input"
            value={nome}
            onChange={(event) => setNome(event.target.value)}
            placeholder="Gerente de Fazenda"
            disabled={enviando}
            autoComplete="off"
            data-autofocus
          />
        </div>
        <div className="field">
          <span className="field-label">Nível de Permissão</span>
          <div className="stack-sm" role="radiogroup" aria-label="Nível de Permissão">
            {NIVEIS_PERMISSAO.map((item) => (
              <label key={item} className="row" style={{ gap: 8, cursor: "pointer", fontSize: 12.5 }}>
                <input
                  type="radio"
                  name="papel-nivel"
                  checked={nivel === item}
                  onChange={() => setNivel(item)}
                  disabled={enviando || (item === 4 && subidaTravada)}
                />
                <span className="fw-500">{ROTULOS_NIVEL_CURTO[item]}</span>
                <span className="text-3 truncate">{DESCRICOES_NIVEL[item]}</span>
              </label>
            ))}
          </div>
          {subidaTravada ? (
            <p className="field-hint">Este Papel já tem pessoas. Para dar Nível 4, use “Pedir Nível 4” em cada uma.</p>
          ) : null}
        </div>
        <div className="field">
          <span className="field-label">Unidades</span>
          {opcoesUnidade.length === 0 ? (
            <p className="field-hint">Esta Organização não tem Unidades — o Papel vale para toda a Organização.</p>
          ) : (
            <>
              <div className="chip-select">
                {opcoesUnidade.map((unidade) => (
                  <button
                    key={unidade.id}
                    type="button"
                    className="chip"
                    aria-pressed={unidadeIds.includes(unidade.id)}
                    onClick={() => alternarUnidade(unidade.id)}
                    disabled={enviando}
                  >
                    {unidade.nome}
                  </button>
                ))}
              </div>
              <p className="field-hint">Sem seleção, o Papel vale em todas as Unidades da Organização.</p>
            </>
          )}
        </div>
        {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
      </form>
    </Modal>
  );
}

function GerenciarPapeisModal({
  usuario,
  orgId,
  papeis,
  nomeUnidade,
  offline,
  podePedir,
  onPedirNivel4,
  onClose,
  onAlterado,
}: {
  usuario: UsuarioComPapeis | null;
  orgId: string;
  papeis: PapelResponse[];
  nomeUnidade: Map<string, string>;
  offline: boolean;
  podePedir: boolean;
  onPedirNivel4: (usuario: UsuarioComPapeis, papel: PapelResponse) => void;
  onClose: () => void;
  onAlterado: (mensagem: string) => void;
}) {
  const [pendente, setPendente] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);

  useEffect(() => {
    setErroApi(null);
    setPendente(null);
  }, [usuario?.id]);

  const atribuidos = new Set(usuario?.papeis.map((papel) => papel.id) ?? []);

  async function alternar(papel: PapelResponse) {
    if (!usuario || pendente || offline) return;
    setPendente(papel.id);
    setErroApi(null);
    const jaTem = atribuidos.has(papel.id);
    const resposta = jaTem
      ? await api.revogarPapel(orgId, usuario.id, papel.id)
      : await api.atribuirPapel(orgId, usuario.id, papel.id);
    setPendente(null);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onAlterado(jaTem ? `Papel “${papel.nome}” revogado de ${usuario.nome}` : `Papel “${papel.nome}” atribuído a ${usuario.nome}`);
  }

  return (
    <Modal
      open={usuario !== null}
      title={usuario ? `Papéis de ${usuario.nome}` : "Papéis"}
      subtitle={
        usuario
          ? usuario.maxNivelPermissao !== null
            ? `Nível efetivo: ${ROTULOS_NIVEL_CURTO[usuario.maxNivelPermissao]}`
            : "Sem Papel: o Usuário não acessa nenhum agente."
          : undefined
      }
      size="md"
      onClose={() => (pendente ? undefined : onClose())}
      footer={
        <button type="button" className="btn" onClick={onClose} disabled={pendente !== null}>
          Concluir
        </button>
      }
    >
      <div className="form-stack">
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
        {papeis.length === 0 ? (
          <p className="text-sm text-2">Nenhum Papel definido. Crie um Papel primeiro.</p>
        ) : (
          <div className="card">
            {papeis.map((papel) => {
              const tem = atribuidos.has(papel.id);
              const escopo =
                papel.unidadeIds.length === 0
                  ? "Toda a Organização"
                  : papel.unidadeIds.map((id) => nomeUnidade.get(id) ?? id).join(", ");
              return (
                <div key={papel.id} className="card-row is-compact">
                  <div className="card-row-main">
                    <div className="card-row-title">
                      {papel.nome}
                      <span className={`badge ${tomNivel(papel.nivelPermissao)}`}>Nível {papel.nivelPermissao}</span>
                      {tem ? <span className="badge is-green">Atribuído</span> : null}
                    </div>
                    <div className="card-row-desc truncate">{escopo}</div>
                  </div>
                  <span className="card-row-control">
                    {papel.nivelPermissao === 4 && !tem ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => usuario && onPedirNivel4(usuario, papel)}
                        disabled={offline || pendente !== null || !podePedir}
                        aria-describedby={podePedir ? undefined : "papeis-nivel4-dica"}
                      >
                        Pedir Nível 4
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`btn btn-sm${tem ? " btn-danger-text" : ""}`}
                        onClick={() => void alternar(papel)}
                        disabled={offline || pendente !== null}
                      >
                        {pendente === papel.id ? <Loader2 size={12} className="spin" /> : null}
                        {tem ? "Revogar" : "Atribuir"}
                      </button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {podePedir ? null : (
          <p className="field-hint" id="papeis-nivel4-dica">
            Nível 4: {SO_NIVEL_4}
          </p>
        )}
      </div>
    </Modal>
  );
}
