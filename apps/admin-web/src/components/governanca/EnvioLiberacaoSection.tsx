"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Loader2, Power, Send } from "lucide-react";
import type { ConfiguracaoEnvioResposta } from "@maxima/shared-types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ErrorAlert } from "@/components/ErrorAlert";
import { Modal } from "@/components/Modal";
import { useOrg } from "@/components/OrgContext";
import { useToast } from "@/components/Toast";
import { AvisoDesatualizado, Carregando, ErroDeLeitura } from "@/components/operacao/Estados";
import { api } from "@/lib/api";
import { MODOS_ENVIO, horaDoDia, lerHorario } from "@/lib/envios";
import { comErroHonesto } from "@/lib/liberacoes";
import type { ApiErrorInfo } from "@/lib/types";
import { useLeitura, type Leitura } from "@/lib/useLeitura";
import { MudancasPendentes } from "./MudancasPendentes";
import { CartaoEnvio, CartaoLiberacao, ListaImpedimentos, efeitoDaChave } from "./PartesEnvioLiberacao";
import { RegrasLiberacaoModal } from "./RegrasLiberacaoModal";

export const ANCORA_ENVIO_LIBERACAO = "envio-e-liberacao";
const TIPOS = ["configuracao"] as const;

function motivoDoBloqueio(nivel4Interno: boolean, erro: ApiErrorInfo | null): string | null {
  if (!nivel4Interno) return "Só quem tem Nível 4 da Máxima muda isto.";
  return erro ? "Sem leitura atual do servidor. Atualize antes de mudar." : null;
}

export function EnvioLiberacaoSection({ orgId, orgNome }: { orgId: string; orgNome: string }) {
  const { nivel4Interno, refreshTelas } = useOrg();
  const toast = useToast();
  const envio = useLeitura(useCallback(() => api.getConfiguracaoEnvio(orgId), [orgId]));
  const liberacao = useLeitura(useCallback(() => api.getConfiguracaoLiberacao(orgId), [orgId]));
  const [janela, setJanela] = useState<"modo" | "horario" | "chave" | "regras" | null>(null);
  /** O que a pessoa pediu ao abrir a janela; a releitura não pode inverter o botão debaixo dela. */
  const [ligar, setLigar] = useState(true);
  const [versaoMudancas, setVersaoMudancas] = useState(0);

  // Veio pelo atalho dos pedidos: a seção só existe depois que a página monta.
  useEffect(() => {
    if (window.location.hash === `#${ANCORA_ENVIO_LIBERACAO}`) document.getElementById(ANCORA_ENVIO_LIBERACAO)?.scrollIntoView();
  }, []);

  const bloqueioEnvio = motivoDoBloqueio(nivel4Interno, envio.erro);
  const bloqueioLiberacao = motivoDoBloqueio(nivel4Interno, liberacao.erro);
  const novoModo = envio.dados?.modo === "aplicar" ? "registrar" : "aplicar";
  const jaEsta = liberacao.dados?.ligada === ligar;

  function abrir(qual: NonNullable<typeof janela>) {
    setJanela(qual);
    // Quantos pedidos abertos e quais impedimentos: relidos na hora de decidir.
    if (qual !== "chave") return;
    setLigar(!liberacao.dados?.ligada);
    void liberacao.recarregar();
  }

  /** Fechar também relê: depois de uma falha sem resposta, a mudança pode ter valido. */
  function fechar() {
    setJanela(null);
    void envio.recarregar();
    void liberacao.recarregar();
  }

  return (
    <section className="section" id={ANCORA_ENVIO_LIBERACAO} aria-labelledby="titulo-envio-liberacao">
      <div className="section-head">
        <div className="grow">
          <h2 className="section-title" id="titulo-envio-liberacao">
            Envio e liberação
          </h2>
          <p className="section-desc">São duas chaves independentes em {orgNome}: mudar uma não muda a outra.</p>
        </div>
      </div>
      <div className="gov-chaves">
        <Leitor leitura={envio} titulo="Não foi possível carregar o envio">
          {(config) => <CartaoEnvio config={config} bloqueio={bloqueioEnvio} onModo={() => abrir("modo")} onHorario={() => abrir("horario")} />}
        </Leitor>
        <Leitor leitura={liberacao} titulo="Não foi possível carregar a liberação">
          {(config) => (
            <CartaoLiberacao config={config} bloqueio={bloqueioLiberacao} onChave={() => abrir("chave")} onRegras={() => abrir("regras")} />
          )}
        </Leitor>
      </div>
      <MudancasPendentes
        key={versaoMudancas}
        orgId={orgId}
        tipos={TIPOS}
        offline={Boolean(liberacao.erro?.offline)}
        onMudou={() => void liberacao.recarregar()}
      />

      <ConfirmDialog
        open={janela === "modo" && envio.dados !== null}
        titulo={`Passar para ${MODOS_ENVIO[novoModo].rotulo}?`}
        descricao={orgNome}
        rotuloConfirmar={`Passar para ${MODOS_ENVIO[novoModo].rotulo}`}
        icone={<Send size={14} aria-hidden="true" />}
        focoInicial="cancelar"
        onClose={fechar}
        onConfirmar={() => comErroHonesto(api.mudarConfiguracaoEnvio(orgId, { modo: novoModo }))}
        onConcluido={() => {
          toast.success(`Mensagens automáticas em ${MODOS_ENVIO[novoModo].rotulo}`);
          fechar();
        }}
      >
        <p>{MODOS_ENVIO[novoModo].efeito}</p>
        <p className="text-2">A liberação pelo WhatsApp não muda: é outra chave.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={janela === "chave" && liberacao.dados !== null}
        titulo={ligar ? "Ligar a liberação pelo WhatsApp?" : "Desligar a liberação pelo WhatsApp?"}
        descricao={orgNome}
        rotuloConfirmar={ligar ? "Ligar" : "Desligar"}
        icone={<Power size={14} aria-hidden="true" />}
        focoInicial="cancelar"
        bloqueado={liberacao.carregando || liberacao.erro !== null || jaEsta || (ligar && (liberacao.dados?.impedimentos.length ?? 0) > 0)}
        motivoBloqueio={liberacao.carregando ? "Conferindo os pedidos abertos." : "Não dá para mudar agora."}
        onClose={fechar}
        onConfirmar={() => comErroHonesto(api.mudarChaveLiberacao(orgId, ligar))}
        onConcluido={() => {
          toast.success(ligar ? "Liberação pelo WhatsApp ligada" : "Liberação pelo WhatsApp desligada");
          fechar();
          void refreshTelas();
        }}
      >
        {liberacao.erro ? <ErrorAlert erro={liberacao.erro} titulo="Não deu para conferir os pedidos abertos" /> : null}
        {ligar && liberacao.dados && liberacao.dados.impedimentos.length > 0 ? (
          <ListaImpedimentos impedimentos={liberacao.dados.impedimentos} />
        ) : null}
        {jaEsta && janela === "chave" ? <p>Outra pessoa já {ligar ? "ligou" : "desligou"}. Nada a fazer.</p> : null}
        <ul className="gov-efeitos">
          {efeitoDaChave(ligar, liberacao.dados?.abertos ?? 0).map((efeito) => (
            <li key={efeito}>{efeito}</li>
          ))}
        </ul>
      </ConfirmDialog>

      {janela === "horario" && envio.dados ? (
        <HorarioModal
          orgId={orgId}
          config={envio.dados}
          onClose={fechar}
          onSalvo={() => {
            toast.success("Horário de envio atualizado");
            fechar();
          }}
        />
      ) : null}
      {janela === "regras" && liberacao.dados ? (
        <RegrasLiberacaoModal
          config={liberacao.dados}
          orgId={orgId}
          onClose={fechar}
          onPedida={() => {
            toast.success("Mudança pedida", "Falta outro operador confirmar.");
            setVersaoMudancas((valor) => valor + 1);
            fechar();
          }}
        />
      ) : null}
    </section>
  );
}

