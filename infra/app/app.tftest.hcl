# Runs without an AWS account: every answer of AWS is made up. The provider checks the form of some
# values, so those have an example.
mock_provider "aws" {
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/example" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-2:123456789012:loadbalancer/app/example/1234567890abcdef" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-2:123456789012:targetgroup/example/1234567890abcdef" }
  }
  mock_resource "aws_ssm_parameter" {
    defaults = { arn = "arn:aws:ssm:us-east-2:123456789012:parameter/example" }
  }
  mock_resource "aws_ecs_cluster" {
    defaults = { id = "arn:aws:ecs:us-east-2:123456789012:cluster/example" }
  }
  mock_resource "aws_ecs_task_definition" {
    defaults = { arn = "arn:aws:ecs:us-east-2:123456789012:task-definition/example:1" }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = { domain_name = "example.cloudfront.net" }
  }
}

variables {
  image = "example/app:abc123"
  base = {
    photo_bucket = "photos"
    issuers      = { tenants = "https://id.example/tenants", staff = "https://id.example/staff" }
    client_ids   = { tenants = "tenants", staff = "staff" }
  }
  secrets = {
    database_password = "secret-of-the-test"
    auth_secret       = "secret-of-the-test"
    anthropic_api_key = "secret-of-the-test"
    tenants_client    = "secret-of-the-test"
    staff_client      = "secret-of-the-test"
  }
}

run "nothing_is_open" {
  assert {
    condition     = aws_lb.main.internal && !aws_db_instance.main.publicly_accessible
    error_message = "The load balancer or the database could be reached from the internet."
  }

  assert {
    condition     = aws_db_instance.main.storage_encrypted
    error_message = "The database is not encrypted."
  }

  assert {
    condition = alltrue([
      for rule in [
        aws_vpc_security_group_ingress_rule.from_cloudfront,
        aws_vpc_security_group_ingress_rule.from_load_balancer,
        aws_vpc_security_group_ingress_rule.from_servers,
      ] : rule.cidr_ipv4 == null && rule.cidr_ipv6 == null
    ])
    error_message = "A way in is open for addresses instead of for the part before it."
  }
}

run "errors" {
  assert {
    condition     = alltrue([for error in aws_cloudfront_distribution.main.custom_error_response : error.error_caching_min_ttl == 0])
    error_message = "One person could get the error page of another one."
  }
}

run "secrets" {
  assert {
    condition = alltrue([
      for task in [aws_ecs_task_definition.web, aws_ecs_task_definition.worker] :
      !strcontains(task.container_definitions, "secret-of-the-test")
    ])
    error_message = "A secret is in the description of a server, where many can read it."
  }
}

run "image_without_version" {
  command = plan

  variables {
    image = "example/app:latest"
  }

  expect_failures = [var.image]
}
