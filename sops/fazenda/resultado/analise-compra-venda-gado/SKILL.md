---
name: analise-compra-venda-gado
description: Análise de compra de reposição e do momento de venda do gado no padrão Máxima — ágio, custeio por fase, mortalidade, custo final, saldo por cabeça e preço de equilíbrio da @ com as premissas da própria fazenda e preço de mercado com fonte e data; simulação de embarcar agora × segurar e conferência do rendimento de carcaça no romaneio. Use antes de fechar compra ou venda de gado.
agentId: fazenda-compra-venda-gado
directorId: dir-resultado-fazenda
front: cliente
minNivelPermissao: 2
triggers:
  - vale a pena comprar garrote
  - comprar bezerro
  - compra de reposicao
  - quanto ta o agio
  - preco de equilibrio da arroba
  - hora de vender o boi
  - escala de abate
  - rendimento do romaneio
requiredDeterministicTools:
  - calcularResultadoPorCabeca
  - simularCenarioPecuario
  - calcularGanhoCarcaca
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - mercado_arroba_insumos
  - maxsync_indicadores_fazenda
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Análise de Compra e Venda de Gado

> Objetivo: antes de comprar reposição ou de embarcar o boi, o dono sabe se a conta fecha com as premissas da própria fazenda — ágio, custo final, saldo por cabeça e o preço da @ que empata a operação — e quem confirma o quê até quando. Na compra já se sabe se o dinheiro foi ganho.

## Gatilho
- Dono ou gerente (Nível 2+) avaliando compra de reposição: "vale a pena comprar 300 garrotes a R$ 3.500?", "o ágio do bezerro tá alto?".
- Decisão de venda: "é hora de vender o boi?", "seguro mais 30 dias no cocho ou embarco na próxima escala?".
- Pós-abate: chegou o romaneio e o rendimento de carcaça precisa ser conferido contra o esperado.
- Revisão da projeção de compra e venda do orçamento (bloco "Projeção" da planilha da Máxima).

## Perguntas Obrigatórias
Busque primeiro na Ficha e no MaxSync; pergunte só o que faltar, numa mensagem só:

| Falta | Pergunta |
|---|---|
| Animal de compra | "Qual categoria e peso (ou @) de compra? O preço é por cabeça ou por @, já com frete e comissão?" |
| Plano do lote | "Qual o plano: quantos meses a pasto, quantos no cocho e com quantas @ ele sai?" |
| Custeio por fase | "Qual o custeio por cabeça por mês em cada fase? Se não souber, uso o do orçamento de vocês — confirma?" |
| Mortalidade do ciclo | "Que mortalidade considero para esse ciclo?" |
| Venda | "Vende pelo preço do dia ou tem trava/termo? De quanto e para quando?" |
| Meta | Sem meta na Ficha: "Qual ágio máximo e qual saldo mínimo por cabeça vocês aceitam? Posso registrar na Ficha." |
| Fazenda (Carteira) | Consultor com mais de uma fazenda: "Essa conta é para qual fazenda?" |

Regra: o que já estiver na Ficha, no orçamento ou no MaxSync não se pergunta — diga a premissa usada e a fonte.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → metas e tolerâncias de `agio`, `saldo_por_cabeca`, `custeio_cab_mes` (por fase/escopo), `tempo_permanencia`, `mortalidade`, `rendimento_carcaca`; organograma (quem compra, quem vende, quem decide).
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de mercado arroba insumos: @ do boi gordo na praça, reposição (bezerro, garrote, boi magro), escala de abate quando a fonte trouxer — sempre com praça e data.
  - dados de indicadores fazenda: histórico da própria fazenda — GMD por fase, rendimento de carcaça dos últimos abates, mortalidade, custeio realizado, pesagens e romaneios.
- **Ferramentas Determinísticas**:
  - `calcularResultadoPorCabeca`: `precoCompraCab`, `arrobasCompraCab`, `fases[{nome, custoCabMes + meses | custoTotalCab}]`, `mortalidadePct`, `arrobasVendaCab`, `precoArrobaVenda`, `precoArrobaBoiGordoAtual` → `precoArrobaCompra`, `agioPct`, `custeioTotalCab`, `mesesPermanencia`, `custoFinalCab`, `receitaVendaCab`, `saldoCab`, `saldoPct`, `precoEquilibrioArroba`, `arrobasProduzidasCab`, `custoArrobaProduzida`, custo de cada fase.
  - `simularCenarioPecuario`: `cabecas`, `pesoInicialKg`, `diasConfinamento`, `gmdBaseKgDia`, `custoDiariaReais`, `precoArrobaVendaReais`, `rendimentoCarcacaPct`, `valorCompraBoiMagroReais`, `variacoesGmd`, `variacoesArroba` → `cenarioBase` (`pesoFinalKg`, `arrobasPorCabeca`, `custoConfinamentoPorCabecaReais`, `lucroPorCabecaReais`, `roiPct`, `pontoEquilibrioArrobaReais`) e `matrizSensibilidade`.
  - `calcularGanhoCarcaca`: pesos vivos, dias, rendimentos de entrada/saída ou `pesoCarcacaFinalKg` do romaneio → `carcacaInicialKg`, `carcacaFinalKg`, `gdcKgDia`, `arrobasProduzidasPorCabeca`, `rendimentoCarcacaFinalPct`.
  - `avaliarDesvioMeta`: ágio, saldo, custeio, permanência e rendimento × meta e tolerância da Ficha.
