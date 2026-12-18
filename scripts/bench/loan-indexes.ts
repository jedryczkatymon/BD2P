/**
 * Test wydajnościowy indeksów tabeli wypożyczeń (loan) na 1 000 000 rekordów.
 *
 * Porównuje trzy warianty tej samej tabeli:
 *   heap — bez żadnych indeksów,
 *   pk   — tylko klucz główny loan_id,
 *   full — klucz główny + 8 indeksów tabeli loan z database/03_indexes.sql.
 *
 * Mierzy: ładowanie 1 mln wierszy, rozmiar na dysku, zapytania odczytu odpowiadające
 * procedurom aplikacji i operacje zapisu na tabeli z 1 mln wierszy.
 *
 * Działa WYŁĄCZNIE na lokalnej bazie z BENCH_DATABASE_URL (pnpm bench:db),
 * w schemacie "bench". Baza z DATABASE_URL jest bazą produkcyjną — nie jest używana.
 *
 *   pnpm bench:db && pnpm bench:loans   # → bench-results/loan-indexes.{md,tex,json}
 *   pnpm bench:loans --report           # tylko .md i .tex z zapisanego .json
 */
import "dotenv/config";

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import pg from "pg";

// --- Parametry testu ---------------------------------------------------------

const ROWS = 1_000_000;
const USERS = 50_000;
const COPIES = 150_000;
/** Aktywne wypożyczenia: wiersze 1..ACTIVE, każdy na innym egzemplarzu. */
const ACTIVE = 30_000;
/** Stała chwila „teraz” — wyniki nie zależą od dnia uruchomienia. */
const REF = "2026-12-01 00:00:00";
const REF_DUE = "2026-12-31 00:00:00";
const WARMUP = 3;
const RUNS = 15;
const LOAD_REPS = 3;
const WRITE_OPS = 300;
const WRITE_REPS = 3;
const BULK_REPS = 3;
const OUT_DIR = path.resolve(import.meta.dirname, "../../bench-results");

const VARIANTS = [
	{ key: "heap", label: "bez indeksów" },
	{ key: "pk", label: "tylko PK" },
	{ key: "full", label: "PK + 8 indeksów" },
] as const;
type VariantKey = (typeof VARIANTS)[number]["key"];
type PerVariant<T> = Record<VariantKey, T>;

const table = (key: VariantKey) => `bench.loan_${key}`;

function fail(message: string): never {
	console.error(`BŁĄD: ${message}`);
	process.exit(1);
}

/** Domyślnie kontener z scripts/bench/start-bench-db.sh (pnpm bench:db). */
const DEFAULT_BENCH_URL =
	"postgresql://postgres:bench@127.0.0.1:5433/bd2p_bench";

function benchUrl(): string {
	const url = process.env.BENCH_DATABASE_URL || DEFAULT_BENCH_URL;
	const host = new URL(url).hostname;
	if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) {
		fail(`BENCH_DATABASE_URL musi wskazywać lokalną bazę, a wskazuje ${host}.`);
	}
	if (url === process.env.DATABASE_URL) {
		fail("BENCH_DATABASE_URL nie może być równy DATABASE_URL.");
	}
	return url;
}

// --- DDL zgodny z tabelą loan w database/02_tables.sql ------------------------

function createTableSql(name: string): string {
	return `CREATE TABLE bench.${name} (
		loan_id         TEXT NOT NULL,
		copy_id     TEXT NOT NULL,
		user_id     TEXT NOT NULL,
		start_date   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
		due_date      TIMESTAMP(3) NOT NULL,
		return_date TIMESTAMP(3),
		CONSTRAINT ${name}_due_after_loaned CHECK (due_date > start_date)
	) WITH (autovacuum_enabled = false)`; // VACUUM wywołuje skrypt — bez zakłóceń w pomiarach
}

/**
 * Indeksy dodatkowe tabeli loan (database/03_indexes.sql) — te same kolumny,
 * kierunki sortowania i warunki WHERE; nazwy jak w bazie aplikacji.
 */
const SECONDARY_INDEXES: { name: string; unique: boolean; def: string }[] = [
	{
		name: "loan_one_active_per_copy",
		unique: true,
		def: `(copy_id) WHERE return_date IS NULL`,
	},
	{ name: "loan_user_id_idx", unique: false, def: `(user_id)` },
	{ name: "loan_copy_id_idx", unique: false, def: `(copy_id)` },
	{ name: "loan_due_date_idx", unique: false, def: `(due_date)` },
	{
		name: "loan_active_due",
		unique: false,
		def: `(due_date) WHERE return_date IS NULL`,
	},
	{
		name: "loan_active_user_due",
		unique: false,
		def: `(user_id, due_date) WHERE return_date IS NULL`,
	},
	{
		name: "loan_history_returned",
		unique: false,
		def: `(return_date DESC) WHERE return_date IS NOT NULL`,
	},
	{
		name: "loan_history_user_returned",
		unique: false,
		def: `(user_id, return_date DESC) WHERE return_date IS NOT NULL`,
	},
];

