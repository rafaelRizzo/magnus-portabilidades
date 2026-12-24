// Bot Discord: /numero consulta a janela de INVITEs e espera uma ligação nova se preciso. /inativar libera e inativa um DID no Magnus.
import {
    ActionRowBuilder,
    ApplicationCommandOptionType,
    type AutocompleteInteraction,
    ButtonBuilder,
    type ButtonInteraction,
    ButtonStyle,
    type ChatInputCommandInteraction,
    Client,
    ComponentType,
    ContainerBuilder,
    Events,
    GatewayIntentBits,
    MessageFlags,
    SeparatorBuilder,
    TextDisplayBuilder,
} from "discord.js"
import type { ApplyPart, AsteriskApplier } from "./asterisk"
import type { InviteBuffer, InviteEvent } from "./buffer"
import {
    type Companies,
    parseCompany,
    parseConfigureDid,
    parseDestination,
} from "./configure"
import {
    describeActivated,
    describeActivationPreview,
    describeAmbiguous,
    describeConfigured,
    describeConfigurePreview,
    describeCredentials,
    describeFooter,
    describeInactivated,
    describeInactivationPreview,
    describeInvite,
    describeLogin,
    describeNewLogin,
    inviteColor,
} from "./format"
import {
    cleanReason,
    erasableSips,
    InactivationError,
    type Inactivator,
    parseDidInput,
} from "./inactivate"
import { AmbiguousDidError, type DidInfo, type MagnusLookup } from "./magnus"
import { numberKey } from "./number"
import { ProvisionError, type Provisioner } from "./provision"

const WAIT_MS = 120_000
const MAX_ACCOUNTS = 3
const CONFIRM_MS = 60_000
// Comandos que este bot registra: qualquer um deles em outro servidor ou no escopo global é lixo e sai na subida
const COMMAND_NAMES = new Set(["numero", "inativar", "ativar", "configurar"])
// Aceita também os ids antigos (user, pass) de mensagens já postadas: todos devolvem os dados juntos
const LOGIN_ID = /^login:(?:user|pass|data):(\d+):(\d+)$/
// Botão do /configurar: empresa e nome da conta SIP (o segredo nunca viaja no custom_id)
const SIP_LOGIN_ID = /^login:sip:(\d+):([\w.@-]{1,70})$/

// Toda edição da resposta é Components V2: a flag não sai depois de posta
const text = (content: string) => new TextDisplayBuilder().setContent(content)
const status = (content: string) => ({
    components: [text(content)],
    flags: MessageFlags.IsComponentsV2 as const,
})
const copyButton = (key: string, index: number) =>
    new ButtonBuilder()
        .setCustomId(`login:data:${key}:${index}`)
        .setLabel("Copiar dados")
        .setEmoji("📋")
        .setStyle(ButtonStyle.Secondary)

const sipCopyButton = (companyId: number, account: string) =>
    new ButtonBuilder()
        .setCustomId(`login:sip:${companyId}:${account}`)
        .setLabel("Copiar dados")
        .setEmoji("📋")
        .setStyle(ButtonStyle.Secondary)

type BotConfig = {
    token: string
    guildId: string
    allowedRoleId?: string | undefined
    allowedChannelId?: string | undefined
    carrierNames: (ip: string) => string[] | undefined
    magnus?: MagnusLookup | undefined
    // /inativar só existe com o Magnus configurado
    inactivator?: Inactivator | undefined
    // /configurar só existe com o Magnus configurado
    companies?: Companies | undefined
    provisioner?: Provisioner | undefined
    // Conta SIP e dialplan de DID só valem no Asterisk depois de regenerar os .conf do Magnus
    applyAsterisk?: AsteriskApplier | undefined
    sipHost: string
}

