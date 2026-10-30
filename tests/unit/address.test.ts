import { describe, expect, it } from "vitest";

import {
	formatAddressLines,
	formatPolishPostalCodeInput,
	formatStreetLine,
	isValidPolishPostalCode,
	normalizePostalCode,
} from "~/lib/address";

describe("normalizePostalCode", () => {
	it("wstawia myślnik w pięć cyfr", () => {
		expect(normalizePostalCode("00950")).toBe("00-950");
	});

	it("usuwa białe znaki", () => {
		expect(normalizePostalCode(" 00-950 ")).toBe("00-950");
		expect(normalizePostalCode("00 950")).toBe("00-950");
	});

	it("zostawia kody zagraniczne bez zmian poza spacjami", () => {
		expect(normalizePostalCode("SW1A1AA")).toBe("SW1A1AA");
	});
});

describe("isValidPolishPostalCode", () => {
	it("akceptuje format NN-NNN", () => {
		expect(isValidPolishPostalCode("00-950")).toBe(true);
	});

	it("odrzuca inne formaty", () => {
		expect(isValidPolishPostalCode("00950")).toBe(false);
		expect(isValidPolishPostalCode("0-0950")).toBe(false);
		expect(isValidPolishPostalCode("00-95")).toBe(false);
		expect(isValidPolishPostalCode("ab-cde")).toBe(false);
	});
});

describe("formatPolishPostalCodeInput", () => {
	it("wstawia myślnik po dwóch cyfrach w trakcie pisania", () => {
		expect(formatPolishPostalCodeInput("0")).toBe("0");
		expect(formatPolishPostalCodeInput("00")).toBe("00");
		expect(formatPolishPostalCodeInput("009")).toBe("00-9");
		expect(formatPolishPostalCodeInput("00950")).toBe("00-950");
	});

	it("pomija znaki inne niż cyfry i obcina do pięciu cyfr", () => {
		expect(formatPolishPostalCodeInput("00-9a50")).toBe("00-950");
		expect(formatPolishPostalCodeInput("0095012")).toBe("00-950");
	});
});

describe("formatStreetLine", () => {
	it("łączy numer budynku i lokalu ukośnikiem", () => {
		expect(
			formatStreetLine({
				street: "ul. Długa",
				buildingNumber: "5",
				apartmentNumber: "12",
			}),
		).toBe("ul. Długa 5/12");
	});

	it("pomija brak numeru lokalu", () => {
		expect(
			formatStreetLine({
				street: "ul. Długa",
				buildingNumber: "5A",
				apartmentNumber: null,
			}),
		).toBe("ul. Długa 5A");
	});
});

describe("formatAddressLines", () => {
	const address = {
		street: "ul. Długa",
		buildingNumber: "5",
		apartmentNumber: "12",
		postalCode: "00-950",
		city: "Warszawa",
	};

	it("zwraca dwie linie adresu", () => {
		expect(formatAddressLines(address)).toEqual([
			"ul. Długa 5/12",
			"00-950 Warszawa",
		]);
	});

	it("dopisuje nazwę kraju jako trzecią linię", () => {
		expect(formatAddressLines(address, "Polska")).toEqual([
			"ul. Długa 5/12",
			"00-950 Warszawa",
			"Polska",
		]);
	});
});
