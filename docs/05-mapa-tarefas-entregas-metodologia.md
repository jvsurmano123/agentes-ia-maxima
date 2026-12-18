# Mapa de Tarefas, Entregas e Metodologia dos Agentes Máxima

> **Status:** rascunho de trabalho (2026-12-17). Consolida o que hoje está espalhado em `docs/01`, `docs/03`, ADRs e nos 22 POPs de `sops/`, e lista as lacunas e decisões em aberto.
> **Vocabulário:** ver [GLOSSARY.md](../GLOSSARY.md). Termos em **negrito** são canônicos.

---

## 1. A ideia do produto em uma frase

**A metodologia da Máxima rodando 24/7 no WhatsApp**: um único contato por **Organização** que, por trás, é um organograma de agentes (Diretores → Especialistas) que **consultam os sistemas que o cliente já usa**, **calculam com código (nunca de cabeça)**, **questionam a decisão** e **travam tudo que é irreversível** até um humano autorizado aprovar.

A propriedade intelectual não está nos dados (não guardamos dado de negócio — ADR-0008), está em quatro coisas:

| Ativo | Onde mora | O que é |
|---|---|---|
| **Metodologia** | `sops/**/SKILL.md` | Como a Máxima pensa cada processo: gatilho, perguntas, procedimento, limiares, tom |
| **Cálculo** | `packages/deterministic-tools` | Fórmulas da Máxima como funções puras (GMD, @, margem, farol, rateio…) |
| **Governança** | `governance-db` + processors | Quem pode o quê (Nível 0–4, Carteira, Unidade, Centro de Custo) |
| **Auditoria** | `workflows/three-layer-audit.ts` | Executor → Validador determinístico → Auditor de outra família de modelo |

---

## 2. A forma de pensar da Máxima (princípios transversais)

Estes princípios aparecem repetidos em **todos** os 22 POPs. São o "DNA" que qualquer agente novo (inclusive os gerados pelo `arquiteto-agentes`) precisa herdar.

| # | Princípio | Na prática |
|---|---|---|
| 1 | **Número só vem de ferramenta** | Dado bruto vem de **Ferramenta Externa**; conta vem de **Ferramenta Determinística**. Proibido "dá uns 14%". |
| 2 | **Origem sempre rotulada** | Todo número sai marcado: `(MaxSync)`, `(calcularGMD)`, "informado por você", "hipótese sua", "não conferido". |
| 3 | **Sondar antes de agir** | Se faltar campo, pergunta **tudo numa única mensagem** antes de chamar qualquer ferramenta. |
| 4 | **Anti-bajulação** | Se o usuário afirma um número e a ferramenta diz outro, corrige com a fonte. "Já decidi, só confirma" recebe o veredito dos números. |
| 5 | **Sem acesso é sem acesso** | `FERRAMENTA_NAO_CONCEDIDA` → "Não tenho acesso a X nesta Organização". Nunca estima, nunca usa valor antigo da memória. |
| 6 | **Memória não é fonte de número** | Memória guarda decisões, combinados e preferências; saldo, custo, peso e estoque são sempre reconsultados. |
| 7 | **Aponta e cobra, não decide sozinho** | Agente não muda dieta, não fecha compra, não paga, não publica. Recomenda, registra e encaminha a quem decide. |
| 8 | **Tela Vermelha é o freio** | Limiar violado ou auditor divergente → bloqueio + **Aprovação Humana** no nível certo. |
| 9 | **Desambiguar a Organização** | No 1:1 de consultor com Carteira, sem Organização/Unidade explícita não lê nem grava nada. |
| 10 | **Concisão de WhatsApp** | 6–8 linhas, uma ideia por linha, sem "Ótima pergunta!". Relatório longo só quando pedido. |
| 11 | **Plano de ação = dono + prazo + evidência** | Nenhuma ação existe sem os três; nenhuma é encerrada sem evidência. |
| 12 | **Parâmetro é da Organização** | Tolerâncias, metas e alçadas vêm dos parâmetros da Organização (com padrão documentado). Se o parâmetro crítico não existe, não valida — escala. |

---

## 3. Como um agente pensa (ciclo padrão)

Todo turno de um Especialista segue o mesmo ciclo. Isso é o que devemos testar nos evals.

