import "dotenv/config";
import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import { hashPassword } from "better-auth/crypto";

import { PrismaClient } from "../generated/prisma/client";
import { isbn13CheckDigit } from "../src/lib/isbn";
import { applyConstraints } from "./apply-constraints";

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
	works: 800,
	maxEditionsPerWork: 4,
	reservations: 60,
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
	{ code: "PL", name: "Polska" },
	{ code: "GB", name: "Wielka Brytania" },
	{ code: "US", name: "Stany Zjednoczone" },
	{ code: "DE", name: "Niemcy" },
	{ code: "AT", name: "Austria" },
	{ code: "FR", name: "Francja" },
	{ code: "BE", name: "Belgia" },
	{ code: "RU", name: "Rosja" },
	{ code: "UA", name: "Ukraina" },
	{ code: "ES", name: "Hiszpania" },
	{ code: "AR", name: "Argentyna" },
	{ code: "IT", name: "Włochy" },
	{ code: "CZ", name: "Czechy" },
	{ code: "SE", name: "Szwecja" },
	{ code: "NO", name: "Norwegia" },
	{ code: "JP", name: "Japonia" },
	{ code: "CA", name: "Kanada" },
	{ code: "IE", name: "Irlandia" },
] as const;

/** Słownik języków: kody ISO 639-2, trzy litery (np. „cat” — kataloński). */
const LANGUAGES = [
	{ code: "pol", name: "polski" },
	{ code: "eng", name: "angielski" },
	{ code: "deu", name: "niemiecki" },
	{ code: "fra", name: "francuski" },
	{ code: "rus", name: "rosyjski" },
	{ code: "ukr", name: "ukraiński" },
	{ code: "spa", name: "hiszpański" },
	{ code: "cat", name: "kataloński" },
	{ code: "ita", name: "włoski" },
	{ code: "ces", name: "czeski" },
	{ code: "swe", name: "szwedzki" },
	{ code: "nor", name: "norweski" },
	{ code: "jpn", name: "japoński" },
] as const;

type LanguageCode = (typeof LANGUAGES)[number]["code"];
type CountryCode = (typeof COUNTRIES)[number]["code"];

/** Kraj pochodzenia autora piszącego w danym języku. */
const COUNTRIES_BY_LANGUAGE: Record<LanguageCode, readonly CountryCode[]> = {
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
		name: "Penguin Books",
		address: {
			street: "High Street",
			buildingNumber: "80",
			postalCode: "WC2R 0RL",
			city: "Londyn",
			countryCode: "GB",
		},
	},
	{
		name: "Gallimard",
		address: {
			street: "rue du Bac",
			buildingNumber: "5",
			postalCode: "75007",
			city: "Paryż",
			countryCode: "FR",
		},
	},
	{
		name: "Suhrkamp",
		address: {
			street: "Torstraße",
			buildingNumber: "44",
			postalCode: "10119",
			city: "Berlin",
			countryCode: "DE",
		},
	},
	{
		name: "Anagrama",
		address: {
			street: "Carrer de Pau Claris",
			buildingNumber: "172",
			postalCode: "08037",
			city: "Barcelona",
			countryCode: "ES",
		},
	},
	{
		name: "Einaudi",
		address: {
			street: "Via Roma",
			buildingNumber: "2",
			postalCode: "10121",
			city: "Turyn",
			countryCode: "IT",
		},
	},
	{
		name: "Bonnier",
		address: {
			street: "Sveavägen",
			buildingNumber: "56",
			postalCode: "111 34",
			city: "Sztokholm",
			countryCode: "SE",
		},
	},
] as const;

/** Słownik typów okładek z wagami losowania (suma 1). */
const COVER_TYPES = [
	{ name: "miękka", weight: 0.5 },
	{ name: "twarda", weight: 0.35 },
	{ name: "zintegrowana", weight: 0.1 },
	{ name: "spiralna", weight: 0.05 },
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

/** Wiersz Person: imię i nazwisko użytkownika lub autora (1:1). */
type PersonRow = { id: string; firstName: string; lastName: string };

type AddressRow = {
	id: string;
	street: string;
	buildingNumber: string;
	apartmentNumber: string | null;
	postalCode: string;
	city: string;
	countryCode: string;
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
		countryCode: "PL",
	};
}

