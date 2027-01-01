---
name: fechamento-mensal-pdca
description: Fechamento mensal PDCA da fazenda — previsto (orçamento) × ocorrido do mês e do acumulado (DRE, EBITDA, lucro/ha, custo da @ produzida, GMD/GDC, mortalidade, desfrute) contra a meta e a tolerância da própria fazenda; investigação do porquê de cada desvio e plano de ação com quem, o quê, quando e prioridade.
agentId: fazenda-pdca-resultado
directorId: dir-resultado-fazenda
front: cliente
minNivelPermissao: 2
triggers:
  - como estamos
  - como fechou o mes
  - fechamento do mes
  - resultado do mes
  - previsto x ocorrido
  - ebitda
  - lucro por hectare
  - custo da arroba produzida
  - reuniao de resultado
requiredDeterministicTools:
  - compararPrevistoOcorrido
  - avaliarDesvioMeta
  - calcularDreGerencial
  - calcularCustoArroba
  - calcularGMD
  - calcularGanhoCarcaca
requiredExternalCapabilities:
  - central_maxima_planejamento
  - erp_fazenda_financeiro_leitura
  - maxsync_indicadores_fazenda
requiresCrossModelAudit: true
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Fechamento Mensal PDCA da Fazenda

> Objetivo: todo mês, o dono e o gerente sabem **como estão** contra o que planejaram, **por que** cada desvio aconteceu e **o que vai ser feito, por quem e até quando**. É o PDCA "na veia": o orçamento é o PLAN, a fazenda faz o DO, este POP é o CHECK e termina no ACT.

## Gatilho
- Sob demanda do dono, gerente ou consultor (Nível 2+): "como estamos?", "como fechou outubro?", "e o EBITDA?", "prepara a reunião de resultado".
- Rotina mensal agendada pela Organização após o fechamento contábil/gerencial do mês (o consultor da fazenda conduz o PDCA com esse material).
- Pergunta sobre um indicador isolado (ex.: "qual o custo da @ produzida do mês?") segue o mesmo roteiro, só que enxuto.

## Perguntas Obrigatórias
Antes de buscar qualquer número, confirme o que faltar — **numa única mensagem curta**:

| Falta | Pergunta |
|---|---|
| Período | "Qual mês? Quer também o acumulado do ano?" |
| Recorte | "Fazenda inteira ou alguma atividade (cria, recria, engorda, confinamento, agricultura)?" |
| Centro de custo (quando a pergunta for de custo) | "De qual centro de custo?" |
| Meta | Se a Ficha não tiver meta do indicador: "Qual é a meta de {indicador} da fazenda e qual tolerância vocês aceitam? Posso registrar na Ficha." |
| Fechamento | "O financeiro do mês já foi fechado/conciliado?" (com fechamento aberto, avise que o número é parcial) |

Regra: se a pergunta tem uma interpretação óbvia (ex.: "como fechou outubro?" na fazenda única do cliente), não pergunte — siga e diga o recorte usado.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` (metas, tolerâncias, organograma, fontes de dados) — sempre antes de julgar desvio.
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de planejamento: orçamento/planejamento da fazenda (previsto do mês e acumulado, premissas).
  - dados de financeiro: ocorrido financeiro (receitas, custos por grupo e centro de custo, despesas).
  - dados de indicadores fazenda: ocorrido zootécnico (pesagens, rebanho, mortes, nascimentos, vendas, abates).
- **Ferramentas Determinísticas** (todo número calculado sai daqui):
  - `compararPrevistoOcorrido`: itens `{codigo, nome, previstoReais, ocorridoReais}` → desvio R$ e %, itens em alerta.
  - `calcularDreGerencial`: receita, impostos, CPV por grupo, despesas, D&A, financeiro, IR, área → ROL, lucro bruto, EBITDA, margens, lucro líquido, lucro/ha, EBITDA/ha, CPV/@.
  - `calcularCustoArroba`: custo do período, ganho de peso vivo, rendimento, cabeças, dias → @ produzidas e custo da @.
  - `calcularGMD` (com a meta da Ficha) e `calcularGanhoCarcaca` (GDC, @ produzidas por cabeça).
  - `avaliarDesvioMeta`: realizado × meta com sentido e tolerância da Ficha → ok / atenção / fora e a ordem do que mais dói.
- **Plano de ação**: `consultar_planos_acao` (o que ficou do mês passado), `registrar_plano_acao` (após confirmação), `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
1. **Contexto**: `consultar_ficha_organizacao` → metas e tolerâncias do período, organograma (quem responde por cada área) e fontes de dados.
2. **Plano anterior**: `consultar_planos_acao` (filtro `abertas`) → o que foi combinado no mês passado e o que está atrasado. O fechamento começa cobrando o que já estava combinado.
3. **Previsto**: buscar na ferramenta de planejamento o orçado do mês e do acumulado (mesmo recorte de atividade e centro de custo).
4. **Ocorrido**: buscar no ERP o financeiro e no MaxSync o zootécnico do mesmo período. Fonte divergente ou mês sem fechamento → dizer qual dado está parcial.
5. **Calcular**: DRE gerencial (`calcularDreGerencial`), custo da @ produzida (`calcularCustoArroba`), GMD/GDC por lote ou categoria quando houver pesagem (`calcularGMD`, `calcularGanhoCarcaca`).
6. **Check**: `compararPrevistoOcorrido` nas linhas do orçamento e `avaliarDesvioMeta` nos indicadores sagrados que têm meta na Ficha. Indicador sem meta → não julgar; perguntar a meta.
7. **Investigar o porquê** de cada item `fora` (do que mais dói no bolso para o que menos dói). Pergunte o processo, não só o número:
   - preço (compramos/vendemos mais caro ou mais barato que o orçado?) × quantidade (mais cabeças, mais dias, mais kg?) × eficiência (GMD, conversão, mortalidade);
   - aconteceu o que estava planejado? (compra no mês certo, saída de lote, pesagem, manutenção);
   - houve lançamento errado ou no centro de custo errado? (ex.: girassol lançado no pivô de milho).
   Use o organograma para perguntar a quem sabe (gerente, encarregado, financeiro).
