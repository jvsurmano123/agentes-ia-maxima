# Catálogo Hierárquico de Agentes, Diretores e POPs (Mastra Skills)

> Gerado a partir de `apps/mastra-server/src/hierarchy/catalog.ts` (ADR-0010, ADR-0011 e ADR-0012) com `pnpm docs:catalogo` — não edite à mão. A hierarquia **espelha o organograma real**: Nível 0 (estrutural) → Nível 1 (**12 Diretores de área**, que coordenam e delegam) → Nível 2 (**44 especialistas**, um POP cada). Total: **59 agentes canônicos**. Todo acesso passa pelo Ponto Único de Contato (o Max) no WhatsApp.

## Equipes por tipo de Organização (ADR-0012)

| Equipe | Quem recebe | Agentes | Diretorias |
|---|---|---|---|
| **Máxima** | a Organização interna | 38 | Máxima — Diretoria de Operações; Máxima — Diretoria de Expansão |
| **Fazenda** (base do Modelo Fazenda) | cada Organização cliente | 23 | Fazenda; Ponte B2B |

O Max e o Auditor estão nas duas equipes; o Arquiteto, só na Máxima. Na fazenda, o Max se apresenta como "Max, da Máxima" e só oferece as áreas da fazenda. Toda fazenda herda o **Modelo Fazenda**, mantido pela Máxima, e pode ter Ajustes próprios e Agentes Exclusivos. As seções abaixo listam o manifesto completo, Diretoria por Diretoria.

## O que todo agente recebe (metodologia em camadas)

1. **Núcleo Máxima** (igual para todos): PDCA na veia, foco na última linha, número tem origem, plano de ação com quem/o quê/quando/prioridade, organograma, balde que não transborda e governança.
2. **Identidade**: posição no organograma, missão, o que resolve, o que NÃO faz, Indicadores Sagrados, quem atende e para quem escala.
3. **Treinamento da Organização** (Agent Studio): voz da frente, regras do balde, exemplos padrão-ouro e parâmetros.
4. **Quem está falando**: papel, Nível de Permissão, cargo no organograma da Ficha, perfil comportamental e formato preferido.
5. **Contexto da Organização (Ficha)**: metas e tolerâncias, organograma, estilo de comunicação e fontes do ocorrido.

Todo especialista recebe ainda as ferramentas da metodologia — `consultar_ficha_organizacao`, `registrar_na_ficha`, `registrar_plano_acao`, `consultar_planos_acao`, `atualizar_acao_plano` — e a Ferramenta Determinística `avaliarDesvioMeta`. A **Cobrança Ativa** dos planos é uma rotina agendada determinística (`payload.rotina = "cobranca_plano_acao"`).

---

## Nível 0 — Estrutural (3 agentes)

| Agente | Nome | Escopo |
|---|---|---|
| `orquestrador` | Max — Orquestrador (Ponto Único de Contato) | Max, o Ponto Único de Contato no WhatsApp: identifica quem fala, desambigua a Organização na Carteira e leva cada demanda para a área certa do organograma. |
| `auditor-cross-model` | Auditor Cross-Model (Camada 3) | Auditoria independente em outra família de modelo, SEM histórico do executor: confere números, dados brutos e aderência ao POP. |
| `arquiteto-agentes` | Arquiteto de Agentes e Metodologias | Entrevista demandas, gera AgentDefinition + SKILL.md em sandbox, sinaliza Ferramentas Determinísticas faltantes e exige Aprovação Humana Nível 4. |

---

## Máxima — Diretoria de Operações

### `dir-financeiro-controladoria` — Financeiro & Administrativo (Máxima)

