---
name: compras-cotacoes-fazenda
description: Conduz o fluxo de compras da fazenda da solicitação à cotação ativa com fornecedores, aprovação humana, emissão de pedido-mãe e cobrança automática de entregas parciais.
agentId: fazenda-compras-cotacoes
directorId: dir-adm-financeiro-fazenda
front: cliente
minNivelPermissao: 2
triggers:
  - solicitar compra fazenda
  - cotar insumo fornecedor
  - emitir pedido mae fazenda
  - cobrar entrega parcial compra
requiredDeterministicTools: []
requiredExternalCapabilities:
  - erp_fazenda_compras
  - fornecedores_cotacao
requiresCrossModelAudit: false
requiresHitl: true
irreversibleAction: fechamento_compra
version: "1.0.0"
---

# POP — Compras, Cotações Ativas e Pedido-Mãe da Fazenda

## Gatilho
Acionado quando um gestor/supervisor (Nível 2+) solicita compra de insumo, peça, diesel, medicamento ou serviço para uma **Unidade**, ou quando `fazenda-estoque-recebimento` / `fazenda-sal-rotas` dispara alerta de reposição de item que não pertence à ponte B2B direta da fábrica Máxima.

## Perguntas Obrigatórias
1. Qual a **Unidade**, o **Centro de Custo** destino, o item exato (especificação técnica), a quantidade e a data limite de entrega na porteira?
2. Há fornecedores preferenciais ou restrição de marca/princípio ativo?
3. A compra será entrega única ou pedido-mãe com programação de entregas parciais?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `erp_fazenda_compras`: registro de solicitações, histórico de última compra, fornecedores homologados e pedidos-mãe abertos.
  - `fornecedores_cotacao`: envio/coleta de cotações e registro de propostas comerciais.
- **Ferramentas Determinísticas**:
  - Conferência de comparação de preço unitário + frete + prazo (posto fazenda) baseada nos dados brutos das propostas coletadas.

## Procedimento Operacional (Metodologia Máxima)
1. Validar histórico da última compra e orçamento disponível em `erp_fazenda_compras` (em coordenação com `fazenda-controladoria-matricial` quando acima da alçada).
2. Disparar cotações padronizadas para no mínimo 3 fornecedores via `fornecedores_cotacao` e agendar cobrança automática de resposta via `sleepUntil`.
3. Montar mapa comparativo objetivo (preço posto fazenda, frete, prazo de entrega, condição de pagamento e variação vs. última compra).
4. Acionar `suspend()` aguardando **Aprovação Humana** (Nível 4 ou aprovador designado da **Organização**) antes de fechar a compra ou emitir pedido-mãe.
5. Após aprovação, registrar pedido-mãe em `erp_fazenda_compras`, agendar cobranças automáticas de entregas parciais via `sleepUntil` e notificar `fazenda-estoque-recebimento` sobre a chegada prevista.

## Validações
- Exigir justificativa explícita se houver menos de 3 cotações válidas (ex.: urgência operacional ou peça exclusiva).
- Garantir vinculação obrigatória a **Unidade**, **Centro de Custo** e **Conta Gerencial** antes da aprovação.

## Aprovação Humana e Tela Vermelha
- **Ação Irreversível:** `fechamento_compra`. O agente pode cotar, montar mapa comparativo e cobrar fornecedores, mas **nunca fecha compra nem compromete orçamento sem `suspend()` e Aprovação Humana explícita**.
- Acionar **Tela Vermelha** caso o menor orçamento estoure o teto orçamentário da **Conta Gerencial** ou apresente variação anômala em relação à última compra configurada nos parâmetros da **Organização**.
