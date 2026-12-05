terraform {
  required_version = ">= 1.3.0"
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "~> 7.0"
    }
  }
}

# In OCI Resource Manager and in Cloud Shell the provider picks up the signed-in identity by itself.
provider "oci" {
  region = var.region
}