/** Rok powstania jako tekst: zwykle dokładny, czasem przybliżony („ok. 1850”, „XIX w.”). */
function formatOriginalYear(rng: () => number, year: number): string {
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

async function wipe() {
	console.log("Clearing existing data…");
	await prisma.loan.deleteMany();
	await prisma.reservation.deleteMany();
	await prisma.copy.deleteMany();
	await prisma.edition.deleteMany();
	await prisma.coverType.deleteMany();
	await prisma.workGenre.deleteMany();
	await prisma.authorGenre.deleteMany();
	await prisma.workAuthor.deleteMany();
	await prisma.work.deleteMany();
	await prisma.author.deleteMany();
	await prisma.publisherAddress.deleteMany();
	await prisma.publisher.deleteMany();
	await prisma.genre.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.verification.deleteMany();
	await prisma.userPhone.deleteMany();
	await prisma.userAddress.deleteMany();
	await prisma.user.deleteMany();
	// Telefony po powiązaniach z użytkownikami.
	await prisma.phone.deleteMany();
	// Osoby po użytkownikach i autorach.
	await prisma.person.deleteMany();
	// Adresy po powiązaniach z użytkownikami i wydawnictwami, kraje po adresach.
	await prisma.address.deleteMany();
	await prisma.country.deleteMany();
	await prisma.language.deleteMany();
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
		role: "LIBRARIAN" | "MEMBER";
		isActive: boolean;
	}[] = [];
	const persons: PersonRow[] = [];
	const nextPersonId = (firstName: string, lastName: string) => {
		const id = randomUUID();
		persons.push({ id, firstName, lastName });
		return id;
	};
	const addresses: AddressRow[] = [];
	const userAddresses: {
		userId: string;
		addressId: string;
		type: "MAIN" | "CORRESPONDENCE";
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
		userAddresses.push({ userId, addressId: mainId, type: "MAIN" });
		previousMainId = mainId;
		if (rng() < 0.15) {
			const correspondence = randomPolishAddress(rng);
			addresses.push(correspondence);
			userAddresses.push({
				userId,
				addressId: correspondence.id,
				type: "CORRESPONDENCE",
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
			role: "LIBRARIAN",
			isActive: true,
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
			role: "MEMBER",
			isActive: true,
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

	return users.filter((u) => u.role === "MEMBER").map((u) => u.id);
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
		const person: PersonRow = {
			id: randomUUID(),
			firstName: pick(rng, FIRST_NAMES),
			lastName: pick(rng, LAST_NAMES),
		};
		authorPersons.push(person);
		return {
			id: randomUUID(),
			personId: person.id,
			countryCode:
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

	// Część polskich wydawnictw nie ma znanego adresu.
	const publisherAddresses: AddressRow[] = [];
	const publisherAddressLinks: {
		publisherId: string;
		addressId: string;
		type: "MAIN" | "CORRESPONDENCE";
	}[] = [];
	const publishers = [
		...PUBLISHER_NAMES.slice(
			0,
			COUNTS.publishers - FOREIGN_PUBLISHERS.length,
		).map((name) => ({
			name,
			address: rng() < 0.85 ? randomPolishAddress(rng) : null,
		})),
		...FOREIGN_PUBLISHERS.map(({ name, address }) => ({
			name,
			address: { id: randomUUID(), apartmentNumber: null, ...address },
		})),
	].map(({ name, address }) => {
		const id = randomUUID();
		if (address) {
			// Siedziba (MAIN); ok. 10% ma też adres korespondencyjny w Polsce.
			publisherAddresses.push(address);
			publisherAddressLinks.push({
				publisherId: id,
				addressId: address.id,
				type: "MAIN",
			});
			if (rng() < 0.1) {
				const correspondence = randomPolishAddress(rng);
				publisherAddresses.push(correspondence);
				publisherAddressLinks.push({
					publisherId: id,
					addressId: correspondence.id,
					type: "CORRESPONDENCE",
				});
			}
		}
		const slug = slugify(name);
		return {
			id,
			name,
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

	const coverTypes = COVER_TYPES.map(({ name, weight }) => ({
		id: randomUUID(),
		name,
		weight,
	}));
	await prisma.coverType.createMany({
		data: coverTypes.map(({ weight: _, ...coverType }) => coverType),
	});

	const genres = GENRE_NAMES.slice(0, COUNTS.genres).map((name) => ({
		id: randomUUID(),
		name,
	}));
	await createManyBatched("genres", genres, (batch) =>
		prisma.genre.createMany({ data: batch }),
	);

	const works: {
		id: string;
		title: string;
		originalTitle: string | null;
		description: string | null;
		originalYear: string | null;
		originalLanguageCode: LanguageCode;
	}[] = [];
	const workAuthors: {
		id: string;
		workId: string;
		authorId: string;
		authorOrder: number;
	}[] = [];
	const workGenres: { workId: string; genreId: string }[] = [];
	const authorGenreKeys = new Set<string>();
	const editions: {
		id: string;
		workId: string;
		isbn: string;
		pageCount: number;
		publicationYear: number;
		languageCode: LanguageCode;
		coverTypeId: string;
		publisherId: string;
	}[] = [];
	const copies: {
		id: string;
		editionId: string;
		inventoryNo: string;
		status: "AVAILABLE" | "LOST" | "MAINTENANCE";
	}[] = [];

	let isbnSeq = 1;
	let inventorySeq = 1;

	for (let i = 1; i <= COUNTS.works; i++) {
		const workId = randomUUID();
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

		works.push({
			id: workId,
			title: `${adj} ${noun}${suffix}`,
			originalTitle,
			description: rng() < 0.75 ? pick(rng, DESCRIPTION_TEMPLATES)(noun) : null,
			originalYear:
				yearWritten === null ? null : formatOriginalYear(rng, yearWritten),
			originalLanguageCode,
		});

		chosenAuthors.forEach((author, order) => {
			workAuthors.push({
				id: randomUUID(),
				workId,
				authorId: author.id,
				authorOrder: order + 1,
			});
		});

		const genreCount = 1 + Math.floor(rng() * 2);
		for (const genre of pickN(rng, genres, genreCount)) {
			workGenres.push({ workId, genreId: genre.id });
			// Gatunki autora to gatunki jego utworów.
			for (const author of chosenAuthors) {
				authorGenreKeys.add(`${author.id}|${genre.id}`);
			}
		}

		const minYear = Math.max(yearWritten ?? 1950, 1950);
		const editionCount = 1 + Math.floor(rng() * COUNTS.maxEditionsPerWork);
		for (let e = 0; e < editionCount; e++) {
			const editionId = randomUUID();
			editions.push({
				id: editionId,
				workId,
				isbn: nextIsbn(isbnSeq),
				pageCount: 120 + Math.floor(rng() * 680),
				publicationYear: minYear + Math.floor(rng() * (2026 - minYear + 1)),
				languageCode: rng() < 0.8 ? "pol" : originalLanguageCode,
				coverTypeId: pickWeighted(rng, coverTypes).id,
				publisherId: pick(rng, publishers).id,
			});
			isbnSeq += 1;

			const copyCount = 1 + Math.floor(rng() * 4);
			for (let c = 0; c < copyCount; c++) {
				const roll = rng();
				let status: "AVAILABLE" | "LOST" | "MAINTENANCE" = "AVAILABLE";
				if (roll < 0.02) status = "LOST";
				else if (roll < 0.04) status = "MAINTENANCE";

				copies.push({
					id: randomUUID(),
					editionId,
					inventoryNo: `INV-${String(inventorySeq).padStart(6, "0")}`,
					status,
				});
				inventorySeq += 1;
			}
		}
	}

	await createManyBatched("works", works, (batch) =>
		prisma.work.createMany({ data: batch }),
	);
	await createManyBatched("workAuthors", workAuthors, (batch) =>
		prisma.workAuthor.createMany({ data: batch }),
	);
	await createManyBatched("workGenres", workGenres, (batch) =>
		prisma.workGenre.createMany({ data: batch }),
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

	return { works, editions, copies };
}

async function seedLoans(
	memberIds: string[],
	copies: { id: string; status: string }[],
) {
	const rng = createRng(99);
	const pool = copies.filter((c) => c.status === "AVAILABLE").map((c) => c.id);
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
		id: string;
		copyId: string;
		userId: string;
		loanedAt: Date;
		dueAt: Date;
		returnedAt: Date | null;
	}[] = [];
	const loanedCopyIds = new Set<string>();

	for (const userId of memberIds) {
		const historyCount = 3 + Math.floor(rng() * 8);
		for (let h = 0; h < historyCount; h++) {
			const copyId = pickReturnedCopy();
			if (!copyId) break;

			const loanedAt = daysAgo(rng, 30, 700);
			const dueAt = addDays(loanedAt, LOAN_DAYS);
			const late = rng() < 0.35;
			const returnedAt = late
				? addDays(dueAt, 1 + Math.floor(rng() * 21))
				: addDays(loanedAt, 1 + Math.floor(rng() * LOAN_DAYS));

			loans.push({
				id: randomUUID(),
				copyId,
				userId,
				loanedAt,
				dueAt,
				returnedAt,
			});
		}

		const hasOverdue = rng() < 0.2;
		const activeCount = hasOverdue
			? 1 + Math.floor(rng() * 2)
			: Math.floor(rng() * 4);

		for (let a = 0; a < activeCount; a++) {
			const copyId = takeActiveCopy();
			if (!copyId) break;

			let loanedAt: Date;
			let dueAt: Date;
			if (hasOverdue && a === 0) {
				loanedAt = daysAgo(rng, LOAN_DAYS + 1, LOAN_DAYS + 40);
				dueAt = addDays(loanedAt, LOAN_DAYS);
			} else {
				loanedAt = daysAgo(rng, 0, LOAN_DAYS - 1);
				dueAt = addDays(loanedAt, LOAN_DAYS);
			}

			loans.push({
				id: randomUUID(),
				copyId,
				userId,
				loanedAt,
				dueAt,
				returnedAt: null,
			});
			loanedCopyIds.add(copyId);
		}
	}

	await createManyBatched("loans", loans, (batch) =>
		prisma.loan.createMany({ data: batch }),
	);

	return { loanCount: loans.length, activeCount: loanedCopyIds.size };
}

async function seedReservations(
	memberIds: string[],
	works: { id: string }[],
	copies: { id: string; status: string; edition: { workId: string } }[],
) {
	const rng = createRng(7);
	const availableByWork = new Map<string, number>();
	for (const copy of copies) {
		if (copy.status !== "AVAILABLE") continue;
		const { workId } = copy.edition;
		availableByWork.set(workId, (availableByWork.get(workId) ?? 0) + 1);
	}

	// Works with no AVAILABLE copies after loans are ideal for PENDING reservations.
	const fullyLoanedWorkIds = works
		.map((w) => w.id)
		.filter((id) => (availableByWork.get(id) ?? 0) === 0);

	const pool =
		fullyLoanedWorkIds.length >= 10
			? fullyLoanedWorkIds
			: works.map((w) => w.id);

	const reservations: {
		id: string;
		workId: string;
		userId: string;
		status: "PENDING" | "FULFILLED" | "CANCELLED";
		createdAt: Date;
		closedAt: Date | null;
	}[] = [];
	const pendingPairs = new Set<string>();

	for (let i = 0; i < COUNTS.reservations; i++) {
		const userId = pick(rng, memberIds);
		const workId = pick(rng, pool);
		const roll = rng();
		let status: "PENDING" | "FULFILLED" | "CANCELLED";
		if (roll < 0.45) status = "PENDING";
		else if (roll < 0.75) status = "FULFILLED";
		else status = "CANCELLED";

		if (status === "PENDING") {
			const key = `${userId}:${workId}`;
			if (pendingPairs.has(key)) {
				status = "CANCELLED";
			} else {
				pendingPairs.add(key);
			}
		}

		const createdAt = daysAgo(rng, 1, 120);
		// Zamknięta rezerwacja: do 14 dni po złożeniu, nie później niż dziś.
		let closedAt: Date | null = null;
		if (status !== "PENDING") {
			const closed = new Date(createdAt);
			closed.setDate(closed.getDate() + Math.floor(rng() * 15));
			closedAt = closed > new Date() ? new Date() : closed;
		}

		reservations.push({
			id: randomUUID(),
			workId,
			userId,
			status,
			createdAt,
			closedAt,
		});
	}

	await createManyBatched("reservations", reservations, (batch) =>
		prisma.reservation.createMany({ data: batch }),
	);

	return reservations.length;
}

async function main() {
	console.log("Seeding library database…");
	await wipe();

	// Dane ładowane są już pod ograniczeniami (indeks, CHECK, trigger).
	await applyConstraints(DATABASE_URL);

	console.log("Hashing password…");
	const passwordHash = await hashPassword(PASSWORD);

	console.log("Seeding dictionaries…");
	await seedDictionaries();

	console.log("Seeding users…");
	const memberIds = await seedUsers(passwordHash);

	console.log("Seeding catalog…");
	const { works, editions, copies } = await seedCatalog();

	console.log("Seeding loans…");
	const { loanCount, activeCount } = await seedLoans(memberIds, copies);

	// Copies on loan keep status AVAILABLE, so drop them for reservation eligibility.
	const copiesAfterLoans = await prisma.copy.findMany({
		where: { loans: { none: { returnedAt: null } } },
		select: { id: true, status: true, edition: { select: { workId: true } } },
	});

	console.log("Seeding reservations…");
	const reservationCount = await seedReservations(
		memberIds,
		works,
		copiesAfterLoans,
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
	console.log(`  Works:       ${works.length}`);
	console.log(`  Editions:    ${editions.length}`);
	console.log(`  Copies:      ${copies.length}`);
	console.log(`  Loans:       ${loanCount} (${activeCount} active)`);
	console.log(`  Reservations: ${reservationCount}`);
}

main()
	.catch((error) => {
		console.error(error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await prisma.$disconnect();
	});
