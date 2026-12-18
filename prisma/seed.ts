import "dotenv/config";
import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";
import { isbn13CheckDigit } from "../src/lib/isbn";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
	throw new Error("DATABASE_URL is required to run the seed");
}

const prisma = new PrismaClient({
	adapter: new PrismaPg({ connectionString: DATABASE_URL }),
});

const COUNTS = {
	librarians: 2,
	members: 250,
	authors: 400,
	publishers: 50,
	genres: 20,
	books: 800,
	maxEditionsPerBook: 4,
	reservations: 60,
	translators: 40,
} as const;

const PASSWORD = "12341234";
const LOAN_DAYS = 14;
const BATCH = 500;

const FIRST_NAMES = [
	"Anna",
	"Piotr",
	"Maria",
	"Jan",
	"Katarzyna",
	"Tomasz",
	"Agnieszka",
	"Michał",
	"Magdalena",
	"Krzysztof",
	"Joanna",
	"Paweł",
	"Aleksandra",
	"Marcin",
	"Ewa",
	"Andrzej",
	"Natalia",
	"Łukasz",
	"Barbara",
	"Jakub",
	"Monika",
	"Mateusz",
	"Zofia",
	"Adam",
	"Julia",
	"Wojciech",
	"Karolina",
	"Grzegorz",
	"Aleksander",
	"Iwona",
];

const LAST_NAMES = [
	"Nowak",
	"Kowalski",
	"Wiśniewski",
	"Wójcik",
	"Kowalczyk",
	"Kamiński",
	"Lewandowski",
	"Zieliński",
	"Szymański",
	"Woźniak",
	"Dąbrowski",
	"Kozłowski",
	"Jankowski",
	"Mazur",
	"Kwiatkowski",
	"Krawczyk",
	"Piotrowski",
	"Grabowski",
	"Nowakowski",
	"Pawłowski",
	"Michalski",
	"Nowicki",
	"Adamczyk",
	"Dudek",
	"Zając",
	"Wieczorek",
	"Jabłoński",
	"Król",
	"Majewski",
	"Olszewski",
];

const PUBLISHER_NAMES = [
	"Wydawnictwo Literackie",
	"Znak",
	"Czarne",
	"W.A.B.",
	"Rebis",
	"Prószyński i S-ka",
	"Świat Książki",
	"Albatros",
	"Muza",
	"PWN",
	"Ossolineum",
	"Czytelnik",
	"Iskry",
	"Książka i Wiedza",
	"Nasza Księgarnia",
	"Egmont",
	"Powergraph",
	"Mag",
	"Fabryka Słów",
	"SQN",
	"Insignis",
	"Otwarte",
	"Agora",
	"Czerwone i Czarne",
	"Dowody na Istnienie",
	"Karakter",
	"Lokator",
	"Nisza",
	"ArtRage",
	"BookRage",
	"Sonia Draga",
	"Jaguar",
	"Wilga",
	"Zielona Sowa",
	"Bellona",
	"RM",
	"Pascal",
	"Olesiejuk",
	"Edipresse",
	"Bauer",
	"Publicat",
	"Wydawnictwo Uniwersytetu Wrocławskiego",
	"Universitas",
	"Austeria",
	"Ha!art",
	"Krytyka Polityczna",
	"Czarna Owca",
	"Wydawnictwo Dolnośląskie",
	"Helion",
	"Onepress",
];

const GENRE_NAMES = [
	"Powieść",
	"Kryminał",
	"Fantastyka",
	"Science fiction",
	"Romans",
	"Biografia",
	"Historia",
	"Popularnonaukowa",
	"Dla dzieci",
	"Dla młodzieży",
	"Poezja",
	"Dramat",
	"Esej",
	"Reportaż",
	"Thriller",
	"Horror",
	"Przygodowa",
	"Publicystyka",
	"Filozofia",
	"Informatyka",
];

/** Słownik krajów: kody ISO 3166-1 alpha-2. */
const COUNTRIES = [
	{ id: "PL", fullCountryName: "Polska" },
	{ id: "GB", fullCountryName: "Wielka Brytania" },
	{ id: "US", fullCountryName: "Stany Zjednoczone" },
	{ id: "DE", fullCountryName: "Niemcy" },
	{ id: "AT", fullCountryName: "Austria" },
	{ id: "FR", fullCountryName: "Francja" },
	{ id: "BE", fullCountryName: "Belgia" },
	{ id: "RU", fullCountryName: "Rosja" },
	{ id: "UA", fullCountryName: "Ukraina" },
	{ id: "ES", fullCountryName: "Hiszpania" },
	{ id: "AR", fullCountryName: "Argentyna" },
	{ id: "IT", fullCountryName: "Włochy" },
	{ id: "CZ", fullCountryName: "Czechy" },
	{ id: "SE", fullCountryName: "Szwecja" },
	{ id: "NO", fullCountryName: "Norwegia" },
	{ id: "JP", fullCountryName: "Japonia" },
	{ id: "CA", fullCountryName: "Kanada" },
	{ id: "IE", fullCountryName: "Irlandia" },
] as const;

/** Słownik języków: kody ISO 639-2, trzy litery (np. „cat” — kataloński). */
const LANGUAGES = [
	{ code: "pol", languageName: "polski" },
	{ code: "eng", languageName: "angielski" },
	{ code: "deu", languageName: "niemiecki" },
	{ code: "fra", languageName: "francuski" },
	{ code: "rus", languageName: "rosyjski" },
	{ code: "ukr", languageName: "ukraiński" },
	{ code: "spa", languageName: "hiszpański" },
	{ code: "cat", languageName: "kataloński" },
	{ code: "ita", languageName: "włoski" },
	{ code: "ces", languageName: "czeski" },
	{ code: "swe", languageName: "szwedzki" },
	{ code: "nor", languageName: "norweski" },
	{ code: "jpn", languageName: "japoński" },
] as const;

