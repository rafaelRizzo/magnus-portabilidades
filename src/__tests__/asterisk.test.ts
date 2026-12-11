import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAsteriskApplier } from "../asterisk"

const base = await mkdtemp(join(tmpdir(), "asterisk-"))
afterAll(() => rm(base, { recursive: true, force: true }))

const fresh = async (name: string) => {
    const dir = join(base, name)
    await mkdir(join(dir, "requests"), { recursive: true })
    await mkdir(join(dir, "results"), { recursive: true })
    return dir
}

// Faz o papel da unit root: responde a cada pedido que aparece em requests/
const answer = (dir: string, text: string) => {
    const timer = setInterval(async () => {
        for (const name of await readdir(join(dir, "requests"))) {
            await writeFile(join(dir, "results", name), `${text}\n`)
        }
    }, 20)
    return () => clearInterval(timer)
}

describe("createAsteriskApplier", () => {
    test("pedido atendido com ok", async () => {
        const dir = await fresh("ok")
        const stop = answer(dir, "ok")
        const result = await createAsteriskApplier(dir, { pollMs: 10 })([
            "sip",
            "did",
        ])
        stop()
        expect(result).toEqual({ ok: true })
    })

    test("cria um arquivo vazio por parte, com nome <16 hex>.<parte>, sem repetir", async () => {
        const dir = await fresh("names")
        const apply = createAsteriskApplier(dir, { timeoutMs: 80, pollMs: 10 })
        await apply(["sip", "did", "sip"])
        const names = (await readdir(join(dir, "requests"))).sort()
        expect(names).toHaveLength(2)
        expect(names.every((n) => /^[0-9a-f]{16}\.(sip|did)$/.test(n))).toBe(
            true,
        )
        expect(names.map((n) => n.split(".")[1]).sort()).toEqual(["did", "sip"])
    })

    test("falha informada pelo root volta como motivo", async () => {
        const dir = await fresh("fail")
        const stop = answer(dir, "erro 255: PHP Fatal error")
        const result = await createAsteriskApplier(dir, { pollMs: 10 })(["sip"])
        stop()
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.reason).toContain("PHP Fatal error")
    })

    test("sem resposta no prazo vira falha, sem travar o bot", async () => {
        const dir = await fresh("timeout")
        const result = await createAsteriskApplier(dir, {
            timeoutMs: 60,
            pollMs: 10,
        })(["did"])
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.reason).toContain("sem resposta")
    })

    test("pasta de pedidos inexistente vira falha", async () => {
        const result = await createAsteriskApplier(join(base, "nao-existe"))([
            "sip",
        ])
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.reason).toContain("não consegui criar")
    })
})
