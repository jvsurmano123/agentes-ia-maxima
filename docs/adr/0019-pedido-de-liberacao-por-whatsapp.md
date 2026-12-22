# ADR-0019: Pedido de Liberação por WhatsApp

- **Status:** Proposta (vira Aceita no merge)
- **Data:** 2026-12-20, atualizada em 2026-12-22
- **Autor:** Tech Lead Máxima
- **Issues Linear:** `SAA-113` e `SAA-257`
- **Relação com outros ADRs:** complementa o ADR-0007 (auditoria em 3 camadas) e o ADR-0017 (salvaguardas); altera em parte o ADR-0018 (PDF da trava); todo aviso sai pelo ADR-0020 (Porteiro de Envio).

## Contexto

O Max é 100% WhatsApp: o cliente não tem página nem portal. A trava humana de uma **Ação Irreversível**, de uma regra violada ou de uma discordância do auditor precisa ser resolvida no privado do responsável, com prova de quem decidiu, sem depender de a IA entender a resposta e sem executar duas vezes.

## Decisão

### 1. Uma chave por Organização

A chave `liberacao.ligada` da Ficha diz quem decide. Nasce desligada e nunca há dois caminhos válidos ao mesmo tempo.

| | Desligada | Ligada |
| :--- | :--- | :--- |
| Quem decide | equipe Máxima, no Admin, com Nível 4 naquela Organização | o responsável, no privado do WhatsApp |
| Avisos ao cliente | nenhum | sim, em qualquer modo do Porteiro |
| Rota de decisão do Admin | decide | recusa (409) |
| Pedido entre fazenda e Máxima (B2B) | fica parado | uma pessoa de cada lado |

Valor, número de pessoas, conteúdo travado, prazo e execução única valem nos dois caminhos. Ligar exige um dono e alguém da equipe Máxima indicados, e todo indicado precisa estar ativo, com o Nível do papel e número verificado. Ligar ou desligar troca cada pedido aberto por outro igual, com o mesmo prazo e sem as aprovações já dadas.

### 2. Comandos lidos antes do agente

Gramática fechada, sem modelo. Nenhuma ferramenta do agente libera ou nega.

| Mensagem | Efeito |
| :--- | :--- |
| `LIBERA K7Q2` | abre a confirmação, que vale 10 minutos |
| `SIM` ou `SIM K7Q2` | libera, só depois do `LIBERA` |
| `NÃO` ou qualquer outro assunto | desfaz a confirmação |
| `NEGA K7Q2` | nega na hora; a mensagem seguinte, em até 10 minutos, pode ser o motivo |
| `DETALHES K7Q2` | manda o PDF "Detalhes do pedido" ou, se o arquivo falhar, o texto; não muda pedido nem prazo |

**Nunca decidem:** áudio, legenda, figurinha, reação, mensagem encaminhada, editada ou que cita outra, grupo, "pode sim", número solto como `1`, texto com letra trocada, mensagem com mais de 15 minutos ou sem horário e id do provedor, e remetente sem telefone resolvido. Silêncio nunca libera. Se um `SIM` solto servir a mais de uma pergunta, o Max pergunta qual.

### 3. Código do pedido

Quatro caracteres, com letra e número, sem `0`, `1`, `I`, `L` e `O`. Não se repete entre pedidos abertos. Serve para achar o pedido, não para autorizar. Código errado, alheio ou inexistente recebe a mesma resposta; a 5ª recusa em 1 hora é marcada para alerta na auditoria e não bloqueia a pessoa.

### 4. Quem decide

O telefone precisa ser de usuário ativo, com número verificado há pelo menos 24 horas. Responsabilidade e Nível são relidos do banco no `LIBERA`, no `SIM` e na segunda aprovação. Nome do perfil e organograma não autorizam.

| Ação | Responsável |
| :--- | :--- |
| Pagamento, compra, boleto, nota fiscal, escrita em sistema externo e outras regras violadas | dono |
| Margem abaixo do piso e publicação de marketing | gerente; acima dele, o dono |
| Ativação de agente novo | equipe Máxima, Nível 4 |
| Pedido B2B | dono e equipe Máxima |
| Discordância do auditor | equipe Máxima |

Sem dono indicado, vale quem tem Nível 4 na Organização. Quem pediu também pode liberar, se for o responsável; o Admin sinaliza. Quando o auditor discorda, a equipe Máxima resolve primeiro, com os mesmos comandos; se a ação for irreversível, nasce depois o pedido do cliente.

**Trocar o número ou dar Nível 4** só no Admin, com dois operadores identificados, de Nível 4 na Máxima:

1. Um propõe, com justificativa; outro confirma.
2. Na troca de número, o antigo para de decidir na confirmação e recebe um aviso.
3. A pessoa prova que o número é dela mandando ao Max um código de 6 caracteres, válido por 24 horas. O 5º erro em 1 hora encerra a mudança.
4. A mudança passa a valer para liberações 24 horas depois da prova.

Os pedidos abertos em que a pessoa é responsável ou já liberou perdem a validade na confirmação. Mudar responsáveis, limite ou prazos também exige dois operadores e derruba os pedidos abertos. O primeiro Nível 4 de uma Organização cliente que nunca teve um pode ser cadastrado direto.

### 5. Uma ou duas pessoas

