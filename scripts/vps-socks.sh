#!/usr/bin/env bash
# Keep a SOCKS5 tunnel through the VPS open on 127.0.0.1:1080 so Frontier
# fetches can egress from a second IP (FRONTIER_PROXIES=direct,socks5h://127.0.0.1:1080).
while true; do
  ssh -N -D 127.0.0.1:${SOCKS_PORT:-1080} -o ServerAliveInterval=30 -o ExitOnForwardFailure=yes ${VPS_HOST:-vps}
  sleep 5
done
