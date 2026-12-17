# ChannelAdapter próprio com WAHA Plus (GOWS) como driver principal de WhatsApp

Abstraímos toda comunicação de WhatsApp atrás de um `ChannelAdapter` próprio e adotamos **WAHA Plus** rodando a engine **`GOWS` (`whatsmeow` em Go)** como driver principal não oficial, operando com sessões isoladas por perfil de risco (separando operação interna da Máxima de fazendas e fluxos comerciais) e fila de cadência (*pacing*) anti-ban. Precisamos operar grupos operacionais sem o teto rígido de 8 participantes e sem as travas de conta OBA/convite da Meta Cloud API, mantendo ao mesmo tempo robustez multi-sessão e capacidade de trocar de engine ou migrar para API oficial sem alterar nenhum agente ou POP.

## Considered Options

- **Meta WhatsApp Cloud API (oficial):** maior conformidade contra banimento, mas impõe limite rígido de 8 participantes na Groups API, exige conta OBA e entrada apenas por link de convite, além de restringir interações em grupos.
- **Evolution API (Baileys):** open-source maduro e muito adotado no Brasil, porém acoplado exclusivamente à engine Baileys (vulnerável a quebras de protocolo do WhatsApp até patch) e com cláusula de atribuição visual obrigatória na licença.
- **wacli:** CLI local em Go + SQLite voltado a automação pessoal/terminal, inadequado para servidor HTTP multi-tenant com dezenas de sessões simultâneas e webhooks.

## Consequences

- A engine `GOWS` do WAHA exige licença comercial WAHA Plus (custo mensal baixo) para multi-sessão e pipeline completo de mídia; em contrapartida, permite alternar entre `GOWS`, `NOWEB` (Baileys) e `WEBJS` se o WhatsApp alterar o protocolo.
- O `ChannelAdapter` deve impor pacing humanizado, filas por sessão e alertas imediatos de desconexão de QR/sessão; nenhuma regra de negócio pode depender de payloads específicos do WAHA.
- Drivers para Evolution API ou Meta Cloud API podem ser plugados no futuro por Organização sem refatoração do Harness.
