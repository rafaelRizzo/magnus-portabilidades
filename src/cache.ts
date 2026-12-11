// Cache em memória com TTL para o autocomplete: o Discord consulta a cada tecla digitada.
// Nunca guarda falha, junta consultas iguais que ainda estão em andamento e limita o tamanho.
export type TtlCache<T> = {
    get: (key: string, load: () => Promise<T>) => Promise<T>
    clear: () => void
}

export const createTtlCache = <T>(
    ttlMs: number,
    max = 200,
    now: () => number = Date.now,
): TtlCache<T> => {
    const entries = new Map<string, { at: number; value: Promise<T> }>()
    return {
        get(key, load) {
            if (ttlMs <= 0) return load()
            const hit = entries.get(key)
            if (hit && now() - hit.at < ttlMs) return hit.value
            const value = load()
            entries.set(key, { at: now(), value })
            // Falha não fica guardada: a próxima tecla tenta de novo
            value.catch(() => {
                if (entries.get(key)?.value === value) entries.delete(key)
            })
            if (entries.size > max) {
                const oldest = entries.keys().next().value
                if (oldest !== undefined) entries.delete(oldest)
            }
            return value
        },
        clear: () => entries.clear(),
    }
}
