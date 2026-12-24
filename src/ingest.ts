// Liga parser, filtro de operadora e normalização do número ao buffer: recebe linhas do tcpdump.
import type { InviteBuffer } from "./buffer"
import { numberKey } from "./number"
import { createInviteParser, type ParsedInvite } from "./parse"

// INVITE de IP ainda desconhecido espera a próxima leitura das operadoras (a cada 60 s): 3 min cobrem uma releitura perdida.
// O teto protege a memória contra flood de INVITEs de clientes, que também caem aqui.
const PENDING_TTL_MS = 3 * 60_000
const PENDING_MAX = 2_000

export const createIngest = (
    buffer: InviteBuffer,
    carriers: { has(ip: string): boolean },
    onUnknownIp?: (ip: string) => void,
    debug?: (line: string) => void,
    regenerated?: { target(key: string): string | undefined },
) => {
    // Map mantém ordem de inserção: o mais antigo fica na frente e sai primeiro
    const pending = new Map<string, { invite: ParsedInvite; at: number }>()

    const accept = (invite: ParsedInvite) => {
        const key = numberKey(invite.called)
        if (!key) return
        const at = Date.now()
        buffer.add({ ...invite, key, at })
        // Regenerado: a ligação vale também para o 0800 que ele atende
        const target = regenerated?.target(key)
        if (target) buffer.add({ ...invite, key: target, at })
    }

    const feed = createInviteParser((invite) => {
        debug?.(
            `INVITE origem=${invite.srcIp} chamado=${invite.called} chave=${numberKey(invite.called)} operadora=${carriers.has(invite.srcIp)}`,
        )
        // INVITE de cliente não prova entrega: só conta o que vem de IP de operadora
        if (carriers.has(invite.srcIp)) return accept(invite)
        pending.delete(invite.callId)
        pending.set(invite.callId, { invite, at: Date.now() })
        if (pending.size > PENDING_MAX)
            pending.delete(pending.keys().next().value as string)
        // Pede releitura imediata: o IP pode ser de um domínio de trunk que ainda não foi resolvido
        onUnknownIp?.(invite.srcIp)
    })

    // Chamar após cada leitura das operadoras: recupera INVITEs que chegaram antes do IP entrar na lista
    const recheck = (now = Date.now()) => {
        for (const [callId, { invite, at }] of pending) {
            if (now - at > PENDING_TTL_MS) pending.delete(callId)
            else if (carriers.has(invite.srcIp)) {
                pending.delete(callId)
                accept(invite)
            }
        }
    }

    return Object.assign(feed, { recheck })
}
