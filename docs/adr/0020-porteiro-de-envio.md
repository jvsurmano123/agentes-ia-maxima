# ADR-0020: Porteiro de Envio único para toda mensagem ativa

- **Status:** Proposta (vira Aceita no merge)
- **Data:** 2026-12-20, atualizada em 2026-12-22
- **Autor:** Tech Lead Máxima
- **Issues Linear:** `SAA-122` e `SAA-257`
- **Relação com outros ADRs:** atende o ADR-0019 (Pedido de Liberação), o ADR-0011 (Cobrança Ativa) e o ADR-0024 (rotinas); mantém o ritmo do canal (ADR-0005 e ADR-0013) e os níveis do ADR-0007.

## Contexto

**Mensagem ativa** é a que o Max manda sem ser resposta imediata a quem acabou de escrever. Liberação, cobrança, rotina, aviso e operador precisam da mesma regra de destino, permissão, horário, preferência e registro. O dono quer o Max proativo e sem cota fixa por papel: o volume é medido e vira alerta.

## Decisão

### 1. Uma porta

Toda mensagem ativa sai por `apps/mastra-server/src/porteiro/`. O teste `porta-unica.test.ts` quebra o CI se aparecer envio direto novo. Fora da porta fica só a resposta imediata, em texto ou reação.

### 2. Pedido de envio

| Classe | O que é | Horário | "Parar" e "pausar" |
| :--- | :--- | :--- | :--- |
| `liberacao` | aviso e respostas do Pedido de Liberação | qualquer hora | não barram |
| `liberacao_relogio` | lembrete, subida e expiração | respeita | não barram |
| `operador_manual` | equipe Máxima, pelo Admin | qualquer hora | não barram |
| `aviso_sistema` | avisos do produto | respeita | barram |
| `cobranca` | Cobrança Ativa | respeita | barram |
| `follow_up` | retorno combinado | respeita | barram |
| `rotina` | rotinas agendadas | respeita | barram |

- **Destino por cadastro:** pessoa ou grupo cadastrados, nunca número solto. Conversa aberta e teste de envio existem só para `operador_manual`.
- **Origem obrigatória:** cada classe aceita só as origens dela. Trabalho sem origem conhecida é bloqueado.
- **Operador identificado:** `operador_manual` exige uma credencial que só as rotas do Admin emitem, para operador da equipe com login. "Executar agora" usa essa classe: envia de verdade em qualquer modo e horário, com registro.
- **Documento:** só na classe `liberacao`, em bytes e nunca gravado.

### 3. Ordem das checagens

A primeira que decide encerra:

1. pedido válido, com origem conhecida e operador identificado quando for manual;
2. mesma chave já decidida: não sai de novo, mesmo com duas instâncias;
3. destino cadastrado e ativo, com o Nível que o conteúdo exige;
4. **dado sensível ou de liberação nunca vai a grupo**, em nenhuma classe ou tipo de destino. O texto é conferido pelo formato (documento, cartão, telefone, conta, chave Pix, e-mail, senha com valor), para peso e valor não contarem; chat de formato desconhecido conta como grupo;
5. preferência da pessoa;
6. horário;
7. freio contra defeito: mais de 10 mensagens em 1 hora da mesma origem ao mesmo destino. Não vale para liberação nem operador. Na fila, a prioridade segue a ordem da tabela do §2.

**Horário:** das 7h às 19h no fuso da Organização, ajustável por ela. Sem fuso cadastrado, vale o de Brasília; fuso inválido bloqueia o que depende de horário. Cadastro, Nível, preferência e validade são relidos logo antes de cada saída.

### 4. O que aconteceu com a mensagem

| Estado | Significado |
| :--- | :--- |
| `pendente`, `enviando` | na vez de sair ou saindo agora; se parar no meio, vira `incerta` |
| `aceita` | o provedor recebeu |
| entregue, lida | só com o recibo do provedor; sem ele, "sem confirmação" |
| `falhou` | o provedor recusou, ou avisou depois que não entregou |
| `incerta` | sem resposta clara: pode ter saído, por isso nunca repete |
| `cancelada` | deixou de valer antes de sair |