function indexSql(
	tableName: string,
	ix: (typeof SECONDARY_INDEXES)[number],
	prefix: string,
): string {
	return `CREATE ${ix.unique ? "UNIQUE " : ""}INDEX "${prefix}${ix.name}" ON bench.${tableName} ${ix.def}`;
}

async function createVariant(c: pg.Client, key: VariantKey): Promise<void> {
	const name = `loan_${key}`;
	await c.query(`DROP TABLE IF EXISTS bench.${name}`);
	await c.query(createTableSql(name));
	if (key !== "heap") {
		const pkName = key === "full" ? "loan_pkey" : `${name}_pkey`;
		await c.query(
			`ALTER TABLE bench.${name} ADD CONSTRAINT "${pkName}" PRIMARY KEY (loan_id)`,
		);
	}
	if (key === "full") {
		for (const ix of SECONDARY_INDEXES) await c.query(indexSql(name, ix, ""));
	}
}

// --- Dane ---------------------------------------------------------------------

const loanId = (i: number) =>
	createHash("md5").update(`loan${i}`).digest("hex").slice(0, 25);
const userId = (k: number) => `user-${String(k).padStart(5, "0")}`;
const copyId = (k: number) => `copy-${String(k).padStart(6, "0")}`;

/** Deterministyczna próbka n liczb z 1..max (generator LCG). */
function sample(n: number, max: number, seed: number): number[] {
	let s = seed;
	return Array.from({ length: n }, () => {
		s = (s * 1103515245 + 12345) % 2147483648;
		return 1 + (s % max);
	});
}

async function generateSource(c: pg.Client): Promise<void> {
	await c.query("SELECT setseed(0.42)");
	await c.query(`
		CREATE TABLE bench.loan_src WITH (autovacuum_enabled = false) AS
		SELECT
			substr(md5('loan' || i), 1, 25) AS loan_id,
			CASE WHEN i <= ${ACTIVE}
				THEN 'copy-' || lpad((i * ${COPIES / ACTIVE})::text, 6, '0')
				ELSE 'copy-' || lpad((1 + floor(r_copy * ${COPIES}))::int::text, 6, '0')
			END AS copy_id,
			'user-' || lpad((1 + floor(r_user * ${USERS}))::int::text, 5, '0') AS user_id,
			loaned::timestamp(3) AS start_date,
			(loaned + interval '30 days')::timestamp(3) AS due_date,
			CASE WHEN i <= ${ACTIVE} THEN NULL
				ELSE (loaned + (1 + r_ret * 44) * interval '1 day')::timestamp(3)
			END AS return_date
		FROM (
			SELECT i, r_copy, r_user, r_ret,
				CASE WHEN i <= ${ACTIVE}
					THEN timestamp '${REF}' - r_time * interval '60 days'
					ELSE timestamp '2021-01-01'
						+ r_time * (timestamp '${REF}' - interval '60 days' - timestamp '2021-01-01')
				END AS loaned
			FROM (
				SELECT i, random() AS r_copy, random() AS r_user,
					random() AS r_time, random() AS r_ret
				FROM generate_series(1, ${ROWS}) AS i
			) g
		) s
		ORDER BY start_date`);
}

// --- Pomiar -------------------------------------------------------------------

const now = () => performance.now();

async function timed<T>(fn: () => Promise<T>): Promise<[number, T]> {
	const t0 = now();
	const result = await fn();
	return [now() - t0, result];
}

const median = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	const m = Math.floor(s.length / 2);
	return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
};
const p95 = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)] ?? 0;
};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

type PlanNode = {
	"Node Type": string;
	"Parallel Aware"?: boolean;
	"Index Name"?: string;
	"Shared Hit Blocks"?: number;
	"Shared Read Blocks"?: number;
	Plans?: PlanNode[];
};

/** Węzły skanowania planu, np. „Index Only Scan (loan_active_due)”. */
function scanSummary(plan: PlanNode): string {
	const scans: string[] = [];
	const walk = (n: PlanNode) => {
		if (n["Node Type"].includes("Scan")) {
			const type = `${n["Parallel Aware"] ? "Parallel " : ""}${n["Node Type"]}`;
			scans.push(n["Index Name"] ? `${type} (${n["Index Name"]})` : type);
		}
		for (const child of n.Plans ?? []) walk(child);
	};
	walk(plan);
	return [...new Set(scans)].join(" + ");
}

/** Podpis wyniku niezależny od kolejności wierszy — do porównania wariantów. */
function signature(rows: unknown[]): string {
	const lines = rows.map((r) => JSON.stringify(r)).sort();
	return createHash("md5").update(lines.join("\n")).digest("hex");
}

// --- Zapytania odczytu --------------------------------------------------------

