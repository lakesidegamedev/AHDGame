"""Runs queries and regressions on the pulled tables, so conclusions rest on
estimates with standard errors and not on a model skimming rows.

  estimate.py store <csv.gz> <parquet>     convert one pulled file
  estimate.py run <data folder>            read a JSON request on stdin, print JSON

Nothing here can write data or reach the network.
"""

import json
import math
import os
import sys
import time
import warnings

import duckdb

MOST_ROWS_SHOWN = 60
FUNCTIONS = {"log", "exp", "sqrt", "abs", "i", "ref", "C"}


def store(source, target):
    """An empty column would be saved as text and turn the same column into text in every
    other file, so it is saved as an empty number instead."""
    con = duckdb.connect()
    if source.endswith(".parquet"):
        reader = "read_parquet(?)"
    elif source.endswith(".jsonl.gz"):
        reader = "read_json(?, format='newline_delimited', sample_size=-1, map_inference_threshold=-1, field_appearance_threshold=0, maximum_object_size=50000000)"
    else:
        reader = "read_csv(?, header=true, sample_size=-1)"
    con.execute(f"CREATE TABLE pulled AS SELECT * FROM {reader}", [source])
    columns = [row[0] for row in con.execute("DESCRIBE pulled").fetchall()]
    filled = con.execute("SELECT " + ", ".join(f'count("{c}")' for c in columns) + " FROM pulled").fetchone()
    empty = [f'NULL::INTEGER AS "{c}"' for c, n in zip(columns, filled) if n == 0]
    replace = f" REPLACE ({', '.join(empty)})" if empty else ""
    con.execute(f"COPY (SELECT *{replace} FROM pulled) TO '{target}' (FORMAT parquet, COMPRESSION zstd)")


def connect(folder):
    con = duckdb.connect()
    con.execute("SET memory_limit='6GB'; SET threads=4")
    names = []
    for name in sorted(os.listdir(folder)):
        path = os.path.join(folder, name)
        if os.path.isdir(path) and any(f.endswith(".parquet") for f in os.listdir(path)):
            con.execute(
                f"CREATE VIEW {name} AS SELECT * FROM "
                f"read_parquet('{path}/*.parquet', union_by_name=true)"
            )
            names.append(name)
    con.execute(f"SET allowed_directories=['{folder}']")
    con.execute("SET enable_external_access=false; SET lock_configuration=true")
    return con, names


def select(con, sql):
    statements = con.extract_statements(sql)
    if len(statements) != 1 or statements[0].type != duckdb.StatementType.SELECT:
        raise ValueError("Send exactly one SELECT")
    return con.execute(sql)


def check_formula(formula, columns):
    """The formula is evaluated as code, so only column names, numbers and a few functions pass."""
    word = ""
    allowed = set(columns) | FUNCTIONS
    for char in formula + " ":
        if char.isalnum() or char == "_":
            word += char
            continue
        if word and not word[0].isdigit() and word not in allowed:
            raise ValueError(f"{word} is not a column of your query or an allowed function")
        if word and word[0].isdigit() and not word.isdigit():
            raise ValueError(f"{word} is not a number")
        word = ""
        if char not in " +-*:^|~(),=/.":
            raise ValueError(f"{char} is not allowed in a formula")
    if formula.count("~") < 1:
        raise ValueError("A formula looks like: outcome ~ cause + control | fixed effect")


def plain(value):
    if value is None:
        return None
    if hasattr(value, "item"):
        value = value.item()
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, (int, float, str, bool)):
        return value
    return str(value)


def terms(fit):
    table = fit.tidy()
    rows = {}
    for name, row in table.iterrows():
        rows[str(name)] = {
            "estimate": plain(row["Estimate"]),
            "stdError": plain(row["Std. Error"]),
            "p": plain(row["Pr(>|t|)"]),
            "low": plain(row["2.5%"]),
            "high": plain(row["97.5%"]),
        }
    return rows


def fit_model(data, request):
    import pyfixest as pf

    cluster = request.get("cluster")
    vcov = {"CRV1": cluster} if cluster else "hetero"
    family = request.get("family", "ols")
    formula = request["formula"]
    if family == "poisson":
        return pf.fepois(formula, data=data, vcov=vcov)
    if family == "logit":
        return pf.feglm(formula, data=data, vcov=vcov, family="logit")
    return pf.feols(formula, data=data, vcov=vcov)


