# MCP server for AI agents

The CLI subcommand `oxi mcp` runs the built-in MCP server over stdio (and `oxi-mcp` is also available as a standalone binary):

```sh
oxi mcp --allow-dir /path/to/files
# or standalone:
cargo run -p oxi-mcp -- --allow-dir /path/to/files
```

It speaks newline-delimited JSON-RPC 2.0 on stdin and stdout (protocol versions `2024-11-05` and `2025-03-26`). One malformed line is an error response; the session continues until stdin hits EOF.

Tools: by default (`--mode compact`), `tools/list` exposes 5 compact tools (~4.7 KB) to keep agent context small: `oxi_probe`, `oxi_convert`, `oxi_search_tools`, `oxi_run_tool`, and `oxi_explain`. Pass `--mode full` (optionally with `--families pdf,image`) to expose every individual user-facing registry tool directly. Codecs are not listed. Results are JSON (paths, sizes, probe reports, plans), not raw file bytes.

Every path is checked against `--allow-dir` (repeatable) after the directory is canonicalized. With no `--allow-dir`, every path is refused (`E-MCP-PATH-DENIED`). A symlink that leaves an allow directory is refused. `-` (stdin or stdout as a file) is refused so tool output cannot sit on the protocol stream. `dry_run` on a tool plans the job and writes nothing.

Other flags: `--jobs`, `--mem-limit` (for example `64M` or `2G`), `--timeout` (`500ms`, `60s`, `2m`, or `0` for none), `--deterministic`, `-X` / `--experimental`. This binary links the default engine families.
