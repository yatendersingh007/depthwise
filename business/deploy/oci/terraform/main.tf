# Depthwise production on OCI Always Free: one Ampere A1 VM with NO inbound rules, reached only through the
# Cloudflare Tunnel that the VM itself opens. Nothing in this file costs money on an Always Free tenancy.
# Not used here on purpose: NAT gateway, load balancer, reserved public IP, virtual private vault, block volumes.

locals {
  name               = "depthwise"
  owner              = split("/", var.github_repo)[0]
  image_prefix       = "ghcr.io/${local.owner}/depthwise"
  signer_identity    = "https://github.com/${var.github_repo}/.github/workflows/release.yml@refs/heads/main"
  backup_bucket_name = "depthwise-backups"
  secret_names       = ["depthwise-prod-env", "depthwise-tunnel-token", "depthwise-ghcr-read", "depthwise-backup-cert"]
}

data "oci_identity_availability_domains" "ads" {
  compartment_id = var.tenancy_ocid
}

data "oci_objectstorage_namespace" "ns" {
  compartment_id = var.tenancy_ocid
}

data "oci_core_images" "ol9" {
  compartment_id           = var.tenancy_ocid
  operating_system         = "Oracle Linux"
  operating_system_version = "9"
  shape                    = "VM.Standard.A1.Flex"
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
}

# ---------------------------------------------------------------- compartment
resource "oci_identity_compartment" "app" {
  compartment_id = var.tenancy_ocid
  name           = local.name
  description    = "Depthwise production"
  enable_delete  = false
}

# ---------------------------------------------------------------- network: no ingress at all
resource "oci_core_vcn" "vcn" {
  compartment_id = oci_identity_compartment.app.id
  display_name   = "${local.name}-vcn"
  cidr_blocks    = ["10.20.0.0/24"]
  dns_label      = "depthwise"
}

resource "oci_core_internet_gateway" "igw" {
  compartment_id = oci_identity_compartment.app.id
  vcn_id         = oci_core_vcn.vcn.id
  display_name   = "${local.name}-igw"
}

resource "oci_core_route_table" "rt" {
  compartment_id = oci_identity_compartment.app.id
  vcn_id         = oci_core_vcn.vcn.id
  display_name   = "${local.name}-rt"
  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.igw.id
  }
}

# The VCN's built-in list allows inbound SSH and ping. Replace its content with nothing, even though it is unused.
resource "oci_core_default_security_list" "empty" {
  manage_default_resource_id = oci_core_vcn.vcn.default_security_list_id
  display_name               = "default-empty"
}

resource "oci_core_security_list" "app" {
  compartment_id = oci_identity_compartment.app.id
  vcn_id         = oci_core_vcn.vcn.id
  display_name   = "${local.name}-no-ingress"

  # Outbound only. 443 for APIs, registries and Cloudflare; 80 for the Oracle package mirror; 9443 and 8443 for the
  # exchange streams; 7844 for the tunnel; 53 for DNS; 123 for time.
  dynamic "egress_security_rules" {
    for_each = [80, 443, 8443, 9443, 7844, 53]
    content {
      protocol    = "6"
      destination = "0.0.0.0/0"
      tcp_options {
        min = egress_security_rules.value
        max = egress_security_rules.value
      }
    }
  }
  dynamic "egress_security_rules" {
    for_each = [7844, 53, 123]
    content {
      protocol    = "17"
      destination = "0.0.0.0/0"
      udp_options {
        min = egress_security_rules.value
        max = egress_security_rules.value
      }
    }
  }
}

resource "oci_core_subnet" "app" {
  compartment_id             = oci_identity_compartment.app.id
  vcn_id                     = oci_core_vcn.vcn.id
  display_name               = "${local.name}-subnet"
  cidr_block                 = "10.20.0.0/26"
  dns_label                  = "app"
  route_table_id             = oci_core_route_table.rt.id
  security_list_ids          = [oci_core_security_list.app.id]
  prohibit_public_ip_on_vnic = false
}

# ---------------------------------------------------------------- identity of the host (no keys on disk)
resource "oci_identity_dynamic_group" "host" {
  compartment_id = var.tenancy_ocid
  name           = "${local.name}-host"
  description    = "The Depthwise production VM"
  matching_rule  = "instance.compartment.id = '${oci_identity_compartment.app.id}'"
}