def same_story(whole, part):
    """Same sign, and the part's range still reaches the whole-sample estimate."""
    if part is None or None in (whole["estimate"], part["estimate"], part["low"], part["high"]):
        return None
    if whole["estimate"] * part["estimate"] <= 0:
        return False
    return part["low"] <= whole["high"] and part["high"] >= whole["low"]


def model(con, request):
    data = select(con, request["sql"]).df()
    check_formula(request["formula"], data.columns)
    cluster = request.get("cluster")
    if cluster and cluster not in data.columns:
        raise ValueError(f"{cluster} is not a column of your query")
    asked = len(data)
    if asked == 0:
        raise ValueError("The query returned no rows")
    if data.memory_usage(deep=False).sum() > 4e9:
        raise ValueError("That is too much data for one model. Select fewer columns or rows")
    infinite = data.select_dtypes("number").columns
    data[infinite] = data[infinite].replace([math.inf, -math.inf], float("nan"))

    fit = fit_model(data, request)
    found = terms(fit)
    used = int(fit._N)
    notes = []
    if used < 0.9 * asked:
        notes.append(f"{asked - used} of {asked} rows were dropped for missing or impossible values")
    if cluster:
        groups = int(data[cluster].nunique())
        if groups < 30:
            notes.append(f"Only {groups} clusters, so the standard errors are too small")
    else:
        repeated = [c for c in ("firm", "country", "good", "race", "npp") if c in data.columns]
        if repeated and "turn" in data.columns:
            notes.append(
                f"No cluster named. Rows repeat by {repeated[0]}, so the standard errors are likely far too small"
            )

    # A real relation should show up both early and late, and not hang on a few extreme rows.
    checks = {}
    if "turn" in data.columns and data["turn"].nunique() >= 10:
        cut = data["turn"].quantile(0.6)
        for label, part in (
            ("earlier", data[data["turn"] <= cut]),
            ("later", data[data["turn"] > cut]),
        ):
            try:
                checks[label] = terms(fit_model(part, request))
            except Exception as error:  # noqa: BLE001 a part can be too thin for the model
                notes.append(f"The {label} part could not be estimated: {error}")
    outcome = request["formula"].split("~")[0].strip()
    bare = outcome.split("(")[-1].split(")")[0].strip()
    if request.get("family", "ols") == "ols" and bare in infinite:
        low, high = data[bare].quantile(0.01), data[bare].quantile(0.99)
        try:
            kept = data[(data[bare] >= low) & (data[bare] <= high)]
            checks["without extremes"] = terms(fit_model(kept, request))
        except Exception as error:  # noqa: BLE001
            notes.append(f"The check without extremes could not be estimated: {error}")
    dropped = [str(name) for name in getattr(fit, "_collin_vars", None) or []]
    if dropped:
        notes.append(
            f"Left out, because they never vary or repeat another column: {', '.join(dropped)}"
        )
    rows = []
    for name, row in list(found.items())[:40]:
        holds = {label: same_story(row, part.get(name)) for label, part in checks.items()}
        rows.append({"term": name, **row, "holds": holds})
    if len(found) > 40:
        notes.append(f"{len(found) - 40} more terms are not shown")
    return {
        "rows": used,
        "r2": plain(getattr(fit, "_r2", None)),
        "r2Within": plain(getattr(fit, "_r2_within", None)),
        "errors": f"clustered by {cluster}" if cluster else "robust",
        "terms": rows,
        "notes": notes,
    }


def query(con, request):
    cursor = select(con, request["sql"])
    names = [column[0] for column in cursor.description]
    rows = cursor.fetchmany(MOST_ROWS_SHOWN + 1)
    return {
        "columns": names,
        "rows": [[plain(value) for value in row] for row in rows[:MOST_ROWS_SHOWN]],
        "cut": len(rows) > MOST_ROWS_SHOWN,
    }