type LanguageCode = (typeof LANGUAGES)[number]["code"];
type CountryId = (typeof COUNTRIES)[number]["id"];

/** Kraj pochodzenia autora piszącego w danym języku. */
const COUNTRIES_BY_LANGUAGE: Record<LanguageCode, readonly CountryId[]> = {
	pol: ["PL"],
	eng: ["GB", "US", "CA", "IE"],
	deu: ["DE", "AT"],
	fra: ["FR", "BE"],
	rus: ["RU"],
	ukr: ["UA"],
	spa: ["ES", "AR"],
	cat: ["ES"],
	ita: ["IT"],
	ces: ["CZ"],
	swe: ["SE"],
	nor: ["NO"],
	jpn: ["JP"],
};

/** Słowa do budowy tytułów oryginalnych przekładów: [przymiotniki, rzeczowniki]. */
const ORIGINAL_TITLE_WORDS: Record<
	Exclude<LanguageCode, "pol">,
	readonly [readonly string[], readonly string[]]
> = {
	eng: [
		["The Silent", "The Lost", "The Last", "The Hidden", "The Golden"],
		["Garden", "Bridge", "House", "Key", "Shadow", "City"],
	],
	deu: [
		["Der stille", "Der letzte", "Der verborgene", "Der goldene"],
		["Garten", "Wald", "Schlüssel", "Schatten", "Traum"],
	],
	fra: [
		["Le jardin", "La maison", "Le pont", "La clé", "L'ombre"],
		["perdu", "oublié", "secret", "silencieux", "doré"],
	],
	rus: [
		["Тихий", "Последний", "Забытый", "Золотой"],
		["сад", "дом", "мост", "ключ", "город"],
	],
	ukr: [
		["Тихий", "Останній", "Забутий", "Золотий"],
		["сад", "дім", "міст", "ключ", "ліс"],
	],
	spa: [
		["El jardín", "La casa", "El puente", "La llave", "La sombra"],
		["perdido", "olvidado", "secreto", "dorado"],
	],
	cat: [
		["El jardí", "La casa", "El pont", "La clau", "L'ombra"],
		["perdut", "oblidat", "secret", "daurat"],
	],
	ita: [
		["Il giardino", "La casa", "Il ponte", "La chiave", "L'ombra"],
		["perduto", "segreto", "dorato", "dimenticato"],
	],
	ces: [
		["Tichá", "Poslední", "Ztracená", "Zlatá"],
		["zahrada", "cesta", "řeka", "noc"],
	],
	swe: [
		["Den tysta", "Den sista", "Den gömda", "Den gyllene"],
		["trädgården", "bron", "nyckeln", "skuggan"],
	],
	nor: [
		["Den stille", "Den siste", "Den skjulte", "Den gylne"],
		["hagen", "broen", "nøkkelen", "skyggen"],
	],
	jpn: [
		["Shizuka na", "Saigo no", "Kakureta", "Kin'iro no"],
		["niwa", "hashi", "ie", "kage", "yume"],
	],
};

const DESCRIPTION_TEMPLATES = [
	(noun: string) =>
		`Wielowątkowa opowieść, w której ${noun} staje się świadkiem losów kilku pokoleń jednej rodziny.`,
	(noun: string) =>
		`Kameralna historia o pamięci, stracie i powrotach. Motywem przewodnim jest ${noun}.`,
	(noun: string) =>
		`Trzymająca w napięciu fabuła, w której ${noun} skrywa tajemnicę sprzed lat.`,
	(noun: string) =>
		`Zbiór obserwacji i refleksji, dla których punktem wyjścia jest ${noun}.`,
	(noun: string) =>
		`Książka o dorastaniu i wyborach, które zmieniają wszystko — a ${noun} jest ich cichym tłem.`,
] as const;

const POLISH_CITIES = [
	"Warszawa",
	"Kraków",
	"Wrocław",
	"Poznań",
	"Gdańsk",
	"Łódź",
	"Lublin",
	"Katowice",
] as const;

/** Pierwsze dwie cyfry kodów pocztowych miast, żeby adresy były wiarygodne. */
const POSTAL_PREFIXES: Record<(typeof POLISH_CITIES)[number], string[]> = {
	Warszawa: ["00", "01", "02", "03", "04"],
	Kraków: ["30", "31"],
	Wrocław: ["50", "51", "52", "53", "54"],
	Poznań: ["60", "61"],
	Gdańsk: ["80"],
	Łódź: ["90", "91", "92", "93", "94"],
	Lublin: ["20"],
	Katowice: ["40"],
};

const STREET_NAMES = [
	"ul. Długa",
	"ul. Krótka",
	"ul. Lipowa",
	"ul. Polna",
	"ul. Leśna",
	"ul. Słoneczna",
	"ul. Ogrodowa",
	"ul. Kościuszki",
	"ul. Mickiewicza",
	"ul. Sienkiewicza",
	"ul. Słowackiego",
	"ul. Kwiatowa",
	"ul. Szkolna",
	"ul. Parkowa",
	"al. Niepodległości",
	"al. Wojska Polskiego",
	"pl. Wolności",
] as const;

