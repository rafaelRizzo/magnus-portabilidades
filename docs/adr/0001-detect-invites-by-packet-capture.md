# Detectar INVITEs por captura de pacotes SIP

Número ainda não cadastrado como DID nunca chega ao dialplan do Asterisk (13.38.3, chan_sip, `allowguest=no`): a plataforma responde `401` e descarta o pedido, sem CDR e sem log com o número. Por isso o coletor lê os INVITEs direto na porta UDP 5060 com `tcpdump`, em vez de usar dialplan, AGI ou CDR. O filtro do kernel (`udp[8:4]`) já descarta tudo que não é INVITE, e só contam os INVITEs vindos de IP de operadora.

## Considered Options

- **Catch-all no dialplan:** não funciona, o INVITE morre antes do dialplan.
- **Polling do CDR do Magnus:** só enxerga chamadas que passaram pelo dialplan.
- **Log do Asterisk (`sip set debug`):** pesado em produção e sem o número chamado nos casos rejeitados.
- **Lista fixa de IPs de operadora no código:** foi a primeira versão. Descartada porque envelhece em silêncio: trunk novo ou com IP novo seria ignorado até alguém lembrar de editar o arquivo.

## Consequences

- O serviço roda como root: o `tcpdump` precisa de captura raw e o `asterisk -rx` precisa do socket do Asterisk. A captura depende do formato de saída do `tcpdump` e cobre só UDP, não TCP nem TLS.
- O `tcpdump` roda com `-x` (hexadecimal) e o parser lê IP de origem e headers dos bytes do pacote. Com `-A` (texto), um INVITE com quebras de linha no conteúdo imitava outro pacote e qualquer IP se passava por operadora. Falsificar o IP de origem na rede continua possível, por ser UDP.
- O estado fica só em memória (buffer da janela). Reiniciar o serviço apaga a janela, o que é aceitável porque a consulta espera por um INVITE novo de qualquer forma. Por isso não há banco nem Redis, ao contrário do padrão dos outros backends: é um processo único na máquina do Magnus.
- Os IPs de operadora vêm do `asterisk -rx "sip show peers"`, relidos a cada 60 segundos, então um trunk novo ou com IP novo entra sozinho. Se a primeira leitura falhar, o serviço encerra e o systemd tenta de novo, pois sem a lista todo INVITE seria descartado em silêncio. Se uma releitura falhar, ou vier sem nenhum trunk, a lista anterior é mantida.
- Trunk cadastrado por domínio: o `sip show peers` mostra só um IP resolvido, mas o INVITE pode chegar de outro (caso real: `voz.sobreip.com.br` resolve para `52.67.163.135`, que não era o IP listado). Por isso, a cada leitura o serviço também busca os hosts em `pkg_trunk.host` (`status = 1`, só domínios), resolve por DNS e soma esses IPs à lista. Exige `MAGNUS_DB_URL`; falha de banco ou de DNS é logada e o último IP conhecido de cada host é mantido, junto com a lista do `sip show peers`. Host removido do banco deixa de valer na leitura seguinte.
- INVITE de IP que ainda não está na lista (trunk novo, host que acabou de resolver) não é descartado na hora: fica pendente por 3 minutos, com teto de 2000, e é reavaliado a cada releitura das operadoras. Um INVITE de IP desconhecido também dispara uma releitura imediata (banco + DNS), limitada a uma a cada 15 s e uma por IP a cada 10 min (a releitura de 60 s ainda pega o IP se ele entrar na lista depois), porque INVITE de cliente também cai nesse caso e não pode virar consulta contínua. Assim a ligação feita antes da lista atualizar ainda conta, sem esperar uma segunda ligação.
- Ramal com IP fixo também aparece no `sip show peers` e entra na lista, então uma ligação dele para o número conta como entrega. Ramal dinâmico é ignorado.
- Risco que continua: se uma operadora entregar por um IP que não é peer cadastrado no Asterisk nem resolvido pelo domínio do trunk, o INVITE é descartado e a consulta responde que nada chegou, mesmo com o número já nosso. Na primeira portabilidade de cada operadora, confira o IP de origem com o `tcpdump`.
