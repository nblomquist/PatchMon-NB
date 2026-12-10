package packages

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/sirupsen/logrus"
)

const xe3000Board = `{"board_name":"glinet,gl-xe3000","rootfs_type":"squashfs","release":{
	"distribution":"OpenWrt","version":"25.12.6","revision":"r33311-981c978eff",
	"target":"mediatek/filogic","firmware_url":"https://downloads.openwrt.org/"}}`

func TestOpenWrtRelease(t *testing.T) {
	const profile = `{"target":"mediatek/filogic","version_number":"%s","version_code":"r33311-981c978eff",
	"profiles":{"glinet_gl-xe3000":{"supported_devices":["glinet,gl-xe3000"],"images":[
	{"type":"sysupgrade","name":"image.bin","filesystem":"squashfs"}]}}}`
	for _, tc := range []struct {
		name, latest, replace, with string
		wantKnown, wantUpdate       bool
	}{
		{"current", "25.12.6", "", "", true, false},
		{"newer patch compared numerically", "25.12.10", "", "", true, true},
		{"different board", "25.12.7", "glinet,gl-xe3000", "glinet,gl-x3000", false, false},
		{"wrong target", "25.12.7", "mediatek/filogic", "x86/64", false, false},
		{"factory only", "25.12.7", "sysupgrade", "factory", false, false},
		{"different rootfs", "25.12.7", "squashfs", "ext4", false, false},
		{"same version but different revision", "25.12.6", "r33311-981c978eff", "other", false, false},
		{"old index", "25.12.5", "", "", false, false},
		{"other release branch", "26.01.1", "", "", false, false},
		{"release candidate", "25.12.7-rc1", "", "", false, false},
		{"missing manifest", "25.12.7", "", "", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var board openWrtBoard
			if err := json.Unmarshal([]byte(xe3000Board), &board); err != nil {
				t.Fatal(err)
			}
			mux := http.NewServeMux()
			mux.HandleFunc("/overview", func(w http.ResponseWriter, _ *http.Request) {
				_, _ = fmt.Fprintf(w, `{"latest":["26.04.1","25.12.10-rc1",%q]}`, tc.latest)
			})
			if tc.name != "missing manifest" {
				mux.HandleFunc("/releases/"+tc.latest+"/targets/mediatek/filogic/profiles.json", func(w http.ResponseWriter, _ *http.Request) {
					body := fmt.Sprintf(profile, tc.latest)
					if tc.replace != "" {
						body = strings.ReplaceAll(body, tc.replace, tc.with)
					}
					_, _ = fmt.Fprint(w, body)
				})
			}
			srv := httptest.NewServer(mux)
			defer srv.Close()
			got, err := checkOpenWrtRelease(t.Context(), board, srv.URL+"/overview", srv.URL)
			if (err == nil) != tc.wantKnown {
				t.Fatalf("unexpected result: %+v, %v", got, err)
			}
			if tc.wantKnown && (got.Name != "OpenWrt firmware: glinet,gl-xe3000" || got.CurrentVersion != "25.12.6" || got.AvailableVersion != tc.latest || got.NeedsUpdate != tc.wantUpdate || got.IsSecurityUpdate) {
				t.Fatalf("incorrect firmware inventory: %+v", got)
			}
		})
	}
}

func TestOpenWrtOfflinePackageInventory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a shell apk fixture")
	}
	dir := t.TempDir()
	// No ubus or network: losing the firmware check must not erase package inventory.
	script := `#!/bin/sh
case "$*" in
  '--no-network query --format json --fields name,version,description --from installed --installed *')
    echo '[{"name":"base-files","version":"1718~981c978eff"},{"name":"dnsmasq-full","description":"DNS","version":"2.92-r1"}]' ;;
  '--no-network query --format json --fields name,version,description --upgradable *')
    echo '[{"name":"dnsmasq-full","version":"2.92-r10"},{"name":"dnsmasq-full","version":"2.92-r2"}]' ;;
  *) exit 9 ;;
esac`
	if err := os.WriteFile(filepath.Join(dir, "apk"), []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	rows, err := New(logrus.New(), CacheRefreshConfig{}).openWrtPackages()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0].CurrentVersion != "1718~981c978eff" || rows[0].NeedsUpdate ||
		rows[1].AvailableVersion != "2.92-r10" || !rows[1].NeedsUpdate || rows[1].Description != "DNS" || rows[1].IsSecurityUpdate {
		t.Fatalf("incorrect local inventory: %+v", rows)
	}
}
