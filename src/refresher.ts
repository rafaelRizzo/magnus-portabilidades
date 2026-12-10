// Releitura das operadoras: periódica e sob demanda, sem rodar duas ao mesmo tempo e sem martelar banco e DNS.
// O INVITE de cliente também cai aqui, então há um intervalo mínimo global e um descanso longo por IP:
// IP que continua fora da lista após a releitura não é tentado de novo por 10 min (a releitura de 60 s ainda o pega se entrar).
export const createRefresher = (opts: {
    refresh: () => Promise<void>
    onDone: () => void
    minGapMs?: number
    ipCooldownMs?: number
    maxIps?: number
}) => {
    const {
        minGapMs = 15_000,
        ipCooldownMs = 10 * 60_000,
        maxIps = 5_000,
    } = opts
    let inflight: Promise<void> | null = null
    let lastStart = 0
    // Map mantém ordem de inserção: o IP mais antigo sai primeiro ao estourar o teto
    const tried = new Map<string, number>()

    const run = (now = Date.now()) => {
        if (inflight) return inflight
        lastStart = now
        inflight = opts
            .refresh()
            .then(opts.onDone)
            .catch((error) =>
                console.error(
                    "Falha ao reler as operadoras, mantendo a lista anterior:",
                    error,
                ),
            )
            .finally(() => {
                inflight = null
            })
        return inflight
    }

    return {
        run,
        // IP fora da lista: tenta uma releitura imediata, no máximo uma por IP a cada ipCooldownMs
        notifyUnknown(ip: string, now = Date.now()) {
            const last = tried.get(ip)
            if (last !== undefined && now - last < ipCooldownMs) return
            if (inflight || now - lastStart < minGapMs) return
            tried.delete(ip)
            tried.set(ip, now)
            if (tried.size > maxIps)
                tried.delete(tried.keys().next().value as string)
            return run(now)
        },
    }
}
