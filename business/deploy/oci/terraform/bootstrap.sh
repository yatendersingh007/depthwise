# Second half of the first-boot script (the first half, written by Terraform, creates /etc/depthwise/instance.env
# and the first copy of /opt/depthwise/reconcile.sh). Runs once as root. No secrets and no application code here:
# the app arrives later through reconcile.sh, as signed images, after the owner approves a release.
. /etc/depthwise/instance.env

# Nobody logs in to this machine: no SSH daemon. (Nothing could reach it anyway, the network admits no inbound.)
systemctl disable --now sshd || true

dnf -y install dnf-automatic python3-oci-cli openssl
sed -i 's/^apply_updates.*/apply_updates = yes/; s/^upgrade_type.*/upgrade_type = security/' /etc/dnf/automatic.conf
systemctl enable --now dnf-automatic.timer

# Docker Engine from Docker's signed repository (the repo file pins its GPG key), Compose pinned by checksum.
dnf -y install dnf-plugins-core
dnf config-manager --add-repo https://download.docker.com/linux/rhel/docker-ce.repo
dnf -y install --allowerasing docker-ce docker-ce-cli containerd.io
install -d /usr/libexec/docker/cli-plugins /etc/docker
curl -fsSL -o /usr/libexec/docker/cli-plugins/docker-compose "https://github.com/docker/compose/releases/download/$COMPOSE_VERSION/docker-compose-linux-aarch64"
echo "$COMPOSE_SHA256_ARM64  /usr/libexec/docker/cli-plugins/docker-compose" | sha256sum -c -
chmod 755 /usr/libexec/docker/cli-plugins/docker-compose
printf '{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"5"},"no-new-privileges":true,"live-restore":true}\n' >/etc/docker/daemon.json
systemctl enable --now docker

# cosign, pinned by checksum. It checks the signature on every image before anything is started.
curl -fsSL -o /usr/local/bin/cosign "https://github.com/sigstore/cosign/releases/download/$COSIGN_VERSION/cosign-linux-arm64"
echo "$COSIGN_SHA256_ARM64  /usr/local/bin/cosign" | sha256sum -c -
chmod 755 /usr/local/bin/cosign

cat >/etc/systemd/system/depthwise-reconcile.service <<'UNIT'
[Unit]
Description=Depthwise: apply the approved signed release
After=docker.service network-online.target
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/opt/depthwise/reconcile.sh
TimeoutStartSec=600
UNIT
cat >/etc/systemd/system/depthwise-reconcile.timer <<'UNIT'
[Unit]
Description=Depthwise reconcile, every 2 minutes
[Timer]
OnBootSec=60
OnUnitActiveSec=120
AccuracySec=10s
[Install]
WantedBy=timers.target
UNIT
cat >/etc/systemd/system/depthwise-backup.service <<'UNIT'
[Unit]
Description=Depthwise nightly encrypted backup
After=docker.service
[Service]
Type=oneshot
ExecStart=/opt/depthwise/backup.sh
UNIT
cat >/etc/systemd/system/depthwise-backup.timer <<'UNIT'
[Unit]
Description=Depthwise backup, 02:10 IST daily
[Timer]
OnCalendar=*-*-* 20:40:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now depthwise-reconcile.timer depthwise-backup.timer
echo "bootstrap finished"
