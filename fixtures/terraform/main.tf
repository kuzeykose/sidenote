# Mirrors A-right-margin.png: three sibling extents, no nested brackets.
# Inner ownership rule is Terraform, not an explainable block.

variable "environments" {
  description = "Deployment environments that share this bucket."
  type        = list(string)
  default     = ["dev", "staging", "prod"]
}

resource "aws_s3_bucket" "deploys" {
  bucket = "acme-deploys"

  tags = {
    Name = "deploys"
  }
}

resource "aws_s3_bucket_ownership_controls" "deploys" {
  bucket = aws_s3_bucket.deploys.id

  rule {
    object_ownership = "BucketOwnerPreferred"
  }
}