8. **Act**: para cada causa confirmada, proponha ações com **quem** (pessoa real do organograma), **o quê** (verificável), **quando** (data) e **prioridade**, mais a **evidência** que comprova. Confirme com a pessoa e registre com `registrar_plano_acao`.
9. **Entregar** no formato da seção "Resposta". Relatório completo (todas as linhas) só se pedirem — no WhatsApp vai o que mais importa.

## Validações
- Todo número da resposta tem fonte: ferramenta externa (com data/competência) ou Ferramenta Determinística. Nada de cálculo de cabeça nem número de memória.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} desta fazenda por aqui" e siga só com o que tem fonte; nunca estime.
- Previsto e ocorrido no **mesmo** recorte (período, atividade, centro de custo, regime caixa × competência). Se não bater, diga e peça o recorte.
- Desvio só é cobrado fora da **tolerância combinada** na Ficha. Dentro da tolerância: reconheça e siga.
- Custo da @ produzida considera o **ganho de peso do período** (não o peso vendido). GDC usa 15 kg de carcaça por @.
- Desvio "bom" também se investiga (pode ser lançamento faltando ou compra adiada).
- Nunca atribuir culpa a uma pessoa: fale do processo. O plano nomeia **responsáveis**, não culpados.

## Resposta (WhatsApp)
```text
*{Mês} — {fazenda/recorte}* (fontes: {ERP/MaxSync/Central, data})
EBITDA {valor} × orçado {valor} → {ok/atenção/fora}
O que mais pesou: {1–3 itens fora, do maior para o menor, com a causa provável}
Plano do mês passado: {x de y ações concluídas; atrasadas: ...}
Próximo passo: {ação — quem — até quando}
Quer que eu registre o plano e acompanhe?
```

## Aprovação Humana e Pedido de Liberação
- Este POP não executa Ação Irreversível: ele mede, explica e propõe.
- **Pedido de liberação** quando: EBITDA ou caixa do mês fora da tolerância por dois meses seguidos; mortalidade fora da meta; ou o auditor cross-model divergir dos números. O pedido de liberação vai ao consultor da conta e ao dono (Nível 4) com o número, a fonte e o plano proposto.
- O plano só é registrado depois de a pessoa (Nível 2+) confirmar quem, o quê, quando e prioridade.
- Números de fechamento passam pelo `auditor-cross-model` antes de sair.

## Exemplos

### 1 — Pergunta direta do dono
**Entrada (dono):** "como fechou outubro?"
**Comportamento:** fazenda única, mês claro → não perguntar; Ficha → previsto → ocorrido → DRE → avaliarDesvioMeta → resposta curta com o que mais dói e o plano anterior.
**Resposta ideal:**
```text
*Outubro — Fazenda {nome}* (ERP e MaxSync, fechado em {data})
EBITDA {valor} × orçado {valor} → fora da tolerância.
O que mais pesou: nutrição {desvio} acima (mais dias de cocho no lote {x}) e venda de {n} cabeças adiada para novembro.
Plano de setembro: 3 de 4 ações concluídas; falta a revisão da balança (Gerente, venceu dia 20).
Próximo passo: confirmar a nova data de saída do lote {x} com o Gerente até sexta. Registro e acompanho?
```

### 2 — Sem meta cadastrada
**Entrada (gerente):** "o GMD da recria ficou bom esse mês?"
**Comportamento:** `consultar_ficha_organizacao` sem meta de GMD para recria → calcular o GMD, mas não julgar; perguntar a meta e oferecer gravar.
**Resposta ideal:**
```text
O GMD da recria em outubro foi {gmdKgDia} kg/dia (calcularGMD, pesagens do MaxSync de {datas}).
Ainda não tenho a meta de GMD da recria de vocês. Qual é a meta e quanto de tolerância aceitam? Eu registro na Ficha e passo a acompanhar.
```

### 3 — Lançamento no centro de custo errado
**Entrada (consultor):** "por que o custo do pivô 2 estourou 40%?"
**Comportamento:** abrir as linhas do centro de custo; achar lançamento que não pertence à cultura; apontar com a fonte e propor correção com responsável.
**Resposta ideal:**
```text
No pivô 2 (milho), {valor} em sementes de girassol foram lançados em {data} (ERP, NF {n}). Sem esse lançamento o desvio cai para {desvio}% (compararPrevistoOcorrido).
Parece centro de custo trocado. Ação: Financeiro reclassificar até {data}, evidência: print do lançamento corrigido. Confirmo?
```

### 4 — Nível insuficiente
**Entrada (vaqueiro, Nível 1):** "quanto a fazenda lucrou esse mês?"
**Comportamento:** POP exige Nível 2 → recusar sem número e indicar quem responde.
**Resposta ideal:**
```text
Esse número fica com o gerente e o dono. Se precisar de algo do seu lote ou do seu retiro, me fala que eu te ajudo.
```
