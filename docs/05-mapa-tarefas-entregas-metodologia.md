# Mapa de Tarefas, Entregas e Metodologia dos Agentes Máxima

> **Status:** mapa de trabalho, atualizado em 2026-12-18 depois que a Metodologia Máxima foi embutida nos agentes ([ADR-0011](adr/0011-metodologia-maxima-organograma-ficha-plano-de-acao.md)). O detalhe por especialista (POP, Nível, ferramentas, travas) é gerado do código em [03-catalogo-agentes-e-pops.md](03-catalogo-agentes-e-pops.md); a metodologia comum está em [metodologia/00-nucleo.md](metodologia/00-nucleo.md). Este documento junta a visão de tarefas e entregas, as lacunas e as decisões.
> **Vocabulário:** ver [GLOSSARY.md](../GLOSSARY.md). Termos em **negrito** são canônicos.

---

## 1. A ideia do produto em uma frase

**A metodologia da Máxima rodando 24/7 no WhatsApp**: um único contato por **Organização** que, por trás, é um organograma de agentes (Diretores de área → especialistas) espelhando o organograma real, que **consultam os sistemas que o cliente já usa**, **calculam com código (nunca de cabeça)**, **comparam com a meta da própria fazenda**, **questionam a decisão**, **cobram o plano de ação** e **travam tudo que é irreversível** até um humano autorizado aprovar.

A propriedade intelectual não está nos dados (não guardamos dado de negócio — ADR-0008), está em seis coisas:

| Ativo | Onde mora | O que é |
|---|---|---|
| **Metodologia** | `docs/metodologia/` + `sops/<frente>/<área>/<pop>/SKILL.md` | Como a Máxima pensa: núcleo comum (postura, PDCA, Indicadores Sagrados) e um POP por especialista (gatilho, perguntas, procedimento, tom) |
| **Ficha da Organização** | `parametrosMetodologia` de cada Organização | Metas, tolerâncias, alçadas, organograma e estilo de cada empresa/fazenda — o agente pergunta e grava |
| **Cálculo** | `packages/deterministic-tools` | Fórmulas da Máxima como funções puras (GMD, GDC, custo da @, margem, desvio contra a meta, DRE…) |
| **Plano de Ação** | audit log (`plano_acao.evento`) + rotina de Cobrança | Quem, o quê, quando e prioridade, cobrado pela IA até a conclusão |
| **Governança** | `governance-db` + processors | Quem pode o quê (Nível 0–4, Carteira, Unidade, Centro de Custo) |
| **Auditoria** | `workflows/three-layer-audit.ts` | Executor → Validador determinístico → Auditor de outra família de modelo |

---

## 2. A forma de pensar da Máxima (princípios transversais)

Estes princípios estão no núcleo comum que todo agente recebe ([metodologia/00-nucleo.md](metodologia/00-nucleo.md)) e se repetem nos 44 POPs. São o "DNA" que qualquer agente novo (inclusive os gerados pelo `arquiteto-agentes`) precisa herdar.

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
| 11 | **Plano de ação = quem, o quê, quando e prioridade** | Toda ação nasce com responsável do organograma, prazo e prioridade; a IA envia e **cobra** (Cobrança Ativa) e só encerra com evidência. |
| 12 | **Meta é da Organização** | Metas, tolerâncias e alçadas vêm da **Ficha da Organização**; não existe benchmark universal. Sem meta, o agente pergunta, confirma e grava. Tolerância não combinada vale zero. |
| 13 | **PDCA na veia** | Planejado × ocorrido → por quê → plano de ação. Mensal, conduzido pelo consultor da fazenda. |
| 14 | **Responde conforme quem fala** | Cada Organização é atendida pela Equipe de Agentes do tipo dela: Máxima ou fazenda (ADR-0012). Dentro da equipe, a resposta depende do papel, do Nível e do cargo de quem fala e do que essa pessoa pode acessar. |

---

## 3. Como um agente pensa (ciclo padrão)

Todo turno de um especialista segue o mesmo ciclo. Isso é o que devemos testar nos evals.

