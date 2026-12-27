# RFC: fnOS App Center package for the agent

Status: implemented

English | [中文](2026-12-27-fnos-agent-package.zh.md)

## Problem

The agent's two acquisition paths — the install.sh one-liner and the Docker Hub image — assume a shell and a Docker vocabulary. Owners of a fnOS (飞牛) NAS, the natural always-on host for a WoL agent, install software through the App Center as `.fpk` packages and many never open SSH; for them the one-liner is a dead end. The platform constrains what a package may be: `.fpk` archives built by the official fnpack, a non-root package user, no listening port unless declared, wizard fields injected as environment variables for lifecycle scripts, Docker apps driven by a compose file the App Center starts and stops, a store review that rejects root daemons and undisclosed interfaces, and a package version format of `x.y.z[-r]`. The agent already satisfies the runtime constraints — outbound-only, host networking for the broadcast, a multi-arch image — but nothing in the repository produced a package, pinned the image to the package version, or carried the pairing values from the web UI into the install.

## Decision

### Package shape: Docker template, no desktop entry

[`fnos/wakewake-agent/`](../../../../fnos/wakewake-agent/) is the package source: `manifest` (`platform=all`, `os_min_version=1.2.0`, `ctl_stop=true`, `checkport=false` with no `service_port`, `disable_authorization_path=true`), `config/privilege` (`run-as=package`), `config/resource` (`docker-project`), `app/docker/docker-compose.yaml`, `wizard/install` and `wizard/config`, the `cmd/` lifecycle scripts, and the two icons generated from the brand mark by [`fnos/make-icons.py`](../../../../fnos/make-icons.py). There is no `app/ui/`: the agent has no user interface, and configuration happens in the App Center's app-settings page through `wizard/config`. The compose file is the Docker-route contract of [agent-distribution](../../../../specs/backend/agent-distribution.md) made declarative — `network_mode: host`, `restart: unless-stopped`, `WAKEWAKE_HOME=/data`, `${TRIM_PKGVAR}/data:/data`, `container_name: wakewake-agent`.

### Pairing values travel through an env file, not compose interpolation

The install wizard collects `wizard_server_url` and `wizard_pairing_code`. fnOS documents that wizard fields reach lifecycle scripts as environment variables; whether the compose runner receives them is undocumented. `cmd/common` therefore renders them into `${TRIM_PKGVAR}/agent.env` (mode 0600, it holds the pairing code) and compose loads that file through `env_file`. Empty values never overwrite an existing file, so the upgrade and config callbacks can run without wizard input; `cmd/main start` fails with a user-visible message when the file is missing; `uninstall_callback` deletes the file and leaves `key.pem` to fnOS's own `var` retention.

### The image tag equals the package version; placeholders render at build time

The repository copy keeps `@WAKEMAKE_VERSION@` in `manifest` and the compose file. [`fnos/build-fpk.sh`](../../../../fnos/build-fpk.sh) renders a temporary copy, runs fnpack under `umask 022`, and writes `fnos/dist/wakewake-agent-<version>[-unsigned].fpk` plus its `.sha256`. The package version is the agent image tag, because `docker-publish.yml` publishes that tag from the same git tag: a store upgrade is a new package pointing at a new exact image, never `latest`. fnpack 1.3.4 accepts `x.y.z[-r]` only, so prerelease tags (`v0.1.3-rc.1`) publish images only and the script rejects such a version before fnpack runs.

### CI: the fpk job lives in release.yml; signing is optional and named

[`.github/actions/setup-fnpack`](../../../../.github/actions/setup-fnpack/action.yml) installs fnpack 1.3.4 pinned by SHA-256 (Linux x86_64 runners only) and imports the developer certificate when both `FNOS_DEVELOPER_KEY` and `FNOS_DEVELOPER_CERT` are set. The `fpk` job in [`release.yml`](../../../../.github/workflows/release.yml) waits until `jukanntenn/wakewake-agent:<version>` exists on Docker Hub, builds the package, and uploads it to the GitHub Release the workflow already owns. Without the secrets the artifact is built `--nosign` and named `-unsigned`: usable for App Center manual install, impossible to mistake for a submittable package.

