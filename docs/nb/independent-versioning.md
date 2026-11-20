# Independent server and agent versions

## Release rules

- Server: nearest Git tag or explicit version, plus root `NB_BUILD`.
- Reset `NB_BUILD` to `1` for the first fork build on a new upstream release.
  For example, the first build on upstream `2.1.7` is `2.1.7~nb1`, even if the
  previous upstream release reached `2.1.6~nb4`. Fetch and verify the upstream
  release tag before building; fetching `main` with `--no-tags` is not enough.
  Publish versioned image tags such as `2.1.7-nb1` so restarting the counter
  does not overwrite an earlier release's `nb1` image.
- Agent: the complete version in root `AGENT_VERSION`, initially `2.1.6~nb3`.
  Server tags, commit counts, and `NB_BUILD` do not change this default.
- For a server/UI-only release, increase `NB_BUILD` and leave `AGENT_VERSION`
  alone. For example, server `2.1.6~nb4` can bundle agent `2.1.6~nb3`.
- For agent source, dependency, or security-relevant toolchain/build changes,
  explicitly advance `AGENT_VERSION`. A later agent-only build could use
  `2.1.6~nb4`. When upstream agent changes are merged, advance the full agent
  version as appropriate; merging a server tag does not do this automatically.
- Never publish different agent behavior under an already distributed version.
  Version pinning is intentional release bookkeeping, not automatic change
  detection or a guarantee of byte-identical rebuilds.

The existing version ordering stays unchanged:
`2.1.6 < 2.1.6~nb1 < 2.1.6~nb2 < 2.1.7`.

## Build entrypoints

Before a release build:

1. Check release tags in `PatchMon/PatchMon`, not just commits on `main`.
2. Fetch the applicable release tag explicitly, for example:
   `git fetch --no-tags https://github.com/PatchMon/PatchMon.git refs/tags/v2.1.8:refs/tags/v2.1.8`.
   Stop and investigate any conflicting local tag; do not force-replace it.
3. Verify `git merge-base --is-ancestor v2.1.8 HEAD` succeeds and check
   `git describe --tags --abbrev=0`. Do not label code as a release it does not
   contain, or keep using an older base version after merging the new release.
4. Set `NB_BUILD` for that upstream release. Review `AGENT_VERSION` separately;
   update it when agent changes are included, not just because the server changed.
5. Build with the verified base version and a full versioned image tag, for
   example `mise exec -- ./docker/build.sh --version 2.1.8 --tag 2.1.8-nb1`.
   Check the running server and bundled agent versions before deployment.

Default builds need no extra options:

```sh
mise exec -- make -C agent-source-code build
mise exec -- ./docker/build.sh --tag local
```

To deliberately test another complete agent version without changing the pin:

```sh
mise exec -- make -C agent-source-code build AGENT_VERSION=2.1.6~nb4
AGENT_VERSION=2.1.6~nb4 mise exec -- ./docker/build.sh --tag agent-test
```

`AGENT_VERSION` accepts a complete release or prerelease version, optionally
with a positive `~nbN` suffix. No server suffix is appended to this override.
Invalid or missing pin values fail before a build.

Agent Make retains its legacy explicit `VERSION` / `NB_BUILD` overrides:
`make build VERSION=2.1.6 NB_BUILD=4` still produces `2.1.6~nb4`.
An explicit `AGENT_VERSION` takes priority over that legacy override. Scripts
building both components should pass `AGENT_VERSION` explicitly for agents,
not reuse the server's `VERSION`.

CI release-context exposes separate `version` (server) and `agent-version`
outputs. The ten-target agent matrix consumes `agent-version`; server build
and release-note consumers retain `version`. The trusted release action only
reads/validates the workspace pin; it does not execute workspace helper code.

The Docker build still compiles and bundles agents by default. This change
separates advertised versions, not the image layout or binary names. If reusing
prebuilt agents with `--skip-agents`, the operator must ensure those binaries
carry the intended agent version; the pin does not rewrite existing binaries.