- Até R$ 50.000,00: uma pessoa. A partir de R$ 50.000,01: duas pessoas diferentes. O limite é da Organização.
- Valor ausente, em texto, negativo ou com fração de centavo é **ilegível** e pede duas pessoas. Publicação de marketing e ativação de agente não têm valor e pedem uma.
- B2B pede sempre duas, uma da fazenda e uma da Máxima, em qualquer valor.
- A segunda pessoa é a indicada; sem ela, outro dono ou alguém da Organização com Nível 4 ou 3. Sem segunda pessoa apta, nada executa e o pedido expira.
- Uma negativa derruba tudo. Se quem liberou primeiro perdeu a validade, a segunda liberação não completa a dele: o pedido cai.

O valor vem do conteúdo da ação, nunca do texto do modelo. A concessão da ferramenta diz onde ele está, em `config.liberacao`, por operação:

```json
{ "liberacao": { "pagar_titulo": { "campoValor": "valor", "campoReferencia": "tituloId", "campoDestino": "favorecido" } } }
```

`campoReferencia` identifica o negócio: a mesma referência com outro conteúdo substitui o pedido aberto. `campoDestino` é o nome mostrado a quem decide. Sem `campoValor`, o valor é ilegível. No Pluggy o campo do valor é fixo no código.

### 6. Prazos

Contados da abertura e ajustáveis por Organização: **lembrete em 1 h, sobe em 3 h, expira em 12 h**, uma vez cada.

- Na subida, o superior passa a poder decidir. Dono sem superior recebe outro lembrete, e o pedido segue até expirar.
- O primeiro aviso e as respostas saem a qualquer hora. Lembrete, subida e aviso de expiração esperam o horário permitido.
- O prazo é conferido na decisão: pedido vencido não executa, mesmo que o relógio não tenha rodado.

### 7. Conteúdo travado e execução única

O pedido guarda o conteúdo exato da ação e a impressão dele (SHA-256), imutáveis no banco. Conteúdo diferente abre outro pedido; aprovação não passa de um para o outro.

Liberado, o sistema reserva a execução no banco (uma por pedido, mesmo com duas instâncias), relê concessão, agente e acesso de quem pediu, e chama a ferramenta uma vez com o conteúdo gravado.

| Situação | Quando |
| :--- | :--- |
| `concluido` | o sistema respondeu com sucesso |
| `falhou` | há prova de que nada aconteceu |
| `incerto` | o sistema não respondeu, caiu ou deu resposta duvidosa |
| `sem_acao` | não há ação automática por trás da trava; o Max diz isso |

**Nada é repetido sozinho**, nem `falhou` nem `incerto`. Quem liberou e quem pediu recebem o resultado real.

### 8. Admin

Lista e detalhe dos pedidos, com quem decidiu, por onde e o que houve. Com a chave ligada, a única ação é reenviar o aviso, no máximo a cada 10 minutos. Se quem pediu não puder ser atendido por falta de responsável com número verificado, ele é avisado e o pedido aparece como "sem responsável".

### 9. Dados e auditoria

- A migration `0015_liberacao` amplia `telas_vermelhas` e cria `liberacao_esperas`, `liberacao_execucoes`, `liberacao_avisos`, `liberacao_tentativas` e `mudancas_cadastro`, com RLS forçada.
- Quem decide vê só uma lista fixa de campos, como ação, valor, destino, origem do valor, motivo da trava e prazo. Conta, chave e documento ficam de fora, também no PDF.
- Comando de liberação não entra no histórico da conversa nem na memória do agente. Código, comando e telefone não vão para log nem auditoria; a auditoria guarda ids, passo e motivo.

## Alternativas consideradas

- **Página de aprovação para o cliente:** contraria o produto 100% WhatsApp.
- **O agente interpretar a resposta:** "pode sim" para outra pergunta viraria dinheiro.
- **Liberar em uma mensagem:** um toque errado bastaria; o segundo passo mostra o valor de novo.
- **Admin decidindo junto com o WhatsApp:** dois caminhos dariam duas verdades sobre quem liberou.
- **Repetir a execução que falhou:** sem confirmação do sistema externo, repetir pode pagar duas vezes.

## Consequências

- Quem decide responde duas mensagens, e áudio não serve. É o preço de não executar por engano.
- Concessão sem `config.liberacao` pede duas pessoas em toda escrita: vale configurar antes de ligar.
- `incerto` exige que alguém confira no sistema de origem.
- Trocar de número custa pelo menos 24 horas sem liberar.
- O relógio agendado roda das 7h às 20h45 de Brasília; fora disso, só o prazo e a resposta da pessoa contam.

## Checklist de seções

- [x] Contexto e problema: seção Contexto.
- [x] Decisão: §1 a §9.
- [x] Alternativas consideradas: seção própria.
- [x] Consequências e riscos: seção Consequências.
- [x] Dados/PII: §9.
- [x] Acesso e permissões: §1, §4 e §8.
- [x] Retenção e expurgo: pela política do ADR-0022; aqui nada é apagado sozinho.
- [x] Rollback/reversão: desligar a chave da Organização; a migration só acrescenta e pode ficar.
- [x] Dependências e impacto: ADR-0020 para os avisos, relógio do ADR-0024 e `config.liberacao` nas concessões.
- [x] Plano de migração/adoção: `docs/06-deploy-e-operacao.md`, seção "Ligar o Max que conversa, libera e cobra".
