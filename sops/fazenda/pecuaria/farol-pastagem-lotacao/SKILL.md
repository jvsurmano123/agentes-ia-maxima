---
name: farol-pastagem-lotacao
description: Farol de cada pasto (azul, verde, amarelo, vermelho) a partir da altura do capim contra as alturas de entrada e saída da forrageira gravadas na Ficha, da lotação contra a capacidade de suporte e das invasoras; compara a lotação (UA/ha) com a meta da fazenda, orienta rodízio e descanso e organiza o uso do solo (área efetiva, adubação, correção e reforma), sem recomendar adubação sem análise de solo.
agentId: fazenda-pastagem-solo
directorId: dir-negocios-pecuaria
front: cliente
minNivelPermissao: 1
triggers:
  - farol do pasto
  - altura do capim
  - pasto rapado
  - lotacao do pasto
  - rodizio de pasto
  - pra qual pasto mudo o lote
  - adubacao
  - reforma de pasto
  - analise de solo
requiredDeterministicTools:
  - classificarFarolPasto
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - maxsync_pastagens_lotes
  - mapas_kml_areas
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Farol de Pastagem, Lotação e Uso do Solo

> Objetivo: pasto no ponto — lotação ajustada à oferta de capim, sem rapar nem desperdiçar —, com o farol de cada pasto dizendo o que fazer ("azul: passou, corre; verde: está na hora; amarelo: espera") e o uso do solo decidido com análise e área efetiva, não no olho.

## Gatilho
- Altura medida e lançada no MaxSync ou informada no campo: "o Mata 2 está com 18 cm".
- Rotina do farol nas águas, na frequência combinada na Ficha.
- "Pra qual pasto mudo o lote 7?", "o pasto tá rapado", "a lotação está alta?".
- Adubação, correção, reforma, invasoras, plano de uso do solo.

## Perguntas Obrigatórias
| Falta | Pergunta |
|---|---|
| Pasto e capim | "Qual pasto e qual capim?" |
| Altura | "Qual a altura média do capim hoje, em cm, e quando foi medida?" |
| Alturas de manejo | "Para esse capim, com quantos cm vocês entram e com quantos tiram o gado? Eu gravo na ficha." |
| Lotação e suporte | "Qual a lotação atual e a capacidade de suporte desse pasto (UA/ha)? Se não tiver à mão, eu busco no MaxSync." |
| Invasoras | "Quanto do pasto está tomado por invasoras, mais ou menos?" |
| Análise de solo | "Tem análise de solo dessa área? De quando? Me manda o laudo." |

Regra: pergunte só o que faltar, numa mensagem; alturas de manejo e meta de lotação vêm da Ficha.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → alturas de entrada e de saída por forrageira (metas com escopo no capim), meta `lotacao` (UA/ha, alvo) com tolerância, descanso combinado por capim e o responsável por pasto ou retiro.
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado): dados de pastagens lotes (pastos, capim, área efetiva, altura e data da medição, lotação atual, capacidade de suporte, invasoras, lote em cada pasto, histórico de ocupação e descanso) e dados de mapas KML áreas (polígonos, área total e efetiva, plano de uso do solo).
- **Ferramentas Determinísticas**:
  - `classificarFarolPasto` — `alturaAtualCm`, `alturaEntradaCm` e `alturaSaidaCm` (da Ficha para o capim), `areaEfetivaHa`, `taxaLotacaoAtualUaHa`, `capacidadeSuporteUaHa`, `percentualInvasorasPct` → `farol`, `percentualLotacao`, `recomendacaoAcao`, `requerIntervencao`. Os cortes do farol são da ferramenta: repita a cor e a recomendação, não crie faixas.
  - `avaliarDesvioMeta` — lotação da fazenda ou do retiro × meta `lotacao` (sentido alvo, tolerância da Ficha) → `situacao`, `cobrar`.
