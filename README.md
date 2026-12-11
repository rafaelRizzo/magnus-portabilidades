<div align="center">

# magnus-portabilidades

**Saiba na hora se um número em portabilidade já chegou na sua plataforma.**
Um bot de Discord que escuta o SIP do MagnusBilling e responde de onde veio a ligação, de quem é o número e para onde ele vai.

![Bun](https://img.shields.io/badge/Bun-1.4-000000?logo=bun&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white)
![Discord.js](https://img.shields.io/badge/discord.js-14-5865F2?logo=discord&logoColor=white)
![Asterisk](https://img.shields.io/badge/Asterisk-13%20(chan__sip)-F68F20)
![License](https://img.shields.io/badge/license-MIT-green)

</div>

---

## O problema

Durante uma portabilidade, alguém precisa ficar conferindo se o número já está conosco. Um número que ainda não foi cadastrado como DID **nunca chega ao dialplan** do Asterisk: o `chan_sip` responde `401` e descarta o pedido, sem CDR e sem log com o número.

## A solução

Você liga de um celular para o número e digita `/numero` no Discord. O bot lê os INVITEs SIP direto da porta 5060 e responde:

```
Número 551133334444 está conosco
Ligação: 11999990001 → 1133334444
Tronco: TRUNK-EXEMPLO (192.0.2.50)
Cliente: 10001 (EMPRESA EXEMPLO)
Dist: DIST-EXEMPLO
Status: Ativo
Destino: Conta SIP 551133334444CONTA

Usuário: 551133334444CONTA
Senha: oculta, use o botão
[Copiar dados]

Call-ID 4f1c...@UAC · 08:36:36 (há 2 minutos)
```

A barra lateral da resposta muda de cor conforme o estado do DID no Magnus:

| Cor | Significa |
|---|---|
| Verde | DID ativo e com destino |
| Laranja | DID sem destino, ainda não cadastrado no Magnus, ou conta SIP de destino **sem callerid** (o login mostra "Sem callerid na conta SIP") |
| Vermelho | DID desativado |

## Como funciona

```mermaid
flowchart LR
    A[Celular] -->|INVITE| B[Operadora]
    B -->|UDP 5060| C[Servidor Magnus]
    C -.->|tcpdump| D[Coletor]
    E[sip show peers + hosts dos trunks] -->|IPs das operadoras| D
    D -->|janela de 30 min| F[Buffer em memória]
    G[Discord /numero] --> F
    F --> H[Resposta no Discord]
    I[(MySQL do Magnus)] -->|cliente e destino| H
```

1. O **coletor** roda `tcpdump` só para INVITEs UDP que chegam ao servidor e extrai número chamado, quem ligou, IP de origem e `Call-ID`. Lê os headers na forma longa (`From`, `Call-ID`) e na compacta (`f`, `i`), que algumas operadoras usam.
2. Só contam INVITEs vindos de **IP de operadora**. A lista vem do `asterisk -rx "sip show peers"` e é relida a cada 60 segundos, então um trunk novo ou com IP novo entra sozinho. Trunk cadastrado por **domínio** (ex: `voz.exemplo.com.br`) tem o host lido de `pkg_trunk.host` no Magnus e resolvido por DNS, pois o INVITE pode vir de um IP que o `sip show peers` não mostra.
3. O número é comparado por **55 + DDD + últimos 8 dígitos**. Qualquer formato de entrada vale (com ou sem `55`, `+`, `0` inicial e 9º dígito) e a forma comparada sempre sai com `55`.
4. Os INVITEs ficam num **buffer em memória** por 30 minutos. Sem banco e sem Redis.
5. `/numero` olha o buffer. Se não achar nada, **espera até 2 minutos** por uma ligação nova e edita a mesma mensagem.
6. Com `MAGNUS_DB_URL`, a resposta ganha **cliente**, **dist** (`pkg_user.dist`), **status** do cliente (`pkg_user.active`) e **destino** lidos do MySQL do Magnus (a consulta só lê; só o `/inativar` e o `/ativar` escrevem, veja abaixo).

### Login da conta SIP

Quando o destino é uma Conta SIP (`voip_call` 1), a resposta mostra o usuário (`pkg_sip.defaultuser`) e o botão *Copiar dados*. **A senha nunca aparece no canal**: ao clicar, o bot responde só para quem clicou (mensagem efêmera) com um bloco pronto para copiar:

```
Dados da linha: 551133334444
Usuário: 551133334444CONTA
Senha: senha-exemplo
Host: sip.exemplo.com.br
```

O `Host` vem de `SIP_HOST` (ou do `SERVER_IP`, se vazio). O botão relê o Magnus na hora e passa pelas mesmas travas de servidor, cargo e canal do `/numero`. Mostra até 3 contas SIP por número. A resposta usa Components V2.

### Tipos de destino

| `voip_call` | Aparece como |
|---|---|
| 0 | `Telefone 01133334444` |
| 1 | `Conta SIP <nome em pkg_sip>` |
| 2 | `URA #16` |
| 7 | `Fila #31` |
| 10 | `Contexto: SIP/111` (alvos do `Dial`), ou a aplicação do dialplan |
| 11 | `IP pbx.exemplo.com` |
| outro | `tipo N` |

### Inativar um DID

`/inativar 551133334444 linha cancelada a pedido do cliente` libera e inativa **um** DID, depois de um botão de confirmação (expira em 60 s e só quem pediu consegue clicar). Usa as mesmas travas de servidor, cargo e canal do `/numero` (`DISCORD_GUILD_ID`, `ALLOWED_ROLE_ID`, `ALLOWED_CHANNEL_ID`), sem cargo de admin separado.

Numa única transação (qualquer erro desfaz tudo), o bot:

1. grava em `pkg_did_history` quem inativou, o motivo e o dono anterior, e fecha o uso aberto em `pkg_did_use`, como a tela *Liberar DID* do Magnus;
2. apaga os destinos do DID (`pkg_did_destination`);
3. deixa o DID sem dono, **não reservado** e **inativo**;
4. se o DID tem uma conta SIP vinculada ao número (destino Conta SIP ou Contexto com `Dial(SIP/conta/...)`, da empresa dona, com o nome igual ao número), a confirmação traz **dois botões**: *Inativar e apagar conta SIP* ou *Inativar e manter conta SIP*. A conta só é apagada na primeira opção, e nunca se outro destino ainda a usa. Apagar não tem volta: a senha se perde.

Travas:

- O **motivo é obrigatório** (de 3 a 200 caracteres): quem pediu e por quê, no mesmo texto livre que a equipe já escrevia na mão.
- Só dígitos, de 10 a 14. `%`, `_`, `*`, `+`, espaço e hífen são recusados, nada é limpo.
- **Um DID por vez.** Se mais de um casar com o número (a chave perde o 9º dígito), nada muda e o bot lista os candidatos: digite o número exatamente como está no Magnus.
- Age pelo `id` do DID, conferido de novo sob `FOR UPDATE` antes de escrever. Se o dono ou o número mudou entre o pedido e o clique, recusa.
- O `/inativar` nunca ativa nem reserva. Para ativar de novo existe o `/ativar` (abaixo).
- Não toca em saldo, tarifa, cliente nem na descrição do DID.
- DID já inativo, livre, não reservado e sem destinos responde "já inativo" e não escreve nada.

Auditoria: uma linha no `pkg_did_history` com "Inativado via Discord por <usuário> (<id>). Motivo: ..." (aparece na tela do Magnus), a mensagem no canal com o motivo e o estado anterior, e um log JSON `did_inativado` no `journalctl`. Num DID que já estava sem dono não há linha de histórico, então o motivo fica só no canal e no log.

### Ativar um DID

`/ativar 551133334444 reativado a pedido do cliente` liga o flag `activated` de **um** DID inativo, com o mesmo botão de confirmação, motivo obrigatório e travas do `/inativar` (mesmo `id` conferido sob `FOR UPDATE`, um DID por vez, só dígitos).

- Numa transação, faz `UPDATE pkg_did SET activated = 1` e grava **sempre** uma linha em `pkg_did_history` ("Ativado via Discord por <usuário> (<id>). Motivo: ...", com `username` do dono atual ou vazio se não houver). **Não** reserva, não devolve cliente nem recria destinos: o DID volta livre e ativo, e quem vincular é a equipe pelo Magnus.
- DID já ativo responde "já ativo" e não escreve nada.
- O motivo também fica na mensagem do canal e no log JSON `did_ativado`.
- Não precisa de grant novo: `UPDATE (activated)` em `pkg_did` e `INSERT` em `pkg_did_history` já existem para o `/inativar`.

## Requisitos

- Servidor com **MagnusBilling** e **Asterisk 13 com `chan_sip`** (testado), acesso root.
- [Bun](https://bun.sh) instalado em `/usr/local/bin/bun`.
- `tcpdump` instalado.
- Um bot no [Discord Developer Portal](https://discord.com/developers/applications).

## Configuração

Copie `.env.example` para `.env` e preencha:

| Variável | Obrigatória | Descrição |
|---|---|---|
| `SERVER_IP` | sim | IP do servidor Magnus, destino dos INVITEs na porta 5060 |
| `DEBUG_INVITES` | não | `1` loga cada INVITE lido (origem, número chamado, chave e se a origem é operadora). Só para diagnóstico: loga também INVITEs de clientes |
| `SIP_HOST` | não | Domínio SIP mostrado em `Host` no *Copiar dados* (ex: `sip.exemplo.com.br`). Se vazio, usa o `SERVER_IP` |
| `API_TOKEN` | sim | Token Bearer da API local, mínimo 16 caracteres (`openssl rand -hex 32`) |
| `API_PORT` | não | Porta da API local, padrão `3100` |
| `DISCORD_TOKEN` | sim | Token do bot |
| `DISCORD_GUILD_ID` | sim | ID do servidor do Discord onde o comando é registrado |
| `ALLOWED_ROLE_ID` | não | Se preenchido, só esse cargo usa o comando |
| `ALLOWED_CHANNEL_ID` | não | Se preenchido, o comando só funciona nesse canal |
| `MAGNUS_DB_URL` | não | `mysql://usuario:senha@127.0.0.1:3306/mbilling`, ativa cliente e destino |

### Discord

1. No Developer Portal, crie a aplicação e o bot, e copie o token para `DISCORD_TOKEN`.
2. Convide o bot com os escopos `bot` e `applications.commands`, senão o `/numero` não aparece.
3. Preencha `DISCORD_GUILD_ID`. O bot só atende nesse servidor: em qualquer outro responde "não autorizado", e na subida ele apaga o `/numero` antigo dos outros servidores e do escopo global. Para tirar o bot de vez de um servidor, expulse-o de lá. Para impedir convites novos, desmarque **Public Bot** no Developer Portal.

### Usuário do Magnus (leitura)

```bash
SENHA=$(openssl rand -hex 16); echo "$SENHA"
mysql -uroot -p -e "CREATE USER 'portab'@'localhost' IDENTIFIED BY '$SENHA';
GRANT SELECT ON mbilling.pkg_did TO 'portab'@'localhost';
GRANT SELECT ON mbilling.pkg_did_destination TO 'portab'@'localhost';
GRANT SELECT ON mbilling.pkg_user TO 'portab'@'localhost';
GRANT SELECT ON mbilling.pkg_sip TO 'portab'@'localhost';
GRANT SELECT (host, status) ON mbilling.pkg_trunk TO 'portab'@'localhost';"
```

O grant em `pkg_trunk` é o que permite ler o domínio dos trunks (veja *Trunk por domínio* nas limitações). Sem ele o serviço loga `Falha ao ler hosts dos trunks` e usa só o `sip show peers`.

### Grants extras para o /inativar e o /ativar

O `/inativar` e o `/ativar` usam o mesmo usuário `portab` da consulta e precisa **dos dois blocos**: os `SELECT` de leitura acima (ele lê `pkg_did`, `pkg_did_destination` e `pkg_user` antes de escrever) mais estes extras. A escrita é **por coluna**, então mesmo com um bug o usuário não consegue alterar tarifa, descrição, saldo nem apagar um DID.

```bash
mysql -uroot -p -e "GRANT UPDATE (id_user, reserved, activated) ON mbilling.pkg_did TO 'portab'@'localhost';
GRANT DELETE ON mbilling.pkg_did_destination TO 'portab'@'localhost';
GRANT DELETE ON mbilling.pkg_sip TO 'portab'@'localhost';
GRANT SELECT, UPDATE (status, releasedate) ON mbilling.pkg_did_use TO 'portab'@'localhost';
GRANT INSERT ON mbilling.pkg_did_history TO 'portab'@'localhost';"
```

Para conferir, `SHOW GRANTS FOR 'portab'@'localhost';` deve listar (a ordem pode variar):

```
GRANT SELECT, UPDATE (reserved, activated, id_user) ON `mbilling`.`pkg_did`
GRANT SELECT, DELETE ON `mbilling`.`pkg_did_destination`
GRANT SELECT, UPDATE (status, releasedate) ON `mbilling`.`pkg_did_use`
GRANT INSERT ON `mbilling`.`pkg_did_history`
GRANT SELECT ON `mbilling`.`pkg_user`
GRANT SELECT, DELETE ON `mbilling`.`pkg_sip`
```

O `/configurar` precisa de quatro `INSERT` e de um `SELECT` (o `UPDATE (id_user, reserved, activated)` em `pkg_did` e os `SELECT` já existem acima):

```bash
mysql -uroot -p -e "GRANT INSERT (id_user, name, accountcode, defaultuser, secret, callerid, id_trunk_group, disallow, allow, host, videosupport, nat, directmedia, qualify, context, dtmfmode, insecure, type, allowtransfer, ringfalse, calllimit, record_call, techprefix) ON mbilling.pkg_sip TO 'portab'@'localhost';
GRANT SELECT (id, name) ON mbilling.pkg_trunk_group TO 'portab'@'localhost';
GRANT INSERT (id_user, id_did, voip_call, destination, context, priority, activated) ON mbilling.pkg_did_destination TO 'portab'@'localhost';
GRANT INSERT (id_user, id_did, reservationdate, status, month_payed) ON mbilling.pkg_did_use TO 'portab'@'localhost';
GRANT INSERT (did, activated, reserved) ON mbilling.pkg_did TO 'portab'@'localhost';"
```

Antes de usar em produção, crie uma conta SIP pela tela do Magnus e compare com a que o bot cria (`SELECT * FROM pkg_sip WHERE name = '...'`): o bot grava o padrão fixo (codecs `g729,gsm,opus,alaw,ulaw`, NAT `force_rport,comedia`, qualify, grupo de tronco `SAIDA-PADRAO`, contexto `billing`, DTMF `RFC2833`, tipo `friend`, entre outros, definidos em `SIP_DEFAULTS` no `src/provision.ts`) e o resto vem do default da tabela. Se alguma dessas colunas não existir em `pkg_sip`, o bot recusa e informa quais faltam, sem gravar nada. Confira também que o Asterisk enxerga a conta nova (`asterisk -rx "sip show peers"`).

Faltando algum `SELECT`, o `/inativar` responde "Erro ao inativar" (e o `/ativar`, "Erro ao ativar") e o log do serviço mostra `SELECT command denied`.

Não há variável nova: os dois comandos usam o `MAGNUS_DB_URL` e só são registrados quando ele está preenchido. Sem os grants acima, o comando responde com erro e não altera nada.

Antes de usar em produção:

1. Confirme que as tabelas são **InnoDB**. Em MyISAM o `FOR UPDATE` e o desfazer da transação não funcionam:
   `SELECT TABLE_NAME, ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA='mbilling' AND TABLE_NAME LIKE 'pkg_did%';`
2. Teste com um DID de teste e confira na tela do Magnus (dono, destinos, histórico) e com uma ligação para o número. O Asterisk não é recarregado pelo bot: se o Magnus recarregar algo ao liberar um DID, isso precisa ser verificado.

Se a consulta falhar, a resposta mostra `Magnus: consulta falhou` e o erro SQL está no `journalctl`. Tabela nova na consulta exige `GRANT` novo.

## Uso

```
/numero 551133334444
```

Aceita o número com ou sem `55`. Para liberar e inativar, ou ativar, um DID (quem passa pelas travas de canal e cargo):

```
/inativar 551133334444 linha cancelada a pedido do cliente
/ativar 551133334444 reativado a pedido do cliente
```

Para configurar um DID (o bot cria o DID se o número ainda não existir, mas nunca cria empresa):

```
/configurar did:<escolha na lista ou digite> empresa:<escolha na lista> destino:<Conta SIP ou IP>
```

- **did**: o autocomplete lista os DIDs **livres** (sem dono e não reservados, no formato `55` + DDD + número, ou 0800 como `55800` + 7 dígitos). Digitar filtra. Um número válido que não existe no Magnus aparece como *➕ Criar DID ...*: o bot cria o DID (livre e ativo) já ligado à empresa, e o botão de confirmação avisa que ele será criado.
- **empresa**: só as **ativas** que já existem no Magnus (autocomplete por usuário, nome ou empresa; a lista mostra só as 24 primeiras, digite para filtrar).
- **destino**: a primeira opção é *Conta SIP 55DDDnúmero* (usa se existir e for da mesma empresa, senão cria com senha aleatória). Depois vêm as contas SIP já existentes da empresa escolhida (digite para filtrar). Para IP, digite um IPv4 (ex: `192.0.2.10`) e escolha a opção `IP ...`; vira o tipo *Multiplos IPs*.
- Depois do botão de confirmação, liga o DID à empresa, reserva e ativa, abre o uso e grava o destino, tudo numa transação. DID que já tem dono ou está reservado é recusado: use o `/inativar` antes.
- O destino de conta SIP é gravado como o Magnus faz: tipo **Contexto** com `exten => _X.,1,Dial(SIP/55DDDnúmero/${EXTEN})`.
- **Asterisk**: o Magnus gera os `.conf` das contas SIP (`generateSipPeers`, que já recarrega o SIP) e o dialplan dos DIDs tipo Contexto (`writeDidContext`, que já recarrega o dialplan) a partir do banco só quando salva pela tela, e este Asterisk não usa realtime. Sem isso, conta criada pelo bot não registra e o DID segue roteando pelo arquivo antigo. Com `MAGNUS_APPLY_DIR` o bot pede a regeneração depois de gravar (veja "Regeneração do Asterisk" abaixo): `sip` quando o `/configurar` cria conta ou o `/inativar` apaga conta, e `did` quando o `/configurar` grava destino Contexto. O `/ativar` não mexe nesses arquivos, e o `/inativar` não regenera o dialplan (a tela Liberar DID do Magnus também não: sem destino no banco o contexto antigo fica inalcançável). Se falhar, o que foi gravado fica e o card avisa.
- O card do resultado mostra empresa (usuário e nome) e o **dist**, e tem o botão **Copiar dados** para a conta SIP, seja ela nova ou já existente. A senha não aparece no canal nem no log: sai só na resposta efêmera de quem clicou, lida do Magnus na hora do clique (o grant de `SELECT` em `pkg_sip` já cobre).

Também há uma API local, só em `127.0.0.1`:

```bash
curl -H "Authorization: Bearer $API_TOKEN" "http://127.0.0.1:3100/numero/551133334444?wait=0"
```

`wait` é em segundos, de 0 a 120. A API manda os cabeçalhos do `@fastify/helmet` e limita a 100 requisições por minuto (resposta `429` depois disso), contando também as com token errado.

## Deploy

### Primeira vez

1. No Mac, envie o código (troque `SERVIDOR` pelo IP ou host da VPS):

```bash
rsync -av --exclude node_modules --exclude .git ./ root@SERVIDOR:/opt/magnus-portabilidades/
```

2. Na VPS, instale o bun:

```bash
apt-get update && apt-get install -y curl unzip
curl -fsSL https://bun.sh/install | bash
install -m755 /root/.bun/bin/bun /usr/local/bin/bun
```

3. Instale as dependências e configure o `.env`:

```bash
cd /opt/magnus-portabilidades
bun install --production
cp .env.example .env && nano .env
chown root:root .env && chmod 600 .env
useradd --system --no-create-home --shell /usr/sbin/nologin portab
```

4. Teste em primeiro plano (veja "Rodar manualmente") e pare com Ctrl+C.

5. Instale e inicie o serviço:

```bash
cp deploy/magnus-portabilidades.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now magnus-portabilidades
journalctl -u magnus-portabilidades -f
```

O serviço roda como o usuário `portab`, sem root: a captura raw vem das capabilities `CAP_NET_RAW` e `CAP_NET_ADMIN`, e o `asterisk -rx` usa o socket do Asterisk pelo grupo `asterisk` (confira com `ls -l /var/run/asterisk/asterisk.ctl` que o grupo tem acesso). O `.env` fica `root:root 600`, pois o systemd o lê como root. Na subida ele lê `sip show peers`: se esse comando falhar, o serviço encerra e o systemd tenta de novo.

### Regeneração do Asterisk

O bot roda sem privilégio e **não escreve em `/etc/asterisk`**. Quem regenera os `.conf` é uma unit separada, como root, acionada por arquivo:

1. o bot cria um arquivo vazio `<16 hex>.<sip|did>` em `/var/lib/magnus-apply/requests/` (o único lugar onde ele escreve);
2. `magnus-apply.path` vê o arquivo e liga `magnus-apply.service`, que roda `deploy/apply-requests.sh`;
3. o script lê só o **nome** do arquivo (nunca o conteúdo, e não segue link), roda `deploy/regenerate-asterisk.sh sip|did` (as funções `generateSipPeers` e `writeDidContext` do Magnus, via `cron.php`) e grava o resultado em `/var/lib/magnus-apply/results/`, que é do root e o bot só lê;
4. o bot lê a resposta e mostra no card (`Asterisk: recarregado`, ou o aviso de falha). Sem resposta em 90 s vira falha, e o que foi gravado no banco fica.

Instalação (o `deploy/update.sh` já faz tudo isto quando as units mudam):

```bash
cp deploy/magnus-apply.path deploy/magnus-apply.service /etc/systemd/system/
cp deploy/magnus-apply.tmpfiles.conf /etc/tmpfiles.d/magnus-apply.conf
systemd-tmpfiles --create /etc/tmpfiles.d/magnus-apply.conf
systemctl daemon-reload
systemctl enable --now magnus-apply.path
chmod 755 deploy/apply-requests.sh deploy/regenerate-asterisk.sh
echo 'MAGNUS_APPLY_DIR=/var/lib/magnus-apply' >> .env && systemctl restart magnus-portabilidades
```

Travas: o script do root **recusa rodar** se `regenerate-asterisk.sh` ou a pasta `deploy/` não for do root ou aceitar escrita de grupo/outros (mantenha o repositório `root:root`, sem escrita para o `portab`), e nesse caso devolve o erro ao bot em vez de deixar o pedido parado. Teste à mão, como root: `sh deploy/regenerate-asterisk.sh did` e `sh deploy/regenerate-asterisk.sh sip`. Para acompanhar: `journalctl -u magnus-apply -f`.

### Atualizar

Atalho, na VPS: `deploy/update.sh` faz o `git pull`, copia o `.service` e reinicia. Manual:

```bash
cd /opt/magnus-portabilidades && git pull --ff-only
bun install --production   # só se o package.json mudou
systemctl restart magnus-portabilidades
```

Se o `.service` mudou, copie para `/etc/systemd/system/` e rode `systemctl daemon-reload` antes do restart.

### Operar o serviço

```bash
systemctl status magnus-portabilidades          # está rodando?
systemctl stop magnus-portabilidades            # parar
systemctl start magnus-portabilidades           # iniciar
systemctl restart magnus-portabilidades         # reiniciar (obrigatório depois de mudar o .env)
systemctl disable --now magnus-portabilidades   # parar e não iniciar mais no boot
journalctl -u magnus-portabilidades -f          # logs ao vivo (Ctrl+C sai)
journalctl -u magnus-portabilidades --since "15 min ago" --no-pager
```

O serviço reinicia sozinho em 5 segundos se cair e sobe junto com o servidor depois do `enable`.

### Rodar manualmente

Pare o serviço antes, para não haver duas cópias capturando e respondendo no Discord:

```bash
systemctl stop magnus-portabilidades
cd /opt/magnus-portabilidades
set -a; . ./.env; set +a
bun src/index.ts                        # logs na tela, Ctrl+C para parar
systemctl start magnus-portabilidades   # volta ao serviço
```

Sem o systemd: `nohup bun src/index.ts > /tmp/portab.log 2>&1 &`, acompanhe com `tail -f /tmp/portab.log` e pare com `pkill -f "bun src/index.ts"`.

## Limitações conhecidas

- Captura só **UDP**. SIP sobre TCP ou TLS não é visto.
- Testado com **Asterisk 13 e `chan_sip`**. Outro stack SIP pode mudar o formato lido.
- **Trunk por domínio** só é coberto com `MAGNUS_DB_URL` configurada, e só pelos IPs que o DNS devolve (registros A). Sem o banco, vale só o `sip show peers`. Se a leitura do banco ou o DNS falhar, o erro vai para o log e o bot mantém o último IP conhecido de cada host, além da lista do `sip show peers`.
- **INVITE de IP ainda desconhecido** dispara uma releitura imediata das operadoras (banco + DNS), no máximo uma a cada 15 s e uma por IP a cada 10 min, e fica guardado por 3 minutos (máx. 2000) para ser reavaliado. Se o IP entrar na lista nesse prazo, a ligação é contada como se tivesse chegado agora, em segundos e não em até 60 s.
- **Ramal com IP fixo** também aparece no `sip show peers` e entra na lista de operadoras. Ramal dinâmico é ignorado.
- O estado fica **só em memória**: reiniciar o serviço apaga a janela de 30 minutos.
- O nome dos tipos de destino (`voip_call`) segue a tela do Magnus. Tipos que não aparecem na instalação (3, 4, 5, 6, 8 e 9) mostram `tipo N`.

## Estrutura

```
src/
  index.ts      liga coletor, buffer, API e bot
  tcpdump.ts    captura de INVITEs
  parse.ts      lê a saída do tcpdump
  ingest.ts     filtro de operadora + chave do número + buffer
  refresher.ts  releitura periódica e sob demanda, com limite
  carriers.ts   operadoras lidas do `sip show peers` + hosts de trunk resolvidos por DNS
  number.ts     chave DDD + últimos 8 dígitos
  buffer.ts     janela em memória e espera por INVITE novo
  magnus.ts     cliente e destino no MySQL do Magnus
  format.ts     texto e cor da resposta
  bot.ts        comando /numero
  server.ts     API HTTP local
deploy/         unit do systemd
docs/adr/       decisões de arquitetura
CONTEXT.md      glossário do domínio
```

## Desenvolvimento

```bash
bun install
bun test
bun run typecheck
bun run lint
```

O glossário do domínio está em [`CONTEXT.md`](CONTEXT.md) e a decisão de capturar pacotes em vez de usar o dialplan está em [`docs/adr/0001-detect-invites-by-packet-capture.md`](docs/adr/0001-detect-invites-by-packet-capture.md).

## Licença

[MIT](LICENSE)
