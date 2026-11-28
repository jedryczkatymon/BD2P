/** Numer zapisywany w bazie: opcjonalny „+” i 6–15 cyfr (CHECK phone_number_format). */
const PHONE_REGEX = /^\+?\d{6,15}$/;

/** Najwięcej telefonów jednego użytkownika. */
export const MAX_PHONES = 5;

/** Usuwa spacje, myślniki, kropki i nawiasy: „+48 501 (100) 200” → „+48501100200”. */
export function normalizePhone(value: string): string {
	return value.replace(/[\s().-]+/g, "");
}

/** Znormalizowany numer: opcjonalny „+” i 6–15 cyfr. */
export function isValidPhone(value: string): boolean {
	return PHONE_REGEX.test(value);
}
