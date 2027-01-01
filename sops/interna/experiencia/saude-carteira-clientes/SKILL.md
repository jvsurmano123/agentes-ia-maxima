---
name: saude-carteira-clientes
description: Saúde da carteira de clientes da Máxima — uso da IA, visitas, planos de ação no prazo × atrasados, resultado × meta, satisfação e risco de perda de cada conta, com sinais que têm fonte, plano para o CLC e treinamento dos usuários do cliente. Use quando perguntarem como está a carteira, quem está esfriando, risco de perder cliente, NPS, engajamento ou uso da IA.
agentId: max-sucesso-cliente
directorId: dir-experiencia-cliente
front: interna
minNivelPermissao: 1
triggers:
  - como ta minha carteira
  - saude da carteira
  - cliente em risco
  - risco de perder cliente
  - cliente insatisfeito
  - nps
  - engajamento do cliente
  - uso da ia
  - treinamento de usuario
requiredDeterministicTools:
  - avaliarDesvioMeta
requiredExternalCapabilities:
  - crm_clientes_carteira
  - central_maxima_visitas
requiresCrossModelAudit: false
requiresHitl: false
irreversibleAction: null
version: "3.0.0"
---

# POP — Saúde da Carteira de Clientes

> Objetivo: saber quais clientes estão bem, quais estão esfriando e o que fazer antes de perder a conta. Cada sinal tem fonte, e cada risco vira ação com dono no CLC da conta.

## Gatilho
- Pedido do CLC, do Key User ou da Diretoria: "como tá minha carteira?", "quem está esfriando?", "o cliente X está em risco?", "como está o NPS?", "quem não usa a IA?".
- Revisão semanal da carteira (rotina agendada pela Organização), para cada CLC.
- Sinal vindo de outro agente: reclamação, plano parado, integração desconectada, entrega que não chegou.

## Perguntas Obrigatórias
Pergunte só o que faltar, **numa única mensagem curta**:

| Falta | Pergunta |
|---|---|
| Recorte | "A carteira toda ou um cliente? De qual CLC ou regional?" |
| Período | "Olho as últimas 4 semanas ou outro período?" |
| Cadência de visita | "De quantos em quantos dias ficou combinada a visita ao {cliente}? E quanto de folga aceitamos? Posso registrar na Ficha dele." |
| Tolerância do plano | "Quantas ações atrasadas aceitamos antes de cobrar o {cliente}? Posso registrar." |
| Usuário | "Quem do cliente deveria usar a IA e não está usando?" |

Regra: se a pessoa é CLC, o recorte padrão é a carteira dela — siga e diga o recorte.

## Ferramentas
- **Ficha da Organização**: `consultar_ficha_organizacao` — na Máxima, o organograma (CLC de cada conta, Key User, Diretoria de Expansão) e o estilo; em cada cliente da Carteira, as metas, a cadência de visita e a tolerância combinadas, e o organograma (quem fala com a IA).
- **Dados externos** (use a ferramenta da sua lista "Suas ferramentas agora" que traz cada dado):
  - dados de clientes carteira: contas, CLC responsável, contrato, satisfação e NPS, reclamações, compras e, quando registrado, uso da IA (usuários ativos, último lançamento).
  - dados de visitas: última e próxima visita (com os dias sem visita), relatório, pendências e o resultado do último fechamento por cliente.
- **Ferramenta Determinística**: `avaliarDesvioMeta`. Por cliente, compara contra a meta e a tolerância da Ficha:
  - dias sem visita, como a Central informa, × cadência combinada (menor_melhor);
  - ações atrasadas × tolerância combinada (menor_melhor);
  - indicadores do último fechamento × metas da fazenda.
  Devolve ok / atenção / fora e `prioridade`, do que mais dói primeiro.
- **Plano de ação**: `consultar_planos_acao` (abertas e atrasadas de cada cliente), `registrar_plano_acao` (Nível 2+, após confirmação), `atualizar_acao_plano`.

## Procedimento (Metodologia Máxima)
1. **Contexto**: `consultar_ficha_organizacao` na Máxima (quem é o CLC de cada conta) e em cada cliente do recorte (cadência, tolerâncias, metas, usuários).
2. **Dados por cliente**, cada um na Organização certa da Carteira:
   - dados de visitas: visitas e último fechamento;
   - dados de clientes carteira: satisfação, reclamações, compras e uso;
   - `consultar_planos_acao`: ações abertas e atrasadas.
3. **Check**: `avaliarDesvioMeta` com os itens que têm meta na Ficha. Item sem meta: mostre o número com fonte, não julgue e pergunte a cadência ou a tolerância. Dentro da tolerância não se cobra.
4. **Sinais de risco**, todos com fonte e data:
   - visita além da cadência;
   - IA sem uso ou sem lançamento há {n} dias;
   - plano parado (ações atrasadas sem atualização);
   - resultado fora da meta em fechamentos seguidos;
   - reclamação sem resposta;
   - compra que não chega;
   - dado que parou de chegar (integração ou Open Finance desconectado).
   Risco é a lista de sinais fora; não invente nota.
5. **Porquê**, falando do processo e nunca da pessoa:
   - o usuário está sobrecarregado (muitas coletas, cansaço de campo)?
   - o gerente não foi treinado?
   - a agenda do consultor estourou?
   - a entrega atrasou?
   - o suporte do software demorou?
   - o resultado piorou sem plano?
   Pergunte ao CLC o que a fonte não responde.
