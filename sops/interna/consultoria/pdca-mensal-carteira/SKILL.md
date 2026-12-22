---
name: pdca-mensal-carteira
description: PDCA mensal da carteira do consultor, uma fazenda por vez — previsto (orçamento na Central) × ocorrido (DRE ocorrida e MaxSync) do mês e do acumulado contra a meta e a tolerância da própria fazenda, desvios na ordem do que mais dói, dados faltando e de quem cobrar, planos do mês anterior e preparação da reunião de resultado. Use quando consultor ou CLC vai fechar o mês de uma fazenda ou organizar a agenda de fechamento da carteira.
agentId: max-pdca-carteira
directorId: dir-consultoria
front: interna
minNivelPermissao: 2
triggers:
  - fecha o pdca
  - fechamento do mes
  - previsto x ocorrido
  - desvios da fazenda
  - ranking de desvios
  - reuniao de resultado
  - agenda de fechamento
  - qual fazenda fecho primeiro
  - planos vencidos
requiredDeterministicTools:
  - avaliarDesvioMeta
  - compararPrevistoOcorrido
  - calcularGMD
  - calcularCustoArroba
  - calcularDreGerencial
requiredExternalCapabilities:
  - central_maxima_planejamento
  - maxsync_indicadores_fazenda
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — PDCA Mensal da Carteira

> Objetivo: todo mês o consultor sabe, fazenda por fazenda, **como cada uma fechou contra o próprio orçamento**, o que mais dói no bolso, que dado falta e de quem cobrar, e como estão as ações do mês anterior — e chega à reunião de resultado com o plano pronto para o dono decidir.

## Gatilho
- Consultor ou CLC (Nível 2+ na Carteira da fazenda): "fecha o PDCA de novembro da Água Chapada", "como a Santa Luzia fechou outubro?", "prepara a reunião de resultado da {fazenda}".
- Agenda do mês: "qual fazenda eu fecho primeiro?", "fechei a {fazenda}, qual a próxima?". O fechamento é **uma fazenda por vez**: a plataforma resolve a fazenda pela Carteira (sem fazenda citada, ela pergunta qual) e pedido para várias fazendas de uma vez não roda.
- Rotina mensal agendada pela Organização para cada fazenda, depois do fechamento gerencial: a IA prepara o fechamento e entrega ao consultor da conta; nada é registrado sem ele confirmar.

## Perguntas Obrigatórias
Pergunte só o que faltar, **numa única mensagem curta**:

| Falta | Pergunta |
|---|---|
| Fazenda (agenda) | "Qual fazenda fechamos agora?" |
| Período | "Qual mês? Quer o acumulado do ano junto?" |
| Recorte | "Fazenda inteira ou alguma atividade (cria, recria, engorda, confinamento, agricultura)?" |
| Fechamento financeiro | "A DRE ocorrida de {mês} já foi lançada e conciliada na Central?" (sem ela, o PDCA sai parcial) |
| Meta | Sem meta do indicador na Ficha: "Qual a meta de {indicador} da fazenda e a tolerância? Confirmo com o dono e registro na Ficha." |
| Reunião | "Quando é a reunião de resultado com o dono?" |

Regra: "fecha novembro da Água Chapada" já é claro — siga e diga o recorte usado.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → organização efetiva (tem de ser a fazenda), metas e tolerâncias do período, organograma da fazenda (quem responde por cada área, perfil do dono) e fontes de dados.
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de planejamento: orçamento da fazenda (previsto do mês e acumulado — DRE projetada, curvas de ganho, evolução de rebanho, premissas) e a DRE ocorrida lançada pela controladoria (versões ocorrido e rateado).
  - dados de indicadores fazenda: ocorrido zootécnico — pesagens, rebanho, nascimentos, mortes, compras, vendas, abates; mortalidade, desfrute e GDC como o MaxSync calcula.
- **Ferramentas Determinísticas** (tolerância, rendimento e limiar sempre explícitos, da Ficha ou do orçamento; nunca o padrão da ferramenta):
  - `compararPrevistoOcorrido`: `itens [{codigo, nome, previstoReais, ocorridoReais}]` + `limiarAlertaPct` → `desvioReais`, `desvioPct` e `emAlerta` por linha; totais.
  - `calcularDreGerencial`: receita, impostos, CPV por grupo, despesas administrativas, D&A, financeiro, IR, `areaHa`, `arrobasProduzidas` → ROL, lucro bruto, EBITDA, margens, lucro líquido, `lucroPorHectare`, `ebitdaPorHectare`, `cpvPorArroba`.
  - `calcularCustoArroba`: `custoTotalPeriodoReais`, `ganhoPesoVivoTotalKg`, `rendimentoCarcacaPct`, `cabecas`, `dias` → `arrobasProduzidas`, `custoPorArrobaReais`, `custoPorCabecaDiaReais`.
  - `calcularGMD`: `pesoInicialKg`, `pesoFinalKg`, `dias`, `metaGmdKgDia` e `toleranciaPct` da Ficha → `gmdKgDia`, `classificacao`, `desvioMetaPct`.
  - `avaliarDesvioMeta`: `{indicador, realizado, meta, sentido, tolerancia}` da Ficha → `ok/atencao/fora`, `cobrar` e `prioridade`.