/** Wydawnictwa zagraniczne z adresem w lokalnym formacie — uzupełniają polskie z PUBLISHER_NAMES. */
const FOREIGN_PUBLISHERS = [
	{
		publisherName: "Penguin Books",
		address: {
			street: "High Street",
			buildingNumber: "80",
			postalCode: "WC2R 0RL",
			city: "Londyn",
			countryId: "GB",
		},
	},
	{
		publisherName: "Gallimard",
		address: {
			street: "rue du Bac",
			buildingNumber: "5",
			postalCode: "75007",
			city: "Paryż",
			countryId: "FR",
		},
	},
	{
		publisherName: "Suhrkamp",
		address: {
			street: "Torstraße",
			buildingNumber: "44",
			postalCode: "10119",
			city: "Berlin",
			countryId: "DE",
		},
	},
	{
		publisherName: "Anagrama",
		address: {
			street: "Carrer de Pau Claris",
			buildingNumber: "172",
			postalCode: "08037",
			city: "Barcelona",
			countryId: "ES",
		},
	},
	{
		publisherName: "Einaudi",
		address: {
			street: "Via Roma",
			buildingNumber: "2",
			postalCode: "10121",
			city: "Turyn",
			countryId: "IT",
		},
	},
	{
		publisherName: "Bonnier",
		address: {
			street: "Sveavägen",
			buildingNumber: "56",
			postalCode: "111 34",
			city: "Sztokholm",
			countryId: "SE",
		},
	},
] as const;

/** Słownik typów okładek z wagami losowania (suma 1). */
const COVER_TYPES = [
	{ coverType: "miękka", weight: 0.5 },
	{ coverType: "twarda", weight: 0.35 },
	{ coverType: "zintegrowana", weight: 0.1 },
	{ coverType: "spiralna", weight: 0.05 },
] as const;

const ROMAN_CENTURIES: Record<number, string> = {
	19: "XIX",
	20: "XX",
	21: "XXI",
};

const TITLE_ADJECTIVES = [
	"Cichy",
	"Zaginiony",
	"Ostatni",
	"Pierwszy",
	"Czerwony",
	"Biały",
	"Czarny",
	"Złoty",
	"Srebrny",
	"Ukryty",
	"Daleki",
	"Bliski",
	"Stary",
	"Nowy",
	"Wielki",
	"Mały",
	"Dziki",
	"Spokojny",
	"Burzliwy",
	"Wieczny",
];

const TITLE_NOUNS = [
	"ogród",
	"las",
	"most",
	"dom",
	"klucz",
	"list",
	"sekret",
	"cień",
	"światło",
	"morze",
	"góry",
	"miasto",
	"droga",
	"czas",
	"sen",
	"głos",
	"zwierciadło",
	"księżyc",
	"słońce",
	"wiatr",
];

const TITLE_SUFFIXES = [
	"nad Wisłą",
	"w nocy",
	"bez końca",
	"po burzy",
	"na krańcu świata",
	"w deszczu",
	"pod śniegiem",
	"wśród gwiazd",
	"dla nieobecnych",
	"i inne historie",
];

/** Mulberry32 — deterministyczny PRNG. */
function createRng(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function pick<T>(rng: () => number, items: readonly T[]): T {
	const item = items[Math.floor(rng() * items.length)];
	if (item === undefined) {
		throw new Error("Cannot pick from empty list");
	}
	return item;
}

function pickN<T>(rng: () => number, items: readonly T[], n: number): T[] {
	const copy = [...items];
	const result: T[] = [];
	const count = Math.min(n, copy.length);
	for (let i = 0; i < count; i++) {
		const idx = Math.floor(rng() * copy.length);
		const [chosen] = copy.splice(idx, 1);
		if (chosen !== undefined) result.push(chosen);
	}
	return result;
}

/** Wiersz Person: imiona i nazwisko użytkownika, autora lub tłumacza. */
type PersonRow = {
	id: string;
	firstName: string;
	middleName: string | null;
	lastName: string;
};

/** Drugie imię ma ok. 10% osób. */
function randomMiddleName(rng: () => number, firstName: string): string | null {
	if (rng() >= 0.1) return null;
	const middle = pick(rng, FIRST_NAMES);
	return middle === firstName ? null : middle;
}

type AddressRow = {
	id: string;
	street: string;
	buildingNumber: string;
	apartmentNumber: string | null;
	postalCode: string;
	city: string;
	countryId: string;
};

/** Polski adres: ulica, numer budynku (czasem z literą), często lokal; kod zgodny z miastem. */
function randomPolishAddress(
	rng: () => number,
	city: (typeof POLISH_CITIES)[number] = pick(rng, POLISH_CITIES),
): AddressRow {
	const letter = rng() < 0.1 ? pick(rng, ["A", "B", "C"]) : "";
	const prefix = pick(rng, POSTAL_PREFIXES[city]);
	const suffix = String(Math.floor(rng() * 1000)).padStart(3, "0");
	return {
		id: randomUUID(),
		street: pick(rng, STREET_NAMES),
		buildingNumber: `${1 + Math.floor(rng() * 120)}${letter}`,
		apartmentNumber: rng() < 0.6 ? String(1 + Math.floor(rng() * 60)) : null,
		postalCode: `${prefix}-${suffix}`,
		city,
		countryId: "PL",
	};
}

/** Rok powstania jako tekst: zwykle dokładny, czasem przybliżony („ok. 1850”, „XIX w.”). */
function formatOriginalPublishDate(rng: () => number, year: number): string {
	const roll = rng();
	if (roll < 0.1) return `ok. ${year}`;
	if (roll < 0.15) return `${ROMAN_CENTURIES[Math.ceil(year / 100)]} w.`;
	return String(year);
}

/** Losuje element według wag (suma wag = 1). */
function pickWeighted<T extends { weight: number }>(
	rng: () => number,
	items: readonly T[],
): T {
	let roll = rng();
	for (const item of items) {
		roll -= item.weight;
		if (roll < 0) return item;
	}
	return items[items.length - 1] as T;
}

function daysAgo(rng: () => number, minDays: number, maxDays: number): Date {
	const days = minDays + Math.floor(rng() * (maxDays - minDays + 1));
	const d = new Date();
	d.setHours(12, 0, 0, 0);
	d.setDate(d.getDate() - days);
	return d;
}

function addDays(date: Date, days: number): Date {
	const d = new Date(date);
	d.setDate(d.getDate() + days);
	return d;
}

/** Przycina datę do chwili obecnej — seed nie tworzy zdarzeń w przyszłości. */
function notAfterNow(date: Date): Date {
	const now = new Date();
	return date > now ? now : date;
}

/** "Prószyński i S-ka" -> "proszynskiiska" — do generowania adresów www/e-mail. */
function slugify(text: string): string {
	return text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/ł/g, "l")
		.replace(/Ł/g, "L")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");
}

