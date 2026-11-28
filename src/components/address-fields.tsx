"use client";

import type { ReactNode } from "react";

import { formatPolishPostalCodeInput } from "~/lib/address";

export type AddressFormValue = {
	street: string;
	buildingNumber: string;
	apartmentNumber: string;
	postalCode: string;
	city: string;
	countryCode: string;
};

export const emptyAddress = (countryCode = "PL"): AddressFormValue => ({
	street: "",
	buildingNumber: "",
	apartmentNumber: "",
	postalCode: "",
	city: "",
	countryCode,
});

/** Form state from a stored address (NULL apartment number -> ""). */
export function addressFormValue(address: {
	street: string;
	buildingNumber: string;
	apartmentNumber: string | null;
	postalCode: string;
	city: string;
	countryCode?: string;
}): AddressFormValue {
	return {
		street: address.street,
		buildingNumber: address.buildingNumber,
		apartmentNumber: address.apartmentNumber ?? "",
		postalCode: address.postalCode,
		city: address.city,
		countryCode: address.countryCode ?? "PL",
	};
}

/** No address part typed in (the country alone does not count). */
export function isAddressBlank(value: AddressFormValue): boolean {
	return ![
		value.street,
		value.buildingNumber,
		value.apartmentNumber,
		value.postalCode,
		value.city,
	].some((part) => part.trim());
}

/** API input without the country: trimmed, empty apartment number -> null. */
export function toAddressInput(value: AddressFormValue) {
	return {
		street: value.street.trim(),
		buildingNumber: value.buildingNumber.trim(),
		apartmentNumber: value.apartmentNumber.trim() || null,
		postalCode: value.postalCode,
		city: value.city.trim(),
	};
}

type CountryOption = { code: string; name: string };

type AddressFieldsProps = {
	/** Prefix for input ids, unique per form. */
	idPrefix: string;
	value: AddressFormValue;
	onChange: (value: AddressFormValue) => void;
	/** Optional address: required parts kick in once any part is typed. */
	required?: boolean;
	/** Shows a country select; without it the address is Polish. */
	countries?: CountryOption[];
	inputClassName: string;
	labelClassName: string;
	className?: string;
	/** Group caption; defaults to „Adres”. */
	legend?: ReactNode;
};

/**
 * Address as a separate group, laid out like a Polish address:
 * street, building and apartment number on one line, postal code next to
 * the city below. The postal code is formatted as NN-NNN for Poland only.
 */
export function AddressFields({
	idPrefix,
	value,
	onChange,
	required = false,
	countries,
	inputClassName,
	labelClassName,
	className,
	legend = "Adres",
}: AddressFieldsProps) {
	const isPl = value.countryCode === "PL";
	// An optional address is all or nothing (apart from the apartment number).
	const partsRequired = required || !isAddressBlank(value);
	const optionalPlaceholder = partsRequired ? undefined : "opcjonalnie";

	return (
		<fieldset className={className}>
			<legend className="mb-2 font-medium text-sm text-stone-900">
				{legend}
			</legend>
			<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_7rem]">
				<div>
					<label className={labelClassName} htmlFor={`${idPrefix}-street`}>
						Ulica
					</label>
					<input
						autoComplete="address-line1"
						className={inputClassName}
						id={`${idPrefix}-street`}
						maxLength={200}
						onChange={(e) => onChange({ ...value, street: e.target.value })}
						placeholder={partsRequired ? "np. ul. Długa" : optionalPlaceholder}
						required={partsRequired}
						type="text"
						value={value.street}
					/>
				</div>
				<div>
					<label
						className={labelClassName}
						htmlFor={`${idPrefix}-buildingNumber`}
					>
						Nr domu
					</label>
					<input
						className={inputClassName}
						id={`${idPrefix}-buildingNumber`}
						maxLength={10}
						onChange={(e) =>
							onChange({ ...value, buildingNumber: e.target.value })
						}
						placeholder={partsRequired ? "np. 5A" : undefined}
						required={partsRequired}
						type="text"
						value={value.buildingNumber}
					/>
				</div>
				<div>
					<label
						className={labelClassName}
						htmlFor={`${idPrefix}-apartmentNumber`}
					>
						Nr lokalu
					</label>
					<input
						className={inputClassName}
						id={`${idPrefix}-apartmentNumber`}
						maxLength={10}
						onChange={(e) =>
							onChange({ ...value, apartmentNumber: e.target.value })
						}
						placeholder="opcjonalnie"
						type="text"
						value={value.apartmentNumber}
					/>
				</div>
				<div className="grid gap-3 sm:col-span-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
					<div>
						<label
							className={labelClassName}
							htmlFor={`${idPrefix}-postalCode`}
						>
							Kod pocztowy
						</label>
						<input
							autoComplete="postal-code"
							className={inputClassName}
							id={`${idPrefix}-postalCode`}
							inputMode={isPl ? "numeric" : "text"}
							maxLength={isPl ? 6 : 12}
							onChange={(e) =>
								onChange({
									...value,
									postalCode: isPl
										? formatPolishPostalCodeInput(e.target.value)
										: e.target.value,
								})
							}
							pattern={isPl ? "\\d{2}-\\d{3}" : undefined}
							placeholder={isPl ? "00-000" : optionalPlaceholder}
							required={partsRequired}
							title={isPl ? "Kod pocztowy w formacie 00-000" : undefined}
							type="text"
							value={value.postalCode}
						/>
					</div>
					<div>
						<label className={labelClassName} htmlFor={`${idPrefix}-city`}>
							Miasto
						</label>
						<input
							autoComplete="address-level2"
							className={inputClassName}
							id={`${idPrefix}-city`}
							maxLength={100}
							onChange={(e) => onChange({ ...value, city: e.target.value })}
							placeholder={optionalPlaceholder}
							required={partsRequired}
							type="text"
							value={value.city}
						/>
					</div>
				</div>
				{countries ? (
					<div className="sm:col-span-3">
						<label className={labelClassName} htmlFor={`${idPrefix}-country`}>
							Kraj
						</label>
						<select
							autoComplete="country"
							className={inputClassName}
							id={`${idPrefix}-country`}
							onChange={(e) =>
								onChange({ ...value, countryCode: e.target.value })
							}
							required={partsRequired}
							value={value.countryCode}
						>
							{countries.map((country) => (
								<option key={country.code} value={country.code}>
									{country.name}
								</option>
							))}
						</select>
					</div>
				) : null}
			</div>
		</fieldset>
	);
}