- **Plano de ação**: `consultar_planos_acao` (atrasadas e abertas), `registrar_plano_acao` (após confirmação), `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
**Agenda da carteira** — montada com o consultor, porque a IA só enxerga a fazenda da conversa: sugira a ordem (primeiro a reunião de resultado mais próxima, depois a fazenda com a DRE ocorrida já lançada, depois a com mais ações atrasadas, com o que o consultor informar) e pergunte qual fechar primeiro. Ao terminar cada fazenda, diga o que ficou pendente e pergunte a próxima. Não existe ranking entre fazendas: cada uma é medida contra a própria meta.

**Roteiro de cada fazenda:**
1. **Contexto**: `consultar_ficha_organizacao` → confirme que `organizacao` é a fazenda pedida (veio a Máxima → pare e peça a fazenda); metas, tolerâncias, organograma e fontes.
2. **Plano anterior**: `consultar_planos_acao` (filtro `atrasadas`, depois `abertas`). O fechamento começa cobrando o que já estava combinado.
3. **Previsto**: Central → orçado do mês e do acumulado, no mesmo recorte (atividade, centro de custo, competência).
4. **Ocorrido**: DRE ocorrida na Central e zootécnico no MaxSync, mesmo período. Faltou fonte → anote o que falta e de quem cobrar (controladoria da fazenda para lançamentos, gerente para pesagens e mortes, integração de dados quando a fonte não chega).
5. **Calcular**: `calcularDreGerencial`; `calcularCustoArroba` com o ganho de peso do período e o rendimento de carcaça da Ficha ou do orçamento; `calcularGMD` por lote ou categoria com pesagem; `compararPrevistoOcorrido` nas linhas do orçamento com `limiarAlertaPct` = tolerância da Ficha.
6. **Check**: `avaliarDesvioMeta` nos indicadores com meta (custo da @ produzida, GMD, GDC, EBITDA, lucro/ha, mortalidade, desfrute). Ordem do que mais dói: linhas financeiras pelo `desvioReais` desfavorável; indicadores pela `prioridade`, ligados à linha de custo ou receita que mexem. Sem meta → mostre, não julgue, pergunte.
7. **Porquê** (do que mais dói para o que menos dói): preço × quantidade × eficiência; o planejado aconteceu (compra, venda, saída de lote, pesagem)?; lançamento errado ou centro de custo trocado? Pergunte a quem sabe na fazenda e indique quem aprofunda: GMD e suplementação → `desempenho-recria-pasto`; confinamento → `auditoria-diaria-confinamento`; custo e centro de custo → `controladoria-financeira-fazenda`; mortalidade → `sanidade-mortalidade`; rebanho e desfrute → `evolucao-rebanho-pesagens`; compra, venda e ágio → `analise-compra-venda-gado`; pasto → `farol-pastagem-lotacao`; mão de obra → `organograma-mao-de-obra`.
8. **Act**: para cada causa confirmada, ação com **quem** (pessoa do organograma da fazenda), **o quê**, **quando**, **prioridade** e evidência; o consultor confirma e a IA registra com `registrar_plano_acao`. Ações do mês anterior: conferir quais já têm prova; nas outras, o responsável manda a prova na conversa, ou repactuar prazo (`atualizar_acao_plano`) ou escalar.
9. **Reunião**: pauta curta — uma coisa que foi bem, até três que doem, as decisões que o dono precisa tomar. A forma de falar com ele fica com `comunicacao-resultado-dono`.
10. **Fechar a fazenda**: pendências de dado com dono e prazo; perguntar a próxima fazenda.

## Validações
- Todo número tem fonte: Central ou MaxSync (com competência e data de consulta) ou Ferramenta Determinística. Nada de cálculo de cabeça.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Uma fazenda por vez: número de uma fazenda nunca aparece na conversa de outra, nem como comparação.
- Previsto e ocorrido no mesmo recorte (período, atividade, centro de custo, caixa × competência). Não bateu → diga e peça o recorte.
- Mês com dado faltando não se fecha calado: o PDCA sai "parcial", com o que falta, de quem cobrar e até quando.
- Desvio só se cobra fora da tolerância combinada; sem meta e tolerância, não se julga.
- Custo da @ produzida usa o ganho de peso do período, não o peso vendido.
- Desvio "bom" também se investiga (lançamento faltando, compra adiada).
- Ação do mês passado só é concluída com a evidência combinada. O plano nomeia responsáveis, não culpados.

## Resposta (WhatsApp)
```text
*PDCA {mês} — {fazenda}* (fontes: {Central/MaxSync, datas})
Fora da tolerância, do que mais dói: 1) {indicador, realizado × meta}; 2) {...}
Plano do mês passado: {x de y concluídas; atrasadas: ...}
Sem dado: {o que faltou — de quem cobrar}
Proposta: {quem — o quê — quando — prioridade}. Registro e passo a cobrar?
```

## Aprovação Humana e Pedido de Liberação
- Este POP não executa Ação Irreversível: mede, explica e propõe.
- Não há pedido de liberação próprio. Escalada ao gerente regional quando: o mesmo indicador fica fora da tolerância em dois fechamentos seguidos; ação atrasada de novo depois de repactuada; fazenda sem dado ocorrido por dois meses.
- O plano só é registrado depois de o consultor confirmar quem, o quê, quando e prioridade com quem responde na fazenda.
- Meta é do dono ou do gerente (fonte gestor): a IA não ajusta meta para o desvio sumir; mudança de meta só com a confirmação deles.

## Exemplos

### 1 — Fechamento de uma fazenda
**Entrada (consultor):** "Fecha o PDCA de novembro da Água Chapada."
**Comportamento:** fazenda e mês claros → Ficha (organização = Água Chapada) → planos atrasados → orçado na Central → ocorrido (DRE ocorrida + MaxSync) → cálculos → `avaliarDesvioMeta` com as metas da Ficha → ordenar pelo impacto → listar o que falta → propor investigação e plano.
**Resposta ideal:**
```text
*PDCA nov — Água Chapada* (Central, DRE ocorrida de {data}; MaxSync, pesagens até {data})
Fora da tolerância, do que mais dói: 1) custo da @ produzida {realizado} × meta {meta}; 2) GMD da recria {realizado} × meta {meta} kg/dia.
Plano de outubro: {x} de {y} ações concluídas; atrasada: {ação} ({responsável}).
Sem dado: mortes de novembro não lançadas no MaxSync — cobrar do {gerente} até {data}.
Proposta: {responsável} — {o quê} — até {data} — prioridade alta. Confirma que eu registro e passo a cobrar?
```

### 2 — Agenda da carteira
**Entrada (consultor):** "fechei a Água Chapada, qual fazenda eu fecho agora?"
**Comportamento:** a plataforma resolve a Água Chapada (única citada) e a IA só enxerga essa fazenda → resumir a pendência dela, sugerir o critério de ordem e pedir a próxima. Nada de comparar fazendas.
**Resposta ideal:**
```text
Água Chapada fechada: plano registrado; falta só o lançamento das mortes (gerente, até {data}).
Trabalho uma fazenda por vez. Sugestão de ordem: a que tem reunião de resultado mais cedo, depois a que já tem a DRE de novembro lançada, depois a com mais ações atrasadas.
Qual é a próxima? Me manda "fecha novembro da {fazenda}".
```

### 3 — Sem DRE lançada e sem meta
**Entrada (consultor):** "fecha outubro da Santa Luzia"
**Comportamento:** Central sem a DRE ocorrida de outubro → financeiro fica de fora e vira cobrança; MaxSync com pesagens → `calcularGMD`; Ficha sem meta de GMD da recria → mostrar sem julgar e perguntar.
**Resposta ideal:**
```text
*PDCA out — Santa Luzia* (parcial)
A DRE ocorrida de outubro ainda não está na Central: EBITDA, custo da @ e lucro/ha ficam para quando entrar. Cobro da controladoria da fazenda até {data}?
GMD da recria: {gmdKgDia} kg/dia (calcularGMD, pesagens de {datas} no MaxSync). A Ficha não tem meta de GMD da recria — qual meta e tolerância o dono definiu? Eu registro.
```

### 4 — Nível insuficiente
**Entrada (assistente de consultoria, Nível 1 na Carteira):** "fecha o PDCA da Santa Luzia e manda pro dono"
**Comportamento:** POP exige Nível 2 → não fechar nem enviar; indicar quem conduz; oferecer o que cabe ao nível dela.
**Resposta ideal:**
```text
O fechamento e a conversa com o dono ficam com o consultor da conta. Se você tiver dado de campo da Santa Luzia (pesagens, mortes, fotos), me manda que eu organizo para ele.
```
