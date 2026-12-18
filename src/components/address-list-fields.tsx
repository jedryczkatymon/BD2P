"use client";

import {
	ADDRESS_TYPES,
	type AddressType,
	addressTypeLabel,
	MAX_ADDRESSES,
	toAddressType,
} from "~/lib/address";
import {
	AddressFields,
	type AddressFormValue,
	addressFormValue,
	emptyAddress,
	toAddressInput,
} from "./address-fields";

export type AddressListItem = AddressFormValue & {
	/** Stable React key of the row (not sent to the API). */
	key: string;
	addressType: AddressType;
};

let nextKey = 0;
const newKey = () => `address-${nextKey++}`;

export function newAddressItem(
	addressType: AddressType,
	countryId = "PL",
): AddressListItem {
	return { ...emptyAddress(countryId), key: newKey(), addressType };
}

/** Form rows from stored owner addresses (`{ addressType, address }`, MAIN first). */
export function addressListFormValue(
	entries: readonly {
		addressType: string;
		address: {
			street: string;
			buildingNumber: string;
			apartmentNumber: string | null;
			postalCode: string;
			city: string;
			country?: { id: string } | null;
		};
	}[],
): AddressListItem[] {
	return entries.map(({ addressType, address }) => ({
		...addressFormValue({
			...address,
			countryId: address.country?.id ?? "PL",
		}),
		key: newKey(),
		addressType: toAddressType(addressType),
	}));
}

/** API input without the country (user addresses are always Polish). */
export function toAddressListInput(items: readonly AddressListItem[]) {
	return items.map((item) => ({
		...toAddressInput(item),
		addressType: item.addressType,
	}));
}

/** API input with the country (publisher addresses). */
export function toAddressListInputWithCountry(
	items: readonly AddressListItem[],
) {
	return items.map((item) => ({
		...toAddressInput(item),
		countryId: item.countryId,
		addressType: item.addressType,
	}));
}

type CountryOption = { id: string; fullCountryName: string };

type AddressListFieldsProps = {
	/** Prefix for input ids, unique per form. */
	idPrefix: string;
	owner: "user" | "publisher";
	value: AddressListItem[];
	onChange: (value: AddressListItem[]) => void;
	/** At least one address (the MAIN one) must stay in the list. */
	required?: boolean;
	/** Shows a country select per address; without it addresses are Polish. */
	countries?: CountryOption[];
	inputClassName: string;
	labelClassName: string;
	className?: string;
};

const smallButtonClassName =
	"rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs hover:border-teal-700 hover:text-teal-800 disabled:opacity-50";

/**
 * Owner's addresses: one row per address with its type (MAIN — residence or
 * registered office, CORRESPONDENCE), up to MAX_ADDRESSES rows, exactly one
 * MAIN. The server validates the same rules.
 */
export function AddressListFields({
	idPrefix,
	owner,
	value,
	onChange,
	required = false,
	countries,
	inputClassName,
	labelClassName,
	className,
}: AddressListFieldsProps) {
	const hasMain = value.some((item) => item.addressType === "MAIN");

	const update = (key: string, patch: Partial<AddressListItem>) =>
		onChange(
			value.map((item) => (item.key === key ? { ...item, ...patch } : item)),
		);

	const add = () =>
		onChange([...value, newAddressItem(hasMain ? "CORRESPONDENCE" : "MAIN")]);

	const remove = (key: string) =>
		onChange(value.filter((item) => item.key !== key));

	return (
		<div className={className}>
			<p className="mb-2 font-medium text-sm text-stone-900">
				{owner === "user" ? "Adresy" : "Adresy (opcjonalnie)"}
			</p>
			<div className="grid gap-3">
				{value.map((item, index) => {
					const rowPrefix = `${idPrefix}-address-${index}`;
					const canRemove = !(required && value.length === 1);
					return (
						<div
							className="rounded-md border border-stone-200 bg-stone-50/60 p-3"
							key={item.key}
						>
							<div className="mb-2 flex flex-wrap items-end gap-2">
								<div>
									<label
										className={labelClassName}
										htmlFor={`${rowPrefix}-type`}
									>
										Typ adresu
									</label>
									<select
										className={inputClassName}
										id={`${rowPrefix}-type`}
										onChange={(e) =>
											update(item.key, {
												addressType: e.target.value as AddressType,
											})
										}
										value={item.addressType}
									>
										{ADDRESS_TYPES.map((type) => (
											<option key={type} value={type}>
												{addressTypeLabel(type, owner)}
											</option>
										))}
									</select>
								</div>
								<button
									className={`${smallButtonClassName} ml-auto text-red-800 hover:border-red-700 hover:text-red-800`}
									disabled={!canRemove}
									onClick={() => remove(item.key)}
									type="button"
								>
									Usuń adres
								</button>
							</div>
							<AddressFields
								countries={countries}
								idPrefix={rowPrefix}
								inputClassName={inputClassName}
								labelClassName={labelClassName}
								legend={`Adres ${index + 1}: ${addressTypeLabel(item.addressType, owner)}`}
								onChange={(next) => update(item.key, next)}
								required
								value={item}
							/>
						</div>
					);
				})}
				{value.length > 0 && !hasMain ? (
					<p className="text-amber-800 text-xs" role="status">
						{owner === "user"
							? "Wskaż adres zamieszkania."
							: "Wskaż siedzibę wydawnictwa."}
					</p>
				) : null}
				{value.filter((item) => item.addressType === "MAIN").length > 1 ? (
					<p className="text-amber-800 text-xs" role="status">
						{owner === "user"
							? "Adres zamieszkania może być tylko jeden."
							: "Siedziba może być tylko jedna."}
					</p>
				) : null}
				{value.length < MAX_ADDRESSES ? (
					<div>
						<button
							className={smallButtonClassName}
							onClick={add}
							type="button"
						>
							Dodaj adres
						</button>
					</div>
				) : null}
			</div>
		</div>
	);
}
