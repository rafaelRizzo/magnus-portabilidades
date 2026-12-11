// Faz o Asterisk enxergar o que o bot gravou no banco. O Magnus gera os .conf a partir do banco só quando salva pela tela
// (contas SIP: generateSipPeers; dialplan dos DIDs tipo Contexto: writeDidContext) e este Asterisk não usa realtime.
// O bot roda sem privilégio, então não gera nada: deixa um pedido em <dir>/requests e a unit magnus-apply (root) o atende,
// devolvendo a resposta em <dir>/results. Veja deploy/apply-requests.sh.
import { randomBytes } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"

export type ApplyPart = "sip" | "did"
export type ApplyResult = { ok: true } | { ok: false; reason: string }
export type AsteriskApplier = (parts: ApplyPart[]) => Promise<ApplyResult>

type Options = { timeoutMs?: number; pollMs?: number }

export const createAsteriskApplier = (
    dir: string,
    { timeoutMs = 90_000, pollMs = 250 }: Options = {},
): AsteriskApplier => {
    const reasonOf = (error: unknown) =>
        error instanceof Error ? error.message : String(error)

    return async (parts) => {
        const requests = [...new Set(parts)].map((part) => ({
            part,
            name: `${randomBytes(8).toString("hex")}.${part}`,
        }))
        try {
            for (const { name } of requests) {
                await writeFile(`${dir}/requests/${name}`, "", { flag: "wx" })
            }
        } catch (error) {
            return {
                ok: false,
                reason: `não consegui criar o pedido: ${reasonOf(error)}`,
            }
        }

        const deadline = Date.now() + timeoutMs
        const failures: string[] = []
        for (const { part, name } of requests) {
            let answer: string | null = null
            while (answer === null && Date.now() < deadline) {
                answer = await readFile(`${dir}/results/${name}`, "utf8")
                    .then((text) => text.split("\n")[0]?.trim() ?? "")
                    .catch(() => null)
                if (answer === null) await Bun.sleep(pollMs)
            }
            if (answer === null) {
                failures.push(`${part}: sem resposta do magnus-apply`)
            } else if (answer !== "ok") {
                failures.push(
                    `${part}: ${answer.slice(0, 200) || "resposta vazia"}`,
                )
            }
        }
        return failures.length
            ? { ok: false, reason: failures.join("; ") }
            : { ok: true }
    }
}