Área Financeira e Administrativa da Máxima (Diretoria de Operações): caixa × meta, contas a pagar, boletos e cobrança, fiscal, controladoria gerencial e contratos. Área: **Financeiro & Administrativo**. POPs em `sops/interna/financeiro/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-caixa-orcamento` — Tesouraria — Caixa × Meta (Máxima)<br>Posição de caixa contra a meta, fluxo de caixa projetado e alerta de caixa da Máxima. | `posicao-caixa-meta` | 2 | `compararPrevistoOcorrido`, `avaliarDesvioMeta` | `erp_caixa_leitura`, `erp_orcamento_leitura`, `open_finance_saldos` | — |
| `max-contas-conciliacao` — Contas a Pagar & Conciliação (Máxima)<br>Agenda de contas a pagar, fluxo de assinaturas do pagamento e conciliação bancária com classificação matricial. | `contas-pagar-conciliacao` | 3 | `ratearPlanoMatricial`, `avaliarDesvioMeta` | `erp_contas_pagar_receber`, `open_finance_extratos`, `open_finance_iniciacao_pagamento` | Aprovação Humana: `pagamento_bancario`; Auditoria Cross-Model |
| `max-faturamento-boletos` — Boletos, Recebíveis & Cobrança (Máxima)<br>Régua do boleto após o carregamento (emissão, envio, vencimento, prorrogação), contas a receber e inadimplência. | `regua-boletos-cobranca` | 3 | `avaliarDesvioMeta` | `erp_faturamento_nf`, `erp_boletos_emissao`, `erp_contas_receber` | Aprovação Humana: `emissao_boleto`, `prorrogacao_boleto`; Auditoria Cross-Model |
| `max-fiscal-tributario` — Fiscal & Tributário (Máxima)<br>Calendário de impostos (vencimentos do dia 25), apuração, notas de entrada e pendências fiscais. | `calendario-fiscal-impostos` | 3 | `avaliarDesvioMeta` | `erp_fiscal_apuracao`, `erp_faturamento_nf` | — |
| `max-controladoria-gerencial` — Controladoria Gerencial (Máxima)<br>DRE gerencial, orçamento × realizado por centro de custo, rateio matricial e fechamento mensal da Máxima. | `fechamento-gerencial-maxima` | 2 | `calcularDreGerencial`, `compararPrevistoOcorrido`, `ratearPlanoMatricial`, `avaliarDesvioMeta` | `erp_dre_gerencial`, `erp_orcamento_leitura` | — |
| `max-administrativo-contratos` — Administrativo & Contratos (Máxima)<br>Contratos, documentos, seguros, frota e vencimentos administrativos da Máxima. | `gestao-contratos-vencimentos` | 2 | `avaliarDesvioMeta` | `gestao_contratos_documentos` | — |

### `dir-operacoes-industria` — Indústria (Máxima)

Indústria Máxima (Diretoria de Operações): PCP e toneladas em aberto, compra de matéria-prima, estoque e custo industrial, expedição e NF. Área: **Indústria**. POPs em `sops/interna/industria/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-industria-pcp` — PCP & Carteira de Pedidos (Máxima)<br>Toneladas em aberto, programação da produção, status do pedido do cliente, pedido-mãe e entregas parciais. | `carteira-pcp-toneladas` | 1 | `compararPrevistoOcorrido`, `avaliarDesvioMeta` | `erp_carteira_pedidos`, `erp_pcp_producao`, `erp_expedicao_carregamento` | — |
| `max-compras-materia-prima` — Compras de Matéria-Prima (Máxima)<br>Compra preditiva de MP (estoque, consumo, dólar), cotação e cobrança de fornecedor, pedido-mãe. Fechamento só com aprovação humana. | `compra-preditiva-materia-prima` | 2 | `calcularImpactoCambialCompra`, `calcularEstoqueSeguranca`, `avaliarDesvioMeta` | `erp_estoque_mp`, `erp_compras_pedidos`, `cambio_ptax_mercado` | Aprovação Humana: `fechamento_compra` |
| `max-custos-estoque-fabrica` — Estoque & Custo Industrial (Máxima)<br>Estoque de MP e produto acabado, estoque de segurança, custo industrial por tonelada e inventário da fábrica. | `custo-industrial-estoque` | 2 | `calcularEstoqueSeguranca`, `compararPrevistoOcorrido`, `avaliarDesvioMeta` | `erp_estoque_mp`, `erp_bateladas_formulacao`, `erp_custos_industria` | — |
| `max-expedicao-logistica` — Expedição, Frete & NF de Saída (Máxima)<br>Carregamento, frete, rota de entrega, emissão da NF de saída (com aprovação humana) e aviso ao cliente para provisionar. | `expedicao-nf-entrega` | 1 | `validarDesvioBalanca`, `avaliarDesvioMeta` | `erp_expedicao_carregamento`, `erp_faturamento_nf`, `tabela_fretes` | Aprovação Humana: `emissao_fiscal` |