### Agents page: a third tab with the two wizard values

The command card on the agents page gains an `fnOS` tab beside Linux and Docker. It shows a three-step note with the GitHub Releases link and the two values the wizard asks for — server URL (`window.location.origin`) and the pairing code — each with its own copy button; the mechanism lives in [agent-onboarding](../../../../specs/frontend/agent-onboarding.md). The per-block copy flags share one `useTransientFlag` hook instead of one effect per flag.

## Verification

`fnos/build-fpk.sh --nosign 0.1.3` with fnpack 1.3.4 passes fnpack's own file verification; the archive carries the normalized manifest with fnpack's `checksum` line, `app.tgz` (the compose file and `config/`), `cmd/`, `wizard/`, and both icons, every entry 0755 or 0644. The script rejects `0.1.3-rc.1` before fnpack runs. `agent page.test.tsx` covers the fnOS tab (values rendered, no command line, per-value copy); `pnpm lint`, `typecheck`, and `test:run` pass. `actionlint` is clean on `release.yml`. Not verified in this change, because no fnOS device was at hand: host networking under fnOS's compose runner, wizard injection into `install_callback`, the restart semantics after `config_callback`, and store acceptance — [devops/fnos-app.md](../../../../devops/fnos-app.md) carries them as the on-device checklist.

## Alternatives considered

**A native-binary package (musl binaries inside `app.tgz`, `cmd/main` supervising the process).** Lost: it needs one package per architecture (`x86`, `arm`), PID and log management scripts, and a runtime that diverges from the documented Docker route; the Docker template yields a single `platform=all` package over the same image the Docker route already ships. Accepted cost: the Docker app depends on fnOS Docker being installed and initialized — the App Center refuses such installs otherwise — which is the normal fnOS user path.

**Referencing `${wizard_*}` directly in the compose `environment`.** Lost: undocumented, and an unsubstituted variable becomes an empty server URL and an agent that fails without a readable reason; the env file relies only on documented behavior.

**A floating `latest` image tag.** Lost: store upgrades become no-ops, the review sees unpredictable network behavior, and a broken `latest` reaches every installation without a package version change.

**A separate `fnos-release.yml` workflow.** Lost: two workflows racing to own the GitHub Release; the package belongs to `release.yml`, which creates the Release, and its only cross-workflow dependency (the image tag) is a wait step.

**Mapping prerelease versions (`0.1.3-rc.1` to `0.1.3-1`) to ship prerelease packages.** Lost: fnOS orders `0.1.3-1` after `0.1.3`, so a tester could not upgrade from the release candidate to the final package; prereleases publish images only.

**Failing the job when signing secrets are absent.** Lost: the pipeline could not be exercised before the developer certificate exists; an explicitly named `-unsigned` artifact serves App Center manual install and cannot be submitted by mistake.

**Community stores (conversun/fnos-apps, FnDepot) as the distribution channel.** Deferred rather than rejected: the official App Center is the primary channel, and community stores repackage upstream releases, so they can pick the published package up later without a second source of truth.

**A unified-gateway entry that reuses the NAS login.** Lost: the agent has no HTTP surface, and the web UI is the public service rather than a NAS-hosted page.

**"Log in with the fnOS account" on the public web UI.** Deferred: fnOS exposes no third-party identity provider — only NAS-scoped unified-gateway headers and the device-authorization flow of its CLI, both bound to one NAS — so an external-identity model waits for a platform capability and is not built on speculation.

## Consequences

fnOS owners get the App Center path — install, paste two values from the agents page, start — with no shell, and the agents page carries it in all eight locales. Costs: one more artifact per stable release, two repository secrets to manage (`FNOS_DEVELOPER_KEY`, `FNOS_DEVELOPER_CERT`) before the first submittable package, a dependency on fnOS Docker, and a settings change that still needs an app restart because `config_callback` cannot restart the container itself. On-device validation and the store submission are open and tracked in [devops/fnos-app.md](../../../../devops/fnos-app.md).
