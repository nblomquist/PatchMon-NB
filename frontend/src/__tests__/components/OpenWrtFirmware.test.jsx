import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import OpenWrtFirmware, {
	openWrtFirmwareRow,
} from "../../components/host/OpenWrtFirmware";
import { partitionPatchableHosts } from "../../utils/windowsPatching";

const now = Date.parse("2026-12-10T10:00:00Z");
const row = {
	packages: { name: "OpenWrt firmware: glinet,gl-xe3000" },
	current_version: "25.12.6",
	available_version: "25.12.10",
	needs_update: true,
	last_checked: "2026-12-10T09:30:00Z",
};

it("shows the board-specific sysupgrade separately from apk updates", () => {
	const firmware = openWrtFirmwareRow({
		host_packages: [{ packages: { name: "busybox" } }, row],
	});
	render(<OpenWrtFirmware version="25.12.6" row={firmware} now={now} />);
	expect(
		screen.getByText("Sysupgrade available: 25.12.10"),
	).toBeInTheDocument();
	expect(screen.getByRole("link", { name: /release notes/i })).toHaveAttribute(
		"href",
		"https://openwrt.org/releases/25.12/notes-25.12.10",
	);
	expect(screen.queryByRole("button")).toBeNull();
});

it("distinguishes a verified current release from missing or stale inventory", () => {
	const current = { ...row, available_version: "25.12.6", needs_update: false };
	const { rerender } = render(
		<OpenWrtFirmware version="25.12.6" row={current} now={now} />,
	);
	expect(
		screen.getByText(/Current on the 25.12 stable branch/),
	).toBeInTheDocument();
	for (const unknown of [
		undefined,
		{ ...current, last_checked: "2026-12-08T09:30:00Z" },
		{ ...current, current_version: "25.12.5" },
	]) {
		rerender(<OpenWrtFirmware version="25.12.6" row={unknown} now={now} />);
		expect(screen.getByText(/^Unknown/)).toBeInTheDocument();
		expect(screen.queryByRole("link")).toBeNull();
	}
});

it("excludes OpenWrt but keeps Alpine apk hosts in package patch selection", () => {
	const router = { osType: "OpenWrt", packageManager: "apk" };
	const alpine = { os_type: "Alpine Linux", package_manager: "apk" };
	expect(partitionPatchableHosts([router, alpine])).toEqual({
		patchable: [alpine],
		unpatchable: [{ host: router, reason: "openwrt" }],
	});
});
