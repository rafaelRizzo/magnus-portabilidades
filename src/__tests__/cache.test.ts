import { describe, expect, test } from "bun:test"
import { createTtlCache } from "../cache"

const counter = () => {
    let calls = 0
    return { load: async () => ++calls, calls: () => calls }
}

describe("createTtlCache", () => {
    test("repete o valor dentro do TTL e recarrega depois", async () => {
        let t = 0
        const cache = createTtlCache<number>(1000, 10, () => t)
        const c = counter()
        expect(await cache.get("a", c.load)).toBe(1)
        t = 999
        expect(await cache.get("a", c.load)).toBe(1)
        t = 1000
        expect(await cache.get("a", c.load)).toBe(2)
    })
    test("chaves diferentes não se misturam", async () => {
        const cache = createTtlCache<number>(1000)
        const c = counter()
        expect(await cache.get("a", c.load)).toBe(1)
        expect(await cache.get("b", c.load)).toBe(2)
    })
    test("consultas iguais em andamento viram uma só", async () => {
        const cache = createTtlCache<number>(1000)
        const c = counter()
        const [x, y] = await Promise.all([
            cache.get("a", c.load),
            cache.get("a", c.load),
        ])
        expect([x, y, c.calls()]).toEqual([1, 1, 1])
    })
    test("falha não fica guardada", async () => {
        const cache = createTtlCache<number>(1000)
        await expect(
            cache.get("a", () => Promise.reject(new Error("db fora"))),
        ).rejects.toThrow("db fora")
        expect(await cache.get("a", async () => 7)).toBe(7)
    })
    test("clear descarta tudo", async () => {
        const cache = createTtlCache<number>(1000)
        const c = counter()
        await cache.get("a", c.load)
        cache.clear()
        expect(await cache.get("a", c.load)).toBe(2)
    })
    test("passando do máximo, sai a entrada mais antiga", async () => {
        const cache = createTtlCache<number>(1000, 2)
        const c = counter()
        await cache.get("a", c.load)
        await cache.get("b", c.load)
        await cache.get("c", c.load)
        expect(await cache.get("b", c.load)).toBe(2)
        expect(await cache.get("a", c.load)).toBe(4)
    })
    test("TTL 0 desliga o cache", async () => {
        const cache = createTtlCache<number>(0)
        const c = counter()
        await cache.get("a", c.load)
        expect(await cache.get("a", c.load)).toBe(2)
    })
})
