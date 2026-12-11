// Integração do /configurar contra um MariaDB/MySQL real. Fica desligado sem MAGNUS_TEST_DB_URL.
// CUIDADO: apaga e recria as tabelas pkg_* do banco apontado. Por isso só roda no banco chamado portab_test.
// Ex: docker run -d --rm -e MARIADB_ROOT_PASSWORD=test -e MARIADB_DATABASE=portab_test -p 127.0.0.1:33307:3306 mariadb:10.11 --sql-mode=NO_ENGINE_SUBSTITUTION
//     MAGNUS_TEST_DB_URL=mysql://root:test@127.0.0.1:33307/portab_test bun test provision.integration
import { beforeEach, describe, expect, test } from "bun:test"
import { SQL } from "bun"
import { createCompanies, MAX_CHOICES } from "../configure"
import { createProvisioner, ProvisionError } from "../provision"

const url = process.env.MAGNUS_TEST_DB_URL

// Subconjunto das colunas reais do Magnus, todas InnoDB. Dados fictícios.
const SCHEMA = [
    "DROP TABLE IF EXISTS pkg_did_use, pkg_did_destination, pkg_did, pkg_sip, pkg_trunk_group, pkg_user",
    `CREATE TABLE pkg_user (id INT PRIMARY KEY AUTO_INCREMENT, username VARCHAR(50), firstname VARCHAR(50) NULL, lastname VARCHAR(50) NULL, company_name VARCHAR(50) NULL, dist VARCHAR(100) NULL, active INT NOT NULL DEFAULT 1, credit DECIMAL(15,5) NOT NULL DEFAULT 0) ENGINE=InnoDB`,
    "CREATE TABLE pkg_trunk_group (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(50) NOT NULL) ENGINE=InnoDB",
    `CREATE TABLE pkg_sip (id INT PRIMARY KEY AUTO_INCREMENT, id_user INT NOT NULL, name VARCHAR(80) NOT NULL UNIQUE, accountcode VARCHAR(30) NOT NULL, defaultuser VARCHAR(80) NOT NULL, secret VARCHAR(80) NOT NULL, callerid VARCHAR(80) NULL, id_trunk_group INT NULL, disallow VARCHAR(100) NULL, allow VARCHAR(100) NULL, host VARCHAR(31) NOT NULL DEFAULT 'dynamic', videosupport VARCHAR(5) NULL, nat VARCHAR(50) NULL, directmedia VARCHAR(10) NULL, qualify VARCHAR(5) NULL, context VARCHAR(80) NOT NULL DEFAULT 'billing', dtmfmode VARCHAR(20) NULL, insecure VARCHAR(20) NULL, type VARCHAR(10) NULL, allowtransfer VARCHAR(5) NULL, ringfalse INT NULL, calllimit INT NULL, record_call INT NULL, techprefix INT NULL) ENGINE=InnoDB`,
    `CREATE TABLE pkg_did (id INT PRIMARY KEY AUTO_INCREMENT, id_user INT NULL, activated INT NOT NULL DEFAULT 1, reserved TINYINT NULL DEFAULT 0, did CHAR(50) NOT NULL UNIQUE) ENGINE=InnoDB`,
    `CREATE TABLE pkg_did_destination (id INT PRIMARY KEY AUTO_INCREMENT, id_user INT NOT NULL, id_ivr INT NULL, id_sip INT NULL, id_queue INT NULL, id_did INT NOT NULL, destination VARCHAR(120) NOT NULL, context TEXT NULL, priority INT NOT NULL DEFAULT 0, activated INT NOT NULL DEFAULT 1, voip_call INT NULL DEFAULT 0) ENGINE=InnoDB`,
    `CREATE TABLE pkg_did_use (id INT PRIMARY KEY AUTO_INCREMENT, id_user INT NULL, id_did INT NULL, reservationdate TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, releasedate TIMESTAMP NOT NULL DEFAULT '0000-00-00 00:00:00', status INT NULL DEFAULT 0, month_payed INT NULL DEFAULT 0) ENGINE=InnoDB`,
    "INSERT INTO pkg_trunk_group (id, name) VALUES (7, 'SAIDA-PADRAO'), (8, 'OUTRO')",
    "INSERT INTO pkg_user (id, username, credit) VALUES (1, 'demo', 12.5), (2, 'outro', 3)",
    "INSERT INTO pkg_did (id, id_user, activated, reserved, did) VALUES (1, NULL, 0, 0, '551100000001'), (2, NULL, 1, 0, '551100000002'), (3, 1, 1, 1, '551100000003'), (4, NULL, 1, 0, '551100000004')",
    "INSERT INTO pkg_sip (id, id_user, name, accountcode, defaultuser, secret) VALUES (1, 2, '551100000004', 'outro', '551100000004', 'x')",
]

