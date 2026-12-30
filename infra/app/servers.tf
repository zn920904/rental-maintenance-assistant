resource "aws_ecs_cluster" "main" {
  name = var.name
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/${var.name}/app"
  retention_in_days = 7
}

locals {
  web_role    = aws_iam_role.web.arn
  worker_role = aws_iam_role.worker.arn

  # Nothing secret: whoever may look at the servers can read this.
  settings = {
    APP_ENV           = "staging"
    APP_URL           = "https://${aws_cloudfront_distribution.main.domain_name}"
    AWS_REGION        = var.region
    TENANTS_ISSUER    = var.base.issuers["tenants"]
    TENANTS_CLIENT_ID = var.base.client_ids["tenants"]
    STAFF_ISSUER      = var.base.issuers["staff"]
    STAFF_CLIENT_ID   = var.base.client_ids["staff"]
    STAFF_ROLE_CLAIM  = "cognito:groups"
    AI_PROVIDER       = "anthropic"
    PHOTO_STORE       = "s3"
    PHOTO_BUCKET      = var.base.photo_bucket
    MAIL_URL          = "smtp://127.0.0.1:1025"
  }

  app_container = {
    image       = var.image
    essential   = true
    environment = [for name, value in local.settings : { name = name, value = value }]
    secrets     = [for name in local.secret_names : { name = name, valueFrom = aws_ssm_parameter.secret[name].arn }]
    stopTimeout = 30
  }

  logs = {
    for name in ["web", "worker", "mail"] : name => {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app.name
        awslogs-region        = var.region
        awslogs-stream-prefix = name
      }
    }
  }
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${var.name}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 1024
  execution_role_arn       = aws_iam_role.start.arn
  task_role_arn            = local.web_role

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([
    merge(local.app_container, {
      name             = "app"
      portMappings     = [{ containerPort = 3001, protocol = "tcp" }]
      logConfiguration = local.logs["web"]
    }),
  ])
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${var.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 1024
  execution_role_arn       = aws_iam_role.start.arn
  task_role_arn            = local.worker_role

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([
    merge(local.app_container, {
      name             = "app"
      command          = ["node", "jobs/worker.cjs"]
      logConfiguration = local.logs["worker"]
    }),
    # Catches the mail. The companies are invented, and nobody gets mail from this environment.
    {
      name             = "mail"
      image            = "ghcr.io/axllent/mailpit:latest"
      essential        = true
      logConfiguration = local.logs["mail"]
      # Only for the worker beside it, not for the network
      environment = [
        { name = "MP_SMTP_BIND_ADDR", value = "127.0.0.1:1025" },
        { name = "MP_UI_BIND_ADDR", value = "127.0.0.1:8025" },
      ]
    },
  ])
}

# Both start with no servers. infra/cloud.sh starts them after the database has its tables, and
# Terraform leaves the number alone from then on.
resource "aws_ecs_service" "web" {
  name                              = "web"
  cluster                           = aws_ecs_cluster.main.id
  task_definition                   = aws_ecs_task_definition.web.arn
  launch_type                       = "FARGATE"
  desired_count                     = 0
  health_check_grace_period_seconds = 60

  network_configuration {
    subnets          = [for subnet in aws_subnet.public : subnet.id]
    security_groups  = [aws_security_group.servers.id]
    assign_public_ip = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.web.arn
    container_name   = "app"
    container_port   = 3001
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  lifecycle {
    ignore_changes = [desired_count]
  }

  depends_on = [aws_lb_listener.web]
}

resource "aws_ecs_service" "worker" {
  name            = "worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  launch_type     = "FARGATE"
  desired_count   = 0

  network_configuration {
    subnets          = [for subnet in aws_subnet.public : subnet.id]
    security_groups  = [aws_security_group.servers.id]
    assign_public_ip = true
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  lifecycle {
    ignore_changes = [desired_count]
  }
}
