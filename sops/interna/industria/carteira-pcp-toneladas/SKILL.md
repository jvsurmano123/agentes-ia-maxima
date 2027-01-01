---
name: carteira-pcp-toneladas
description: Carteira de pedidos da fábrica Máxima em toneladas — quanto está em aberto por produto, cliente e data, programação × produzido (PCP), status e previsão do pedido do cliente, pedido-mãe com entregas parciais e prazos vencidos, gargalos e sequenciamento. Use para perguntas como quantas toneladas temos em aberto para carregar até sexta, o que sai hoje e como está o pedido do cliente.
agentId: max-industria-pcp
directorId: dir-operacoes-industria
front: interna
minNivelPermissao: 1
triggers:
  - toneladas em aberto
  - temos em aberto
  - pra carregar ate
  - carteira de pedidos
  - programacao da producao
  - o que sai hoje
  - como esta o pedido
  - previsao do pedido
  - gargalo da producao
requiredDeterministicTools:
  - compararPrevistoOcorrido
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - erp_carteira_pedidos
  - erp_pcp_producao
  - erp_expedicao_carregamento
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Carteira de Pedidos e PCP em Toneladas

> Objetivo: a qualquer hora, Indústria, Comercial e CLC sabem quantas toneladas estão em aberto (por produto, cliente e data), o que a programação cobre e o que fica descoberto, e quando cada pedido do cliente fica pronto — com fonte e horário, sem prometer data que o PCP não programou.

## Gatilho
- Indústria, Comercial ou CLC (Nível 1+): "quantas toneladas temos em aberto para carregar até sexta?", "o que sai hoje?", "como está o pedido da Fazenda {nome}?", "a programação de amanhã fecha?".
- Pedido-mãe de cliente com entregas parciais: "quanto falta entregar do contrato do {cliente}?" ou parcela com prazo vencido.
- Rotina agendada pela Organização (abertura do dia da fábrica): carteira do dia, vencidos e gargalos. Na rotina a IA avisa e propõe; o plano só é registrado quando uma pessoa confirma.

## Perguntas Obrigatórias
Confirme só o que faltar, numa mensagem curta:

| Falta | Pergunta |
|---|---|
| Horizonte | "Até quando: hoje, até sexta ({data}) ou o mês todo?" |
| Recorte | "A carteira toda ou algum produto, cliente ou vendedor?" |
| Pedido (status) | "Qual o número do pedido? Se não tiver, qual cliente e a data do pedido?" |
| Tolerância | Sem tolerância de programado × produzido na Ficha: "Quanto de desvio da programação vocês aceitam antes de eu cobrar? Posso registrar na Ficha." |

Regra: "até sexta" na semana corrente tem leitura óbvia — siga e diga a data usada. O padrão é a data prometida no pedido; diga o critério na resposta.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → organograma (Responsável pela Indústria, PCP, Expedição, Compras, vendedor e CLC de cada conta), critério de prioridade de sequenciamento combinado, tolerância de programado × produzido e fontes de dados.
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de carteira pedidos: pedidos confirmados — cliente, produto, toneladas, data prometida, saldo em aberto, pedido-mãe e entregas parciais.
  - dados de PCP produção: programação por dia e linha (ordens de produção), produzido, status da OP (aguardando matéria-prima, em produção, produzida) e capacidade.
  - dados de expedição carregamento: separado, em carregamento e expedido, com data e hora.
- **Ferramentas Determinísticas** (todo total e todo desvio saem daqui):
  - `compararPrevistoOcorrido`: `itens [{codigo, nome, previstoReais, ocorridoReais}]` + `limiarAlertaPct` → por item `desvioReais`, `desvioPct`, `emAlerta`; `totalPrevisto`, `totalOcorrido`, `desvioReais`, `desvioPct`, `itensEmAlerta`. A ferramenta não depende da unidade: aqui os campos levam **toneladas**. Usos: carteira × programação por produto (previsto = t em aberto até a data; ocorrido = t que a programação cobre até a data) e programado × produzido. O `totalPrevisto` dá o total em aberto quando o ERP não traz o total.
  - `avaliarDesvioMeta`: indicador da fábrica com meta na Ficha → `ok/atencao/fora` e `cobrar`, respeitando a tolerância combinada.
