variable "name" {
  description = "Start of the names of all resources"
  type        = string
  default     = "rental-maintenance"
}

variable "region" {
  type    = string
  default = "us-east-2"
}

variable "image" {
  description = "The container image, with its tag"
  type        = string

  validation {
    condition     = can(regex(":[a-z0-9]+$", var.image)) && !endswith(var.image, ":latest")
    error_message = "The image needs a tag of its own. With \"latest\" nobody knows what is running."
  }
}

variable "base" {
  description = "Outputs of infra/base"
  type = object({
    photo_bucket = string
    issuers      = map(string)
    client_ids   = map(string)
  })
}

# Ephemeral values are in no plan and in no state. Terraform cannot see that they changed either:
# after a change, raise secrets_version.
variable "secrets" {
  type = object({
    database_password = string
    auth_secret       = string
    anthropic_api_key = string
    tenants_client    = string
    staff_client      = string
  })
  sensitive = true
  ephemeral = true
}

variable "secrets_version" {
  type    = number
  default = 1
}