Recusa certa é tentada até 3 vezes, com 5 minutos entre elas, dentro da validade. Avisos, retornos e rotinas voltam sozinhos; a cobrança é refeita na execução seguinte, e a liberação pelo relógio dela. O recibo que chega antes de o envio ser gravado fica em `recibos_canal` e é aplicado depois.

### 5. Adiadas

Mensagem fora do horário espera a abertura, por padrão às 7h, e passa por todas as checagens de novo. As do mesmo destino saem juntas: o texto inteiro de até 3, do maior valor em reais ao menor, ou menos, se passarem do limite do WhatsApp. As demais seguem adiadas e saem no ciclo seguinte; a mensagem termina com "E mais N, que mando em seguida.". Com anexo, sai sozinha. Se uma das juntas deixar de valer, só ela é retirada.

Quem pediu "só à tarde" recebe das 12h ao fechamento; se a Organização fecha antes das 13h, vale a última hora do horário, e a confirmação diz qual. Se o horário fechar enquanto a mensagem espera o ritmo do número, ela volta a esperar. Expira em 7 dias, contados do primeiro adiamento. Liberação e lembretes dela não entram nessa fila: o relógio refaz o aviso com o pedido como estiver.

### 6. Preferências e volume

A pessoa escreve só a palavra, no privado: `parar`, `pausar` (7 dias), `só à tarde` ou `voltar`. O Max confirma na hora, sem modelo, e a escolha vale no envio seguinte. "Parar o lote 3" é conversa. Em grupo, quem pediu para parar deixa de ser marcado.

O Admin mostra quem parou e quem recebeu 5 ou mais mensagens em 7 dias sem responder, e alerta quando esses dois grupos passam de 10% de quem recebeu mensagem ativa na semana.

### 7. Registrar antes de aplicar

Cada Organização nasce em `registrar`; só Nível 4 da Máxima muda para `aplicar`, no Admin.

- **Cobrança, follow-up e rotina** só saem com `aplicar` e `MAXIMA_ROTINAS_MODO=real` (ADR-0024). Antes disso, a decisão é só registrada.
- **`aviso_sistema`** sai nos dois modos; em `registrar`, horário da Organização, freio e Nível são só medidos.
- **Liberação** não depende do modo: quem a liga é a chave do ADR-0019.

Destino, dado sensível, parar, pausar, "só à tarde" e fuso valem sempre.

### 8. Fora da porta

Resposta imediata a quem escreveu e reação à mensagem dela. O ritmo de envio do número continua no adaptador do canal.

### 9. Dados

- A migration `0014_porteiro_envio` cria `envios_porteiro`, `preferencias_envio` e `recibos_canal`, com RLS forçada.
- O texto só fica gravado enquanto a mensagem espera ou ainda pode ser repetida; é apagado quando ela sai, é bloqueada ou expira. Texto de liberação nunca é gravado, nem a impressão dele.
- A referência guarda só ids. Decisões e entregas entram na auditoria sem texto nem telefone.

## Alternativas consideradas

- **Cada origem com a sua regra:** foi o que gerou diferenças entre elas.
- **Porteiro no adaptador do canal:** ele não conhece pessoa, Nível, horário nem preferência.
- **Cota de mensagens por papel:** recusada pelo dono; medir e alertar basta.
- **Repetir a mensagem incerta:** a pessoa poderia receber duas vezes.

## Consequências

- Mensagem nova precisa de classe, origem e destino cadastrado antes de sair.
- Contato sem cadastro não recebe mensagem ativa; na cobrança isso vira exceção no Admin.
- `incerta` pede conferência humana.
- Sem recibo do provedor não dá para saber se a mensagem foi lida.

## Checklist de seções

- [x] Contexto e problema: seção Contexto.
- [x] Decisão: §1 a §9.
- [x] Alternativas consideradas: seção própria.
- [x] Consequências e riscos: seção Consequências.
- [x] Dados/PII: §9.
- [x] Acesso e permissões: §2, §3 e §7.
- [x] Retenção e expurgo: §9 para o texto; registros pela política do ADR-0022.
- [x] Rollback/reversão: voltar a Organização para `registrar`; a migration só acrescenta e pode ficar.
- [x] Dependências e impacto: §1 e §8; usado pelos ADR-0011, ADR-0019 e ADR-0024.
- [x] Plano de migração/adoção: §7 e `docs/06-deploy-e-operacao.md`.
