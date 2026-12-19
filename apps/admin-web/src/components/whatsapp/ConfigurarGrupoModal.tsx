"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import {
  NIVEL_NAO_CADASTRADO_LABELS,
  NIVEL_NAO_CADASTRADO_MAXIMO,
  type AreaGrupo,
  type GrupoAreaResumo,
  type Organizacao,
  type Unidade,
} from "@maxima/shared-types";
import { Modal } from "@/components/Modal";
import { ErrorAlert } from "@/components/ErrorAlert";
import { api } from "@/lib/api";
import type { ApiErrorInfo } from "@/lib/types";
import { montarConfigGrupo, validarConfigGrupo, type FormConfigGrupo } from "@/lib/whatsapp-grupos";

/** Grupo a configurar: um aguardando (lido ao vivo, sem registro) ou um Grupo de Área existente. */
export type AlvoConfiguracao =
  | { tipo: "aguardando"; wahaGroupId: string; nome: string; participantes: number }
  | { tipo: "grupo"; grupo: GrupoAreaResumo };

export const NIVEIS_NAO_CADASTRADO = Array.from({ length: NIVEL_NAO_CADASTRADO_MAXIMO + 1 }, (_, nivel) => nivel);

function formInicial(alvo: AlvoConfiguracao, organizacoes: readonly Organizacao[]): FormConfigGrupo {
  if (alvo.tipo === "aguardando") {
    return {
      organizationId: organizacoes.length === 1 ? organizacoes[0]!.id : "",
      unidadeId: "",
      nome: "",
      areas: [],
      todasAreas: false,
      nivelNaoCadastrado: 0,
      apresentar: true,
    };
  }
  const { grupo } = alvo;
  return {
    organizationId: grupo.organizationId,
    unidadeId: grupo.unidadeId ?? "",
    nome: grupo.nome,
    areas: grupo.areas,
    todasAreas: grupo.todasAreas,
    nivelNaoCadastrado: grupo.nivelNaoCadastrado,
    apresentar: !grupo.configurado,
  };
}

