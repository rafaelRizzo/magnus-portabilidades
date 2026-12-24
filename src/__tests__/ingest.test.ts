// Teste de ponta a ponta do coletor: linha do tcpdump ao buffer, com filtro de operadora e chave do número.
import { describe, expect, test } from "bun:test"
import { createInviteBuffer } from "../buffer"
import { createIngest } from "../ingest"
import { numberKey } from "../number"
import { tcpdumpPacket } from "./packet"

const packet = (srcIp: string, called: string) =>
    tcpdumpPacket(
        srcIp,
        `INVITE sip:${called}@203.0.113.10:5060 SIP/2.0
From: "11999990001" <sip:11999990001@${srcIp}>;tag=x
Call-ID: id-${srcIp}
`,
    )

const run = (text: string) => {
    const buffer = createInviteBuffer()
    const feed = createIngest(buffer, new Set(["192.0.2.50"]))
    for (const line of text.split("\n")) feed(line)
    return buffer
}

describe("createIngest", () => {
    test("INVITE da operadora sem 55 casa com a consulta com 55", () => {
        const buffer = run(packet("192.0.2.50", "1133334444"))
        const key = numberKey("551133334444") as string
        expect(buffer.find(key)?.srcIp).toBe("192.0.2.50")
    })

    test("INVITE de IP fora da lista de operadoras é ignorado", () => {
        const buffer = run(packet("198.51.100.7", "1133334444"))
        expect(buffer.find(numberKey("551133334444") as string)).toBeNull()
    })

    test("INVITE que chegou antes do IP entrar na lista é recuperado na releitura", () => {
        const known = new Set<string>()
        const buffer = createInviteBuffer()
        const feed = createIngest(buffer, known)
        for (const line of packet("192.0.2.77", "1133334444").split("\n"))
            feed(line)
        const key = numberKey("551133334444") as string
        expect(buffer.find(key)).toBeNull()
        known.add("192.0.2.77")
        feed.recheck()
        expect(buffer.find(key)?.srcIp).toBe("192.0.2.77")
    })

    test("INVITE pendente expira depois de 3 min", () => {
        const known = new Set<string>()
        const buffer = createInviteBuffer()
        const feed = createIngest(buffer, known)
        for (const line of packet("192.0.2.77", "1133334444").split("\n"))
            feed(line)
        known.add("192.0.2.77")
        feed.recheck(Date.now() + 4 * 60_000)
        expect(buffer.find(numberKey("551133334444") as string)).toBeNull()
    })

    test("INVITE de IP fora da lista avisa o IP para releitura imediata", () => {
        const seen: string[] = []
        const feed = createIngest(createInviteBuffer(), new Set(), (ip) =>
            seen.push(ip),
        )
        for (const line of packet("192.0.2.77", "1133334444").split("\n"))
            feed(line)
        expect(seen).toEqual(["192.0.2.77"])
    })

    test("ligação no regenerado vale para ele e para o 0800, inclusive na releitura e na espera", async () => {
        const known = new Set<string>()
        const buffer = createInviteBuffer()
        const feed = createIngest(buffer, known, undefined, undefined, {
            target: (key) =>
                key === "551133334444" ? "558000000001" : undefined,
        })
        const waiting = buffer.wait("558000000001", 1000)
        for (const line of packet("192.0.2.77", "1133334444").split("\n"))
            feed(line)
        expect(buffer.find("558000000001")).toBeNull()
        known.add("192.0.2.77")
        feed.recheck()
        expect(await waiting).toMatchObject({
            key: "558000000001",
            called: "1133334444",
        })
        expect(buffer.find("551133334444")?.key).toBe("551133334444")
    })
})
