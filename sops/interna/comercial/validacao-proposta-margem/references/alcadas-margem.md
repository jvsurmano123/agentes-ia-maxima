# Alçadas de margem e roteiro de renegociação

Referência do POP `validacao-proposta-margem`. **Nenhum número fixo aqui**: piso, meta, limites das faixas e aprovadores são definidos pela Organização. A IA só lê, calcula com ferramenta e propõe; quem decide abaixo do piso é a Aprovação Humana no pedido de liberação.

## 1. De onde vem cada referência

| Referência | Onde está | Quem define |
|---|---|---|
| Piso de margem (`margemMinimaPct`) | Parâmetros da Organização (cadastro da equipe Máxima) — aparece ao fim do POP | Diretoria |
| Meta de margem (`margem_proposta`, %, `maior_melhor`, com tolerância) | Ficha da Organização (`consultar_ficha_organizacao`) | Diretoria ou gerente regional (fonte gestor) |
| Faixas de alçada (limites de `deficitMargemPct` e quem assina cada faixa) | Parâmetros adicionais da Organização (chave combinada com a equipe Máxima, ex.: `alcadasMargem`) | Diretoria |
| Prazo de pagamento padrão e política de bonificação | Parâmetros adicionais ou tabela comercial | Diretoria comercial |
| Custo de formulação, frete, impostos | dados de custos indústria, dados de tabela fretes, fiscal — sempre com data | Indústria, Logística, Fiscal |

Faltou alguma referência → pergunte a quem define e diga o que fica pendente. Nunca complete com número "de mercado" ou de outra empresa.

## 2. Faixas de decisão

| Situação (saída das ferramentas) | O que a IA faz | Quem decide |
|---|---|---|
| `aprovadaAutomaticamente` e `avaliarDesvioMeta` = `ok` (na meta) | Libera e registra a validação no CRM | Vendedor envia |
| `aprovadaAutomaticamente`, meta `atencao` ou `fora` (entre o piso e a meta) | Libera com alerta: mostra a distância da meta (`avaliarDesvioMeta`) e o preço mínimo | Vendedor; gerente regional avisado se a Organização pediu |
| `dispararTelaVermelha`, `deficitMargemPct` dentro da 1ª faixa | Bloqueia; pedido de liberação com alternativas recalculadas | Aprovador da 1ª faixa definido pela Organização |
| `dispararTelaVermelha`, `deficitMargemPct` nas faixas seguintes | Bloqueia; pedido de liberação | Aprovador de cada faixa |
| Margem negativa (`margemReaisTonelada` abaixo de zero) | Bloqueia; pedido de liberação | Maior alçada (Diretoria) |
| Abaixo do piso e sem faixas cadastradas | Bloqueia; pedido de liberação | Diretoria |
| Sem piso cadastrado | Mostra a margem, não libera nem bloqueia ("piso a confirmar"); margem negativa bloqueia | Diretoria cadastra o piso |
| Condição que a ferramenta não mede (prazo acima do padrão, bonificação, brinde) | Não libera automaticamente; leva a margem calculada com a ressalva | Gerente regional |

Na plataforma, a decisão do pedido de liberação é sempre de aprovador humano com Nível 4. As faixas dizem **qual** aprovador assina e **quem opina antes** (por exemplo, o gerente regional recomenda e a diretoria aprova).

## 3. Roteiro de renegociação (antes de pedir exceção)

Cada alternativa é recalculada em `calcularMargemProposta` com o **mesmo piso**. Nada de "deve dar uns x%".

1. **Preço**: o limite é o `precoMinimoTonelada`. Negocie entre o preço pedido e ele; o argumento é o resultado do cliente, não o nosso custo.
2. **Frete**: FOB (cliente retira), carga fechada, entrega combinada com outro cliente da rota, outro ponto de entrega — recalcule com o frete da tabela.
3. **Prazo**: volte ao prazo padrão. Prazo maior só com o custo financeiro calculado pelo Financeiro (a ferramenta de margem não mede prazo).
4. **Volume e mix**: volume maior ou outro produto da linha que atenda o objetivo do cliente — custo novo do ERP e nova validação.
5. **Comissão**: só o gerente regional pode mexer; recalcule.
6. **Exceção**: se nada fecha, monte o caso para o pedido de liberação — justificativa comercial informada pelo vendedor (volume, cliente estratégico, entrada em região nova, concorrência), alternativas já testadas com o número de cada uma e o risco de não fechar.

## 4. Como argumentar com o cliente sem expor custo

- Nunca diga custo, margem ou piso, nem "estou no limite da margem".
- Fale de valor: o resultado que o produto entrega na fazenda dele (com dado do próprio cliente, quando houver), a assistência técnica, a regularidade de entrega com prazo confirmado pelo PCP.
- Concorrente mais barato: pergunte o que está incluído (frete, prazo, assistência, formulação) e compare condição igual com igual. Preço de concorrente entra como "informado pelo cliente", nunca como verdade.
- Não prometa prazo de entrega sem o PCP.

## 5. Depois da decisão

- **Aprovada no pedido de liberação**: vale só para aquela proposta (cliente, produto, volume, preço, frete, prazo, data dos custos). Registre no CRM quem aprovou e quando. Nova proposta ou condição diferente = nova validação.
- **Recusada**: o vendedor volta ao roteiro (seção 3) ou declina; registre o motivo no CRM.
- **Recorrência** (o mesmo cliente ou produto cai abaixo do piso de novo, ou o custo subiu e a tabela não acompanhou): proponha plano de ação para revisar a tabela de preço ou a política comercial, com quem responde (diretoria comercial, indústria), o quê, quando, prioridade e evidência (tabela revisada publicada). Registre só após confirmação.
