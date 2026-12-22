# Metodologia Máxima embutida: agentes espelhando o organograma, instruções em camadas, Ficha da Organização e Plano de Ação com Cobrança Ativa

Os prompts, POPs e exemplos anteriores não vieram do time da Máxima e foram descartados. Reconstruímos os agentes a partir da metodologia: **PDCA "na veia"** (previsto × ocorrido contra a meta da própria Organização), foco na última linha (lucro do dono), número sempre vindo de ferramenta, **Plano de Ação** com quem / o quê / quando / prioridade e uma IA **ativa**, que envia e cobra as ações. Para isso decidimos:

1. **A hierarquia espelha o organograma real.** São 3 agentes estruturais, **12 Diretores de área** e **44 especialistas**, num total de **59 agentes canônicos**. Isso substitui as contagens do ADR-0010 (7 / 22 / 32), mas mantém a estrutura em 3 níveis, os POPs como Skills e o Arquiteto. Cada especialista tem exatamente um POP (`sops/<frente>/<área>/<pop>/SKILL.md`), e o POP diz COMO resolver o problema.
2. **As instruções são montadas em camadas, sempre na mesma ordem:**
   - **Núcleo Máxima** — igual para todos e marcado para cache de prompt;
   - **Identidade** — posição no organograma, missão, o que resolve, o que NÃO faz e os Indicadores Sagrados;
   - **Treinamento da Organização** — Agent Studio: voz da frente, balde e exemplos;
   - **Quem está falando** — papel, Nível de Permissão, cargo no organograma, perfil e formato preferido;
   - **Contexto da Organização** — a Ficha.

   Em resumo: o prompt define quem o agente é; o POP define como ele resolve.
3. **Meta é da Organização, nunca universal.** Metas e tolerâncias, o organograma da fazenda/empresa, o estilo de comunicação e as fontes do ocorrido ficam na **Ficha da Organização**. Ela é guardada nas chaves reservadas de `parametrosMetodologia` (agora com até 64 KB) e editada pelo Admin ou pela IA.
   - A IA só grava depois de uma confirmação explícita de alguém de **Nível ≥ 2**, e nunca a partir de uma rotina agendada.
   - Cada gravação é auditada (`ficha.<tipo>`).
   - Itens inválidos já existentes são preservados para o Admin corrigir.
   - Sem meta cadastrada, o agente calcula, não julga, pergunta a meta e oferece gravá-la.
4. **O Plano de Ação é persistido como eventos append-only no audit log** (`plano_acao.evento`). Cada evento carrega o delta e o **retrato versionado** do plano; na leitura vale o retrato de maior versão de cada plano. O que a ação ganha além do plano fica nas tabelas da migration `0016_acoes`.
5. **A Cobrança Ativa é uma rotina determinística, sem LLM**, disparada por agendamento com `payload.rotina = "cobranca_plano_acao"`.
   - **Destino:** só usuário ativo cadastrado, pelo Porteiro de Envio (ADR-0020). Telefone anotado na ação ou no organograma nunca recebe.
   - **Quando:** no dia do prazo e a cada dia de atraso, uma vez por dia por ação e pessoa, no fuso da Organização. Cada pessoa recebe uma mensagem só, com até 5 ações e "mais N".
   - **Escalada:** a partir da 3ª cobrança sem conclusão, a ação vai também ao superior (`reportaA` no organograma da Ficha). Só conta a mensagem que o canal aceitou.
   - **Novo ciclo:** prazo novo, responsável novo ou reabertura recomeçam a contagem; o histórico fica.
   - **Sem quem receber:** se o dono não tem cadastro, parou ou pausou, a cobrança vai ao superior e abre exceção no Admin. Sem superior que possa receber, fica só a exceção. Quem não conversa com a IA é cobrado pelo superior, sem exceção.
   - **O que houve:** cada cobrança mostra se foi aceita, entregue, lida, respondida, falhou ou ficou incerta. "Lida" só com recibo do provedor; sem ele, "sem confirmação".
   - **Resposta:** é ligada à ação pelo código, pela mensagem citada, pela pergunta em aberto ou por ser a única cobrada. Na dúvida, o Max pergunta.
6. **A pessoa cuida das próprias ações por mensagem, sem modelo.** Cada ação tem um código fixo na Organização, como `A17`.
   - `pendências` ou `minhas ações` lista só o que espera aquela pessoa: liberações, confirmações e ações.
   - `feito A17`, `prazo A17 25/12` e `passar A17 Maria` concluem, pedem prazo e passam adiante, no privado.
   - Quem tem Nível 2 muda prazo e responsável na hora. Os outros geram um pedido (`P9`) ao gestor, o primeiro acima no organograma com Nível 2, que responde `aceita P9` ou `recusa P9`. Até lá nada muda. Sem gestor, a equipe Máxima responde.
   - Pedido de prazo ou prova em análise suspende a escalada por no máximo 1 dia útil. Pedir de novo não estica.
   - **A posse é do usuário cadastrado, nunca do nome.** Havendo homônimo, a ação fica sem dono até alguém com alçada confirmar de quem é; ninguém a recebe nem altera.