function Leitor<T>({ leitura, titulo, children }: { leitura: Leitura<T>; titulo: string; children: (dados: T) => ReactNode }) {
  const tentar = () => void leitura.recarregar();
  if (leitura.dados === null) {
    return (
      <div className="card gov-chave">
        {leitura.erro ? (
          <ErroDeLeitura erro={leitura.erro} titulo={titulo} nivel="Nível 2 nesta Organização" onTentar={tentar} />
        ) : (
          <Carregando rotulo="Carregando…" />
        )}
      </div>
    );
  }
  return (
    <div>
      {leitura.erro ? <AvisoDesatualizado onTentar={tentar} /> : null}
      {children(leitura.dados)}
    </div>
  );
}

function HorarioModal({
  orgId,
  config,
  onClose,
  onSalvo,
}: {
  orgId: string;
  config: ConfiguracaoEnvioResposta;
  onClose: () => void;
  onSalvo: () => void;
}) {
  // O campo de hora não aceita 24:00: o fim do dia entra como 00:00.
  const [abre, setAbre] = useState(horaDoDia(config.horario.abre));
  const [fecha, setFecha] = useState(horaDoDia(config.horario.fecha % 1440));
  const [erro, setErro] = useState<string | null>(null);
  const [erroApi, setErroApi] = useState<ApiErrorInfo | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function gravar(horario: { abre: number; fecha: number } | null) {
    setErro(null);
    setErroApi(null);
    setEnviando(true);
    const resposta = await comErroHonesto(api.mudarConfiguracaoEnvio(orgId, { horario }));
    setEnviando(false);
    if (resposta.ok) onSalvo();
    else setErroApi(resposta.error);
  }

  function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enviando) return;
    const lido = lerHorario(abre, fecha);
    if (lido.ok) void gravar(lido.horario);
    else setErro(lido.erro);
  }

  return (
    <Modal
      open
      title="Horário das mensagens automáticas"
      subtitle={`Fora dele, a mensagem espera. Fuso: ${config.horario.fuso}.`}
      size="sm"
      onClose={() => (enviando ? undefined : onClose())}
      footer={
        <>
          <button type="button" className="btn" onClick={() => void gravar(null)} disabled={enviando}>
            Usar o padrão (7h às 19h)
          </button>
          <button type="submit" form="form-horario" className="btn btn-primary" disabled={enviando}>
            {enviando ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null} Salvar
          </button>
        </>
      }
    >
      <form id="form-horario" className="form-stack" onSubmit={salvar} noValidate>
        <div className="gov-prazos">
          <div className="field">
            <label className="field-label" htmlFor="horario-abre">
              Começa às
            </label>
            <input id="horario-abre" type="time" className="input" value={abre} disabled={enviando} onChange={(event) => setAbre(event.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="horario-fecha">
              Termina às
            </label>
            <input id="horario-fecha" type="time" className="input" value={fecha} disabled={enviando} onChange={(event) => setFecha(event.target.value)} />
          </div>
        </div>
        {erro ? (
          <p className="field-error" role="alert">
            {erro}
          </p>
        ) : null}
        {erroApi ? <ErrorAlert erro={erroApi} /> : null}
      </form>
    </Modal>
  );
}