```
1. Identidade    → Quem é? Qual Organização/Unidade? Qual Nível? (orquestrador / RequestContext)
2. Permissão     → POP exige Nível X? Se não tem: recusa SEM consultar dado.
3. Sondagem      → Faltou campo obrigatório? Pergunta tudo numa mensagem e PARA.
4. Coleta        → Lê Ferramentas Externas concedidas (ao vivo).
5. Cálculo       → Roda Ferramentas Determinísticas com parâmetros da Organização.
6. Classificação → Compara com limiares do POP: Verde / Amarelo / Tela Vermelha.
7. Auditoria     → Se POP exige: Validador determinístico + Auditor cross-model.
8. Entrega       → Resposta no formato do POP, com origem de cada número.
9. Trava/Follow  → Ação irreversível? suspend() + Aprovação Humana. Cobrança? sleepUntil().
10. Memória      → Registra decisão/combinado/pendência (nunca o número).
```

O **Diretor** (Nível 1) faz um ciclo acima disso: entende a pergunta, escolhe 1+ Especialistas, consolida as respostas e responde em uma voz só. O **Orquestrador** (Nível 0) só resolve identidade e escolhe o Diretor.

---

## 4. Mapa de tarefas e entregas por frente

Legenda — **Nív.** = Nível de Permissão mínimo do POP · **Trava** = Ação Irreversível que exige Aprovação Humana · **Det.** = Ferramentas Determinísticas exigidas.

### 4.1 Frente Interna — Organização Máxima

| Diretor | Especialista | Tarefa (o "job") | Entrega | Nív. | Det. | Trava |
|---|---|---|---|---|---|---|
| Financeiro & Controladoria | `max-caixa-orcamento` | Posição de caixa e previsto × ocorrido | Resumo de caixa + desvios por conta | 2 | `compararPrevistoOcorrido` | — |
| | `max-faturamento-boletos` | Régua pós-carregamento: NF → boleto → envio → vencimento/prorrogação/cobrança | Boleto emitido (após aprovação) + cobranças agendadas | 3 | — | `emissao_boleto` |
| | `max-contas-conciliacao` | Contas a pagar/receber, conciliação, classificação matricial | Lançamentos classificados + pré-pagamento | 3 | `ratearPlanoMatricial` | `pagamento_bancario` |
| Operações & Indústria | `max-compras-materia-prima` | Radar de MP, última compra × média, câmbio, cotação ativa, pedido-mãe | Mapa de cotação + recomendação de timing + pedido (após aprovação) | 2 | `calcularImpactoCambialCompra`, `calcularEstoqueSeguranca` | `fechamento_compra` |
| | `max-industria-pcp` | Carteira de pedidos, toneladas em aberto, produção → expedição | Status da carteira / da carga | 1 | — | — |
| | `max-custos-estoque-fabrica` | Entrada de MP × bateladas × custo real de formulação | Custo real por formulação (alimenta trava de margem) | 2 | — | — |
| Comercial & Crescimento | `max-sdr-expansao` | Atendimento SDR, qualificação de fazendas, inteligência territorial | Lead qualificado no CRM + roteiro de viagem | 1 | — | — |
| | `max-proposta-margem` | Validar toda proposta contra margem mínima | Demonstrativo de margem Verde/Amarelo/Vermelho | 2 | `calcularMargemProposta` | `envio_proposta_abaixo_margem` |
| | `max-marketing-conteudo` | Pauta, conteúdo técnico-comercial, campanhas | Rascunho de peça/calendário | 2 | — | `publicacao_marketing` |
| Consultoria | `max-pre-visita-rota` | Dossiê pré-visita + agenda/rota semanal da Carteira | Dossiê da fazenda + roteiro | 2 | — | — |
| | `max-relatorio-visita` | Áudio do consultor → relatório padrão Máxima | Relatório técnico-financeiro (rascunho → ok → Central) | 2 | — | ok do consultor |
| | `max-planos-acao-onboarding` | Cobrança de planos de ação + onboarding de nova Organização em 5 marcos | Status dos planos + checklist de onboarding | 2 | — | — |

### 4.2 Frente Externa — Organizações Clientes (Fazendas)