7. **Concluir exige prova ligada à mensagem original:** foto, documento, áudio, número ou texto, com a data. As ferramentas do agente não concluem ação.
   - É duvidosa, por regra fixa, a prova de tipo diferente do combinado, de tipo combinado que a regra não reconhece, já usada em outra ação ou anterior à criação do plano. O modelo pode levantar outra dúvida, nunca reprovar.
   - Sem dúvida, a ação é concluída. Com dúvida, o gestor confere e a ação segue aberta.
   - O arquivo, de até 15 MB, fica em local privado que só o servidor alcança. A localização embutida na foto é retirada antes; se não der, a foto não é guardada. Vídeo não é aceito.
8. **"Avisa o Fulano":** o agente só propõe. O Max mostra texto e destinatário, e envia depois da confirmação, pelo Porteiro, só a usuário cadastrado da mesma Organização e com o nome de quem pediu.

## Considered Options

- **Benchmarks fixos nos POPs** (ex.: "GMD bom acima de X", "desvio aceitável de 15 kg"): é simples, mas as metas variam por fazenda, sistema e época. Cobrar contra um padrão alheio é injusto e foi exatamente o que o time rejeitou.
- **Metas e organograma na Working Memory do Mastra:** a memória é por pessoa/conversa, não é compartilhada entre os agentes e as pessoas da mesma Organização, não é editável nem auditável no Admin e tende a cristalizar valores antigos. A Ficha é configuração da metodologia, não dado de negócio, então não contradiz o ADR-0008.
- **Tabela nova para planos de ação:** o audit log já é append-only, isolado por Organização e auditável, e o histórico de cada plano vem de graça. Têm tabela própria só os registros que precisam de unicidade ou busca: código e dono da ação, provas, pedidos ao gestor, cobranças e perguntas em aberto.
- **O modelo aprovar ou reprovar a prova:** erraria contra quem fez o serviço; a dúvida vai a uma pessoa.
- **Cobrança redigida por um agente LLM agendado:** custaria tokens a cada execução, não seria determinística e correria o risco de "lembrar" status errado. Cobrança é regra simples: data, responsável, superior e contagem.

## Consequences

- A leitura de planos traz o retrato mais recente de cada plano, sem janela de eventos: um plano aberto antigo continua aparecendo e podendo ser alterado.
- As escritas nos planos travam a Organização no banco e releem o estado antes de gravar, então duas instâncias juntas não perdem mudança. A Ficha continua serializada **dentro do processo**: entre instâncias, vale a última gravação.
- Cobrar exige número de WhatsApp conectado e responsáveis com cadastro ativo e ligados ao organograma da Ficha. Sem isso, a rotina informa "sem sessão" ou abre exceção, em vez de falhar em silêncio.
- Uma cobrança com envio incerto não se repete no mesmo dia nem conta para a escalada.
- Todo especialista recebe as ferramentas da metodologia, além de `avaliarDesvioMeta`:
  - `consultar_ficha_organizacao`;
  - `registrar_na_ficha`;
  - `registrar_plano_acao`;
  - `consultar_planos_acao`;
  - `atualizar_acao_plano`.
- O GMD passou a ser classificado em relação à meta (acima / na / abaixo / sem meta), e não mais em faixas fixas.
- As Ferramentas Determinísticas deixaram de embutir padrões que funcionavam como benchmark universal:
  - meta ou coeficiente do lote é obrigatório: meta de consumo (% do PV), margem de segurança do estoque e rendimento de carcaça;
  - tolerância não informada vale zero, porque a Ficha não combinou folga; o erro cai para o lado de sinalizar, nunca de aceitar calado;
  - na balança, só se aplica a tolerância informada (kg e/ou %);
  - toda classificação usa o desvio arredondado que aparece para o usuário, sem ruído de ponto flutuante.

## Checklist de seções

- [x] Contexto e problema: no início deste ADR.
- [x] Decisão: itens 1 a 8.
- [x] Alternativas consideradas: acima, em "Considered Options".
- [x] Consequências e riscos: acima, em "Consequences"; a Ficha ainda pode perder uma gravação concorrente entre instâncias.
- [x] Dados/PII: item 7; a prova pode ter imagem ou voz de pessoas, sem localização e em local privado. O plano não guarda telefone.
- [x] Acesso e permissões: itens 3, 6 e 7; tabelas da `0016_acoes` com RLS forçada.
- [x] Retenção e expurgo: cada prova registra até quando deve ser guardada, 12 meses; nada é apagado sozinho, e excluir segue o ADR-0022.
- [x] Rollback/reversão: bloquear a rotina de cobrança e voltar o código; os planos seguem legíveis pela versão anterior.
- [x] Dependências e impacto: ADR-0020 e ADR-0024, `store.acoes` em `packages/governance-db` e o bucket privado das provas.
- [x] Plano de migração/adoção: a `0016_acoes` só acrescenta; ações existentes recebem código na primeira leitura. Passos em `docs/06-deploy-e-operacao.md`.
