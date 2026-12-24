// Monta o texto da resposta do bot: ligação, tronco, cliente e destino no Magnus.
import type { InviteEvent } from "./buffer"
import type { Destination } from "./configure"
import { erasableSips, type Target } from "./inactivate"
import type { DidInfo, SipAccount } from "./magnus"
import { numberKey } from "./number"

// Cores do embed em RGB (o Discord não aceita oklch): oklch(63.7% 0.237 25.331), (70.5% 0.213 47.604), (69.6% 0.17 162.48)
const COLORS = { red: 0xfb2c36, orange: 0xff6900, green: 0x00bc7d }

// Vermelho: DID desativado. Laranja: sem destino, conta SIP sem callerid ou DID fora do Magnus. Verde: tudo certo ou Magnus indisponível.
export const inviteColor = (did: DidInfo | null | undefined) => {
    if (did && !did.activated) return COLORS.red
    if (
        did === null ||
        (did &&
            (did.destinations.length === 0 ||
                did.sipAccounts.some((a) => !a.callerid)))
    ) {
        return COLORS.orange
    }
    return COLORS.green
}

// Campos do pacote SIP e do Magnus (clientes editam o próprio nome) são não confiáveis:
// uma linha só (sem quebra para forjar título ou subtexto), markdown escapado e tamanho limitado
const escapeMarkdown = (text: string, max = 64) =>
    text
        .replace(/\s+/g, " ")
        .slice(0, max)
        .replace(/[\\*_~`|>[\]()<@:#]/g, "\\$&")

// Uma linha por campo: rótulo em negrito e valor
const row = (label: string, value: string) => `**${label}:** ${value}`

// did: undefined = Magnus indisponível, null = DID não cadastrado, objeto = cadastrado
export const describeInvite = (
    event: InviteEvent,
    trunks: string[] | undefined,
    did: DidInfo | null | undefined,
) => {
    const lines = [
        row(
            "Ligação",
            `${escapeMarkdown(event.from)} → ${escapeMarkdown(event.called)}`,
        ),
        // Chegou por outro número: o dialplan converte o regenerado no 0800 consultado
        ...(numberKey(event.called) !== event.key
            ? [
                  row(
                      "Regenerado",
                      `${escapeMarkdown(event.called)} → ${escapeMarkdown(event.key)}`,
                  ),
              ]
            : []),
        row(
            "Tronco",
            `${trunks?.map((t) => escapeMarkdown(t)).join(", ") ?? "desconhecido"} (${escapeMarkdown(event.srcIp)})`,
        ),
    ]

    if (did === null) {
        lines.push(row("Cliente", "DID ainda não cadastrado no Magnus"))
    } else if (did) {
        lines.push(
            row(
                "Cliente",
                did.owner ? escapeMarkdown(did.owner, 128) : "DID sem cliente",
            ),
        )
        if (did.dist) lines.push(row("Dist", escapeMarkdown(did.dist, 100)))
        if (did.userStatus)
            lines.push(row("Status", escapeMarkdown(did.userStatus)))
        lines.push(
            row(
                "Destino",
                did.destinations.length
                    ? did.destinations
                          .map((d) => escapeMarkdown(d, 128))
                          .join(", ")
                    : "sem destino configurado",
            ),
        )
        if (!did.activated)
            lines.push(row("Atenção", "DID desativado no Magnus"))
    }

    return lines.join("\n")
}

// Rodapé em subtexto: Call-ID e hora relativa
export const describeFooter = (event: InviteEvent) => {
    const ts = Math.floor(event.at / 1000)
    return `-# Call-ID \`${event.callId.slice(0, 128).replaceAll("`", "")}\` · <t:${ts}:T> (<t:${ts}:R>)`
}

// A senha nunca vai para o canal: só o usuário, e a senha sai pelo botão em resposta efêmera
export const describeLogin = (account: SipAccount) => {
    const user = account.username
        .replace(/\s+/g, " ")
        .slice(0, 64)
        .replaceAll("`", "")
    const cid = account.callerid
        ? `-# Callerid ${escapeMarkdown(account.callerid)}`
        : "**Sem callerid na conta SIP**"
    return `**Usuário**\n\`\`\`\n${user}\n\`\`\`\n**Senha**\n\`\`\`\nOculta. Use o botão Copiar dados.\n\`\`\`\n${cid}`
}

// Texto para colar no softphone: uma linha por dado. Vai só na resposta efêmera, nunca no canal.
export const describeCredentials = (
    did: DidInfo,
    account: SipAccount,
    host: string,
) =>
    [
        `Dados da linha: ${did.did}`,
        `Usuário: ${account.username}`,
        `Senha: ${account.secret}`,
        `Host: ${host}`,
    ].join("\n")

// Dados da conta SIP recém-criada pelo /configurar, só na resposta efêmera
export const describeNewLogin = (
    did: string,
    username: string,
    secret: string,
    host: string,
) =>
    [
        `Dados da linha: ${did}`,
        `Usuário: ${username}`,
        `Senha: ${secret}`,
        `Host: ${host}`,
    ].join("\n")

const describeState = (target: Target) =>
    `${target.activated ? "Ativo" : "Inativo"}, ${target.reserved ? "reservado" : "não reservado"}`

const describeTarget = (target: Target, suffix = "") => [
    row(
        `Cliente${suffix}`,
        target.owner ? escapeMarkdown(target.owner, 128) : "sem cliente",
    ),
    row(`Estado${suffix}`, describeState(target)),
    row(
        `Destinos${suffix}`,
        target.destinations.length
            ? target.destinations.map((d) => escapeMarkdown(d, 128)).join(", ")
            : "nenhum",
    ),
]

const names = (list: string[]) =>
    list.map((n) => escapeMarkdown(n, 64)).join(", ")

// Conta SIP com nome igual ao número só é apagada se quem pediu escolher; as outras sempre ficam
const describeSipPlan = (target: Target) => {
    const erase = erasableSips(target)
    const keep = target.sips.filter((s) => !erase.includes(s))
    return [
        ...(erase.length
            ? [
                  row("Conta SIP vinculada", names(erase.map((s) => s.name))),
                  "-# Escolha abaixo se a conta SIP também será apagada. Apagar não tem volta: a senha se perde.",
              ]
            : []),
        ...(keep.length
            ? [
                  row(
                      "Conta SIP mantida",
                      `${names(keep.map((s) => s.name))} (nome diferente do número)`,
                  ),
              ]
            : []),
    ]
}

// Pedido de confirmação: mostra o DID exato que será alterado e o que será perdido
export const describeInactivationPreview = (target: Target, reason: string) =>
    [
        ...describeTarget(target),
        row("Motivo", escapeMarkdown(reason, 200)),
        ...describeSipPlan(target),
        "-# Vai apagar os destinos, tirar o cliente, deixar não reservado e inativar. O bot não desfaz.",
    ].join("\n")

export const describeActivationPreview = (target: Target, reason: string) =>
    [
        ...describeTarget(target),
        row("Motivo", escapeMarkdown(reason, 200)),
        "-# Só liga o flag ativo. Cliente, reserva e destinos continuam como estão.",
    ].join("\n")

// Vários DIDs casam com o número: nada é alterado e o usuário digita o número exato
export const describeAmbiguous = (dids: string[]) =>
    [
        "Mais de um DID casa com esse número. Nada foi alterado.",
        row("DIDs", dids.map((d) => escapeMarkdown(d)).join(", ")),
        "-# Digite o número exatamente como está guardado no Magnus.",
    ].join("\n")

// Linha do resultado: se o Asterisk recarregou depois da gravação (nada quando não se aplica)
const describeAsterisk = (applied: boolean | undefined) =>
    applied === undefined
        ? []
        : [
              row(
                  "Asterisk",
                  applied
                      ? "recarregado"
                      : "⚠ gravado no Magnus, mas o reload falhou: veja o log do serviço",
              ),
          ]

// Resultado que fica no canal: quem fez, quando e o que existia antes
export const describeInactivated = (
    target: Target & {
        deletedSips?: string[]
        keptSips?: string[]
        // true se o Asterisk recarregou, false se falhou, ausente se não se aplica
        asterisk?: boolean | undefined
    },
    userId: string,
    at: number,
    reason: string,
) => {
    const ts = Math.floor(at / 1000)
    return [
        row("Por", `<@${userId.replace(/\D/g, "")}>`),
        row("Motivo", escapeMarkdown(reason, 200)),
        ...describeTarget(target, " antes"),
        ...(target.deletedSips?.length
            ? [row("Conta SIP apagada", names(target.deletedSips))]
            : []),
        ...(target.keptSips?.length
            ? [row("Conta SIP mantida", names(target.keptSips))]
            : []),
        ...describeAsterisk(target.asterisk),
        `-# <t:${ts}:F> (<t:${ts}:R>)`,
    ].join("\n")
}

// Ativar mostra quem fez e o estado anterior, igual a inativar
export const describeActivated = describeInactivated

// Pedido de confirmação do /configurar: o que será feito com o DID, a empresa e o destino
export const describeConfigurePreview = (plan: {
    did: string
    company: string
    dist?: string | null
    destination: string
    activate: boolean
    newDid: boolean
}) =>
    [
        row(
            "DID",
            `${escapeMarkdown(plan.did)}${plan.newDid ? " (não existe no Magnus, será criado livre e ativo)" : ""}`,
        ),
        row("Empresa", escapeMarkdown(plan.company, 128)),
        ...(plan.dist ? [row("Dist", escapeMarkdown(plan.dist, 100))] : []),
        row("Destino", escapeMarkdown(plan.destination, 128)),
        `-# Vai ligar o DID à empresa, reservar${plan.activate ? ", ativar" : ""} e criar o destino. O bot não desfaz: para desfazer, use o /inativar.`,
    ].join("\n")

// Resultado que fica no canal. A senha nunca aparece aqui: vai numa mensagem efêmera.
export const describeConfigured = (
    done: {
        did: string
        didCreated: boolean
        company: string
        dist?: string | null
        destination: Destination
        sip?: { name: string; created: boolean } | undefined
        // Conta nova: true se o Asterisk recarregou, false se falhou, ausente se não se aplica
        asterisk?: boolean | undefined
    },
    userId: string,
    at: number,
) => {
    const ts = Math.floor(at / 1000)
    return [
        row("Por", `<@${userId.replace(/\D/g, "")}>`),
        row(
            "DID",
            `${escapeMarkdown(done.did)}${done.didCreated ? " (criado agora)" : ""}`,
        ),
        row("Empresa", escapeMarkdown(done.company, 128)),
        ...(done.dist ? [row("Dist", escapeMarkdown(done.dist, 100))] : []),
        row(
            "Destino",
            done.destination.kind === "ip"
                ? `IP ${escapeMarkdown(done.destination.ip)}`
                : `Contexto, Dial da conta SIP ${escapeMarkdown(done.sip?.name ?? "")} (${done.sip?.created ? "criada agora" : "já existia"})`,
        ),
        ...describeAsterisk(done.asterisk),
        `-# <t:${ts}:F> (<t:${ts}:R>)`,
    ].join("\n")
}
