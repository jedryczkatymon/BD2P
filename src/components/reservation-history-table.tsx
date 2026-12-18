import Link from "next/link";

type HistoryRow = {
	reservationId: string;
	statusId: string;
	createdAt: Date;
	closedAt: Date | null;
	user: {
		id: string;
		email: string;
		person: { firstName: string; lastName: string };
	};
	book: { id: string; title: string };
};

function formatDate(date: Date) {
	return new Intl.DateTimeFormat("pl-PL", { dateStyle: "medium" }).format(date);
}

function statusLabel(statusId: HistoryRow["statusId"]) {
	if (statusId === "FULFILLED") return "Zrealizowana";
	if (statusId === "CANCELLED") return "Anulowana";
	return statusId;
}

type ReservationHistoryTableProps = {
	items: HistoryRow[];
};

export function ReservationHistoryTable({
	items,
}: ReservationHistoryTableProps) {
	if (items.length === 0) {
		return (
			<p className="mt-3 text-sm text-stone-500">Brak historii rezerwacji.</p>
		);
	}

	return (
		<div className="mt-3 overflow-x-auto border border-stone-200 bg-white">
			<table className="w-full min-w-176 text-left text-sm">
				<thead className="border-stone-200 border-b bg-stone-50 text-stone-500 text-xs uppercase tracking-wide">
					<tr>
						<th className="px-3 py-2 font-medium">Książka</th>
						<th className="px-3 py-2 font-medium">Czytelnik</th>
						<th className="px-3 py-2 font-medium">Status</th>
						<th className="px-3 py-2 font-medium">Złożono</th>
						<th className="px-3 py-2 font-medium">Zamknięto</th>
					</tr>
				</thead>
				<tbody className="divide-y divide-stone-200">
					{items.map((row) => (
						<tr key={row.reservationId}>
							<td className="px-3 py-2">
								<Link
									className="font-medium text-stone-900 hover:text-teal-800"
									href={`/books/${row.book.id}`}
								>
									{row.book.title}
								</Link>
							</td>
							<td className="px-3 py-2">
								<p className="text-stone-900">
									{row.user.person.firstName} {row.user.person.lastName}
								</p>
								<p className="text-stone-500 text-xs">{row.user.email}</p>
							</td>
							<td className="px-3 py-2 text-stone-700">
								{statusLabel(row.statusId)}
							</td>
							<td className="px-3 py-2 text-stone-700">
								{formatDate(row.createdAt)}
							</td>
							<td className="px-3 py-2 text-stone-700">
								{row.closedAt ? formatDate(row.closedAt) : "—"}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