```
1. Identidade    → Quem é? Qual Organização/Unidade? Qual Nível e cargo no organograma? (RequestContext + Ficha)
2. Permissão     → POP exige Nível X? Se não tem: recusa SEM consultar dado.
3. Sondagem      → Faltou campo obrigatório? Pergunta tudo numa mensagem e PARA.
4. Meta          → Consulta a Ficha. Sem meta ou tolerância: pergunta, confirma e grava.
5. Coleta        → Lê Ferramentas Externas concedidas (ao vivo).
6. Cálculo       → Roda Ferramentas Determinísticas com a meta e os coeficientes da Ficha.
7. Check (PDCA)  → avaliarDesvioMeta: dentro da tolerância ou fora? Fora → investiga a causa.
8. Auditoria     → Se o POP exige: Validador determinístico + Auditor cross-model.
9. Entrega       → Resposta no formato do POP, com origem de cada número, no tom de quem fala.
10. Act          → Desvio relevante vira Plano de Ação (quem, o quê, quando, prioridade).
11. Trava        → Ação irreversível? suspend() + Aprovação Humana (Tela Vermelha).
12. Memória      → Registra decisão/combinado/pendência (nunca o número).
```

O **Diretor de área** (Nível 1) faz um ciclo acima disso: entende a pergunta, escolhe 1+ especialistas, consolida as respostas e responde em uma voz só. O **Orquestrador** (Nível 0) só resolve identidade e escolhe a área. A **Cobrança Ativa** roda fora da conversa: uma rotina agendada e determinística cobra o responsável no vencimento e a cada dia de atraso, e avisa o superior na 3ª cobrança do ciclo.

---

## 4. Mapa de tarefas por área

Resumo por área do organograma. O detalhe por especialista está em [03-catalogo-agentes-e-pops.md](03-catalogo-agentes-e-pops.md).

### 4.1 Máxima — Diretoria de Operações

| Área (Diretor) | Especialistas | O que resolve |
|---|---|---|
| Financeiro & Administrativo — `dir-financeiro-controladoria` | 6 | Caixa × meta, contas a pagar, boletos e cobrança, fiscal, controladoria gerencial e contratos |
| Indústria — `dir-operacoes-industria` | 4 | PCP e toneladas em aberto, compra de matéria-prima, estoque e custo industrial, expedição e NF |
| RH — Pessoas — `dir-pessoas-rh` | 2 | Departamento pessoal, recrutamento, treinamento e desenvolvimento |
| Produto & Nutrição — `dir-produto-nutricao` | 2 | Formulação, custo de dieta e suporte técnico do portfólio MAX |

### 4.2 Máxima — Diretoria de Expansão

| Área (Diretor) | Especialistas | O que resolve |
|---|---|---|
| Comercial — `dir-comercial-crescimento` | 3 | Prospecção, proposta com trava de margem e recompra da carteira |
| Consultoria & CLC — `dir-consultoria` | 6 | PDCA mensal da carteira, orçamento da fazenda, diagnóstico e onboarding, visitas e comunicação de resultado |
| Marketing — `dir-marketing` | 2 | Conteúdo, campanhas e inteligência de mercado pecuário |
| Inovação & Experiência do Cliente — `dir-experiencia-cliente` | 2 | Saúde da carteira, adoção da IA e integrações de dados dos clientes |

### 4.3 Fazenda (Organizações clientes)

| Área (Diretor) | Especialistas | O que resolve |
|---|---|---|
| Gestão & Resultado — `dir-resultado-fazenda` | 5 | PDCA mensal, compra e venda de gado, questionamento de decisões, comunicação com a equipe e organograma |
| Pecuária — `dir-negocios-pecuaria` | 6 | Recria e suplementação a pasto, confinamento, pastagem, sanidade e mortalidade, evolução de rebanho e rotina de campo |
| Administrativo & Financeiro — `dir-adm-financeiro-fazenda` | 4 | Controladoria e caixa, compras e cotações, estoque e recebimento de insumos, máquinas e benfeitorias |

### 4.4 Ponte Comercial B2B (Fazenda ↔ Fábrica Máxima)

| Área (Diretor) | Especialistas | O que resolve |
|---|---|---|
| Ponte Comercial — `dir-ponte-comercial` | 2 | Reposição de núcleo e pedido B2B com dupla aprovação, rastreio de carga, NF e boleto |

### 4.5 Nível 0 — Estrutura

| Agente | Tarefa | Entrega |
|---|---|---|
| `orquestrador` | Identidade, desambiguação, roteamento | Pergunta certa chega à área certa |
| `auditor-cross-model` | Conferir output contra dado bruto + POP sem ver a conversa | Aprovado / Tela Vermelha |
| `arquiteto-agentes` | Entrevistar demanda → gerar agente + POP + concessões + testes | Rascunho em sandbox aguardando aprovação Nível 4 |

---

## 5. Catálogo de tipos de entrega

