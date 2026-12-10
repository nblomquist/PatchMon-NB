import { OPENWRT_MANAGED } from "../../utils/hostPlatform";

const firmwarePrefix = "OpenWrt firmware: ";

export const openWrtFirmwareRow = (host) =>
	host?.host_packages?.find((p) =>
		p.packages?.name?.startsWith(firmwarePrefix),
	);

export default function OpenWrtFirmware({ version, row, now }) {
	const reported = Date.parse(row?.last_checked);
	const age = now - reported;
	const latest = row?.available_version;
	const branch = /^(\d{2}\.\d{2})\.\d+$/.exec(latest || "")?.[1];
	const known =
		branch &&
		row.current_version === version &&
		(row.needs_update || latest === version) &&
		age >= 0 &&
		age < 24 * 60 * 60 * 1000;
	let status = "Unknown — no verified firmware result in the latest inventory.";
	if (row && !known)
		status =
			"Unknown — firmware inventory is stale or does not match the installed version.";
	if (known)
		status = row.needs_update
			? `Sysupgrade available: ${latest}`
			: `Current on the ${branch} stable branch`;
	return (
		<section aria-label="OpenWrt firmware" className="card p-4 mb-6">
			<h3 className="font-semibold">OpenWrt firmware</h3>
			<p>
				Installed: {version || "Unknown"}
				{row && ` · ${row.packages.name.slice(firmwarePrefix.length)}`}
			</p>
			<p>{status}</p>
			{known && (
				<a
					className="text-primary-600 underline"
					href={`https://openwrt.org/releases/${branch}/notes-${latest}`}
				>
					Release notes for {latest}
				</a>
			)}
			{Number.isFinite(reported) && (
				<p>Inventory reported: {new Date(reported).toLocaleString()}</p>
			)}
			<p className="text-sm text-secondary-500">
				{OPENWRT_MANAGED} Package candidates below use the router’s local apk
				indexes; their freshness is unverified.
			</p>
		</section>
	);
}
