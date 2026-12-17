# Catálogo Hierárquico de Agentes, Diretores e POPs (Mastra Skills)

> **Arquitetura em 3 Níveis (ADR-0010)** — Todo acesso acontece por um **Ponto Único de Contato** no WhatsApp (1:1 privado ou grupos). Por trás dele, a operação é organizada como um organograma real: **Nível 0 (Estrutural)** → **Nível 1 (Diretores de Domínio que comandam e delegam)** → **Nível 2 (Subagentes Especialistas que carregam POPs sob demanda via Mastra Agent Skills `SKILL.md`)**.

---

## Nível 0 — Camada Estrutural e Governança (3 Agentes)

| Agente | Responsabilidade | Travas / Regras |
|---|---|---|
| `orquestrador` | **Ponto Único de Contato.** Resolve identidade (`RequestContext`: **Organização**, **Unidade**, **Papel**, **Nível de Permissão** 0–4, **Carteira**), desambigua **Organização** no 1:1 quando necessário e roteia para o Diretor de Nível 1 certo. | Em grupos, avalia o **Nível de Permissão** de quem perguntou; no 1:1 cross-tenant, trava e pergunta antes de ler/gravar se houver ambiguidade. |
| `auditor-cross-model` | **Auditoria Independente (Camada 3).** Roda em outra família de modelo via Mastra Model Router **sem o histórico conversacional do executor**, conferindo números, dados brutos das **Ferramentas Externas** e aderência ao **POP**. | Divergência aciona `suspend()` e abre **Tela Vermelha** obrigatória. |
| `arquiteto-agentes` | **Criador de Agentes e Metodologias.** Entrevista demandas explicadas por áudio/texto, gera especificação de novo agente + **POPs em `SKILL.md`** + lista de **Concessões de Ferramenta** + casos de teste em modo *sandbox*. | Nunca ativa em produção direto: exige **Aprovação Humana** (Nível 4). Sinaliza explicitamente quando falta uma **Ferramenta Determinística** em código. |

---

## Nível 1 & Nível 2 — Frente Interna (Organização Máxima)

### 1. `dir-financeiro-controladoria` — Diretor Financeiro & Controladoria
Comanda e delega para:
- **`max-caixa-orcamento`:** posição de caixa em tempo real e previsto vs. ocorrido (`compararPrevistoOcorrido`).
- **`max-faturamento-boletos`:** régua pós-carregamento (NF → conferência/emissão de boleto → envio → controle de vencimento/prorrogação/cobrança). HITL obrigatório em boleto/prorrogação.
- **`max-contas-conciliacao`:** contas a pagar/receber, conciliação bancária e classificação no **Plano de Contas Matricial** (`ratearPlanoMatricial`). Auditoria Cross-Model + HITL em pagamentos.

### 2. `dir-operacoes-industria` — Diretor de Operações, Compras & Indústria
Comanda e delega para:
- **`max-compras-materia-prima`:** radar de estoque de matéria-prima, última compra vs. médio, impacto cambial (`calcularImpactoCambialCompra`), cotação ativa com cobrança de fornecedores (`sleepUntil`) e controle de pedido-mãe/entregas parciais. HITL obrigatório no fechamento.
- **`max-industria-pcp`:** carteira de pedidos, toneladas em aberto, status de produção, separação, carregamento e expedição.
- **`max-custos-estoque-fabrica`:** cruzamento de entrada de matéria-prima × bateladas × custo real atualizado de formulação (alimenta a trava de margem do comercial).

### 3. `dir-comercial-crescimento` — Diretor Comercial, Expansão & Marketing
Comanda e delega para:
- **`max-sdr-expansao`:** atendimento SDR humanizado, qualificação de fazendas e inteligência territorial para viagens/expansão.
- **`max-proposta-margem`:** validação obrigatória de propostas via `calcularMargemProposta` — **Tela Vermelha** automática se violar margem mínima.
- **`max-marketing-conteudo`:** pauta, produção de conteúdo técnico-comercial e apoio a campanhas. HITL obrigatório antes de qualquer publicação pública.

### 4. `dir-consultoria` — Diretor de Consultoria Técnico-Financeira
Comanda e delega para:
- **`max-pre-visita-rota`:** dossiê pré-visita puxando dados das **Ferramentas Externas** da **Carteira** + sugestão de agenda e rota semanal.
- **`max-relatorio-visita`:** relatório técnico-financeiro gerado por áudio no 1:1 com desambiguação obrigatória de **Organização** na **Carteira** e validação do consultor antes de envio.
- **`max-planos-acao-onboarding`:** gestão e cobrança ativa de planos de ação da carteira + onboarding guiado de nova **Organização** cliente (KML, **Unidades**, **Centros de Custo**, conexões e *MaxScan*).

---

## Nível 1 & Nível 2 — Frente Externa (Organizações Clientes / Fazendas)

### 5. `dir-negocios-pecuaria` — Diretor de Negócios & Pecuária
Comanda e delega para:
- **`fazenda-confinamento`:** curva de consumo (`avaliarCurvaConsumo`), desvio de trato/balança (`validarDesvioBalanca`), fechamento/custo da arroba (`calcularGMD`, `calcularCustoArroba`) e cobrança ativa de confirmação + foto (cocho/fezes/bebedouro). Nunca altera dieta sozinho.
- **`fazenda-pastagem-solo`:** farol de pastagem (`classificarFarolPasto` — Azul/Verde/Amarelo/Vermelho), carga/suporte, área efetiva, invasoras, rotação e plano de uso do solo.
- **`fazenda-sal-rotas`:** distribuição e estoque de sal mineral, rotas em mapa, validação de coordenada/GPS e tempo de rota.
- **`fazenda-campo-rotina`:** registro por áudio de medicação/manejo/diesel/manutenção/cerca (cobrando campos faltantes) e disparo de rotina diária às 7h.
- **`fazenda-questionador`:** auditor técnico-financeiro preditivo da metodologia Máxima (`simularCenarioPecuario`), questiona dietas/decisões frente à logística da **Unidade**, postura anti-bajulação.

### 6. `dir-adm-financeiro-fazenda` — Diretor Administrativo-Financeiro da Fazenda
Comanda e delega para:
- **`fazenda-controladoria-matricial`:** *MaxScan* acelerado (12m extratos), classificação/rateio no **Plano de Contas Matricial** (`ratearPlanoMatricial`, `compararPrevistoOcorrido`) e Open Finance Brasil (Pluggy — leitura e iniciação de pagamento com confirmação no app bancário).
- **`fazenda-compras-cotacoes`:** solicitação de compra → cotação ativa com fornecedores → **Aprovação Humana** → emissão de pedido-mãe → cobrança automática de entregas parciais.
- **`fazenda-estoque-recebimento`:** recepção de mercadoria por foto/XML da NF → lançamento direto na **Ferramenta Externa** + monitoramento de estoque de segurança (`calcularEstoqueSeguranca`).

---

## Nível 1 & Nível 2 — Verticalização B2B (Fazenda ↔ Fábrica Máxima)

### 7. `dir-ponte-comercial` — Diretor da Ponte Comercial B2B
Comanda e delega para:
- **`ponte-reposicao-pedido`:** monitora estoque de segurança de núcleo mineral na fazenda (`calcularEstoqueSeguranca`) → dispara cotação proativa → gera pré-pedido exigindo dupla **Aprovação Humana** (produtor + técnico/comercial Máxima).
- **`ponte-rastreio-nf`:** acompanha status da carga da fábrica até a porteira e entrega NF/boleto automaticamente para provisão no `fazenda-controladoria-matricial`.
