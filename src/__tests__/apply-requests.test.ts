// O script que roda como root (deploy/apply-requests.sh): aceita só pedidos no formato certo e nunca segue link nem lê conteúdo.
import { afterAll, describe, expect, test } from "bun:test"
import {
    chmod,
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = await mkdtemp(join(tmpdir(), "apply-"))
afterAll(() => rm(root, { recursive: true, force: true }))
const SCRIPT = join(import.meta.dir, "../../deploy/apply-requests.sh")

const setup = async (name: string, generator: string) => {
    const base = join(root, name)
    await mkdir(join(base, "requests"), { recursive: true })
    await mkdir(join(base, "results"), { recursive: true })
    const gen = join(base, "gen.sh")
    await writeFile(gen, `#!/bin/sh\n${generator}\n`)
    await chmod(gen, 0o755)
    const log = join(base, "calls.log")
    const run = async () => {
        const proc = Bun.spawn(["sh", SCRIPT], {
            env: {
                PATH: process.env.PATH ?? "",
                APPLY_BASE: base,
                APPLY_GEN: gen,
                APPLY_INSECURE: "1",
            },
            stdout: "pipe",
            stderr: "pipe",
        })
        await proc.exited
        return proc.exitCode
    }
    return { base, log, run }
}

const ID = "0123456789abcdef"
const ID2 = "fedcba9876543210"

describe("apply-requests.sh", () => {
    test("pedido válido roda o gerador com a parte e grava ok", async () => {
        const t = await setup(
            "ok",
            `echo "$1" >> "${join(root, "ok", "calls.log")}"`,
        )
        await writeFile(join(t.base, "requests", `${ID}.sip`), "")
        await writeFile(join(t.base, "requests", `${ID2}.did`), "")
        expect(await t.run()).toBe(0)
        expect((await readFile(t.log, "utf8")).trim().split("\n")).toEqual([
            "sip",
            "did",
        ])
        expect(
            (
                await readFile(join(t.base, "results", `${ID}.sip`), "utf8")
            ).trim(),
        ).toBe("ok")
        expect(
            (
                await readFile(join(t.base, "results", `${ID2}.did`), "utf8")
            ).trim(),
        ).toBe("ok")
        expect(await readdir(join(t.base, "requests"))).toEqual([])
    })

    test("dois pedidos da mesma parte rodam o gerador uma vez e ambos recebem a resposta", async () => {
        const t = await setup(
            "dedup",
            `echo "$1" >> "${join(root, "dedup", "calls.log")}"`,
        )
        await writeFile(join(t.base, "requests", `${ID}.sip`), "")
        await writeFile(join(t.base, "requests", `${ID2}.sip`), "")
        await t.run()
        expect((await readFile(t.log, "utf8")).trim().split("\n")).toEqual([
            "sip",
        ])
        expect(await readdir(join(t.base, "results"))).toEqual(
            [`${ID}.sip`, `${ID2}.sip`].sort(),
        )
    })

    test("falha do gerador vira erro com código e mensagem", async () => {
        const t = await setup("fail", 'echo "quebrou feio" >&2; exit 7')
        await writeFile(join(t.base, "requests", `${ID}.did`), "")
        await t.run()
        const text = (
            await readFile(join(t.base, "results", `${ID}.did`), "utf8")
        ).trim()
        expect(text).toContain("erro 7")
        expect(text).toContain("quebrou feio")
    })

    test("nome fora do padrão, link e pasta são apagados sem rodar nada", async () => {
        const t = await setup(
            "bad",
            `echo "$1" >> "${join(root, "bad", "calls.log")}"`,
        )
        const req = join(t.base, "requests")
        await writeFile(join(req, "qualquer.sip"), "")
        await writeFile(join(req, `${ID}.xxx`), "")
        await writeFile(join(req, `${ID.toUpperCase()}.sip`), "")
        await writeFile(join(req, `${ID}.sip; rm -rf x`), "")
        await writeFile(join(root, "alvo-do-link"), "segredo")
        await symlink(join(root, "alvo-do-link"), join(req, `${ID2}.sip`))
        await mkdir(join(req, `${ID}.did`))
        await t.run()
        expect(await Bun.file(t.log).exists()).toBe(false)
        expect(await readdir(join(t.base, "results"))).toEqual([])
        expect(await readdir(req)).toEqual([])
        // O alvo do link não foi tocado
        expect(await readFile(join(root, "alvo-do-link"), "utf8")).toBe(
            "segredo",
        )
    })

    test("o conteúdo do pedido nunca é executado nem lido", async () => {
        const t = await setup("content", "exit 0")
        await writeFile(
            join(t.base, "requests", `${ID}.sip`),
            "$(touch invadido)\n`touch invadido2`",
        )
        await t.run()
        expect(await Bun.file(join(t.base, "invadido")).exists()).toBe(false)
        expect(await Bun.file(join(t.base, "invadido2")).exists()).toBe(false)
    })

    test("sem pedidos não faz nada e sai com 0", async () => {
        const t = await setup(
            "empty",
            `echo x >> "${join(root, "empty", "calls.log")}"`,
        )
        expect(await t.run()).toBe(0)
        expect(await Bun.file(t.log).exists()).toBe(false)
    })
})
