# Equipes por tipo de Organização e Modelo Fazenda: a Máxima mantém a equipe das fazendas, cada fazenda ajusta por campo, e os Pedidos de Agente chegam pelo Max

Até aqui, toda Organização recebia os 59 agentes canônicos e os 44 POPs; só o roteamento do Max filtrava por frente. O Studio, o Mapa, o Playground, as rotinas, a delegação dos Diretores e os seletores de agente enxergavam a equipe inteira, então a fazenda "tinha" os agentes internos da Máxima. Isso supera a decisão 5 de `docs/05` ("os agentes são gerais") e o "acessando todos os agentes especialistas" de `docs/01` §4.1. Decidimos:

1. **Duas Equipes de Agentes, pelo tipo da Organização.**
   - **Máxima** (`interna`): Max, Auditor, Arquiteto e as Diretorias de Operações e Expansão, 38 agentes.
   - **Fazenda** (`cliente`): Max, Auditor, as áreas da fazenda e a Ponte B2B, 23 agentes.
   - A Ponte B2B sai da Máxima. O Arquiteto só existe na Máxima: a fazenda não cria agentes.
   - O filtro vale para tudo, não só para o roteamento: Studio, Mapa, Playground, Concessões, rotinas, delegação dos Diretores e POPs listados.
2. **Modelo Fazenda único, que pertence à Organização interna.**
   - Os registros do Modelo ficam na Máxima com `escopo = 'modelo_fazenda'` (coluna nova em `agentes_dinamicos` e `skills_dinamicas`). A auditoria do Modelo cai na Máxima.
   - Não criamos Organização falsa.
   - Com mais de uma Organização interna (só em bancos de teste), vale a mais antiga.
   - O catálogo é um empilhamento de camadas:
     - Máxima = Git (equipe interna) ⊕ registros da Máxima;
     - Fazenda X = Git (equipe da fazenda) ⊕ Modelo ⊕ registros de X.
3. **Herança por campo.**
   - Um Ajuste grava só o que mudou. Um valor igual ao da camada de cima é descartado.
   - O treinamento é herdado por seção (instruções, tom, anti-transbordamento, exemplos, parâmetros).
   - O POP é herdado inteiro.
   - O status é herdável (`NULL` = herda).
   - "Voltar ao Modelo/Padrão" remove o campo, a seção ou o status do Ajuste.
   - Ocultar um agente herdado grava uma marca só naquela camada; ele pode ser restaurado ali.
4. **Mudança no Modelo vale na hora, com prévia de impacto.**
   - A prévia lista as fazendas que recebem a mudança e as que têm Ajuste próprio nas partes alteradas.
   - Opção "aplicar também nas fazendas com ajuste próprio": apaga o Ajuste daquelas partes nelas e audita (`modelo_fazenda.aplicado_em_todas`).
   - Só o Nível 4 da Máxima edita o Modelo.
5. **Agente Exclusivo e "Promover para o Modelo".**
   - A fazenda pode ter agentes só dela.
   - O Nível 4 da Máxima promove um Agente Exclusivo para o Modelo. Vão juntos a definição, o treinamento e os POPs exclusivos; um Diretor leva também os especialistas exclusivos dele.
   - A promoção é auditada (`modelo_fazenda.agente_promovido`).
6. **Pedido de Agente pelo Max da fazenda, sem LLM.**
   - Na fazenda, um pedido de agente novo (o mesmo gatilho que na Máxima chama o Arquiteto, mais formas coloquiais como "preciso de um agente novo") vira um Pedido de Agente com protocolo. A resposta ao produtor é determinística.
   - Fila "Pedidos das fazendas" no Admin: Novo → Em análise → Atendido (com o agente que atende) | Recusado (motivo obrigatório).
   - Ao concluir, o Max avisa quem pediu pelo WhatsApp. Sem sessão ou sem telefone, o aviso fica pendente e o Admin mostra "avise manualmente".
   - O Playground não grava pedidos.
   - A tabela é `solicitacoes_agente`, porque "pedidos" é termo reservado a dado de negócio (ADR-0008).
