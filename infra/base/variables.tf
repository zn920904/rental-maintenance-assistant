variable "name" {
  description = "Start of the names of all resources"
  type        = string
  default     = "rental-maintenance"
}

variable "region" {
  type    = string
  default = "us-east-2"
}

variable "app_urls" {
  description = "Addresses where users open the app. Only they may send people to the sign-in or upload photos."
  type        = set(string)
  default     = ["http://localhost:3001"]

  validation {
    condition     = alltrue([for url in var.app_urls : can(regex("^(https://[a-z0-9.-]+|http://localhost:[0-9]+)$", url))])
    error_message = "Each address starts with https:// and has no path. Only localhost may use http://."
  }
}