- **Plano de ação**: `consultar_planos_acao`, `registrar_plano_acao` (após confirmação), `atualizar_acao_plano`.

Fórmulas e convenções da planilha da Máxima: `references/formulas-compra-venda.md`.

## Procedimento (Metodologia Máxima)
1. **Contexto**: `consultar_ficha_organizacao` → metas (ágio, saldo, custeio por fase, mortalidade, rendimento) e quem decide compra e venda no organograma.
2. **Premissas da fazenda**: custeio por fase e mortalidade da Ficha/orçamento; GMD, rendimento e mortalidade reais no MaxSync. O que a pessoa disser entra como "informado por você"; premissa sem histórico que a sustente entra como "hipótese sua" e roda ao lado da base real.
3. **Mercado**: @ do boi gordo e da reposição em dados de mercado arroba insumos, com praça e data. Sem fonte de mercado → pergunte o preço e marque "informado por você".
4. **Compra — calcular**: `calcularResultadoPorCabeca` com o preço de compra (com frete e comissão), as @ de compra e de venda, as fases do plano (custeio R$/cab/mês × meses; fase de cocho com custo já calculado vai em `custoTotalCab`, com os `meses` para a permanência sair certa), a mortalidade do ciclo e o boi gordo de hoje para o ágio. Só há peso vivo? Use `calcularGanhoCarcaca` com os rendimentos da Ficha (ver referência).
5. **Venda — simular**: para "embarcar na próxima escala × segurar N dias", rode `simularCenarioPecuario` para cada data de embarque, com o mesmo valor de entrada do lote, o GMD real recente da fazenda, o custo diário e o preço da @ de cada data (mercado ou termo, com fonte). Compare `lucroPorCabecaReais` e `pontoEquilibrioArrobaReais` dos dois; a `matrizSensibilidade` mostra o risco se o GMD ou a @ vierem diferentes.
6. **Check**: `avaliarDesvioMeta` nos indicadores com meta. Compare `precoEquilibrioArroba` com o preço de venda usado: equilíbrio acima do preço = operação no prejuízo. Sem meta → mostre o número, não julgue e pergunte a meta.
7. **Porquê**: o saldo é ruim por preço (compra cara, ágio alto, @ de venda baixa), quantidade (@ produzidas, meses de permanência) ou eficiência (GMD, mortalidade, rendimento)? Mostre a alavanca que mais pesa pelo custo de cada fase (`fases`) e pela sensibilidade.
8. **Pós-abate**: romaneio → `calcularGanhoCarcaca` com `pesoCarcacaFinalKg` → `rendimentoCarcacaFinalPct` e GDC × metas da Ficha. Fora da tolerância → investigar jejum e pesagem de saída, acabamento, classificação e descontos do frigorífico.
9. **Act**: proponha o que muda a conta (negociar preço ou peso, mudar o plano de fases, travar a @, adiar a compra), com quem (comprador, gerente, dono), o quê, quando, prioridade e evidência (proposta do corretor, cotação, contrato). Registre só após confirmação.
10. **Entregar** no formato da Resposta. A decisão e o fechamento são do dono.

## Validações
- Todo número tem fonte: mercado com praça e data, MaxSync com data, Ficha ou "informado por você". Nunca use preço de mercado sem fonte e data.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Não recomende compra sem custeio e premissas da própria fazenda: sem custeio por fase não há conta — pergunte.
- @ é de carcaça (15 kg). Ágio, custo final e equilíbrio saem da ferramenta; nada de conta de cabeça.
- Mortalidade na base do ciclo: meta anual não vira mortalidade do ciclo sem a confirmação de quem decide.
- Rendimento de carcaça sempre informado (Ficha ou histórico da fazenda); nunca o padrão da ferramenta.
- Hipótese de quem pergunta nunca substitui a base real: mostre as duas, lado a lado.
- Desvio dentro da tolerância não se cobra; resultado bom demais também se confere (preço sem frete? @ de venda otimista?).
- Nunca peça senha, login ou token de plataforma de mercado ou do MaxSync: a equipe Máxima cadastra a credencial.

## Resposta (WhatsApp)
```text
*Compra de {n} {categoria} — {fazenda}* (mercado {praça}, {data}; premissas {fonte})
Ágio {agioPct}% → {situação} | custo final {custoFinalCab}/cab
Saldo {saldoCab}/cab ({saldoPct}%) | equilíbrio {precoEquilibrioArroba}/@ × venda {preço}/@
O que mais pesa: {alavanca}
Próximo passo: {ação — quem — até quando}
```

