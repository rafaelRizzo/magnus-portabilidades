// Garante que o GRANT do README cobre exatamente as colunas que o bot grava em pkg_sip.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { SIP_COLUMNS } from "../provision"

test("README lista no GRANT as mesmas colunas de SIP_COLUMNS", () => {
    const readme = readFileSync(
        new URL("../../README.md", import.meta.url),
        "utf8",
    )
    expect(readme).toContain(
        `GRANT INSERT (${SIP_COLUMNS.join(", ")}) ON mbilling.pkg_sip`,
    )
})
