resource "aws_db_subnet_group" "main" {
  name_prefix = "${var.name}-"
  subnet_ids  = [for subnet in aws_subnet.private : subnet.id]
}

resource "aws_db_instance" "main" {
  identifier_prefix      = "${var.name}-"
  engine                 = "postgres"
  engine_version         = "18"
  instance_class         = "db.t4g.micro"
  allocated_storage      = 20
  storage_type           = "gp3"
  storage_encrypted      = true
  db_name                = "rental"
  username               = "rental"
  password_wo            = var.secrets.database_password
  password_wo_version    = var.secrets_version
  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.database.id]
  publicly_accessible    = false
  multi_az               = false
  apply_immediately      = true

  # The data is invented and goes away with the servers. A real one needs backups, a second zone and
  # deletion_protection.
  backup_retention_period = 0
  skip_final_snapshot     = true
}