7. **O Admin é da equipe Máxima, e toda escrita tem o operador real como ator.**
   - O login do Admin é resolvido para o usuário da Máxima, com o Nível real dele.
   - Login de fazenda recebe 403 e vê "acesso restrito à equipe Máxima".
   - Em produção, escrita sem login é recusada. O ator automático só existe em desenvolvimento e testes.
   - O seletor mostra a Máxima e as fazendas da Carteira do operador; o Nível 4 vê todas.
8. **Carteira: quem atende define o grafo.**
   - O consultor da Máxima continua com as áreas da Máxima e, para uma fazenda da Carteira, recebe a equipe dela.
   - Agente de fazenda roda no grafo da fazenda-alvo: Modelo, Ajustes, Ficha e metas dela.
   - A Consultoria da Máxima roda no grafo da Máxima (definição, treinamento e POPs da Máxima) com os dados da fazenda (Concessões, Ficha, memória, Tela Vermelha).
9. **Na fazenda, o Max é "Max, da Máxima"** e só oferece as áreas da fazenda.

## Considered Options

- **Só filtrar o roteamento (como estava):** o Studio, o Playground direto, as rotinas e os Diretores continuavam passando por fora do filtro. A fazenda via e editava agentes internos da Máxima.
- **Modelo como uma Organização "modelo":** distorceria a Organização, que é a raiz de isolamento, custos e RLS. Ela apareceria em seletores, Carteiras e relatórios. O Modelo é um ativo de produto da Máxima, por isso mora nela.
- **Copiar o Modelo para cada fazenda na criação:** cada cópia diverge, e corrigir um POP exigiria sincronizar fazenda por fazenda. Com camadas, a mudança vale na hora para todas.
- **Ajuste com cópia completa (como estava) ou herança do agente inteiro:** quem mudava um campo congelava todos os outros e deixava de receber as melhorias do Modelo. Por campo, a fazenda só "segura" o que ela de fato decidiu diferente.
- **Pedidos de Agente como eventos no audit log (como os Planos de Ação, ADR-0011):** a fila é transversal às fazendas, filtrada por status e atualizada pela equipe. Uma tabela com RLS por Organização é mais simples e mais barata de ler.
- **Arquiteto na fazenda, com aprovação da Máxima:** daria ao produtor uma ferramenta de criação que ele não opera, e deixaria a Máxima sem governança antes da aprovação existir. O caminho é o pedido; a aprovação da fazenda pelo WhatsApp fica para uma entrega seguinte.

## Consequences

- **Migração em produção (`0008_equipes_modelo_fazenda`).** Os Ajustes gravados antes eram cópias completas. O script `normalizar-overrides` (prévia por padrão, `--aplicar` para gravar) reduz cada Ajuste ao que difere da camada de cima e audita `agente.ajuste_normalizado`. Em produção, só o `orquestrador` da Máxima tinha Ajuste; ficou só com as instruções do sistema escritas pela equipe, que continuam valendo no lugar do roteiro padrão.
- **Cache.** A impressão digital do catálogo de uma fazenda inclui a do Modelo. Qualquer escrita no Modelo invalida o cache de todas as fazendas.
- **Registros da equipe errada são ignorados.** Registros anteriores à separação, para um agente da outra equipe, não entram no catálogo.
- **Rotinas.** Rotina de agente fora da equipe da Organização (ou oculto nela) falha com motivo claro, em vez de cair no agente canônico.
- **Concessões.** Concessão por agente só vale para agentes que atendem a Organização. Na fazenda, isso inclui a Consultoria da Máxima.
- **Escopo desta entrega.** Fica de fora a aprovação da fazenda pelo WhatsApp (Telas Vermelhas do produtor), registrada em issue. Também ficam de fora mais de um Modelo por perfil de fazenda e rotinas padrão no Modelo.
