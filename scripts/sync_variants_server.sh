#!/usr/bin/env bash
# Copy the rule-variant core and rulesets the `game` edge function uses into
# supabase/functions/_shared/variants/ (Supabase deploys a function with supabase/functions only).
# tests/variants-online.mjs fails while the copies differ.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in core/rules.js core/view.js core/positions.js classic/ruleset.js four/ruleset.js duck/ruleset.js fog/ruleset.js koth/ruleset.js atomic/ruleset.js crazyhouse/ruleset.js handbrain/ruleset.js bughouse/ruleset.js spell/ruleset.js hex/ruleset.js drawback/ruleset.js drawback/catalog.js; do
  mkdir -p "supabase/functions/_shared/variants/$(dirname "$f")"
  cp "static/js/variants/$f" "supabase/functions/_shared/variants/$f"
done
