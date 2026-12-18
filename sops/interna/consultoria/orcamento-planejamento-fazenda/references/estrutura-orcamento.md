# Estrutura do orçamento da fazenda (padrão Máxima)

Referência do POP `orcamento-planejamento-fazenda`. Descreve os blocos da planilha de orçamento da Máxima (Central) e o que coletar em cada um. **Sem números**: todo valor vem de premissa confirmada pela fazenda, do histórico da própria fazenda ou de Ferramenta Determinística.

## Regras de toda premissa
- Valor, unidade, fonte, **quem confirmou** e **data**.
- Premissa que muda o desempenho só entra com a causa no orçamento (ex.: um suplemento novo entra com o custo dele e o ganho esperado; sem a causa, o número não entra).
- Nada de outra fazenda nem "média de mercado". Preço de mercado entra com fonte e data, confirmado com o dono.
- Premissa sem confirmação é pendência com quem confirma e até quando.

## Blocos

### 1. Parâmetros
- **Preços de insumos**: R$/t de matéria original, % de matéria seca, R$/kg de MS — quem confirma: compras da fazenda e nutricionista; fonte: ERP e cotações com data; ferramenta: `calcularCustoDieta`.
- **Variáveis produtivas**: custo operacional (R$/cab/dia), @ do boi e do garrote, rendimento de carcaça, GMD por fase — gerente e consultor; MaxSync (histórico da fazenda); `projetarCurvaPeso`, `calcularCustoDieta`.
- **Arrendamentos**: área, valor, indexador, vencimentos — dono ou financeiro; contratos.
- **Agricultura** (se houver): área, cultura, produtividade, custo — responsável agrícola.

### 2. Curvas de ganho
- Ganho em kg por mês, por categoria e mês do ano: sazonal a pasto (águas e seca) e constante no confinamento.
- Origem: pesagens da própria fazenda (MaxSync) e a conferência de ganho dos anos anteriores; quem confirma: gerente e consultor.
- Ferramenta: `projetarCurvaPeso` (`curvaMensalKg` com os 12 meses, ou `ganhoMensalKg`).

### 3. Evolução de rebanho
- Rebanho inicial por categoria (conferido com contagem), compras e vendas mensais por categoria, nascimentos (estação de monta), mortes, mudanças de categoria (desmama, era).
- Plano tático por pasto ou lote, com destino e mês (ex.: "Conf - Maio") e a curva de peso mensal de cada lote.
- Quem confirma: gerente e dono. Fonte: MaxSync. Ferramenta: `calcularIndicadoresRebanho` (desfrute, mortalidade, rebanho final esperado, `inventarioConfere`).

### 4. Confinamento
- Simulador por fase (adaptação → terminação): peso de entrada, consumo de MS, GMD, dias, dieta por fase, custo operacional.
- Quem confirma: nutricionista e gerente. Ferramentas: `calcularCustoDieta` (custo da dieta e da @ produzida) e `simularCenarioPecuario` (sensibilidade com as variações de GMD e de @ combinadas).

### 5. Projeção e análise de compra
- Compra: cabeças, R$/cab (com frete e comissão), peso e @ de compra, R$/@ de compra × de venda, ágio.
- Custeio R$/cab/mês por fase, tempo de permanência, custo final por animal, saldo R$/cab e %.
- Quem confirma: dono e consultor. Ferramenta: `calcularResultadoPorCabeca` (com a mortalidade da Ficha e a @ de venda da curva).

### 6. Orçamento mensal
- **Investimentos**: máquinas, fábrica de ração ou estrutura de confinamento, reforma de pastagem, cerca e água, curral — quem confirma: dono; fonte: orçamentos de fornecedor.
- **Custos operacionais por grupo**: rebanho (compra), nutrição (pasto, confinamento, sequestro), mão de obra, medicamentos, rastreabilidade — fonte: histórico do ERP por centro de custo e premissas do ano.

### 7. Plano sanitário
- Protocolo por carimbo (faixa de peso) e datas, custo por dose — quem confirma: veterinário. Vira a linha de medicamentos.

### 8. Mão de obra
- Folha, encargos, terceirizados, rotatividade, rescisões previstas — quem confirma: financeiro da fazenda; fonte: ERP.

### 9. DRE gerencial projetada
- ROB → impostos → ROL → CPV (compra de animais, nutrição, mão de obra, medicamentos, pastagem, benfeitorias, máquinas) → lucro bruto → despesas administrativas → EBITDA → D&A → EBIT → lucro líquido → lucro/ha.
- Versões: projetado; depois, ocorrido e rateado (rateio entre atividades), que o PDCA compara. Ferramenta: `calcularDreGerencial`.

### 10. Fluxo de caixa
- Investimentos, custos, despesas e receitas; fluxo mensal e acumulado; TIR.
- Calculados na planilha da Central (não há Ferramenta Determinística para fluxo nem TIR): a IA lê e cita, não recalcula. Mês com caixa negativo vira decisão do dono (financiar, adiar investimento, mudar o plano).

### 11. Conferência de ganho
- Depois do orçamento aprovado: desempenho real da recria, desfrute, mortalidade e causas por mês. É o CHECK do PDCA (`pdca-mensal-carteira`).

## Versões
- **Em construção** → **aprovada** (ok do dono, com data) → **replanejada** (nova versão, com o motivo). A aprovada é o PLAN do PDCA e não se sobrescreve.
- Metas aprovadas vão para a Ficha da Organização (`registrar_na_ficha`, tipo meta, fonte `orcamento`) só com o ok do dono.
