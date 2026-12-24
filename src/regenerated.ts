// Regenerados: a operadora entrega o 0800 em um número geográfico e o dialplan o converte com Goto(billing,<0800>,1).
// Lê esse de-para do arquivo do Asterisk e o mantém em memória, já nas chaves de comparação.
import { readFile } from "node:fs/promises"
import { numberKey } from "./number"

// Só dígitos dos dois lados: pula linha comentada com ";" e linha modelo como <NUMERO-55800>
const GOTO =
    /^\s*exten\s*=>?\s*(\d+)\s*,\s*1\s*,\s*Goto\(\s*billing\s*,\s*(\d+)\s*,\s*1\s*\)/i

export const parseRegenerated = (text: string) => {
    const byKey = new Map<string, string>()
    for (const line of text.split("\n")) {
        const match = GOTO.exec(line)
        if (!match) continue
        const from = numberKey(match[1] as string)
        const to = numberKey(match[2] as string)
        // Linha repetida: o Asterisk fica com a primeira
        if (from && to && from !== to && !byKey.has(from)) byKey.set(from, to)
    }
    return byKey
}

// shortcut: a linha nova só vale após a releitura (60 s) e para ligações seguintes, observar o arquivo se isso incomodar
export const createRegenerated = (path: string) => {
    let byKey = new Map<string, string>()
    let lastLog = ""

    // Loga só quando muda: a releitura roda a cada 60 s
    const log = (message: string) => {
        if (message !== lastLog) console.log(message)
        lastLog = message
    }

    return {
        target: (key: string) => byKey.get(key),

        // Nunca rejeita: sem o arquivo o bot segue funcionando e mantém o último de-para lido
        async refresh() {
            try {
                byKey = parseRegenerated(await readFile(path, "utf8"))
                log(`Regenerados: ${byKey.size} lidos de ${path}`)
            } catch (error) {
                log(
                    `Falha ao ler regenerados de ${path}, mantendo ${byKey.size}: ${error instanceof Error ? error.message : error}`,
                )
            }
        },
    }
}
