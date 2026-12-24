import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRegenerated, parseRegenerated } from "../regenerated"

describe("parseRegenerated", () => {
    test("lê o de-para com e sem comentário no fim da linha", () => {
        const map = parseRegenerated(
            [
                "[contexto]",
                "exten => 1133334444,1,Goto(billing,558000000001,1)",
                "exten => 1133334445,1,Goto(billing,08000000002,1) ; Empresa Exemplo",
            ].join("\n"),
        )
        expect([...map]).toEqual([
            ["551133334444", "558000000001"],
            ["551133334445", "558000000002"],
        ])
    })

    test("ignora linha modelo, comentada, de outro destino e para o próprio número", () => {
        const map = parseRegenerated(
            [
                "exten => 1133334444,1,Goto(billing,<NUMERO-55800>,1)",
                ";exten => 1133334445,1,Goto(billing,558000000001,1)",
                "exten => 1133334446,1,Goto(outro,558000000001,1)",
                "exten => 1133334447,1,Goto(billing,551133334447,1)",
                "exten => _X.,1,Goto(billing,558000000001,1)",
            ].join("\n"),
        )
        expect(map.size).toBe(0)
    })

    test("em linha repetida vale a primeira, como no Asterisk", () => {
        const map = parseRegenerated(
            "exten => 1133334444,1,Goto(billing,558000000001,1)\nexten => 1133334444,1,Goto(billing,558000000002,1)",
        )
        expect(map.get("551133334444")).toBe("558000000001")
    })
})

describe("createRegenerated", () => {
    let dir: string
    beforeAll(async () => {
        dir = await mkdtemp(join(tmpdir(), "regenerated-"))
    })
    afterAll(() => rm(dir, { recursive: true }))

    test("relê o arquivo e mantém o último de-para se ele sumir", async () => {
        const path = join(dir, "extensions.conf")
        const regenerated = createRegenerated(path)
        await regenerated.refresh()
        expect(regenerated.target("551133334444")).toBeUndefined()

        await writeFile(
            path,
            "exten => 1133334444,1,Goto(billing,558000000001,1)\n",
        )
        await regenerated.refresh()
        expect(regenerated.target("551133334444")).toBe("558000000001")

        await rm(path)
        await regenerated.refresh()
        expect(regenerated.target("551133334444")).toBe("558000000001")
    })
})