### `dir-pessoas-rh` — RH — Pessoas (Máxima)

Recursos Humanos da Máxima (Diretoria de Operações): departamento pessoal, recrutamento, treinamento e desenvolvimento. Área: **RH**. POPs em `sops/interna/pessoas/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-rh-departamento-pessoal` — Departamento Pessoal (Máxima)<br>Admissão, desligamento, férias, ponto, folha e encargos dos colaboradores da Máxima. | `rotina-departamento-pessoal` | 3 | `avaliarDesvioMeta` | `rh_folha_ponto` | — |
| `max-rh-desenvolvimento` — Recrutamento & Desenvolvimento (Máxima)<br>Vagas e recrutamento, integração, treinamento, avaliação de desempenho e rotatividade dos colaboradores. | `recrutamento-desenvolvimento` | 2 | `avaliarDesvioMeta` | `rh_cadastro_colaboradores` | — |

### `dir-produto-nutricao` — Produto & Nutrição (Máxima)

Desenvolvimento de Produto e Nutrição da Máxima (Diretoria de Operações): formulação, custo de dieta e suporte técnico do portfólio MAX. Área: **Desenvolvimento de Produto / Nutrição**. POPs em `sops/interna/produto/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-nutricao-formulacao` — Formulação & Custo de Dieta (Máxima)<br>Formulação de núcleos e dietas, custo R$/kg MS, substituição de ingrediente por falta ou preço e checagem de consumo. | `formulacao-custo-dieta` | 2 | `calcularCustoDieta`, `avaliarCurvaConsumo`, `avaliarDesvioMeta` | `erp_bateladas_formulacao`, `erp_estoque_mp`, `tabela_precos_insumos` | — |
| `max-suporte-tecnico-produto` — Suporte Técnico de Produto (Máxima)<br>Indicação do produto MAX certo por fase, categoria e época, consumo esperado, ficha técnica e reclamação técnica. | `indicacao-tecnica-produto` | 1 | `calcularCustoDieta`, `avaliarDesvioMeta` | `catalogo_produtos_maxima` | — |

---

## Máxima — Diretoria de Expansão

### `dir-comercial-crescimento` — Comercial (Máxima)

Comercial da Máxima (Diretoria de Expansão: gerentes regionais, CLC e agente comercial local): prospecção, proposta com trava de margem e recompra da carteira. Área: **Comercial (gerentes regionais, CLC e agente comercial local)**. POPs em `sops/interna/comercial/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-sdr-expansao` — Prospecção Inteligente (Máxima)<br>Prospecção com inteligência: quem é o produtor, tamanho, licença de confinamento, potencial e cadência de contato. | `prospeccao-inteligente` | 1 | `avaliarDesvioMeta` | `crm_leads_pipeline`, `inteligencia_territorial_fazendas` | — |
| `max-proposta-margem` — Proposta & Margem (Máxima)<br>Proposta comercial com trava de margem mínima (custo, frete, prazo). Abaixo da margem, só com aprovação humana. | `validacao-proposta-margem` | 2 | `calcularMargemProposta`, `avaliarDesvioMeta` | `erp_custos_industria`, `crm_propostas_comerciais`, `tabela_fretes` | Aprovação Humana: `envio_proposta_abaixo_margem`; Auditoria Cross-Model |
| `max-carteira-recompra` — Carteira & Recompra (Máxima)<br>Recompra preditiva pelo consumo de cada cliente, clientes sem comprar, meta comercial por região e status para o vendedor. | `recompra-preditiva-carteira` | 1 | `calcularEstoqueSeguranca`, `avaliarDesvioMeta` | `erp_carteira_pedidos`, `crm_clientes_carteira` | — |

