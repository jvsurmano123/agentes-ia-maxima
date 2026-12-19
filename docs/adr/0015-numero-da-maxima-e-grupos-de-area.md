# Número único da Máxima e Grupos de Área: um só número em todos os grupos, e o Max fala só do tema do grupo

Os ADRs 0005 e 0013 previam números isolados por perfil de risco (`internal`, `farm`, `commercial`). Os envios automáticos procuravam a sessão da própria Organização, então uma fazenda sem número não recebia Cobrança nem aviso de Pedido. Um grupo de WhatsApp só apontava a Organização: o Max respondia qualquer tema em qualquer grupo.

A operação real é outra. A Máxima quer um só contato "Max" presente em todos os grupos, dela e dos clientes, e cada grupo cuida de um tema: Financeiro da Máxima, RH da Máxima, Pecuária do cliente X. Decidimos:

1. **Número da Máxima.**
   - Uma única sessão, da Organização interna, atende todas as Organizações. O perfil é "Max · Máxima", com a logo.
   - Cobrança, Rotinas e avisos de Pedido saem por ele.
   - Isso supera o isolamento por perfil de risco dos ADRs 0005/0013. O driver continua multi-sessão, mas o padrão passa a ser uma sessão.
2. **Grupo de Área.**
   - Um grupo é configurado no Admin com a Organização, a Unidade (opcional) e as Áreas que atende, ou "Todas".
   - Área = Diretor da Equipe de Agentes da Organização. Uma Área nova no Modelo Fazenda aparece para os grupos de todas as fazendas.
   - Grupo em que o número está, mas que ninguém configurou, fica em silêncio.
3. **O grupo é resolvido antes da pessoa.**
   - A Organização do grupo define a equipe que responde.
   - Quem não está cadastrado é atendido no Nível definido no grupo (0 a 2) e nunca executa ação nem aprovação.
   - O privado é só para cadastrados.
4. **O Max só fala quando chamado.**
   - Gatilhos: menção, resposta a uma mensagem dele ou frase que começa com "Max".
   - As demais mensagens são guardadas como contexto, sem chamar a IA.
   - Áudio só é transcrito quando o Max é chamado.
5. **Tema.**
   - O roteamento usa só os especialistas das Áreas do grupo.
   - Fora do tema, o Max indica o grupo certo.
   - Dado pessoal (salário, saúde, avaliação…) ele responde no privado, se a pessoa for cadastrada e tiver o Nível exigido.
6. **Avisos automáticos** vão para o Grupo de Área do assunto, marcando o responsável. Sem grupo, ou com a pessoa fora dele, vão no privado.
7. **Grupos criados pelo Admin.**
   - O "kit sugerido" tem um grupo Geral e um por Área. Os grupos são criados pelo próprio número, em segundo plano e com intervalo entre eles.
   - Podem criar o Nível 4 da Máxima e o CLC, para as Organizações da Carteira dele.

## Considered Options

- **Um número por Organização ou por perfil de risco** (ADRs 0005/0013).
  - Isola o risco de banimento.
  - Em troca, multiplica pareamentos e custos, e confunde quem está em grupos de várias Organizações.
  - Preferimos um contato único.
- **Um grupo por Organização, com o Max respondendo tudo.** Mistura temas (RH no grupo de pecuária) e expõe dado pessoal a quem não deveria ver.
- **Responder toda mensagem do grupo.** Gera ruído e custo. O Max responde só quando chamado.

## Consequences

- O risco de banimento fica concentrado em um número. Para reduzi-lo:
  - o envio segue um ritmo de 20 mensagens por minuto, com espaçamento por conversa;
  - os grupos são criados com intervalo;
  - o Admin mostra um alerta global quando o número desconecta, porque todos os grupos param.
- Um número reserva automático fica fora do escopo.
- O LID do número é guardado para reconhecer menções em grupos com endereçamento `@lid`.
- As mensagens de grupo ficam guardadas para servir de contexto. A retenção ainda não foi definida.
- A configuração `WAHA_SESSIONS` por perfil de risco vira legado. O padrão é a sessão única `maxima`.