type ReadQuery = {
	id: string;
	label: string;
	expectedIndex: string | null;
	sql: (t: string) => string;
	params: unknown[][];
};

const sampleUsers = sample(RUNS, USERS, 7).map(userId);
const sampleLoans = sample(RUNS, ROWS, 11).map(loanId);
const sampleCopies = [
	...sample(8, ACTIVE, 13).map((k) => copyId(k * (COPIES / ACTIVE))),
	...sample(7, COPIES, 17).map(copyId),
];
const sampleDays = sample(RUNS, 2000, 19).map((d) => {
	const day = new Date(Date.UTC(2021, 1, 1) + d * 86_400_000);
	const next = new Date(day.getTime() + 86_400_000);
	const fmt = (x: Date) => x.toISOString().slice(0, 10);
	return [fmt(day), fmt(next)];
});

const READS: ReadQuery[] = [
	{
		id: "R1",
		label: "Wypożyczenie po loan_id",
		expectedIndex: "loan_pkey",
		sql: (t) => `SELECT * FROM ${t} WHERE loan_id = $1`,
		params: sampleLoans.map((id) => [id]),
	},
	{
		id: "R2",
		label: "Aktywne wypożyczenia czytelnika wg terminu",
		expectedIndex: "loan_active_user_due",
		sql: (t) =>
			`SELECT * FROM ${t} WHERE user_id = $1 AND return_date IS NULL ORDER BY due_date`,
		params: sampleUsers.map((u) => [u]),
	},
	{
		id: "R3",
		label: "Historia czytelnika (strona 20 wierszy)",
		expectedIndex: "loan_history_user_returned",
		sql: (t) =>
			`SELECT * FROM ${t} WHERE user_id = $1 AND return_date IS NOT NULL ORDER BY return_date DESC LIMIT 20`,
		params: sampleUsers.map((u) => [u]),
	},
	{
		id: "R4",
		label: "Aktywne wypożyczenie egzemplarza",
		expectedIndex: "loan_one_active_per_copy",
		sql: (t) => `SELECT * FROM ${t} WHERE copy_id = $1 AND return_date IS NULL`,
		params: sampleCopies.map((c) => [c]),
	},
	{
		id: "R5",
		label: "Lista aktywnych wg terminu (LIMIT 20)",
		expectedIndex: "loan_active_due",
		sql: (t) =>
			`SELECT * FROM ${t} WHERE return_date IS NULL ORDER BY due_date LIMIT 20`,
		params: [[]],
	},
	{
		id: "R6",
		label: "Liczba przeterminowanych",
		expectedIndex: "loan_active_due",
		sql: (t) =>
			`SELECT count(*)::int AS n FROM ${t} WHERE return_date IS NULL AND due_date < $1`,
		params: [[REF]],
	},
	{
		id: "R7",
		label: "Archiwum wg daty zwrotu (LIMIT 20)",
		expectedIndex: "loan_history_returned",
		sql: (t) =>
			`SELECT * FROM ${t} WHERE return_date IS NOT NULL ORDER BY return_date DESC LIMIT 20`,
		params: [[]],
	},
	{
		id: "R8",
		label: "Terminy zwrotu w ciągu jednego dnia",
		expectedIndex: "loan_due_date_idx",
		sql: (t) =>
			`SELECT * FROM ${t} WHERE due_date >= $1 AND due_date < $2 ORDER BY due_date`,
		params: sampleDays,
	},
	{
		id: "R9",
		label: "Liczba wypożyczeń w miesiącach (cała tabela)",
		expectedIndex: null,
		sql: (t) =>
			`SELECT date_trunc('month', start_date) AS m, count(*)::int AS n FROM ${t} GROUP BY 1 ORDER BY 1`,
		params: [[]],
	},
];

type ReadResult = {
	id: string;
	label: string;
	rows: number;
	medianMs: PerVariant<number>;
	p95Ms: PerVariant<number>;
	explainMs: PerVariant<number>;
	buffers: PerVariant<number>;
	plan: PerVariant<string>;
};

/** Kolejność wariantów w i-tym przebiegu (rotacja — żaden nie jest stale pierwszy). */
const rotated = (i: number) => {
	const k = i % VARIANTS.length;
	return [...VARIANTS.slice(k), ...VARIANTS.slice(0, k)];
};

const perVariant = <T>(make: () => T): PerVariant<T> => ({
	heap: make(),
	pk: make(),
	full: make(),
});

