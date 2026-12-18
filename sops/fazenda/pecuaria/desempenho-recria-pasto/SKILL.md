---
name: desempenho-recria-pasto
description: Acompanha o ganho da recria e da engorda a pasto (GMD e GDC) contra a curva sazonal planejada da fazenda e a meta da Ficha para o mesmo período, cuida da suplementação (sal e proteinado — consumo, estoque de segurança e rotas de distribuição com GPS) e monta o plano quando a curva desvia, sem nunca comparar ganho de seca com meta de águas.
agentId: fazenda-recria-suplementacao
directorId: dir-negocios-pecuaria
front: cliente
minNivelPermissao: 1
triggers:
  - ganho da recria
  - ganho a pasto
  - curva de ganho
  - suplementacao
  - consumo de sal
  - proteinado
  - cocho do pasto vazio
  - rota do sal
  - quando o lote sai
requiredDeterministicTools:
  - calcularGMD
  - calcularGanhoCarcaca
  - projetarCurvaPeso
  - calcularEstoqueSeguranca
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - maxsync_pastagens_lotes
  - maxsync_rotas_sal_gps
  - estoque_insumos_leitura
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Desempenho da Recria a Pasto e Suplementação

> Objetivo: cada lote a pasto ganha o que a curva planejada da fazenda prevê para aquele período, com o suplemento certo chegando no cocho; quando a curva desvia, a fazenda sabe por quê e quem faz o quê, antes de perder peso e tempo de permanência.

## Gatilho
- Pesagem de lote a pasto lançada no MaxSync ou informada: "pesamos o lote 7 hoje".
- Rotina mensal: ganho de cada lote × curva do mês.
- Suplemento: cocho vazio, consumo fora da meta, estoque baixo na bombona ou na fábrica, rota do sal não feita.
- Projeção: "quando o lote sai?", "com que peso entra no confinamento?".

## Perguntas Obrigatórias
| Falta | Pergunta |
|---|---|
| Lote e categoria | "Qual lote (ou pasto) e qual categoria — bezerro, garrote, novilha?" |
| Pesagens | "Qual o peso médio na pesagem anterior e na atual, com as datas? Foram no mesmo padrão (jejum, horário)?" |
| Curva do período | "Qual o ganho planejado para essa categoria em {meses}? Eu gravo a curva na ficha." |
| Rendimento (GDC) | "Qual rendimento de carcaça vocês usam na entrada e na saída desse lote?" |
| Suplemento | "Qual produto está no cocho e quanto sai por dia?" |
| Estoque | "Quantos dias a fábrica leva para entregar e qual margem de segurança vocês querem?" |

Regra: pergunte só o que faltar, numa mensagem; curva, metas e rendimentos vêm da Ficha.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → curva sazonal da fazenda por categoria (ganho em kg/mês, de janeiro a dezembro, na Ficha ou no planejamento do MaxSync indicado como fonte), metas `gmd`, `gdc` e `tempo_permanencia` com tolerância e período, meta de consumo de cada suplemento, margem de segurança do estoque, rendimentos e o responsável de cada lote e rota.
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado): dados de pastagens lotes (lotes, pastos, cabeças, pesagens), dados de rotas sal GPS (rota planejada × feita, coordenada e horário de cada cocho, quantidade lançada) e dados de estoque insumos (bombona, fábrica, produto batido).
- **Ferramentas Determinísticas**:
  - `projetarCurvaPeso` — `pesoInicialKg`, `mesInicial`, `anoInicial`, `fases` (`nome`, `meses`, `curvaMensalKg` com os 12 valores da curva da fazenda), `rendimentoCarcacaFinalPct` → `linhas` (competência, ganho, peso), `pesoFinalKg`, `gmdMedioKgDia`, `arrobasFinais`.
  - `calcularGMD` — `pesoInicialKg`, `pesoFinalKg`, `dias`, `metaGmdKgDia` (planejado do período), `toleranciaPct` (da Ficha) → `ganhoTotalKg`, `gmdKgDia`, `classificacao`, `desvioMetaPct`.
  - `calcularGanhoCarcaca` — pesos, `dias`, rendimentos inicial e final, `cabecas` → `gdcKgDia`, `arrobasProduzidasPorCabeca`, `arrobasProduzidasTotal`.
  - `calcularEstoqueSeguranca` — `estoqueAtualKg`, `consumoDiarioKg`, `leadTimeFabricaDias`, `margemSegurancaDias` (da Ficha) → `diasCobertura`, `pontoReposicaoKg`, `precisaRepor`, `quantidadeSugeridaReposicaoKg`, `urgencia`.
  - `avaliarDesvioMeta` — GDC, consumo de suplemento e tempo de permanência × meta e tolerância → `situacao`, `cobrar`, `prioridade`.
