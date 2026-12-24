// Entrada: liga coletor (tcpdump), buffer, API local e bot Discord no mesmo processo.

import { createAsteriskApplier } from "./asterisk"
import { startBot } from "./bot"
import { createInviteBuffer } from "./buffer"
import { createCarriers } from "./carriers"
import { createCompanies } from "./configure"
import { env } from "./env"
import { createInactivator } from "./inactivate"
import { createIngest } from "./ingest"
import { createMagnus, createTrunkHosts } from "./magnus"
import { createProvisioner } from "./provision"
import { createRefresher } from "./refresher"
import { createRegenerated } from "./regenerated"
import { buildServer } from "./server"
import { startCapture } from "./tcpdump"

// Rejeição solta não derruba o processo: reiniciar perderia a janela de 30 min de INVITEs
process.on("unhandledRejection", (reason) =>
    console.error("unhandledRejection:", reason),
)

const buffer = createInviteBuffer()

// A primeira leitura precisa funcionar: sem a lista de operadoras todo INVITE seria descartado em silêncio
const carriers = createCarriers(
    undefined,
    env.MAGNUS_DB_URL ? createTrunkHosts(env.MAGNUS_DB_URL) : undefined,
)
const regenerated = createRegenerated(env.REGENERATED_CONF)
const refreshAll = async () => {
    await Promise.all([carriers.refresh(), regenerated.refresh()])
}
if (!env.DISABLE_CAPTURE) await refreshAll()
// ingest e refresher se referenciam: o recheck só roda depois da releitura, quando ingest já existe
const refresher = createRefresher({
    refresh: refreshAll,
    onDone: () => ingest.recheck(),
})
const ingest = createIngest(
    buffer,
    carriers,
    (ip) => refresher.notifyUnknown(ip),
    env.DEBUG_INVITES ? (line) => console.log(line) : undefined,
    regenerated,
)
if (env.DISABLE_CAPTURE) {
    console.warn(
        "DISABLE_CAPTURE ativo: sem asterisk e sem tcpdump, /numero não vê INVITEs",
    )
} else {
    setInterval(() => void refresher.run(), 60_000)

    const capture = startCapture(env.SERVER_IP, ingest)
    // Sem captura o serviço fica cego: sai para o systemd reiniciar
    capture.exited.then((code) => {
        console.error(`tcpdump encerrou com código ${code}`)
        process.exit(1)
    })
}

await (await buildServer(buffer, env.API_TOKEN)).listen({
    host: "127.0.0.1",
    port: env.API_PORT,
})
await startBot(
    {
        token: env.DISCORD_TOKEN,
        guildId: env.DISCORD_GUILD_ID,
        allowedRoleId: env.ALLOWED_ROLE_ID,
        allowedChannelId: env.ALLOWED_CHANNEL_ID,
        carrierNames: carriers.names,
        sipHost: env.SIP_HOST ?? env.SERVER_IP,
        magnus: env.MAGNUS_DB_URL ? createMagnus(env.MAGNUS_DB_URL) : undefined,
        companies: env.MAGNUS_DB_URL
            ? createCompanies(env.MAGNUS_DB_URL)
            : undefined,
        provisioner: env.MAGNUS_DB_URL
            ? createProvisioner(env.MAGNUS_DB_URL)
            : undefined,
        applyAsterisk: env.MAGNUS_APPLY_DIR
            ? createAsteriskApplier(env.MAGNUS_APPLY_DIR)
            : undefined,
        inactivator: env.MAGNUS_DB_URL
            ? createInactivator(env.MAGNUS_DB_URL)
            : undefined,
    },
    buffer,
)
