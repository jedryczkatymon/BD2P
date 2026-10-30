/** ISBN-13: 13 cyfr z prefiksem 978 lub 979. */
const ISBN13_REGEX = /^97[89]\d{10}$/;

/** Usuwa białe znaki i myślniki (np. „978-83-240-1234-3”). */
export function normalizeIsbn(value: string): string {
	return value.replace(/[\s-]+/g, "");
}

/** Cyfra kontrolna ISBN-13 dla pierwszych 12 cyfr (wagi 1 i 3 na przemian). */
export function isbn13CheckDigit(first12: string): number {
	let sum = 0;
	for (let i = 0; i < 12; i++) {
		sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
	}
	return (10 - (sum % 10)) % 10;
}

/** ISBN-13: prefiks 978/979, 13 cyfr i poprawna cyfra kontrolna. */
export function isValidIsbn13(value: string): boolean {
	return (
		ISBN13_REGEX.test(value) &&
		isbn13CheckDigit(value.slice(0, 12)) === Number(value[12])
	);
}