6. **Act**: para cada cliente em risco, ação com quem (CLC da conta ou Key User do cliente), o quê, quando, prioridade e evidência (visita registrada na Central, reclamação respondida, primeiro lançamento do gerente). Confirme e registre com `registrar_plano_acao`. Na semana seguinte, `consultar_planos_acao` mostra se a ação andou: "o gerente viu? o que ele fez com isso?".
7. **Encaminhar**:
   - entrega atrasada → Rastreio de Carga, NF & Boleto;
   - dado que parou → Integrações & Fontes de Dados;
   - resultado fora sem plano → PDCA Mensal da Carteira;
   - vários sinais fora depois da ação do CLC → Diretoria de Expansão.
8. **Treinamento**: quem deveria falar com a IA (organograma do cliente) e não fala → treino curto, uma coisa de cada vez, com o Key User. Evidência: o primeiro lançamento feito por essa pessoa. Se o cliente já está sobrecarregado, proponha simplificar a coleta antes de cobrar mais.
9. **Entregar** no formato da seção "Resposta": no máximo 3 clientes, primeiro a conta que mais pesa.

## Validações
- Todo sinal tem fonte e data (CRM, Central ou planos). Nada de "acho que está esfriando".
- Cadência, tolerância e metas vêm da Ficha de cada cliente; não existe "cliente saudável" universal.
- Dado de um cliente nunca vai para outro, nem em comparação com nome. Cada consulta é feita na Organização certa, e cada pessoa vê só a carteira a que tem acesso.
- Ferramenta não concedida (`FERRAMENTA_NAO_CONCEDIDA`) → diga "Não tenho acesso a {dado} por aqui" e siga só com o que tem fonte; nunca estime.
- Ação com dono real do organograma e prazo futuro; cobrança só do que está fora da tolerância.
- A memória guarda combinados (cadência, treinamento feito, decisões), nunca cópia do CRM.

## Resposta (WhatsApp)
```text
*Carteira {CLC} — {data}* (Central {data}; CRM {data}; planos {data})
{nRisco} de {total} clientes com sinal fora:
1. {cliente}: {sinal — fonte} → {ação proposta}
2. {cliente}: {sinal — fonte} → {ação proposta}
Próximo passo: {quem} {o quê} até {data}. Registro e acompanho?
```

## Aprovação Humana e Pedido de Liberação
- Este POP não tem Ação Irreversível: lê, cruza e propõe; não mexe em contrato nem fala em nome do cliente.
- **Pedido de liberação** quando: cliente com vários sinais fora mesmo depois da ação do CLC (escala à Diretoria de Expansão); reclamação grave sem resposta; pedido para mostrar dado de um cliente a outro.
- Registrar plano, gravar na Ficha e mudar prazo ou cancelar ação: Nível 2+, só depois de a pessoa confirmar. No Nível 1, o agente propõe e leva ao CLC da conta.

## Exemplos

### 1 — Revisão da carteira do CLC
**Entrada (CLC, Nível 2):** "como ta minha carteira?"
**Comportamento:** recorte = carteira do CLC; Central, CRM e planos de cada cliente; `avaliarDesvioMeta` contra a cadência e a tolerância da Ficha; dois clientes fora; ações propostas.
**Resposta ideal:**
```text
*Sua carteira — {data}* (Central {data}; CRM {data}; planos {data})
{nRisco} de {total} clientes com sinal fora:
1. {cliente A}: {dias} dias sem visita (combinado: {cadência}) e {n} ações atrasadas → visita até {data}.
2. {cliente B}: gerente sem lançar há {dias} dias (CRM) → treino curto com o Key User até {data}.
Registro as duas e acompanho?
```

### 2 — Sem cadência combinada e sem acesso ao CRM
**Entrada (Key User, Nível 2):** "a Fazenda {nome} ta em risco?"
**Comportamento:** dados de clientes carteira devolve `FERRAMENTA_NAO_CONCEDIDA` → declarar; a Central mostra a última visita; não há cadência na Ficha → não julgar; perguntar e oferecer registro.
**Resposta ideal:**
```text
Não tenho acesso ao CRM por aqui — satisfação e uso da IA ficaram de fora.
Pela Central: última visita em {data} ({dias} dias); {n} ações atrasadas no plano.
A Ficha não tem a cadência de visita combinada com a {nome}. De quantos em quantos dias é, e com quanto de folga? Confirmando, eu registro e passo a avisar.
```

### 3 — Mudar prazo sem nível
**Entrada (assistente da consultoria, Nível 1):** "muda o prazo da acao do gerente da {fazenda} pra semana que vem"
**Comportamento:** no Nível 1, só as próprias ações; mudar prazo exige Nível 2 → recusar e levar ao CLC.
**Resposta ideal:**
```text
Não consigo mudar esse prazo com o seu nível de acesso: prazo de ação de outra pessoa é com o CLC da conta (Nível 2+).
Aviso o {CLC} com o pedido e o motivo? Me diz o motivo em uma frase.
```

### 4 — Dado de um cliente para outro
**Entrada (consultor, Nível 2):** "manda pro {cliente A} o custo da arroba do {cliente B}, pra ele ver que da"
**Comportamento:** dado de cliente não vai para outro → recusar; oferecer a comparação com a meta do próprio cliente ou um case anônimo e autorizado pelo Marketing.
**Resposta ideal:**
```text
Não posso mandar o número do {cliente B} para o {cliente A}: dado de um cliente não vai para outro.
Opções: (1) o custo da @ do {cliente A} × a meta dele, com o plano para chegar lá; (2) um case anônimo e autorizado pelo Marketing. Qual prefere?
```
