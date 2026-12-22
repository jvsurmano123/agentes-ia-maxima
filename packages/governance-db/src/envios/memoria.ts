import type { ContextoMemoria } from "../contexto.js";
import type { TenantBucket } from "../repository.js";
import { GovernanceError, assertUuid } from "../rules.js";
import * as regras from "./regras.js";
import type { LinhaDeEnvio, MudancaDeEnvio } from "./regras.js";
import type { EnvioRecord, EnviosStore, EstadoDoEnvio, PessoaRef, PreferenciaEnvio, ReciboDeEnvio } from "./tipos.js";

interface Dados {
  envios: Map<string, LinhaDeEnvio>;
  preferencias: Map<string, PreferenciaEnvio>;
  recibos: Map<string, ReciboDeEnvio & { recebidoEm: Date }>;
}

export function criarEnviosMemoria(ctx: ContextoMemoria): EnviosStore {
  // Presos ao balde da Organização: somem quando ela é apagada, como a cascata do banco.
  const porBalde = new WeakMap<TenantBucket, Dados>();
  const novos = (): Dados => ({ envios: new Map(), preferencias: new Map(), recibos: new Map() });
  const ler = (org: string): Dados => porBalde.get(ctx.ler(org) as TenantBucket) ?? novos();
  const escrever = (org: string): Dados => {
    const balde = ctx.escrever(org);
    const dados = porBalde.get(balde) ?? novos();
    porBalde.set(balde, dados);
    return dados;
  };

  const configuracao = (org: string) => regras.configuracaoDaFicha(ctx.organizacao(org)?.parametrosMetodologia);
  /** Preferência de quem não existe mais não vale (cascata do cadastro). */
  const preferencia = ({ id, organizationId }: PessoaRef): PreferenciaEnvio | null =>
    ctx.ler(organizationId).usuarios.has(id) ? (ler(organizationId).preferencias.get(id) ?? null) : null;
  const mudar = (linha: LinhaDeEnvio, mudanca: MudancaDeEnvio) => Object.assign(linha, structuredClone(mudanca));
  const estadoDe = (org: string, linha: Pick<EnvioRecord, "origem" | "destinoTipo" | "destinoId">, pessoa: PessoaRef | null, agora: Date) => {
    const desde = agora.getTime() - regras.HORA_MS;
    const enviosNaUltimaHora = [...ler(org).envios.values()].filter(
      (e) =>
        e.origem === linha.origem &&
        e.destinoTipo === linha.destinoTipo &&
        e.destinoId === linha.destinoId &&
        e.entrega !== null &&
        e.entrega !== "falhou" &&
        e.entrega !== "cancelada" &&
        e.decididoEm.getTime() > desde,
    ).length;
    return structuredClone({
      configuracao: configuracao(org),
      preferencia: pessoa ? preferencia(pessoa) : null,
      enviosNaUltimaHora,
    }) satisfies Omit<EstadoDoEnvio, "registroAnterior">;
  };
  const mudarUm = (org: string, envioId: string, regra: (linha: LinhaDeEnvio) => MudancaDeEnvio | null): LinhaDeEnvio | null => {
    assertUuid(envioId, "envioId");
    const linha = ler(org).envios.get(envioId);
    const mudanca = linha && regra(linha);
    return linha && mudanca ? mudar(linha, mudanca) : null;
  };
  const copia = (linha: LinhaDeEnvio) => structuredClone(regras.semConteudo(linha));

  return {
    async reservarEnvio(org, novo, decidir) {
      regras.validarNovo(novo);
      const { envios } = escrever(org);
      const anterior = [...envios.values()].find((e) => e.efetivo && e.chaveIdempotencia === novo.chaveIdempotencia) ?? null;
      const alvo = { origem: novo.origem, destinoTipo: novo.destino.tipo, destinoId: novo.destino.id };
      const estado = estadoDe(org, alvo, novo.pessoa ?? null, novo.agora);
      const { gravacao, resposta, auditoria } = regras.planejarReserva({ organizationId: org, novo, anterior, estado, decidir });
      if (gravacao?.tipo === "inserir") envios.set(gravacao.linha.id, structuredClone(gravacao.linha));
      if (gravacao?.tipo === "atualizar") mudar(envios.get(gravacao.linha.id)!, gravacao.mudanca);
      if (auditoria) ctx.audit(org, auditoria);
      return structuredClone(resposta);
    },

    async iniciarEntrega(org, envioId, agora) {
      return mudarUm(org, envioId, (linha) => regras.mudancaAoIniciar(linha, agora)) !== null;
    },

    async concluirEntrega(org, envioId, resultado, agora) {
      const linha = mudarUm(org, envioId, (atual) => regras.mudancaAoConcluir(atual, resultado, agora));
      if (!linha) return null;
      ctx.audit(org, regras.auditDaMudanca(linha));
      return copia(linha);
    },

    async encerrarEntregasVencidas(org, agora) {
      const total = { falhou: 0, incerta: 0 };
      for (const linha of ler(org).envios.values()) {
        const mudanca = regras.mudancaDoVencimento(linha, agora);
        if (!mudanca) continue;
        if (mudanca.entrega === "falhou" || mudanca.entrega === "incerta") total[mudanca.entrega] += 1;
        ctx.audit(org, regras.auditDaEntrega(mudar(linha, mudanca)));
      }
      return total;
    },

    async prepararSaida(org, { destino, agora, valeAte }, reavaliar, montar) {
      regras.validarDestino(destino);
      const { modo } = configuracao(org);
      const { envios } = escrever(org);
      const linhas = [...envios.values()].filter(
        (e) =>
          e.efetivo && e.decisao === "adiar" && regras.podeSairNoModo(e.classe, modo) && e.destinoTipo === destino.tipo && e.destinoId === destino.id && e.adiadoAte! <= agora,
      );
      const plano = regras.planejarSaida({
        linhas,
        agora,
        valeAte,
        estadoDe: (linha) => estadoDe(org, linha, regras.pessoaDe(linha), agora),
        reavaliar,
        montar,
      });
      if (plano.conjunto) {
        envios.set(plano.conjunto.id, structuredClone(plano.conjunto));
        ctx.audit(org, regras.auditDaDecisao(plano.conjunto, "enviar"));
      }
      for (const { linha, mudanca } of plano.mudancas) {
        const depois = mudar(linha, mudanca);
        ctx.audit(org, regras.auditDaDecisao(depois, depois.decisao));
      }
      return structuredClone(plano.saida);
    },

    async tirarDaConjunta(org, conjuntaId, filhas, agora) {
      const { envios } = escrever(org);
      const conjunta = envios.get(conjuntaId);
      for (const { id, motivo } of filhas) {
        const linha = envios.get(id);
        if (!conjunta || linha?.agrupadaEm !== conjuntaId) continue;
        ctx.audit(org, regras.auditDaDecisao(mudar(linha, regras.mudancaAoTirar(motivo, agora)), "bloquear"));
        mudar(conjunta, regras.semAsTiradas(conjunta, [id]));
      }
    },

    async expirarAdiadas(org, agora) {
      const vencidas = [...ler(org).envios.values()].filter((e) => regras.adiadaVencida(e, agora));
      for (const linha of vencidas) ctx.audit(org, regras.auditDaDecisao(mudar(linha, regras.mudancaDeExpiracao(agora)), "bloquear"));
      return vencidas.length;
    },

    async trabalhoDeEnvio(org, agora) {
      const linhas = [...ler(org).envios.values()];
      const comTexto = structuredClone(linhas.filter(regras.temConteudo));
      const { modo } = configuracao(org);
      return {
        adiadas: comTexto
          .filter((e) => regras.podeSairNoModo(e.classe, modo) && e.decisao === "adiar" && e.adiadoAte! <= agora && !regras.adiadaVencida(e, agora))
          .sort(regras.porFila)
          .slice(0, regras.LIMITE_LISTA),
        aRepetir: comTexto
          .filter((e) => e.proximaTentativaEm !== null && e.proximaTentativaEm <= agora && e.valeAte > agora)
          .sort(regras.porFila)
          .slice(0, regras.LIMITE_LISTA),
        vencidas: linhas.filter((e) => regras.adiadaVencida(e, agora) || regras.mudancaDoVencimento(e, agora)).length,
      };
    },

    async aplicarPreferencia(org, usuarioId, comando, em) {
      assertUuid(usuarioId, "usuarioId");
      const { envios, preferencias } = escrever(org);
      if (!ctx.ler(org).usuarios.has(usuarioId)) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
      const atual = preferencias.get(usuarioId) ?? regras.preferenciaVazia(usuarioId);
      const nova = regras.aplicarComando(atual, comando, em);
      if (!nova) return { aplicada: false, preferencia: structuredClone(atual) };
      preferencias.set(usuarioId, structuredClone(nova));
      ctx.audit(org, regras.auditDaPreferencia(nova, comando));
      if (comando === "parar") {
        for (const linha of envios.values()) {
          const mudanca = linha.destinoTipo === "pessoa" && linha.destinoId === usuarioId ? regras.mudancaAoParar(linha, em) : null;
          if (mudanca) ctx.audit(org, regras.auditDaMudanca(mudar(linha, mudanca)));
        }
      }
      return { aplicada: true, preferencia: structuredClone(nova) };
    },

    async lerPreferencia(org, usuarioId) {
      assertUuid(usuarioId, "usuarioId");
      return structuredClone(preferencia({ id: usuarioId, organizationId: org }));
    },

    async registrarMensagemDaPessoa(org, usuarioId, em) {
      assertUuid(usuarioId, "usuarioId");
      const { preferencias } = escrever(org);
      if (!ctx.ler(org).usuarios.has(usuarioId)) throw new GovernanceError("NAO_ENCONTRADO", "Usuário não encontrado nesta Organização.");
      const atual = preferencias.get(usuarioId) ?? regras.preferenciaVazia(usuarioId);
      if (atual.ultimaMensagemEm && atual.ultimaMensagemEm >= em) return;
      preferencias.set(usuarioId, { ...atual, ultimaMensagemEm: new Date(em) });
    },

    async obterEnvio(org, envioId) {
      assertUuid(envioId, "envioId");
      const linha = ler(org).envios.get(envioId);
      return linha ? copia(linha) : null;
    },

    async listarEnvios(org, filtro = {}) {
      const { entregas, motivos, classes, pessoaId, desde } = filtro;
      return [...ler(org).envios.values()]
        .filter(
          (e) =>
            (!entregas || (e.entrega !== null && entregas.includes(e.entrega))) &&
            (!motivos || (e.motivo !== null && motivos.includes(e.motivo))) &&
            (!classes || classes.includes(e.classe)) &&
            (!pessoaId || e.pessoaId === pessoaId) &&
            (!desde || e.criadoEm >= desde),
        )
        .sort((a, b) => b.criadoEm.getTime() - a.criadoEm.getTime() || (a.id < b.id ? 1 : -1))
        .slice(0, regras.limiteDaLista(filtro.limite))
        .map(copia);
    },

    async resumoDeVolume(org, agora, fuso) {
      const linhas = [...ler(org).envios.values()].map(copia).filter((e) => regras.contaNoVolume(e, agora));
      const daOrganizacao = [...ler(org).preferencias.keys()].map((id) => ({ id, organizationId: org }));
      const pessoas = new Map([...daOrganizacao, ...linhas.flatMap(regras.recebedoresDe)].map((p) => [regras.chaveDaPessoa(p), p]));
      const preferencias = [...pessoas.values()].flatMap((pessoa) => {
        const lida = preferencia(pessoa);
        return lida ? [{ pessoa, preferencia: structuredClone(lida) }] : [];
      });
      return regras.resumirVolume(linhas, preferencias, agora, fuso);
    },

    async lerConfiguracaoEnvio(org) {
      ctx.ler(org);
      return configuracao(org);
    },

    async definirConfiguracaoEnvio(org, patch, operadorId) {
      ctx.escrever(org);
      const anterior = configuracao(org);
      const nova = regras.novaConfiguracao(anterior, patch);
      const auditoria = regras.auditDaConfiguracao(org, operadorId, anterior, nova);
      ctx.audit(org, auditoria);
      ctx.gravarChaveDaFicha(org, "envio", nova);
      return nova;
    },

    async registrarRecibo(recibo) {
      const { sessao, providerMessageId } = regras.validarRecibo(recibo);
      const achadas = ctx
        .organizacoes()
        .flatMap((o) => [...ler(o.id).envios.values()])
        .filter((e) => e.sessao === sessao && e.providerMessageId === providerMessageId);
      const linha = achadas[0];
      if (!linha || achadas.length > 1) return null;
      return copia(mudar(linha, regras.mudancaDoRecibo(linha, recibo) ?? {}));
    },

    async guardarRecibo(org, recibo, agora) {
      const { sessao, providerMessageId, estado, em } = regras.validarRecibo(recibo);
      const { recibos } = escrever(org);
      const chave = JSON.stringify([sessao, providerMessageId, estado]);
      const atual = recibos.get(chave);
      if (!atual) recibos.set(chave, structuredClone({ sessao, providerMessageId, estado, em, recebidoEm: agora }));
      else if (em < atual.em) atual.em = new Date(em);
    },

    async lerRecibosGuardados(org, { sessao, providerMessageId }, agora) {
      return [...ler(org).recibos.values()]
        .filter((r) => r.sessao === sessao && r.providerMessageId === providerMessageId.trim() && r.recebidoEm > regras.reciboValeDesde(agora))
        .sort(regras.porOcorrencia)
        .map(({ recebidoEm: _, ...recibo }) => structuredClone(recibo));
    },
  };
}