describe.skipIf(!url)("configurar no MySQL real", () => {
    const admin = new SQL(url as string)
    // Sem cache aqui: os testes mexem no banco entre uma consulta e outra
    const provisioner = createProvisioner(url as string, { didCacheMs: 0 })

    beforeEach(async () => {
        // Trava de segurança: nunca recria tabelas em um banco que não seja o de teste
        if (new URL(url as string).pathname !== "/portab_test") {
            throw new Error(
                "MAGNUS_TEST_DB_URL deve apontar para o banco portab_test",
            )
        }
        for (const statement of SCHEMA) await admin.unsafe(statement)
    })

    const ready = async (digits: string) => {
        const preview = await provisioner.preview(digits)
        if (preview.kind !== "ready") throw new Error(preview.kind)
        return preview
    }

    test("cria conta SIP, liga o DID, abre o uso e grava o destino", async () => {
        const { target, sip } = await ready("551100000001")
        expect(sip).toBeNull()
        const done = await provisioner.run(
            target,
            1,
            { kind: "sip" },
            "551100000001",
        )
        expect(done.sip).toMatchObject({ name: "551100000001", created: true })
        expect(done.sip?.secret).toMatch(/^[A-HJ-NP-Za-km-z2-9]{16}$/)

        const [account] =
            await admin`SELECT * FROM pkg_sip WHERE name = '551100000001'`
        expect(account).toMatchObject({
            id_user: 1,
            accountcode: "demo",
            defaultuser: "551100000001",
            secret: done.sip?.secret,
            host: "dynamic",
            id_trunk_group: 7,
            disallow: "all",
            allow: "g729,gsm,opus,alaw,ulaw",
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
            techprefix: null,
        })
        const [did] = await admin`SELECT * FROM pkg_did WHERE id = 1`
        expect(did).toMatchObject({ id_user: 1, reserved: 1, activated: 1 })
        const [use] = await admin`SELECT * FROM pkg_did_use WHERE id_did = 1`
        expect(use).toMatchObject({ id_user: 1, status: 1, month_payed: 0 })
        const [dest] =
            await admin`SELECT * FROM pkg_did_destination WHERE id_did = 1`
        expect(dest).toMatchObject({
            id_user: 1,
            id_sip: null,
            voip_call: 10,
            context: "exten => _X.,1,Dial(SIP/551100000001/${EXTEN})",
            activated: 1,
        })
        // Saldo do cliente intacto
        const [user] = await admin`SELECT credit FROM pkg_user WHERE id = 1`
        expect(Number(user?.credit)).toBe(12.5)
    })

    test("destino por IP não cria conta SIP", async () => {
        const { target } = await ready("551100000002")
        const done = await provisioner.run(
            target,
            1,
            { kind: "ip", ip: "192.0.2.10" },
            "551100000002",
        )
        expect(done.sip).toBeUndefined()
        const [dest] =
            await admin`SELECT * FROM pkg_did_destination WHERE id_did = 2`
        expect(dest).toMatchObject({
            voip_call: 11,
            destination: "192.0.2.10",
            id_sip: null,
        })
        expect((await admin`SELECT id FROM pkg_sip`).length).toBe(1)
    })

    test("busca de empresas limita as opções e não trata % como curinga", async () => {
        const companies = createCompanies(url as string)
        for (let i = 0; i < 30; i++) {
            await admin`INSERT INTO pkg_user (username) VALUES (${`emp${i}`})`
        }
        expect(await companies.search("emp")).toHaveLength(MAX_CHOICES)
        const few = await companies.search("outro")
        expect(few.map((c) => c.username)).toEqual(["outro"])
        expect(await companies.search("%")).toEqual([])
    })

    test("empresa inativa não aparece na busca nem por id", async () => {
        const companies = createCompanies(url as string)
        await admin`UPDATE pkg_user SET active = 0 WHERE id = 2`
        expect(await companies.search("outro")).toEqual([])
        expect(await companies.byId(2)).toBeNull()
        expect((await companies.byId(1))?.username).toBe("demo")
        // Contrato interno: nome e dist vêm junto, dist vazio vira null
        await admin`UPDATE pkg_user SET company_name = 'ACME', dist = ' DIST-EXEMPLO ' WHERE id = 1`
        expect(await companies.byId(1)).toMatchObject({
            username: "demo",
            name: "ACME",
            dist: "DIST-EXEMPLO",
        })
        await admin`UPDATE pkg_user SET dist = '  ' WHERE id = 1`
        expect((await companies.byId(1))?.dist).toBeNull()
    })

    test("lista as contas SIP da empresa, com a exata primeiro", async () => {
        const companies = createCompanies(url as string)
        await admin`INSERT INTO pkg_sip (id_user, name, accountcode, defaultuser, secret) VALUES (1, '5511ABC', 'demo', '5511ABC', 'x'), (1, '5511', 'demo', '5511', 'x'), (2, '5511OUTRO', 'outro', '5511OUTRO', 'x')`
        expect(await companies.sipAccounts(1, "5511")).toEqual([
            "5511",
            "5511ABC",
        ])
        expect(await companies.sipAccounts(1, "")).toEqual(["5511", "5511ABC"])
        expect(await companies.sipAccounts(1, "OUTRO")).toEqual([])
    })

    test("destino em conta SIP existente da empresa não cria conta nova", async () => {
        await admin`INSERT INTO pkg_sip (id_user, name, accountcode, defaultuser, secret) VALUES (1, '5511ABC', 'demo', '5511ABC', 'x')`
        const { target } = await ready("551100000001")
        const done = await provisioner.run(
            target,
            1,
            { kind: "account", name: "5511ABC" },
            "551100000001",
        )
        expect(done.sip).toEqual({ name: "5511ABC", created: false })
        expect(
            (await admin`SELECT id FROM pkg_sip WHERE id_user = 1`).length,
        ).toBe(1)
        const [dest] =
            await admin`SELECT * FROM pkg_did_destination WHERE id_did = 1`
        expect(dest).toMatchObject({
            voip_call: 10,
            context: "exten => _X.,1,Dial(SIP/5511ABC/${EXTEN})",
        })
    })

    test("conta SIP escolhida de outra empresa ou inexistente é recusada", async () => {
        const { target } = await ready("551100000001")
        await expect(
            provisioner.run(
                target,
                1,
                { kind: "account", name: "551100000004" },
                "551100000001",
            ),
        ).rejects.toThrow("outra empresa")
        await expect(
            provisioner.run(
                target,
                1,
                { kind: "account", name: "NAOEXISTE" },
                "551100000001",
            ),
        ).rejects.toThrow("não encontrada")
        expect(await admin`SELECT id_user FROM pkg_did WHERE id = 1`).toEqual([
            { id_user: null },
        ])
    })

    test("DID ocupado é recusado e inexistente vira novo na prévia", async () => {
        expect(await provisioner.preview("551100000003")).toMatchObject({
            kind: "busy",
            owner: "demo",
        })
        expect(await provisioner.preview("551199999999")).toMatchObject({
            kind: "new",
            target: { id: null, did: "551199999999" },
            sip: null,
        })
    })

    test("lista só DIDs livres no formato 55 + DDD + número, filtrando pelo texto", async () => {
        // Os DIDs do schema têm número começando em 0 (fora do formato) e o 0800 com 0 (13 dígitos) também não entra: só 55800 + 7 dígitos
        await admin`INSERT INTO pkg_did (did, id_user, reserved) VALUES ('551133330001', NULL, 0), ('551133330002', NULL, 0), ('551133330003', 1, 1), ('5508004741717', NULL, 0), ('558004741717', NULL, 0), ('1133330009', NULL, 0)`
        expect(await provisioner.freeDids("", 24)).toEqual([
            "551133330001",
            "551133330002",
            "558004741717",
        ])
        expect(await provisioner.freeDids("0002", 24)).toEqual(["551133330002"])
        expect(await provisioner.freeDids("55 11-3333", 1)).toEqual([
            "551133330001",
        ])
        // Só os dígitos contam: curinga digitado é ignorado, nunca vira padrão do LIKE
        expect(await provisioner.freeDids("%", 24)).toEqual(
            await provisioner.freeDids("", 24),
        )
    })

    test("DID que não existe é criado livre, ligado à empresa e configurado", async () => {
        const preview = await provisioner.preview("551199999999")
        if (preview.kind !== "new") throw new Error(preview.kind)
        const done = await provisioner.run(
            preview.target,
            1,
            { kind: "ip", ip: "192.0.2.10" },
            "551199999999",
        )
        expect(done).toMatchObject({ did: "551199999999", didCreated: true })
        const [did] =
            await admin`SELECT * FROM pkg_did WHERE did = '551199999999'`
        expect(did).toMatchObject({ id_user: 1, reserved: 1, activated: 1 })
        const [use] =
            await admin`SELECT * FROM pkg_did_use WHERE id_did = ${did?.id}`
        expect(use).toMatchObject({ id_user: 1, status: 1 })
        const [dest] =
            await admin`SELECT * FROM pkg_did_destination WHERE id_did = ${did?.id}`
        expect(dest).toMatchObject({ voip_call: 11, destination: "192.0.2.10" })
    })

    test("0800: cria como 55800 + 7 dígitos e reconhece o DID guardado com o 0", async () => {
        const novo = await provisioner.preview("558004741717")
        if (novo.kind !== "new") throw new Error(novo.kind)
        const done = await provisioner.run(
            novo.target,
            1,
            { kind: "sip" },
            "558004741717",
        )
        expect(done).toMatchObject({ did: "558004741717", didCreated: true })
        expect(done.sip).toMatchObject({ name: "558004741717", created: true })

        // Guardado como 5508007311900 no Magnus: digitar 558007311900 acha o mesmo DID, sem criar outro
        await admin`INSERT INTO pkg_did (did) VALUES ('5508007311900')`
        const existente = await provisioner.preview("558007311900")
        expect(existente).toMatchObject({
            kind: "ready",
            target: { did: "5508007311900" },
        })
    })

    test("sipLogin devolve os dados da conta, nova ou já existente, só da própria empresa", async () => {
        const novo = await provisioner.preview("558004741717")
        if (novo.kind !== "new") throw new Error(novo.kind)
        const done = await provisioner.run(
            novo.target,
            1,
            { kind: "sip" },
            "558004741717",
        )
        const login = await provisioner.sipLogin("558004741717", 1)
        expect(login).toMatchObject({
            name: "558004741717",
            username: "558004741717",
            secret: done.sip?.secret,
        })
        // Conta de outra empresa ou inexistente: nada é devolvido
        expect(await provisioner.sipLogin("558004741717", 2)).toBeNull()
        expect(await provisioner.sipLogin("nao-existe", 1)).toBeNull()
    })

    test("DID que já existe livre é reaproveitado, sem criar outro", async () => {
        const { target } = await ready("551100000002")
        const done = await provisioner.run(
            target,
            1,
            { kind: "ip", ip: "192.0.2.10" },
            "551100000002",
        )
        expect(done.didCreated).toBe(false)
        expect(
            (await admin`SELECT id FROM pkg_did WHERE did = '551100000002'`)
                .length,
        ).toBe(1)
    })

    test("DID criado por outra pessoa depois da prévia é recusado", async () => {
        const preview = await provisioner.preview("551199999999")
        if (preview.kind !== "new") throw new Error(preview.kind)
        await admin`INSERT INTO pkg_did (did) VALUES ('551199999999')`
        await expect(
            provisioner.run(
                preview.target,
                1,
                { kind: "ip", ip: "192.0.2.10" },
                "551199999999",
            ),
        ).rejects.toThrow("mudou")
        expect(
            (await admin`SELECT id FROM pkg_did WHERE did = '551199999999'`)
                .length,
        ).toBe(1)
    })

    test("falha ao configurar um DID novo desfaz a criação do DID", async () => {
        const preview = await provisioner.preview("551199999999")
        if (preview.kind !== "new") throw new Error(preview.kind)
        await admin.unsafe(
            "ALTER TABLE pkg_did_destination ADD CONSTRAINT never2 CHECK (id_did < 0)",
        )
        await expect(
            provisioner.run(
                preview.target,
                1,
                { kind: "ip", ip: "192.0.2.10" },
                "551199999999",
            ),
        ).rejects.toThrow()
        expect(
            (await admin`SELECT id FROM pkg_did WHERE did = '551199999999'`)
                .length,
        ).toBe(0)
    })

    test("conta SIP de outra empresa: recusa e desfaz tudo", async () => {
        const { target } = await ready("551100000004")
        await expect(
            provisioner.run(target, 1, { kind: "sip" }, "551100000004"),
        ).rejects.toBeInstanceOf(ProvisionError)
        const [did] = await admin`SELECT * FROM pkg_did WHERE id = 4`
        expect(did).toMatchObject({ id_user: null, reserved: 0 })
        expect((await admin`SELECT id FROM pkg_did_destination`).length).toBe(0)
        expect((await admin`SELECT id FROM pkg_did_use`).length).toBe(0)
    })

    test("coluna ausente em pkg_sip recusa sem gravar nada", async () => {
        const { target } = await ready("551100000001")
        await admin.unsafe("ALTER TABLE pkg_sip DROP COLUMN record_call")
        await expect(
            provisioner.run(target, 1, { kind: "sip" }, "551100000001"),
        ).rejects.toThrow("record_call")
        expect(await admin`SELECT id_user FROM pkg_did WHERE id = 1`).toEqual([
            { id_user: null },
        ])
    })

    test("grupo de tronco ausente recusa sem gravar nada", async () => {
        const { target } = await ready("551100000001")
        await admin.unsafe("DELETE FROM pkg_trunk_group WHERE id = 7")
        await expect(
            provisioner.run(target, 1, { kind: "sip" }, "551100000001"),
        ).rejects.toThrow("SAIDA-PADRAO")
        expect(
            (await admin`SELECT id FROM pkg_sip WHERE name = '551100000001'`)
                .length,
        ).toBe(0)
    })

    test("falha no meio desfaz a conta SIP criada", async () => {
        const { target } = await ready("551100000001")
        await admin.unsafe(
            "ALTER TABLE pkg_did_destination ADD CONSTRAINT never CHECK (id_did < 0)",
        )
        await expect(
            provisioner.run(target, 1, { kind: "sip" }, "551100000001"),
        ).rejects.toThrow()
        expect(
            (await admin`SELECT id FROM pkg_sip WHERE name = '551100000001'`)
                .length,
        ).toBe(0)
        expect(
            await admin`SELECT id_user, reserved FROM pkg_did WHERE id = 1`,
        ).toEqual([{ id_user: null, reserved: 0 }])
    })

    test("DID que mudou depois da confirmação é recusado", async () => {
        const { target } = await ready("551100000002")
        await admin`UPDATE pkg_did SET id_user = 2, reserved = 1 WHERE id = 2`
        await expect(
            provisioner.run(
                target,
                1,
                { kind: "ip", ip: "192.0.2.10" },
                "551100000002",
            ),
        ).rejects.toThrow("mudou")
    })

    test("autocomplete de empresas usa cache, mas a validação lê sempre do banco", async () => {
        const companies = createCompanies(url as string, { cacheMs: 60_000 })
        expect(
            (await companies.suggest("outro")).map((c) => c.username),
        ).toEqual(["outro"])
        await admin`UPDATE pkg_user SET active = 0 WHERE id = 2`
        // A lista ainda mostra a empresa (cache), mas escolher e enviar já recusa
        expect(
            (await companies.suggest("OUTRO ")).map((c) => c.username),
        ).toEqual(["outro"])
        expect(await companies.search("outro")).toEqual([])
        expect(await companies.byId(2)).toBeNull()
    })

    test("lista de DIDs livres usa cache e é limpa depois de configurar", async () => {
        const cached = createProvisioner(url as string, { didCacheMs: 60_000 })
        await admin`INSERT INTO pkg_did (did, id_user, reserved) VALUES ('551133330001', NULL, 0), ('551133330002', NULL, 0)`
        expect(await cached.freeDids("", 24)).toEqual([
            "551133330001",
            "551133330002",
        ])
        await admin`UPDATE pkg_did SET reserved = 1 WHERE did = '551133330002'`
        // Mudança por fora do bot: a lista ainda é a de antes
        expect(await cached.freeDids("", 24)).toEqual([
            "551133330001",
            "551133330002",
        ])
        // Configurar um DID pelo bot limpa o cache
        const preview = await cached.preview("551133330001")
        if (preview.kind !== "ready") throw new Error(preview.kind)
        await cached.run(preview.target, 1, { kind: "sip" }, "551133330001")
        expect(await cached.freeDids("", 24)).toEqual([])
    })
})
