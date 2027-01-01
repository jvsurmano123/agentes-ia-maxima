# ADR-0024: Rotinas agendadas do Max em produção

- **Status:** Aceita
- **Data:** 2026-12-21, com a §8 e o envio pelo Porteiro em 2026-12-22
- **Autor:** Tech Lead (plano) e Responsável Max (implementação, `SAA-264`)
- **Relação com outros ADRs:** ADR-0009 (agendador por Organização), ADR-0011 (Cobrança Ativa), ADR-0015 (Número da Máxima e Grupos de Área), ADR-0020 (Porteiro de Envio), ADR-0022 (guarda de dados pessoais) e ADR-0023 (níveis no Admin).
- **Escopo:** construir e provar o caminho do envio automático. **Ligar é outra decisão:** cada etapa com envio real pede novo OK do dono.

## Contexto

O Max roda em funções sem estado: não existe um processo ligado o tempo todo para acordar as rotinas. Uma chamada de fora pode atrasar, repetir ou se sobrepor à anterior. E uma mensagem enviada não volta: errar o destinatário ou mandar duas vezes é pior do que perder um resumo.

## Decisão

### 1. Relógio: agendamento da Vercel a cada 15 minutos

- `vercel.json` chama `GET /internal/agendador/tick` em `*/15 7-20 * * *`, no fuso `America/Sao_Paulo`: 56 chamadas por dia, 1.736 em 31 dias.
- O recurso está em Beta na Vercel. Se mudar, a rota continua igual e só o relógio troca.
- Cabe no plano atual: intervalo mínimo de 15 minutos e 5.000 execuções por mês ([limites](https://vercel.com/docs/schedules/limits)). Função de até 300 s ([duração](https://vercel.com/docs/functions/configuring-functions/duration)).
- A rota exige `Authorization: Bearer <CRON_SECRET>`, que a Vercel envia sozinha. Segredo ausente ou com menos de 16 caracteres responde 503; errado, 401. A comparação é em tempo constante.
- Antes de subir o Max, a rota lê só o banco. Sem rotina para agora, responde e termina. Registra contagens, duração e se a instância era nova.
- Todo ciclo autenticado, em qualquer modo, escreve e apaga uma linha no banco, para o plano gratuito do Supabase não pausar o projeto por falta de uso. Nada fica gravado e nada é enviado. Falha no ping entra na contagem e não segura as rotinas.
- Cada ciclo começa rotinas novas por até 180 s, da mais atrasada para a mais nova. O que sobra fica para o próximo. Depois de 240 s contados desde o pedido, nenhum envio novo começa: a cobrança para antes da próxima pessoa e o agente que ainda escreve é interrompido.

### 2. Três chaves para o envio automático

Sai de verdade só com as três ao mesmo tempo; vale sempre a mais restritiva:

| Chave | Onde | Padrão |
| :--- | :--- | :--- |
| Trava geral | `MAXIMA_ROTINAS_MODO` = `desligado`, `simulacao` ou `real` | ausente, vazia ou inválida = `desligado` |
| Organização | Porteiro de Envio em modo de aplicação | sem ele, no máximo `simulacao` |
| Rotina | `modo_envio` = `bloqueada`, `simulacao` ou `real` | nasce `bloqueada` |

O acompanhamento (follow-up) usa a mesma trava. **"Executar agora" fica fora das três chaves e envia de verdade**, por decisão do dono. Ninguém do time usa esse botão em produção para testar: para isso existem a prévia e a simulação.

### 3. O que foi revisado é o que sai

- A **versão** da rotina é uma impressão de agente, POP, horário, conteúdo e destino resolvido (grupo ou pessoa, com número, situação e áreas).
- Liberar exige a versão que a pessoa viu. Se algo mudou, o servidor responde 409.
- Mudar um grupo, uma pessoa ou a área do agente de forma que troque o destino devolve a rotina para `bloqueada` na mesma transação, com `agendamento.modo_alterado`. Excluir a pessoa, ou excluir ou restaurar o agente, também bloqueia. Mudar só o nome do grupo não bloqueia.
- Rotina no formato antigo (`sessionId` e `chatId` no conteúdo) só vale quando o chat é de um grupo ou de uma pessoa cadastrada na Organização. O celular com e sem o 9º dígito é o mesmo.
- O número de WhatsApp de uma rotina ou de um grupo é da própria Organização ou da Organização interna (o Número da Máxima). Destino sem dono conhecido é recusado ao criar, editar, religar, liberar, reservar e enviar. Pausar uma rotina antiga nessa situação continua permitido.
- `destino: null` vale o mesmo que destino ausente. Banco, servidor e Admin leem o destino por uma função só (`lerDestinoRotina`).
- A mesma conferência de número e conversa vale para o follow-up, a resposta do operador, o aviso de pedido e as ações do Admin em um grupo. Ver, renomear, pausar e tirar a configuração do grupo não usam o número e continuam permitidos.
- "Executar agora" também leva a versão que a pessoa tinha na tela: se a rotina ou o destino mudou, o servidor responde 409 e nada sai.
- No clique, a área do agente também é conferida entre a reserva e o destino: se mudou, nada sai.
- Com a trava geral desligada, o ciclo só encerra a execução manual que caiu no meio (`rotina.interrompida`). Nada sai.
- A versão não inclui o texto do POP nem as instruções do agente. Publicar esses textos já exige Nível 4.
- A versão é conferida outra vez na reserva e logo antes de cada envio, com a rotina e o destino lidos na própria reserva. No clique manual vale a mesma ideia: editar, pausar ou bloquear a rotina no meio para o envio.
- Liberação feita antes desta versão do Max não tem versão gravada: a rotina volta a pedir revisão.

### 4. Cada ocorrência sai no máximo uma vez

- `execucoes_rotina` guarda uma linha por execução. Índices únicos impedem duas execuções em curso da mesma rotina e duas automáticas da mesma ocorrência.
- A reserva vale 6 minutos, mais que o limite da função. Vencida, vira `rotina.interrompida`: não repete, e a rotina fica livre.
- Tudo sai pelo Porteiro de Envio (ADR-0020), com uma chave por ocorrência: a mesma ocorrência não sai duas vezes, mesmo que o servidor caia antes de gravar o resultado. Sem confirmação do provedor, a mensagem não se repete.
- Clique manual usa a mesma reserva. Junto com o automático, ou com outro clique, só um sai; o outro recebe 409. Clique antes da hora marca a ocorrência como `rotina.pulada`, no momento em que a primeira mensagem é autorizada. Vale para a ocorrência do mesmo dia: clicar na quinta não pula a de sexta. Clique depois da janela registra antes o que se perdeu.

### 5. Horário

- Só valem ocorrências posteriores à liberação e à última vez em que a rotina foi religada.
- Atraso de até 45 minutos sai. Acima disso, `rotina.perdida`, uma vez. Depois de uma parada, sai só a ocorrência mais recente.
- Mensagem automática sai das 7h às 19h no fuso da Organização. Por isso só dá para liberar horário entre 7h00 e 18h15. O relógio acorda das 7h às 20h45 de Brasília; em fuso adiantado, como o de Fernando de Noronha, o primeiro horário liberável é 7h15.
- Execução que passa das 19h enquanto escreve deixa a mensagem guardada para a manhã. Ela só sai se a rotina ainda estiver liberada na mesma versão.
- Preferir minutos 00, 15, 30 ou 45: o atraso normal cai para até 15 minutos.

### 6. Ver antes de enviar

- **Prévia (Nível 4):** roda a rotina e mostra as mensagens com contato mascarado. Não envia, não grava e responde com `Cache-Control: no-store`. A IA pode escrever diferente a cada vez: a prévia mostra o tipo de texto, não o texto exato.
- **Simulação:** o mesmo caminho com envio falso. Registra `rotina.simulada` só com contagens e não conta como cobrança.
- Nas duas, ferramenta que grava ou age fora do Max responde "simulação" sem executar, o rastreio da IA não guarda entrada nem saída, e a memória da conversa é descartável: um Diretor que delega não deixa o texto gravado.
- A prévia da cobrança mostra o que sairia no horário (até 10 pessoas) e avisa quantas ficam para depois.

### 7. Cobrança Ativa

- Uma mensagem por pessoa, com até 5 ações e "mais N". Quem é superior recebe uma só, junto com as próprias ações.
- Até 10 pessoas por execução automática, começando por quem está há mais tempo sem cobrança.
- Só a ação listada na mensagem conta como cobrada.
- A cobrança é gravada colada ao envio, antes dele. Sem conseguir gravar, não envia. Se o provedor não confirma, a cobrança fica como `incerta`: não se repete no mesmo dia e não conta para escalar. Se o provedor recusou, fica como `falhou` e pode sair de novo.
- Quem falhou vai para o fim da fila: um número com defeito não segura a vez dos outros.
- A cobrança vai sempre no privado, pelo Número da Máxima. Nunca em grupo.
- Só uma cobrança roda por vez em cada Organização, seja qual for a rotina. A outra espera o próximo ciclo.
- A lista é relida antes de cada envio: ação concluída, repassada ou já cobrada sai da mensagem. Pessoa desativada no cadastro não recebe, nem pelo telefone anotado na ficha. Dois ativos com o mesmo nome, sem telefone nem cadastro ligado à ação: ninguém recebe, e a ação aparece como sem contato.
- "Executar agora" não tem limite de pessoas, só de tempo.
- O corte do Porteiro entra antes do limite de pessoas.
- Executada de novo no mesmo dia, sem nada novo a cobrar, a rotina diz quantas mensagens já foram aceitas e quantas ficaram sem confirmação.

### 8. O resultado diz a verdade

- Cada execução guarda e mostra cinco contagens: enviadas, falhas, incertas (sem confirmação), adiadas e exceções (ações que não puderam ir ao responsável).
- Com alguma falha ou incerta, a execução não é concluída com sucesso: `ok` é `false` na auditoria, na resposta do clique e no tick. O Admin mostra "Concluída com falhas". Adiadas e exceções não contam como falha.
- A lista de Rotinas mostra a última ocorrência que pede atenção, com o motivo: recusada, perdida, interrompida, com falha ou bloqueada pelo sistema. A próxima que der certo limpa o aviso; nos bloqueios, liberar de novo também limpa.

## Auditoria: onde cada ocorrência termina

| Evento | Quando |
| :--- | :--- |
| `cron.execucao` | execução automática real, com sucesso ou erro |
| `rotina.simulada`, `rotina.previa` | simulação e prévia |
| `agendamento.execucao_manual`, `agendamento.execucao_manual_recusada` | "Executar agora" |
| `rotina.nao_executada` | a reserva foi recusada (outra execução, rotina mudou, já tratada) |
| `rotina.pulada`, `rotina.perdida`, `rotina.interrompida` | clique antecipado, atraso acima de 45 min, queda no meio |
| `agendamento.modo_alterado` | liberação, bloqueio e bloqueio automático com o motivo |

## Alternativas consideradas

| Alternativa | Por que não |
| :--- | :--- |
| Chamada a cada minuto | não cabe no plano atual; o ganho é só reduzir o atraso |
| Servidor contínuo só para o agendador | mais uma máquina e mais um disparador no mesmo banco |
| Cron Jobs da Vercel, recurso antigo | uma vez por dia no plano atual |
| Trava em memória ou só na coluna `ultima_execucao_em` | não separa clique de automático e não explica a queda no meio |
| Repetir depois de falha | risco de mensagem dupla; preferimos perder um resumo |

## Adoção

1. **Simular:** `MAXIMA_ROTINAS_MODO=simulacao`, por 5 dias úteis, com consumo medido.
2. **Uma pessoa** da Máxima, no privado; depois **um grupo interno**; depois **a cobrança interna**.
3. **Primeiro cliente**, uma rotina e uma pessoa que aceitou. Depois, uma novidade por vez.

Cada etapa a partir da 2 exige o Porteiro aplicando e novo OK do dono. O passo a passo de ligar, desligar e vigiar está em [Deploy e operação](../06-deploy-e-operacao.md#rotinas-agendadas-adr-0024).

## Consequências

- Ter o agendamento ativo deixa de ser perigoso por si só: sem as três chaves, nada sai.
- O atraso é visível: até 35 minutos no uso normal.
- Mensagem interrompida depois de sair do Max e antes da resposta do provedor fica como falha, mesmo que tenha chegado. É o preço de nunca repetir.
- Depois de uma parada de mais de 7 dias, entram como perdidas só as ocorrências dos últimos 7.
- A faixa das 7h às 19h usa o fuso cadastrado na Organização; sem ele, vale o de Brasília.
- Trocar o Número da Máxima não bloqueia as rotinas do privado: quem recebe continua a mesma pessoa.
- Muitas rotinas no mesmo horário formam fila: rodam uma por vez, e o que não couber em 45 minutos se perde com registro.

## Dados, acesso e retenção

- Auditoria, log e resposta do tick levam contagens e identificadores internos. Sem texto, nome ou telefone.
- Liberar, ver prévia, simular e executar exigem Nível 4 (ADR-0023). O tick usa segredo próprio, diferente do token do Admin.
- `execucoes_rotina` não guarda conteúdo, segue o isolamento por Organização (RLS) e sai junto com a rotina apagada. A auditoria segue a ADR-0022.

## Voltar atrás

- A migration `0013` só acrescenta colunas e uma tabela: a versão anterior do Max funciona com ela no banco.
- Voltar o código para antes deste ADR tira o endpoint do ar, e nada dispara sozinho.

## Checklist de seções

- [x] Contexto e problema: seção Contexto.
- [x] Decisão: §1 a §8.
- [x] Alternativas consideradas: seção de mesmo nome.
- [x] Consequências e riscos: seção Consequências.
- [x] Dados/PII: seção "Dados, acesso e retenção"; auditoria e log só com contagens e ids internos.
- [x] Acesso e permissões: Nível 4 para liberar, ver prévia, simular e executar; segredo próprio no tick.
- [x] Retenção e expurgo: `execucoes_rotina` não guarda conteúdo e sai junto com a rotina apagada.
- [x] Rollback/reversão: seção "Voltar atrás".
- [x] Dependências e impacto: ADRs citados no topo; o envio automático depende do Porteiro de Envio.
- [x] Plano de migração/adoção: seção Adoção; a migration `0013` entra antes do código.