Cada POP define seu formato. Agrupando, existem **11 tipos de entrega** — vale padronizar o template de cada um (texto WhatsApp e, quando aplicável, PDF no padrão visual Máxima).

| Tipo | Exemplo | Quem produz | Formato |
|---|---|---|---|
| **Resposta de consulta** | "Como tá o consumo do curral 3?" | quase todos | 3–6 linhas com origem |
| **Sondagem** | "Pra validar a margem, me passa: 1… 2… 3…" | todos | 1 mensagem numerada |
| **Pergunta de meta** | "Qual a meta de GMD da recria e quanto de desvio vocês toleram?" | todos, quando a meta falta na Ficha | pergunta, confirma e grava na Ficha |
| **Parecer / veredito** | Questionador em 4 pontos; margem Verde/Amarelo | Gestão & Resultado, Comercial | 4–8 linhas |
| **Tela Vermelha** | "*TELA VERMELHA — balança curral 5*" | todo POP com limiar ou trava | cabeçalho + motivo + fonte + próximo passo |
| **Relatório** | Relatório de visita, fechamento mensal (PDCA), diagnóstico | Consultoria, Gestão & Resultado, controladoria | rascunho → ok → gravação (candidato a PDF) |
| **Plano de Ação** | Desvio de GMD → ações com dono e prazo | todos os especialistas (Act do PDCA) | quem / o quê / quando / prioridade, com histórico |
| **Rotina agendada** | Rotina das 7h, auditoria pós-trato, PDCA mensal | campo, confinamento, PDCA, carteira, caixa | cron por Organização (tela Rotinas) |
| **Cobrança Ativa** | Ação do plano no vencimento e a cada dia de atraso | rotina "Cobrança" (determinística, sem LLM) | WhatsApp ao responsável; na 3ª cobrança do ciclo, avisa o superior |
| **Registro em sistema externo** | Apontamento de manejo, NF lançada, relatório na Central | campo, estoque, consultoria | só após confirmação |
| **Pré-ação irreversível** | Pré-pedido, pré-pagamento, boleto, nota fiscal, fechamento de compra, proposta abaixo da margem | 9 POPs com trava | `suspend()` → Aprovação Humana → `resume()` |

---

## 6. Números do catálogo atual

- **59 agentes canônicos**: 3 estruturais + 12 Diretores de área + 44 especialistas.
- **44 POPs** (1 por especialista): 27 internos, 15 de fazenda, 2 da ponte — mais 4 referências (fórmulas de compra e venda, escore de cocho e fezes, alçadas de margem, estrutura do orçamento).
- **18 Ferramentas Determinísticas**, todas usadas por algum POP. 31 dos 44 especialistas têm ferramenta própria, e todos recebem `avaliarDesvioMeta` (o Check do PDCA).
- **5 ferramentas da metodologia** em todo especialista: consultar e registrar na Ficha, registrar, consultar e atualizar Planos de Ação.
- **60 capacidades externas distintas** referenciadas pelos POPs (`maxsync_*`, `erp_*`, `central_maxima_*`, `open_finance_*`, `crm_*`, `ingestao_*` …).
- **8 Ações Irreversíveis** distintas em **9 POPs** com Aprovação Humana; **9 POPs** com Auditoria Cross-Model.

---

## 7. Lacunas identificadas

