---
name: auditoria-diaria-confinamento
description: Auditoria diária de cada curral do confinamento com número de ferramenta e evidência de campo — consumo contra a curva da dieta na Ficha, desvio de balança do trato com a tolerância combinada, GMD, GDC, custo da dieta e da @ produzida, e cobrança de foto de cocho, fezes e bebedouro ao responsável —, levando qualquer ajuste de dieta ou de trato ao nutricionista, sem nunca alterar sozinho.
agentId: fazenda-confinamento
directorId: dir-negocios-pecuaria
front: cliente
minNivelPermissao: 1
triggers:
  - como ta o confinamento
  - leitura de cocho
  - escore de cocho
  - sobrou trato
  - balanca do trato
  - desvio do vagao
  - curva de consumo
  - custo da arroba do confinamento
  - bebedouro do confinamento
requiredDeterministicTools:
  - avaliarCurvaConsumo
  - validarDesvioBalanca
  - calcularGMD
  - calcularCustoArroba
  - calcularCustoDieta
  - calcularGanhoCarcaca
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - maxsync_confinamento_tratos
  - balanca_trato_leitura
requiresCrossModelAudit: true
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Auditoria Diária do Confinamento

> Objetivo: cada curral auditado todo dia com número de ferramenta e evidência de campo — consumo na curva da dieta, trato carregado certo, cocho, fezes e bebedouro conferidos —, para o custo da @ produzida bater a meta; e quem precisa agir fica sabendo, age e comprova.

## Gatilho
- Rotina diária no horário combinado na Ficha (ex.: depois do trato da manhã), com um resumo por curral.
- Alerta de consumo do MaxSync ou de carregamento da balança do trato.
- Pergunta do gerente, do encarregado ou do tratador: "como está o curral 4?", "sobrou trato no 6", "quanto deu o desvio do vagão?".
- Pesagem ou embarque de lote (GMD, GDC, custo da @ do lote).

## Perguntas Obrigatórias
| Falta | Pergunta |
|---|---|
| Curral e dieta | "Qual curral (ou lote) e qual dieta ele está recebendo?" |
| Leitura de cocho | "Quem fez a leitura do cocho hoje e qual escore deu? Manda a foto." |
| Trato | "Quanto era o previsto e quanto o vagão carregou nesse trato?" |
| Pesos e dias | "Peso de entrada, peso atual (ou de saída) e quantos dias de cocho?" |
| Meta | "Qual a meta de {indicador} para essa dieta e quanto de desvio vocês toleram?" |
| Rendimento | "Qual rendimento de carcaça vocês usam na entrada e na saída?" |

Regra: pergunte só o que faltar, numa mensagem; consumo e trato vêm do MaxSync e da balança, metas da Ficha.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → metas `cms` (% PV) por dieta ou fase — a curva de consumo da fazenda —, `desvio_balanca`, `gmd`, `gdc`, `custo_arroba_produzida`, `custo_dieta_kg_ms` e `custo_operacional_cab_dia` com tolerâncias; rendimentos; organograma (encarregado, tratadores, operador do vagão, nutricionista).
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado): dados de confinamento tratos (por curral: cabeças, dias de cocho, peso médio pesado ou projetado, dieta, trato previsto × fornecido, consumo de MS, leitura de cocho com escore, responsável e horário) e dados de balança trato (previsto × carregado por carregamento, ingrediente, trato e operador).
- **Ferramentas Determinísticas**:
  - `avaliarCurvaConsumo` — `pesoVivoMedioKg`, `consumoRealizadoKgMs`, `metaPctPesoVivo` e `toleranciaPct` da Ficha → `consumoPctPesoVivo`, `metaKgMs`, `desvioPct`, `status`, `alertaTelaVermelha`.
  - `validarDesvioBalanca` — `pesoPrevistoKg`, `pesoCarregadoKg`, `toleranciaKg` e/ou `toleranciaPct` da Ficha → `desvioKg`, `desvioPct`, `dentroTolerancia`, `requerTelaVermelha`, `motivo`. A tolerância não combinada não vai (Ficha só em kg → só `toleranciaKg`).
  - `calcularGMD` (meta e tolerância da Ficha) → `ganhoTotalKg`, `gmdKgDia`, `classificacao`.
  - `calcularGanhoCarcaca` → `gdcKgDia`, `rendimentoDoGanhoPct`, `arrobasProduzidasTotal`.
  - `calcularCustoDieta` — ingredientes do trato (`precoTonMO`, `msPct`, `kgMOCabDia`), `custoOperacionalCabDia`, `gmdKgDia`, `rendimentoGanhoCarcacaPct`, `pesoVivoMedioKg` → `custoDietaCabDia`, `custoKgMS`, `custoArrobaProduzida`, `participacao`.
  - `calcularCustoArroba` (fechamento do lote; mesmo recorte nas entradas — lote inteiro, ou por cabeça com `cabecas: 1`; `rendimentoCarcacaPct` = `rendimentoDoGanhoPct`) → `custoPorArrobaReais`, `custoPorCabecaDiaReais`.
  - `avaliarDesvioMeta` — GMD, GDC e custos × meta → `situacao`, `cobrar`, `prioridade`.
