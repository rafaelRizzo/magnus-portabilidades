// Parser linha a linha da saída de `tcpdump -n -x` para INVITEs SIP.
// Lê os bytes do pacote, nunca o texto do tcpdump: no modo -A o conteúdo da ligação podia imitar a linha de outro pacote e forjar a origem.
// shortcut: só IPv4 e só Request-URI, From e Call-ID (formas longa e compacta f:/i:), sem P-Asserted-Identity.
export type ParsedInvite = {
    called: string
    from: string
    srcIp: string
    callId: string
}

const HEX_LINE = /^\s+0x([0-9a-f]+):\s+([0-9a-f ]+)$/
const INVITE = /^INVITE\s+sip:([^@;\s]+)@/
// Forma compacta (RFC 3261): f = From, i = Call-ID. Algumas operadoras (ex: Sonus) mandam só ela.
const FROM = /^(?:From|f)\s*:.*?sip:([^@>;\s]+)@/i
const CALL_ID = /^(?:Call-ID|i)\s*:\s*(\S+)/i

const UDP = 17
const UDP_HEADER = 8

const parsePacket = (packet: Buffer, ipHeader: number): ParsedInvite | null => {
    if (packet[9] !== UDP) return null
    const lines = packet.toString("utf8", ipHeader + UDP_HEADER).split(/\r?\n/)
    const called = INVITE.exec(lines[0] as string)?.[1]
    if (!called) return null

    let from: string | undefined
    let callId: string | undefined
    for (const line of lines.slice(1)) {
        // Linha vazia encerra os headers: o corpo (SDP) não conta
        if (!line) break
        from ??= FROM.exec(line)?.[1]
        callId ??= CALL_ID.exec(line)?.[1]
        if (from && callId) {
            const srcIp = packet.subarray(12, 16).join(".")
            return { called, from, srcIp, callId }
        }
    }
    return null
}

export const createInviteParser = (
    onInvite: (invite: ParsedInvite) => void,
) => {
    let hex = ""

    return (line: string) => {
        const match = HEX_LINE.exec(line)
        // Linha de resumo ou offset fora de sequência: descarta o pacote em andamento
        if (!match) {
            hex = ""
            return
        }
        const offset = Number.parseInt(match[1] as string, 16)
        if (offset === 0) hex = ""
        if (offset * 2 !== hex.length) return
        hex += (match[2] as string).replaceAll(" ", "")

        // O tamanho no cabeçalho IP diz quando o pacote acabou, sem esperar o próximo chegar
        const version = Number.parseInt(hex.slice(0, 1), 16)
        const ipHeader = Number.parseInt(hex.slice(1, 2), 16) * 4
        const total = Number.parseInt(hex.slice(4, 8), 16)
        if (version !== 4 || ipHeader < 20 || !(hex.length >= total * 2)) return
        const packet = Buffer.from(hex.slice(0, total * 2), "hex")
        hex = ""
        const invite = parsePacket(packet, ipHeader)
        if (invite) onInvite(invite)
    }
}