async function runRead(c: pg.Client, q: ReadQuery): Promise<ReadResult> {
	const res = {
		id: q.id,
		label: q.label,
		rows: 0,
		medianMs: {},
		p95Ms: {},
		explainMs: {},
		buffers: {},
		plan: {},
	} as ReadResult;
	const sqlOf = (key: VariantKey) => q.sql(table(key));
	const paramsAt = (i: number) => q.params[i % q.params.length] ?? [];
	for (const v of VARIANTS) {
		for (let i = 0; i < WARMUP; i++) await c.query(sqlOf(v.key), paramsAt(i));
	}
	// Przebiegi wariantów na przemian, z tymi samymi parametrami.
	const times = perVariant<number[]>(() => []);
	const signatures = new Map<number, string>();
	let rowsSum = 0;
	for (let i = 0; i < RUNS; i++) {
		for (const v of rotated(i)) {
			const [ms, r] = await timed(() => c.query(sqlOf(v.key), paramsAt(i)));
			times[v.key].push(ms);
			if (v.key === "full") rowsSum += r.rowCount ?? 0;
			const sig = signature(r.rows);
			const prev = signatures.get(i);
			if (prev === undefined) signatures.set(i, sig);
			else if (prev !== sig) {
				fail(`${q.id}: wariant ${v.key} zwrócił inny wynik niż pozostałe.`);
			}
		}
	}
	for (const v of VARIANTS) {
		const explain = await c.query(
			`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sqlOf(v.key)}`,
			paramsAt(0),
		);
		const top = explain.rows[0]["QUERY PLAN"][0] as {
			Plan: PlanNode;
			"Execution Time": number;
		};
		res.medianMs[v.key] = median(times[v.key]);
		res.p95Ms[v.key] = p95(times[v.key]);
		res.explainMs[v.key] = top["Execution Time"];
		res.buffers[v.key] =
			(top.Plan["Shared Hit Blocks"] ?? 0) +
			(top.Plan["Shared Read Blocks"] ?? 0);
		res.plan[v.key] = scanSummary(top.Plan);
	}
	res.rows = Math.round(rowsSum / RUNS);
	if (q.expectedIndex && !res.plan.full.includes(q.expectedIndex)) {
		console.warn(
			`  UWAGA ${q.id}: w wariancie full plan nie używa ${q.expectedIndex}: ${res.plan.full}`,
		);
	}
	return res;
}

// --- Operacje zapisu ----------------------------------------------------------

/**
 * Wykonuje polecenie q raz dla każdego argumentu ($1) i zwraca czas każdego
 * wykonania zmierzony na serwerze (ms) — bez opóźnienia sieci i klienta.
 * Przerywa, gdy polecenie zmieni inną liczbę wierszy niż oczekiwana.
 */
const RUN_OPS_FUNCTION = `
CREATE FUNCTION bench.run_ops(q text, args text[], expected bigint)
RETURNS float8[] LANGUAGE plpgsql AS $$
DECLARE
	a text;
	t0 timestamptz;
	n bigint;
	result float8[] := '{}';
BEGIN
	FOREACH a IN ARRAY args LOOP
		t0 := clock_timestamp();
		EXECUTE q USING a;
		GET DIAGNOSTICS n = ROW_COUNT;
		result := result || (extract(epoch FROM clock_timestamp() - t0) * 1000)::float8;
		IF n <> expected THEN
			RAISE EXCEPTION 'zmieniono % wierszy, oczekiwano %', n, expected;
		END IF;
	END LOOP;
	RETURN result;
END $$`;

type WriteTest = {
	id: string;
	label: string;
	/** Polecenie z jednym parametrem $1 (tekst). */
	sql: (t: string) => string;
	args: string[];
	reps: number;
	expectRows: number;
};

const activeIds = Array.from({ length: WRITE_OPS }, (_, k) =>
	loanId(1 + k * Math.floor(ACTIVE / WRITE_OPS)),
);
const returnedIds = Array.from({ length: WRITE_OPS }, (_, k) =>
	loanId(ACTIVE + 1 + k * Math.floor((ROWS - ACTIVE) / WRITE_OPS)),
);

const WRITES: WriteTest[] = [
	{
		id: "W1",
		label: "INSERT nowego wypożyczenia",
		sql: (t) =>
			`INSERT INTO ${t} (loan_id, copy_id, user_id, start_date, due_date)
			VALUES ('new-' || $1, 'copy-new-' || $1,
				'user-' || lpad((1 + $1::int % ${USERS})::text, 5, '0'),
				timestamp '${REF}', timestamp '${REF_DUE}')`,
		args: Array.from({ length: WRITE_OPS }, (_, k) => String(k)),
		reps: WRITE_REPS,
		expectRows: 1,
	},
	{
		id: "W2",
		label: "UPDATE: zwrot (return_date) po loan_id",
		sql: (t) =>
			`UPDATE ${t} SET return_date = timestamp '${REF}' WHERE loan_id = $1 AND return_date IS NULL`,
		args: activeIds,
		reps: WRITE_REPS,
		expectRows: 1,
	},
	{
		id: "W3",
		label: "UPDATE: przedłużenie terminu (due_date) po loan_id",
		sql: (t) =>
			`UPDATE ${t} SET due_date = due_date + interval '14 days' WHERE loan_id = $1`,
		args: activeIds,
		reps: WRITE_REPS,
		expectRows: 1,
	},
	{
		id: "W4",
		label: "DELETE po loan_id",
		sql: (t) => `DELETE FROM ${t} WHERE loan_id = $1`,
		args: returnedIds,
		reps: WRITE_REPS,
		expectRows: 1,
	},
	{
		id: "W5",
		label: `Masowy zwrot wszystkich aktywnych (${ACTIVE.toLocaleString("pl-PL")} wierszy)`,
		sql: (t) =>
			`UPDATE ${t} SET return_date = $1::timestamp WHERE return_date IS NULL`,
		args: [REF],
		reps: BULK_REPS,
		expectRows: ACTIVE,
	},
];

