# Pipelines and recipes

A pipeline is a list of tools. The CLI filter string and the recipe JSON are the same pipeline. The full field list is in [Engine API](engine-api.md).

## Filter string

Steps are separated by `|`. A step is a verb or a tool id, then options as `key=value` pairs. A bare value fills the positional option. Aliases from the option schema work here (`q` for `quality` on `pdf.compress`).

```sh
oxi scan.pdf -f "compress:q=70" out.pdf
oxi notes.json -f "format:indent=2" notes.json --in-place
oxi a.json -f "minify | sort-keys" a.min.json
```

`format` resolves to `data.format` when the value reaching that step is JSON, YAML, TOML, XML or NDJSON. Unknown options fail with `E-OPT-UNKNOWN`. A value outside the declared range fails with `E-OPT-RANGE`. A string outside `choices` fails with `E-OPT-CHOICE`.

Implicit convert (`oxi a.docx a.pdf`) is an empty pipeline plus an output format. The planner picks decode and encode edges. `--via png` forces the route through that format. `--explain` prints the route. `--opt quality=80` is offered to every implicit step; each step keeps the keys it knows.

## Recipe

`oxi run recipe.yaml` reads YAML or JSON. A recipe can also be the `pipeline` field of a job:

```json
{
  "version": 1,
  "steps": [
    {"tool": "pdf.compress", "opts": {"quality": 70}}
  ]
}
```

`tool` is a full id (`pdf.compress`) or a bare verb (`compress`). `opts` uses the snake_case keys from the option schema, the same names as the Key column in the [tool reference](tools/index.md).

```sh
oxi run recipe.yaml scan.pdf -o out.pdf
oxi run recipe.json
```

Inputs on the command line are added to the inputs in the file. `--dry-run` plans and writes nothing.

## What the planner will use

Decode, encode and convert tools with one input and one output are planner edges. Transforms and inspectors are not: `pdf.merge` runs only when a step names it. Lossy edges carry a penalty, so a lossless route wins when one exists. No route is `E-NO-ROUTE` (exit 3).

Cancellation is checked per page, frame or chunk. `--timeout 60s` fails that input with `E-LIMIT-TIME` (exit 5) and the rest of a batch continues. A batch where some inputs fail and some succeed exits 7.