resource "oci_identity_policy" "host" {
  compartment_id = var.tenancy_ocid
  name           = "${local.name}-host"
  description    = "What the VM may do: read its four secrets, write backups, post its own metrics. Nothing else."
  statements = [
    "Allow dynamic-group ${oci_identity_dynamic_group.host.name} to read secret-bundles in compartment ${oci_identity_compartment.app.name}",
    "Allow dynamic-group ${oci_identity_dynamic_group.host.name} to manage objects in compartment ${oci_identity_compartment.app.name} where target.bucket.name = '${local.backup_bucket_name}'",
    "Allow dynamic-group ${oci_identity_dynamic_group.host.name} to read objectstorage-namespaces in tenancy",
    "Allow dynamic-group ${oci_identity_dynamic_group.host.name} to use metrics in compartment ${oci_identity_compartment.app.name} where target.metrics.namespace = 'depthwise'",
    "Allow service objectstorage-${var.region} to manage object-family in compartment ${oci_identity_compartment.app.name}",
  ]
}

# ---------------------------------------------------------------- vault: the owner fills these in the console
resource "oci_kms_vault" "v" {
  compartment_id = oci_identity_compartment.app.id
  display_name   = "${local.name}-prod"
  vault_type     = "DEFAULT"
}

resource "oci_kms_key" "k" {
  compartment_id      = oci_identity_compartment.app.id
  display_name        = "${local.name}-secrets"
  management_endpoint = oci_kms_vault.v.management_endpoint
  protection_mode     = "SOFTWARE"
  key_shape {
    algorithm = "AES"
    length    = 32
  }
}

resource "oci_vault_secret" "s" {
  for_each       = toset(local.secret_names)
  compartment_id = oci_identity_compartment.app.id
  vault_id       = oci_kms_vault.v.id
  key_id         = oci_kms_key.k.id
  secret_name    = each.value
  description    = "Placeholder. Add the real value in the console with Create new version."
  secret_content {
    content_type = "BASE64"
    content      = base64encode("REPLACE_ME")
  }
  lifecycle {
    ignore_changes = [secret_content]
  }
}

# ---------------------------------------------------------------- backups
resource "oci_objectstorage_bucket" "backups" {
  compartment_id = oci_identity_compartment.app.id
  namespace      = data.oci_objectstorage_namespace.ns.namespace
  name           = local.backup_bucket_name
  access_type    = "NoPublicAccess"
  storage_tier   = "Standard"
  versioning     = "Disabled"
}

resource "oci_objectstorage_object_lifecycle_policy" "backups" {
  namespace = data.oci_objectstorage_namespace.ns.namespace
  bucket    = oci_objectstorage_bucket.backups.name
  rules {
    name        = "expire-daily-after-35-days"
    action      = "DELETE"
    time_amount = 35
    time_unit   = "DAYS"
    is_enabled  = true
    target      = "objects"
    object_name_filter {
      inclusion_prefixes = ["daily/"]
    }
  }
  depends_on = [oci_identity_policy.host]
}

# ---------------------------------------------------------------- the VM
resource "oci_core_instance" "host" {
  compartment_id      = oci_identity_compartment.app.id
  availability_domain = data.oci_identity_availability_domains.ads.availability_domains[var.availability_domain_index].name
  display_name        = "${local.name}-prod"
  shape               = "VM.Standard.A1.Flex"
  shape_config {
    ocpus         = var.ocpus
    memory_in_gbs = var.memory_gbs
  }
  source_details {
    source_type             = "image"
    source_id               = data.oci_core_images.ol9.images[0].id
    boot_volume_size_in_gbs = var.boot_volume_gbs
  }
  create_vnic_details {
    subnet_id        = oci_core_subnet.app.id
    assign_public_ip = true # only for outbound traffic; the security list admits nothing inbound
  }
  # No SSH key is installed on purpose. Admin access is the OCI console (serial console) and Run Command.
  metadata = {
    user_data = base64encode(local.user_data)
  }
  instance_options {
    are_legacy_imds_endpoints_disabled = true
  }
  is_pv_encryption_in_transit_enabled = true
  preserve_boot_volume                = true
  agent_config {
    are_all_plugins_disabled = false
    plugins_config {
      name          = "Compute Instance Monitoring"
      desired_state = "ENABLED"
    }
    plugins_config {
      name          = "Compute Instance Run Command"
      desired_state = "ENABLED"
    }
  }
  lifecycle {
    ignore_changes = [source_details[0].source_id, metadata]
  }
  depends_on = [oci_identity_policy.host, oci_vault_secret.s]
}

resource "oci_core_volume_backup_policy" "daily" {
  compartment_id = oci_identity_compartment.app.id
  display_name   = "${local.name}-daily-4-kept"
  schedules {
    backup_type       = "INCREMENTAL"
    period            = "ONE_DAY"
    retention_seconds = 345600
    time_zone         = "UTC"
    offset_type       = "STRUCTURED"
    hour_of_day       = 20
  }
}

