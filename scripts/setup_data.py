#!/usr/bin/env python3
"""Load the synthetic demo data and the metric view into <catalog>.<schema>.

Runs data/01_demo_data.sql and data/02_metric_view.sql statement by statement through the SQL
Statement Execution API (via the Databricks CLI, so it uses your CLI profile). No extra packages.

    python3 scripts/setup_data.py --profile <cli-profile> --warehouse <warehouse-id> \
        --catalog <catalog> --schema financial_analyzer [--grant-to <app-service-principal-id>]

--grant-to gives the app's service principal USE CATALOG / USE SCHEMA / SELECT; the build of the
app needs it for type generation (`databricks apps get <app> -o json` -> service_principal_client_id).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
FILES = [ROOT / "data" / "01_demo_data.sql", ROOT / "data" / "02_metric_view.sql"]


def statements(sql: str) -> list[str]:
    """Split on ';' at line end, keeping $$ ... $$ blocks (metric view YAML) intact."""
    out, buf, in_dollar = [], [], False
    for line in sql.splitlines():
        if line.strip().startswith("--") and not in_dollar:
            continue
        if line.count("$$") % 2 == 1:
            in_dollar = not in_dollar
        buf.append(line)
        if not in_dollar and line.rstrip().endswith(";"):
            stmt = "\n".join(buf).strip().rstrip(";").strip()
            if stmt:
                out.append(stmt)
            buf = []
    rest = "\n".join(buf).strip()
    if rest:
        out.append(rest)
    return out


def run(a: argparse.Namespace, sql: str) -> None:
    body = {
        "warehouse_id": a.warehouse,
        "catalog": a.catalog,
        "statement": sql,
        "wait_timeout": "50s",
        "on_wait_timeout": "CONTINUE",
    }
    if a.schema:
        body["schema"] = a.schema
    cmd = ["databricks", "api", "post", "/api/2.0/sql/statements", "--json", json.dumps(body), "--profile", a.profile]
    done = subprocess.run(cmd, capture_output=True, text=True)
    if done.returncode != 0:
        sys.exit(f"FAILED: {sql.splitlines()[0][:90]}\n  {done.stderr.strip()}")
    result = json.loads(done.stdout)
    statement_id = result["statement_id"]
    while result["status"]["state"] in ("PENDING", "RUNNING"):
        get = ["databricks", "api", "get", f"/api/2.0/sql/statements/{statement_id}", "--profile", a.profile]
        result = json.loads(subprocess.run(get, check=True, capture_output=True, text=True).stdout)
    state = result["status"]["state"]
    if state != "SUCCEEDED":
        message = result["status"].get("error", {}).get("message", state)
        sys.exit(f"FAILED: {sql.splitlines()[0][:90]}\n  {message}")
    print(f"ok   {sql.splitlines()[0][:90]}")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--profile", required=True)
    p.add_argument("--warehouse", required=True)
    p.add_argument("--catalog", required=True)
    p.add_argument("--schema", default="financial_analyzer")
    p.add_argument("--grant-to", help="application id of the app service principal")
    a = p.parse_args()

    schema_fqn = f"`{a.catalog}`.`{a.schema}`"
    run(argparse.Namespace(**{**vars(a), "schema": None}), f"CREATE SCHEMA IF NOT EXISTS {schema_fqn}")
    for f in FILES:
        for stmt in statements(f.read_text()):
            run(a, stmt)
    if a.grant_to:
        run(a, f"GRANT USE CATALOG ON CATALOG `{a.catalog}` TO `{a.grant_to}`")
        run(a, f"GRANT USE SCHEMA, SELECT ON SCHEMA {schema_fqn} TO `{a.grant_to}`")
    print("done")


if __name__ == "__main__":
    main()