type WriteResult = {
	id: string;
	label: string;
	ops: number;
	reps: number;
	/** Mediana czasu jednej operacji (wszystkie przebiegi). */
	medianMs: PerVariant<number>;
	meanMs: PerVariant<number>;
};

async function runWrite(c: pg.Client, w: WriteTest): Promise<WriteResult> {
	const samples = perVariant<number[]>(() => []);
	for (let rep = 0; rep < w.reps; rep++) {
		for (const v of rotated(rep)) {
			const t = table(v.key);
			await c.query("CHECKPOINT");
			await c.query("BEGIN");
			try {
				const r = await c.query("SELECT bench.run_ops($1, $2, $3) AS ms", [
					w.sql(t),
					w.args,
					w.expectRows,
				]);
				samples[v.key].push(...(r.rows[0].ms as number[]));
			} catch (e) {
				await c.query("ROLLBACK");
				fail(`${w.id} (${v.key}): ${(e as Error).message}`);
			}
			// Wycofanie i VACUUM przywracają stan wyjściowy tabeli.
			await c.query("ROLLBACK");
			await c.query(`VACUUM ANALYZE ${t}`);
		}
	}
	const res = {
		id: w.id,
		label: w.label,
		ops: w.args.length,
		reps: w.reps,
		medianMs: {},
		meanMs: {},
	} as WriteResult;
	for (const v of VARIANTS) {
		res.medianMs[v.key] = median(samples[v.key]);
		res.meanMs[v.key] = mean(samples[v.key]);
	}
	return res;
}

// --- Raport -------------------------------------------------------------------

function fmt(x: number, comma = true): string {
	if (x === 0) return "0";
	const digits = x < 1 ? 3 : x < 10 ? 2 : x < 100 ? 1 : 0;
	const s = x.toFixed(digits);
	return comma ? s.replace(".", ",") : s;
}
const ratio = (a: number, b: number) =>
	`${fmt(a / b)}×`.replace(/^(\d+),0+×$/, "$1×");
const mb = (bytes: number) => fmt(bytes / 1024 / 1024);
const texEsc = (s: string) =>
	s
		.replace(/_/g, "\\_")
		.replace(/×/g, "\\(\\times\\)")
		.replace(/[\u00a0\u202f]/g, "\\,");

type Results = {
	environment: Record<string, string>;
	data: Record<string, number>;
	load: PerVariant<{ medianMs: number; runsMs: number[]; walBytes: number }>;
	indexBuild: { name: string; ms: number }[];
	indexBuildLoadMs: number;
	sizes: PerVariant<{ heap: number; indexes: number; total: number }>;
	reads: ReadResult[];
	writes: WriteResult[];
};