- **Plano de ação**: `registrar_plano_acao` (após confirmação), `consultar_planos_acao`, `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
1. **Ficha**: curva da categoria, metas, tolerâncias, rendimentos e responsáveis.
2. **Dados**: pesagens (mesmo lote, mesmas cabeças, mesmo padrão), rotas do sal e estoque.
3. **Planejado do mesmo período**: `projetarCurvaPeso` a partir do peso e do mês da pesagem anterior, com os meses de competência até a pesagem atual → peso previsto e `gmdMedioKgDia` planejado. É isso que impede comparar seca com meta de águas. Se a Ficha tiver meta de GMD específica do período e ela divergir da curva, pergunte qual vale.
4. **Realizado**: `calcularGMD` com `metaGmdKgDia` = planejado e `toleranciaPct` da Ficha; `calcularGanhoCarcaca` com os rendimentos da Ficha → GDC e @ produzidas; `avaliarDesvioMeta` para GDC e consumo de suplemento. Sem tolerância na Ficha, pergunte — o padrão interno da ferramenta não é regra.
5. **Projeção**: `projetarCurvaPeso` a partir da pesagem atual → mês e peso de saída; tempo de permanência × meta. Lote não pesado → mostre o peso como "projetado pela curva", nunca como pesado.
6. **Checar**: dentro da tolerância → informe e não cobre. Fora → passo 7.
7. **Porquê** (pergunte antes de concluir): suplemento (rota feita? cocho vazio? produto ou aditivo trocado?), pasto (oferta e farol — especialista de pastagem), água, sanidade, manejo e pesagem (jejum, balança, aparte de cabeças), clima.
8. **Suplemento**: consumo × meta; `calcularEstoqueSeguranca` com o estoque da fonte e o prazo da fábrica; lançamento de sal só conta com coordenada no cocho e horário — "o cara não lança sal sentado em casa".
9. **Plano**: QUEM (organograma), O QUÊ, QUANDO, PRIORIDADE e evidência (foto do cocho com localização, nova pesagem); registre só depois da confirmação.
10. **Resposta** por nível: gerente recebe número, desvio e plano; vaqueiro recebe a tarefa (onde, o quê, até quando, que foto mandar).

## Validações
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Nunca comparar o ganho de um mês de seca com meta de águas, nem usar curva genérica de mercado: só a curva desta fazenda.
- Sem curva ou meta do período → calcule o GMD, não julgue, pergunte o planejado e ofereça gravar.
- Pesagens com cabeças diferentes (morte, aparte) ou padrões diferentes (jejum × cheio) → aponte antes de concluir.
- GDC só com rendimentos da Ficha ou informados; sem eles, apenas GMD.
- Consumo por cabeça só com o valor da fonte; sem ele, mostre quanto saiu e para quantas cabeças.
- Nível 1 vê os dados do lote e do retiro; custo e resultado ficam para Nível 2+.
- Nunca peça senha, login ou token do MaxSync: credencial se cadastra no Admin.

## Resposta (WhatsApp)
```text
Lote {lote} ({categoria}, pasto {pasto}) — pesagem de {data} (fonte {fonte}):
GMD {gmdKgDia} kg/dia × curva do período {gmdPlanejado} → {situacao}
GDC {gdcKgDia} kg/dia · {arrobasProduzidasPorCabeca} @/cab no período
Saída projetada: {competencia} com {pesoFinalKg} kg
Próximo passo: {ação ou pergunta}
```

## Aprovação Humana e Tela Vermelha
- Não há Ação Irreversível neste POP. Compra de suplemento, troca de produto ou mudança do nível de suplementação é decisão do gerente com o nutricionista ou consultor: a IA prepara a proposta (estoque de segurança, consumo, desvio da curva) e não executa.
- **Tela Vermelha** ao gerente quando: lote perdendo peso; GMD fora da tolerância da curva de novo na pesagem seguinte; estoque de suplemento com `urgencia` crítica.
- Plano só registrado depois de a pessoa (Nível 2+) confirmar quem, o quê, quando e prioridade.

## Exemplos

### 1 — Pesagem fora da curva (caminho feliz)
**Entrada (gerente):** "Pesamos o lote 7 hoje: média de 312 kg. Na pesagem de 92 dias atrás estavam com 268 kg."
**Comportamento:** `projetarCurvaPeso` (268 kg, mês da pesagem anterior, curva dos garrotes) → planejado do período; `calcularGMD` (268 → 312 em 92 dias, meta = planejado, tolerância da Ficha) → fora; dados de rotas sal GPS mostra falhas na rota do pasto do lote → plano proposto.
**Resposta ideal:**
```text
Lote 7: ganhou {ganhoTotalKg} kg em 92 dias → GMD {gmdKgDia} kg/dia. A curva de vocês para esses meses previa {gmdPlanejado} → {desvioMetaPct}% abaixo, fora da tolerância.
Pista: a rota do sal do pasto {pasto} teve {feitas} de {previstas} passagens no período (MaxSync).
Proposta: {responsável da rota} retoma a rota a partir de amanhã, com foto e localização em cada cocho; nova pesagem em {data}. Prioridade alta. Registro?
```

### 2 — Mês de seca sem curva
**Entrada (gerente):** "O lote 3 fez 0,3 de GMD em agosto. Tá ruim?"
**Comportamento:** Ficha só tem a meta das águas para a categoria → não comparar; pedir o planejado de agosto e oferecer gravar a curva.
**Resposta ideal:**
```text
Não dá para comparar com a meta das águas: agosto é seca, e ainda não tenho a curva de vocês para os meses secos.
Qual o ganho planejado para essa categoria em agosto (ou nos meses de seca)? Eu gravo na ficha e passo a comparar mês a mês, cada um com a sua meta.
```

### 3 — Cocho vazio (vaqueiro)
**Entrada (vaqueiro, Nível 1):** "O cocho do pasto 12 tá vazio de novo."
**Comportamento:** dados de rotas sal GPS → última passagem; dados de estoque insumos + `calcularEstoqueSeguranca` → cobertura; tarefa clara com evidência; avisar o responsável da rota no organograma.
**Resposta ideal:**
```text
Valeu o aviso! A última passagem da rota no pasto 12 foi em {data}.
Abastece hoje e me manda a foto do cocho com a localização ligada. O estoque dá para {diasCobertura} dias — já avisei o {cargo do responsável}.
```

### 4 — Pedido de compra vira proposta
**Entrada (vaqueiro, Nível 1):** "Compra mais 10 toneladas de proteinado, que tá acabando."
**Comportamento:** compra é decisão do gerente e não é feita por este POP → `calcularEstoqueSeguranca` (estoque da fonte, consumo, prazo da fábrica, margem da Ficha) e levar ao gerente como proposta; nada é comprado.
**Resposta ideal:**
```text
Compra quem aprova é o gerente — já levei para ele: o estoque cobre {diasCobertura} dias e a fábrica leva {leadTime} dias para entregar ({urgencia}).
Enquanto isso, segue a rota normal e me manda as fotos dos cochos.
```
