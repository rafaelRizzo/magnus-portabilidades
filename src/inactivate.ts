// Únicas escritas do projeto no MySQL do Magnus: inativar e ativar um DID.
// Inativar libera, desreserva, inativa e apaga a conta SIP ligada ao DID quando o nome dela é o próprio número e nenhum outro destino a usa. Ativar só liga o flag activated: nunca reserva nem devolve dono ou destinos.
// Tudo age por id, nunca por número.
import { SQL } from "bun"
import {
    type DestinationRow,
    describeDestination,
    describeOwner,
} from "./magnus"
import { numberKey } from "./number"

type Row = Record<string, unknown>
type Result = Row[] & { affectedRows: number }
export type Query = (
    strings: TemplateStringsArray,
    ...values: unknown[]
) => Promise<Result>
export type Db = Query & {
    begin: <T>(fn: (tx: Query) => Promise<T>) => Promise<T>
}

export type Target = {
    id: number
    did: string
    userId: number | null
    owner: string | null
    username: string | null
    activated: boolean
    reserved: boolean
    destinations: string[]
    sips: { id: number; name: string }[]
}

export type Inactivated = Target & {
    deletedSips: string[]
    keptSips: string[]
}

// Só a conta SIP com o nome igual ao número do DID é apagada: qualquer outra é de uso próprio do cliente
export const sipMatchesDid = (didNumber: string, sipName: string) =>
    numberKey(sipName) !== null && numberKey(sipName) === numberKey(didNumber)

// Contas SIP que o /inativar pode apagar (se quem pediu escolher): do dono, com o nome do número do DID
export const erasableSips = (target: Target) =>
    target.userId === null
        ? []
        : target.sips.filter((s) => sipMatchesDid(target.did, s.name))

export type Preview =
    | { kind: "none" }
    | { kind: "many"; dids: string[] }
    | { kind: "done"; target: Target }
    | { kind: "ready"; target: Target }

// Erro com texto seguro para mostrar ao usuário: qualquer outro erro vira mensagem genérica
export class InactivationError extends Error {}

const MIN_DIGITS = 10
const MAX_DIGITS = 14

// Só 0-9, de 10 a 14 dígitos. Roda no texto bruto, antes do numberKey, que descarta o que não é dígito
// e deixaria "5511%" ou "1' OR 1=1" passar como se fosse número limpo.
export const parseDidInput = (raw: string) => {
    if (raw.length < MIN_DIGITS || raw.length > MAX_DIGITS) return null
    for (const char of raw) if (char < "0" || char > "9") return null
    const key = numberKey(raw)
    return key ? { digits: raw, key } : null
}

// Motivo digitado por quem inativa: uma linha só, de 3 a 200 caracteres. Vai ao histórico do Magnus junto de quem executou.
export const cleanReason = (raw: string) => {
    const reason = raw.replace(/\s+/g, " ").trim()
    return reason.length >= 3 && reason.length <= 200 ? reason : null
}

// Contas SIP citadas no dialplan do destino Contexto: Dial(SIP/<conta>/...). É como o /configurar grava o destino de conta SIP.
const DIAL_ARGS = /Dial\(([^)]*)\)/gi
const SIP_PEER = /SIP\/([^/&,)\s]+)/gi
export const sipNamesInContext = (context: string | null | undefined) => [
    ...new Set(
        [...(context ?? "").matchAll(DIAL_ARGS)].flatMap((dial) =>
            [...(dial[1] ?? "").matchAll(SIP_PEER)].map((m) => m[1] as string),
        ),
    ),
]

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&")

const toId = (value: unknown) => (value == null ? null : Number(value))

