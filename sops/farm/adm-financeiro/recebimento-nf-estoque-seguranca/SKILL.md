---
name: recebimento-nf-estoque-seguranca
description: Recepciona mercadorias na fazenda por foto ou XML de Nota Fiscal, lança a entrada na Ferramenta Externa e monitora continuamente o estoque de segurança da Unidade.
agentId: fazenda-estoque-recebimento
directorId: dir-adm-financeiro-fazenda
front: cliente
minNivelPermissao: 1
triggers:
  - receber nota fiscal foto
  - lancar xml nf estoque
  - conferir entrega mercadoria
  - verificar estoque de seguranca
requiredDeterministicTools:
  - calcularEstoqueSeguranca
requiredExternalCapabilities:
  - ingestao_nf_xml_foto
  - erp_fazenda_estoque_escrita
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "1.0.0"
---

# POP — Recebimento de NF (Foto/XML) e Monitoramento de Estoque de Segurança

## Gatilho
Acionado quando um colaborador da **Unidade** (Nível 1+) envia foto do DANFE/Nota Fiscal, arquivo XML ou confirmação de descarga na porteira, ou pelo cron diário de conferência de estoque mínimo da **Organização**.

## Perguntas Obrigatórias
1. A mercadoria física conferiu integralmente com a quantidade, lote/validade e integridade das embalagens descritas na Nota Fiscal?
2. Qual o depósito/barracão da **Unidade** onde o material foi armazenado e a qual pedido de compra (se houver) a entrega corresponde?

## Ferramentas Externas e Determinísticas
- **Ferramentas Externas**:
  - `ingestao_nf_xml_foto`: extração estruturada de chave de acesso, emitente, CNPJ, itens, quantidades, valores e impostos a partir de XML ou foto da NF.
  - `erp_fazenda_estoque_escrita`: lançamento de entrada de estoque e consulta de saldo físico e consumo médio na **Unidade**.
- **Ferramentas Determinísticas**:
  - `calcularEstoqueSeguranca`: calcula cobertura em dias, estoque mínimo e ponto de pedido após movimentações ou auditorias diárias. **Nunca estimar cobertura de cabeça.**

## Procedimento Operacional (Metodologia Máxima)
1. Extrair os dados completos da NF via `ingestao_nf_xml_foto` (chave NF-e, fornecedor, itens, quantidades, preço unitário e valor total).
2. Cruzar a NF recebida contra o pedido de compra/pedido-mãe aberto (quando existente) para verificar preço contratado e saldo entregue vs. pendente.
3. Estando sem divergência e com confirmação física de recebimento, lançar a entrada diretamente em `erp_fazenda_estoque_escrita` e encaminhar resumo fiscal para provisão em `fazenda-controladoria-matricial`.
4. Executar `calcularEstoqueSeguranca` para os insumos críticos da **Unidade**; quando algum item cruzar o ponto de pedido, disparar alerta de reposição (`ponte-reposicao-pedido` para núcleos Máxima ou `fazenda-compras-cotacoes` para demais insumos).

## Validações
- Foto ilegível ou sem chave/itens legíveis deve ser recusada com pedido imediato de nova foto nítida ou envio do XML.
- Qualquer divergência de quantidade física, preço unitário acima do pedido ou avaria deve impedir a baixa silenciosa.

## Aprovação Humana e Tela Vermelha
- O lançamento operacional de entrada de estoque conferido não executa pagamento (a provisão financeira segue o POP do `fazenda-controladoria-matricial`).
- Acionar **Tela Vermelha** imediata ao `dir-adm-financeiro-fazenda` quando houver divergência entre NF e pedido aprovado (preço ou quantidade), mercadoria avariada/recusada na porteira ou ruptura iminente apontada por `calcularEstoqueSeguranca`.