export const startBot = async (config: BotConfig, buffer: InviteBuffer) => {
    const client = new Client({
        intents: [GatewayIntentBits.Guilds],
        allowedMentions: { parse: [] },
    })

    // Falha no Magnus não derruba a resposta: o bot ainda diz que o número chegou
    const render = async (event: InviteEvent) => {
        let did: DidInfo | null | undefined
        let note = config.magnus
            ? ""
            : "\n**Magnus:** não configurado (falta MAGNUS_DB_URL)"
        try {
            did = config.magnus ? await config.magnus(event.key) : undefined
        } catch (error) {
            if (error instanceof AmbiguousDidError) {
                note = `\n**Magnus:** ${error.message}`
            } else {
                console.error("Falha ao consultar o Magnus:", error)
                note = "\n**Magnus:** consulta falhou, veja o log do serviço"
            }
        }
        const container = new ContainerBuilder()
            .setAccentColor(inviteColor(did))
            .addTextDisplayComponents(
                text(`## Número ${event.key} está conosco`),
            )
            .addSeparatorComponents(new SeparatorBuilder())
            .addTextDisplayComponents(
                text(
                    describeInvite(
                        event,
                        config.carrierNames(event.srcIp),
                        did,
                    ) + note,
                ),
            )
        for (const [i, account] of (did?.sipAccounts ?? [])
            .slice(0, MAX_ACCOUNTS)
            .entries()) {
            container
                .addSeparatorComponents(new SeparatorBuilder())
                .addTextDisplayComponents(text(describeLogin(account)))
                .addActionRowComponents(
                    new ActionRowBuilder<ButtonBuilder>().addComponents(
                        copyButton(event.key, i),
                    ),
                )
        }
        container
            .addSeparatorComponents(new SeparatorBuilder())
            .addTextDisplayComponents(text(describeFooter(event)))
        return {
            components: [container],
            flags: MessageFlags.IsComponentsV2 as const,
        }
    }

    // Comando antigo continua valendo onde foi registrado: remove os comandos do bot de qualquer outro servidor e do escopo global
    const removeStale = async <T extends { name: string }>(
        list: () => Promise<Map<string, T>>,
        remove: (command: T) => Promise<unknown>,
    ) => {
        for (const command of (await list()).values()) {
            if (COMMAND_NAMES.has(command.name)) await remove(command)
        }
    }

    const onReady = async (ready: Client<true>) => {
        await ready.application.commands.set(
            [
                {
                    name: "numero",
                    description: "Verifica se um número já está conosco",
                    options: [
                        {
                            name: "numero",
                            description: "Ex: 551133334444",
                            type: ApplicationCommandOptionType.String,
                            required: true,
                        },
                    ],
                },
                ...(config.inactivator
                    ? [
                          {
                              name: "inativar",
                              description:
                                  "Libera e inativa um DID no Magnus (um por vez)",
                              options: [
                                  {
                                      name: "numero",
                                      description:
                                          "Só dígitos, ex: 551133334444",
                                      type: ApplicationCommandOptionType.String as const,
                                      required: true,
                                      min_length: 10,
                                      max_length: 14,
                                  },
                                  {
                                      name: "motivo",
                                      description:
                                          "Quem pediu e por quê (vai para o histórico do Magnus)",
                                      type: ApplicationCommandOptionType.String as const,
                                      required: true,
                                      min_length: 3,
                                      max_length: 200,
                                  },
                              ],
                          },
                          {
                              name: "ativar",
                              description:
                                  "Ativa um DID inativo no Magnus (um por vez)",
                              options: [
                                  {
                                      name: "numero",
                                      description:
                                          "Só dígitos, ex: 551133334444",
                                      type: ApplicationCommandOptionType.String as const,
                                      required: true,
                                      min_length: 10,
                                      max_length: 14,
                                  },
                                  {
                                      name: "motivo",
                                      description:
                                          "Quem pediu e por quê (fica no canal e no log)",
                                      type: ApplicationCommandOptionType.String as const,
                                      required: true,
                                      min_length: 3,
                                      max_length: 200,
                                  },
                              ],
                          },
                      ]
                    : []),
                ...(config.companies && config.provisioner
                    ? [
                          {
                              name: "configurar",
                              description: "Configura um DID no Magnus",
                              options: [
                                  {
                                      name: "did",
                                      description:
                                          "Digite o número para filtrar (a lista mostra só os 24 primeiros). Número novo: 55 + DDD + número",
                                      type: ApplicationCommandOptionType.String as const,
                                      required: true,
                                      autocomplete: true,
                                      min_length: 12,
                                      max_length: 13,
                                  },
                                  {
                                      name: "empresa",
                                      description:
                                          "Digite usuário ou nome para filtrar (a lista mostra só as 24 primeiras)",
                                      type: ApplicationCommandOptionType.String as const,
                                      required: true,
                                      autocomplete: true,
                                  },
                                  {
                                      name: "destino",
                                      description:
                                          "Conta SIP da lista ou um IP: digite o IPv4 e escolha a opção",
                                      type: ApplicationCommandOptionType.String as const,
                                      required: true,
                                      autocomplete: true,
                                  },
                              ],
                          },
                      ]
                    : []),
            ],
            config.guildId,
        )

        const cleanups = [
            removeStale(
                () => ready.application.commands.fetch(),
                (command) => ready.application.commands.delete(command),
            ),
            ...[...ready.guilds.cache.values()]
                .filter((guild) => guild.id !== config.guildId)
                .map((guild) =>
                    removeStale(
                        () => guild.commands.fetch(),
                        (command) => guild.commands.delete(command),
                    ),
                ),
        ]
        for (const cleanup of cleanups) {
            await cleanup.catch((error) =>
                console.error("Falha ao limpar comandos antigos:", error),
            )
        }
    }
    client.once(Events.ClientReady, (ready) => {
        onReady(ready).catch((error) =>
            console.error("Falha ao registrar comandos:", error),
        )
    })

    // O Discord entrega a interação de qualquer servidor onde o comando exista: só o do .env é atendido
    const refusal = (
        i:
            | ChatInputCommandInteraction
            | ButtonInteraction
            | AutocompleteInteraction,
    ) => {
        if (i.guildId !== config.guildId) {
            return "Este bot não está autorizado neste servidor."
        }
        if (!i.inCachedGuild()) return "Sem permissão."
        const denied =
            (config.allowedChannelId &&
                i.channelId !== config.allowedChannelId) ||
            (config.allowedRoleId &&
                !i.member.roles.cache.has(config.allowedRoleId))
        return denied ? "Sem permissão." : null
    }

    const handleNumero = async (interaction: ChatInputCommandInteraction) => {
        const denied = refusal(interaction)
        if (denied) {
            await interaction.reply({
                content: denied,
                flags: MessageFlags.Ephemeral,
            })
            return
        }

        const key = numberKey(interaction.options.getString("numero", true))
        if (!key) {
            await interaction.reply({
                content: "Número inválido. Use DDD + número, ex: 551133334444.",
                flags: MessageFlags.Ephemeral,
            })
            return
        }

        await interaction.deferReply()
        const found = buffer.find(key)
        if (found) {
            await interaction.editReply(await render(found))
            return
        }

        await interaction.editReply(
            status(
                `Nenhum INVITE para **${key}** nos últimos 30 min. Aguardando ligação por 2 min, ligue agora.`,
            ),
        )
        const arrived = await buffer.wait(key, WAIT_MS)
        await interaction.editReply(
            arrived
                ? await render(arrived)
                : status(`Nenhum INVITE para **${key}** chegou em 2 min.`),
        )
    }

    // Número e motivo validados; responde só a quem pediu e devolve null se algo for inválido
    const readRequest = async (interaction: ChatInputCommandInteraction) => {
        const input = parseDidInput(
            interaction.options.getString("numero", true),
        )
        if (!input) {
            await interaction.reply({
                content:
                    "Número inválido. Use só dígitos, de 10 a 14, ex: 551133334444.",
                flags: MessageFlags.Ephemeral,
            })
            return null
        }
        const reason = cleanReason(
            interaction.options.getString("motivo", true),
        )
        if (!reason) {
            await interaction.reply({
                content: "Motivo inválido. Use de 3 a 200 caracteres.",
                flags: MessageFlags.Ephemeral,
            })
            return null
        }
        return { input, reason }
    }

    // Roda a regeneração pedida (se houver e se estiver configurada). Falha não desfaz nada: vai para o log e para o card.
    const applyAsterisk = async (parts: ApplyPart[], label: string) => {
        if (!parts.length || !config.applyAsterisk) return undefined
        const result = await config.applyAsterisk(parts)
        if (!result.ok) {
            console.error(`${label}: Asterisk não recarregou:`, result.reason)
        }
        return result
    }

    // Confirmação por botão, só de quem pediu. Devolve o clique de confirmar, ou null (expirou ou cancelou, já respondido)
    const confirm = async (
        interaction: ChatInputCommandInteraction,
        view: {
            title: string
            body: string
            action: string
            style: ButtonStyle
            // Texto do botão clicado enquanto grava (ex: "Configurando..."), com todos os botões desabilitados
            busy: string
            // Segunda ação de confirmar (ex: variante que mantém algo): `click.customId` vira "confirm:alt"
            alt?: { label: string; style: ButtonStyle }
        },
    ) => {
        // Com `clicked`, o card volta igual mas com todos os botões desabilitados e o clicado mostrando o andamento
        const card = (clicked?: string) => {
            const button = (id: string, label: string, style: ButtonStyle) =>
                new ButtonBuilder()
                    .setCustomId(id)
                    .setLabel(clicked === id ? view.busy : label)
                    .setStyle(style)
                    .setDisabled(clicked !== undefined)
            return [
                new ContainerBuilder()
                    .setAccentColor(0xff6900)
                    .addTextDisplayComponents(text(`## ${view.title}`))
                    .addSeparatorComponents(new SeparatorBuilder())
                    .addTextDisplayComponents(text(view.body))
                    .addActionRowComponents(
                        new ActionRowBuilder<ButtonBuilder>().addComponents(
                            button("confirm:ok", view.action, view.style),
                            ...(view.alt
                                ? [
                                      button(
                                          "confirm:alt",
                                          view.alt.label,
                                          view.alt.style,
                                      ),
                                  ]
                                : []),
                            button(
                                "confirm:no",
                                "Cancelar",
                                ButtonStyle.Secondary,
                            ),
                        ),
                    ),
            ]
        }
        const message = await interaction.editReply({
            components: card(),
            flags: MessageFlags.IsComponentsV2,
        })
        const click = await message
            .awaitMessageComponent({
                componentType: ComponentType.Button,
                filter: (i) => i.user.id === interaction.user.id,
                time: CONFIRM_MS,
            })
            .catch(() => null)
        if (!click) {
            await interaction.editReply(
                status("Confirmação expirou. Nada foi alterado."),
            )
            return null
        }
        if (
            click.customId !== "confirm:ok" &&
            !(view.alt && click.customId === "confirm:alt")
        ) {
            await click.update(status("Cancelado. Nada foi alterado."))
            return null
        }
        // Desabilita os botões na hora: a gravação e a regeneração do Asterisk levam alguns segundos
        await click.update({
            components: card(click.customId),
            flags: MessageFlags.IsComponentsV2,
        })
        return click
    }

    // Um DID por vez, só dígitos, confirmação por botão de quem pediu. A transação confere o DID de novo antes de escrever.
    const handleInativar = async (interaction: ChatInputCommandInteraction) => {
        const denied = refusal(interaction)
        if (denied || !config.inactivator) {
            await interaction.reply({
                content: denied ?? "Comando indisponível.",
                flags: MessageFlags.Ephemeral,
            })
            return
        }

        const request = await readRequest(interaction)
        if (!request) return
        const { input, reason } = request

        await interaction.deferReply()
        const preview = await config.inactivator.preview(
            input.key,
            input.digits,
        )
        if (preview.kind === "none") {
            await interaction.editReply(
                status(`Nenhum DID cadastrado para **${input.key}**.`),
            )
            return
        }
        if (preview.kind === "many") {
            await interaction.editReply(status(describeAmbiguous(preview.dids)))
            return
        }
        const { target } = preview
        if (preview.kind === "done") {
            await interaction.editReply(
                status(
                    `DID **${target.did}** já está inativo, não reservado e sem destinos. Nada foi alterado.`,
                ),
            )
            return
        }

        // Com conta SIP vinculada ao número, quem pediu escolhe: inativar e apagar, ou inativar e manter
        const hasSip = erasableSips(target).length > 0
        const click = await confirm(interaction, {
            title: `Inativar DID ${target.did}?`,
            body: describeInactivationPreview(target, reason),
            action: hasSip ? "Inativar e apagar conta SIP" : "Inativar",
            busy: "Inativando...",
            style: ButtonStyle.Danger,
            ...(hasSip && {
                alt: {
                    label: "Inativar e manter conta SIP",
                    style: ButtonStyle.Primary,
                },
            }),
        })
        if (!click) return
        const deleteSips = hasSip && click.customId === "confirm:ok"

        const actor = `${interaction.user.username} (${interaction.user.id})`
        // Só o run() entra no catch: depois do COMMIT uma falha do Discord não pode virar "erro ao inativar"
        const done = await config.inactivator
            .run(target, actor, reason, deleteSips)
            .catch(async (error: unknown) => {
                if (!(error instanceof InactivationError)) {
                    console.error("Falha ao inativar:", error)
                }
                await click.editReply(
                    status(
                        error instanceof InactivationError
                            ? error.message
                            : "Erro ao inativar, veja o log do serviço. A transação é desfeita se falhar.",
                    ),
                )
                return null
            })
        if (!done) return

        // Conta SIP apagada só sai do Asterisk depois de regenerar os .conf (o Magnus faz o mesmo ao apagar pela tela).
        // O dialplan do DID não precisa: sem destino no banco o contexto antigo fica inalcançável, e a tela Liberar DID também não o regenera.
        const applied = await applyAsterisk(
            done.deletedSips.length ? ["sip"] : [],
            `DID ${done.did}`,
        )

        console.log(
            JSON.stringify({
                event: "did_inativado",
                actor,
                reason,
                did: done.did,
                id: done.id,
                previous: {
                    owner: done.owner,
                    activated: done.activated,
                    reserved: done.reserved,
                    destinations: done.destinations,
                },
                deletedSips: done.deletedSips,
                keptSips: done.keptSips,
                asterisk: applied && (applied.ok ? "ok" : applied.reason),
            }),
        )
        await click
            .editReply({
                components: [
                    new ContainerBuilder()
                        .setAccentColor(0x00bc7d)
                        .addTextDisplayComponents(
                            text(`## DID ${done.did} inativado`),
                        )
                        .addSeparatorComponents(new SeparatorBuilder())
                        .addTextDisplayComponents(
                            text(
                                describeInactivated(
                                    { ...done, asterisk: applied?.ok },
                                    interaction.user.id,
                                    Date.now(),
                                    reason,
                                ),
                            ),
                        ),
                ],
                flags: MessageFlags.IsComponentsV2,
            })
            .catch((error) =>
                console.error(
                    `DID ${done.did} inativado, mas a resposta no Discord falhou:`,
                    error,
                ),
            )
    }

    // Mesmo rito do /inativar, mas só liga o flag activated: dono, reserva e destinos não mudam
    const handleAtivar = async (interaction: ChatInputCommandInteraction) => {
        const denied = refusal(interaction)
        if (denied || !config.inactivator) {
            await interaction.reply({
                content: denied ?? "Comando indisponível.",
                flags: MessageFlags.Ephemeral,
            })
            return
        }
        const request = await readRequest(interaction)
        if (!request) return
        const { input, reason } = request

        await interaction.deferReply()
        const preview = await config.inactivator.preview(
            input.key,
            input.digits,
        )
        if (preview.kind === "none") {
            await interaction.editReply(
                status(`Nenhum DID cadastrado para **${input.key}**.`),
            )
            return
        }
        if (preview.kind === "many") {
            await interaction.editReply(status(describeAmbiguous(preview.dids)))
            return
        }
        const { target } = preview
        if (target.activated) {
            await interaction.editReply(
                status(
                    `DID **${target.did}** já está ativo. Nada foi alterado.`,
                ),
            )
            return
        }

        const click = await confirm(interaction, {
            title: `Ativar DID ${target.did}?`,
            body: describeActivationPreview(target, reason),
            action: "Ativar",
            busy: "Ativando...",
            style: ButtonStyle.Success,
        })
        if (!click) return

        const actor = `${interaction.user.username} (${interaction.user.id})`
        const done = await config.inactivator
            .activate(target, actor, reason)
            .catch(async (error: unknown) => {
                if (!(error instanceof InactivationError)) {
                    console.error("Falha ao ativar:", error)
                }
                await click.editReply(
                    status(
                        error instanceof InactivationError
                            ? error.message
                            : "Erro ao ativar, veja o log do serviço. A transação é desfeita se falhar.",
                    ),
                )
                return null
            })
        if (!done) return

        console.log(
            JSON.stringify({
                event: "did_ativado",
                actor,
                reason,
                did: done.did,
                id: done.id,
                owner: done.owner,
                reserved: done.reserved,
            }),
        )
        await click
            .editReply({
                components: [
                    new ContainerBuilder()
                        .setAccentColor(0x00bc7d)
                        .addTextDisplayComponents(
                            text(`## DID ${done.did} ativado`),
                        )
                        .addSeparatorComponents(new SeparatorBuilder())
                        .addTextDisplayComponents(
                            text(
                                describeActivated(
                                    done,
                                    interaction.user.id,
                                    Date.now(),
                                    reason,
                                ),
                            ),
                        ),
                ],
                flags: MessageFlags.IsComponentsV2,
            })
            .catch((error) =>
                console.error(
                    `DID ${done.did} ativado, mas a resposta no Discord falhou:`,
                    error,
                ),
            )
    }

    // Autocomplete: empresas do Magnus e destino (conta SIP do DID ou IP digitado)
    const handleAutocomplete = async (interaction: AutocompleteInteraction) => {
        if (refusal(interaction) || !config.companies || !config.provisioner) {
            await interaction.respond([])
            return
        }
        const focused = interaction.options.getFocused(true)
        const typed = focused.value.trim()
        if (focused.name === "did") {
            const free = await config.provisioner.freeDids(typed, 24)
            const choices = free.map((did) => ({ name: did, value: did }))
            // Número válido que não existe no Magnus: oferece criar (o botão de confirmação mostra que será criado)
            const wanted = parseConfigureDid(typed.replace(/\D/g, ""))
            if (
                wanted &&
                !free.includes(wanted) &&
                (await config.provisioner.preview(wanted)).kind === "new"
            ) {
                choices.unshift({
                    name: `➕ Criar DID ${wanted} (não existe no Magnus)`,
                    value: wanted,
                })
            }
            await interaction.respond(choices)
            return
        }
        if (focused.name === "empresa") {
            const found = await config.companies.suggest(typed)
            const choices = found.map((c) => ({
                name: `${c.username}${c.name ? ` - ${c.name}` : ""}`.slice(
                    0,
                    100,
                ),
                value: `id:${c.id}`,
            }))
            await interaction.respond(choices)
            return
        }
        const did = parseConfigureDid(
            interaction.options.getString("did") ?? "",
        )
        const choices = [
            {
                name: did
                    ? `Conta SIP ${did} (usa se existir, senão cria)`
                    : "Conta SIP do DID (informe o DID primeiro)",
                value: "sip",
            },
        ]
        // IP: só vira opção com um IPv4 completo digitado (o aviso de como usar fica na descrição do campo)
        const ip = parseDestination(typed)
        if (ip?.kind === "ip") {
            choices.push({ name: `IP ${ip.ip}`, value: `ip:${ip.ip}` })
        }
        // Contas SIP da empresa já escolhida
        const company = parseCompany(
            interaction.options.getString("empresa") ?? "",
        )
        if (company?.kind === "existing") {
            for (const name of await config.companies.sipAccounts(
                company.id,
                typed,
            )) {
                choices.push({
                    name: `Conta SIP ${name}`,
                    value: `sip:${name}`,
                })
            }
        }
        await interaction.respond(choices)
    }

    // Valida o pedido e mostra a prévia. A gravação no Magnus vem depois.
    const handleConfigurar = async (
        interaction: ChatInputCommandInteraction,
    ) => {
        const denied = refusal(interaction)
        if (denied || !config.companies || !config.provisioner) {
            await interaction.reply({
                content: denied ?? "Comando indisponível.",
                flags: MessageFlags.Ephemeral,
            })
            return
        }
        const fail = (content: string) =>
            interaction.reply({ content, flags: MessageFlags.Ephemeral })

        const did = parseConfigureDid(
            interaction.options.getString("did", true),
        )
        if (!did) {
            await fail(
                "DID inválido. Use 55 + DDD + número, só dígitos, ex: 551133334444.",
            )
            return
        }
        const rawDestination = interaction.options.getString("destino", true)
        const destination = parseDestination(rawDestination)
        if (!destination) {
            await fail(
                "Destino inválido. Escolha a conta SIP da lista ou digite um IPv4.",
            )
            return
        }
        const choice = parseCompany(
            interaction.options.getString("empresa", true),
        )
        if (!choice) {
            await fail("Empresa inválida. Escolha uma da lista.")
            return
        }

        await interaction.deferReply()
        const match =
            choice.kind === "existing"
                ? await config.companies.byId(choice.id)
                : (await config.companies.search(choice.text)).find(
                      (c) =>
                          c.username.toLowerCase() ===
                              choice.text.toLowerCase() ||
                          c.name?.toLowerCase() === choice.text.toLowerCase(),
                  )
        if (!match) {
            await interaction.editReply(
                status("Empresa não encontrada. Escolha uma da lista."),
            )
            return
        }
        const company = `${match.username}${match.name ? ` (${match.name})` : ""}`

        const state = await config.provisioner.preview(did)
        if (state.kind === "none") {
            await interaction.editReply(
                status(`DID **${did}** inválido. Nada foi alterado.`),
            )
            return
        }
        if (state.kind === "many") {
            await interaction.editReply(status(describeAmbiguous(state.dids)))
            return
        }
        if (state.kind === "busy") {
            await interaction.editReply(
                status(
                    `DID **${state.did}** não está livre${state.owner ? ` (cliente ${state.owner})` : " (reservado)"}. Use o /inativar antes. Nada foi alterado.`,
                ),
            )
            return
        }
        if (
            destination.kind === "sip" &&
            state.sip &&
            state.sip.ownerId !== match.id
        ) {
            await interaction.editReply(
                status(
                    `Já existe uma conta SIP **${did}** de outra empresa. Nada foi alterado.`,
                ),
            )
            return
        }

        // Conta escolhida na lista: precisa existir e ser da empresa
        if (
            destination.kind === "account" &&
            !(
                await config.companies.sipAccounts(match.id, destination.name)
            ).includes(destination.name)
        ) {
            await interaction.editReply(
                status(
                    `Conta SIP **${destination.name}** não encontrada nessa empresa. Nada foi alterado.`,
                ),
            )
            return
        }

        const click = await confirm(interaction, {
            title: `Configurar DID ${state.target.did}?`,
            body: describeConfigurePreview({
                did: state.target.did,
                company,
                dist: match.dist,
                destination:
                    destination.kind === "ip"
                        ? `IP ${destination.ip}`
                        : destination.kind === "account"
                          ? `Conta SIP ${destination.name} (existente da empresa)`
                          : `Conta SIP ${did}${state.sip ? " (já existe, será reaproveitada)" : " (será criada, senha aleatória)"}`,
                activate: !state.target.activated,
                newDid: state.kind === "new",
            }),
            action: "Configurar",
            busy: "Configurando...",
            style: ButtonStyle.Success,
        })
        if (!click) return

        const actor = `${interaction.user.username} (${interaction.user.id})`
        const done = await config.provisioner
            .run(state.target, match.id, destination, did)
            .catch(async (error: unknown) => {
                if (!(error instanceof ProvisionError)) {
                    console.error("Falha ao configurar:", error)
                }
                await click.editReply(
                    status(
                        error instanceof ProvisionError
                            ? error.message
                            : "Erro ao configurar, veja o log do serviço. A transação é desfeita se falhar.",
                    ),
                )
                return null
            })
        if (!done) return

        // O Asterisk só enxerga conta nova e destino Contexto depois de regenerar os .conf do Magnus
        const applied = await applyAsterisk(
            [
                ...(done.sip?.created ? (["sip"] as const) : []),
                ...(done.destination.kind !== "ip" ? (["did"] as const) : []),
            ],
            `DID ${done.did}`,
        )

        // Sem a senha no log
        console.log(
            JSON.stringify({
                event: "did_configurado",
                actor,
                did: done.did,
                didCreated: done.didCreated,
                company: done.company,
                destination: done.destination,
                sip: done.sip && {
                    name: done.sip.name,
                    created: done.sip.created,
                },
                asterisk: applied && (applied.ok ? "ok" : applied.reason),
            }),
        )
        const container = new ContainerBuilder()
            .setAccentColor(0x00bc7d)
            .addTextDisplayComponents(text(`## DID ${done.did} configurado`))
            .addSeparatorComponents(new SeparatorBuilder())
            .addTextDisplayComponents(
                text(
                    describeConfigured(
                        {
                            ...done,
                            company,
                            dist: match.dist,
                            asterisk: applied?.ok,
                        },
                        interaction.user.id,
                        Date.now(),
                    ),
                ),
            )
        // Conta SIP (nova ou já existente): a senha sai pelo botão, em resposta efêmera
        if (
            done.sip &&
            SIP_LOGIN_ID.test(`login:sip:${match.id}:${done.sip.name}`)
        ) {
            container.addActionRowComponents(
                new ActionRowBuilder<ButtonBuilder>().addComponents(
                    sipCopyButton(match.id, done.sip.name),
                ),
            )
        }
        await click
            .editReply({
                components: [container],
                flags: MessageFlags.IsComponentsV2,
            })
            .catch((error) =>
                console.error(
                    `DID ${done.did} configurado, mas a resposta no Discord falhou:`,
                    error,
                ),
            )
    }

    // O segredo não viaja no custom_id (visível ao cliente): relê do Magnus e responde só a quem clicou
    const handleLogin = async (interaction: ButtonInteraction) => {
        const denied = refusal(interaction)
        const sipMatch = SIP_LOGIN_ID.exec(interaction.customId)
        if (!denied && sipMatch) {
            const [, companyId, name] = sipMatch
            const login = await config.provisioner?.sipLogin(
                name as string,
                Number(companyId),
            )
            await interaction.reply({
                content: login
                    ? `\`\`\`\n${describeNewLogin(login.name, login.username, login.secret, config.sipHost)}\n\`\`\``
                    : "Conta SIP não encontrada, confira no Magnus.",
                flags: MessageFlags.Ephemeral,
            })
            return
        }
        const match = LOGIN_ID.exec(interaction.customId)
        if (denied || !match) {
            await interaction.reply({
                content: denied ?? "Botão inválido.",
                flags: MessageFlags.Ephemeral,
            })
            return
        }
        const [, key, index] = match
        const did = await config.magnus?.(key as string)
        const account = did?.sipAccounts[Number(index)]
        await interaction.reply({
            content:
                did && account
                    ? `\`\`\`\n${describeCredentials(did, account, config.sipHost)}\n\`\`\``
                    : "Conta SIP não encontrada, consulte o número de novo.",
            flags: MessageFlags.Ephemeral,
        })
    }

    // Erro na interação não pode virar unhandled rejection: derrubaria o processo e perderia a janela de INVITEs
    client.on(Events.InteractionCreate, async (interaction) => {
        if (interaction.isAutocomplete()) {
            if (interaction.commandName !== "configurar") return
            await handleAutocomplete(interaction).catch(async (error) => {
                console.error("Falha no autocomplete:", error)
                await interaction.respond([]).catch(() => {})
            })
            return
        }
        const isCommand =
            interaction.isChatInputCommand() &&
            COMMAND_NAMES.has(interaction.commandName)
        const isLogin =
            interaction.isButton() && interaction.customId.startsWith("login:")
        if (!isCommand && !isLogin) return
        try {
            if (interaction.isChatInputCommand()) {
                if (interaction.commandName === "inativar")
                    await handleInativar(interaction)
                else if (interaction.commandName === "ativar")
                    await handleAtivar(interaction)
                else if (interaction.commandName === "configurar")
                    await handleConfigurar(interaction)
                else await handleNumero(interaction)
            } else if (interaction.isButton()) await handleLogin(interaction)
        } catch (error) {
            const ambiguous = error instanceof AmbiguousDidError
            if (!ambiguous)
                console.error("Falha ao atender a interação:", error)
            const content = ambiguous
                ? `Não mostrei os dados: ${error.message}`
                : "Erro interno ao consultar, tente de novo."
            await (interaction.deferred || interaction.replied
                ? interaction.editReply(status(content))
                : interaction.reply({
                      content,
                      flags: MessageFlags.Ephemeral,
                  })
            ).catch(() => {})
        }
    })

    client.on(Events.Error, (error) =>
        console.error("Erro no cliente Discord:", error),
    )

    await client.login(config.token)
}