### `dir-consultoria` — Consultoria & CLC (Máxima)

Consultoria da Máxima (Diretoria de Expansão: consultores e CLC): PDCA mensal da carteira, orçamento da fazenda, diagnóstico e onboarding, visitas e comunicação de resultado. Área: **Consultoria (consultores e CLC)**. POPs em `sops/interna/consultoria/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-pdca-carteira` — PDCA Mensal da Carteira (Máxima)<br>Fechamento mensal previsto × ocorrido de cada fazenda da carteira, ranking de desvios e acompanhamento dos planos de ação. | `pdca-mensal-carteira` | 2 | `avaliarDesvioMeta`, `compararPrevistoOcorrido`, `calcularGMD`, `calcularCustoArroba`, `calcularDreGerencial` | `central_maxima_planejamento`, `maxsync_indicadores_fazenda` | — |
| `max-orcamento-fazenda` — Orçamento & Planejamento da Fazenda (Máxima)<br>Monta e revisa o orçamento da fazenda: premissas, curvas de ganho, evolução de rebanho, análise de compra, DRE e fluxo de caixa projetados. | `orcamento-planejamento-fazenda` | 2 | `projetarCurvaPeso`, `calcularResultadoPorCabeca`, `calcularDreGerencial`, `simularCenarioPecuario`, `calcularCustoDieta`, `calcularIndicadoresRebanho`, `avaliarDesvioMeta` | `central_maxima_planejamento`, `maxsync_indicadores_fazenda`, `erp_fazenda_financeiro_leitura` | Auditoria Cross-Model |
| `max-diagnostico-onboarding` — Diagnóstico & Onboarding de Cliente (Máxima)<br>Diagnóstico de cliente novo (extrato de 12 meses, o que diz × o que produz) e onboarding em 20–30 dias com a Ficha da fazenda. | `diagnostico-onboarding-cliente` | 2 | `calcularDreGerencial`, `calcularIndicadoresRebanho`, `avaliarDesvioMeta` | `ingestao_extrato_ofx_pdf`, `ingestao_kml_documentos`, `maxsync_indicadores_fazenda` | — |
| `max-pre-visita-rota` — Agenda, Rota & Pauta de Visita (Máxima)<br>Agenda e rota do consultor, pauta pré-visita com os desvios que doem no bolso e as ações vencidas da fazenda. | `pauta-pre-visita` | 1 | `avaliarDesvioMeta` | `central_maxima_visitas`, `agenda_rotas_consultoria`, `maxsync_indicadores_fazenda` | — |
| `max-relatorio-visita` — Relatório de Visita & Atas (Máxima)<br>Transforma áudio de visita ou reunião transcrita em relatório no padrão Máxima e em plano de ação com dono e prazo. | `relatorio-visita-plano-acao` | 1 | `avaliarDesvioMeta` | `central_maxima_relatorios`, `maxsync_indicadores_fazenda` | — |
| `max-comunicacao-resultado` — Comunicação de Resultado & PNL (Máxima)<br>Prepara a conversa de resultado com o dono (perfil comportamental, escada de valor, objeções) e a mensagem certa para cada nível. | `comunicacao-resultado-dono` | 1 | `avaliarDesvioMeta` | `central_maxima_relatorios` | — |

### `dir-marketing` — Marketing (Máxima)

