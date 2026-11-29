#!/usr/bin/env bash
# Deploy the PS-ACCESS API server to AWS as a hosted DEMO: Amazon ECS Express Mode (Fargate, its
# own HTTPS address, exactly one task), the image in Amazon ECR, secrets in SSM Parameter Store.
#
#   server/scripts/deploy-aws.sh                   build origin/main and deploy it
#   REF=feature/x server/scripts/deploy-aws.sh     another branch, tag or commit
#
# Needs the AWS CLI v2 signed in, Docker running, and git. Safe to re-run: it creates what is
# missing, otherwise deploys the new image. Demo settings: deploy/aws-demo.env. The real server
# runs where PSMBFI decides, with NODE_ENV=production (docs/INTEGRATION.md).
set -euo pipefail

REGION="${AWS_REGION:-ap-southeast-1}"
SERVICE="${SERVICE:-psaccess-api}"
REF="${REF:-origin/main}"
ARCH="${ARCH:-ARM64}"   # ARM64 (Graviton, cheaper) or X86_64
CPU="${CPU:-256}"       # CPU units: 256 = 0.25 vCPU
MEMORY="${MEMORY:-512}" # MiB
export AWS_REGION="$REGION" AWS_PAGER=""

SERVER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$SERVER_DIR/.." && pwd)"
ENV_FILE="$SERVER_DIR/deploy/aws-demo.env"
SECRETS=(JWT_SECRET INTEGRATION_WEBHOOK_SECRET INTEGRATION_API_KEY)
say() { printf '\n== %s\n' "$*"; }

ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
REGISTRY="${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com"
say "AWS account ${ACCOUNT}, region ${REGION}, service ${SERVICE}"

# 1. Roles: one to start the task (pull the image, read the secrets, write logs), one for
#    Express Mode to manage the load balancer, scaling and networking.
EXEC_ROLE="${SERVICE}-task-execution"
INFRA_ROLE="ecsInfrastructureRoleForExpressServices"
EXEC_ROLE_ARN="arn:aws:iam::${ACCOUNT}:role/${EXEC_ROLE}"
INFRA_ROLE_ARN="arn:aws:iam::${ACCOUNT}:role/${INFRA_ROLE}"
role_exists() { aws iam get-role --role-name "$1" >/dev/null 2>&1; }
if ! role_exists "$EXEC_ROLE"; then
  say "Creating role ${EXEC_ROLE}"
  aws iam create-role --role-name "$EXEC_ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ecs-tasks.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$EXEC_ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy
fi
aws iam put-role-policy --role-name "$EXEC_ROLE" --policy-name "read-${SERVICE}-secrets" --policy-document \
  "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":\"ssm:GetParameters\",\"Resource\":\"arn:aws:ssm:${REGION}:${ACCOUNT}:parameter/${SERVICE}/*\"},{\"Effect\":\"Allow\",\"Action\":\"logs:CreateLogGroup\",\"Resource\":\"arn:aws:logs:${REGION}:${ACCOUNT}:log-group:*\"}]}"
if ! role_exists "$INFRA_ROLE"; then
  say "Creating role ${INFRA_ROLE}"
  aws iam create-role --role-name "$INFRA_ROLE" --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Sid":"AllowAccessInfrastructureForECSExpressServices","Effect":"Allow","Principal":{"Service":"ecs.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
  aws iam attach-role-policy --role-name "$INFRA_ROLE" --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSInfrastructureRoleforExpressGatewayServices
fi

# 2. Secrets: random values made once, stored encrypted, never printed.
for name in "${SECRETS[@]}"; do
  if ! aws ssm get-parameter --name "/${SERVICE}/${name}" >/dev/null 2>&1; then
    say "Creating secret /${SERVICE}/${name}"
    aws ssm put-parameter --name "/${SERVICE}/${name}" --type SecureString --value "$(openssl rand -base64 32)" >/dev/null
  fi
done

# 3. Image: built from a clean copy of the chosen commit, pushed to ECR.
if ! aws ecr describe-repositories --repository-names "$SERVICE" >/dev/null 2>&1; then
  say "Creating image repository ${SERVICE} (ECR)"
  aws ecr create-repository --repository-name "$SERVICE" --image-scanning-configuration scanOnPush=true >/dev/null
  aws ecr put-lifecycle-policy --repository-name "$SERVICE" --lifecycle-policy-text \
    '{"rules":[{"rulePriority":1,"description":"Keep the last 10 images","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":10},"action":{"type":"expire"}}]}' >/dev/null
fi
git -C "$REPO_ROOT" fetch --quiet origin 2>/dev/null || true
SHA="$(git -C "$REPO_ROOT" rev-parse --short=12 "${REF}^{commit}")"
TAG="${SHA}-$(echo "$ARCH" | tr 'A-Z_' 'a-z-')"
IMAGE="${REGISTRY}/${SERVICE}:${TAG}"
if aws ecr describe-images --repository-name "$SERVICE" --image-ids imageTag="$TAG" >/dev/null 2>&1; then
  say "Image ${TAG} is already in ECR"
