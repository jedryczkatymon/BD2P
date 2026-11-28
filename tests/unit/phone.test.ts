import { describe, expect, it } from "vitest";

import { isValidPhone, normalizePhone } from "~/lib/phone";

describe("normalizePhone", () => {
	it.each([
		["+48 501 100 200", "+48501100200"],
		["(22) 600-00-01", "226000001"],
		["501.100.200", "501100200"],
		["  +48501100200 ", "+48501100200"],
	])("%j → %j", (input, expected) => {
		expect(normalizePhone(input)).toBe(expected);
	});
});

describe("isValidPhone", () => {
	it.each(["+48501100200", "226000001", "123456", "123456789012345"])(
		"przyjmuje %j",
		(value) => {
			expect(isValidPhone(value)).toBe(true);
		},
	);

	it.each([
		"",
		"12345",
		"+48 501",
		"++48501100200",
		"48-501",
		"1234567890123456",
	])("odrzuca %j", (value) => {
		expect(isValidPhone(value)).toBe(false);
	});
});