resource "oci_core_volume_backup_policy_assignment" "boot" {
  asset_id  = oci_core_instance.host.boot_volume_id
  policy_id = oci_core_volume_backup_policy.daily.id
}

# ---------------------------------------------------------------- alerts
resource "oci_ons_notification_topic" "alerts" {
  compartment_id = oci_identity_compartment.app.id
  name           = "${local.name}-alerts"
}

resource "oci_ons_subscription" "mail" {
  compartment_id = oci_identity_compartment.app.id
  topic_id       = oci_ons_notification_topic.alerts.id
  protocol       = "EMAIL"
  endpoint       = var.alarm_email
}

locals {
  alarms = {
    "memory-high"       = { ns = "oci_computeagent", q = "MemoryUtilization[5m]{resourceId = \"${oci_core_instance.host.id}\"}.mean() > 85", sev = "CRITICAL" }
    "cpu-high"          = { ns = "oci_computeagent", q = "CpuUtilization[5m]{resourceId = \"${oci_core_instance.host.id}\"}.mean() > 90", sev = "WARNING" }
    "disk-high"         = { ns = "depthwise", q = "DiskUsedPercent[5m].max() > 80", sev = "CRITICAL" }
    "backup-stale"      = { ns = "depthwise", q = "BackupAgeHours[5m].max() > 26", sev = "CRITICAL" }
    "deploy-failed"     = { ns = "depthwise", q = "DeployOk[15m].min() < 1", sev = "WARNING" }
    "signature-failure" = { ns = "depthwise", q = "SignatureFailure[5m].sum() > 0", sev = "CRITICAL" }
  }
}

resource "oci_monitoring_alarm" "a" {
  for_each              = local.alarms
  compartment_id        = oci_identity_compartment.app.id
  metric_compartment_id = oci_identity_compartment.app.id
  display_name          = "${local.name}-${each.key}"
  namespace             = each.value.ns
  query                 = each.value.q
  severity              = each.value.sev
  destinations          = [oci_ons_notification_topic.alerts.id]
  is_enabled            = true
  pending_duration      = "PT5M"
  body                  = "See RUNBOOK.md, alarms."
}

resource "oci_budget_budget" "guard" {
  compartment_id = var.tenancy_ocid
  amount         = var.budget_amount
  reset_period   = "MONTHLY"
  display_name   = "${local.name}-guard"
  description    = "Always Free should cost nothing. Any spend is a mistake to look at."
  target_type    = "COMPARTMENT"
  targets        = [oci_identity_compartment.app.id]
}

resource "oci_budget_alert_rule" "actual" {
  budget_id      = oci_budget_budget.guard.id
  display_name   = "any-actual-spend"
  threshold      = 100
  threshold_type = "PERCENTAGE"
  type           = "ACTUAL"
  recipients     = var.alarm_email
  message        = "Depthwise on OCI has started to cost money. Check the Cost Analysis page for what is not Always Free."
}

resource "oci_budget_alert_rule" "forecast" {
  budget_id      = oci_budget_budget.guard.id
  display_name   = "forecast-spend"
  threshold      = 100
  threshold_type = "PERCENTAGE"
  type           = "FORECAST"
  recipients     = var.alarm_email
  message        = "Depthwise on OCI is forecast to cost money this month."
}

# ---------------------------------------------------------------- what the VM gets at first boot
locals {
  env_block = <<ENVSH
install -d -m 755 /etc/depthwise /var/lib/depthwise /opt/depthwise
cat >/etc/depthwise/instance.env <<'ENV'
REGION=${var.region}
COMPARTMENT_ID=${oci_identity_compartment.app.id}
VAULT_ID=${oci_kms_vault.v.id}
NAMESPACE=${data.oci_objectstorage_namespace.ns.namespace}
BACKUP_BUCKET=${local.backup_bucket_name}
IMAGE_PREFIX=${local.image_prefix}
SIGNER_IDENTITY=${local.signer_identity}
REGISTRY_USER=${var.registry_user}
CLOUDFLARED_IMAGE=${var.cloudflared_image}
COSIGN_VERSION=${var.cosign_version}
COSIGN_SHA256_ARM64=${var.cosign_sha256_arm64}
COMPOSE_VERSION=${var.compose_version}
COMPOSE_SHA256_ARM64=${var.compose_sha256_arm64}
ENV
chmod 644 /etc/depthwise/instance.env
cat >/opt/depthwise/reconcile.sh <<'RECONCILE_EOF'
${file("${path.module}/../host/reconcile.sh")}
RECONCILE_EOF
chmod 755 /opt/depthwise/reconcile.sh
ENVSH
  user_data = join("\n", ["#!/bin/bash", "set -euxo pipefail", local.env_block, file("${path.module}/bootstrap.sh")])
}
