---
name: recompra-preditiva-carteira
description: Recompra preditiva da carteira comercial da Máxima — quando cada cliente vai precisar repor pelo estoque e pelo consumo da fazenda (calcularEstoqueSeguranca), quem parou de comprar e por quê, meta comercial por região e vendedor contra o combinado e status do pedido para o vendedor sem prometer prazo fora do PCP. Use quando vendedor, CLC ou gerente regional quer saber para quem ligar, quem sumiu ou como está a meta.
agentId: max-carteira-recompra
directorId: dir-comercial-crescimento
front: interna
minNivelPermissao: 1
triggers:
  - recompra
  - quem precisa repor
  - vai faltar produto
  - cliente sem comprar
  - carteira de clientes
  - meta comercial
  - positivacao
  - pos venda
requiredDeterministicTools:
  - calcularEstoqueSeguranca
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - erp_carteira_pedidos
  - crm_clientes_carteira
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Recompra Preditiva da Carteira

> Objetivo: o vendedor liga **antes** de o produto acabar na fazenda, sabe **quem parou de comprar e por quê**, acompanha a **meta comercial** combinada e passa ao cliente o status do pedido com a data que o PCP confirmou — nunca uma promessa.

## Gatilho
- Vendedor, CLC ou gerente regional (Nível 1+): "quem da minha carteira precisa repor essa semana?", "o {cliente} vai ficar sem núcleo?", "quem parou de comprar?", "como está minha meta do mês?", "como está o pedido do {cliente}?".
- Rotina semanal agendada pela Organização: lista de recompra por vendedor (cada um recebe só a própria carteira) e clientes sem comprar além do prazo combinado. Na rotina a IA avisa e propõe; nada é gravado sem uma pessoa confirmar.
- Pós-venda: entrega concluída → combinar a próxima contagem de estoque com o cliente.

## Perguntas Obrigatórias
Pergunte só o que faltar, **numa única mensagem**:

| Falta | Pergunta |
|---|---|
| Recorte (gerente regional) | "Qual região ou vendedor?" |
| Cliente e produto | "Qual cliente e qual produto?" |
| Estoque | Sem contagem válida no CRM: "Quanto de {produto} tem hoje na fazenda e quem contou?" |
| Consumo | Sem consumo cadastrado: "Quanto a fazenda consome de {produto} por dia, no total?" (veio por cabeça: peça o total ou o cadastro do CRM — não multiplique de cabeça) |
| Combinados da regional | Sem prazo de entrega da fábrica, margem de segurança ou prazo de "sem comprar" nos Parâmetros: "Qual prazo de entrega e quantos dias de folga a regional usa para avisar a recompra?" |
| Período (meta) | "A meta de qual mês?" |

Regra: "minha carteira essa semana" tem leitura óbvia — siga com a carteira de quem pergunta e diga o recorte.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → organograma comercial (vendedor de cada conta, CLC, gerente regional, PCP e expedição), metas comerciais (indicador, escopo região ou vendedor, período, tolerância) e fontes de dados. Combinados da regional — prazo de entrega da fábrica por região, margem de segurança, prazo de "sem comprar", validade da contagem — vêm da seção "Parâmetros da Organização" deste POP.
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de clientes carteira: clientes por vendedor, produto de uso contínuo, contagens de estoque (com data e quem contou), consumo diário cadastrado (com data e origem), histórico de contatos e ocorrências.
  - dados de carteira pedidos: pedidos e entregas (datas, quantidades), pedido em aberto, etapa (lançado, matéria-prima separada, em produção, carregado, faturado), data programada pelo PCP, NF, e totais de venda por vendedor e região.
