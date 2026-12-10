package store

import "testing"

// Exercise the same full and hash-gated inventory paths as an agent. A failed
// release check omits the firmware row; the dashboard must not retain the old offer.
func TestOpenWrtFirmwareInventory(t *testing.T) {
	d, hosts := identityTestDB(t)
	host := pendingHost(t, hosts)
	ctx := t.Context()
	reports := NewReportStore(d)
	dashboard := NewDashboardStore(d)
	latest := "25.12.10"
	const name = "OpenWrt firmware: glinet,gl-xe3000"
	p := ReportPayload{OSType: "OpenWrt", OSVersion: "25.12.6", PackageManager: "apk", Packages: []ReportPackage{
		{Name: name, Category: "Firmware", CurrentVersion: "25.12.6", AvailableVersion: &latest, NeedsUpdate: true},
		{Name: "busybox", CurrentVersion: "1.37.0-r6"},
	}}
	if _, err := reports.ProcessReport(ctx, host.ID, &p, FullReport(), ReportHashes{}); err != nil {
		t.Fatal(err)
	}
	detail, err := dashboard.GetHostDetail(ctx, host.ID, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	rows := detail["host_packages"].([]map[string]interface{})
	if len(rows) != 2 || rows[0]["packages"].(map[string]interface{})["name"] != name || rows[0]["last_checked"] == "" {
		t.Fatalf("unexpected host inventory: %+v", rows)
	}
	entries, _, err := NewPackagesStore(d).GetHosts(ctx, rows[0]["package_id"].(string), GetHostsParams{Page: 1, Limit: 10})
	if err != nil || len(entries) != 1 || entries[0].Patchable || entries[0].NotPatchableReason != "openwrt" ||
		entries[0].AvailableVersion == nil || *entries[0].AvailableVersion != latest {
		t.Fatalf("unexpected pending firmware: %+v, %v", entries, err)
	}
	p.Packages = []ReportPackage{{Name: "busybox", CurrentVersion: "1.37.0-r6"}}
	if _, err := reports.ProcessReport(ctx, host.ID, &p, ReportSections{Packages: true}, ReportHashes{}); err != nil {
		t.Fatal(err)
	}
	detail, err = dashboard.GetHostDetail(ctx, host.ID, 10, 0)
	if err != nil {
		t.Fatal(err)
	}
	rows = detail["host_packages"].([]map[string]interface{})
	if len(rows) != 1 || rows[0]["packages"].(map[string]interface{})["name"] != "busybox" {
		t.Fatalf("unverified firmware remained in inventory: %+v", rows)
	}
}
