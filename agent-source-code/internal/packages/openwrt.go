package packages

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"patchmon-agent/pkg/models"
)

// Use apk v3's structured output: OpenWrt versions such as 1718~981c978eff
// and kernel ABI versions need not follow Alpine's name-version-rN convention.
func openWrtAPKQuery(ctx context.Context, args ...string) ([]models.Package, error) {
	args = append([]string{"--no-network", "query", "--format", "json", "--fields", "name,version,description"}, args...)
	out, err := apkOutput(ctx, append(args, "*")...)
	if err != nil {
		return nil, commandError("apk query", err)
	}
	var rows []struct{ Name, Version, Description string }
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		return nil, fmt.Errorf("decode apk query: %w", err)
	}
	pkgs := make([]models.Package, 0, len(rows))
	for _, row := range rows {
		if row.Name == "" || row.Version == "" {
			return nil, fmt.Errorf("apk returned a package without a name or version")
		}
		pkgs = append(pkgs, models.Package{Name: row.Name, CurrentVersion: row.Version, Description: row.Description})
	}
	return pkgs, nil
}

func (m *Manager) openWrtPackages() ([]models.Package, error) {
	ctx := context.Background()
	installed, err := openWrtAPKQuery(ctx, "--from", "installed", "--installed")
	if err != nil {
		return nil, err
	}
	if len(installed) == 0 {
		return nil, fmt.Errorf("apk reported no installed packages")
	}
	candidates, err := openWrtAPKQuery(ctx, "--upgradable")
	if err != nil {
		return nil, err // Preserve the server's last inventory if the local database is unreadable.
	}
	available := make(map[string]string, len(candidates))
	for _, p := range candidates {
		if best := available[p.Name]; best == "" || CompareAPKVersions(p.CurrentVersion, best) > 0 {
			available[p.Name] = p.CurrentVersion
		}
	}
	for i := range installed {
		if v := available[installed[i].Name]; v != "" && v != installed[i].CurrentVersion {
			installed[i].AvailableVersion = v
			installed[i].NeedsUpdate = true
		}
	}
	fw, err := openWrtFirmware()
	if err != nil {
		m.logger.WithError(err).Warn("OpenWrt firmware status unknown")
	} else {
		installed = append(installed, fw)
	}
	return installed, nil
}

type openWrtBoard struct {
	Name       string `json:"board_name"`
	Filesystem string `json:"rootfs_type"`
	Release    struct {
		Distribution, Version, Revision, Target string
		FirmwareURL                             string `json:"firmware_url"`
	}
}

var (
	stableOpenWrt = regexp.MustCompile(`^([0-9]{2}\.[0-9]{2})\.([0-9]{1,6})$`)
	openWrtTarget = regexp.MustCompile(`^[a-z0-9_-]+/[a-z0-9_-]+$`)
	firmwareCache struct {
		sync.Mutex
		board openWrtBoard
		until time.Time
		row   models.Package
		err   error
	}
)

func openWrtFirmware() (models.Package, error) {
	cmd, cancel := boundedCommand(5*time.Second, "ubus", "call", "system", "board")
	defer cancel()
	out, err := cmd.Output()
	if err != nil {
		return models.Package{}, commandError("ubus call system board", err)
	}
	var board openWrtBoard
	if err := json.Unmarshal(out, &board); err != nil {
		return models.Package{}, err
	}
	firmwareCache.Lock()
	defer firmwareCache.Unlock()
	if board != firmwareCache.board || time.Now().After(firmwareCache.until) {
		ctx, cancelCheck := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancelCheck()
		firmwareCache.row, firmwareCache.err = checkOpenWrtRelease(ctx, board, "https://sysupgrade.openwrt.org/json/v1/overview.json", "https://downloads.openwrt.org")
		firmwareCache.board = board
		ttl := time.Hour
		if firmwareCache.err != nil {
			ttl = 5 * time.Minute
		}
		firmwareCache.until = time.Now().Add(ttl)
	}
	return firmwareCache.row, firmwareCache.err
}

func getReleaseJSON(ctx context.Context, url string, dest any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("OpenWrt release service returned %s", resp.Status)
	}
	const maxBytes = 4 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return err
	}
	if len(data) > maxBytes {
		return fmt.Errorf("OpenWrt release metadata exceeds %d bytes", maxBytes)
	}
	return json.Unmarshal(data, dest)
}

func checkOpenWrtRelease(ctx context.Context, board openWrtBoard, overviewURL, downloads string) (models.Package, error) {
	r := board.Release
	installed := stableOpenWrt.FindStringSubmatch(r.Version)
	if installed == nil || r.Distribution != "OpenWrt" || strings.TrimSuffix(r.FirmwareURL, "/") != "https://downloads.openwrt.org" ||
		!openWrtTarget.MatchString(r.Target) || board.Name == "" || board.Filesystem == "" {
		return models.Package{}, fmt.Errorf("not an official stable OpenWrt target")
	}
	var overview struct{ Latest []string }
	if err := getReleaseJSON(ctx, overviewURL, &overview); err != nil {
		return models.Package{}, err
	}
	installedPatch, _ := strconv.Atoi(installed[2])
	latest, latestPatch := "", -1
	for _, v := range overview.Latest {
		parts := stableOpenWrt.FindStringSubmatch(v)
		if parts != nil && parts[1] == installed[1] {
			patch, _ := strconv.Atoi(parts[2])
			if patch > latestPatch {
				latest, latestPatch = v, patch
			}
		}
	}
	if latestPatch < installedPatch {
		return models.Package{}, fmt.Errorf("no matching stable release for %s", r.Version)
	}
	var manifest struct {
		Target   string
		Version  string `json:"version_number"`
		Revision string `json:"version_code"`
		Profiles map[string]struct {
			Devices []string `json:"supported_devices"`
			Images  []struct{ Type, Filesystem, Name string }
		}
	}
	url := fmt.Sprintf("%s/releases/%s/targets/%s/profiles.json", downloads, latest, r.Target)
	if err := getReleaseJSON(ctx, url, &manifest); err != nil {
		return models.Package{}, err
	}
	if manifest.Version != latest || manifest.Target != r.Target || (latestPatch == installedPatch && (r.Revision == "" || manifest.Revision != r.Revision)) {
		return models.Package{}, fmt.Errorf("release metadata does not match the requested version, target or installed revision")
	}
	for _, profile := range manifest.Profiles {
		if !slices.Contains(profile.Devices, board.Name) {
			continue
		}
		for _, image := range profile.Images {
			if image.Type == "sysupgrade" && image.Filesystem == board.Filesystem && image.Name != "" {
				return models.Package{
					Name: "OpenWrt firmware: " + board.Name, Category: "Firmware",
					Description:    "Stable OpenWrt sysupgrade for " + board.Name,
					CurrentVersion: r.Version, AvailableVersion: latest, NeedsUpdate: latestPatch > installedPatch,
				}, nil
			}
		}
	}
	return models.Package{}, fmt.Errorf("no compatible sysupgrade image for %s", board.Name)
}
