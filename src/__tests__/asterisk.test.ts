import { afterAll, describe, expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createAsteriskApplier } from "../asterisk"

const dir = await mkdtemp(join(tmpdir(), "sipapply-"))
afterAll(() => rm(dir, { recursive: true, force: true }))

const script = async (name: string, body: string) => {
    const path = join(dir, name)
    await writeFile(path, `#!/bin/sh\n${body}\n`)
    await chmod(path, 0o755)
    return path
}

describe("createAsteriskApplier", () => {
    test("script com sucesso", async () => {
        const apply = createAsteriskApplier(await script("ok.sh", "exit 0"))
        expect(await apply(["sip", "did"])).toEqual({ ok: true })
    })
    test("falha do script informa o código e o erro", async () => {
        const apply = createAsteriskApplier(
            await script("fail.sh", "echo quebrou >&2; exit 3"),
        )
        const result = await apply(["sip"])
        expect(result.ok).toBe(false)
        if (!result.ok) {
            expect(result.reason).toContain("código 3")
            expect(result.reason).toContain("quebrou")
        }
    })
    test("script inexistente não derruba o bot", async () => {
        const result = await createAsteriskApplier(join(dir, "nao-existe.sh"))([
            "sip",
        ])
        expect(result.ok).toBe(false)
    })
    test("duas chamadas juntas rodam uma por vez", async () => {
        const log = join(dir, "order.log")
        const apply = createAsteriskApplier(
            await script(
                "slow.sh",
                `echo start >> ${log}; sleep 0.2; echo end >> ${log}`,
            ),
        )
        await Promise.all([apply(["did"]), apply(["did"])])
        expect((await readFile(log, "utf8")).trim().split("\n")).toEqual([
            "start",
            "end",
            "start",
            "end",
        ])
    })
    test("cada parte chama o script com o seu nome, sem repetir", async () => {
        const calls = join(dir, "calls.log")
        const apply = createAsteriskApplier(
            await script("record.sh", `echo "$1" >> ${calls}`),
        )
        await apply(["sip", "did", "sip"])
        expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual([
            "sip",
            "did",
        ])
    })
    test("uma parte falha e a outra ainda roda", async () => {
        const calls = join(dir, "calls2.log")
        const apply = createAsteriskApplier(
            await script(
                "half.sh",
                `echo "$1" >> ${calls}; [ "$1" = sip ] && exit 5; exit 0`,
            ),
        )
        const result = await apply(["sip", "did"])
        expect(result.ok).toBe(false)
        expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual([
            "sip",
            "did",
        ])
    })
})