/** Kolejny ISBN-13 z prefiksem 978 i poprawną cyfrą kontrolną. */
function nextIsbn(n: number): string {
	const first12 = `978${String(n).padStart(9, "0")}`;
	return `${first12}${isbn13CheckDigit(first12)}`;
}

function peselForIndex(i: number): string {
	return String(90000000000 + i).slice(0, 11);
}

async function createManyBatched<T>(
	label: string,
	rows: T[],
	insert: (batch: T[]) => Promise<unknown>,
) {
	for (let i = 0; i < rows.length; i += BATCH) {
		const batch = rows.slice(i, i + BATCH);
		await insert(batch);
		console.log(
			`  ${label}: ${Math.min(i + BATCH, rows.length)}/${rows.length}`,
		);
	}
}

/**
 * Struktura bazy (tabele, CHECK, indeksy, wyzwalacze, widoki) powstaje
 * wyłącznie ze skryptów database/*.sql (`pnpm db:create`); seed wstawia dane.
 */
async function assertStructure() {
	const [row] = await prisma.$queryRaw<{ book: string | null }[]>`
		SELECT to_regclass('public.book')::text AS book`;
	if (!row?.book) {
		throw new Error(
			"Brak struktury bazy. Najpierw uruchom `pnpm db:create` (database/*.sql).",
		);
	}
}

/**
 * Usuwa dane wszystkich tabel poza słownikami role, status i tech_status
 * (04_dictionaries.sql). TRUNCATE nie uruchamia wyzwalaczy wierszowych.
 */
async function wipe() {
	console.log("Clearing existing data…");
	await prisma.$executeRawUnsafe(`
		TRUNCATE TABLE
			loan, reservation, copy, edition, cover, book_genre, author_genre,
			book_author, book, author, publisher_address, publisher, genre,
			session, account, verification, user_phone, user_address, "user",
			phone, person, address, country, language
		CASCADE`);
}

