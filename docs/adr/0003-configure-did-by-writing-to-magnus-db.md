# Configurar DID escrevendo direto no MySQL do Magnus

O `/configurar` vincula um DID livre a uma empresa e cria o destino (conta SIP ou IP). Segue o [ADR 0002](0002-inactivate-did-by-writing-to-magnus-db.md): SQL direto, mesmo usuário `portab`, grants por coluna, mesmas travas de servidor, cargo e canal.

## Considered Options

- **Criar a empresa pelo bot:** descartada por decisão do dono do projeto. `pkg_user` guarda saldo, senha e plano; o bot só lista as existentes.
- **Exigir o DID já cadastrado:** foi a primeira versão, trocada por pedido do dono do projeto. Agora o DID é upsert: se o número não existe, o bot o cria (livre e ativo, só as colunas `did`, `activated` e `reserved`) dentro da mesma transação; se existe e está livre, usa. DID que já tem dono ou está reservado continua recusado, com a orientação de usar o `/inativar`.
- **Gravar linha em `pkg_did_history`:** descartada. A tabela é o histórico de liberações; a auditoria fica no log JSON (`did_configurado`, sem a senha).

## Consequences

- Grants novos: `INSERT` por coluna em `pkg_sip`, `pkg_did_destination`, `pkg_did_use` e `pkg_did` (`did`, `activated`, `reserved`), e `SELECT` em `pkg_trunk_group` (README).
- O DID novo nasce só com essas três colunas; o resto vem do default da tabela. Se `pkg_did` tiver coluna obrigatória sem default, o `INSERT` falha e a transação desfaz tudo (o erro vai para o log). Conferir em produção antes do uso.
- O autocomplete do `did` lista só DIDs livres no formato `55` + DDD + número, ou 0800 como `55800` + 7 dígitos (`DID_PATTERN`). DIDs de outro formato (ex: 0800 guardado com o 0, `550800...`) não aparecem na lista e não passam na validação do comando.
- A conta SIP nasce com o padrão fixo da equipe (`SIP_DEFAULTS`: codecs, NAT, qualify, contexto, DTMF, tipo, grupo de tronco `SAIDA-PADRAO`), igual às abas Geral, NAT e Adicional da tela do Magnus; o resto vem do default da tabela. O bot confere as colunas em `information_schema` antes de gravar e recusa se faltar alguma. Os nomes das colunas vieram da tela, não de um `SHOW CREATE TABLE`: conferir em produção antes do uso. Mudar o padrão exige mudar o código e o `GRANT`.
- O bot não cobra a mensalidade do DID nem mexe no saldo: `month_payed` nasce 0.
- Destino de conta SIP grava `voip_call = 10` (Contexto) com `exten => _X.,1,Dial(SIP/<conta>/${EXTEN})`, o formato que a equipe já usa na tela do Magnus. O `/numero` só reconhece destino tipo Conta SIP (`voip_call = 1`) e não mostra essas contas. O `/inativar` reconhece também o `Dial(SIP/<conta>/...)` do Contexto, mas **pergunta** antes de apagar a conta (botões *apagar* e *manter*), porque apagar é irreversível e a conta pode ter existido antes do bot. Conta citada por outro destino Contexto, ou de outro dono, nunca é apagada.
- Destino por IP grava `voip_call = 11` e o IPv4 em `destination`, como o `describeDestination` lê. Formato com porta não é aceito.
- O Asterisk deste Magnus não usa realtime (`sippeers` comentado em `extconfig.conf`): o Magnus gera `sip_magnus_user.conf` e `pjsip_magnus_user.conf` com `AsteriskAccess::generateSipPeers()` e o dialplan dos DIDs Contexto (`[did-<número>]` em `extensions_magnus_did.conf`) com `writeDidContext()`, só ao salvar pela tela. Gravar direto no banco deixa conta nova sem registrar e o DID roteando pelo destino antigo. Com `MAGNUS_APPLY_SCRIPT` o bot roda `deploy/regenerate-asterisk.sh sip|did` (as mesmas funções, via `cron.php`) depois de gravar: `/configurar` (`sip` se criou conta, `did` se o destino é Contexto) e `/inativar` (`sip` só se apagou conta). `/ativar` só liga o flag e não entra no arquivo. O `/inativar` não regenera o dialplan porque o próprio Magnus não o faz ao liberar um DID (só `DiddestinationController::afterSave` chama `writeDidContext`) e, sem destino no banco, o contexto antigo fica inalcançável. As duas funções já recarregam o Asterisk, então o bot não roda `sip reload` por conta própria. Serializado; falha não desfaz o que foi gravado e aparece no card e no log. Sem a variável, nada é regenerado.
- Conta SIP de outra empresa com o mesmo nome é recusada e nada é gravado (transação).
- O teste de integração (`provision.integration.test.ts`) usa o mesmo banco `portab_test` do outro.