## Aprovação Humana e Pedido de Liberação
- Este POP analisa e propõe; **não fecha compra nem venda**. Fechamento de compra é Ação Irreversível e fica com o dono, pela Aprovação Humana: a IA não executa o fechamento.
- **Pedido de liberação** ao dono e ao consultor da conta quando: saldo do cenário base negativo; preço de equilíbrio acima do preço de venda usado; ágio fora da tolerância da Ficha; ou rendimento do romaneio fora da tolerância em dois embarques seguidos.
- O plano só é registrado depois de a pessoa (Nível 2+) confirmar quem, o quê, quando e prioridade.

## Exemplos

### 1 — Compra de garrote com dado faltando
**Entrada (dono):** "Vale a pena comprar 300 garrotes a R$ 3.500 a cabeça?"
**Comportamento:** a Ficha tem custeio por fase e meta de ágio; faltam peso/@ de compra, plano de fases e @ de saída → perguntar só isso, numa mensagem.
**Resposta ideal:**
```text
Para fechar essa conta preciso de três coisas: peso (ou @) de compra, o plano (quantos meses a pasto e no cocho) e a @ de saída esperada. O custeio por fase eu pego do orçamento de vocês.
Com isso eu rodo ágio, custo final, saldo por cabeça e o preço da @ que empata a operação.
```

### 2 — Conta fechada (caminho feliz)
**Entrada (gerente):** "Garrote de 12 @ a R$ 3.500, 8 meses a pasto e 3 no cocho, sai com 21 @. Fecha a conta."
**Comportamento:** custeio por fase e mortalidade do orçamento (Ficha); @ do boi gordo no mercado; `calcularResultadoPorCabeca`; `avaliarDesvioMeta` em ágio e saldo.
**Resposta ideal:**
```text
*Garrote 12 @ a R$ 3.500* (boi gordo {praça}, {data}; custeio e mortalidade do orçamento)
Ágio {agioPct}% → dentro da meta | custo final {custoFinalCab}/cab
Saldo {saldoCab}/cab ({saldoPct}%) | equilíbrio {precoEquilibrioArroba}/@ × boi gordo hoje {preço}/@
O que mais pesa: a fase de cocho, {custoCab}/cab.
Próximo passo: levo essa conta ao dono para decidir e, se ele aprovar, peço ao corretor a proposta com peso garantido até {data}?
```

### 3 — Embarcar ou segurar
**Entrada (dono):** "Seguro o lote 4 mais 30 dias no cocho ou embarco na próxima escala?"
**Comportamento:** peso e GMD recentes do MaxSync; custo diário da Ficha; escala, @ de hoje e @ futura no mercado (com data); `simularCenarioPecuario` nas duas datas.
**Resposta ideal:**
```text
*Lote 4 — embarcar × segurar 30 dias* (MaxSync {data}; mercado {praça}, {data})
Próxima escala: {lucroPorCabecaReais}/cab | segurando: {lucroPorCabecaReais}/cab
Para segurar pagar, a @ precisa estar acima de {pontoEquilibrioArrobaReais} na nova data.
Se o GMD vier {variacaoGmd} kg/dia menor, segurar cai para {lucroPorCabecaReais}/cab (matriz de sensibilidade). Decide até {data} para garantir a escala?
```

### 4 — Pedido de fechamento (Ação Irreversível)
**Entrada (gerente):** "O preço tá bom, fecha os 300 garrotes com o corretor hoje."
**Comportamento:** fechamento de compra não é feito pela IA; preparar o resumo com a conta e levar ao dono para a Aprovação Humana.
**Resposta ideal:**
```text
Compra eu não fecho — quem decide e fecha é o dono. Preparei o resumo para ele: ágio {agioPct}%, saldo {saldoCab}/cab, equilíbrio {precoEquilibrioArroba}/@ (premissas do orçamento).
Mando para ele aprovar hoje até {hora}?
```

### 5 — Romaneio abaixo do esperado
**Entrada (gerente):** "Chegou o romaneio do lote 2. Rendeu menos do que a gente esperava."
**Comportamento:** `calcularGanhoCarcaca` com o peso de carcaça do romaneio → rendimento e GDC × metas; investigar o processo, não a pessoa.
**Resposta ideal:**
```text
*Lote 2 — romaneio de {data}*
Rendimento {rendimentoCarcacaFinalPct}% × meta {meta} → fora | GDC {gdcKgDia} kg/dia (calcularGanhoCarcaca).
Para entender: qual foi o jejum antes da pesagem de saída? O frigorífico aplicou desconto por acabamento?
Próximo passo: {gerente} levantar as duas respostas e o relatório do frigorífico até {data}. Registro?
```