Marketing da Máxima (Diretoria de Expansão): conteúdo, campanhas e inteligência de mercado pecuário. Área: **Marketing**. POPs em `sops/interna/marketing/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-marketing-conteudo` — Conteúdo & Campanhas (Máxima)<br>Calendário editorial, conteúdo técnico, cases de resultado (com autorização do cliente) e campanhas. Publicação só com aprovação humana. | `conteudo-campanhas-marketing` | 1 | `avaliarDesvioMeta` | `calendario_editorial_campanhas`, `canais_publicacao_marketing` | Aprovação Humana: `publicacao_marketing` |
| `max-inteligencia-mercado` — Inteligência de Mercado (Máxima)<br>Leitura do mercado do boi, da reposição, dos insumos e do câmbio, com fonte e data, para comercial, consultoria e conteúdo. | `leitura-mercado-pecuario` | 0 | `calcularResultadoPorCabeca`, `avaliarDesvioMeta` | `mercado_arroba_insumos`, `cambio_ptax_mercado` | — |

### `dir-experiencia-cliente` — Inovação & Experiência do Cliente (Máxima)

Inovação e Experiência do Cliente da Máxima (Diretoria de Expansão, Key User): saúde da carteira, adoção da IA e integrações de dados dos clientes. Área: **Inovação & Experiência do Cliente (Key User)**. POPs em `sops/interna/experiencia/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `max-sucesso-cliente` — Sucesso do Cliente (Máxima)<br>Saúde da carteira: engajamento, uso da IA, satisfação, risco de perda e treinamento dos usuários do cliente. | `saude-carteira-clientes` | 1 | `avaliarDesvioMeta` | `crm_clientes_carteira`, `central_maxima_visitas` | — |
| `max-integracoes-dados` — Integrações & Fontes de Dados (Máxima)<br>Mapa das fontes de dados de cada cliente, acessos que faltam, qualidade do dado e pedido de nova integração ou novo agente. | `mapa-fontes-dados-cliente` | 2 | `avaliarDesvioMeta` | — | — |

---

## Fazenda

### `dir-resultado-fazenda` — Gestão & Resultado da Fazenda

Gestão e resultado da fazenda (dono e gerente): PDCA mensal, compra e venda de gado, questionamento de decisões, comunicação com a equipe e organograma. Área: **Gestão & Resultado (dono e gerente)**. POPs em `sops/fazenda/resultado/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `fazenda-pdca-resultado` — PDCA & Resultado da Fazenda<br>Resultado do mês previsto × ocorrido (DRE, EBITDA, lucro/ha, custo da @), investigação de causa e plano de ação. | `fechamento-mensal-pdca` | 2 | `avaliarDesvioMeta`, `compararPrevistoOcorrido`, `calcularDreGerencial`, `calcularCustoArroba`, `calcularGMD`, `calcularGanhoCarcaca` | `maxsync_indicadores_fazenda`, `erp_fazenda_financeiro_leitura`, `central_maxima_planejamento` | Auditoria Cross-Model |
| `fazenda-compra-venda-gado` — Compra & Venda de Gado<br>Análise de compra de reposição (ágio, custo final, saldo por cabeça, preço de equilíbrio) e do momento de venda. | `analise-compra-venda-gado` | 2 | `calcularResultadoPorCabeca`, `simularCenarioPecuario`, `calcularGanhoCarcaca`, `avaliarDesvioMeta` | `mercado_arroba_insumos`, `maxsync_indicadores_fazenda` | — |
| `fazenda-questionador` — Questionador da Fazenda<br>Questiona decisões, relatórios e dietas no contexto real (mercado, logística, caixa, risco) com número de ferramenta. Anti-bajulação. | `questionador-decisoes` | 1 | `simularCenarioPecuario`, `calcularCustoArroba`, `calcularResultadoPorCabeca`, `calcularCustoDieta`, `avaliarDesvioMeta` | `maxsync_indicadores_fazenda`, `erp_fazenda_financeiro_leitura`, `mercado_arroba_insumos` | Auditoria Cross-Model |
| `fazenda-comunicacao-equipe` — Comunicação com a Equipe da Fazenda<br>Mensagens para cada nível da equipe (dono, gerente, vaqueiro), ranking e reconhecimento, cobrança humanizada conforme o perfil. | `comunicacao-equipe-campo` | 1 | `avaliarDesvioMeta` | — | — |
| `fazenda-pessoas-organograma` — Pessoas & Organograma da Fazenda<br>Mapa do organograma da fazenda (quem é quem, a quem responde, quem cobrar), mão de obra, folha e rotatividade. | `organograma-mao-de-obra` | 2 | `avaliarDesvioMeta` | `erp_fazenda_folha` | — |

