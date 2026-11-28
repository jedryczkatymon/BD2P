const POLISH_POSTAL_CODE_REGEX = /^\d{2}-\d{3}$/;

/** Typ adresu właściciela (enum AddressType w schemacie Prisma). */
export const ADDRESS_TYPES = ["MAIN", "CORRESPONDENCE"] as const;
export type AddressType = (typeof ADDRESS_TYPES)[number];

/** Najwięcej adresów jednego użytkownika lub wydawnictwa. */
export const MAX_ADDRESSES = 3;

/** Etykieta typu adresu; MAIN to adres zamieszkania (użytkownik) albo siedziba (wydawnictwo). */
export function addressTypeLabel(
	type: AddressType,
	owner: "user" | "publisher",
): string {
	if (type === "CORRESPONDENCE") return "korespondencyjny";
	return owner === "user" ? "zamieszkania" : "siedziba";
}

/** Adres główny (MAIN) z listy adresów właściciela albo `null`. */
export function mainAddress<T extends { type: AddressType }>(
	addresses: readonly T[],
): T | null {
	return addresses.find((entry) => entry.type === "MAIN") ?? null;
}

export type Address = {
	street: string;
	/** Numer domu lub bloku, np. „12A”. */
	buildingNumber: string;
	apartmentNumber: string | null;
	postalCode: string;
	city: string;
};

/** Usuwa białe znaki; pięć cyfr bez myślnika zamienia na format NN-NNN. */
export function normalizePostalCode(value: string): string {
	const compact = value.replace(/\s+/g, "");
	return /^\d{5}$/.test(compact)
		? `${compact.slice(0, 2)}-${compact.slice(2)}`
		: compact;
}

/** Polski kod pocztowy: NN-NNN. */
export function isValidPolishPostalCode(value: string): boolean {
	return POLISH_POSTAL_CODE_REGEX.test(value);
}

/**
 * Formatuje kod pocztowy w trakcie pisania: zostawia tylko cyfry
 * (najwyżej pięć) i wstawia myślnik po drugiej.
 */
export function formatPolishPostalCodeInput(value: string): string {
	const digits = value.replace(/\D/g, "").slice(0, 5);
	return digits.length > 2
		? `${digits.slice(0, 2)}-${digits.slice(2)}`
		: digits;
}

/** „ul. Długa 5/12”: ulica, numer budynku i opcjonalnie lokalu. */
export function formatStreetLine(
	address: Pick<Address, "street" | "buildingNumber" | "apartmentNumber">,
): string {
	const number = address.apartmentNumber
		? `${address.buildingNumber}/${address.apartmentNumber}`
		: address.buildingNumber;
	return `${address.street} ${number}`;
}

/**
 * Adres do wyświetlenia: „ulica i numer”, „kod miasto” oraz — dla adresów
 * zagranicznych — nazwa kraju jako trzecia linia.
 */
export function formatAddressLines(
	address: Address,
	countryName?: string | null,
): string[] {
	const lines = [
		formatStreetLine(address),
		`${address.postalCode} ${address.city}`,
	];
	return countryName ? [...lines, countryName] : lines;
}