## Deployment and rollback

### Fork build 2.1.8~nb3

- Includes upstream `main` through `256ef52e`, beyond the `v2.1.8` tag.
  The server image tag is `2.1.8-nb3`; the bundled agent version is `2.1.8~nb2`.
- Build with Go 1.26.11, which fixes GO-2026-6859 in the HTTP server.
- Back up PostgreSQL before upgrading. Migration `000064` adds `install_state`
  and marks existing installs with users as having completed first-run setup.
- To roll back to `2.1.8~nb2`, stop the server before running `migrate down`
  from this build's `server-source-code/cmd/migrate` against the deployment
  database. Verify schema version 63 is clean before starting the previous
  image. The down migration removes only `install_state`; an image swap alone
  is not enough because the old image cannot read migration 64.

### Upstream 2.1.8 security release

- Merge the upstream `v2.1.8` tag; server `NB_BUILD=1` and agent
  `AGENT_VERSION=2.1.8~nb1` identify the first fork builds on this release.
  Publish the image as `patchmon-nb:2.1.8-nb1`, not an unqualified `nb1` tag.
- This release includes the upstream mitigation for CVE-2026-109518. The new
  `apt_disable_retries` setting defaults to true; updated agents pass
  `Acquire::Retries=0` to covered APT patch commands. See the operator guide for
  coverage limits, including Univention Patch all and compliance scanner installs.
- Deploy the server and update installed agents to `2.1.8~nb1`. Replacing the
  server container alone does not update agents or apply their mitigation.
  Older agents remain compatible but do not gain this security fix.
- Migration `000063` adds the setting with a secure default. Older servers omit
  the setting, leaving updated agents' local value unchanged; a missing local
  key defaults to disabling retries.
- Rolling agents back to a version before this fix loses the mitigation. Normal
  agent downgrade protections still apply; lowering the pin is not a rollback
  procedure.

### Independent-versioning tooling change

The independent-versioning tooling itself requires no migration, agent protocol
change, configuration change, or forced agent rollout. The server already
advertises the bundled binary's stamped
version as the agent's update target, rather than its own server version.
Installed `2.1.6~nb3` agents therefore remain current when a newer server bundles
that same agent version. Older installed agents can still update normally.

To roll back build tooling, restore its previous revision. Older tooling couples
agent versions to server releases again. Existing agent downgrade protections
remain unchanged; lowering the pin is not an agent downgrade mechanism.

## Verification

```sh
mise exec -- python3 -m unittest discover -s tools -p test_build_versions.py -v
mise exec -- bash -n tools/agent-version.sh docker/build.sh
```

The test suite follows red → green changes through Make, local image build
arguments, CI release-context shell execution, and the CI matrix shell loop.
It also builds the real native agent into a temporary directory and executes
only `--version`, checking both CLI output and Go build metadata. Tests of image
build arguments stop at a fake build tool; no image is built or published.
The tests run in the existing Agent Tests CI job.

Existing server/agent version comparison and binary detection tests cover the
unchanged update protocol. Full image deployment and live agent self-updates
remain release checks, not claims made by this build-tooling test suite.

### Verified 2026-10-28

- All 11 build-version tests passed, including the native binary's CLI version
  and build metadata with server `NB_BUILD=99` and agent `2.1.6~nb3`.
- Agent `make check` passed (format, vet, golangci-lint, tests).
- Server `go test -race ./internal/util -count=1` and focused race-enabled agent
  version/order/output tests passed.
- Shell syntax, changed YAML parsing, and `git diff --check` passed.
- Root Biome check passed with seven existing warnings and one informational
  diagnostic in unchanged files; no unrelated fixes were applied.
- No image was built/published and no agent was installed or upgraded. The
  Hosts page and Fetch Reports remain unchanged.
