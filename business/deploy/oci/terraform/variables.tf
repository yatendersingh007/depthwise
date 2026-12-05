# Resource Manager fills tenancy_ocid and region automatically. Everything else has a default or is asked for.
variable "tenancy_ocid" {
  type = string
}

variable "region" {
  type        = string
  description = "Your HOME region. Always Free compute only works there. ap-mumbai-1 or ap-hyderabad-1."
  default     = "ap-mumbai-1"
}

variable "alarm_email" {
  type        = string
  description = "Mailbox that receives alarm and budget mails."
}

variable "github_repo" {
  type        = string
  description = "owner/name of the GitHub repository whose release workflow is trusted to sign images (lowercase)."
  default     = "yatendersingh007/depthwise"
}

variable "registry_user" {
  type        = string
  description = "GitHub user that owns the read-only GHCR token stored in Vault (lowercase)."
  default     = "yatendersingh007"
}

variable "cloudflared_image" {
  type        = string
  description = "Pinned by digest on purpose. Change tag and digest together in a reviewed commit."
  default     = "cloudflare/cloudflared:2026.12.0@sha256:cfe98613e211b393c5dd7dfd7adc4d302a16d87d7601b5f193edf343cc1e0254"
}

variable "ocpus" {
  type        = number
  description = "Always Free allows 2 OCPUs of Ampere A1 in total, shared by every instance."
  default     = 2
}

variable "memory_gbs" {
  type        = number
  description = "Always Free allows 12 GB of Ampere A1 memory in total."
  default     = 12
}

variable "boot_volume_gbs" {
  type        = number
  description = "Always Free allows 200 GB of boot plus block volume in total."
  default     = 80
}

variable "availability_domain_index" {
  type        = number
  description = "Mumbai and Hyderabad have one domain. Where a region has three, try 1 and 2 when the first reports no capacity."
  default     = 0
}

variable "budget_amount" {
  type        = number
  description = "Monthly budget alert in the currency of your Oracle account (1 for USD, about 85 for INR). The Always Free setup should cost nothing."
  default     = 1
}

variable "cosign_version" {
  type    = string
  default = "v3.1.6"
}

# Pinned checksums for the cosign release binaries (from the release page, checked at the time of writing).
variable "cosign_sha256_arm64" {
  type    = string
  default = "bbb2ebc765f483cf9fac42da8763dddc2b55b350ee12ea0c44a520a6d6d52334"
}

variable "compose_version" {
  type    = string
  default = "v5.8.1"
}

variable "compose_sha256_arm64" {
  type    = string
  default = "e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce"
}