function markdown(r: Results): string {
	const L: string[] = [];
	L.push("# Test wydajnościowy indeksów tabeli wypożyczeń (loan)", "");
	L.push(
		"Wygenerowane przez `pnpm bench:loans` (scripts/bench/loan-indexes.ts).",
		"",
	);
	L.push("## Środowisko", "");
	for (const [k, v] of Object.entries(r.environment))
		L.push(`- **${k}:** ${v}`);
	L.push("", "## Dane", "");
	for (const [k, v] of Object.entries(r.data)) {
		L.push(`- ${k}: ${v.toLocaleString("pl-PL")}`);
	}
	L.push("", "## Ładowanie 1 000 000 wierszy (INSERT … SELECT)", "");
	L.push(
		"| Wariant | Mediana [s] | Przebiegi [s] | WAL [MB] | vs bez indeksów |",
	);
	L.push("|---|---:|---:|---:|---:|");
	for (const v of VARIANTS) {
		const x = r.load[v.key];
		L.push(
			`| ${v.label} | ${fmt(x.medianMs / 1000)} | ${x.runsMs.map((m) => fmt(m / 1000)).join(" / ")} | ${mb(x.walBytes)} | ${ratio(x.medianMs, r.load.heap.medianMs)} |`,
		);
	}
	const buildTotal = r.indexBuild.reduce((a, b) => a + b.ms, 0);
	L.push(
		"",
		`Wczytanie do tabeli bez indeksów, a potem budowa PK i 8 indeksów: ${fmt(r.indexBuildLoadMs / 1000)} s + ${fmt(buildTotal / 1000)} s = ${fmt((r.indexBuildLoadMs + buildTotal) / 1000)} s.`,
		"",
		"| Indeks | Czas budowy [s] |",
		"|---|---:|",
	);
	for (const b of r.indexBuild) L.push(`| ${b.name} | ${fmt(b.ms / 1000)} |`);
	L.push("", "## Rozmiar na dysku", "");
	L.push("| Wariant | Tabela [MB] | Indeksy [MB] | Razem [MB] |");
	L.push("|---|---:|---:|---:|");
	for (const v of VARIANTS) {
		const s = r.sizes[v.key];
		L.push(
			`| ${v.label} | ${mb(s.heap)} | ${mb(s.indexes)} | ${mb(s.total)} |`,
		);
	}
	L.push(
		"",
		`## Odczyty (mediana z ${RUNS} przebiegów po ${WARMUP} rozgrzewkowych) [ms]`,
		"",
	);
	L.push(
		"| | Zapytanie | Wiersze | bez indeksów | tylko PK | PK + 8 indeksów | Przyspieszenie | Plan (PK + 8 indeksów) |",
	);
	L.push("|---|---|---:|---:|---:|---:|---:|---|");
	for (const q of r.reads) {
		L.push(
			`| ${q.id} | ${q.label} | ${q.rows} | ${fmt(q.medianMs.heap)} | ${fmt(q.medianMs.pk)} | ${fmt(q.medianMs.full)} | ${ratio(q.medianMs.heap, q.medianMs.full)} | ${q.plan.full} |`,
		);
	}
	L.push("", "Plany pozostałych wariantów:", "");
	for (const q of r.reads) {
		L.push(`- ${q.id}: bez indeksów — ${q.plan.heap}; tylko PK — ${q.plan.pk}`);
	}
	L.push(
		"",
		"p95 [ms], czas wykonania na serwerze i liczba odczytanych stron 8 kB (EXPLAIN ANALYZE, BUFFERS):",
		"",
		"| | p95 bez ind. | p95 PK | p95 pełne | serwer bez ind. | serwer PK | serwer pełne | strony bez ind. | strony PK | strony pełne |",
		"|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
	);
	for (const q of r.reads) {
		L.push(
			`| ${q.id} | ${fmt(q.p95Ms.heap)} | ${fmt(q.p95Ms.pk)} | ${fmt(q.p95Ms.full)} | ${fmt(q.explainMs.heap)} | ${fmt(q.explainMs.pk)} | ${fmt(q.explainMs.full)} | ${q.buffers.heap} | ${q.buffers.pk} | ${q.buffers.full} |`,
		);
	}
	L.push(
		"",
		"## Zapisy na tabeli z 1 mln wierszy [ms na operację]",
		"",
		"Czas każdej operacji mierzony na serwerze (`clock_timestamp()` w funkcji `bench.run_ops`), w transakcji wycofywanej po przebiegu; mediana ze wszystkich przebiegów (w nawiasie średnia).",
		"",
	);
	L.push(
		"| | Operacja | Operacji × przebiegów | bez indeksów | tylko PK | PK + 8 indeksów | pełne / tylko PK | pełne / bez indeksów |",
	);
	L.push("|---|---|---:|---:|---:|---:|---:|---:|");
	const cell = (w: WriteResult, k: VariantKey) =>
		`${fmt(w.medianMs[k])} (${fmt(w.meanMs[k])})`;
	for (const w of r.writes) {
		L.push(
			`| ${w.id} | ${w.label} | ${w.ops} × ${w.reps} | ${cell(w, "heap")} | ${cell(w, "pk")} | ${cell(w, "full")} | ${ratio(w.medianMs.full, w.medianMs.pk)} | ${ratio(w.medianMs.full, w.medianMs.heap)} |`,
		);
	}
	return `${L.join("\n")}\n`;
}

