import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Schemat Prisma jest generowany z bazy (pnpm db:pull), a nazwy klienta są
 * wyprowadzone z modelu fizycznego: model = tabela/widok w PascalCase,
 * pole skalarne = kolumna w camelCase. Jedyny wyjątek: User.id (kolumna
 * user_id), bo Better Auth wymaga pola o nazwie id.
 */
const EXCEPTIONS = new Set(["User.user_id->id"]);

const SCALARS = new Set([
	"String",
	"Int",
	"DateTime",
	"Boolean",
	"Decimal",
	"BigInt",
	"Float",
	"Json",
	"Bytes",
]);

const schema = readFileSync(
	path.join(import.meta.dirname, "..", "..", "prisma", "schema.prisma"),
	"utf8",
);

const pascal = (s: string) =>
	s
		.split("_")
		.map((p) => p.charAt(0).toUpperCase() + p.slice(1))
		.join("");
const camel = (s: string) => {
	const p = pascal(s);
	return p.charAt(0).toLowerCase() + p.slice(1);
};

type Block = { name: string; table: string; body: string[] };

const blocks: Block[] = [
	...schema.matchAll(/^(?:model|view)\s+(\w+)\s*\{([\s\S]*?)^\}/gm),
].map((m) => {
	const body = (m[2] ?? "").split("\n");
	const table = /@@map\("([^"]+)"\)/.exec(m[2] ?? "")?.[1] ?? m[1] ?? "";
	return { name: m[1] ?? "", table, body };
});

describe("nazwy w schemacie Prisma odpowiadają modelowi fizycznemu", () => {
	it("schemat zawiera wszystkie tabele i widoki", () => {
		expect(blocks).toHaveLength(44); // 27 tabel + 17 widoków
	});

	it("model = nazwa tabeli/widoku w PascalCase", () => {
		const mismatches = blocks
			.filter((b) => b.name !== pascal(b.table))
			.map((b) => `${b.name} (@@map ${b.table})`);
		expect(mismatches).toEqual([]);
	});

	it("pole skalarne = nazwa kolumny w camelCase", () => {
		const mismatches: string[] = [];
		for (const block of blocks) {
			for (const line of block.body) {
				const field = /^\s+(\w+)\s+(\w+)(?:\[\]|\?)?(?:\(|\s|$)(.*)$/.exec(
					line,
				);
				if (!field || line.trim().startsWith("@@")) continue;
				const [, name = "", type = "", rest = ""] = field;
				if (!SCALARS.has(type) && type !== "Unsupported") continue;
				const column = /@map\("([^"]+)"\)/.exec(rest)?.[1] ?? name;
				if (EXCEPTIONS.has(`${block.name}.${column}->${name}`)) continue;
				if (name !== camel(column)) {
					mismatches.push(`${block.name}.${name} (kolumna ${column})`);
				}
			}
		}
		expect(mismatches).toEqual([]);
	});

	it("wyjątek User.id dotyczy kolumny user_id", () => {
		const user = blocks.find((b) => b.name === "User");
		expect(
			user?.body.some((l) => /^\s+id\s+String\b.*@map\("user_id"\)/.test(l)),
		).toBe(true);
	});
});
