# Configurar DID escrevendo direto no MySQL do Magnus

O `/configurar` vincula um DID livre a uma empresa e cria o destino (conta SIP ou IP). Segue o [ADR 0002](0002-inactivate-did-by-writing-to-magnus-db.md): SQL direto, mesmo usuário `portab`, grants por coluna, mesmas travas de servidor, cargo e canal.

## Considered Options

- **Criar a empresa pelo bot:** descartada por decisão do dono do projeto. `pkg_user` guarda saldo, senha e plano; o bot só lista as existentes.
- **Criar o DID quando não existe:** descartada. O DID precisa estar cadastrado e livre (sem dono, não reservado); senão o bot recusa e manda usar o `/inativar`.
- **Gravar linha em `pkg_did_history`:** descartada. A tabela é o histórico de liberações; a auditoria fica no log JSON (`did_configurado`, sem a senha).

## Consequences

- Grants novos: `INSERT` por coluna em `pkg_sip`, `pkg_did_destination` e `pkg_did_use` (README).
- A conta SIP nasce com só as colunas que a tela do Magnus preenche à mão; o resto vem do default da tabela. Pode divergir de uma conta criada pela tela: conferir em produção antes do uso.
- O bot não cobra a mensalidade do DID nem mexe no saldo: `month_payed` nasce 0.
- Destino por IP grava `voip_call = 11` e o IPv4 em `destination`, como o `describeDestination` lê. Formato com porta não é aceito.
- O Asterisk não é recarregado pelo bot: assume-se que o Magnus enxerga a conta SIP nova direto do banco. Se não enxergar, a conta existe mas não registra até o Magnus regenerar a configuração.
- Conta SIP de outra empresa com o mesmo nome é recusada e nada é gravado (transação).
- O teste de integração (`provision.integration.test.ts`) usa o mesmo banco `portab_test` do outro.