/** Configurar (ou reconfigurar) um Grupo de Área: Organização, Unidade, Áreas e nível de quem não tem cadastro. */
export function ConfigurarGrupoModal({
  alvo,
  organizacoes,
  bloqueado,
  onClose,
  onSalvo,
}: {
  alvo: AlvoConfiguracao | null;
  /** Organizações em que o operador configura grupos. */
  organizacoes: readonly Organizacao[];
  bloqueado: boolean;
  onClose: () => void;
  onSalvo: (grupo: GrupoAreaResumo, primeiraConfiguracao: boolean) => void;
}) {
  const [form, setForm] = useState<FormConfigGrupo | null>(null);
  const [unidades, setUnidades] = useState<Unidade[] | null>(null);
  const [areas, setAreas] = useState<AreaGrupo[] | null>(null);
  const [erroAreas, setErroAreas] = useState<ApiErrorInfo | null>(null);
  const [erroLocal, setErroLocal] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  const primeiraConfiguracao = alvo ? alvo.tipo === "aguardando" || !alvo.grupo.configurado : false;
  const wahaGroupId = alvo ? (alvo.tipo === "aguardando" ? alvo.wahaGroupId : alvo.grupo.wahaGroupId) : "";
  const nomeWhatsapp = alvo ? (alvo.tipo === "aguardando" ? alvo.nome : alvo.grupo.nome) : "";

  useEffect(() => {
    if (!alvo) {
      setForm(null);
      return;
    }
    setForm(formInicial(alvo, organizacoes));
    setErroLocal(null);
    setErroApi(null);
    // As Organizações permitidas não mudam com o modal aberto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alvo]);

  // Unidades e Áreas da Organização escolhida.
  const orgId = form?.organizationId ?? "";
  useEffect(() => {
    if (!orgId) {
      setUnidades(null);
      setAreas(null);
      return;
    }
    let ativo = true;
    setUnidades(null);
    setAreas(null);
    setErroAreas(null);
    void Promise.all([api.listUnidades(orgId), api.listAreasGrupo(orgId)]).then(([resUnidades, resAreas]) => {
      if (!ativo) return;
      setUnidades(resUnidades.source === "live" ? resUnidades.data : []);
      if (resAreas.ok) setAreas(resAreas.data);
      else {
        setAreas([]);
        setErroAreas(resAreas.error);
      }
    });
    return () => {
      ativo = false;
    };
  }, [orgId]);

  // Áreas gravadas que a Organização não oferece mais continuam visíveis (para poder desmarcar).
  const opcoesAreas = useMemo(() => {
    const lista = [...(areas ?? [])];
    if (alvo?.tipo === "grupo" && form && form.organizationId === alvo.grupo.organizationId) {
      alvo.grupo.areas.forEach((id, indice) => {
        if (!lista.some((area) => area.id === id)) {
          lista.push({ id, nome: `${alvo.grupo.areasNomes[indice] ?? id} (não existe mais)` });
        }
      });
    }
    return lista;
  }, [areas, alvo, form]);

  // Um grupo já registrado não troca de Organização (o servidor responde 409): tire a configuração antes.
  const orgTravada = alvo?.tipo === "grupo" ? alvo.grupo : null;

  function atualizar(parcial: Partial<FormConfigGrupo>) {
    setForm((atual) => (atual ? { ...atual, ...parcial } : atual));
    setErroLocal(null);
  }

  function alternarArea(id: string) {
    setForm((atual) =>
      atual
        ? { ...atual, areas: atual.areas.includes(id) ? atual.areas.filter((item) => item !== id) : [...atual.areas, id] }
        : atual,
    );
    setErroLocal(null);
  }

  async function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!alvo || !form || enviando || bloqueado) return;
    const erro = validarConfigGrupo(form);
    if (erro) {
      setErroLocal(erro);
      return;
    }
    setErroApi(null);
    setEnviando(true);
    const corpo = montarConfigGrupo(form, {
      primeiraConfiguracao,
      nomeAtual: alvo.tipo === "grupo" ? alvo.grupo.nome : null,
    });
    const resposta = await api.configurarGrupoArea(wahaGroupId, corpo);
    setEnviando(false);
    if (!resposta.ok) {
      setErroApi(resposta.error);
      return;
    }
    onSalvo(resposta.data, primeiraConfiguracao);
  }

  return (
    <Modal
      open={alvo !== null}
      title={primeiraConfiguracao ? "Configurar grupo" : "Editar configuração do grupo"}
      subtitle={
        alvo
          ? `${nomeWhatsapp}${alvo.tipo === "aguardando" ? ` · ${alvo.participantes} participantes` : ""} · o Max só responde quando é chamado e só sobre as Áreas escolhidas.`
          : undefined
      }
      size="md"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={enviando}>
            Cancelar
          </button>
          <button type="submit" form="form-configurar-grupo" className="btn btn-primary" disabled={enviando || bloqueado}>
            {enviando ? <Loader2 size={14} className="spin" /> : null}
            {primeiraConfiguracao ? "Configurar grupo" : "Salvar configuração"}
          </button>
        </>
      }
    >
      {form ? (
        <form id="form-configurar-grupo" className="form-stack" onSubmit={salvar} noValidate>
          {erroApi ? <ErrorAlert erro={erroApi} /> : null}
          <div className="form-grid">
            <div className="field">
              <label htmlFor="config-org" className="field-label">
                Organização <span className="req">*</span>
              </label>
              <select
                id="config-org"
                className="select"
                value={form.organizationId}
                onChange={(event) => atualizar({ organizationId: event.target.value, unidadeId: "", areas: [], todasAreas: false })}
                disabled={enviando || orgTravada !== null}
                data-autofocus
              >
                {orgTravada ? (
                  <option value={orgTravada.organizationId}>{orgTravada.organizationNome}</option>
                ) : (
                  <>
                    <option value="">Escolha a Organização…</option>
                    {organizacoes.map((org) => (
                      <option key={org.id} value={org.id}>
                        {org.nome}
                      </option>
                    ))}
                  </>
                )}
              </select>
              {orgTravada ? (
                <p className="field-hint">Para trocar de Organização, tire a configuração do grupo e configure de novo.</p>
              ) : organizacoes.length === 0 ? (
                <p className="field-hint">Você não configura grupos de nenhuma Organização.</p>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="config-unidade" className="field-label">
                Unidade
              </label>
              <select
                id="config-unidade"
                className="select"
                value={form.unidadeId}
                onChange={(event) => atualizar({ unidadeId: event.target.value })}
                disabled={enviando || !form.organizationId || unidades === null}
              >
                <option value="">{unidades === null && form.organizationId ? "Carregando…" : "Organização inteira"}</option>
                {(unidades ?? []).map((unidade) => (
                  <option key={unidade.id} value={unidade.id}>
                    {unidade.nome}
                  </option>
                ))}
              </select>
              <p className="field-hint">Opcional: um grupo por fazenda, por exemplo.</p>
            </div>

            <div className="field span-2">
              <span className="field-label">
                Áreas que o Max atende neste grupo <span className="req">*</span>
              </span>
              {!form.organizationId ? (
                <p className="field-hint">Escolha a Organização para ver as Áreas.</p>
              ) : areas === null ? (
                <div className="loading-row" style={{ padding: 8 }}>
                  <Loader2 size={13} className="spin" /> Carregando Áreas…
                </div>
              ) : (
                <>
                  {erroAreas ? <ErrorAlert erro={erroAreas} titulo="Não foi possível carregar as Áreas" /> : null}
                  <div className="wa-opcoes" role="group" aria-label="Áreas">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={form.todasAreas}
                        onChange={(event) => atualizar({ todasAreas: event.target.checked })}
                        disabled={enviando}
                      />
                      <span className="fw-500">Todas as áreas</span>
                      <span className="text-3 text-sm">grupo Geral</span>
                    </label>
                    {opcoesAreas.map((area) => (
                      <label key={area.id} className={`check${form.todasAreas ? " is-disabled" : ""}`}>
                        <input
                          type="checkbox"
                          checked={form.todasAreas || form.areas.includes(area.id)}
                          onChange={() => alternarArea(area.id)}
                          disabled={enviando || form.todasAreas}
                        />
                        <span>{area.nome}</span>
                      </label>
                    ))}
                    {opcoesAreas.length === 0 && !erroAreas ? (
                      <p className="field-hint" style={{ padding: "4px 6px" }}>
                        A Equipe de Agentes desta Organização não tem Diretores: use Todas as áreas.
                      </p>
                    ) : null}
                  </div>
                </>
              )}
            </div>

            <div className="field">
              <label htmlFor="config-nivel" className="field-label">
                Nível de quem não tem cadastro
              </label>
              <select
                id="config-nivel"
                className="select"
                value={form.nivelNaoCadastrado}
                onChange={(event) => atualizar({ nivelNaoCadastrado: Number(event.target.value) })}
                disabled={enviando}
              >
                {NIVEIS_NAO_CADASTRADO.map((nivel) => (
                  <option key={nivel} value={nivel}>
                    {NIVEL_NAO_CADASTRADO_LABELS[nivel]}
                  </option>
                ))}
              </select>
              <p className="field-hint">Quem está no grupo sem cadastro é atendido até este nível (no máximo 2 · Gestão).</p>
            </div>
            <div className="field">
              <label htmlFor="config-nome" className="field-label">
                Nome na plataforma
              </label>
              <input
                id="config-nome"
                className="input"
                value={form.nome}
                maxLength={160}
                onChange={(event) => atualizar({ nome: event.target.value })}
                placeholder={nomeWhatsapp}
                autoComplete="off"
                disabled={enviando}
              />
              <p className="field-hint">
                {primeiraConfiguracao
                  ? "Opcional: vazio usa o nome do grupo no WhatsApp."
                  : "Muda só o nome na plataforma; no WhatsApp o grupo continua com o nome dele."}
              </p>
            </div>

            {primeiraConfiguracao ? (
              <div className="field span-2">
                <label className="check" style={{ paddingLeft: 0 }}>
                  <input
                    type="checkbox"
                    checked={form.apresentar}
                    onChange={(event) => atualizar({ apresentar: event.target.checked })}
                    disabled={enviando}
                  />
                  <span>O Max se apresenta no grupo (como chamá-lo e o que ele atende)</span>
                </label>
              </div>
            ) : null}
          </div>
          {erroLocal ? <p className="field-error">{erroLocal}</p> : null}
        </form>
      ) : null}
    </Modal>
  );
}
