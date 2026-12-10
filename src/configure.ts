// Entrada do /configurar: valida DID, empresa e destino e consulta empresas e contas SIP no Magnus (somente leitura).
import { randomBytes } from "node:crypto"
import { isIPv4 } from "node:net"
import { SQL } from "bun"

export type Company = { id: number; username: string; name: string | null }

export type Companies = {
    search: (text: string) => Promise<Company[]>
    byId: (id: number) => Promise<Company | null>
}

export type CompanyChoice =
    | { kind: "existing"; id: number }
    | { kind: "text"; text: string }

export type Destination = { kind: "ip"; ip: string } | { kind: "sip" }

const SECRET_ALPHABET =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"

// 55 + DDD + número (10 ou 11 dígitos): 12 ou 13 dígitos no total, só 0-9. É o próprio nome da conta SIP.
export const parseConfigureDid = (raw: string) =>
    /^55[1-9]\d[2-9]\d{7,8}$/.test(raw) ? raw : null

// Valor do autocomplete: `id:N` empresa existente. Texto solto vira busca exata na hora de enviar. O bot não cria empresa.
export const parseCompany = (raw: string): CompanyChoice | null => {
    const value = raw.trim()
    const existing = /^id:(\d{1,10})$/.exec(value)
    if (existing) return { kind: "existing", id: Number(existing[1]) }
    return value ? { kind: "text", text: value } : null
}

// `sip` = conta SIP com o nome do DID (usa se existir, senão cria). IPv4 solto ou `ip:x.x.x.x` = destino por IP.
export const parseDestination = (raw: string): Destination | null => {
    const value = raw.trim()
    if (value.toLowerCase() === "sip") return { kind: "sip" }
    const ip = value.replace(/^ip:/i, "")
    return isIPv4(ip) ? { kind: "ip", ip } : null
}

// Destino de conta SIP no Magnus: tipo Contexto com o Dial da conta, como a tela do Magnus grava
export const sipContext = (name: string) =>
    `exten => _X.,1,Dial(SIP/${name}/\${EXTEN})`

// 16 caracteres sem símbolos nem letras confundíveis (0/O, 1/l/I), para ditar ou colar sem erro
export const generateSecret = (length = 16) => {
    // Descarta bytes acima do maior múltiplo do alfabeto: sem viés no sorteio
    const limit = 256 - (256 % SECRET_ALPHABET.length)
    let secret = ""
    while (secret.length < length) {
        for (const byte of randomBytes(length * 2)) {
            if (byte < limit && secret.length < length) {
                secret += SECRET_ALPHABET[byte % SECRET_ALPHABET.length]
            }
        }
    }
    return secret
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&")

type UserRow = {
    id: number
    username: string
    firstname: string | null
    lastname: string | null
    company_name: string | null
}

const toCompany = (r: UserRow): Company => ({
    id: Number(r.id),
    username: r.username,
    name:
        r.company_name?.trim() ||
        [...new Set([r.firstname, r.lastname].filter(Boolean))]
            .join(" ")
            .trim() ||
        null,
})

export const createCompanies = (url: string): Companies => {
    const sql = new SQL(url)
    return {
        // Até 25, o máximo de opções do Discord. Sem texto, as primeiras em ordem alfabética.
        search: async (text) => {
            const like = `%${escapeLike(text.trim())}%`
            const rows: UserRow[] = await sql`
                SELECT id, username, firstname, lastname, company_name
                FROM pkg_user
                WHERE username LIKE ${like} OR company_name LIKE ${like} OR firstname LIKE ${like} OR lastname LIKE ${like}
                ORDER BY company_name, username
                LIMIT 25`
            return rows.map(toCompany)
        },
        byId: async (id) => {
            const rows: UserRow[] = await sql`
                SELECT id, username, firstname, lastname, company_name
                FROM pkg_user
                WHERE id = ${id}
                LIMIT 1`
            return rows[0] ? toCompany(rows[0]) : null
        },
    }
}
