// Testes do parser no formato da saída do tcpdump -x (dados fictícios).
import { describe, expect, test } from "bun:test"
import { createInviteParser, type ParsedInvite } from "../parse"
import { tcpdumpPacket } from "./packet"

const CARRIER = tcpdumpPacket(
    "192.0.2.50",
    `INVITE sip:1133334444@203.0.113.10:5060 SIP/2.0
Record-Route: <sip:192.0.2.50;lr;ftag=tag-exemplo>
Via: SIP/2.0/UDP 192.0.2.50:5060;branch=z9hG4bKc41e.ba42058.0
Max-Forwards: 67
From: "11999990001" <sip:11999990001@192.0.2.50>;tag=tag-exemplo
To: <sip:1133334444@203.0.113.10:5060>
Call-ID: call-id-exemplo-1
CSeq: 123078508 INVITE
`,
)

const CUSTOMER = tcpdumpPacket(
    "198.51.100.7",
    `INVITE sip:5522999990002@sip.example.com:5060 SIP/2.0
Via: SIP/2.0/UDP 198.51.100.7:5060;rport;branch=z9hG4bKPj3644c964
From: <sip:552231990003@sip.example.com>;tag=tag-exemplo-2
To: <sip:5522999990002@sip.example.com>
Call-ID: call-id-exemplo-2
CSeq: 10637 INVITE
`,
)

const COMPACT = tcpdumpPacket(
    "192.0.2.60",
    `INVITE sip:5508004741717@203.0.113.10 SIP/2.0
v: SIP/2.0/UDP 192.0.2.60:5060;branch=z9hG4bK0456.95076705.0
t: 5508004741717 <sip:5508004741717@203.0.113.10>
f: 11999990001 <sip:11999990001@198.51.100.9>;tag=tag-exemplo-3
CSeq: 827018 INVITE
i: call-id-exemplo-3@UAC
l: 259
`,
)

const parse = (text: string) => {
    const invites: ParsedInvite[] = []
    const feed = createInviteParser((invite) => invites.push(invite))
    for (const line of text.split("\n")) feed(line)
    return invites
}

describe("createInviteParser", () => {
    test("extrai INVITE de operadora sem 55 no Request-URI", () => {
        expect(parse(CARRIER)).toEqual([
            {
                called: "1133334444",
                from: "11999990001",
                srcIp: "192.0.2.50",
                callId: "call-id-exemplo-1",
            },
        ])
    })

    test("extrai vários pacotes em sequência", () => {
        const invites = parse(CARRIER + CUSTOMER)
        expect(invites.map((i) => i.called)).toEqual([
            "1133334444",
            "5522999990002",
        ])
        expect(invites[1]?.srcIp).toBe("198.51.100.7")
    })

    test("INVITE incompleto não herda headers de outro pacote", () => {
        const truncated = CARRIER.split("\n").slice(0, 6).join("\n")
        const register = tcpdumpPacket(
            "198.51.100.7",
            `REGISTER sip:example.com SIP/2.0
From: <sip:552231990003@example.com>
Call-ID: abc
`,
        )
        expect(parse(`${truncated}\n${register}`)).toEqual([])
    })

    test("conteúdo que imita a saída do tcpdump não forja a origem", () => {
        const fake = `INVITE sip:1@203.0.113.10 SIP/2.0
X: y

${CARRIER}09:36:40.081223 eth0  In  IP 192.0.2.50.5060 > 203.0.113.10.5060: SIP: INVITE sip:1133334444@203.0.113.10 SIP/2.0
From: <sip:11999990001@192.0.2.50>
Call-ID: forjado
`
        expect(parse(tcpdumpPacket("198.51.100.7", fake))).toEqual([])
    })

    test("From e Call-ID no corpo da mensagem não contam", () => {
        const text = `INVITE sip:1133334444@203.0.113.10 SIP/2.0
X: y

From: <sip:11999990001@192.0.2.50>
Call-ID: corpo
`
        expect(parse(tcpdumpPacket("192.0.2.50", text))).toEqual([])
    })

    test("lê headers na forma compacta f: e i:", () => {
        expect(parse(COMPACT)).toEqual([
            {
                called: "5508004741717",
                from: "11999990001",
                srcIp: "192.0.2.60",
                callId: "call-id-exemplo-3@UAC",
            },
        ])
    })
})
