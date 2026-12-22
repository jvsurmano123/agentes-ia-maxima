"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, RefreshCw, Search, ShieldCheck } from "lucide-react";
import type { LiberacaoDetalhe, LiberacoesResposta } from "@maxima/shared-types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { Topbar } from "@/components/Topbar";
import { AvisoDesatualizado, Carregando, ErroDeLeitura, Vazio } from "@/components/operacao/Estados";
import { api } from "@/lib/api";
import {
  FILTROS_LIBERACAO,
  MIN_MOTIVO_REJEICAO,
  desfecho,
  efeitoDaAprovacao,
  filtrarLiberacoes,
  textoValor,
  totalDoFiltro,
  type Desfecho,
  type EnvioDoPedido,
  type FiltroLiberacao,
} from "@/lib/liberacoes";
import type { ApiErrorInfo } from "@/lib/types";
import { useAtualizacaoPeriodica } from "@/lib/useAtualizacaoPeriodica";
import { AcoesLiberacao, AvisoDesfecho, CabecalhoLiberacao, CorpoLiberacao, FaixaLiberacao, ItemLiberacao } from "./PartesLiberacao";

const CRUMBS = [{ label: "Pedidos de liberação" }] as const;
const INTERVALO_MS = 30_000;
const NIVEL = "Nível 2 nesta Organização";
/** Mesma quebra do CSS: daqui para baixo o detalhe substitui a lista. */
const UMA_COLUNA = "(max-width: 1100px)";

