#!/usr/bin/env bash
set -euo pipefail

# Deploy the built SPA to Azure Blob static website and apply IP firewall rules.
#
# Required env:
#   STORAGE_ACCOUNT   - Azure storage account name
#   RESOURCE_GROUP    - Resource group of the storage account
#   ALLOWED_IPS       - Comma-separated IPv4 addresses or CIDRs (e.g. "1.2.3.4,10.0.0.0/24")
#
# Optional:
#   LOCATION          - Azure region (default westeurope)

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCATION="${LOCATION:-westeurope}"

: "${STORAGE_ACCOUNT:?Set STORAGE_ACCOUNT}"
: "${RESOURCE_GROUP:?Set RESOURCE_GROUP}"

if ! command -v az >/dev/null; then
  echo "Azure CLI (az) is required" >&2
  exit 1
fi

if [[ -z "${ALLOWED_IPS:-}" ]]; then
  DETECTED="$(curl -4 -fsS --max-time 5 https://api.ipify.org || true)"
  if [[ -z "$DETECTED" ]]; then
    echo "Set ALLOWED_IPS (comma-separated IPv4/CIDR), or ensure api.ipify.org is reachable" >&2
    exit 1
  fi
  ALLOWED_IPS="$DETECTED"
  echo "ALLOWED_IPS not set — using your current public IPv4: $ALLOWED_IPS"
fi

echo "Building web…"
npm run build -w web --prefix "$ROOT"

echo "Ensuring storage account exists…"
if ! az storage account show --name "$STORAGE_ACCOUNT" --resource-group "$RESOURCE_GROUP" >/dev/null 2>&1; then
  az storage account create \
    --name "$STORAGE_ACCOUNT" \
    --resource-group "$RESOURCE_GROUP" \
    --location "$LOCATION" \
    --sku Standard_LRS \
    --kind StorageV2 \
    --allow-blob-public-access false
fi

echo "Enabling static website…"
az storage blob service-properties update \
  --account-name "$STORAGE_ACCOUNT" \
  --static-website \
  --index-document index.html \
  --404-document index.html \
  --auth-mode login

echo "Uploading dist to \$web…"
az storage blob upload-batch \
  --account-name "$STORAGE_ACCOUNT" \
  --destination '$web' \
  --source "$ROOT/web/dist" \
  --overwrite \
  --auth-mode login

echo "Applying network firewall (default deny + allowlisted IPs)…"
az storage account update \
  --name "$STORAGE_ACCOUNT" \
  --resource-group "$RESOURCE_GROUP" \
  --default-action Deny \
  --bypass AzureServices \
  --allow-blob-public-access false

EXISTING_IPS="$(az storage account show \
  -n "$STORAGE_ACCOUNT" \
  -g "$RESOURCE_GROUP" \
  --query "networkRuleSet.ipRules[].ipAddressOrRange" -o tsv || true)"

if [[ -n "${EXISTING_IPS}" ]]; then
  while IFS= read -r existing; do
    [[ -z "$existing" ]] && continue
    az storage account network-rule remove \
      --account-name "$STORAGE_ACCOUNT" \
      --resource-group "$RESOURCE_GROUP" \
      --ip-address "$existing" >/dev/null || true
  done <<< "$EXISTING_IPS"
fi

IFS=',' read -ra IPS <<< "$ALLOWED_IPS"
for ip in "${IPS[@]}"; do
  ip="$(echo "$ip" | xargs)"
  [[ -z "$ip" ]] && continue
  az storage account network-rule add \
    --account-name "$STORAGE_ACCOUNT" \
    --resource-group "$RESOURCE_GROUP" \
    --ip-address "$ip"
done

ENDPOINT="$(az storage account show \
  --name "$STORAGE_ACCOUNT" \
  --resource-group "$RESOURCE_GROUP" \
  --query "primaryEndpoints.web" -o tsv)"

echo
echo "Deployed static site:"
echo "  $ENDPOINT"
echo
echo "Note: Playback still requires the LAN bridge (npm start)."
echo "Open http://<bridge-lan-ip>:8080 at the event for same-origin UI + API."