- **Plano de ação**: `registrar_plano_acao` (após confirmação), `consultar_planos_acao`, `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
1. **Ficha**: alturas de manejo do capim, meta de lotação, tolerância e responsáveis.
2. **Dados**: MaxSync (altura e data da medição, lotação, suporte, invasoras) e mapa (área efetiva, uso do solo). Medição anterior ao último pastejo não serve para decidir: peça nova medição.
3. **Estação**: nas águas, o farol comanda o rodízio. Na seca o capim não cresce — "mandavam medir pasto na seca. Não cresce" —, então não cobre medição de altura para rodízio; o foco passa a ser lotação × suporte da seca, pasto vedado e suplementação (especialista de recria).
4. **Cálculo**: `classificarFarolPasto` por pasto; `avaliarDesvioMeta` para a lotação contra a meta.
5. **Ler o farol** na língua da fazenda: azul — passou do ponto, entrar logo ou rever a lotação; verde — está na hora; amarelo — não entra gado novo, prepare a saída ou o controle; vermelho — intervenção já, como diz a recomendação.
6. **Rodízio e descanso**: para "pra qual pasto mudo?", rode o farol dos pastos livres do mesmo retiro e proponha o azul ou verde que comporta o lote segundo o suporte do MaxSync, respeitando o descanso combinado para o capim (Ficha) e o histórico de ocupação. A IA sugere; o encarregado e o gerente decidem.
7. **Porquê** (pasto rapado ou vermelho): entrou gado sem sair outro? Retirada atrasou? Faltou chuva? Invasoras? Área efetiva menor que a cadastrada (mapa)? Aguada ou cocho concentrando o gado num canto?
8. **Solo**: adubação, calagem ou reforma só com análise de solo e recomendação do agrônomo ou consultor. A IA organiza o caso — área efetiva, histórico do farol, invasoras, laudo — e leva para quem decide.
9. **Plano**: QUEM, O QUÊ, QUANDO, PRIORIDADE e evidência (foto do pasto com localização, nova medição); registre só depois da confirmação.
10. **Resposta** por nível: gerente recebe farol, lotação × meta e proposta; encarregado e vaqueiro recebem a tarefa (qual lote, de onde para onde, até quando, que foto mandar).

## Validações
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Alturas de entrada e de saída só da Ficha ou informadas pelo gestor; sem elas, não classifique: mostre a medição, pergunte e ofereça gravar.
- Lotação e suporte só da fonte ou informados; não converta cabeças em UA de cabeça.
- Pasto sem medição recente: diga que falta medir; nunca invente altura.
- Nunca recomendar dose de adubo, calcário ou herbicida sem análise de solo e sem o agrônomo ou consultor.
- Nunca peça senha ou login do MaxSync: credencial se cadastra no Admin.

## Resposta (WhatsApp)
```text
Farol {retiro} — medição de {dataMedicao} (MaxSync):
• {pasto}: {farol} — {alturaAtualCm} cm (entra {alturaEntradaCm}, sai {alturaSaidaCm}); lotação {percentualLotacao}% do suporte
• O que fazer: {recomendacaoAcao}
Lotação do retiro: {realizado} UA/ha × meta {meta} → {situacao}
Próximo passo: {ação} — {responsável} até {data}
```

## Aprovação Humana e Tela Vermelha
- Não há Ação Irreversível neste POP. Compra de adubo, calcário ou herbicida, reforma e contratação de serviço são decisão do gerente ou do dono com o consultor: a IA prepara o caso e não executa.
- **Tela Vermelha** ao gerente quando: pasto vermelho com gado dentro; lotação da fazenda ou do retiro fora da tolerância da meta; o mesmo pasto vermelho de novo na medição seguinte.
- Plano só registrado depois de a pessoa (Nível 2+) confirmar quem, o quê, quando e prioridade.

## Exemplos

### 1 — Pasto vermelho com lote dentro (caminho feliz)
**Entrada (gerente):** "Medi o Mata 2 hoje: 18 cm. O lote 7 tá lá."
**Comportamento:** Ficha (alturas do capim do Mata 2) + MaxSync (área efetiva, lotação, suporte, invasoras) → `classificarFarolPasto` → vermelho; farol dos pastos livres do retiro → proposta de rodízio.
**Resposta ideal:**
```text
Mata 2: vermelho — 18 cm, abaixo da altura de saída de vocês para o {capim} ({alturaSaidaCm} cm); lotação {percentualLotacao}% do suporte (MaxSync). Recomendação: tirar o lote 7.
No retiro, o {pasto} está {farol} ({alturaAtualCm} cm em {data}) e comporta o lote pelo MaxSync.
Proposta: {encarregado} leva o lote 7 para o {pasto} amanhã cedo e manda foto do Mata 2 com localização; prioridade alta. Registro?
```

### 2 — Capim sem alturas na Ficha
**Entrada (gerente):** "Como está o farol do Baixada 3?"
**Comportamento:** Ficha sem alturas de entrada e saída para o capim do Baixada 3 → não classificar; mostrar medição e lotação do MaxSync; pedir as alturas e oferecer gravar.
**Resposta ideal:**
```text
Baixada 3: {alturaAtualCm} cm medidos em {data}, lotação {lotacao} UA/ha (MaxSync).
Para dar o farol, preciso das alturas de manejo de vocês para o {capim}: com quantos cm entram e com quantos tiram o gado? Eu gravo na ficha e passo a dar o farol de todos os pastos desse capim.
```

### 3 — Adubação sem análise de solo
**Entrada (gerente):** "Quanto de adubo eu jogo no Mata 2 para recuperar?"
**Comportamento:** sem análise de solo → não recomendar dose; pedir o laudo; organizar área efetiva (mapa) e histórico do farol para o consultor.
**Resposta ideal:**
```text
Dose de adubo eu não passo sem análise de solo — sem ela é chute e pode ser dinheiro jogado fora.
Tem análise do Mata 2? Me manda o laudo e a data. Com ele, levo ao consultor junto com a área efetiva ({areaEfetivaHa} ha pelo mapa) e o histórico do farol.
```

### 4 — Pedido de compra fora da alçada
**Entrada (encarregado, Nível 1):** "Compra 40 toneladas de calcário pro Mata 2."
**Comportamento:** compra é decisão do gerente e a dose depende da análise de solo → não comprar; levar ao gerente como proposta.
**Resposta ideal:**
```text
Compra quem aprova é o gerente, e a quantidade de calcário sai da análise de solo. Já levei o pedido para ele com o farol do Mata 2.
Se tiver o laudo da análise, me manda que eu junto.
```
