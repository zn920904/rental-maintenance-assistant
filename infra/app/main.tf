# What costs money by the hour: network, database, servers and the way in. It is built when somebody
# wants to see the app, and deleted afterwards. The accounts and photos are in infra/base.

terraform {
  required_version = "~> 1.15"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.25"
    }
  }

  # The name of the bucket holds the account number, so infra/cloud.sh passes it in.
  backend "s3" {
    key          = "app.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      project = var.name
      part    = "app"
    }
  }
}