| Diretor | Especialista | Tarefa | Entrega | Nív. | Det. | Trava |
|---|---|---|---|---|---|---|
| Negócios & Pecuária | `fazenda-confinamento` | Auditoria diária: consumo, balança, GMD, custo da @, evidências | Fechamento do curral + Tela Vermelha técnica | 1 | `avaliarCurvaConsumo`, `validarDesvioBalanca`, `calcularGMD`, `calcularCustoArroba` | nunca altera dieta |
| | `fazenda-pastagem-solo` | Farol de pastagem, lotação, rotação, uso do solo | Farol Azul/Verde/Amarelo/Vermelho por pasto + plano | 1 | `classificarFarolPasto` | — |
| | `fazenda-sal-rotas` | Estoque e distribuição de sal, rotas GPS | Rota do dia + alerta de estoque | 1 | `calcularEstoqueSeguranca` | — |
| | `fazenda-campo-rotina` | Registro por áudio (medicação, manejo, diesel, cerca) + rotina das 7h | Apontamento gravado + rotina diária | 1 | — | — |
| | `fazenda-questionador` | Advogado do diabo: simular cenários e questionar decisões | Parecer em 4 pontos + matriz de sensibilidade | 2 | `simularCenarioPecuario`, `calcularCustoArroba` | Tela Vermelha consultiva |
| Adm-Financeiro Fazenda | `fazenda-controladoria-matricial` | MaxScan (12m extratos), plano matricial, Open Finance | Diagnóstico matricial + previsto × ocorrido | 3 | `ratearPlanoMatricial`, `compararPrevistoOcorrido` | `pagamento_bancario` |
| | `fazenda-compras-cotacoes` | Solicitação → cotação → aprovação → pedido-mãe → entregas parciais | Mapa de cotação + pedido (após aprovação) | 2 | — | `fechamento_compra` |
| | `fazenda-estoque-recebimento` | NF por foto/XML → lançamento + estoque de segurança | Entrada lançada + alerta de reposição | 1 | `calcularEstoqueSeguranca` | — |

### 4.3 Ponte Comercial B2B (Fazenda ↔ Fábrica Máxima)

| Especialista | Tarefa | Entrega | Nív. | Det. | Trava |
|---|---|---|---|---|---|
| `ponte-reposicao-pedido` | Estoque de núcleo na fazenda → cotação proativa → pré-pedido | Pré-pedido com dupla aprovação | 2 | `calcularEstoqueSeguranca`, `calcularMargemProposta` | `confirmacao_pedido_b2b` |
| `ponte-rastreio-nf` | Carga fábrica → porteira, NF/boleto para provisão na fazenda | Status da carga + NF entregue à controladoria | 1 | — | — |

### 4.4 Nível 0 — Estrutura

| Agente | Tarefa | Entrega |
|---|---|---|
| `orquestrador` | Identidade, desambiguação, roteamento | Pergunta certa chega ao Diretor certo |
| `auditor-cross-model` | Conferir output contra dado bruto + POP sem ver a conversa | Aprovado / Tela Vermelha |
| `arquiteto-agentes` | Entrevistar demanda → gerar agente + POP + concessões + testes | Rascunho em sandbox aguardando aprovação Nível 4 |

---

## 5. Catálogo de tipos de entrega

Hoje cada POP define seu formato. Agrupando, existem **9 tipos de entrega** — vale padronizar o template de cada um (texto WhatsApp, e quando aplicável PDF no padrão visual Máxima).

| Tipo | Exemplo | Quem produz | Formato |
|---|---|---|---|
| **Resposta de consulta** | "Como tá o consumo do curral 3?" | quase todos | 3–6 linhas com origem |
| **Sondagem** | "Pra validar a margem, me passa: 1… 2… 3…" | todos | 1 mensagem numerada |
| **Parecer / veredito** | Questionador em 4 pontos; margem Verde/Amarelo | questionador, proposta-margem | 4–8 linhas |
| **Tela Vermelha** | "*TELA VERMELHA — balança curral 5*" | todo POP com limiar | cabeçalho + motivo + fonte + próximo passo |
| **Relatório** | Relatório de visita, fechamento de lote, MaxScan | relatorio-visita, confinamento, controladoria | rascunho → ok → gravação (candidato a PDF) |
| **Rotina agendada** | Rotina das 7h, auditoria diária pós-trato | campo-rotina, confinamento | disparo por cron por Organização |
| **Cobrança / follow-up** | Plano de ação 48h antes; fornecedor após 4h; pedido-mãe dia 8 | planos-acao, compras, ponte | `sleepUntil` + cadência anti-transbordamento |
| **Registro em sistema externo** | Apontamento de manejo, NF lançada, relatório na Central | campo, estoque, relatorio | só após confirmação |
| **Pré-ação irreversível** | Pré-pedido, pré-pagamento, boleto, proposta abaixo da margem | 6 POPs com trava | `suspend()` → Aprovação Humana → `resume()` |

