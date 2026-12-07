#!/usr/bin/env bash
# Stamp a new version on every JS/CSS URL so browsers drop the cached copy after a deploy.
# Run before committing a change:  ./scripts/bump-version.sh
set -euo pipefail
cd "$(dirname "$0")/.."
V=$(date +%Y%m%d%H%M)
sed -i -E "s#(from \"\./[a-z]+\.js)(\?v=[0-9]+)?\"#\1?v=$V\"#g" js/*.js
sed -i -E "s#src=\"js/app\.js(\?v=[0-9]+)?\"#src=\"js/app.js?v=$V\"#; s#href=\"css/style\.css(\?v=[0-9]+)?\"#href=\"css/style.css?v=$V\"#" index.html
echo "version $V"
