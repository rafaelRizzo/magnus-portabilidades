// Testes do limitador de releitura sob demanda: intervalo global, descanso por IP e uma releitura por vez.
import { describe, expect, test } from "bun:test"
import { createRefresher } from "../refresher"

const setup = () => {
    let calls = 0
    let done = 0
    const refresher = createRefresher({
        refresh: async () => {
            calls++
        },
        onDone: () => {
            done++
        },
    })
    return { refresher, calls: () => calls, done: () => done }
}

describe("createRefresher", () => {
    test("IP desconhecido dispara releitura e depois reavalia os pendentes", async () => {
        const t = setup()
        await t.refresher.notifyUnknown("192.0.2.1", 100_000)
        expect(t.calls()).toBe(1)
        expect(t.done()).toBe(1)
    })

    test("mesmo IP dentro do descanso não repete", async () => {
        const t = setup()
        await t.refresher.notifyUnknown("192.0.2.1", 100_000)
        await t.refresher.notifyUnknown("192.0.2.1", 400_000)
        expect(t.calls()).toBe(1)
        await t.refresher.notifyUnknown("192.0.2.1", 800_000)
        expect(t.calls()).toBe(2)
    })

    test("IPs diferentes respeitam o intervalo mínimo global", async () => {
        const t = setup()
        await t.refresher.notifyUnknown("192.0.2.1", 100_000)
        await t.refresher.notifyUnknown("192.0.2.2", 105_000)
        expect(t.calls()).toBe(1)
        await t.refresher.notifyUnknown("192.0.2.2", 116_000)
        expect(t.calls()).toBe(2)
    })

    test("run simultâneo reaproveita a releitura em andamento", async () => {
        const t = setup()
        await Promise.all([t.refresher.run(), t.refresher.run()])
        expect(t.calls()).toBe(1)
    })

    test("falha na releitura não propaga", async () => {
        const refresher = createRefresher({
            refresh: async () => {
                throw new Error("db fora")
            },
            onDone: () => {},
        })
        await expect(refresher.run()).resolves.toBeUndefined()
    })
})