const loadTarget = async (q: Query, row: Row): Promise<Target> => {
    const id = Number(row.id)
    const userId = toId(row.id_user)
    const user =
        userId === null
            ? undefined
            : (
                  await q`
                    SELECT username, firstname, lastname, company_name
                    FROM pkg_user WHERE id = ${userId}`
              )[0]
    const destinations = await q`
        SELECT dd.voip_call, dd.destination, dd.context, dd.id_sip, dd.id_ivr, dd.id_queue, s.name AS sip_name
        FROM pkg_did_destination dd
        LEFT JOIN pkg_sip s ON s.id = dd.id_sip
        WHERE dd.id_did = ${id}
        ORDER BY dd.priority`
    // Conta SIP por destino Conta SIP (id_sip) ou por Contexto com Dial(SIP/conta/...), sempre só do dono do DID
    const sips = new Map<number, { id: number; name: string }>()
    for (const d of destinations) {
        if (Number(d.voip_call) === 1 && d.id_sip != null) {
            sips.set(Number(d.id_sip), {
                id: Number(d.id_sip),
                name: String(d.sip_name ?? `#${d.id_sip}`),
            })
        } else if (Number(d.voip_call) === 10 && userId !== null) {
            for (const name of sipNamesInContext(d.context as string | null)) {
                const [sip] = await q`
                    SELECT id, name FROM pkg_sip WHERE name = ${name} AND id_user = ${userId} LIMIT 1`
                if (sip) {
                    sips.set(Number(sip.id), {
                        id: Number(sip.id),
                        name: String(sip.name),
                    })
                }
            }
        }
    }
    return {
        id,
        did: String(row.did).trim(),
        userId,
        owner: user
            ? describeOwner(user as Parameters<typeof describeOwner>[0])
            : null,
        username: user?.username ? String(user.username) : null,
        activated: Number(row.activated) === 1,
        reserved: Number(row.reserved) === 1,
        destinations: destinations.map((d) =>
            describeDestination(d as DestinationRow),
        ),
        sips: [...sips.values()],
    }
}

// Roda antes de abrir a transação: id inválido nem chega ao banco
const assertId = (id: number) => {
    if (!Number.isInteger(id) || id <= 0) {
        throw new InactivationError("DID inválido.")
    }
}

// Trava o DID pelo id e recusa se o número ou o dono mudaram desde a confirmação
const lockTarget = async (tx: Query, expected: Target): Promise<Target> => {
    const { id } = expected
    const [row] = await tx`
        SELECT id, did, activated, reserved, id_user
        FROM pkg_did WHERE id = ${id} FOR UPDATE`
    if (
        !row ||
        String(row.did).trim() !== expected.did ||
        toId(row.id_user) !== expected.userId
    ) {
        throw new InactivationError(
            "O DID mudou desde a confirmação. Nada foi alterado, rode o comando de novo.",
        )
    }
    return loadTarget(tx, row)
}

