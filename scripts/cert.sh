#!/usr/bin/env bash
set -eu
umask 077
dir=${COLLAB_TLS:-.data/tls}
ip=${1:-127.0.0.1}
mkdir -p "$dir"
test ! -e "$dir/key.pem"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 -subj '/CN=yakumo LAN' -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:$ip" -keyout "$dir/key.pem" -out "$dir/cert.pem"
openssl x509 -in "$dir/cert.pem" -noout -fingerprint -sha256
