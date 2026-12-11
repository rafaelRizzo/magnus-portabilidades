// Escrita do /configurar no MySQL do Magnus: vincula um DID livre a uma empresa e cria o destino (conta SIP ou IP).
// Upsert do DID: se o número não existe, cria (nasce livre e ativo); se existe e está livre, usa. Nunca cria empresa.
// Tudo numa transação, por id, com o DID e a empresa travados (FOR UPDATE).
import { SQL } from "bun"
import { createTtlCache } from "./cache"
import {
    type Destination,
    DID_PATTERN,
    generateSecret,
    sipContext,
} from "./configure"
import type { Db } from "./inactivate"
import { numberKey } from "./number"

// Erro com texto seguro para mostrar ao usuário: qualquer outro erro vira mensagem genérica
export class ProvisionError extends Error {}

// id null = DID que ainda não existe no Magnus e será criado
export type DidTarget = { id: number | null; did: string; activated: boolean }
export type FreeDid = DidTarget & { id: number }
export type SipState = { id: number; ownerId: number | null } | null

export type ProvisionPreview =
    | { kind: "none" }
    | { kind: "many"; dids: string[] }
    | { kind: "busy"; did: string; owner: string | null }
    | { kind: "ready"; target: FreeDid; sip: SipState }
    | { kind: "new"; target: DidTarget; sip: SipState }

export type Provisioned = {
    did: string
    didCreated: boolean
    company: string
    destination: Destination
    // secret só existe quando a conta SIP foi criada agora
    sip?: { name: string; created: boolean; secret?: string }
}

// Padrão da conta SIP criada pelo bot, igual ao da tela do Magnus (abas Geral, NAT e Adicional). Os nomes são as colunas de pkg_sip.
// techprefix fica de fora de propósito: o Magnus usa strlen(techprefix) para decidir se compara o host em vez do nome, então gravar 0 ("0") deixa a conta sempre "unregistered" no grid.
// shortcut: nomes de coluna conferidos pelo bot no banco antes de gravar (veja missingColumns), mas não verificados contra o Magnus real.
export const SIP_TRUNK_GROUP = "SAIDA-PADRAO"
export const SIP_DEFAULTS = {
    disallow: "all",
    allow: "g729,gsm,opus,alaw,ulaw",
    host: "dynamic",
    videosupport: "yes",
    nat: "force_rport,comedia",
    directmedia: "no",
    qualify: "yes",
    context: "billing",
    dtmfmode: "RFC2833",
    insecure: "no",
    type: "friend",
    allowtransfer: "no",
    ringfalse: 0,
    calllimit: 0,
    record_call: 0,
} as const

// Colunas que o bot grava em pkg_sip, na ordem do INSERT (e do GRANT no README)
export const SIP_COLUMNS = [
    "id_user",
    "name",
    "accountcode",
    "defaultuser",
    "secret",
    "callerid",
    "id_trunk_group",
    ...Object.keys(SIP_DEFAULTS),
]

type Tx = Db & {
    unsafe: (query: string, params: unknown[]) => Promise<unknown>
}

const toId = (value: unknown) => (value == null ? null : Number(value))

// 30 s: um DID configurado ou inativado some ou aparece na lista logo, e a gravação sempre confere o DID de novo sob FOR UPDATE
const FREE_DIDS_CACHE_MS = 30_000