async function seedUsers(passwordHash: string) {
	const rng = createRng(1);
	const users: {
		id: string;
		name: string;
		email: string;
		emailVerified: boolean;
		personId: string;
		pesel: string;
		roleId: "LIBRARIAN" | "MEMBER";
		active: boolean;
	}[] = [];
	const persons: PersonRow[] = [];
	const nextPersonId = (firstName: string, lastName: string) => {
		const id = randomUUID();
		const middleName = randomMiddleName(rng, firstName);
		persons.push({ id, firstName, middleName, lastName });
		return id;
	};
	const addresses: AddressRow[] = [];
	const userAddresses: {
		userId: string;
		addressId: string;
		addressType: "MAIN" | "CORRESPONDENCE";
	}[] = [];
	const phones: { id: string; number: string }[] = [];
	const phoneIds = new Map<string, string>();
	const userPhones: { userId: string; phoneId: string }[] = [];
	const userPhoneKeys = new Set<string>();
	/** Jeden wiersz Phone na numer (UNIQUE), użytkownicy przez UserPhone (M:N). */
	const linkPhone = (userId: string, number: string) => {
		let phoneId = phoneIds.get(number);
		if (!phoneId) {
			phoneId = randomUUID();
			phoneIds.set(number, phoneId);
			phones.push({ id: phoneId, number });
		}
		const key = `${userId}:${phoneId}`;
		if (!userPhoneKeys.has(key)) {
			userPhoneKeys.add(key);
			userPhones.push({ userId, phoneId });
		}
	};
	let previousMainId: string | null = null;
	let previousLandline: string | null = null;
	/**
	 * Adres zamieszkania (MAIN): ok. 10% czytelników mieszka z poprzednim
	 * (gospodarstwo domowe — wspólny wiersz Address, związek M:N).
	 * Ok. 15% ma dodatkowo adres korespondencyjny.
	 * Telefony: pierwszy komórkowy według numeru konta, czasem drugi i trzeci.
	 * Domownik dzieli z poprzednim czytelnikiem także telefon stacjonarny
	 * (wspólny wiersz Phone, związek M:N).
	 */
	const addContacts = (userId: string, phonePrefix: string, n: number) => {
		const shareHousehold = previousMainId !== null && rng() < 0.1;
		let mainId: string;
		if (shareHousehold && previousMainId) {
			mainId = previousMainId;
		} else {
			const address = randomPolishAddress(rng);
			addresses.push(address);
			mainId = address.id;
		}
		userAddresses.push({ userId, addressId: mainId, addressType: "MAIN" });
		previousMainId = mainId;
		if (rng() < 0.15) {
			const correspondence = randomPolishAddress(rng);
			addresses.push(correspondence);
			userAddresses.push({
				userId,
				addressId: correspondence.id,
				addressType: "CORRESPONDENCE",
			});
		}
		linkPhone(userId, `${phonePrefix}${String(100000 + n).slice(0, 6)}`);
		if (shareHousehold && previousLandline) {
			linkPhone(userId, previousLandline);
		} else if (rng() < 0.25) {
			previousLandline = `+4822${6000000 + n}`;
			linkPhone(userId, previousLandline);
		} else {
			previousLandline = null;
		}
		if (rng() < 0.05) {
			linkPhone(userId, `+48600${String(200000 + n)}`);
		}
	};
	const accounts: {
		id: string;
		accountId: string;
		providerId: string;
		userId: string;
		password: string;
	}[] = [];

	for (let i = 1; i <= COUNTS.librarians; i++) {
		const id = randomUUID();
		const firstName = pick(rng, FIRST_NAMES);
		const lastName = pick(rng, LAST_NAMES);
		users.push({
			id,
			name: `${firstName} ${lastName}`,
			email: `bibliotekarz${i}@example.com`,
			emailVerified: true,
			personId: nextPersonId(firstName, lastName),
			pesel: peselForIndex(i),
			roleId: "LIBRARIAN",
			active: true,
		});
		addContacts(id, "+48500", i);
		accounts.push({
			id: randomUUID(),
			accountId: id,
			providerId: "credential",
			userId: id,
			password: passwordHash,
		});
	}

	for (let i = 1; i <= COUNTS.members; i++) {
		const id = randomUUID();
		const firstName = pick(rng, FIRST_NAMES);
		const lastName = pick(rng, LAST_NAMES);
		users.push({
			id,
			name: `${firstName} ${lastName}`,
			email: `czytelnik${i}@example.com`,
			emailVerified: true,
			personId: nextPersonId(firstName, lastName),
			pesel: peselForIndex(COUNTS.librarians + i),
			roleId: "MEMBER",
			active: true,
		});
		addContacts(id, "+48501", i);
		accounts.push({
			id: randomUUID(),
			accountId: id,
			providerId: "credential",
			userId: id,
			password: passwordHash,
		});
	}

	await createManyBatched("addresses", addresses, (batch) =>
		prisma.address.createMany({ data: batch }),
	);
	await createManyBatched("persons", persons, (batch) =>
		prisma.person.createMany({ data: batch }),
	);
	await createManyBatched("users", users, (batch) =>
		prisma.user.createMany({ data: batch }),
	);
	await createManyBatched("accounts", accounts, (batch) =>
		prisma.account.createMany({ data: batch }),
	);
	await createManyBatched("user addresses", userAddresses, (batch) =>
		prisma.userAddress.createMany({ data: batch }),
	);
	await createManyBatched("phones", phones, (batch) =>
		prisma.phone.createMany({ data: batch }),
	);
	await createManyBatched("user phones", userPhones, (batch) =>
		prisma.userPhone.createMany({ data: batch }),
	);

	return users.filter((u) => u.roleId === "MEMBER").map((u) => u.id);
}

async function seedDictionaries() {
	await prisma.country.createMany({
		data: [...COUNTRIES],
		skipDuplicates: true,
	});
	await prisma.language.createMany({
		data: [...LANGUAGES],
		skipDuplicates: true,
	});
}

