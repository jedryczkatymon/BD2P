import { TRPCError } from "@trpc/server";
import { z } from "zod";

import {
	ADDRESS_TYPES,
	isValidPolishPostalCode,
	MAX_ADDRESSES,
	normalizePostalCode,
} from "~/lib/address";
import { isValidPhone, MAX_PHONES, normalizePhone } from "~/lib/phone";
import type { Prisma } from "../../../generated/prisma/client";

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

const countryIdSchema = z
	.string()
	.trim()
	.regex(/^[A-Z]{2}$/, "Nieprawidłowy kod kraju");

/** Full address with a country from the dictionary (publishers). */
export const addressWithCountrySchema = z.object({
	...addressShape,
	countryId: countryIdSchema,
});

export const addressTypeSchema = z.enum(ADDRESS_TYPES);

/** Mirrors the `address_postal_code_format` CHECK with a readable message. */
export function assertAddress(address: {
	countryId: string;
	postalCode: string;
}) {
	if (
		address.countryId === "PL" &&
		!isValidPolishPostalCode(address.postalCode)
	) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Kod pocztowy musi mieć format 00-000",
		});
	}
}

const MAIN_COUNT_MESSAGE = {
	user: "Podaj dokładnie jeden adres zamieszkania",
	publisher: "Wydawnictwo z adresami musi mieć dokładnie jedną siedzibę",
} as const;

/**
 * Lista adresów: najwyżej jeden MAIN (w bazie częściowy indeks unikalny
 * *_address_one_main), a niepusta lista musi mieć MAIN (tylko aplikacja).
 */
function withSingleMain<T extends z.ZodTypeAny>(
	item: T,
	owner: "user" | "publisher",
	min: number,
) {
	return z
		.array(item)
		.min(min, MAIN_COUNT_MESSAGE[owner])
		.max(MAX_ADDRESSES, `Najwyżej ${MAX_ADDRESSES} adresy`)
		.refine(
			(list) =>
				list.length === 0 ||
				list.filter((entry) => entry.addressType === "MAIN").length === 1,
			MAIN_COUNT_MESSAGE[owner],
		);
}

/** Adresy użytkownika: 1–3, dokładnie jeden MAIN; kraj zawsze PL (dodawany na serwerze). */
export const userAddressListSchema = withSingleMain(
	z.object({ ...addressShape, addressType: addressTypeSchema }),
	"user",
	1,
);

/** Adresy wydawnictwa: 0–3, przy niepustej liście dokładnie jeden MAIN (siedziba). */
export const publisherAddressListSchema = withSingleMain(
	z.object({
		...addressShape,
		countryId: countryIdSchema,
		addressType: addressTypeSchema,
	}),
	"publisher",
	0,
);

export type OwnerAddressInput = z.output<typeof addressWithCountrySchema> & {
	addressType: (typeof ADDRESS_TYPES)[number];
};

/** Telefony: normalizacja, format jak CHECK phone_number_format, bez duplikatów, najwyżej 5. */
export const phoneListSchema = z
	.array(z.string().max(40).transform(normalizePhone))
	.transform((list) => [...new Set(list.filter((value) => value !== ""))])
	.pipe(
		z
			.array(
				z
					.string()
					.refine(isValidPhone, "Numer telefonu: opcjonalny „+” i 6–15 cyfr"),
			)
			.max(MAX_PHONES, `Najwyżej ${MAX_PHONES} numerów telefonu`),
	);

export const addressSelect = {
	select: {
		street: true,
		buildingNumber: true,
		apartmentNumber: true,
		postalCode: true,
		city: true,
		country: { select: { id: true, fullCountryName: true } },
	},
} as const;

/**
 * Adresy właściciela (UserAddress / PublisherAddress): najpierw MAIN.
 * address_type to VARCHAR z CHECK ('MAIN', 'CORRESPONDENCE'), sortowany
 * alfabetycznie — kolejność malejąca stawia MAIN przed CORRESPONDENCE.
 */
export const ownerAddressesSelect = {
	select: { addressType: true, address: addressSelect },
	orderBy: { addressType: "desc" },
} as const;

export function addressSearchWhere(q: string): Prisma.AddressWhereInput {
	return {
		OR: [
			{ street: { contains: q, mode: "insensitive" } },
			{ postalCode: { contains: q } },
			{ city: { contains: q, mode: "insensitive" } },
		],
	};
}

/** Usuwa wskazane adresy, do których nie prowadzi już żadne powiązanie. */
async function deleteOrphanAddresses(
	tx: Prisma.TransactionClient,
	addressIds: string[],
) {
	if (addressIds.length === 0) return;
	await tx.address.deleteMany({
		where: {
			id: { in: addressIds },
			users: { none: {} },
			publishers: { none: {} },
		},
	});
}

const addressFieldsSelect = {
	id: true,
	street: true,
	buildingNumber: true,
	apartmentNumber: true,
	postalCode: true,
	city: true,
	countryId: true,
} as const;