else
  say "Building ${REF} (${SHA}) for ${ARCH}"
  CTX="$(mktemp -d)"
  trap 'rm -rf "$CTX"' EXIT
  git -C "$REPO_ROOT" archive "$SHA" server | tar -x -C "$CTX"
  aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
  docker buildx build --platform "linux/$([ "$ARCH" = ARM64 ] && echo arm64 || echo amd64)" \
    --provenance=false --tag "$IMAGE" --push "$CTX/server"
fi

# 4. The service.
container_json() { # image, public URL (may be empty)
  python3 -I - "$1" "$2" "$ENV_FILE" "arn:aws:ssm:${REGION}:${ACCOUNT}:parameter/${SERVICE}" "${SECRETS[@]}" <<'PY'
import json, sys
image, public_url, env_file, ssm_prefix, *secrets = sys.argv[1:]
env = {}
for line in open(env_file):
    line = line.strip()
    if line and not line.startswith("#"):
        key, value = line.split("=", 1)
        env[key] = value
if public_url:
    env["PUBLIC_URL"] = public_url
print(json.dumps({
    "image": image,
    "containerPort": int(env.get("PORT", "4000")),
    "environment": [{"name": k, "value": v} for k, v in env.items()],
    "secrets": [{"name": s, "valueFrom": f"{ssm_prefix}/{s}"} for s in secrets],
}))
PY
}
existing_arn() {
  aws ecs describe-services --cluster default --services "$SERVICE" \
    --query "services[?status=='ACTIVE'].serviceArn | [0]" --output text 2>/dev/null | grep -v '^None$' || true
}
endpoint_of() {
  aws ecs describe-express-gateway-service --service-arn "$1" \
    --query 'service.activeConfigurations[0].ingressPaths[0].endpoint' --output text 2>/dev/null | grep -v '^None$' || true
}
wait_live() { # until the deployment is done and the address answers
  say "Waiting for the service to go live (the first time takes several minutes)"
  local cluster
  cluster="$(cut -d/ -f2 <<<"$ARN")"
  for _ in 1 2 3; do aws ecs wait services-stable --cluster "$cluster" --services "$ARN" && break; done
  URL="$(endpoint_of "$ARN")"
  [ -n "$URL" ] || { echo "The service has no address yet; see the ECS console." >&2; exit 1; }
  PUBLIC="https://${URL#https://}"
  PUBLIC="${PUBLIC%/}"
  for _ in $(seq 1 60); do
    curl -fsS -m 10 "${PUBLIC}/health/ready" >/dev/null 2>&1 && return 0
    sleep 10
  done
  echo "${PUBLIC} is not answering yet; see the ECS console." >&2
  exit 1
}

ARN="$(existing_arn)"
if [ -z "$ARN" ]; then
  say "Creating ECS Express Mode service ${SERVICE} (load balancer and HTTPS address)"
  ERR="$(mktemp)"
  for attempt in 1 2 3 4 5 6; do
    if OUT="$(aws ecs create-express-gateway-service \
      --service-name "$SERVICE" \
      --execution-role-arn "$EXEC_ROLE_ARN" \
      --infrastructure-role-arn "$INFRA_ROLE_ARN" \
      --primary-container "$(container_json "$IMAGE" "")" \
      --cpu "$CPU" --memory "$MEMORY" --cpu-architecture "$ARCH" \
      --health-check-path /health/live \
      --scaling-target '{"minTaskCount":1,"maxTaskCount":1}' \
      --tags "key=app,value=${SERVICE}" \
      --query service.serviceArn --output text 2>"$ERR")"; then
      ARN="$OUT"
      break
    fi
    if [ "$attempt" -lt 6 ] && grep -qi -E 'assume|role' "$ERR"; then
      echo "  New roles take a moment to become usable; retrying in 20s"
      sleep 20
    else
      cat "$ERR" >&2
      exit 1
    fi
  done
  rm -f "$ERR"
  wait_live
  # Now the address is known: document links and the API docs should use it.
  say "Setting PUBLIC_URL=${PUBLIC}"
  aws ecs update-express-gateway-service --service-arn "$ARN" --execution-role-arn "$EXEC_ROLE_ARN" \
    --primary-container "$(container_json "$IMAGE" "$PUBLIC")" >/dev/null
else
  URL="$(endpoint_of "$ARN")"
  PUBLIC="${URL:+https://${URL#https://}}"
  say "Deploying ${TAG} to ${SERVICE}"
  aws ecs update-express-gateway-service --service-arn "$ARN" --execution-role-arn "$EXEC_ROLE_ARN" \
    --primary-container "$(container_json "$IMAGE" "${PUBLIC%/}")" >/dev/null
fi
wait_live
say "Live: ${PUBLIC}   health: ${PUBLIC}/health/ready   docs: ${PUBLIC}/docs"