function latex(r: Results): string {
	const L: string[] = [];
	const row = (cells: string[]) => `${cells.join(" & ")} \\\\`;
	L.push(
		"% Wygenerowane przez pnpm bench:loans (scripts/bench/loan-indexes.ts)",
	);
	L.push(
		"\\begin{table}[htbp]",
		"\\centering",
		"\\caption{Ładowanie 1\\,000\\,000 wierszy i rozmiar tabeli wypożyczeń w trzech wariantach. Opracowanie własne.}",
		"\\label{tab:bench-ladowanie}",
		"\\small",
		"\\begin{tabular}{@{}lrrrrr@{}}",
		"\\toprule",
		row([
			"\\textbf{Wariant}",
			"\\textbf{Ładowanie [s]}",
			"\\textbf{WAL [MB]}",
			"\\textbf{Tabela [MB]}",
			"\\textbf{Indeksy [MB]}",
			"\\textbf{Razem [MB]}",
		]),
		"\\midrule",
	);
	for (const v of VARIANTS) {
		const s = r.sizes[v.key];
		L.push(
			row([
				v.label,
				fmt(r.load[v.key].medianMs / 1000),
				mb(r.load[v.key].walBytes),
				mb(s.heap),
				mb(s.indexes),
				mb(s.total),
			]),
		);
	}
	L.push("\\bottomrule", "\\end{tabular}", "\\end{table}", "");

	L.push(
		"\\begin{table}[htbp]",
		"\\centering",
		`\\caption{Czas zapytań odczytu (mediana z ${RUNS} przebiegów, ms) i plan wykonania w wariancie z indeksami. Opracowanie własne.}`,
		"\\label{tab:bench-odczyty}",
		"\\footnotesize",
		"\\begin{tabular}{@{}l>{\\raggedright\\arraybackslash}p{0.27\\linewidth}rrrr>{\\raggedright\\arraybackslash}p{0.25\\linewidth}@{}}",
		"\\toprule",
		row([
			"",
			"\\textbf{Zapytanie}",
			"\\textbf{Bez ind.}",
			"\\textbf{PK}",
			"\\textbf{PK+8}",
			"\\textbf{Zysk}",
			"\\textbf{Plan (PK+8)}",
		]),
		"\\midrule",
	);
	for (const q of r.reads) {
		L.push(
			row([
				q.id,
				texEsc(q.label),
				fmt(q.medianMs.heap),
				fmt(q.medianMs.pk),
				fmt(q.medianMs.full),
				texEsc(ratio(q.medianMs.heap, q.medianMs.full)),
				`\\texttt{${texEsc(q.plan.full)}}`,
			]),
		);
	}
	L.push("\\bottomrule", "\\end{tabular}", "\\end{table}", "");

	L.push(
		"\\begin{table}[htbp]",
		"\\centering",
		"\\caption{Czas operacji zapisu na tabeli z 1\\,000\\,000 wierszy (mediana, ms na operację, pomiar na serwerze). Opracowanie własne.}",
		"\\label{tab:bench-zapisy}",
		"\\footnotesize",
		"\\begin{tabular}{@{}l>{\\raggedright\\arraybackslash}p{0.40\\linewidth}rrrr@{}}",
		"\\toprule",
		row([
			"",
			"\\textbf{Operacja}",
			"\\textbf{Bez ind.}",
			"\\textbf{PK}",
			"\\textbf{PK+8}",
			"\\textbf{PK+8 / PK}",
		]),
		"\\midrule",
	);
	for (const w of r.writes) {
		L.push(
			row([
				w.id,
				texEsc(w.label),
				fmt(w.medianMs.heap),
				fmt(w.medianMs.pk),
				fmt(w.medianMs.full),
				texEsc(ratio(w.medianMs.full, w.medianMs.pk)),
			]),
		);
	}
	L.push("\\bottomrule", "\\end{tabular}", "\\end{table}", "");
	return `${L.join("\n")}\n`;
}

// --- Główny przebieg ----------------------------------------------------------