def every_row(con, request):
    """Rows for another part of the lab, never for an answer to a person."""
    cursor = select(con, request["sql"])
    names = [column[0] for column in cursor.description]
    rows = cursor.fetchmany(200_001)
    if len(rows) > 200_000:
        raise ValueError("That is over 200,000 rows. Select fewer turns or countries")
    return {"columns": names, "rows": [[plain(value) for value in row] for row in rows]}


def run_checks(con, request):
    """Each check selects the rows that break a rule, so no rows is a pass."""
    results = {}
    for check in request["checks"]:
        try:
            cursor = select(con, check["sql"])
            names = [column[0] for column in cursor.description]
            rows = cursor.fetchall()
            results[check["id"]] = {
                "found": len(rows),
                "examples": [dict(zip(names, (plain(v) for v in row))) for row in rows[:5]],
            }
        except Exception as error:  # noqa: BLE001 one bad check must not hide the others
            results[check["id"]] = {"error": f"{type(error).__name__}: {error}"[:300]}
    return {"results": results}


def stuck_figures(con, names, request):
    """Figures that hold one single value over many rows, which often means nothing writes them."""
    stuck = []
    for name in names:
        rows = con.execute(f"SELECT count(*) FROM {name}").fetchone()[0]
        if rows < request.get("least", 200):
            continue
        columns = [
            row[0]
            for row in con.execute(f"DESCRIBE {name}").fetchall()
            if row[1] in ("BIGINT", "DOUBLE", "INTEGER", "HUGEINT", "BOOLEAN")
        ]
        for start in range(0, len(columns), 60):
            part = columns[start : start + 60]
            found = con.execute(
                "SELECT "
                + ", ".join(f'count("{c}"), min("{c}"), max("{c}")' for c in part)
                + f" FROM {name}"
            ).fetchone()
            for i, column in enumerate(part):
                filled, low, high = found[3 * i : 3 * i + 3]
                if filled >= 0.5 * rows and low == high:
                    stuck.append({"table": name, "field": column, "value": plain(low), "rows": filled})
    return {"stuck": stuck}


def short(value):
    value = plain(value)
    return None if value is None else str(value)[:24]


def describe(con, names, wanted):
    tables = {}
    if wanted is None:
        # Every column of every table is too much to read at once.
        return {
            name: {
                "rows": con.execute(f"SELECT count(*) FROM {name}").fetchone()[0],
                "columns": len(con.execute(f"DESCRIBE {name}").fetchall()),
            }
            for name in names
        }
    for name in wanted:
        if name not in names:
            raise ValueError(f"No table {name}")
        rows = con.execute(f"SUMMARIZE {name}").df()
        tables[name] = {
            "rows": int(con.execute(f"SELECT count(*) FROM {name}").fetchone()[0]),
            "columns": {
                row["column_name"]: {
                    "type": row["column_type"],
                    "min": short(row["min"]),
                    "max": short(row["max"]),
                    "missingPercent": plain(row["null_percentage"]),
                }
                for _, row in rows.iterrows()
            },
        }
    return tables


def main():
    if sys.argv[1] == "store":
        store(sys.argv[2], sys.argv[3])
        return
    request = json.load(sys.stdin)
    warnings.filterwarnings("ignore")
    started = time.time()
    try:
        con, names = connect(sys.argv[2])
        kind = request["kind"]
        if kind == "describe":
            answer = {"tables": describe(con, names, request.get("tables"))}
        elif kind == "query":
            answer = query(con, request)
        elif kind == "rows":
            answer = every_row(con, request)
        elif kind == "checks":
            answer = run_checks(con, request)
        elif kind == "joint":
            # Python runs shut off from its surroundings, so its own folder has to be named.
            sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
            from joint import joint

            answer = joint(con, [connect(folder)[0] for folder in request["past"]], request)
        elif kind == "stuck":
            answer = stuck_figures(con, names, request)
        else:
            answer = model(con, request)
        answer["seconds"] = round(time.time() - started, 1)
    except Exception as error:  # noqa: BLE001 the caller needs the reason, not a stack trace
        answer = {"error": f"{type(error).__name__}: {error}"[:800]}
    print(json.dumps(answer))


if __name__ == "__main__":
    main()
