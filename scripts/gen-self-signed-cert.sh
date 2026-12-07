#!/usr/bin/env sh
set -eu

OUT_DIR="${1:-./certs}"
HOST_IP="${2:-127.0.0.1}"

mkdir -p "$OUT_DIR"

SAN="DNS:localhost,IP:127.0.0.1"
if [ "$HOST_IP" != "127.0.0.1" ] && [ "$HOST_IP" != "localhost" ]; then
  case "$HOST_IP" in
    *[!0-9.:]*) SAN="${SAN},DNS:${HOST_IP}" ;;
    *) SAN="${SAN},IP:${HOST_IP}" ;;
  esac
fi

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "${OUT_DIR}/privkey.pem" \
  -out "${OUT_DIR}/fullchain.pem" \
  -days 3650 \
  -subj "/CN=${HOST_IP}" \
  -addext "subjectAltName=${SAN}"

chmod 644 "${OUT_DIR}/fullchain.pem"
chmod 600 "${OUT_DIR}/privkey.pem"

echo "Generated self-signed TLS certificate in ${OUT_DIR}/ (SAN: ${SAN})"