async function seedCatalog() {
	const rng = createRng(42);

	// Większość autorów pisze po polsku; pozostali po angielsku lub w innym języku.
	const authorPersons: PersonRow[] = [];
	const authors = Array.from({ length: COUNTS.authors }, () => {
		const roll = rng();
		const writingLanguage: LanguageCode =
			roll < 0.65
				? "pol"
				: roll < 0.8
					? "eng"
					: pick(rng, LANGUAGES.slice(2)).code;
		const firstName = pick(rng, FIRST_NAMES);
		const person: PersonRow = {
			id: randomUUID(),
			firstName,
			middleName: randomMiddleName(rng, firstName),
			lastName: pick(rng, LAST_NAMES),
		};
		authorPersons.push(person);
		return {
			id: randomUUID(),
			personId: person.id,
			countryId:
				rng() < 0.9 ? pick(rng, COUNTRIES_BY_LANGUAGE[writingLanguage]) : null,
			birthYear: rng() < 0.85 ? 1780 + Math.floor(rng() * 221) : null,
			writingLanguage,
		};
	});
	await createManyBatched("authorPersons", authorPersons, (batch) =>
		prisma.person.createMany({ data: batch }),
	);
	await createManyBatched("authors", authors, (batch) =>
		prisma.author.createMany({
			data: batch.map(({ writingLanguage: _, ...author }) => author),
		}),
	);

	// Tłumacze: osoby niebędące autorami, przypisywane wydaniom przekładów.
	const translators: PersonRow[] = Array.from(
		{ length: COUNTS.translators },
		() => {
			const firstName = pick(rng, FIRST_NAMES);
			return {
				id: randomUUID(),
				firstName,
				middleName: randomMiddleName(rng, firstName),
				lastName: pick(rng, LAST_NAMES),
			};
		},
	);
	await createManyBatched("translators", translators, (batch) =>
		prisma.person.createMany({ data: batch }),
	);

	// Część polskich wydawnictw nie ma znanego adresu.
	const publisherAddresses: AddressRow[] = [];
	const publisherAddressLinks: {
		publisherId: string;
		addressId: string;
		addressType: "MAIN" | "CORRESPONDENCE";
	}[] = [];
	const publishers = [
		...PUBLISHER_NAMES.slice(
			0,
			COUNTS.publishers - FOREIGN_PUBLISHERS.length,
		).map((publisherName) => ({
			publisherName,
			address: rng() < 0.85 ? randomPolishAddress(rng) : null,
		})),
		...FOREIGN_PUBLISHERS.map(({ publisherName, address }) => ({
			publisherName,
			address: { id: randomUUID(), apartmentNumber: null, ...address },
		})),
	].map(({ publisherName, address }) => {
		const id = randomUUID();
		if (address) {
			// Siedziba (MAIN); ok. 10% ma też adres korespondencyjny w Polsce.
			publisherAddresses.push(address);
			publisherAddressLinks.push({
				publisherId: id,
				addressId: address.id,
				addressType: "MAIN",
			});
			if (rng() < 0.1) {
				const correspondence = randomPolishAddress(rng);
				publisherAddresses.push(correspondence);
				publisherAddressLinks.push({
					publisherId: id,
					addressId: correspondence.id,
					addressType: "CORRESPONDENCE",
				});
			}
		}
		const slug = slugify(publisherName);
		return {
			id,
			publisherName,
			// Domena .example (RFC 2606) — nie wskazuje prawdziwych serwisów.
			email: rng() < 0.8 ? `kontakt@${slug}.example` : null,
			website: rng() < 0.9 ? `https://www.${slug}.example` : null,
		};
	});
	await createManyBatched("publisherAddresses", publisherAddresses, (batch) =>
		prisma.address.createMany({ data: batch }),
	);
	await createManyBatched("publishers", publishers, (batch) =>
		prisma.publisher.createMany({ data: batch }),
	);
	await createManyBatched(
		"publisher addresses",
		publisherAddressLinks,
		(batch) => prisma.publisherAddress.createMany({ data: batch }),
	);

	const covers = COVER_TYPES.map(({ coverType, weight }) => ({
		id: randomUUID(),
		coverType,
		weight,
	}));
	await prisma.cover.createMany({
		data: covers.map(({ weight: _, ...cover }) => cover),
	});

	const genres = GENRE_NAMES.slice(0, COUNTS.genres).map((genreName) => ({
		id: randomUUID(),
		genreName,
	}));
	await createManyBatched("genres", genres, (batch) =>
		prisma.genre.createMany({ data: batch }),
	);

	const books: {
		id: string;
		title: string;
		originalTitle: string | null;
		description: string | null;
		originalPublishDate: string | null;
		originalLanguageCode: LanguageCode;
		countryOriginId: string | null;
	}[] = [];
	const bookAuthors: {
		id: string;
		bookId: string;
		authorId: string;
		authorOrder: number;
	}[] = [];
	const bookGenres: { bookId: string; genreId: string }[] = [];
	const authorGenreKeys = new Set<string>();
	const editions: {
		id: string;
		bookId: string;
		isbn: string;
		pageCount: number;
		publicationYear: number;
		languageCode: LanguageCode;
		coverTypeId: string;
		publisherId: string;
		translatorId: string | null;
	}[] = [];
	const copies: {
		copyId: string;
		editionId: string;
		inventoryNumber: string;
		statusTechnicalId: "AVAILABLE" | "LOST" | "MAINTENANCE";
	}[] = [];

	let isbnSeq = 1;
	let inventorySeq = 1;

	for (let i = 1; i <= COUNTS.books; i++) {
		const bookId = randomUUID();
		const adj = pick(rng, TITLE_ADJECTIVES);
		const noun = pick(rng, TITLE_NOUNS);
		const suffix = rng() < 0.4 ? ` ${pick(rng, TITLE_SUFFIXES)}` : "";
		const yearWritten = rng() < 0.9 ? 1800 + Math.floor(rng() * 220) : null;

		// Język oryginału wynika z języka pierwszego autora.
		const authorCount = 1 + Math.floor(rng() * 3);
		const chosenAuthors = pickN(rng, authors, authorCount);
		const originalLanguageCode = chosenAuthors[0]?.writingLanguage ?? "pol";

		let originalTitle: string | null = null;
		if (originalLanguageCode !== "pol") {
			const [first, second] = ORIGINAL_TITLE_WORDS[originalLanguageCode];
			originalTitle = `${pick(rng, first)} ${pick(rng, second)}`;
		}

		books.push({
			id: bookId,
			title: `${adj} ${noun}${suffix}`,
			originalTitle,
			description: rng() < 0.75 ? pick(rng, DESCRIPTION_TEMPLATES)(noun) : null,
			originalPublishDate:
				yearWritten === null
					? null
					: formatOriginalPublishDate(rng, yearWritten),
			originalLanguageCode,
			// Kraj pochodzenia: kraj pierwszego autora (gdy znany), dla ok. 70% utworów.
			countryOriginId:
				rng() < 0.7 ? (chosenAuthors[0]?.countryId ?? null) : null,
		});

		chosenAuthors.forEach((author, order) => {
			bookAuthors.push({
				id: randomUUID(),
				bookId,
				authorId: author.id,
				authorOrder: order + 1,
			});
		});

		const genreCount = 1 + Math.floor(rng() * 2);
		for (const genre of pickN(rng, genres, genreCount)) {
			bookGenres.push({ bookId, genreId: genre.id });
			// Gatunki autora to gatunki jego utworów.
			for (const author of chosenAuthors) {
				authorGenreKeys.add(`${author.id}|${genre.id}`);
			}
		}

		const minYear = Math.max(yearWritten ?? 1950, 1950);
		const editionCount = 1 + Math.floor(rng() * COUNTS.maxEditionsPerBook);
		for (let e = 0; e < editionCount; e++) {
			const editionId = randomUUID();
			const languageCode: LanguageCode =
				rng() < 0.8 ? "pol" : originalLanguageCode;
			// Przekład (język wydania inny niż oryginału): zwykle znany tłumacz.
			const translatorId =
				languageCode !== originalLanguageCode && rng() < 0.85
					? pick(rng, translators).id
					: null;
			editions.push({
				id: editionId,
				bookId,
				isbn: nextIsbn(isbnSeq),
				pageCount: 120 + Math.floor(rng() * 680),
				publicationYear: minYear + Math.floor(rng() * (2026 - minYear + 1)),
				languageCode,
				coverTypeId: pickWeighted(rng, covers).id,
				publisherId: pick(rng, publishers).id,
				translatorId,
			});
			isbnSeq += 1;

			const copyCount = 1 + Math.floor(rng() * 4);
			for (let c = 0; c < copyCount; c++) {
				const roll = rng();
				let statusTechnicalId: "AVAILABLE" | "LOST" | "MAINTENANCE" =
					"AVAILABLE";
				if (roll < 0.02) statusTechnicalId = "LOST";
				else if (roll < 0.04) statusTechnicalId = "MAINTENANCE";

				copies.push({
					copyId: randomUUID(),
					editionId,
					inventoryNumber: `INV-${String(inventorySeq).padStart(6, "0")}`,
					statusTechnicalId,
				});
				inventorySeq += 1;
			}
		}
	}

	await createManyBatched("books", books, (batch) =>
		prisma.book.createMany({ data: batch }),
	);
	await createManyBatched("bookAuthors", bookAuthors, (batch) =>
		prisma.bookAuthor.createMany({ data: batch }),
	);
	await createManyBatched("bookGenres", bookGenres, (batch) =>
		prisma.bookGenre.createMany({ data: batch }),
	);
	const authorGenres = [...authorGenreKeys].map((key) => {
		const [authorId = "", genreId = ""] = key.split("|");
		return { authorId, genreId };
	});
	await createManyBatched("authorGenres", authorGenres, (batch) =>
		prisma.authorGenre.createMany({ data: batch }),
	);
	await createManyBatched("editions", editions, (batch) =>
		prisma.edition.createMany({ data: batch }),
	);
	await createManyBatched("copies", copies, (batch) =>
		prisma.copy.createMany({ data: batch }),
	);

	return { books, editions, copies };
}

