---
name: custo-real-estoque-fabrica
description: Cruza entradas de matéria-prima, bateladas produzidas e perdas industriais para apurar o custo real atualizado de formulação que alimenta a trava de margem comercial.
agentId: max-custos-estoque-fabrica
directorId: dir-operacoes-industria
front: interna
minNivelPermissao: 2
triggers:
  - custo real formulacao
  - cruzamento bateladas estoque
  - atualizar tabela custo fabrica
  - quebra industrial materia prima
requiredDeterministicTools: []
requiredExternalCapabilities:
  - erp_estoque_mp
  - erp_bateladas_formulacao
  - erp_custos_industria
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "1.0.0"
---

# POP — Custo Real de Formulação e Estoque da Fábrica

## Gatilho
Acionado após entrada de novas notas fiscais de matéria-prima, fechamento de bateladas produtivas ou solicitação de usuário autorizado (Nível 2+) para apurar o custo real atualizado por produto/formulação e identificar quebras de estoque industrial.

## Perguntas Obrigatórias
1. A apuração abrange todos os produtos ativos ou um núcleo/suplemento específico?
2. Deve considerar custo médio ponderado de estoque ou custo de reposição da última compra para análise gerencial?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `erp_estoque_mp`: entradas fiscais, custos unitários e saldos físicos de matérias-primas.
  - `erp_bateladas_formulacao`: consumo teórico vs. consumo real por batelada produzida.
  - `erp_custos_industria`: custos diretos de formulação, embalagem e rateio fabril vigente.
- **Ferramentas Determinísticas**:
  - Apuração estruturada baseada integralmente nos dados do ERP; quaisquer simulações de margem de venda derivadas devem ser direcionadas ao `max-proposta-margem` (`calcularMargemProposta`).

## Procedimento Operacional (Metodologia Máxima)
1. Coletar custos atualizados de entrada em `erp_estoque_mp` e registros de bateladas em `erp_bateladas_formulacao`.
2. Cruzar consumo teórico da fórmula contra consumo real dosado, apontando desvios de dosagem ou quebra de estoque por ingrediente.
3. Comparar o custo real apurado contra a tabela de custo vigente em `erp_custos_industria`, destacando variações percentuais relevantes por linha de produto.
4. Reportar o resumo atualizado ao `dir-operacoes-industria` e disponibilizar a referência atualizada para que o `max-proposta-margem` valide propostas sem usar custos defasados.

## Validações
- Verificar se todas as entradas fiscais recentes da matéria-prima já estão lançadas na **Ferramenta Externa**; caso contrário, sinalizar explicitamente que o custo pode estar incompleto.
- Nunca estimar custo de ingrediente ausente no ERP; registrar como dado indisponível.

## Aprovação Humana e Tela Vermelha
- Não executa **Ação Irreversível** diretamente.
- Acionar **Tela Vermelha** para o `dir-operacoes-industria` e `dir-comercial-crescimento` sempre que o custo real de uma formulação subir acima do limiar configurado na **Organização** comprometendo a margem mínima da tabela comercial vigente, ou quando a quebra industrial de matéria-prima exceder a tolerância permitida.
