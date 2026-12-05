#!/bin/bash
# Nightly: online SQLite backup inside the api container, encrypt on the host with the owner's PUBLIC certificate
# (openssl smime), upload to OCI Object Storage, verify the object exists. The private key is never on this machine.
set -euo pipefail
umask 077
. /etc/depthwise/instance.env           # REGION, VAULT_ID, NAMESPACE, BACKUP_BUCKET
work=$(mktemp -d /var/tmp/dw-backup.XXXXXX); trap 'rm -rf "$work"' EXIT
oci secrets secret-bundle get-secret-bundle-by-name --auth instance_principal --region "$REGION" --vault-id "$VAULT_ID" \
  --secret-name depthwise-backup-cert --stage CURRENT --query 'data."secret-bundle-content".content' --raw-output | base64 -d >"$work/cert.pem"
grep -q 'BEGIN CERTIFICATE' "$work/cert.pem" || { echo "depthwise-backup-cert is not filled in yet" >&2; exit 3; }
docker exec depthwise-api-1 node backend/dist/scripts/backup.js
newest=$(docker exec depthwise-api-1 sh -c 'ls -1 /data/backup-*.db | sort | tail -1')
docker cp "depthwise-api-1:$newest" "$work/db.sqlite"
openssl smime -encrypt -binary -aes256 -outform DER -in "$work/db.sqlite" -out "$work/db.sqlite.enc" "$work/cert.pem"
rm -f "$work/db.sqlite"
key="daily/$(date -u +%F)/$(basename "$newest").enc"
oci os object put --auth instance_principal --region "$REGION" --namespace-name "$NAMESPACE" --bucket-name "$BACKUP_BUCKET" \
  --name "$key" --file "$work/db.sqlite.enc" --force >/dev/null
oci os object head --auth instance_principal --region "$REGION" --namespace-name "$NAMESPACE" --bucket-name "$BACKUP_BUCKET" --name "$key" >/dev/null
date +%s >/var/lib/depthwise/last-backup
echo "backup uploaded: $key"
