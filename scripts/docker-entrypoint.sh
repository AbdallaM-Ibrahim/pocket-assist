#!/bin/sh
set -eu

echo "Running database migrations..."
node ./migrate.mjs

echo "Starting Pocket Assist..."
exec node ./server.js
