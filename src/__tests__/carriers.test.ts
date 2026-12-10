// Testes da leitura de operadoras: formato do `sip show peers` (dados fictícios) e atualização da lista.
import { describe, expect, test } from "bun:test"
import { createCarriers, parsePeers } from "../carriers"

const PEERS = `Name/username             Host                                    Dyn Forcerport Comedia    ACL Port     Status      Description
TRUNK-A                   192.0.2.10                                  Yes        Yes            5060     OK (10 ms)
TRUNK-B/user123           192.0.2.10                                  Yes        Yes            5060     OK (12 ms)
TRUNK-C/TRUNK-C           (Unspecified)                            D  Yes        Yes            0        UNKNOWN
RAMAL-D/RAMAL-D           198.51.100.20                            D  Yes        Yes         A  5060     OK (3 ms)
TRUNK-E                   192.0.2.30                                  Yes        Yes         A  5060     UNREACHABLE
5 sip peers [Monitored: 3 online, 1 offline Unmonitored: 0 online, 0 offline]
`

describe("parsePeers", () => {
    test("junta trunks que dividem o mesmo IP e tira o /usuário do nome", () => {
        expect(parsePeers(PEERS).get("192.0.2.10")).toEqual([
            "TRUNK-A",
            "TRUNK-B",
        ])
    })

    test("ignora Unspecified, ramal dinâmico, cabeçalho e rodapé", () => {
        const byIp = parsePeers(PEERS)
        expect([...byIp.keys()]).toEqual(["192.0.2.10", "192.0.2.30"])
    })
})

describe("createCarriers", () => {
    test("refresh carrega a lista e as consultas usam o IP", async () => {
        const carriers = createCarriers(async () => PEERS)
        await carriers.refresh()
        expect(carriers.has("192.0.2.30")).toBe(true)
        expect(carriers.names("192.0.2.30")).toEqual(["TRUNK-E"])
        expect(carriers.has("198.51.100.20")).toBe(false)
    })

    test("IP que mudou entra na releitura, e o antigo sai", async () => {
        let output = PEERS
        const carriers = createCarriers(async () => output)
        await carriers.refresh()
        output = PEERS.replace("192.0.2.30", "192.0.2.99")
        await carriers.refresh()
        expect(carriers.has("192.0.2.99")).toBe(true)
        expect(carriers.has("192.0.2.30")).toBe(false)
    })

    test("saída sem trunk dá erro e mantém a lista anterior", async () => {
        let output = PEERS
        const carriers = createCarriers(async () => output)
        await carriers.refresh()
        output = "Name/username Host Dyn\n"
        await expect(carriers.refresh()).rejects.toThrow()
        expect(carriers.has("192.0.2.10")).toBe(true)
    })
})

describe("createCarriers com hosts", () => {
    test("IPs do domínio entram como operadora e host que falha é ignorado", async () => {
        const carriers = createCarriers(
            async () => PEERS,
            async () => ["op.example.com", "quebrado.example.com"],
            async (host) => {
                if (host.startsWith("quebrado")) throw new Error("NXDOMAIN")
                return ["192.0.2.50", "192.0.2.51"]
            },
        )
        await carriers.refresh()
        expect(carriers.has("192.0.2.51")).toBe(true)
        expect(carriers.names("192.0.2.50")).toEqual(["op.example.com"])
        expect(carriers.has("192.0.2.10")).toBe(true)
    })
})

describe("createCarriers com falha ao ler hosts", () => {
    test("mantém os IPs do sip show peers", async () => {
        const carriers = createCarriers(
            async () => PEERS,
            async () => {
                throw new Error("db fora")
            },
        )
        await carriers.refresh()
        expect(carriers.has("192.0.2.10")).toBe(true)
    })
})

describe("createCarriers com DNS instável", () => {
    test("host que falha mantém o último IP conhecido", async () => {
        let fail = false
        const carriers = createCarriers(
            async () => PEERS,
            async () => ["op.example.com"],
            async () => {
                if (fail) throw new Error("timeout")
                return ["192.0.2.50"]
            },
        )
        await carriers.refresh()
        fail = true
        await carriers.refresh()
        expect(carriers.has("192.0.2.50")).toBe(true)
    })

    test("banco fora mantém os IPs dos hosts anteriores", async () => {
        let down = false
        const carriers = createCarriers(
            async () => PEERS,
            async () => {
                if (down) throw new Error("db fora")
                return ["op.example.com"]
            },
            async () => ["192.0.2.50"],
        )
        await carriers.refresh()
        down = true
        await carriers.refresh()
        expect(carriers.has("192.0.2.50")).toBe(true)
    })

    test("host removido do banco deixa de valer", async () => {
        let hosts = ["op.example.com"]
        const carriers = createCarriers(
            async () => PEERS,
            async () => hosts,
            async () => ["192.0.2.50"],
        )
        await carriers.refresh()
        hosts = []
        await carriers.refresh()
        expect(carriers.has("192.0.2.50")).toBe(false)
    })
})
