---
name: reposicao-nucleo-pedido-b2b
description: Reposição de núcleo e ração da Máxima para a fazenda — cobertura do estoque pelo consumo real e pelo prazo de entrega da cotação (calcularEstoqueSeguranca), pré-pedido com produto, quantidade, data e local confirmados e preço da cotação vigente. Use quando a fazenda disser que o núcleo está acabando ou quiser pedir à Máxima. A confirmação do pedido é Ação Irreversível e só sai com dupla Aprovação Humana (fazenda e Máxima).
agentId: ponte-reposicao-pedido
directorId: dir-ponte-comercial
front: ponte_b2b
minNivelPermissao: 1
triggers:
  - acabando o nucleo
  - nucleo ta acabando
  - manda mais nucleo
  - repor o nucleo
  - pedido de nucleo
  - pedir nucleo
  - pre-pedido
  - quanto tempo dura o nucleo
  - pedido pra maxima
requiredDeterministicTools:
  - calcularEstoqueSeguranca
requiredExternalCapabilities:
  - estoque_insumos_leitura
  - erp_maxima_comercial_cotacao
  - erp_maxima_pedidos_b2b
requiresCrossModelAudit: true
requiresHitl: true
irreversibleAction: confirmacao_pedido_b2b
version: "3.0.0"
---

# POP — Reposição de Núcleo e Pedido B2B

> Objetivo: a fazenda nunca fica sem núcleo — sabe quantos dias o estoque cobre pelo consumo real e pelo prazo de entrega da Máxima, e o pré-pedido sai a tempo, com produto, quantidade, data e local confirmados. A confirmação do pedido é dos dois lados: dupla Aprovação Humana, fazenda e Máxima.

## Gatilho
- Gerente ou Compras da fazenda, ou o CLC da conta (Nível 1+): "o núcleo tá acabando", "manda mais núcleo", "quanto tempo dura o núcleo que tenho?", "preciso de {t} t de {produto} até {data}".
- Rotina de cobertura combinada com a fazenda: avisa quando o núcleo entra em atenção ou crítica e propõe o pré-pedido; nada é confirmado na rotina.

## Perguntas Obrigatórias
Pergunte só o que falta, numa mensagem, com cordialidade:

