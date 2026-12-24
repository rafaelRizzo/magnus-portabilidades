// Monta a saída do `tcpdump -n -x` de um pacote IPv4/UDP para os testes.
export const tcpdumpPacket = (srcIp: string, sip: string) => {
    const body = Buffer.from(sip.replaceAll("\n", "\r\n"))
    const header = Buffer.alloc(28)
    header[0] = 0x45
    header.writeUInt16BE(28 + body.length, 2)
    header[8] = 64
    header[9] = 17
    header.set(srcIp.split(".").map(Number), 12)
    header.set([203, 0, 113, 10], 16)
    header.writeUInt16BE(5060, 20)
    header.writeUInt16BE(5060, 22)
    header.writeUInt16BE(8 + body.length, 24)
    const hex = Buffer.concat([header, body]).toString("hex")
    const rows = (hex.match(/.{1,32}/g) ?? []).map(
        (row, i) =>
            `\t0x${(i * 16).toString(16).padStart(4, "0")}:  ${row.match(/.{1,4}/g)?.join(" ")}`,
    )
    return `09:36:40.081223 eth0  In  IP ${srcIp}.5060 > 203.0.113.10.5060: SIP: ${sip.split("\n")[0]}\n${rows.join("\n")}\n`
}
