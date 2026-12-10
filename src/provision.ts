// Escrita do /configurar no MySQL do Magnus: vincula um DID livre a uma empresa e cria o destino (conta SIP ou IP).
// Tudo numa transação, por id, com o DID e a empresa travados (FOR UPDATE). Não cria DID nem empresa.
import { SQL } from "bun"
import { type Destination, generateSecret } from "./configure"
import type { Db } from "./inactivate"
import { numberKey } from "./number"

// Erro com texto seguro para mostrar ao usuário: qualquer outro erro vira mensagem genérica
export class ProvisionError extends Error {}

export type FreeDid = { id: number; did: string; activated: boolean }
export type SipState = { id: number; ownerId: number | null } | null

export type ProvisionPreview =
    | { kind: "none" }
    | { kind: "many"; dids: string[] }
    | { kind: "busy"; did: string; owner: string | null }
    | { kind: "ready"; target: FreeDid; sip: SipState }

export type Provisioned = {
    did: string
    company: string
    destination: Destination
    // secret só existe quando a conta SIP foi criada agora
    sip?: { name: string; created: boolean; secret?: string }
}

const toId = (value: unknown) => (value == null ? null : Number(value))

export const buildProvisioner = (db: Db) => {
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
            if (matches.length === 0) return { kind: "none" }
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
            const [sip] = await db`
                SELECT id, id_user FROM pkg_sip WHERE name = ${digits} LIMIT 1`
            return {
                kind: "ready",
                target: {
                    id: Number(only.id),
                    did,
                    activated: Number(only.activated) === 1,
                },
                sip: sip
                    ? { id: Number(sip.id), ownerId: toId(sip.id_user) }
                    : null,
            }
        },

        // Cria a conta SIP (se for o destino e não existir), liga o DID à empresa, abre o uso e grava o destino
        async run(
            target: FreeDid,
            companyId: number,
            destination: Destination,
            sipName: string,
        ): Promise<Provisioned> {
            if (!Number.isInteger(target.id) || target.id <= 0) {
                throw new ProvisionError("DID inválido.")
            }
            return db.begin(async (tx) => {
                const [did] = await tx`
                    SELECT id, did, id_user, reserved FROM pkg_did WHERE id = ${target.id} FOR UPDATE`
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

                let sip: Provisioned["sip"]
                let sipId: number | null = null
                if (destination.kind === "sip") {
                    const [existing] = await tx`
                        SELECT id, id_user FROM pkg_sip WHERE name = ${sipName} LIMIT 1 FOR UPDATE`
                    if (existing) {
                        // Conta de outra empresa nunca é reaproveitada
                        if (toId(existing.id_user) !== companyId) {
                            throw new ProvisionError(
                                `Já existe uma conta SIP ${sipName} de outra empresa. Nada foi alterado.`,
                            )
                        }
                        sipId = Number(existing.id)
                        sip = { name: sipName, created: false }
                    } else {
                        const secret = generateSecret()
                        // shortcut: só as colunas que a tela do Magnus preenche à mão, o resto vem do default da tabela. Conferir com uma conta criada pela tela.
                        await tx`
                            INSERT INTO pkg_sip (id_user, name, accountcode, defaultuser, secret, callerid, host, context)
                            VALUES (${companyId}, ${sipName}, ${username}, ${sipName}, ${secret}, ${sipName}, 'dynamic', 'billing')`
                        const [created] = await tx`
                            SELECT id FROM pkg_sip WHERE name = ${sipName} AND id_user = ${companyId} LIMIT 1`
                        if (!created) {
                            throw new ProvisionError(
                                "Não foi possível criar a conta SIP. Nada foi alterado.",
                            )
                        }
                        sipId = Number(created.id)
                        sip = { name: sipName, created: true, secret }
                    }
                }

                const linked = await tx`
                    UPDATE pkg_did SET id_user = ${companyId}, reserved = 1, activated = 1
                    WHERE id = ${target.id} AND id_user IS NULL LIMIT 1`
                if (linked.affectedRows !== 1) {
                    throw new ProvisionError(
                        "Não foi possível atualizar o DID. Nada foi alterado.",
                    )
                }
                await tx`
                    INSERT INTO pkg_did_use (id_user, id_did, reservationdate, status, month_payed)
                    VALUES (${companyId}, ${target.id}, NOW(), 1, 0)`
                // voip_call 1 = Conta SIP (id_sip), 11 = IP (destination), como o describeDestination lê
                await tx`
                    INSERT INTO pkg_did_destination (id_user, id_did, id_sip, voip_call, destination, priority, activated)
                    VALUES (${companyId}, ${target.id}, ${sipId}, ${destination.kind === "sip" ? 1 : 11}, ${destination.kind === "ip" ? destination.ip : ""}, 0, 1)`

                return {
                    did: target.did,
                    company: username,
                    destination,
                    ...(sip ? { sip } : {}),
                }
            })
        },
    }
}

export type Provisioner = ReturnType<typeof buildProvisioner>

// foundRows: sem isso o MySQL conta só linhas que mudaram, e o UPDATE reportaria 0 e desfaria tudo
export const createProvisioner = (url: string) =>
    buildProvisioner(new SQL(url, { foundRows: true }) as unknown as Db)