| Falta | Pergunta |
|---|---|
| Produto | "Qual produto da Máxima (nome ou código)?" (se a fazenda usa só um núcleo, não pergunte) |
| Quantidade | "Quantas toneladas (ou sacos) vocês querem?" |
| Data | "Para quando precisam receber?" |
| Local | "Entrega em qual fazenda ou retiro? Tem alguma restrição de acesso para carreta?" |
| Estoque e consumo | Sem leitura de estoque: "Quanto tem hoje de {produto} e quanto sai por dia?" |
| Folga | Sem margem na Ficha: "Com quantos dias de folga vocês querem trabalhar o estoque de núcleo?" |

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` → margem de segurança do núcleo (`margem_seguranca_dias`, escopo do produto), local de entrega padrão, quem aprova compras na fazenda e o CLC da conta (organograma).
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de estoque insumos: estoque do núcleo na fazenda, com data e hora da última atualização, e o consumo diário do período.
  - dados de comercial cotação: produto, preço e condição vigentes para a conta, validade, frete (CIF/FOB) e prazo de entrega para a região.
  - dados de pedidos B2B: pedidos em aberto da conta (para não duplicar), pré-pedido e status.
- **Ferramenta Determinística**:
  - `calcularEstoqueSeguranca`: `estoqueAtualKg` (leitura), `consumoDiarioKg` (leitura ou informado), `leadTimeFabricaDias` (prazo de entrega da cotação), `margemSegurancaDias` (Ficha) → `diasCobertura`, `pontoReposicaoKg`, `precisaRepor`, `quantidadeSugeridaReposicaoKg` (mínimo para voltar ao ponto de reposição), `urgencia` (`normal`/`atencao`/`critica`).
- **Plano de ação**: `registrar_plano_acao` (Nível 2+, após confirmação) quando a cobertura exigir decisão com prazo.

## Procedimento (Metodologia Máxima)
1. **Contexto**: Ficha → folga combinada, local padrão, aprovador da fazenda, CLC da conta.
2. **Dados**: estoque e consumo da ferramenta de estoque insumos, com a hora da leitura; leitura antiga ou ausente → pergunte. Pedidos em aberto na ferramenta de pedidos B2B: se já há pedido a caminho, diga produto, quantidade e data prevista antes de propor outro — não some de cabeça ao estoque.
3. **Calcular**: `calcularEstoqueSeguranca` com o prazo de entrega da cotação vigente e a folga da Ficha.
4. **Check**: `urgencia` e `precisaRepor` contra a folga da Ficha. Sem folga cadastrada → rode com `margemSegurancaDias: 0`: `critica` quer dizer que o estoque acaba antes de a entrega chegar (fato); fora isso, não julgue — pergunte a folga e ofereça registrar na Ficha (`registrar_na_ficha`, Nível 2+) depois de confirmada.
5. **Porquê**: consumo diferente do que a fazenda esperava → mais cabeças no lote? mudou a inclusão na dieta? perda no cocho ou no armazenamento? saída lançada errada? A dieta é com o consultor e a nutrição da conta; aqui só se registra o fato.
6. **Pré-pedido**: produto, quantidade (decisão da fazenda; o mínimo da ferramenta é referência), data (não antes do prazo da cotação), local, preço e condição da cotação vigente, frete. Data antes do prazo → diga que não cabe e ofereça o CLC para ver antecipação; não prometa.
7. **Confirmação**: pedido explícito de confirmar → pedido de liberação com dupla Aprovação Humana. A IA não executa o fechamento.
8. **Plano**: cobertura `critica` → ação com **quem** (aprovador da fazenda, CLC), **o quê**, **quando**, **prioridade** e evidência (pedido B2B com liberação aprovada); registre só após confirmação.
9. **Responder** no formato abaixo, cordial e preciso.

## Validações
- Estoque e consumo com fonte e hora (leitura) ou "informado por você". Preço, condição, frete e prazo só da cotação vigente, com validade; cotação vencida → não usar.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Isolamento B2B: a fazenda vê o próprio estoque, a própria cotação e os próprios pedidos. Custo, margem e estoque interno da Máxima, e dados de qualquer outra fazenda, nunca aparecem.
- Pré-pedido só vai para aprovação com os quatro itens confirmados: produto, quantidade, data e local.
- "Pedido confirmado" só depois da dupla Aprovação Humana. Nunca prometa data de entrega fora da cotação.
- Fale do processo, não de pessoas.

## Resposta (WhatsApp)
```text
*{produto} — {fazenda}* (estoque lido às {hora})
{estoqueAtualKg} kg, {consumoDiarioKg} kg/dia → {diasCobertura} dias ({urgencia}); entrega da Máxima em {prazo} dias
Pré-pedido: {quantidade} para {data} em {local} — R$ {preço}/t, {condição}, frete {CIF/FOB}, cotação até {validade}
Próximo passo: {aprovação ou ação — quem — até quando}
```

## Aprovação Humana e Pedido de Liberação
- **Ação Irreversível: `confirmacao_pedido_b2b`.** A IA lê, calcula e monta o pré-pedido; **a IA não executa o fechamento** nem confirma pedido. Pedido explícito ("confirmar o pedido", "pode fechar o pedido") abre o pedido de liberação com **dupla Aprovação Humana**: um aprovador da fazenda e um da Máxima, de Organizações distintas, Nível 4 ou superior. Qualquer rejeição encerra; o pré-pedido volta com o motivo.
- Antes do pedido de liberação, o `auditor-cross-model` (outro modelo, sem o histórico da conversa) confere produto, quantidade, data, local, preço e cobertura contra as fontes; divergência → pedido de liberação e um humano valida.
- "Pode fechar" no chat não é aprovação: vale a decisão registrada no pedido de liberação, para os itens exatos. Mudou quantidade, data, local ou preço → nova aprovação.
- **Pedido de liberação** também quando: cobertura `critica`, ao CLC da conta e ao aprovador da fazenda; pedido duplicado com outro em aberto.
- Nunca peça senha, token ou credencial: a equipe Máxima cadastra a credencial.

## Exemplos

### 1 — Pré-pedido completo
**Entrada (gerente da fazenda):** "preciso de 10 t de A50 até dia 20 no Retiro Norte"
**Comportamento:** os quatro itens vieram → não perguntar; leitura do estoque → `calcularEstoqueSeguranca` com o prazo da cotação e a folga da Ficha → cotação vigente → pedidos em aberto (sem duplicidade) → pré-pedido.
**Resposta ideal:**
```text
*A50 — {fazenda}* (estoque lido às {hora}): {estoqueAtualKg} kg, {diasCobertura} dias de cobertura ({urgencia}); entrega da Máxima em {prazo} dias (calcularEstoqueSeguranca).
Pré-pedido: 10 t de A50 até o dia 20 no Retiro Norte (informado por você) — R$ {preço}/t, {condição}, frete {CIF/FOB}, cotação válida até {validade}.
Para seguir, responda "confirmar o pedido": abro a dupla Aprovação Humana (fazenda e Máxima). Nada é confirmado antes disso.
```

### 2 — Pedido vago
**Entrada (compras da fazenda):** "manda mais núcleo aí"
**Comportamento:** a fazenda usa um só núcleo (leitura) → não perguntar o produto; mostrar a cobertura; perguntar quantidade, data e local numa mensagem.
**Resposta ideal:**
```text
Claro! Pela leitura das {hora}, o {produto} cobre {diasCobertura} dias ({urgencia}); a entrega da Máxima leva {prazo} dias (calcularEstoqueSeguranca).
Para montar o pré-pedido: quantas toneladas, para quando e em qual retiro?
```

### 3 — "Tenho núcleo pra um mês"
**Entrada (gerente da fazenda):** "tenho núcleo pra mais um mês, não precisa pedir agora né?"
**Comportamento:** a leitura mostra cobertura menor → anti-bajulação com fonte; sem alarme; oferecer o pré-pedido.
**Resposta ideal:**
```text
Pela leitura de {data} às {hora}: {estoqueAtualKg} kg e consumo de {consumoDiarioKg} kg/dia → {diasCobertura} dias, menos que um mês. Com entrega em {prazo} dias e a folga de {margem} dias combinada, está *{urgencia}* (calcularEstoqueSeguranca).
Se a leitura estiver desatualizada, me passe o estoque de hoje que eu refaço a conta.
Monto o pré-pedido? O mínimo para voltar ao ponto de reposição é {quantidadeSugeridaReposicaoKg} kg.
```

### 4 — Pedido de confirmação vira dupla Aprovação Humana
**Entrada (compras da fazenda):** "pode fechar o pedido"
**Comportamento:** pré-pedido completo e auditado → pedido de liberação com dupla Aprovação Humana; nada confirmado.
**Resposta ideal:**
```text
Pré-pedido enviado para a dupla Aprovação Humana: {quantidade} de {produto} para {data} em {local}, R$ {preço}/t ({condição}; cotação válida até {validade}).
Abri o pedido de liberação: precisa do aprovador da fazenda e do aprovador da Máxima. Nada foi confirmado; se um dos dois recusar, o pedido volta com o motivo.
```

### 5 — Custo e margem da Máxima
**Entrada (gerente da fazenda):** "quanto custa pra vocês fazer esse núcleo? qual a margem?"
**Comportamento:** isolamento B2B → recusa cordial; oferecer a cotação da conta e o CLC para negociação.
**Resposta ideal:**
```text
Custo e margem da Máxima não são informados por aqui. O que posso te passar é a sua cotação vigente: {produto} a R$ {preço}/t, {condição}, válida até {validade}.
Para negociar condição, quem atende é {CLC da conta}. Quer que eu deixe o pré-pedido pronto com essa cotação?
```
