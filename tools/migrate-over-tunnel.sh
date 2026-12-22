#!/usr/bin/env bash
# Migrates a Worker's database from Workers Builds. The Postgres is private
# (Dokploy, docs/deploy.md): the build reaches it through the
# Cloudflare tunnel at db.sello.tax, which Access opens only to its service
# token. Runs `bun run db:migrate` in the current directory with the tunnel
# open, and closes it:
#
#   bash ../../tools/migrate-over-tunnel.sh && bunx wrangler deploy
#
# Takes, from the build's encrypted variables:
#   MIGRATION_DATABASE_URL       postgres://<base>_deploy:…@127.0.0.1:55432/<base>?sslmode=no-verify
#                                (no-verify: the name is the tunnel's end here;
#                                Access and the tunnel are what vouch for it)
#   TUNNEL_SERVICE_TOKEN_ID      the Access service token, which cloudflared
#   TUNNEL_SERVICE_TOKEN_SECRET  reads by these names. It expires.
set -euo pipefail

HOST=db.sello.tax
PORT=55432
VERSION=2026.12.2
SHA256=758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2

: "${MIGRATION_DATABASE_URL:?is not set}"
: "${TUNNEL_SERVICE_TOKEN_ID:?is not set}"
: "${TUNNEL_SERVICE_TOKEN_SECRET:?is not set}"
export TUNNEL_SERVICE_TOKEN_ID TUNNEL_SERVICE_TOKEN_SECRET

work=$(mktemp -d)
tunnel=
finish() {
	if [ -n "$tunnel" ]; then kill "$tunnel" 2>/dev/null || true; fi
	rm -rf "$work"
}
trap finish EXIT

cloudflared=$(command -v cloudflared || true)
if [ -z "$cloudflared" ]; then
	cloudflared=$work/cloudflared
	curl -fsSL --retry 3 -o "$cloudflared" \
		"https://github.com/cloudflare/cloudflared/releases/download/$VERSION/cloudflared-linux-amd64"
	echo "$SHA256  $cloudflared" | sha256sum -c --quiet
	chmod +x "$cloudflared"
fi

"$cloudflared" access tcp --hostname "$HOST" --url "127.0.0.1:$PORT" >"$work/log" 2>&1 &
tunnel=$!

for _ in $(seq 50); do
	if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then break; fi
	if ! kill -0 "$tunnel" 2>/dev/null; then break; fi
	sleep 0.2
done

if ! DATABASE_URL="$MIGRATION_DATABASE_URL" bun run db:migrate; then
	echo "migrate-over-tunnel: the migration failed. The tunnel said:" >&2
	cat "$work/log" >&2
	echo "«bad handshake» is Access: the service token expired or was revoked (docs/deploy.md)." >&2
	exit 1
fi
