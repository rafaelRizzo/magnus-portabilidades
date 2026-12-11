// Testes do /configurar: DID, empresa, destino e senha aleatória.
import { describe, expect, test } from "bun:test"
import {
    generateSecret,
    parseCompany,
    parseConfigureDid,
    parseDestination,
    sipContext,
} from "../configure"
import { describeConfigured, describeConfigurePreview } from "../format"

describe("parseConfigureDid", () => {
    test.each(["551133334444", "5511933334444", "558004741717"])(
        "aceita %s",
        (did) => {
            expect(parseConfigureDid(did)).toBe(did)
        },
    )
    test.each([
        "1133334444",
        "55113333444",
        "55113333444455",
        "+551133334444",
        "55113333444a",
        "5511%",
        "5508004741717",
        "55800474171",
        "5580047417171",
    ])("rejeita %s", (did) => {
        expect(parseConfigureDid(did)).toBeNull()
    })
})

describe("parseCompany", () => {
    test("id do autocomplete vira empresa existente", () => {
        expect(parseCompany("id:42")).toEqual({ kind: "existing", id: 42 })
    })
    test("texto solto vira busca, vazio é inválido e new: não cria nada", () => {
        expect(parseCompany("exemplo")).toEqual({
            kind: "text",
            text: "exemplo",
        })
        expect(parseCompany("new:Empresa")).toEqual({
            kind: "text",
            text: "new:Empresa",
        })
        expect(parseCompany("  ")).toBeNull()
    })
})

describe("parseDestination", () => {
    test("conta SIP e IP", () => {
        expect(parseDestination("sip")).toEqual({ kind: "sip" })
        expect(parseDestination("ip:192.0.2.10")).toEqual({
            kind: "ip",
            ip: "192.0.2.10",
        })
        expect(parseDestination("192.0.2.10")).toEqual({
            kind: "ip",
            ip: "192.0.2.10",
        })
    })
    test("conta SIP escolhida na lista", () => {
        expect(parseDestination("sip:551120501120ADRIAN")).toEqual({
            kind: "account",
            name: "551120501120ADRIAN",
        })
        expect(parseDestination("sip:a b")).toBeNull()
        expect(parseDestination("sip:")).toBeNull()
    })
    test("rejeita lixo", () => {
        expect(parseDestination("999.1.1.1")).toBeNull()
        expect(parseDestination("exemplo.com")).toBeNull()
        expect(parseDestination("")).toBeNull()
    })
})

describe("generateSecret", () => {
    test("16 caracteres sem símbolos nem confundíveis, diferente a cada vez", () => {
        const a = generateSecret()
        expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]{16}$/)
        expect(generateSecret()).not.toBe(a)
    })
})

describe("sipContext", () => {
    test("Dial da conta no formato do Magnus", () => {
        expect(sipContext("551120501120")).toBe(
            "exten => _X.,1,Dial(SIP/551120501120/${EXTEN})",
        )
    })
})

describe("cards do /configurar", () => {
    const plan = {
        did: "551133334444",
        company: "10001 ACME",
        destination: "IP 192.0.2.10",
        activate: true,
        newDid: false,
    }
    test("confirmação mostra a empresa e o dist quando existe", () => {
        const withDist = describeConfigurePreview({
            ...plan,
            dist: "DIST-EXEMPLO",
        })
        expect(withDist).toContain("10001 ACME")
        expect(withDist).toContain("DIST-EXEMPLO")
        expect(describeConfigurePreview({ ...plan, dist: null })).not.toContain(
            "Dist",
        )
    })
    test("resultado mostra empresa com nome e o dist", () => {
        const done = {
            did: plan.did,
            didCreated: false,
            company: plan.company,
            dist: "DIST-EXEMPLO",
            destination: { kind: "ip", ip: "192.0.2.10" } as const,
        }
        const card = describeConfigured(done, "123", 0)
        expect(card).toContain("10001 ACME")
        expect(card).toContain("DIST-EXEMPLO")
        expect(
            describeConfigured({ ...done, dist: null }, "123", 0),
        ).not.toContain("Dist")
    })
    test("resultado mostra se o Asterisk recarregou a conta nova", () => {
        const done = {
            did: plan.did,
            didCreated: false,
            company: plan.company,
            destination: { kind: "ip", ip: "192.0.2.10" } as const,
        }
        expect(describeConfigured(done, "123", 0)).not.toContain("Asterisk")
        expect(
            describeConfigured({ ...done, asterisk: true }, "123", 0),
        ).toContain("recarregado")
        expect(
            describeConfigured({ ...done, asterisk: false }, "123", 0),
        ).toContain("reload falhou")
    })
})
