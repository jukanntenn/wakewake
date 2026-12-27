# fnOS App Center package (wakewake-agent)

English | [中文](fnos-app.zh.md)

How the agent's 飞牛 fnOS package is built, tested on a device, signed in CI, and submitted to the App Center. The package's mechanisms and invariants live in [agent-distribution](../specs/backend/agent-distribution.md); the decisions and what they beat live in [the RFC](../.agents/rfcs/implemented/feature/2026-12-27-fnos-agent-package.md). Package source: [`fnos/wakewake-agent/`](../fnos/wakewake-agent/); build entry: [`fnos/build-fpk.sh`](../fnos/build-fpk.sh).

## Prerequisites

- **fnpack 1.3.4**, the official packer (<https://developer.fnnas.com/docs/cli/fnpack/>): download `fnpack-1.3.4-linux-amd64`, `chmod +x`, and either put it on `PATH` or point `FNPACK` at it.
- **A fnOS test device** (or an x86 VM) on fnOS ≥ 1.2.0 with the Docker app installed and initialized, and an administrator login. The package is a Docker app, so the App Center refuses to install it while Docker is uninitialized.
- **For submission only**: a developer account at <https://developer.fnnas.com/console> (manual review plus real-name verification) and a developer certificate. Generate the key and CSR locally, upload only the CSR, download the certificate, then import both:

  ```bash
  openssl req -new -newkey rsa:2048 -nodes -keyout developer.key -out developer.csr -subj "/CN=fnOS Development/O=fnOS/OU=P1"
  # upload developer.csr in the developer center, download developer.crt
  fnpack cert import -key ./developer.key -crt ./developer.crt
  fnpack cert status
  ```

  The private key never enters the repository or the package; CI receives it as the `FNOS_DEVELOPER_KEY` secret.

## Build locally

```bash
python3 fnos/make-icons.py                              # only when the brand mark changes
FNPACK=/path/to/fnpack fnos/build-fpk.sh --nosign 0.1.3  # → fnos/dist/wakewake-agent-0.1.3-unsigned.fpk + .sha256
FNOS_DEVELOPER_KEY=… FNOS_DEVELOPER_CERT=… fnos/build-fpk.sh 0.1.3   # signed: wakewake-agent-0.1.3.fpk
```

The version is the agent image tag the compose file pins. fnpack accepts `x.y.z[-r]` with integer parts only, so a SemVer prerelease such as `0.1.3-rc.1` is rejected before fnpack runs: prerelease tags publish images, stable tags publish images and the package. An unsigned package is for App Center manual install only and cannot be submitted.

## Test on a device

1. Install: App Center → **Manual install** → the `.fpk` (an unsigned package shows the "unverified" warning). Scripted alternatives on the NAS: `appcenter-cli install-fpk wakewake-agent-0.1.3.fpk --env wizard.env` with `wizard_server_url=…` and `wizard_pairing_code=…` in the env file; or the official `fnos-cli` over HTTPS: `fnos-cli app install-fpk ./wakewake-agent-0.1.3.fpk --volume-id <id> --dry-run --yes`, then rerun with `--accept-package-risk <fingerprint>` for an unsigned package.
2. In the install wizard paste the two values the web agents page shows under its **fnOS** tab (server URL and pairing code), then start the app. The agents page turns online on its next 5-second poll.
3. Work through the on-device checklist — these are the behaviors a build cannot prove:
   - **Host networking**: the container runs with `network_mode: host` and a wake from the web UI reaches the LAN device (a bridge-network agent reports success while nothing arrives; `wakes.source_ip` is the triage).
   - **Wizard injection**: `install_callback` wrote `<var>/agent.env` with both values and mode 0600.
   - **Status**: stopping and starting the app in the App Center flips `cmd/main status` (the app card shows running / stopped correctly).
   - **Settings change**: editing the values in the app-settings wizard and restarting the app re-pairs with the new code; the file is not overwritten when the wizard submits empty fields.
   - **Upgrade and uninstall**: installing the next `.fpk` over the current one keeps the pairing; uninstalling removes `agent.env` and leaves `key.pem` in `var`.
   - **Logs**: `docker logs wakewake-agent` on the NAS; the app has no UI of its own.

## CI and signing secrets

[`release.yml`](../.github/workflows/release.yml) runs the `fpk` job on every `v*` tag after creating the Release: it waits until `jukanntenn/wakewake-agent:<version>` exists (published in parallel by `docker-publish.yml`), builds through `fnos/build-fpk.sh`, and uploads the `.fpk` and `.sha256` to the Release. Prerelease tags skip the job. [`.github/actions/setup-fnpack`](../.github/actions/setup-fnpack/action.yml) installs fnpack pinned by version **and** SHA-256; bump both inputs together.

Set two repository secrets before the first submittable package: `FNOS_DEVELOPER_KEY` and `FNOS_DEVELOPER_CERT`, each holding the PEM text. While either is missing the job builds a `-unsigned` package and says so in the log.

## Submit to the App Center

Use the signed package from the stable Release (never a `-unsigned` one). In the developer center create the app, upload the `.fpk` for each platform (`platform=all` is one package), and prepare: screenshots of the real flow (the install wizard, the web agents page online), the description from the manifest, and the review note stating that the agent opens no port, sends traffic only to the server the user configures, embeds no third-party SDK, and is AGPL-3.0 with its source at <https://github.com/jukanntenn/wakewake>. After approval the version waits in the "pending release" state until **Publish** is clicked. Updates repeat the cycle: a new stable tag produces a new signed package, uploaded as a new version.
