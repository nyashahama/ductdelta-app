#!/usr/bin/env bash
# Installs PostgreSQL 18 without a default cluster and builds the certified
# pgvector release. Migration 86 trusts only certified kernels, and the package
# repository moves to new releases without notice, so CI builds a pinned tag.
set -euo pipefail

readonly pgvector_tag=v0.8.7
readonly pgvector_commit=f37c13f68b57d2c3472b2214fbcff699d6d34876

sudo mkdir -p /etc/postgresql-common/createcluster.d
echo 'create_main_cluster = false' | sudo tee /etc/postgresql-common/createcluster.d/no-main.conf >/dev/null
sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
sudo apt-get install -y --no-install-recommends postgresql-18 postgresql-server-dev-18 build-essential "$@"

src=$(mktemp -d)
trap 'rm -rf "$src"' EXIT
git clone --quiet --depth 1 --branch "$pgvector_tag" https://github.com/pgvector/pgvector.git "$src"
if [[ $(git -C "$src" rev-parse HEAD) != "$pgvector_commit" ]]; then
  echo "pgvector $pgvector_tag does not resolve to $pgvector_commit" >&2
  exit 1
fi
make -C "$src" PG_CONFIG=/usr/lib/postgresql/18/bin/pg_config OPTFLAGS="" >/dev/null
sudo make -C "$src" PG_CONFIG=/usr/lib/postgresql/18/bin/pg_config install >/dev/null
grep -q "default_version = '${pgvector_tag#v}'" /usr/share/postgresql/18/extension/vector.control
echo "Installed pgvector ${pgvector_tag#v} for PostgreSQL 18"
