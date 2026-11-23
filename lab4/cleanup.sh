#!/bin/bash
# Usage: ./cleanup.sh BUCKET TABLE FUNCTION QUEUE_NAME POLICY_NAME ROLE_NAME
set -u
B=$1; T=$2; F=$3; Q=$4; P=$5; R=$6
ACC=$(aws sts get-caller-identity --query Account --output text)
aws s3 rb s3://$B --force
aws dynamodb delete-table --table-name $T
aws sqs delete-queue --queue-url $(aws sqs get-queue-url --queue-name $Q --query QueueUrl --output text)
aws lambda delete-function --function-name $F
aws logs delete-log-group --log-group-name /aws/lambda/$F
aws cloudwatch delete-alarms --alarm-names lab4-lambda-errors lab4-dlq-not-empty
aws iam detach-role-policy --role-name $R --policy-arn arn:aws:iam::$ACC:policy/$P
aws iam delete-policy --policy-arn arn:aws:iam::$ACC:policy/$P
for p in $(aws iam list-attached-role-policies --role-name $R --query 'AttachedPolicies[].PolicyArn' --output text); do
  aws iam detach-role-policy --role-name $R --policy-arn $p
  aws iam delete-policy --policy-arn $p 2>/dev/null
done
aws iam delete-role --role-name $R
echo "Done"
