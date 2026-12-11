// Faz o Asterisk enxergar o que o bot gravou no banco. O Magnus gera os .conf a partir do banco só quando salva pela tela
// (contas SIP: generateSipPeers; dialplan dos DIDs tipo Contexto: writeDidContext) e este Asterisk não usa realtime.
// Sem rodar essas gerações, conta nova não registra, e DID/destino alterado continua roteando pelo arquivo antigo.
export type ApplyPart = "sip" | "did"
export type ApplyResult = { ok: true } | { ok: false; reason: string }
export type AsteriskApplier = (parts: ApplyPart[]) => Promise<ApplyResult>

// Devolve null se saiu com 0, senão o motivo curto
const exec = async (cmd: string[], timeout: number): Promise<string | null> => {
    try {
        const proc = Bun.spawn(cmd, {
            stdout: "ignore",
            stderr: "pipe",
            timeout,
        })
        const [code, err] = await Promise.all([
            proc.exited,
            new Response(proc.stderr).text(),
        ])
        if (code === 0) return null
        return `${cmd[0]} saiu com código ${code}${err.trim() ? `: ${err.trim().slice(0, 200)}` : ""}`
    } catch (error) {
        return `${cmd[0]} não executou: ${error instanceof Error ? error.message : String(error)}`
    }
}

// Uma execução por vez: dois comandos juntos não escrevem o mesmo arquivo ao mesmo tempo.
// As funções do Magnus já recarregam o Asterisk sozinhas (generateSipPeers: sip e voicemail; writeDidContext: dialplan).
export const createAsteriskApplier = (script: string): AsteriskApplier => {
    let queue: Promise<unknown> = Promise.resolve()
    const apply = async (parts: ApplyPart[]): Promise<ApplyResult> => {
        const failures: string[] = []
        for (const part of new Set(parts)) {
            const failed = await exec([script, part], 60_000)
            if (failed) failures.push(failed)
        }
        return failures.length
            ? { ok: false, reason: failures.join("; ") }
            : { ok: true }
    }
    return (parts) => {
        const next = queue.then(
            () => apply(parts),
            () => apply(parts),
        )
        queue = next
        return next
    }
}
