# The ops bundle as an image: the compose file and the host scripts, nothing else. CI signs it with cosign like
# the app images, and the instance verifies the signature before it copies a single file out of it.
# Build with context business/deploy:  docker buildx build -f oci/ops.Dockerfile --platform linux/arm64 business/deploy
FROM scratch
COPY ec2/docker-compose.prod.yml /ops/docker-compose.prod.yml
COPY oci/host/reconcile.sh oci/host/fetch-secrets.sh oci/host/backup.sh /ops/