- **Ferramentas Determinísticas**:
  - `calcularEstoqueSeguranca`: `{estoqueAtualKg, consumoDiarioKg, leadTimeFabricaDias, margemSegurancaDias}` → `diasCobertura`, `pontoReposicaoKg`, `precisaRepor`, `quantidadeSugeridaReposicaoKg` (mínimo para voltar ao ponto de reposição, não o pedido ideal) e `urgencia` (`normal`, `atencao`, `critica` — crítica quando a cobertura não passa do prazo de entrega). A conta é linear: estoque e consumo na **mesma unidade** da fonte (kg, t ou saco), dita na resposta.
  - `avaliarDesvioMeta`: realizado do período × meta comercial da Ficha, com sentido e tolerância → `ok/atencao/fora` e `cobrar`.
- **Plano de ação**: tarefas de contato no CRM (se houver escrita) ou `registrar_plano_acao` (Nível 2+, após confirmação); `consultar_planos_acao`, `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
1. **Contexto**: `consultar_ficha_organizacao` → quem atende cada conta, metas comerciais e fontes; combinados da regional nos Parâmetros. Nível 1 trabalha só a própria carteira.
2. **Dados**: dados de clientes carteira (contagem, consumo, última compra, ocorrências) e dados de carteira pedidos (entregas, pedidos em aberto, etapa e data do PCP).
3. **Calcular a recompra**: para cada cliente com contagem válida e consumo com fonte → `calcularEstoqueSeguranca` com prazo de entrega e margem de segurança **explícitos** (combinados da regional; nunca o padrão da ferramenta). A cobertura conta a partir da data da contagem — diga a data, não calcule data de ruptura de cabeça.
4. **Check**: `urgencia` `critica` → ligar já; `atencao` → ligar na semana; ordene da crítica para a de atenção e, dentro de cada uma, da menor cobertura para a maior. Cliente com pedido em aberto não entra na lista de venda: mostre a cobertura e a data do PCP lado a lado; sem data do PCP com cobertura crítica → avisar o PCP e o gerente regional.
5. **Quem parou de comprar**: última compra (ERP) além do prazo combinado → investigar o porquê antes de concluir: estoque ainda alto (contagem), fim do ciclo (vendeu o gado, saiu da suplementação), preço ou concorrente (informado pelo cliente), problema de entrega ou qualidade (ocorrência no CRM), crédito bloqueado (financeiro). Vira pergunta para o vendedor fazer, não conclusão.
6. **Meta comercial**: realizado do período como o ERP totaliza (por vendedor ou região; positivação como o CRM calcula) × meta da Ficha com `avaliarDesvioMeta`. Fora da tolerância → porquê: clientes que compraram menos, clientes sem comprar, mix e preço, pedido parado na fábrica. Sem meta → mostre o realizado sem julgar, pergunte a meta e ofereça registrar (`registrar_na_ficha`, Nível 2+, após confirmação).
7. **Status do pedido**: etapa e data programada pelo PCP no ERP. Sem data programada → "ainda sem data do PCP" e ação para o PCP responder. Faturado → NF e data de saída, para o cliente provisionar.
8. **Act**: lista de contatos com **quem** (vendedor da conta), **o quê** (oferecer a reposição ou perguntar o motivo), **quando**, **prioridade** (pela urgência) e evidência (pedido lançado no ERP ou contato registrado no CRM). Registrar só após confirmação; atraso repetido de contato vai ao gerente regional.
9. **Responder** no formato abaixo; a lista completa só se pedirem.

## Validações
- Estoque, consumo, prazo de entrega e margem de segurança com fonte e data (CRM, ERP, Parâmetros) ou "informado por você". Nada de cabeças × consumo por cabeça, conversão de saco, kg e t ou "consumo médio" feitos de cabeça.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Sem contagem, ou contagem fora da validade combinada → não prever: a ação é pedir a contagem.
- Nunca prometa prazo de entrega sem data do PCP no pedido.
- Totais de venda e positivação só como o ERP e o CRM trazem; nada somado de cabeça.
- Nível 1 vê só a própria carteira; ranking de vendedores e meta de outros vendedores ficam com o gerente regional (Nível 2+).
- Desvio dentro da tolerância não se cobra; sem meta, não se julga.
- Cliente que parou de comprar é um porquê a descobrir, não culpa do vendedor: fale do processo.

## Resposta (WhatsApp)
```text
*Recompra — carteira {vendedor}, semana de {data}*
Crítico: {cliente} — {diasCobertura} dias de {produto} desde a contagem de {data} (entrega da fábrica: {prazo} dias)
Atenção: {cliente} — {diasCobertura} dias
Sem comprar: {cliente}, última compra em {data} — {pergunta do porquê}
Próximo passo: ligar para {cliente} até {data}. Crio as tarefas no CRM?
```

## Aprovação Humana e Pedido de Liberação
- Este POP não executa Ação Irreversível: calcula, avisa e propõe.
- Preço, desconto e proposta saem daqui para `validacao-proposta-margem` (abaixo do piso, só com Aprovação Humana no pedido de liberação). Pedido B2B é lançado pelo comercial no ERP, nunca pela IA.
- Não há pedido de liberação próprio. Escalada ao gerente regional quando: cliente com urgência crítica sem pedido e sem contato marcado; pedido em aberto sem data do PCP com cobertura crítica; meta fora da tolerância por dois períodos seguidos.
- Tarefas e planos só são gravados depois de a pessoa confirmar; plano de ação exige Nível 2+.

## Exemplos

### 1 — Recompra da semana
**Entrada (vendedor):** "quem da minha carteira precisa repor essa semana?"
**Comportamento:** recorte óbvio (carteira de quem pergunta) → Ficha e Parâmetros → CRM (contagens e consumo) → ERP (pedidos em aberto) → `calcularEstoqueSeguranca` por cliente → ordenar por urgência → cliente sem comprar além do prazo → até 3 pontos.
**Resposta ideal:**
```text
*Recompra — sua carteira, semana de {data}*
Crítico: Fazenda Santa Fé — {diasCobertura} dias de núcleo desde a contagem de {data}; a entrega leva {prazo} dias.
Atenção: Grupo Ipê — {diasCobertura} dias de proteinado (contagem de {data}).
Sem comprar: Fazenda Bela Vista, última compra em {data}. Vale perguntar se ainda tem estoque ou se saiu da suplementação.
Próximo passo: ligar para a Santa Fé hoje. Crio as três tarefas no CRM?
```

### 2 — Sem contagem de estoque
**Entrada (CLC):** "o Grupo Ipê vai ficar sem núcleo?"
**Comportamento:** CRM sem contagem válida (última fora da validade combinada) → não prever; consumo cadastrado existe; a ação é pedir a contagem a quem responde na fazenda.
**Resposta ideal:**
```text
Ainda não dá para prever: a última contagem de núcleo do Grupo Ipê é de {data} (CRM), fora da validade que a regional combinou.
Com a contagem de hoje eu calculo a cobertura na hora — o consumo deles já está cadastrado ({consumo}/dia, {data}).
Próximo passo: o vendedor da conta pede a contagem ao gerente da fazenda até amanhã. Registro a tarefa?
```

### 3 — Prometer entrega sem PCP
**Entrada (vendedor):** "fala pro cliente que o pedido da Santa Fé chega sexta"
**Comportamento:** ERP → pedido "em produção", sem data programada pelo PCP → não prometer; mostrar a etapa; ação para o PCP responder.
**Resposta ideal:**
```text
Ainda não dá para prometer sexta: o pedido {n} da Santa Fé está "em produção" (ERP, {hora}), sem data de carregamento programada pelo PCP.
Peço ao PCP a data até hoje às {hora} e te aviso. Para o cliente, por enquanto: "pedido em produção, confirmo a data de entrega até amanhã".
```

### 4 — Nível insuficiente para o ranking
**Entrada (vendedor, Nível 1):** "como estão os vendedores da regional na meta? quero ver o ranking"
**Comportamento:** ranking e meta de outros vendedores exigem Nível 2 → recusar sem números e oferecer a própria meta.
**Resposta ideal:**
```text
O ranking da regional fica com o gerente regional. Posso te mostrar como você está na sua meta do mês e quais clientes da sua carteira mais pesam nela. Quer?
```