---

## 6. Números do catálogo atual

- **32 agentes canônicos**: 3 estruturais + 7 Diretores + 22 Especialistas.
- **22 POPs** (1 por Especialista): 12 internos, 8 fazenda, 2 ponte.
- **11 Ferramentas Determinísticas** implementadas e usadas por **11 dos 22 POPs**.
- **~47 capacidades externas distintas** referenciadas pelos POPs (`maxsync_*`, `erp_*`, `central_maxima_*`, `open_finance_*`, `crm_*`, `ingestao_*` …).
- **6 Ações Irreversíveis** distintas em **8 POPs** com HITL.

---

## 7. Lacunas identificadas

1. **Capacidades externas sem fonte real definida.** Os POPs pedem ~47 capacidades, mas o `tool-registry` só tem adapters genéricos (`rest-generic`, `http`, `pluggy`, `ingestion`, `xml-lite`). Falta o **mapa capacidade → sistema → endpoint** por Organização (ex.: `maxsync_confinamento_tratos` vem de qual API do MaxSync?). Sem isso, os agentes respondem "não tenho acesso" para quase tudo.
2. **11 POPs sem Ferramenta Determinística.** Alguns são de fato textuais (relatório, SDR, marketing), mas outros têm conta escondida que hoje ficaria "de cabeça":
   - `max-custos-estoque-fabrica` → custo real de formulação (custo médio ponderado por batelada).
   - `max-industria-pcp` → toneladas em aberto / atraso de carteira.
   - `max-faturamento-boletos` → régua de vencimento, juros/multa de prorrogação.
   - `fazenda-compras-cotacoes` → mapa comparativo de cotação (preço × prazo × frete).
   - `fazenda-sal-rotas` → consumo de sal g/cab/dia e tempo de rota.
   - `max-pre-visita-rota` → priorização da Carteira (qual fazenda visitar primeiro).
3. **Formatos de entrega não padronizados.** Cada POP define seu formato; falta um template único por tipo (seção 5), principalmente para Relatório e Tela Vermelha.
4. **Parâmetros por Organização sem inventário.** Os limiares (`metaConsumoPctPv`, `toleranciaBalancaPct`, `margemMinimaPct`, `roiMinimoPct`…) estão espalhados nos POPs. Falta um catálogo único de parâmetros com padrão, unidade e quem pode alterar.
5. **Sem backlog rastreável.** Não há issues no GitHub ainda; este mapa pode virar o primeiro conjunto de issues.

---

## 8. Decisões em aberto (para a Máxima responder)

1. **Prioridade de frente:** qual frente entra em produção primeiro com um cliente real — Consultoria interna (relatório de visita + planos de ação) ou Confinamento de uma fazenda piloto?
2. **Fonte de dados do piloto:** para a primeira fazenda, os dados vêm de MaxSync via API, de planilha, ou de áudio de campo? Isso define quais adapters construir primeiro.
3. **Indicadores-chave da metodologia:** quais são os 5–10 indicadores que a Máxima olha em toda visita (GMD, custo da @, farol, lotação UA/ha, desembolso/cab/mês…)? Eles deveriam ser a espinha do relatório padrão.
4. **Alçadas reais:** quem é Nível 3 e Nível 4 em cada frente (Máxima e fazenda piloto) e quais limites de valor exigem dupla aprovação?
5. **Cadência e tom:** quantas mensagens por dia é aceitável por papel (peão × gerente × produtor) antes de virar "transbordamento"?
6. **Entrega em PDF:** quais relatórios precisam sair em PDF no padrão visual Máxima (visita, fechamento de lote, MaxScan) e quais ficam só no WhatsApp?
