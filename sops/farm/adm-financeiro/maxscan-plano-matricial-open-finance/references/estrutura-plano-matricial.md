# Estrutura de Referência — Plano de Contas Matricial (Metodologia Máxima)

O **Plano de Contas Matricial** cruza horizontalmente **Contas Gerenciais** (natureza do gasto/receita) e verticalmente **Centros de Custo** (frentes produtivas da **Unidade**).

## Dimensão Vertical — Centros de Custo (Colunas)
- **Confinamento:** engorda intensiva em currais, trato diário, balança e vagões.
- **Pasto (Cria / Recria / Engorda):** manejo extensivo/semi-intensivo, sal mineral, cercas e reforma de pastagens.
- **Lavoura / Integração (Soja, Milho, Silagem, Café):** custeio agrícola e produção de volumoso/grãos.
- **Administrativo / Holding:** estrutura compartilhada que requer rateio determinístico via `ratearPlanoMatricial`.

## Dimensão Horizontal — Contas Gerenciais (Linhas)
- **Receitas:** venda de boi gordo, venda de reposição, venda agrícola, outras receitas operacionais.
- **Custos Diretos:** Nutrição/Sal/Núcleos, Compra de Animais, Sanidade/Medicamentos, Sementes/Fertilizantes/Herbicidas, Diesel e Lubrificantes.
- **Custos Operacionais e Despesas:** Mão de Obra e Encargos, Manutenção de Máquinas e Benfeitorias, Energia, Fretes, Despesas Financeiras e Impostos.
- **Investimentos:** Máquinas, Infraestrutura de Confinamento, Reforma Estrutural de Pastagem.

> Regra metodológica: despesas compartilhadas entre múltiplos **Centros de Custo** devem sempre ser rateadas pela **Ferramenta Determinística** `ratearPlanoMatricial`, preservando fechamento exato ao centavo.
