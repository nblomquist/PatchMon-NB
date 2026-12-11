package agents

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestOpenWrtServiceSetup(t *testing.T) {
	cron := extractShellFunc(t, PatchmonInstallScript, "remove_openwrt_cron_entry")
	if cron != extractShellFunc(t, PatchmonRemoveScript, "remove_openwrt_cron_entry") {
		t.Fatal("install and removal must recognize the same cron entry")
	}
	// The function includes a heredoc containing another shell function.
	_, setup, ok := strings.Cut(string(PatchmonInstallScript), "setup_procd_service() {")
	if !ok {
		t.Fatal("missing procd setup")
	}
	setup, _, ok = strings.Cut(setup, "\n}\n\n")
	if !ok {
		t.Fatal("incomplete procd setup")
	}
	const legacy = "@reboot /usr/local/bin/patchmon-agent serve >/dev/null 2>&1\n"
	const other = "15 2 * * * echo check-patchmon-agent\n"
	for _, tc := range []struct {
		name, before, want string
		fail               bool
	}{
		{"no cron installed", "", "", false},
		{"legacy startup entry", legacy + other, other, false},
		{"failed start preserves cron", legacy + other, legacy + other, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			for _, dir := range []string{"etc/init.d", "etc/crontabs"} {
				if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
					t.Fatal(err)
				}
			}
			table := filepath.Join(root, "etc/crontabs/root")
			if tc.before != "" {
				if err := os.WriteFile(table, []byte(tc.before), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			// Exercise the generated init script with a stand-in for rc.common.
			const rc = `. "$1"
procd_open_instance() { :; }
procd_close_instance() { :; }
procd_set_param() { echo "$*" >> "$ROOT/params"; }
case "$2" in
    start) start_service ;;
    running) test ! -e "$ROOT/fail" ;;
    enable) touch "$ROOT/enabled" ;;
    stop) : ;;
    *) exit 1 ;;
esac
`
			if err := os.WriteFile(filepath.Join(root, "etc/rc.common"), []byte(rc), 0o600); err != nil {
				t.Fatal(err)
			}
			if tc.fail {
				if err := os.WriteFile(filepath.Join(root, "fail"), nil, 0o600); err != nil {
					t.Fatal(err)
				}
			}
			script := `set -e
error() { echo "$*"; exit 1; }
pidof() { return 1; }
sleep() { :; }
crontab() { case "$1" in -l) cat "$ROOT/etc/crontabs/root";; -) cat > "$ROOT/etc/crontabs/root";; esac; }
` + strings.ReplaceAll(cron+"setup_procd_service() {"+setup+"\n}\n", "/etc/", root+"/etc/") + "setup_procd_service\n"
			cmd := exec.Command("sh", "-c", script)
			cmd.Env = append(os.Environ(), "ROOT="+root)
			if out, err := cmd.CombinedOutput(); (err != nil) != tc.fail {
				t.Fatalf("setup: %v: %s", err, out)
			}
			_, err := os.Stat(filepath.Join(root, "enabled"))
			if (err == nil) == tc.fail {
				t.Fatalf("unexpected boot enable state: %v", err)
			}
			got, err := os.ReadFile(table)
			if tc.before == "" && !os.IsNotExist(err) || string(got) != tc.want {
				t.Fatalf("crontab: %q, %v", got, err)
			}
			params, err := os.ReadFile(filepath.Join(root, "params"))
			if err != nil || !strings.Contains(string(params), "command /usr/local/bin/patchmon-agent serve\n") ||
				!strings.Contains(string(params), "env PATCHMON_SUPERVISOR=procd\n") || !strings.Contains(string(params), "respawn ") {
				t.Fatalf("invalid service definition: %s, %v", params, err)
			}
		})
	}
}