1. **Capacidades externas sem fonte real definida.** Os POPs pedem 60 capacidades, mas o `tool-registry` só tem adapters genéricos (`rest-generic`, `http`, `pluggy`, `ingestion`, `xml-lite`). Falta o **mapa capacidade → sistema → endpoint** por Organização (ex.: `maxsync_confinamento_tratos` vem de qual API do MaxSync?). Sem isso, os agentes respondem "não tenho acesso" para quase tudo.
2. **Ferramentas Determinísticas.** Passaram de 11 para 18 (entraram `avaliarDesvioMeta`, `calcularGanhoCarcaca`, `projetarCurvaPeso`, `calcularCustoDieta`, `calcularDreGerencial`, `calcularIndicadoresRebanho` e `calcularResultadoPorCabeca`) e deixaram de embutir benchmark universal. Ainda faltam contas que hoje ficariam "de cabeça": consumo de diesel por máquina (L/h), priorização da Carteira para visitas, mapa comparativo de cotação (preço × prazo × frete) e juros/multa de prorrogação de boleto.
3. **Formatos de entrega não padronizados.** Falta um template único por tipo (seção 5), principalmente para Relatório, Tela Vermelha e Plano de Ação.
4. **Parâmetros por Organização — resolvido em parte.** Metas, tolerâncias, alçadas e organograma ficam na **Ficha da Organização**, e o agente pergunta e grava o que falta. Falta o time validar o catálogo de ids de meta (seção 8).
5. **Sem backlog rastreável.** Ainda não há issues no GitHub; este mapa e a seção 8 podem virar o primeiro conjunto (labels em [agents/triage-labels.md](agents/triage-labels.md)).
6. **Conteúdo dos POPs sem validação do time.** Os 44 POPs e as 4 referências foram escritos a partir da entrevista, das transcrições da reunião de 15/12 e do orçamento da Agrochapada. Procedimentos, escalas e fórmulas precisam da revisão dos consultores.
7. **Guard de prompt-injection amplo demais.** Bloqueia "todas as fazendas", "outro(s) cliente(s)", "senha" e "token", o que pode barrar pergunta legítima do CLC sobre a Carteira. Por isso o PDCA da carteira trabalha fazenda a fazenda.
8. **Avisar alguém fora da conversa.** Só a Cobrança Ativa manda mensagem a terceiros; não há ferramenta para o agente avisar outra pessoa durante a conversa.
9. **Rotinas e POPs antigos nas Organizações.** `fazenda-sal-rotas` e `max-planos-acao-onboarding` deixaram de existir. Rotinas ou POPs da Organização que apontem para eles falham até serem trocados (o equivalente de `fazenda-sal-rotas` é `fazenda-recria-suplementacao`).

---

## 8. Decisões

### Respondidas na entrevista (2026-12-18)

1. **Prioridade de frente:** todas, de forma transversal — uma camada comum de metodologia para todos os agentes, em todos os níveis.
2. **Fonte de dados:** várias fontes; a IA se conecta às diversas fontes para buscar e subir o ocorrido e fazer os cálculos. *Continua aberto:* qual fonte e qual fazenda entram primeiro.
3. **Indicadores-chave:** os **Indicadores Sagrados** — GMD, GDC (ganho de carcaça), custo da @ produzida, EBITDA, CPV, lucro por hectare, custeio, desfrute, mortalidade, rendimento de carcaça, CMS, ágio de compra × venda e tempo de permanência —, sempre com meta específica por fazenda.
4. **PDCA:** mensal, conduzido pelo consultor da fazenda; tolerância de desvio caso a caso; plano de ação com quem, o quê, quando e prioridade; a IA é ativa (envia e cobra as ações).
5. **Organograma e acesso:** cada fazenda tem o próprio organograma. Os agentes respondem conforme quem fala e o que essa pessoa pode acessar. CLC = Consultor Líder de Contas.
   - *Superado em parte pelo ADR-0012:* os agentes não são mais gerais. A Máxima e as fazendas têm equipes separadas; todas as fazendas herdam o Modelo Fazenda, com Ajustes por fazenda.
6. **Tom:** base comum, com tom diferente por frente (fazenda, interno, comercial).

### Ainda em aberto

7. **Alçadas reais:** quem é Nível 3 e Nível 4 em cada frente e quais limites de valor exigem dupla aprovação — inclusive quem aprova proposta abaixo do piso de margem (sugestão: guardar em `alcadasMargem` na Ficha).
8. **Cadência:** quantas mensagens por dia é aceitável por papel (peão × gerente × produtor) antes de virar "transbordamento"?
9. **Entrega em PDF:** quais relatórios precisam sair em PDF no padrão visual Máxima (visita, fechamento de lote, MaxScan) e quais ficam só no WhatsApp?

### Decididas na implementação — precisam de validação do time

10. **Conteúdo técnico dos 44 POPs e das 4 referências** (procedimentos, escalas e fórmulas).
11. **Aviso ao superior na 3ª cobrança do ciclo:** número fixo, fora da Ficha. Se o responsável não usa a IA ou não tem telefone, o superior é avisado direto.
12. **Tolerância não combinada = zero:** até a fazenda combinar folga, todo desvio vira alerta.
13. **Ids novos de meta na Ficha:** `caixa_minimo`, `atraso_recebimento`, `divergencia_apuracao`, `antecedencia_aviso_contrato`, `reajuste_contrato`, `banco_horas`, `rotatividade`, `margem_seguranca_dias`, `custo_industrial_t`, `desvio_balanca`, `margem_proposta` e `consumo_diesel_l_h`.
14. **Escalada da Tela Vermelha** por regra de processo, não por valor.
