"use client";

import { MAX_PHONES } from "~/lib/phone";

export type PhoneListItem = {
	/** Stable React key of the row (not sent to the API). */
	key: string;
	number: string;
};

let nextKey = 0;
const newKey = () => `phone-${nextKey++}`;

export function newPhoneItem(number = ""): PhoneListItem {
	return { key: newKey(), number };
}

/** Form rows from stored phones; an empty list gets one empty row. */
export function phoneListFormValue(
	phones: readonly { number: string }[],
): PhoneListItem[] {
	return phones.length > 0
		? phones.map((phone) => newPhoneItem(phone.number))
		: [newPhoneItem()];
}

/** API input: trimmed numbers, empty rows skipped (the server normalizes). */
export function toPhoneListInput(items: readonly PhoneListItem[]): string[] {
	return items.map((item) => item.number.trim()).filter(Boolean);
}

type PhoneListFieldsProps = {
	/** Prefix for input ids, unique per form. */
	idPrefix: string;
	value: PhoneListItem[];
	onChange: (value: PhoneListItem[]) => void;
	inputClassName: string;
	labelClassName: string;
	className?: string;
};

const smallButtonClassName =
	"rounded-md border border-stone-300 bg-white px-2.5 py-1 text-xs hover:border-teal-700 hover:text-teal-800 disabled:opacity-50";

/** Optional phone numbers (up to MAX_PHONES), one input per number. */
export function PhoneListFields({
	idPrefix,
	value,
	onChange,
	inputClassName,
	labelClassName,
	className,
}: PhoneListFieldsProps) {
	const update = (key: string, number: string) =>
		onChange(
			value.map((item) => (item.key === key ? { ...item, number } : item)),
		);

	return (
		<fieldset className={className}>
			<legend className={labelClassName}>Telefony (opcjonalnie)</legend>
			<div className="grid gap-2">
				{value.map((item, index) => (
					<div className="flex items-center gap-2" key={item.key}>
						<input
							aria-label={`Telefon ${index + 1}`}
							autoComplete="tel"
							className={inputClassName}
							id={`${idPrefix}-phone-${index}`}
							maxLength={40}
							onChange={(e) => update(item.key, e.target.value)}
							placeholder="np. +48 501 100 200"
							type="tel"
							value={item.number}
						/>
						<button
							className={`${smallButtonClassName} shrink-0 text-red-800 hover:border-red-700 hover:text-red-800`}
							onClick={() =>
								onChange(value.filter((row) => row.key !== item.key))
							}
							type="button"
						>
							Usuń
						</button>
					</div>
				))}
				{value.length < MAX_PHONES ? (
					<div>
						<button
							className={smallButtonClassName}
							onClick={() => onChange([...value, newPhoneItem()])}
							type="button"
						>
							Dodaj telefon
						</button>
					</div>
				) : null}
			</div>
		</fieldset>
	);
}
