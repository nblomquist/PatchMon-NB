const platformOf = (host) =>
	(
		host?.os_type ||
		host?.osType ||
		host?.expected_platform ||
		""
	).toLowerCase();

export const hostIsOpenWrt = (host) => platformOf(host).trim() === "openwrt";
export const OPENWRT_MANAGED =
	"Updates are managed on the router through OpenWrt.";

export const hostIsWindows = (host) => platformOf(host).includes("windows");

export const hostIsFreeBSD = (host) =>
	(host?.package_manager || "").toLowerCase() === "pkg" ||
	platformOf(host).includes("freebsd");

export const showsSELinuxStatus = (host) =>
	Boolean(host?.selinux_status) && !hostIsWindows(host) && !hostIsFreeBSD(host);
