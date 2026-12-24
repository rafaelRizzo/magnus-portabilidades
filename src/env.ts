// Variáveis de ambiente validadas na subida: falha rápido se algo estiver faltando.
import { z } from "zod"

const empty = (value: unknown) => (value === "" ? undefined : value)

export const env = z
    .object({
        SERVER_IP: z.ipv4(),
        SIP_HOST: z.preprocess(empty, z.string().optional()),
        // Só para testar o bot fora do servidor: não chama asterisk nem tcpdump
        DISABLE_CAPTURE: z.preprocess(empty, z.stringbool().default(false)),
        DEBUG_INVITES: z.preprocess(empty, z.stringbool().default(false)),
        // De-para do número geográfico em que a operadora entrega para o 0800: linhas exten => X,1,Goto(billing,Y,1)
        REGENERATED_CONF: z.preprocess(
            empty,
            z.string().default("/etc/asterisk/extensions_magnus.conf"),
        ),
        API_TOKEN: z.string().min(16),
        API_PORT: z.coerce.number().int().default(3100),
        DISCORD_TOKEN: z.string().min(1),
        DISCORD_GUILD_ID: z.string().min(1),
        ALLOWED_ROLE_ID: z.preprocess(empty, z.string().optional()),
        ALLOWED_CHANNEL_ID: z.preprocess(empty, z.string().optional()),
        MAGNUS_DB_URL: z.preprocess(empty, z.url().optional()),
        // Pasta de pedidos da unit magnus-apply (deploy/apply-requests.sh), que regenera os .conf do Asterisk como o Magnus faz. Sem ela, conta SIP e destino gravados pelo bot só valem depois de salvar algo pela tela do Magnus
        MAGNUS_APPLY_DIR: z.preprocess(empty, z.string().optional()),
    })
    .parse(process.env)