async function seedLoans(
	memberIds: string[],
	copies: { copyId: string; statusTechnicalId: string }[],
) {
	const rng = createRng(99);
	const pool = copies
		.filter((c) => c.statusTechnicalId === "AVAILABLE")
		.map((c) => c.copyId);
	for (let i = pool.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		const a = pool[i];
		const b = pool[j];
		if (a === undefined || b === undefined) continue;
		pool[i] = b;
		pool[j] = a;
	}

	let cursor = 0;
	/** Returned loans may reuse copies; active loans remove them from the pool. */
	const pickReturnedCopy = () => {
		if (pool.length === 0) return undefined;
		const id = pool[cursor % pool.length];
		cursor += 1;
		return id;
	};
	const takeActiveCopy = () => {
		const id = pool.pop();
		return id;
	};

	const loans: {
		loanId: string;
		copyId: string;
		userId: string;
		startDate: Date;
		dueDate: Date;
		returnDate: Date | null;
	}[] = [];
	const loanedCopyIds = new Set<string>();

	for (const userId of memberIds) {
		const historyCount = 3 + Math.floor(rng() * 8);
		for (let h = 0; h < historyCount; h++) {
			const copyId = pickReturnedCopy();
			if (!copyId) break;

			const startDate = daysAgo(rng, 30, 700);
			const dueDate = addDays(startDate, LOAN_DAYS);
			const late = rng() < 0.35;
			// Start co najmniej 30 dni temu, więc przycięty spóźniony zwrot
			// nadal wypada po terminie.
			const returnDate = notAfterNow(
				late
					? addDays(dueDate, 1 + Math.floor(rng() * 21))
					: addDays(startDate, 1 + Math.floor(rng() * LOAN_DAYS)),
			);

			loans.push({
				loanId: randomUUID(),
				copyId,
				userId,
				startDate,
				dueDate,
				returnDate,
			});
		}

		const hasOverdue = rng() < 0.2;
		const activeCount = hasOverdue
			? 1 + Math.floor(rng() * 2)
			: Math.floor(rng() * 4);

		for (let a = 0; a < activeCount; a++) {
			const copyId = takeActiveCopy();
			if (!copyId) break;

			let startDate: Date;
			let dueDate: Date;
			if (hasOverdue && a === 0) {
				startDate = daysAgo(rng, LOAN_DAYS + 1, LOAN_DAYS + 40);
				dueDate = addDays(startDate, LOAN_DAYS);
			} else {
				startDate = notAfterNow(daysAgo(rng, 0, LOAN_DAYS - 1));
				dueDate = addDays(startDate, LOAN_DAYS);
			}

			loans.push({
				loanId: randomUUID(),
				copyId,
				userId,
				startDate,
				dueDate,
				returnDate: null,
			});
			loanedCopyIds.add(copyId);
		}
	}

	await createManyBatched("loans", loans, (batch) =>
		prisma.loan.createMany({ data: batch }),
	);

	return { loanCount: loans.length, activeCount: loanedCopyIds.size };
}

/**
 * Rezerwacje przechodzą przez reguły bazy (05_triggers.sql): każda powstaje
 * jako oczekująca, anulowana jest potem zamykana, a zrealizowaną zamyka
 * wypożyczenie wskazujące ją w loan.reservation_id (wyzwalacz nadaje status
 * „zrealizowana” i datę zamknięcia równą dacie wypożyczenia). Operacje są
 * wykonywane po kolei, bo unikalny indeks częściowy dopuszcza tylko jedną
 * oczekującą rezerwację pary (czytelnik, utwór).
 */