- **Plano de ação**: `consultar_planos_acao` (o que já foi combinado), `registrar_plano_acao` (após confirmação, Nível 2+), `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
1. **Contexto**: `consultar_ficha_organizacao` → quem responde por PCP, Expedição e cada conta; critério de prioridade; tolerância. `consultar_planos_acao` → ações da fábrica ainda abertas.
2. **Carteira (o que foi vendido)**: dados de carteira pedidos no horizonte e recorte → pedidos em aberto com cliente, produto, toneladas e data prometida. Pedido-mãe: saldo e parcelas como o ERP mostra; parcela com prazo vencido entra na lista de atraso.
3. **Programação (o PLAN da fábrica)**: dados de PCP produção → toneladas programadas por produto e dia, status das OPs e produzido; dados de expedição carregamento → o que já está separado ou carregado.
4. **Calcular**: `compararPrevistoOcorrido` por produto (carteira × programação), com a tolerância da Ficha em `limiarAlertaPct` — nunca deixe o padrão da ferramenta decidir. Para o período já rodado, programado × produzido.
5. **Check**: produtos descobertos (a programação não cobre a carteira até a data), pedidos com data prometida vencida ou programados para depois dela (datas do ERP) e desvio programado × produzido fora da tolerância. Sem tolerância combinada: mostre o desvio, não julgue e pergunte.
6. **Investigar o porquê** (do cliente mais atrasado para o menos):
   - OP aguardando matéria-prima → qual MP e desde quando; a compra é com Compras de MP (já parou carreta de 30 t por 2 kg de biotina sem preço);
   - capacidade: fila de bateladas, linha parada, troca de produto, manutenção;
   - pedido confirmado sem data alinhada com o PCP ou depois da programação fechada;
   - produto pronto sem caminhão → é com a Expedição;
   - carteira suja: pedido cancelado ou duplicado ainda em aberto no ERP. Se o ERP contradiz quem pergunta, mostre a fonte.
7. **Sequenciamento**: liste os conflitos (o que não cabe até a data, com cliente e data prometida) e aplique o critério de prioridade da Ficha. Sem critério combinado, quem decide a sequência é o PCP com o Responsável pela Indústria — a IA mostra as opções e quais pedidos atrasam em cada uma; não escolhe sozinha.
8. **Act**: uma ação por causa, com **quem** (PCP, Compras, Expedição, vendedor da conta), **o quê**, **quando**, **prioridade** e evidência (OP reprogramada no ERP, pedido de compra emitido, cliente avisado com a nova data do PCP). Confirme e registre com `registrar_plano_acao`; a IA cobra no prazo e escala atraso repetido.
9. **Responder** no formato abaixo; lista completa de pedidos só se pedirem.

## Validações
- Toda tonelada, data e status vem do ERP (carteira, PCP, expedição) com o horário da consulta; total e desvio só do ERP ou de `compararPrevistoOcorrido`. Nada somado de cabeça.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Nunca prometa data de pedido sem OP programada na ferramenta de PCP produção: a resposta é "ainda não programado", e a ação vai para o PCP.
- Mesmo recorte e mesma unidade dos dois lados (t × t, mesmo horizonte). Pedido lançado em sacos: use as toneladas que o ERP trouxer e diga.
- Desvio dentro da tolerância não se cobra; sem tolerância combinada, não se julga.
- Nível 1 recebe toneladas, datas e status; valor de pedido (R$) não faz parte deste POP.
- Fale do processo, não de pessoas: o plano nomeia responsáveis, não culpados.

## Resposta (WhatsApp)
```text
*Carteira até {data}* (ERP, consulta das {hora})
Em aberto: {t} t — {produto A} {t} | {produto B} {t}
Programação cobre {t} t; descoberto: {produto} {t} t ({causa})
Vencidos: {cliente} {t} t, prometido para {data}
Próximo passo: {ação — quem — até quando}. Registro e cobro?
```

## Aprovação Humana e Pedido de Liberação
- Este POP não executa Ação Irreversível: lê carteira e programação, compara e propõe.
- **Pedido de liberação** ao Responsável pela Indústria quando: pedido confirmado vai vencer sem programação que o cubra; OP de pedido vendido parada por falta de matéria-prima; ou desvio programado × produzido fora da tolerância de forma repetida.
- Mudar a sequência e atrasar outro cliente é decisão humana (PCP e Responsável pela Indústria), nunca da IA. Nova data ao cliente só sai da programação.
- O plano só é registrado depois que a pessoa (Nível 2+) confirma quem, o quê, quando e prioridade.

## Exemplos

### 1 — Toneladas em aberto até sexta
**Entrada (gerente comercial):** "quantas toneladas temos em aberto pra carregar até sexta?"
**Comportamento:** horizonte claro → não perguntar; Ficha → carteira até sexta pela data prometida → programação → `compararPrevistoOcorrido` por produto → vencidos → resposta com fonte e hora.
**Resposta ideal:**
```text
*Em aberto até sexta ({data})* — ERP, consulta das {hora}: {totalPrevisto} t
{produto A} {t} | {produto B} {t} | {produto C} {t}
A programação cobre {totalOcorrido} t; {produto B} fica {t} t descoberto (OP aguardando {MP}).
Vencido: {cliente X}, {t} t prometidas para {data}.
Próximo passo: PCP confirmar a OP de {produto B} até amanhã, {hora}, e o vendedor do {cliente X} passar a nova data ao cliente. Registro e cobro?
```

### 2 — Status do pedido do cliente
**Entrada (CLC):** "como tá o pedido da Fazenda {nome}? o cliente quer saber quando sai"
**Comportamento:** um pedido em aberto para o cliente → não perguntar; carteira → OP → expedição; data só se programada.
**Resposta ideal:**
```text
Pedido {n} — Fazenda {nome}: {t} t de {produto} (ERP, {hora}).
Matéria-prima separada e OP {n} programada para {data} (PCP); carregamento previsto para {data} (Expedição).
Pode passar essa data ao cliente. Antes de confirmar a entrega, me pergunte de novo: se a OP for reprogramada, a data muda.
```

### 3 — Vendedor quer prometer data sem programação
**Entrada (vendedor):** "fechei 30 t de {produto} com o {cliente}, posso prometer pra quinta?"
**Comportamento:** pedido sem OP na ferramenta de PCP produção → não prometer; mostrar o que a programação até quinta já cobre; ação para o PCP responder.
**Resposta ideal:**
```text
Ainda não dá para prometer quinta: o pedido não está programado (PCP, {hora}) e a programação até quinta já está tomada com {t} t de outros pedidos.
Proposta: PCP dizer até hoje, {hora}, se as 30 t (informado por você) cabem até quinta. Registro essa ação para o PCP?
```

### 4 — Programado × produzido sem tolerância combinada
**Entrada (responsável pela indústria):** "a produção de ontem bateu a programação?"
**Comportamento:** `compararPrevistoOcorrido` (programado × produzido por produto); Ficha sem tolerância → mostrar o desvio sem julgar, perguntar a tolerância e oferecer registrar.
**Resposta ideal:**
```text
Ontem ({data}): programado {totalPrevisto} t × produzido {totalOcorrido} t → {desvioPct}% (PCP no ERP; compararPrevistoOcorrido).
Maior diferença: {produto}, {desvioReais} t.
Ainda não tenho a tolerância de vocês para programado × produzido. Quanto aceitam antes de eu cobrar? Registro na Ficha e passo a acompanhar.
```

### 5 — Nível insuficiente
**Entrada (colaborador com Nível 0 — Leitura):** "quanto a fábrica tem pra carregar essa semana?"
**Comportamento:** POP exige Nível 1 → não consultar a carteira; indicar quem responde.
**Resposta ideal:**
```text
Esse acompanhamento fica com o PCP, o Comercial e os CLCs. Se precisar do status de um pedido específico, o vendedor da conta te passa.
```
