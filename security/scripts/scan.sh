#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"

reports_base=${RUNNER_TEMP:-"$PWD/.tmp"}
mkdir -p "$reports_base"
reports=$(mktemp -d "$reports_base/rayl-security.XXXXXXXX")
semgrep=semgrep/semgrep:1.187.0
gitleaks=ghcr.io/gitleaks/gitleaks:v8.30.1
trivy=ghcr.io/aquasecurity/trivy:0.76.2

run_check() {
  local label=$1 findings_exit=$2 status=0
  shift 2
  "$@" > "$reports/$label.log" 2>&1 || status=$?
  if (( status == findings_exit )); then
    printf '%s reported findings. Review the security summary.\n' "$label"
    case "$label" in
      secret-source|secret-history)
        node security/scripts/report.mjs secrets "$reports/gitleaks-${label#secret-}.json" "$label" ||
          printf 'Unable to write the secret scanning summary.\n'
        ;;
      trivy-server|trivy-web|trivy-postgres|trivy-postgres-libxml2-preview)
        node security/scripts/report.mjs images "$reports/$label.json" "$label" ||
          printf 'Unable to write the image scanning summary.\n'
        ;;
    esac
  elif (( status != 0 )); then
    printf '%s failed to execute (%s). Review diagnostics privately.\n' "$label" "$status"
  else
    printf '%s completed. Review report coverage.\n' "$label"
  fi
  return "$status"
}

trivy_scan() {
  docker run --rm --user "$(id -u):$(id -g)" -e HOME=/report \
    -v "$PWD:/src:ro" -v "$reports:/report" "$trivy" \
    "$@"
}

case "${1:-}" in
  secrets)
    source=$(mktemp -d "$reports_base/rayl-source.XXXXXXXX")
    trap 'find "$source" -depth -delete' EXIT
    git ls-files --cached --others --exclude-standard -z | while IFS= read -r -d '' path; do
      if [[ -L "$path" ]]; then
        printf 'Symlink in source scope. Review before scanning.\n' >&2
        exit 2
      fi
      if [[ -f "$path" ]]; then cp --parents -- "$path" "$source"; fi
    done
    run_check secret-source 10 docker run --rm --network none --user "$(id -u):$(id -g)" \
      -v "$source:/src:ro" -v "$reports:/report" "$gitleaks" dir /src \
      --redact=100 --no-banner --exit-code 10 --report-format json --report-path /report/gitleaks-source.json
    ;;
  secrets-history)
    git rev-parse --verify HEAD >/dev/null 2>&1 || { printf 'Git HEAD is missing. History scan cannot run.\n'; exit 2; }
    run_check secret-history 10 docker run --rm --network none --user "$(id -u):$(id -g)" \
      -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0=/src \
      -v "$PWD:/src:ro" -v "$reports:/report" "$gitleaks" git /src --log-opts='--all HEAD' \
      --gitleaks-ignore-path /src/security/configs/gitleaks-history.ignore \
      --redact=100 --no-banner --exit-code 10 --report-format json --report-path /report/gitleaks-history.json
    ;;
  sast)
    run_check semgrep 1 docker run --rm --network none --user "$(id -u):$(id -g)" \
      -e HOME=/tmp -v "$PWD:/src:ro" -v "$reports:/report" -w /src "$semgrep" \
      semgrep scan --strict --metrics=off --disable-version-check --error --config security/configs/semgrep.yml \
      --json --output /report/semgrep.json apps/server/src apps/miniapp/src database/src packages/shared/src
    ;;
  dependencies)
    export npm_config_registry=https://registry.npmjs.org/
    status=0
    pnpm audit --audit-level high --json > "$reports/pnpm-audit.json" 2> "$reports/pnpm-audit.log" || status=$?
    if (( status > 1 )) || ! node -e '
      try {
        const report = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
        process.exit(report && typeof report === "object" && !report.error ? 0 : 1)
      } catch { process.exit(1) }
    ' "$reports/pnpm-audit.json"; then
      printf 'pnpm audit failed to return an advisory report. Review diagnostics privately.\n'
      exit 2
    fi
    if (( status == 1 )); then
      printf 'pnpm audit reported findings. Review privately.\n'
    else
      printf 'pnpm audit completed. Review report coverage.\n'
    fi
    exit "$status"
    ;;
  config)
    run_check trivy-config 10 trivy_scan config --skip-dirs '**/node_modules,**/.git,**/.tmp' --severity HIGH,CRITICAL \
      --exit-code 10 --format json --output /report/trivy-config.json /src
    ;;
  images|postgres-libxml2-preview)
    targets=(server web postgres)
    if [[ "$1" == postgres-libxml2-preview ]]; then
      targets=(postgres-libxml2-preview)
    fi
    status=0
    for target in "${targets[@]}"; do
      image="rayl-security-$target:local"
      if ! docker build --file infrastructure/Dockerfile --target "$target" -t "$image" . \
        > "$reports/build-$target.log" 2>&1; then
        printf '%s image preparation failed. Review diagnostics privately.\n' "$target"
        status=2
        continue
      fi
      trap 'rm -f -- "$reports/$target.tar"' EXIT
      docker image inspect --format '{{.Id}} {{json .RepoDigests}}' "$image" > "$reports/digests-$target.log"
      docker save "$image" --output "$reports/$target.tar"
      run_check "trivy-$target" 10 trivy_scan image --input "/report/$target.tar" --scanners vuln --severity HIGH,CRITICAL \
        --exit-code 10 --format json --output "/report/trivy-$target.json" || status=$?
      run_check "sbom-$target" 1 trivy_scan image --input "/report/$target.tar" --format cyclonedx \
        --output "/report/sbom-$target.cdx.json" || status=$?
      rm -- "$reports/$target.tar"
      trap - EXIT
    done
    exit "$status"
    ;;
  *)
    printf 'Usage: bash security/scripts/scan.sh {secrets|secrets-history|sast|dependencies|config|images|postgres-libxml2-preview}\n' >&2
    exit 2
    ;;
esac
