// Testes do /configurar: DID, empresa, destino e senha aleatória.
import { describe, expect, test } from "bun:test"
import {
    generateSecret,
    parseCompany,
    parseConfigureDid,
    parseDestination,
    sipContext,
} from "../configure"

describe("parseConfigureDid", () => {
    test.each(["551133334444", "5511933334444"])("aceita %s", (did) => {
        expect(parseConfigureDid(did)).toBe(did)
    })
    test.each([
        "1133334444",
        "55113333444",
        "55113333444455",
        "+551133334444",
        "55113333444a",
        "5511%",
    ])("rejeita %s", (did) => {
        expect(parseConfigureDid(did)).toBeNull()
    })
})

describe("parseCompany", () => {
    test("id do autocomplete vira empresa existente", () => {
        expect(parseCompany("id:42")).toEqual({ kind: "existing", id: 42 })
    })
    test("opção de aviso não é empresa", () => {
        expect(parseCompany("hint:more")).toEqual({ kind: "hint" })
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