export function LiberacoesView() {
  const { activeOrg, refreshTelas } = useOrg();
  const orgId = activeOrg.id;
  const toast = useToast();
  const router = useRouter();
  const selecionadoId = useSearchParams().get("id");

  const [lista, setLista] = useState<LiberacoesResposta | null>(null);
  const [erroLista, setErroLista] = useState<ApiErrorInfo | null>(null);
  const [detalhe, setDetalhe] = useState<LiberacaoDetalhe | null>(null);
  const [erroDetalhe, setErroDetalhe] = useState<ApiErrorInfo | null>(null);
  const [filtro, setFiltro] = useState<FiltroLiberacao>("abertos");
  const [carregando, setCarregando] = useState(false);
  const [texto, setTexto] = useState("");
  const [erroTexto, setErroTexto] = useState<string | null>(null);
  const [enviando, setEnviando] = useState<EnvioDoPedido | null>(null);
  const [aviso, setAviso] = useState<Desfecho | null>(null);
  const [confirmando, setConfirmando] = useState(false);

  const listaRef = useRef<HTMLDivElement>(null);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  const idAtual = useRef(selecionadoId);
  idAtual.current = selecionadoId;
  const rolagem = useRef(0);
  const abriuPorToque = useRef(false);
  const pedidoLista = useRef(0);
  const pedidoDetalhe = useRef(0);

  const carregarLista = useCallback(async () => {
    const pedido = ++pedidoLista.current;
    const resposta = await api.listLiberacoes(orgId);
    if (pedido !== pedidoLista.current) return;
    if (resposta.ok) setLista(resposta.data);
    setErroLista(resposta.ok ? null : resposta.error);
  }, [orgId]);

  const carregarDetalhe = useCallback(async () => {
    const id = idAtual.current;
    if (!id) return;
    const pedido = ++pedidoDetalhe.current;
    const resposta = await api.getLiberacao(orgId, id);
    if (pedido !== pedidoDetalhe.current || id !== idAtual.current) return;
    if (resposta.ok) setDetalhe(resposta.data);
    setErroDetalhe(resposta.ok ? null : resposta.error);
  }, [orgId]);

  const recarregar = useCallback(async () => {
    setCarregando(true);
    await Promise.all([carregarLista(), carregarDetalhe()]);
    setCarregando(false);
  }, [carregarLista, carregarDetalhe]);

  useEffect(() => {
    void carregarLista();
  }, [carregarLista]);

  // Trocar de pedido limpa o anterior; o texto digitado é daquele pedido.
  useEffect(() => {
    pedidoDetalhe.current += 1;
    setDetalhe(null);
    setErroDetalhe(null);
    setTexto("");
    setErroTexto(null);
    setAviso(null);
    setConfirmando(false);
    if (selecionadoId) void carregarDetalhe();
  }, [selecionadoId, carregarDetalhe]);

  useAtualizacaoPeriodica(() => Promise.all([carregarLista(), carregarDetalhe()]), INTERVALO_MS);

  // Numa coluna, abrir leva o foco ao título; fechar devolve foco e rolagem à lista.
  const anterior = useRef(selecionadoId);
  useEffect(() => {
    const antes = anterior.current;
    anterior.current = selecionadoId;
    if (antes === selecionadoId || !window.matchMedia(UMA_COLUNA).matches) return;
    if (selecionadoId) {
      tituloRef.current?.focus();
      return;
    }
    abriuPorToque.current = false;
    if (listaRef.current) listaRef.current.scrollTop = rolagem.current;
    const item = antes ? listaRef.current?.querySelector<HTMLElement>(`[data-liberacao-id="${CSS.escape(antes)}"]`) : null;
    (item ?? listaRef.current)?.focus({ preventScroll: true });
  }, [selecionadoId]);

  function abrir(id: string) {
    if (id === selecionadoId) return;
    const destino = `/liberacoes?id=${encodeURIComponent(id)}`;
    // Numa coluna, o Voltar do aparelho também fecha o detalhe.
    if (window.matchMedia(UMA_COLUNA).matches) {
      rolagem.current = listaRef.current?.scrollTop ?? 0;
      abriuPorToque.current = true;
      router.push(destino, { scroll: false });
    } else {
      router.replace(destino, { scroll: false });
    }
  }

  function voltar() {
    if (abriuPorToque.current) router.back();
    else router.replace("/liberacoes", { scroll: false });
  }

  async function enviar(envio: EnvioDoPedido) {
    const id = selecionadoId;
    if (!id || enviando) return;
    setErroTexto(null);
    setAviso(null);
    setEnviando(envio);
    const justificativa = texto.trim();
    const resultado =
      envio === "reenviar"
        ? await api.reenviarAvisoLiberacao(orgId, id)
        : await api.decidirLiberacao(orgId, id, { decisao: envio, ...(justificativa ? { justificativa } : {}) });
    const fim = desfecho(resultado, envio);
    if (fim.ok) toast.success(fim.titulo, fim.mensagem);
    if (idAtual.current === id) {
      if (fim.limparTexto) setTexto("");
      setAviso(fim);
    }
    await recarregar();
    setEnviando(null);
    void refreshTelas();
  }

  function pedir(envio: EnvioDoPedido) {
    if (envio === "aprovada") return setConfirmando(true);
    if (envio === "rejeitada" && texto.trim().length < MIN_MOTIVO_REJEICAO) {
      setErroTexto(`Escreva o motivo da rejeição (mínimo de ${MIN_MOTIVO_REJEICAO} caracteres).`);
      document.getElementById("liberacao-motivo")?.focus();
      return;
    }
    void enviar(envio);
  }

  const visiveis = lista ? filtrarLiberacoes(lista.pedidos, filtro) : [];
  const total = lista ? totalDoFiltro(lista, filtro) : 0;
  const filtroAtual = FILTROS_LIBERACAO.find((item) => item.id === filtro)!;
  const resumo = detalhe ?? lista?.pedidos.find((pedido) => pedido.id === selecionadoId) ?? null;
  const offline = Boolean(erroLista?.offline || erroDetalhe?.offline);
  const comDetalhe = selecionadoId ? " tem-detalhe" : "";

  return (
    <>
      <Topbar
        crumbs={CRUMBS}
        actions={
          <button type="button" className="icon-btn" onClick={() => void recarregar()} disabled={carregando} title="Atualizar" aria-label="Atualizar pedidos">
            <RefreshCw size={15} className={carregando ? "spin" : undefined} aria-hidden="true" />
          </button>
        }
      />
      <h1 className="sr-only">Pedidos de liberação</h1>
      <div className={`view-bar lib-barra${comDetalhe}`}>
        <div className="pill-tabs lib-filtros" role="group" aria-label="Filtrar por situação">
          {FILTROS_LIBERACAO.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`pill-tab${filtro === item.id ? " is-active" : ""}`}
              aria-pressed={filtro === item.id}
              onClick={() => setFiltro(item.id)}
            >
              {item.rotulo} {lista ? <span className="pill-count">{totalDoFiltro(lista, item.id)}</span> : null}
            </button>
          ))}
        </div>
        <label className="lib-filtro-celular">
          <span className="field-label">Situação</span>
          <select className="select" value={filtro} onChange={(event) => setFiltro(event.target.value as FiltroLiberacao)}>
            {FILTROS_LIBERACAO.map((item) => (
              <option key={item.id} value={item.id}>
                {item.rotulo}
                {lista ? ` (${totalDoFiltro(lista, item.id)})` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className={`split lib-split${comDetalhe}`}>
        <div className="split-main" ref={listaRef} tabIndex={-1}>
          {lista === null ? (
            erroLista ? (
              <ErroDeLeitura
                erro={erroLista}
                titulo="Não foi possível carregar os pedidos"
                nivel={NIVEL}
                onTentar={() => void recarregar()}
              />
            ) : (
              <Carregando rotulo="Carregando pedidos de liberação…" linhas={4} />
            )
          ) : (
            <>
              {erroLista ? <AvisoDesatualizado onTentar={() => void recarregar()} /> : null}
              <FaixaLiberacao ligada={lista.ligada} />
              {visiveis.length === 0 ? (
                <Vazio icone={<ShieldCheck size={20} aria-hidden="true" />} titulo={filtroAtual.vazio}>
                  {filtro !== "todos" && lista.pedidos.length > 0 ? (
                    <button type="button" className="btn btn-sm" onClick={() => setFiltro("todos")}>
                      Ver todos
                    </button>
                  ) : null}
                </Vazio>
              ) : (
                <ul className="lib-lista" aria-label={`Pedidos: ${filtroAtual.rotulo}`}>
                  {visiveis.map((pedido) => (
                    <ItemLiberacao key={pedido.id} pedido={pedido} selecionado={pedido.id === selecionadoId} onAbrir={abrir} />
                  ))}
                </ul>
              )}
              {total > visiveis.length ? (
                <p className="list-empty">
                  Mostrando {visiveis.length} de {total}.
                </p>
              ) : null}
              <p className="lib-rodape">
                <Link href="/governanca#envio-e-liberacao">Ver responsáveis e chave da liberação</Link>
              </p>
            </>
          )}
        </div>

        <aside className="split-aside" aria-label="Detalhe do pedido">
          {!selecionadoId ? (
            <Vazio icone={<Search size={20} aria-hidden="true" />} titulo="Escolha um pedido na lista" />
          ) : (
            <div className="lib-detalhe">
              <CabecalhoLiberacao pedido={resumo} tituloRef={tituloRef} onVoltar={voltar} />
              <AvisoDesfecho aviso={aviso} />
              {detalhe ? (
                <>
                  {erroDetalhe ? <AvisoDesatualizado onTentar={() => void recarregar()} /> : null}
                  <CorpoLiberacao pedido={detalhe} agora={new Date()}>
                    {lista ? (
                      <AcoesLiberacao
                        pedido={detalhe}
                        ligada={lista.ligada}
                        offline={offline}
                        texto={texto}
                        erroTexto={erroTexto}
                        enviando={enviando}
                        onTexto={(valor) => {
                          setTexto(valor);
                          setErroTexto(null);
                        }}
                        onEnviar={pedir}
                      />
                    ) : null}
                  </CorpoLiberacao>
                </>
              ) : erroDetalhe?.status === 404 ? (
                <Vazio icone={<Search size={20} aria-hidden="true" />} titulo="Pedido não encontrado nesta Organização">
                  <span>Confira a Organização escolhida no menu.</span>
                </Vazio>
              ) : erroDetalhe ? (
                <ErroDeLeitura
                  erro={erroDetalhe}
                  titulo="Não foi possível abrir o pedido"
                  nivel={NIVEL}
                  onTentar={() => void recarregar()}
                />
              ) : (
                <Carregando rotulo="Carregando o pedido…" linhas={5} />
              )}
            </div>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={confirmando && detalhe !== null}
        titulo="Aprovar este pedido?"
        descricao={detalhe ? `${detalhe.acao} · ${textoValor(detalhe)}` : undefined}
        rotuloConfirmar="Aprovar"
        icone={<Check size={14} aria-hidden="true" />}
        focoInicial="cancelar"
        bloqueado={offline}
        motivoBloqueio="Sem conexão com o servidor."
        onClose={() => setConfirmando(false)}
        onConfirmar={async () => ({ ok: true, data: null, source: "live" })}
        onConcluido={() => {
          setConfirmando(false);
          void enviar("aprovada");
        }}
      >
        {detalhe ? (
          <p>
            {efeitoDaAprovacao(detalhe)}
          </p>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
