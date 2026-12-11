// Entrada do /configurar: valida DID, empresa e destino e consulta empresas e contas SIP no Magnus (somente leitura).
import { randomBytes } from "node:crypto"
import { isIPv4 } from "node:net"
import { SQL } from "bun"
import { createTtlCache } from "./cache"

export type Company = {
    id: number
    username: string
    name: string | null
    dist: string | null
}

export type Companies = {
    // Até MAX_CHOICES empresas que casam com o texto, sempre direto do banco (usada para validar o que foi escolhido)
    search: (text: string) => Promise<Company[]>
    // Mesma busca com cache de alguns minutos, só para a lista do autocomplete
    suggest: (text: string) => Promise<Company[]>
    byId: (id: number) => Promise<Company | null>
    // Contas SIP da empresa cujo nome contém o texto (até MAX_SIP_CHOICES)
    sipAccounts: (companyId: number, text: string) => Promise<string[]>
}

// Opções de empresa no autocomplete do Discord (o máximo do Discord é 25)
export const MAX_CHOICES = 24

// Contas SIP listadas no autocomplete do destino (sobram vagas depois das 2 opções fixas)
export const MAX_SIP_CHOICES = 22

export type CompanyChoice =
    | { kind: "existing"; id: number }
    | { kind: "text"; text: string }

// sip: conta com o nome do DID (usa se existir, senão cria). account: conta existente da empresa, escolhida na lista.
export type Destination =
    | { kind: "ip"; ip: string }
    | { kind: "sip" }
    | { kind: "account"; name: string }

const SECRET_ALPHABET =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"

// DID aceito no /configurar, e que é o nome da conta SIP: 55 + DDD + número (12 ou 13 dígitos) ou 0800 como 55 + 800 + 7 dígitos (12).
// Mesmo padrão no JS e no REGEXP do MySQL (só [0-9], grupo e alternância).
export const DID_PATTERN = "^55([1-9][0-9][2-9][0-9]{7,8}|800[0-9]{7})$"
const DID_REGEX = new RegExp(DID_PATTERN)
export const parseConfigureDid = (raw: string) =>
    DID_REGEX.test(raw) ? raw : null

// Valor do autocomplete: `id:N` empresa existente. Texto solto vira busca exata na hora de enviar. O bot não cria empresa.
export const parseCompany = (raw: string): CompanyChoice | null => {
    const value = raw.trim()
    const existing = /^id:(\d{1,10})$/.exec(value)
    if (existing) return { kind: "existing", id: Number(existing[1]) }
    return value ? { kind: "text", text: value } : null
}

// `sip` = conta SIP com o nome do DID (usa se existir, senão cria). `sip:nome` = conta existente. IPv4 solto ou `ip:x.x.x.x` = destino por IP.
export const parseDestination = (raw: string): Destination | null => {
    const value = raw.trim()
    if (value.toLowerCase() === "sip") return { kind: "sip" }
    const account = /^sip:([A-Za-z0-9._-]{1,80})$/i.exec(value)
    if (account) return { kind: "account", name: account[1] as string }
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
    dist: string | null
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
    dist: r.dist?.trim() || null,
})

// 5 min: empresa ativa muda pouco, e a escolha é conferida de novo no banco (byId) antes de gravar
const SUGGEST_CACHE_MS = 5 * 60_000

export const createCompanies = (
    url: string,
    { cacheMs = SUGGEST_CACHE_MS }: { cacheMs?: number } = {},
): Companies => {
    const sql = new SQL(url)
    const cache = createTtlCache<Company[]>(cacheMs)
    const companies: Companies = {
        // Só empresas ativas (pkg_user.active = 1). Sem texto, as primeiras em ordem alfabética.
        search: async (text) => {
            const like = `%${escapeLike(text.trim())}%`
            const rows: UserRow[] = await sql`
                SELECT id, username, firstname, lastname, company_name, dist
                FROM pkg_user
                WHERE active = 1 AND (username LIKE ${like} OR company_name LIKE ${like} OR firstname LIKE ${like} OR lastname LIKE ${like})
                ORDER BY company_name, username
                LIMIT ${MAX_CHOICES}`
            return rows.map(toCompany)
        },
        suggest: (text) =>
            cache.get(text.trim().toLowerCase(), () => companies.search(text)),
        sipAccounts: async (companyId, text) => {
            const rows: { name: string }[] = await sql`
                SELECT name FROM pkg_sip
                WHERE id_user = ${companyId} AND name LIKE ${`%${escapeLike(text.trim())}%`}
                ORDER BY (name = ${text.trim()}) DESC, name
                LIMIT ${MAX_SIP_CHOICES}`
            return rows.map((r) => String(r.name))
        },
        byId: async (id) => {
            const rows: UserRow[] = await sql`
                SELECT id, username, firstname, lastname, company_name, dist
                FROM pkg_user
                WHERE id = ${id} AND active = 1
                LIMIT 1`
            return rows[0] ? toCompany(rows[0]) : null
        },
    }
    return companies
}