export const buildProvisioner = (
    db: Db,
    { didCacheMs = FREE_DIDS_CACHE_MS }: { didCacheMs?: number } = {},
) => {
    const freeCache = createTtlCache<string[]>(didCacheMs)
    return {
        // Exige exatamente 1 DID casando e ele livre (sem dono e não reservado)
        async preview(digits: string): Promise<ProvisionPreview> {
            const key = numberKey(digits)
            if (!key) return { kind: "none" }
            const rows = await db`
                SELECT d.id, d.did, d.activated, d.reserved, d.id_user, u.username
                FROM pkg_did d LEFT JOIN pkg_user u ON u.id = d.id_user
                WHERE d.did LIKE ${`%${key.slice(-8)}`}`
            const matches = rows.filter((r) => numberKey(String(r.did)) === key)
            const exact =
                matches.length > 1
                    ? matches.filter((r) => String(r.did).trim() === digits)
                    : matches
            const [only] = exact
            const sipOf = async (): Promise<SipState> => {
                const [sip] = await db`
                    SELECT id, id_user FROM pkg_sip WHERE name = ${digits} LIMIT 1`
                return sip
                    ? { id: Number(sip.id), ownerId: toId(sip.id_user) }
                    : null
            }
            if (matches.length === 0) {
                return {
                    kind: "new",
                    target: { id: null, did: digits, activated: true },
                    sip: await sipOf(),
                }
            }
            if (exact.length !== 1 || !only) {
                return {
                    kind: "many",
                    dids: matches.slice(0, 10).map((r) => String(r.did).trim()),
                }
            }
            const did = String(only.did).trim()
            if (only.id_user != null || Number(only.reserved) === 1) {
                return {
                    kind: "busy",
                    did,
                    owner: only.username ? String(only.username) : null,
                }
            }
            return {
                kind: "ready",
                target: {
                    id: Number(only.id),
                    did,
                    activated: Number(only.activated) === 1,
                },
                sip: await sipOf(),
            }
        },

        // Dados da conta SIP da empresa para o botão de copiar (conta nova ou já existente)
        async sipLogin(
            name: string,
            companyId: number,
        ): Promise<{ name: string; username: string; secret: string } | null> {
            const [row] = await db`
                SELECT name, defaultuser, secret FROM pkg_sip
                WHERE name = ${name} AND id_user = ${companyId} LIMIT 1`
            return row
                ? {
                      name: String(row.name),
                      username: String(row.defaultuser || row.name),
                      secret: String(row.secret ?? ""),
                  }
                : null
        },

        // DIDs livres (sem dono e não reservados) no formato aceito pelo /configurar (DID_PATTERN), para o autocomplete
        freeDids(text: string, limit: number): Promise<string[]> {
            const digits = text.replace(/\D/g, "")
            return freeCache.get(`${digits}|${limit}`, async () => {
                const rows = await db`
                    SELECT did FROM pkg_did
                    WHERE id_user IS NULL AND COALESCE(reserved, 0) = 0
                    AND did REGEXP ${DID_PATTERN} AND did LIKE ${`%${digits}%`}
                    ORDER BY did
                    LIMIT ${limit}`
                return rows.map((r) => String(r.did).trim())
            })
        },

        // Cria a conta SIP (se for o destino e não existir), liga o DID à empresa, abre o uso e grava o destino
        async run(
            target: DidTarget,
            companyId: number,
            destination: Destination,
            sipName: string,
        ): Promise<Provisioned> {
            if (
                target.id !== null &&
                (!Number.isInteger(target.id) || target.id <= 0)
            ) {
                throw new ProvisionError("DID inválido.")
            }
            const done = await db.begin(async (tx) => {
                let didId = target.id
                // DID novo: confere de novo que ninguém o criou desde a confirmação e cria livre e ativo
                if (didId === null) {
                    const key = numberKey(target.did)
                    const known = await tx`
                        SELECT did FROM pkg_did WHERE did LIKE ${`%${(key ?? target.did).slice(-8)}`}`
                    if (
                        !key ||
                        known.some((r) => numberKey(String(r.did)) === key)
                    ) {
                        throw new ProvisionError(
                            "O DID mudou desde a confirmação. Nada foi alterado, rode o comando de novo.",
                        )
                    }
                    await tx`INSERT INTO pkg_did (did, activated, reserved) VALUES (${target.did}, 1, 0)`
                    const [created] = await tx`
                        SELECT id FROM pkg_did WHERE did = ${target.did} LIMIT 1`
                    if (!created) {
                        throw new ProvisionError(
                            "Não foi possível criar o DID. Nada foi alterado.",
                        )
                    }
                    didId = Number(created.id)
                }
                const [did] = await tx`
                    SELECT id, did, id_user, reserved FROM pkg_did WHERE id = ${didId} FOR UPDATE`
                if (
                    !did ||
                    String(did.did).trim() !== target.did ||
                    did.id_user != null ||
                    Number(did.reserved) === 1
                ) {
                    throw new ProvisionError(
                        "O DID mudou desde a confirmação. Nada foi alterado, rode o comando de novo.",
                    )
                }
                const [company] = await tx`
                    SELECT id, username FROM pkg_user WHERE id = ${companyId} FOR UPDATE`
                if (!company) {
                    throw new ProvisionError(
                        "Empresa não encontrada. Nada foi alterado.",
                    )
                }
                const username = String(company.username)

                // Conta escolhida na lista, ou a que leva o nome do DID
                const accountName =
                    destination.kind === "account" ? destination.name : sipName
                let sip: Provisioned["sip"]
                if (destination.kind !== "ip") {
                    const [existing] = await tx`
                        SELECT id, id_user FROM pkg_sip WHERE name = ${accountName} LIMIT 1 FOR UPDATE`
                    if (existing) {
                        // Conta de outra empresa nunca é reaproveitada
                        if (toId(existing.id_user) !== companyId) {
                            throw new ProvisionError(
                                `Já existe uma conta SIP ${accountName} de outra empresa. Nada foi alterado.`,
                            )
                        }
                        sip = { name: accountName, created: false }
                    } else if (destination.kind === "account") {
                        throw new ProvisionError(
                            `Conta SIP ${accountName} não encontrada. Nada foi alterado.`,
                        )
                    } else {
                        const secret = generateSecret()
                        // Confere o schema antes: coluna que não existe aqui desfaz tudo em vez de criar conta fora do padrão
                        const columns = await tx`
                            SELECT COLUMN_NAME FROM information_schema.COLUMNS
                            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pkg_sip'`
                        const present = new Set(
                            columns.map((c) =>
                                String(c.COLUMN_NAME).toLowerCase(),
                            ),
                        )
                        const missing = SIP_COLUMNS.filter(
                            (c) => !present.has(c),
                        )
                        if (missing.length) {
                            throw new ProvisionError(
                                `Colunas ausentes em pkg_sip: ${missing.join(", ")}. Nada foi alterado.`,
                            )
                        }
                        const [group] = await tx`
                            SELECT id FROM pkg_trunk_group WHERE name = ${SIP_TRUNK_GROUP} LIMIT 1`
                        if (!group) {
                            throw new ProvisionError(
                                `Grupo de tronco ${SIP_TRUNK_GROUP} não encontrado. Nada foi alterado.`,
                            )
                        }
                        const values = [
                            companyId,
                            sipName,
                            username,
                            sipName,
                            secret,
                            sipName,
                            Number(group.id),
                            ...Object.values(SIP_DEFAULTS),
                        ]
                        // Nomes de coluna vêm de constantes do código, nunca de entrada do usuário
                        await (tx as unknown as Tx).unsafe(
                            `INSERT INTO pkg_sip (${SIP_COLUMNS.join(", ")}) VALUES (${SIP_COLUMNS.map(() => "?").join(", ")})`,
                            values,
                        )
                        sip = { name: sipName, created: true, secret }
                    }
                }

                const linked = await tx`
                    UPDATE pkg_did SET id_user = ${companyId}, reserved = 1, activated = 1
                    WHERE id = ${didId} AND id_user IS NULL LIMIT 1`
                if (linked.affectedRows !== 1) {
                    throw new ProvisionError(
                        "Não foi possível atualizar o DID. Nada foi alterado.",
                    )
                }
                await tx`
                    INSERT INTO pkg_did_use (id_user, id_did, reservationdate, status, month_payed)
                    VALUES (${companyId}, ${didId}, NOW(), 1, 0)`
                // voip_call 10 = Contexto (Dial da conta SIP), 11 = IP (destination), como o describeDestination lê
                await tx`
                    INSERT INTO pkg_did_destination (id_user, id_did, voip_call, destination, context, priority, activated)
                    VALUES (${companyId}, ${didId}, ${destination.kind === "ip" ? 11 : 10}, ${destination.kind === "ip" ? destination.ip : ""}, ${destination.kind === "ip" ? null : sipContext(accountName)}, 0, 1)`

                return {
                    did: target.did,
                    didCreated: target.id === null,
                    company: username,
                    destination,
                    ...(sip ? { sip } : {}),
                }
            })
            // O DID deixou de estar livre: a lista do autocomplete não deve mais oferecê-lo
            freeCache.clear()
            return done
        },
    }
}

export type Provisioner = ReturnType<typeof buildProvisioner>

// foundRows: sem isso o MySQL conta só linhas que mudaram, e o UPDATE reportaria 0 e desfaria tudo
export const createProvisioner = (
    url: string,
    options?: { didCacheMs?: number },
) =>
    buildProvisioner(
        new SQL(url, { foundRows: true }) as unknown as Db,
        options,
    )