async function main() {
	const c = new pg.Client({ connectionString: benchUrl() });
	await c.connect();
	const started = Date.now();
	const log = (msg: string) =>
		console.log(
			`[${((Date.now() - started) / 1000).toFixed(0).padStart(4)} s] ${msg}`,
		);

	const setting = async (name: string) =>
		(await c.query(`SHOW ${name}`)).rows[0][name] as string;
	const environment: Record<string, string> = {
		Data: new Date().toISOString().slice(0, 16).replace("T", " "),
		PostgreSQL: (await c.query("SELECT version()")).rows[0].version,
		CPU: `${os.cpus()[0]?.model ?? "?"} (${os.cpus().length} wątków)`,
		RAM: `${Math.round(os.totalmem() / 1024 ** 3)} GB`,
		shared_buffers: await setting("shared_buffers"),
		work_mem: await setting("work_mem"),
		max_parallel_workers_per_gather: await setting(
			"max_parallel_workers_per_gather",
		),
	};

	await c.query("DROP SCHEMA IF EXISTS bench CASCADE");
	await c.query("CREATE SCHEMA bench");
	await c.query(RUN_OPS_FUNCTION);

	log(`Generowanie ${ROWS.toLocaleString("pl-PL")} wierszy źródłowych…`);
	await generateSource(c);
	await c.query("VACUUM ANALYZE bench.loan_src");
	const stats = (
		await c.query(`SELECT count(*)::int AS rows,
			count(*) FILTER (WHERE return_date IS NULL)::int AS active,
			count(*) FILTER (WHERE return_date IS NULL AND due_date < '${REF}')::int AS overdue,
			count(*) FILTER (WHERE return_date > due_date)::int AS returned_late,
			count(DISTINCT user_id)::int AS users,
			count(DISTINCT copy_id)::int AS copies
			FROM bench.loan_src`)
	).rows[0];
	const data = {
		Wypożyczenia: stats.rows,
		Aktywne: stats.active,
		"Aktywne przeterminowane": stats.overdue,
		"Zwrócone po terminie": stats.returned_late,
		Czytelnicy: stats.users,
		Egzemplarze: stats.copies,
	};

	// Ładowanie
	const load = {} as Results["load"];
	for (const v of VARIANTS) {
		const runsMs: number[] = [];
		const wal: number[] = [];
		for (let rep = 0; rep < LOAD_REPS; rep++) {
			await createVariant(c, v.key);
			await c.query("CHECKPOINT");
			const lsn0 = (await c.query("SELECT pg_current_wal_lsn() AS l")).rows[0]
				.l;
			const [ms] = await timed(() =>
				c.query(`INSERT INTO ${table(v.key)} SELECT * FROM bench.loan_src`),
			);
			const walBytes = (
				await c.query(
					"SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), $1)::bigint AS b",
					[lsn0],
				)
			).rows[0].b;
			runsMs.push(ms);
			wal.push(Number(walBytes));
		}
		await c.query(`VACUUM ANALYZE ${table(v.key)}`);
		load[v.key] = { medianMs: median(runsMs), runsMs, walBytes: median(wal) };
		log(
			`Ładowanie ${v.label}: ${runsMs.map((m) => fmt(m / 1000, false)).join(" / ")} s`,
		);
	}

	// Budowa indeksów po załadowaniu danych (informacyjnie)
	await c.query("DROP TABLE IF EXISTS bench.loan_build");
	await c.query(createTableSql("loan_build"));
	await c.query("CHECKPOINT");
	const [indexBuildLoadMs] = await timed(() =>
		c.query("INSERT INTO bench.loan_build SELECT * FROM bench.loan_src"),
	);
	const indexBuild: Results["indexBuild"] = [];
	const [pkMs] = await timed(() =>
		c.query(
			`ALTER TABLE bench.loan_build ADD CONSTRAINT "build_pkey" PRIMARY KEY (loan_id)`,
		),
	);
	indexBuild.push({ name: "loan_pkey (PRIMARY KEY)", ms: pkMs });
	for (const ix of SECONDARY_INDEXES) {
		const [ms] = await timed(() =>
			c.query(indexSql("loan_build", ix, "build_")),
		);
		indexBuild.push({ name: ix.name, ms });
	}
	await c.query("DROP TABLE bench.loan_build");
	log("Budowa indeksów po załadowaniu: gotowe");

	// Kontrola: identyczne dane we wszystkich wariantach
	for (const v of VARIANTS) {
		const n = (await c.query(`SELECT count(*)::int AS n FROM ${table(v.key)}`))
			.rows[0].n;
		if (n !== ROWS) fail(`${v.key}: ${n} wierszy zamiast ${ROWS}.`);
	}

	// Rozmiar
	const sizes = {} as Results["sizes"];
	for (const v of VARIANTS) {
		const s = (
			await c.query(
				`SELECT pg_relation_size($1::regclass) AS heap,
					pg_indexes_size($1::regclass) AS indexes,
					pg_total_relation_size($1::regclass) AS total`,
				[table(v.key)],
			)
		).rows[0];
		sizes[v.key] = {
			heap: Number(s.heap),
			indexes: Number(s.indexes),
			total: Number(s.total),
		};
	}

	// Odczyty
	const reads: ReadResult[] = [];
	for (const q of READS) {
		const r = await runRead(c, q);
		reads.push(r);
		log(
			`${q.id} ${q.label}: ${VARIANTS.map((v) => `${fmt(r.medianMs[v.key], false)} ms`).join(" / ")}`,
		);
	}

	// Zapisy
	const writes: WriteResult[] = [];
	for (const w of WRITES) {
		const r = await runWrite(c, w);
		writes.push(r);
		log(
			`${w.id} ${w.label}: ${VARIANTS.map((v) => `${fmt(r.medianMs[v.key], false)} ms`).join(" / ")} na operację`,
		);
	}

	await c.end();

	const results: Results = {
		environment,
		data,
		load,
		indexBuild,
		indexBuildLoadMs,
		sizes,
		reads,
		writes,
	};
	writeResults(results);
}

function writeResults(results: Results, withJson = true): void {
	mkdirSync(OUT_DIR, { recursive: true });
	if (withJson) {
		writeFileSync(
			path.join(OUT_DIR, "loan-indexes.json"),
			`${JSON.stringify(results, null, "\t")}\n`,
		);
	}
	writeFileSync(path.join(OUT_DIR, "loan-indexes.md"), markdown(results));
	writeFileSync(path.join(OUT_DIR, "loan-indexes.tex"), latex(results));
	console.log(
		`Wyniki: ${path.relative(process.cwd(), OUT_DIR)}/loan-indexes.{md,tex${withJson ? ",json" : ""}}`,
	);
}

if (process.argv.includes("--report")) {
	const saved = readFileSync(path.join(OUT_DIR, "loan-indexes.json"), "utf8");
	writeResults(JSON.parse(saved) as Results, false);
} else {
	await main();
}