export const buildInactivator = (db: Db) => ({
    // Exige exatamente 1 candidato: a chave perde o 9º dígito (e o do meio de um 0800), então vários DIDs podem casar.
    // Com vários, só segue se o texto digitado for igual ao número guardado de um deles.
    async preview(key: string, digits: string): Promise<Preview> {
        const rows = await db`
            SELECT id, did, activated, reserved, id_user
            FROM pkg_did WHERE did LIKE ${`%${key.slice(-8)}`}`
        const matches = rows.filter((r) => numberKey(String(r.did)) === key)
        const exact =
            matches.length > 1
                ? matches.filter((r) => String(r.did).trim() === digits)
                : matches
        const [only] = exact
        if (matches.length === 0) return { kind: "none" }
        if (exact.length !== 1 || !only) {
            return {
                kind: "many",
                dids: matches.slice(0, 10).map((r) => String(r.did).trim()),
            }
        }
        const target = await loadTarget(db, only)
        const done =
            !target.activated &&
            !target.reserved &&
            target.userId === null &&
            target.destinations.length === 0
        return { kind: done ? "done" : "ready", target }
    },

    // Tudo numa transação: qualquer erro desfaz tudo. O alvo é o id confirmado, conferido de novo sob lock.
    async run(
        expected: Target,
        actor: string,
        reason: string,
        // Apagar a conta SIP é irreversível: só com a escolha explícita de quem pediu
        deleteSips = false,
    ): Promise<Inactivated> {
        const { id } = expected
        assertId(id)
        return db.begin(async (tx) => {
            const current = await lockTarget(tx, expected)

            // Sem dono não há uso nem histórico a fechar
            if (current.userId !== null) {
                const description =
                    `Inativado via Discord por ${actor}. Motivo: ${reason}`.slice(
                        0,
                        500,
                    )
                await tx`
                    INSERT INTO pkg_did_history (username, did, reservationdate, releasedate, month_payed, description)
                    SELECT ${current.username ?? String(current.userId)}, ${current.did},
                        COALESCE(MIN(reservationdate), NOW()), NOW(), COALESCE(MAX(month_payed), 0), ${description}
                    FROM pkg_did_use WHERE id_did = ${id} AND status = 1`
                await tx`
                    UPDATE pkg_did_use SET status = 0, releasedate = NOW()
                    WHERE id_did = ${id} AND status = 1`
            }
            await tx`DELETE FROM pkg_did_destination WHERE id_did = ${id}`
            const result = await tx`
                UPDATE pkg_did SET id_user = NULL, reserved = 0, activated = 0
                WHERE id = ${id} LIMIT 1`
            if (result.affectedRows !== 1) {
                throw new InactivationError(
                    "Não foi possível atualizar o DID. Nada foi alterado.",
                )
            }
            // Só depois de soltar os destinos: apaga a conta SIP do dono que nenhum outro destino usa
            const deletedSips: string[] = []
            const keptSips: string[] = []
            for (const sip of current.sips) {
                if (
                    !deleteSips ||
                    current.userId === null ||
                    !sipMatchesDid(current.did, sip.name)
                ) {
                    keptSips.push(sip.name)
                    continue
                }
                const gone = await tx`
                    DELETE FROM pkg_sip
                    WHERE id = ${sip.id} AND id_user = ${current.userId}
                    AND NOT EXISTS (SELECT 1 FROM pkg_did_destination WHERE id_sip = ${sip.id})
                    AND NOT EXISTS (SELECT 1 FROM pkg_did_destination WHERE voip_call = 10 AND context LIKE ${`%SIP/${escapeLike(sip.name)}/%`})
                    LIMIT 1`
                if (gone.affectedRows === 1) deletedSips.push(sip.name)
                else keptSips.push(sip.name)
            }
            return { ...current, deletedSips, keptSips }
        })
    },

    // Só liga o flag e deixa uma linha no histórico: dono, reserva e destinos ficam como estão. Ligado por outra pessoa entre o pedido e o clique também é recusado.
    async activate(
        expected: Target,
        actor: string,
        reason: string,
    ): Promise<Target> {
        assertId(expected.id)
        return db.begin(async (tx) => {
            const current = await lockTarget(tx, expected)
            if (current.activated) {
                throw new InactivationError(
                    "O DID já está ativo. Nada foi alterado.",
                )
            }
            // Sempre grava, com ou sem dono: o DID inativado costuma estar sem dono (username NULL)
            const description =
                `Ativado via Discord por ${actor}. Motivo: ${reason}`.slice(
                    0,
                    500,
                )
            await tx`
                INSERT INTO pkg_did_history (username, did, reservationdate, releasedate, month_payed, description)
                VALUES (${current.username}, ${current.did}, NOW(), NOW(), 0, ${description})`
            const result = await tx`
                UPDATE pkg_did SET activated = 1 WHERE id = ${current.id} LIMIT 1`
            if (result.affectedRows !== 1) {
                throw new InactivationError(
                    "Não foi possível atualizar o DID. Nada foi alterado.",
                )
            }
            return current
        })
    },
})

export type Inactivator = ReturnType<typeof buildInactivator>

// foundRows: sem isso o MySQL conta só linhas que mudaram, e um UPDATE sem mudança reportaria 0 e desfaria tudo
export const createInactivator = (url: string) =>
    buildInactivator(new SQL(url, { foundRows: true }) as unknown as Db)