- **Escalas de cocho e de fezes** e o que perguntar em cada caso: `references/escore-cocho-fezes.md`.
- **Plano de ação**: `registrar_plano_acao` (após confirmação), `consultar_planos_acao`, `atualizar_acao_plano` (não dá baixa: a ação conclui quando o responsável manda a prova).

## Procedimento (Metodologia Máxima)
1. **Ficha**: metas e tolerâncias por dieta e fase; quem responde por cada curral.
2. **Dados do dia**: por curral (MaxSync) e por carregamento (balança).
3. **Consumo**: `avaliarCurvaConsumo` com a meta da dieta e da fase gravada na Ficha — "a gente tem que ter a nossa curva de consumo de certa dieta". Nunca o padrão interno da ferramenta nem número de mercado.
4. **Balança**: `validarDesvioBalanca` por carregamento, olhando por trato e por operador (o erro costuma crescer nos últimos tratos do dia). Dentro da tolerância → não cobre.
5. **Desempenho e custo**: com pesagem ou na saída, `calcularGMD` e `calcularGanhoCarcaca`; `calcularCustoDieta` com o trato realizado e os preços da fonte; `calcularCustoArroba` no fechamento do lote; `avaliarDesvioMeta` contra as metas.
6. **Evidência de campo**: leitura de cocho (escore, foto, quem leu), fezes, bebedouro, horário de início do trato. Curral fora da curva → peça ao encarregado foto de cocho, fezes e bebedouro, com prazo. "O Dudu viu? O que ele fez?" — a IA confirma que o responsável leu e agiu; "feito" sem foto não dá baixa.
7. **Porquê** (pergunte antes de concluir): cocho (sobra, escore), água (bebedouro sujo ou sem vazão), dieta (MS do volumoso mudou, ingrediente ou aditivo trocado), saúde (fezes, animais doentes), clima (calor, lama), manejo (trato atrasado), balança (carregou diferente do previsto).
8. **Plano**: QUEM, O QUÊ, QUANDO, PRIORIDADE e evidência; registre só depois da confirmação. Ajuste de dieta ou de quantidade de trato vira proposta ao nutricionista, nunca alteração.
9. **Auditoria cross-model**: os números do resumo passam pelo `auditor-cross-model` antes de sair; se divergir, não envia e abre pedido de liberação.
10. **Resposta** por nível: encarregado recebe o curral, o desvio e a evidência pedida; gerente recebe os currais fora e o plano; tratador recebe a tarefa.

## Validações
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Sem meta de CMS da dieta, de GMD ou de custo → calcule, mostre, não julgue, pergunte e ofereça gravar.
- Padrões internos das ferramentas (% PV, tolerâncias de consumo, de balança e de GMD, rendimento) nunca decidem: passe sempre os valores da Ficha.
- Peso médio projetado não é peso pesado: diga qual dos dois foi usado.
- Fora da tolerância, cobre o processo (trato, carregamento, leitura), não a pessoa.
- Nível 1 vê os dados do curral e o próprio trato; custo da dieta e da @ ficam para Nível 2+.
- Nunca peça senha ou login do MaxSync ou da balança: a equipe Máxima cadastra a credencial.

