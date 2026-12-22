/**
 * Dados falsos das telas da SAA-257, no formato de `packages/shared-types/src/operacao.ts`.
 * Nomes inventados e telefones fictícios (55000...). `src/__tests__/operacao-api.test.ts` confere os contratos.
 */
export const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function dados(agora = new Date()) {
  const em = (minutos) => new Date(agora.getTime() + minutos * 60_000).toISOString();
  const pessoa = (n, nome) => ({ id: uuid(n), nome, telefoneMascarado: `***${String(n).padStart(4, "0")}` });
  const dono = pessoa(101, "Pessoa Exemplo Um");
  const segunda = pessoa(102, "Pessoa Exemplo Dois");
  const vendedor = pessoa(103, "Pessoa Exemplo Três com Sobrenome Bem Comprido");
  const equipe = pessoa(104, "Pessoa Exemplo Quatro");

  const pedido = (n, extra = {}) => ({
    id: uuid(n),
    acao: "Enviar proposta comercial",
    valorCentavos: 1_250_000,
    valorSituacao: "legivel",
    destino: "Fazenda Exemplo",
    situacao: "aguardando",
    fase: "cliente",
    liberacoes: 0,
    liberacoesExigidas: 1,
    responsaveis: [dono],
    solicitante: vendedor,
    autoliberacao: false,
    b2b: false,
    criadoEm: em(-90),
    expiraEm: em(630),
    ...extra,
  });
  const pedidos = [
    pedido(1),
    pedido(2, {
      acao: "Pagar fornecedor de insumos",
      valorCentavos: 8_400_000,
      destino: "Fornecedor Exemplo de Nome Comprido Ltda",
      situacao: "parcial",
      liberacoes: 1,
      liberacoesExigidas: 2,
      responsaveis: [dono, segunda],
      criadoEm: em(-675),
      expiraEm: em(45),
    }),
    pedido(3, { acao: "Fechar pedido de núcleo entre fazenda e fábrica", valorCentavos: 3_100_000, b2b: true, liberacoesExigidas: 2, responsaveis: [dono, segunda] }),
    pedido(4, { acao: "Cancelar nota fiscal", valorCentavos: null, valorSituacao: "ilegivel", situacao: "sem_responsavel", responsaveis: [] }),
    pedido(5, { acao: "Enviar proposta comercial", fase: "auditor", responsaveis: [equipe], solicitante: null }),
    pedido(6, { acao: "Lançar compra no sistema", situacao: "incerto", liberacoes: 1, criadoEm: em(-900), expiraEm: em(-180) }),
    pedido(7, { acao: "Trocar receita do cocho", valorCentavos: null, valorSituacao: "nao_se_aplica", situacao: "executado", liberacoes: 1, solicitante: dono, autoliberacao: true, criadoEm: em(-1500), expiraEm: em(-780) }),
    pedido(8, { situacao: "vencido", criadoEm: em(-1400), expiraEm: em(-680) }),
    pedido(9, { situacao: "negado", criadoEm: em(-3000), expiraEm: em(-2280) }),
    pedido(10, { acao: "Emitir cobrança", situacao: "falhou", liberacoes: 1, criadoEm: em(-4000), expiraEm: em(-3280) }),
    pedido(11, { situacao: "substituido", criadoEm: em(-5000), expiraEm: em(-4280) }),
  ];
  const contagens = {};
  for (const { situacao } of pedidos) contagens[situacao] = (contagens[situacao] ?? 0) + 1;
  const lista = (ligada) => ({ ligada, pedidos, contagens });

  const RESULTADOS = {
    executado: "Receita trocada às 06:40.",
    falhou: "O sistema de destino recusou: cliente bloqueado.",
    incerto: "O sistema de destino não respondeu a tempo.",
  };
  const detalhe = (n, ligada) => {
    const resumo = pedidos.find((item) => item.id === uuid(n));
    const aberto = ["aguardando", "parcial", "sem_responsavel"].includes(resumo.situacao);
    const nao = (motivo) => ({ pode: false, motivo });
    return {
      ...resumo,
      porQueTravou: "Proposta acima do limite pede uma pessoa antes de sair.",
      campos: [
        { rotulo: "Produto", valor: "Núcleo Exemplo 40 kg, 250 sacos" },
        { rotulo: "Condição", valor: "30 e 60 dias" },
      ],
      resultado: RESULTADOS[resumo.situacao] ?? null,
      linhaDoTempo: [
        { em: resumo.criadoEm, texto: "Pedido criado", quem: resumo.solicitante?.nome ?? null },
        ...(resumo.liberacoes > 0 ? [{ em: em(-30), texto: "Aprovou", quem: dono.nome }] : []),
      ],
      acoes: {
        decidir: aberto && !ligada && !resumo.b2b ? { pode: true, motivo: null } : nao("Quem decide é o responsável, pelo WhatsApp."),
        reenviar: aberto && ligada ? { pode: true, motivo: null } : nao("A liberação pelo WhatsApp está desligada."),
      },
    };
  };

  const responsavel = (papel, quem, verificado = true) => ({ papel, pessoa: quem, organizationId: ORG, verificado });
  const configuracaoLiberacao = (ligada, impedimentos = []) => ({
    ligada,
    responsaveis: [
      responsavel("dono", dono),
      ...(impedimentos.length > 0 ? [] : [responsavel("segunda_pessoa", segunda)]),
      responsavel("equipe_maxima", equipe, impedimentos.length === 0),
    ],
    candidatos: [
      { pessoa: dono, organizationId: ORG, interna: false, nivel: 4, verificado: true },
      { pessoa: segunda, organizationId: ORG, interna: false, nivel: 4, verificado: true },
      { pessoa: vendedor, organizationId: ORG, interna: false, nivel: 3, verificado: false },
      { pessoa: equipe, organizationId: uuid(900), interna: true, nivel: 4, verificado: true },
    ],
    limiteCentavos: 5_000_000,
    prazos: { lembreteMin: 60, subidaMin: 180, expiracaoMin: 720 },
    impedimentos,
    abertos: 5,
  });
  const configuracaoEnvio = (modo) => ({ modo, horario: { abre: 420, fecha: 1140, fuso: "America/Cuiaba" }, rotinasModo: "simulacao" });

  const mudanca = (n, extra = {}) => ({
    id: uuid(n),
    tipo: "telefone",
    situacao: "aguardando_confirmacao",
    resumo: "Trocar o WhatsApp de ***0101 para ***0199",
    pessoa: dono,
    propostaPor: "Operador Exemplo Um",
    possoConfirmar: true,
    confirmadaPor: null,
    criadaEm: em(-20),
    codigoExpiraEm: null,
    valeEm: null,
    ...extra,
  });
  const confirmada = mudanca(201, { situacao: "aguardando_posse", possoConfirmar: false, confirmadaPor: "Operador Exemplo Dois", codigoExpiraEm: em(1440) });
  const mudancas = [
    mudanca(201),
    mudanca(202, { tipo: "nivel4", resumo: "Dar Nível 4 pelo Papel Diretoria", pessoa: segunda, possoConfirmar: false }),
    mudanca(203, { situacao: "aguardando_posse", pessoa: vendedor, possoConfirmar: false, confirmadaPor: "Operador Exemplo Dois", codigoExpiraEm: em(1440) }),
    mudanca(204, { tipo: "nivel4", situacao: "em_espera", resumo: "Dar Nível 4 na Carteira", pessoa: equipe, possoConfirmar: false, confirmadaPor: "Operador Exemplo Dois", valeEm: em(900) }),
    mudanca(205, { tipo: "configuracao", resumo: "Limite de R$ 50.000,00 para R$ 80.000,00", pessoa: null }),
  ];

  const envio = (n, extra) => ({
    id: uuid(n), tipo: "Cobrança de ação", destinatario: dono.nome, situacao: "incerto", motivo: "O canal não respondeu",
    confirmacao: null, respostas: null, em: em(-n), adiadoAte: null, pessoaId: dono.id, ...extra,
  });
  const envios = [envio(301), envio(302, { tipo: "Rotina", destinatario: "Grupo Exemplo da Pecuária", motivo: null, pessoaId: null })];
  const recentes = [
    envio(303, { situacao: "respondido", motivo: null, confirmacao: "sem confirmação de leitura", respostas: { respondidas: 1, total: 3 } }),
    envio(304, { situacao: "lido", motivo: null, respostas: { respondidas: 0, total: 1 } }),
    envio(305, { situacao: "enviado", motivo: null, confirmacao: "sem confirmação" }),
  ];
  const excecao = (n, motivo, extra = {}) => ({
    id: `excecao-${n}`, acao: "Conferir o estoque de núcleo", responsavel: vendedor.nome, motivo, subiuPara: null, em: em(-n), usuarioId: vendedor.id, ...extra,
  });
  const excecoes = [
    excecao(1, "sem_cadastro", { responsavel: "Nome escrito no plano", usuarioId: null }),
    excecao(2, "pediu_parar", { subiuPara: dono.nome }),
    excecao(3, "sem_superior"),
  ];
  const volume = (alerta) => ({
    parados: alerta ? [{ pessoa: vendedor, em: em(-3000) }] : [],
    silenciosas: alerta ? [{ pessoa: segunda, quantidade: 7 }] : [],
    porPessoa: [{ pessoa: segunda, quantidade: 7 }, { pessoa: dono, quantidade: 4 }, { pessoa: vendedor, quantidade: 2 }],
    recebedores: 12,
    emAlerta: alerta ? 2 : 0,
    alerta,
  });
  const destinatarios = (comAviso) => ({ total: 4, parados: comAviso ? [vendedor] : [], pausados: comAviso ? [segunda] : [] });

  const papel = (n, nome, nivelPermissao) => ({ id: uuid(n), organizationId: ORG, nome, nivelPermissao, unidadeIds: [], centroCustoIds: [] });
  const papeis = [papel(401, "Diretoria", 4), papel(402, "Gerente", 3), papel(403, "Campo", 1)];
  const usuario = (quem, telefoneWhatsapp, papeisDele) => ({
    id: quem.id, organizationId: ORG, nome: quem.nome, telefoneWhatsapp, email: null, ativo: true, authUserId: null, criadoEm: em(-100_000),
    papeis: papeisDele, maxNivelPermissao: papeisDele[0]?.nivelPermissao ?? null,
  });
  const usuarios = [
    usuario(dono, "5500000000101", [papeis[0]]),
    usuario(segunda, "5500000000102", [papeis[1]]),
    usuario(vendedor, "", [papeis[2]]),
  ];
  const agente = { id: "fazenda-pdca-resultado", nome: "PDCA e Resultado", tier: 2, front: "cliente", status: "ativo", descricao: "Exemplo" };
  const rotina = {
    id: uuid(501), organizationId: ORG, agentId: agente.id, sopId: null, cronExpr: "0 8 * * 1-5", timezone: "America/Sao_Paulo",
    payload: { rotina: "cobranca_plano_acao" }, ativo: true, modoEnvio: "real", ultimaExecucaoEm: null, versao: "v1",
  };
  const organizacao = {
    id: ORG, slug: "fazenda-exemplo", nome: "Fazenda Exemplo", tipo: "cliente", ativa: true, criadoEm: em(-100_000), parametrosMetodologia: { margemMinimaPct: 18 },
  };
  const ocorrencia = (situacao, motivo) => ({
    em: em(-60), origem: "automatica", situacao, motivo, contagens: { enviadas: 4, falhas: 1, incertas: 1, adiadas: 0, excecoes: 0 },
  });
  const concessao = {
    id: uuid(601), organizationId: ORG, agentId: "fazenda-gerente", toolKey: "erp", nome: "ERP da Fazenda", tipo: "rest_api", modo: "leitura",
    capabilities: [], minNivelPermissao: 2, ativo: true, config: {}, temSegredo: true, criadoEm: em(-5000),
  };
  const avisoDaConcessao = { concessaoId: concessao.id, recusadas: 3, parcial: false, motivos: ["parâmetro fora da configuração"], configInvalida: null };

  return {
    ocorrencia, concessao, avisoDaConcessao,
    lista, detalhe, configuracaoLiberacao, configuracaoEnvio, mudancas,
    confirmacao: { mudanca: confirmada, codigoDePosse: "EXEMPLO-000", pedidosCaidos: 1 },
    envios, recentes, excecoes, volume, destinatarios, usuarios, papeis, agente, rotina, organizacao,
  };
}