type StoredAddress = {
	id: string;
	street: string;
	buildingNumber: string;
	apartmentNumber: string | null;
	postalCode: string;
	city: string;
	countryId: string;
};

function addressData({ addressType: _type, ...address }: OwnerAddressInput) {
	return address;
}

function sameAddress(stored: StoredAddress, entry: OwnerAddressInput) {
	return (
		stored.street === entry.street &&
		stored.buildingNumber === entry.buildingNumber &&
		stored.apartmentNumber === entry.apartmentNumber &&
		stored.postalCode === entry.postalCode &&
		stored.city === entry.city &&
		stored.countryId === entry.countryId
	);
}

/**
 * Dla każdego adresu z nowej listy: ID niezmienionego dotychczasowego wiersza
 * (zachowuje adres współdzielony z innym domownikiem) albo `null` — nowy wiersz.
 */
function reuseAddressIds(
	stored: StoredAddress[],
	addresses: OwnerAddressInput[],
): (string | null)[] {
	const free = [...stored];
	return addresses.map((entry) => {
		const index = free.findIndex((row) => sameAddress(row, entry));
		if (index === -1) return null;
		const [match] = free.splice(index, 1);
		return match?.id ?? null;
	});
}

/**
 * Zastępuje adresy użytkownika nową listą. Niezmienione adresy zachowują swój
 * wiersz Address (także współdzielony), zmienione i nowe dostają nowy wiersz,
 * a stare adresy, do których nie prowadzi już żadne powiązanie, są usuwane.
 */
export async function replaceUserAddresses(
	tx: Prisma.TransactionClient,
	userId: string,
	addresses: OwnerAddressInput[],
) {
	const old = await tx.userAddress.findMany({
		where: { userId },
		select: { address: { select: addressFieldsSelect } },
	});
	const reused = reuseAddressIds(
		old.map((row) => row.address),
		addresses,
	);
	await tx.userAddress.deleteMany({ where: { userId } });
	for (const [index, entry] of addresses.entries()) {
		const addressId = reused[index];
		await tx.userAddress.create({
			data: {
				addressType: entry.addressType,
				user: { connect: { id: userId } },
				address: addressId
					? { connect: { id: addressId } }
					: { create: addressData(entry) },
			},
		});
	}
	await deleteOrphanAddresses(
		tx,
		old.map((row) => row.address.id),
	);
}

/** Jak `replaceUserAddresses`, dla adresów wydawnictwa. */
export async function replacePublisherAddresses(
	tx: Prisma.TransactionClient,
	publisherId: string,
	addresses: OwnerAddressInput[],
) {
	const old = await tx.publisherAddress.findMany({
		where: { publisherId },
		select: { address: { select: addressFieldsSelect } },
	});
	const reused = reuseAddressIds(
		old.map((row) => row.address),
		addresses,
	);
	await tx.publisherAddress.deleteMany({ where: { publisherId } });
	for (const [index, entry] of addresses.entries()) {
		const addressId = reused[index];
		await tx.publisherAddress.create({
			data: {
				addressType: entry.addressType,
				publisher: { connect: { id: publisherId } },
				address: addressId
					? { connect: { id: addressId } }
					: { create: addressData(entry) },
			},
		});
	}
	await deleteOrphanAddresses(
		tx,
		old.map((row) => row.address.id),
	);
}

/** Telefony użytkownika (UserPhone → Phone) posortowane po numerze. */
export const userPhonesSelect = {
	select: { phone: { select: { number: true } } },
	orderBy: { phone: { number: "asc" } },
} as const;

/** Spłaszcza powiązania UserPhone do listy numerów `{ number }`. */
export function phoneNumbers(
	rows: readonly { phone: { number: string } }[],
): { number: string }[] {
	return rows.map((row) => ({ number: row.phone.number }));
}

/**
 * Zastępuje telefony użytkownika nową (już znormalizowaną) listą. Numer ma
 * jeden wiersz Phone (także współdzielony z domownikiem): istniejący jest
 * podłączany, brakujący tworzony, a numery bez żadnego powiązania usuwane.
 */
export async function replaceUserPhones(
	tx: Prisma.TransactionClient,
	userId: string,
	phones: string[],
) {
	const old = await tx.userPhone.findMany({
		where: { userId },
		select: { phoneId: true },
	});
	await tx.userPhone.deleteMany({ where: { userId } });
	if (phones.length > 0) {
		await tx.phone.createMany({
			data: phones.map((number) => ({ number })),
			skipDuplicates: true,
		});
		const rows = await tx.phone.findMany({
			where: { number: { in: phones } },
			select: { id: true },
		});
		await tx.userPhone.createMany({
			data: rows.map((row) => ({ userId, phoneId: row.id })),
		});
	}
	const oldIds = old.map((row) => row.phoneId);
	if (oldIds.length > 0) {
		await tx.phone.deleteMany({
			where: { id: { in: oldIds }, users: { none: {} } },
		});
	}
}