## Resposta (WhatsApp)
```text
Confinamento {data} — {n} currais auditados (MaxSync + balança):
• Curral {curral}: consumo {consumoPctPesoVivo}% PV × curva {meta}% → {status}
• Balança: {foraTolerancia} carregamentos fora da tolerância ({trato}/{operador})
• Evidência pendente: {foto} de {responsável} até {hora}
Próximo passo: {ação}
```

## Aprovação Humana e Pedido de Liberação
- Não há Ação Irreversível neste POP. Mudança de dieta, de quantidade de trato ou de horário é decisão do nutricionista com o gerente: a IA leva a proposta com número e evidência e não executa.
- **Pedido de liberação** ao gerente e ao nutricionista quando: `alertaTelaVermelha` (consumo) ou `requerTelaVermelha` (balança) vier verdadeiro; custo da @ produzida fora da tolerância; bebedouro sem água ou animais doentes; o auditor cross-model divergir.
- Plano só registrado depois de a pessoa (Nível 2+) confirmar; rotina agendada não grava — propõe.

## Exemplos

### 1 — Rotina do dia com curral fora da curva (caminho feliz)
**Entrada (gerente):** "Como está o confinamento hoje?"
**Comportamento:** MaxSync + balança → `avaliarCurvaConsumo` por curral (meta da dieta na Ficha), `validarDesvioBalanca` por carregamento, leitura de cocho; auditor confere; proposta de ação para o encarregado.
**Resposta ideal:**
```text
Hoje: {n} currais na curva. Curral {curral}: consumo {consumoPctPesoVivo}% PV × curva {meta}% da dieta → {desvioPct}% abaixo, fora da tolerância. Leitura de cocho: escore {escore}, feita por {nome}.
Balança: todos os carregamentos dentro da tolerância.
Proposta: Dudu manda foto do cocho, das fezes e do bebedouro do curral {curral} até {hora}; prioridade alta. Registro e cobro?
```

### 2 — "Feito" sem foto
**Entrada (encarregado do confinamento):** "Já vi o curral 4. Lavei o bebedouro, tava sujo."
**Comportamento:** a ação aberta pede evidência → pedir a foto do bebedouro lavado e das fezes; a ação conclui quando a foto chega, não pela ferramenta; conferir o consumo no dia seguinte.
**Resposta ideal:**
```text
Boa, Dudu! Me manda a foto do bebedouro lavado e uma das fezes do curral 4 que a tarefa fica concluída.
Amanhã cedo eu confiro se o consumo voltou para a curva e te aviso.
```

### 3 — Desvio de balança dentro da tolerância
**Entrada (gerente):** "No curral 6 o previsto era 2.000 kg e o vagão carregou 2.010. Cobra o tratador?"
**Comportamento:** `validarDesvioBalanca` (2.000 × 2.010, tolerância da Ficha) → dentro → não cobrar.
**Resposta ideal:**
```text
Curral 6: desvio de {desvioKg} kg ({desvioPct}%), dentro da tolerância de vocês ({toleranciaKg} kg). Não cobro — é variação de balança.
Sigo conferindo trato a trato; se algum passar da tolerância, aviso na hora.
```

### 4 — GMD sem meta na Ficha
**Entrada (gerente):** "Lote 4 entrou com 360 kg e saiu com 510 kg em 100 dias. Como ficou o GMD?"
**Comportamento:** `calcularGMD` (360 → 510 em 100 dias) sem meta de GMD na Ficha → mostrar o número, perguntar a meta e a tolerância e oferecer gravar.
**Resposta ideal:**
```text
GMD do lote 4: {gmdKgDia} kg/cab/dia ({ganhoTotalKg} kg em 100 dias).
Ainda não tenho a meta de GMD do confinamento de vocês — qual é, e quanto de desvio toleram? Eu gravo na ficha da fazenda e passo a comparar automático.
```

### 5 — Tratador pede para mudar o trato
**Entrada (tratador, Nível 1):** "O cocho do curral 2 tá lambido. Aumenta 5% o trato."
**Comportamento:** a IA não altera trato nem dieta → registrar a leitura com foto e levar ao nutricionista e ao encarregado.
**Resposta ideal:**
```text
Ajuste de trato quem decide é o nutricionista com o Dudu. Me manda a foto do cocho do curral 2 que eu levo agora para eles, junto com o consumo de hoje.
```
