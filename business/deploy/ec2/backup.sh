#!/bin/bash
# Nightly: online SQLite backup inside the api container, encrypt on the host with the owner's PUBLIC certificate
# (openssl smime, no extra tool), upload to S3, verify the object exists. The private key is never on this machine.
set -euo pipefail
umask 077
. /etc/depthwise/instance.env           # AWS_REGION, BACKUP_BUCKET, BACKUP_CERT_PARAM
work=$(mktemp -d /var/tmp/dw-backup.XXXXXX); trap 'rm -rf "$work"' EXIT
aws ssm get-parameter --region "$AWS_REGION" --name "$BACKUP_CERT_PARAM" --query Parameter.Value --output text >"$work/cert.pem"
docker exec depthwise-api-1 node backend/dist/scripts/backup.js
newest=$(docker exec depthwise-api-1 sh -c 'ls -1 /data/backup-*.db | sort | tail -1')
docker cp "depthwise-api-1:$newest" "$work/db.sqlite"
openssl smime -encrypt -binary -aes256 -outform DER -in "$work/db.sqlite" -out "$work/db.sqlite.enc" "$work/cert.pem"
rm -f "$work/db.sqlite"
key="daily/$(date -u +%F)/$(basename "$newest").enc"
aws s3 cp --region "$AWS_REGION" --sse AES256 "$work/db.sqlite.enc" "s3://$BACKUP_BUCKET/$key" --only-show-errors
aws s3api head-object --region "$AWS_REGION" --bucket "$BACKUP_BUCKET" --key "$key" >/dev/null
aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace Depthwise --metric-name BackupSuccess --value 1 --unit Count
echo "backup uploaded: $key"
