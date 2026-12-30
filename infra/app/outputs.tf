output "url" {
  value = "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "cluster" {
  value = aws_ecs_cluster.main.name
}

# For the jobs that run once: migrations and invented data
output "job" {
  value = {
    task_definition = aws_ecs_task_definition.worker.arn
    subnets         = join(",", [for subnet in aws_subnet.public : subnet.id])
    security_group  = aws_security_group.servers.id
    log_group       = aws_cloudwatch_log_group.app.name
  }
}
