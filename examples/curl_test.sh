#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:11480}"

echo "=== 1. Health Check ==="
curl -s "$BASE_URL/health" | python3 -m json.tool

echo ""
echo "=== 2. List Connected Models ==="
curl -s "$BASE_URL/v1/models" | python3 -m json.tool

echo ""
echo "=== 3. Chat Completion (Streaming) ==="
curl -N -s "$BASE_URL/v1/chat/completions" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "chatgpt",
    "stream": true,
    "messages": [
      {"role": "user", "content": "Explain WebSockets in two sentences."}
    ]
  }'
echo ""