### `dir-negocios-pecuaria` — Pecuária da Fazenda

Produção animal da fazenda: recria e suplementação a pasto, confinamento, pastagem, sanidade e mortalidade, evolução de rebanho e rotina de campo. Área: **Pecuária (produção animal)**. POPs em `sops/fazenda/pecuaria/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `fazenda-recria-suplementacao` — Recria, Engorda a Pasto & Suplementação<br>Ganho a pasto contra a curva sazonal da fazenda (GMD/GDC), suplementação e sal (consumo g/cab/dia), abastecimento de cocho. | `desempenho-recria-pasto` | 1 | `calcularGMD`, `calcularGanhoCarcaca`, `projetarCurvaPeso`, `calcularEstoqueSeguranca`, `avaliarDesvioMeta` | `maxsync_pastagens_lotes`, `maxsync_rotas_sal_gps`, `estoque_insumos_leitura` | — |
| `fazenda-confinamento` — Confinamento<br>Auditoria diária do confinamento: curva de consumo (CMS), leitura de cocho, desvio de balança do trato, GMD e custo da @ produzida. | `auditoria-diaria-confinamento` | 1 | `avaliarCurvaConsumo`, `validarDesvioBalanca`, `calcularGMD`, `calcularCustoArroba`, `calcularCustoDieta`, `calcularGanhoCarcaca`, `avaliarDesvioMeta` | `maxsync_confinamento_tratos`, `balanca_trato_leitura` | Auditoria Cross-Model |
| `fazenda-pastagem-solo` — Pastagem & Solo<br>Farol de pastagem (altura de entrada e saída), lotação, pasto rapado, rotação, adubação e reforma. | `farol-pastagem-lotacao` | 1 | `classificarFarolPasto`, `avaliarDesvioMeta` | `maxsync_pastagens_lotes`, `mapas_kml_areas` | — |
| `fazenda-sanidade-rebanho` — Sanidade & Mortalidade<br>Plano sanitário por carimbo (faixa de peso), vacinação e vermifugação, mortalidade contra a meta e investigação de causa de morte. | `sanidade-mortalidade` | 1 | `calcularIndicadoresRebanho`, `avaliarDesvioMeta` | `maxsync_manejo_sanitario`, `maxsync_rebanho_inventario` | — |
| `fazenda-rebanho-evolucao` — Evolução de Rebanho & Pesagens<br>Inventário e conferência de rebanho, desfrute, pesagens contra a curva planejada, plano tático por pasto e lote, rastreabilidade. | `evolucao-rebanho-pesagens` | 1 | `calcularIndicadoresRebanho`, `projetarCurvaPeso`, `calcularGMD`, `avaliarDesvioMeta` | `maxsync_rebanho_inventario`, `maxsync_pesagens` | — |
| `fazenda-campo-rotina` — Rotina & Lançamentos de Campo<br>Lançamentos de campo pelo WhatsApp (áudio, foto, texto), checklist do dia, evidências e cobrança da rotina. | `lancamentos-rotina-campo` | 1 | `validarDesvioBalanca`, `avaliarDesvioMeta` | `maxsync_manejo_escrita`, `erp_fazenda_apontamentos` | — |

### `dir-adm-financeiro-fazenda` — Administrativo & Financeiro da Fazenda

Administrativo e financeiro da fazenda: controladoria e caixa, compras e cotações, estoque e recebimento de insumos, máquinas e benfeitorias. Área: **Administrativo & Financeiro da Fazenda**. POPs em `sops/fazenda/adm-financeiro/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `fazenda-controladoria-matricial` — Controladoria & Caixa da Fazenda<br>Caixa da fazenda contra o orçado, contas, classificação por centro de custo (rateio matricial) e DRE ocorrido/rateado. | `controladoria-financeira-fazenda` | 2 | `ratearPlanoMatricial`, `calcularDreGerencial`, `compararPrevistoOcorrido`, `avaliarDesvioMeta` | `open_finance_extratos`, `open_finance_iniciacao_pagamento`, `ingestao_extrato_ofx_pdf`, `erp_fazenda_financeiro_leitura` | Aprovação Humana: `pagamento_bancario`; Auditoria Cross-Model |
| `fazenda-compras-cotacoes` — Compras & Cotações da Fazenda<br>Cotação de insumos com fornecedores, comparação de propostas e pedido de compra. Fechamento só com aprovação humana. | `compras-cotacoes-fazenda` | 2 | `calcularEstoqueSeguranca`, `avaliarDesvioMeta` | `erp_fazenda_compras`, `fornecedores_cotacao` | Aprovação Humana: `fechamento_compra` |
| `fazenda-estoque-recebimento` — Estoque & Recebimento de Insumos<br>Recebimento de NF e pesagem na chegada, estoque do almoxarifado e da fábrica de ração, estoque de segurança. | `recebimento-estoque-insumos` | 1 | `calcularEstoqueSeguranca`, `validarDesvioBalanca`, `avaliarDesvioMeta` | `ingestao_nf_xml_foto`, `erp_fazenda_estoque_escrita` | — |
| `fazenda-maquinas-benfeitorias` — Máquinas, Diesel & Benfeitorias<br>Consumo de diesel, horas-máquina, manutenção preventiva e corretiva, custo de máquinas e benfeitorias (cerca, água, curral). | `maquinas-diesel-manutencao` | 1 | `compararPrevistoOcorrido`, `avaliarDesvioMeta` | `erp_fazenda_maquinas_abastecimento` | — |

