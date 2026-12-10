package agents

import (
	"os/exec"
	"strings"
	"testing"
)

func TestInstallerRequiresRunningCron(t *testing.T) {
	fn := extractShellFunc(t, PatchmonInstallScript, "require_running_cron")
	for _, tc := range []struct {
		name, commands, wantError string
	}{
		{"no crontab", "", "crontab found"},
		{"crontab without daemon", "crontab() { :; }", "running cron or crond"},
		{"BusyBox crond", "crontab() { :; }; pidof() { [ \"$1\" = crond ]; }", ""},
		{"cron via pgrep", "crontab() { :; }; pgrep() { [ \"$1 $2\" = '-x cron' ]; }", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// An empty PATH prevents discovery of the test host's cron or processes.
			src := "PATH=$1\nerror() { echo \"$1\"; exit 1; }\n" + tc.commands + "\n" + fn + "require_running_cron"
			out, err := exec.Command("sh", "-c", src, "_", t.TempDir()).CombinedOutput()
			if (err != nil) != (tc.wantError != "") || !strings.Contains(string(out), tc.wantError) {
				t.Fatalf("unexpected result: %v: %s", err, out)
			}
		})
	}
}

func TestInstallerWritesCronEntry(t *testing.T) {
	fn := extractShellFunc(t, PatchmonInstallScript, "install_cron_entry")
	const entry = "@reboot /usr/local/bin/patchmon-agent serve >/dev/null 2>&1"
	const other = "15 2 * * * /usr/bin/backup"
	const fakeCron = `
set -e
error() { echo "$1"; exit 1; }
crontab() {
    case "$1" in
        -l) printf '%s\n' "$listing"; return "$listStatus" ;;
        -)  if [ "$writeStatus" -ne 0 ]; then return "$writeStatus"; fi
            echo WRITE; cat ;;
        *)  exit 2 ;;
    esac
}
listing=$1; listStatus=$2; writeStatus=$3
`
	for _, tc := range []struct {
		name, listing, listStatus, writeStatus, want string
		fail                                         bool
	}{
		{"first install", "no crontab for root", "1", "0", "WRITE\n" + entry, false},
		{"BusyBox first install", "crontab: can't open 'root': No such file or directory", "1", "0", "WRITE\n" + entry, false},
		{"reinstall", other + "\n" + entry, "0", "0", "WRITE\n" + other + "\n" + entry, false},
		{"unreadable table", "permission denied", "1", "0", "Cannot read the existing crontab: permission denied", true},
		{"write rejected", other, "0", "1", "Cron rejected the PatchMon startup entry", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := fakeCron + fn + "install_cron_entry"
			out, err := exec.Command("sh", "-c", src, "_", tc.listing, tc.listStatus, tc.writeStatus).CombinedOutput()
			got := strings.TrimSpace(string(out))
			if (err != nil) != tc.fail || (!tc.fail && got != tc.want) || (tc.fail && !strings.HasPrefix(got, tc.want)) {
				t.Fatalf("unexpected result: %v: %s", err, got)
			}
		})
	}
}
