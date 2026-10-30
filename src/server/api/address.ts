import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { isValidPolishPostalCode, normalizePostalCode } from "~/lib/address";

/** Address fields without the country, spread into a `z.object`. */
export const addressShape = {
	street: z.string().trim().min(1).max(200),
	buildingNumber: z.string().trim().min(1).max(10),
	apartmentNumber: z
		.string()
		.trim()
		.max(10)
		.nullable()
		.transform((value) => (value ? value : null)),
	postalCode: z
		.string()
		.max(20)
		.transform(normalizePostalCode)
		.pipe(z.string().min(1, "Podaj kod pocztowy")),
	city: z.string().trim().min(1).max(100),
};

/** Full address with a country from the dictionary (publishers). */
export const addressWithCountrySchema = z.object({
	...addressShape,
	countryCode: z
		.string()
		.trim()
		.regex(/^[A-Z]{2}$/, "Nieprawidłowy kod kraju"),
});

/** Mirrors the `address_postal_code_format` CHECK with a readable message. */
export function assertAddress(address: {
	countryCode: string;
	postalCode: string;
}) {
	if (
		address.countryCode === "PL" &&
		!isValidPolishPostalCode(address.postalCode)
	) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Kod pocztowy musi mieć format 00-000",
		});
	}
}