async function seedReservations(
	memberIds: string[],
	books: { id: string }[],
	copies: {
		copyId: string;
		statusTechnicalId: string;
		edition: { bookId: string };
	}[],
	copyIdsByBook: Map<string, string[]>,
) {
	const rng = createRng(7);
	const availableByBook = new Map<string, number>();
	for (const copy of copies) {
		if (copy.statusTechnicalId !== "AVAILABLE") continue;
		const { bookId } = copy.edition;
		availableByBook.set(bookId, (availableByBook.get(bookId) ?? 0) + 1);
	}

	// Books with no AVAILABLE copies after loans are ideal for PENDING reservations.
	const fullyLoanedBookIds = books
		.map((b) => b.id)
		.filter((id) => (availableByBook.get(id) ?? 0) === 0);

	const pool =
		fullyLoanedBookIds.length >= 10
			? fullyLoanedBookIds
			: books.map((b) => b.id);

	const pendingPairs = new Set<string>();
	const counts = { PENDING: 0, FULFILLED: 0, CANCELLED: 0 };

	for (let i = 0; i < COUNTS.reservations; i++) {
		const userId = pick(rng, memberIds);
		const bookId = pick(rng, pool);
		const key = `${userId}:${bookId}`;
		const roll = rng();
		let statusId: "PENDING" | "FULFILLED" | "CANCELLED";
		if (roll < 0.45) statusId = "PENDING";
		else if (roll < 0.75) statusId = "FULFILLED";
		else statusId = "CANCELLED";

		// Para z oczekującą rezerwacją nie może dostać drugiej.
		if (pendingPairs.has(key)) continue;
		if (statusId === "PENDING") pendingPairs.add(key);

		const createdAt = daysAgo(rng, 1, 120);
		// Zamknięta rezerwacja: do 14 dni po złożeniu, nie później niż teraz.
		const closedAt = notAfterNow(addDays(createdAt, Math.floor(rng() * 15)));

		const reservation = await prisma.reservation.create({
			data: { bookId, userId, statusId: "PENDING", createdAt },
			select: { reservationId: true },
		});
		counts[statusId] += 1;

		if (statusId === "CANCELLED") {
			await prisma.reservation.update({
				where: { reservationId: reservation.reservationId },
				data: { statusId: "CANCELLED", closedAt },
			});
		} else if (statusId === "FULFILLED") {
			// Zakończone wypożyczenie egzemplarza zarezerwowanego utworu.
			const copyId = pick(rng, copyIdsByBook.get(bookId) ?? []);
			const returned = addDays(closedAt, 1 + Math.floor(rng() * LOAN_DAYS));
			await prisma.loan.create({
				data: {
					copyId,
					userId,
					reservationId: reservation.reservationId,
					startDate: closedAt,
					dueDate: addDays(closedAt, LOAN_DAYS),
					returnDate: notAfterNow(returned),
				},
			});
		}
	}

	return counts;
}

async function main() {
	console.log("Seeding library database…");
	await assertStructure();
	await wipe();

	console.log("Hashing password…");
	const passwordHash = await hashPassword(PASSWORD);

	console.log("Seeding dictionaries…");
	await seedDictionaries();

	console.log("Seeding users…");
	const memberIds = await seedUsers(passwordHash);

	console.log("Seeding catalog…");
	const { books, editions, copies } = await seedCatalog();

	console.log("Seeding loans…");
	const { loanCount, activeCount } = await seedLoans(memberIds, copies);

	// Copies on loan keep statusTechnicalId AVAILABLE, so drop them for reservation eligibility.
	const copiesAfterLoans = await prisma.copy.findMany({
		where: { loans: { none: { returnDate: null } } },
		select: {
			copyId: true,
			statusTechnicalId: true,
			edition: { select: { bookId: true } },
		},
	});

	const bookIdByEdition = new Map(editions.map((e) => [e.id, e.bookId]));
	const copyIdsByBook = new Map<string, string[]>();
	for (const copy of copies) {
		const bookId = bookIdByEdition.get(copy.editionId);
		if (!bookId) continue;
		copyIdsByBook.set(bookId, [
			...(copyIdsByBook.get(bookId) ?? []),
			copy.copyId,
		]);
	}

	console.log("Seeding reservations…");
	const reservationCounts = await seedReservations(
		memberIds,
		books,
		copiesAfterLoans,
		copyIdsByBook,
	);

	console.log("\nSeed complete:");
	console.log(
		`  Librarians:  ${COUNTS.librarians}  (bibliotekarz1@example.com …)`,
	);
	console.log(`  Members:     ${COUNTS.members}  (czytelnik1@example.com …)`);
	console.log(`  Password:    ${PASSWORD}`);
	console.log(`  Authors:     ${COUNTS.authors}`);
	console.log(`  Publishers:  ${COUNTS.publishers}`);
	console.log(`  Genres:      ${COUNTS.genres}`);
	console.log(`  Cover types: ${COVER_TYPES.length}`);
	console.log(
		`  Countries:   ${COUNTRIES.length}, languages: ${LANGUAGES.length}`,
	);
	console.log(`  Books:       ${books.length}`);
	console.log(`  Editions:    ${editions.length}`);
	console.log(`  Copies:      ${copies.length}`);
	console.log(`  Loans:       ${loanCount} (${activeCount} active)`);
	console.log(
		`  Reservations: ${reservationCounts.PENDING} pending, ` +
			`${reservationCounts.FULFILLED} fulfilled (with loan), ` +
			`${reservationCounts.CANCELLED} cancelled`,
	);
}

main()
	.catch((error) => {
		console.error(error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await prisma.$disconnect();
	});
