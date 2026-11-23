#!/bin/bash
# Usage: ./make_concurrent.sh BUCKET
# Uploads 5 "older" files at once; each has 2 records -> 10 rejected updates expected.
B=$1
for i in 1 2 3 4 5; do
  sed "s/OLD/OLD-$i/" testdata/older.json > /tmp/older_$i.json
  aws s3 cp /tmp/older_$i.json s3://$B/incoming/older_$i.json &
done
wait