---

## Ponte B2B

### `dir-ponte-comercial` — Ponte Comercial B2B (Fazenda ↔ Máxima)

Ponte entre a fazenda cliente e a fábrica Máxima: reposição de núcleo e pedido B2B com dupla aprovação, rastreio de carga, NF e boleto. Área: **Ponte Comercial Fazenda ↔ Máxima**. POPs em `sops/ponte/comercial/`.

| Especialista | POP | Nível mín. | Ferramentas Determinísticas | Capacidades externas | Travas |
|---|---|---|---|---|---|
| `ponte-reposicao-pedido` — Reposição & Pedido B2B<br>Previsão de reposição pelo consumo e estoque da fazenda, pré-pedido à Máxima e confirmação com dupla aprovação humana. | `reposicao-nucleo-pedido-b2b` | 1 | `calcularEstoqueSeguranca`, `avaliarDesvioMeta` | `estoque_insumos_leitura`, `erp_maxima_comercial_cotacao`, `erp_maxima_pedidos_b2b` | Aprovação Humana: `confirmacao_pedido_b2b`; Auditoria Cross-Model |
| `ponte-rastreio-nf` — Rastreio de Carga, NF & Boleto<br>Onde está a carga, previsão de chegada, NF e boleto do pedido para a fazenda provisionar o pagamento. | `rastreio-carga-entrega-nf` | 0 | `avaliarDesvioMeta` | `erp_expedicao_carregamento`, `erp_faturamento_nf`, `erp_fazenda_contas_pagar_provisao` | — |
