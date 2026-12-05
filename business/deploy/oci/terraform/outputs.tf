output "instance_id" {
  value = oci_core_instance.host.id
}

output "vault_id" {
  value = oci_kms_vault.v.id
}

output "backup_bucket" {
  value = oci_objectstorage_bucket.backups.name
}

output "compartment_id" {
  value = oci_identity_compartment.app.id
}

output "image_used" {
  value = data.oci_core_images.ol9.images[0].display_name
}
