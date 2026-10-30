import { describe, expect, it } from "vitest";

import { isbn13CheckDigit, isValidIsbn13, normalizeIsbn } from "~/lib/isbn";

describe("isValidIsbn13", () => {
	it("akceptuje ISBN-13 z prefiksem 978 lub 979 i poprawną cyfrą kontrolną", () => {
		expect(isValidIsbn13("9780306406157")).toBe(true);
		expect(isValidIsbn13("9791034302109")).toBe(true);
	});

	it("odrzuca błędną cyfrę kontrolną", () => {
		expect(isValidIsbn13("9780306406158")).toBe(false);
	});

	it("odrzuca 13 cyfr spoza prefiksów 978 i 979", () => {
		expect(isValidIsbn13("5901234123457")).toBe(false);
	});

	it("odrzuca niepoprawną długość i znaki inne niż cyfry", () => {
		expect(isValidIsbn13("978030640615")).toBe(false);
		expect(isValidIsbn13("97803064061570")).toBe(false);
		expect(isValidIsbn13("978030640615X")).toBe(false);
		expect(isValidIsbn13("")).toBe(false);
	});
});

describe("isbn13CheckDigit", () => {
	it("liczy cyfrę kontrolną", () => {
		expect(isbn13CheckDigit("978030640615")).toBe(7);
		expect(isbn13CheckDigit("979103430210")).toBe(9);
	});
});

describe("normalizeIsbn", () => {
	it("usuwa myślniki i białe znaki", () => {
		expect(normalizeIsbn(" 978-0-306-40615-7 ")).toBe("9780306406157");
	});
});
