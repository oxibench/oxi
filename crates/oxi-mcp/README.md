# oxi-mcp

MCP server for [Oxibench](https://github.com/oxibench/oxi). It speaks newline-delimited JSON-RPC 2.0 on stdin and stdout (protocol `2024-11-05` and `2025-03-26`) and calls the same engine as the `oxi` CLI. There is no format logic in this crate.

By default (`--mode compact`) `tools/list` returns five tools, about 4.7 KB. `--mode full` returns six built-in tools plus one MCP tool per user-facing registry tool (119 tools in all on the default macOS build); `--families pdf,image` narrows the registry part.

| Tool | Mode | What it does |
| --- | --- | --- |
| `oxi_probe` | both | Format, size, hash and security flags for one file. |
| `oxi_convert` | both | Convert a file. The output extension or `format` picks the target. |
| `oxi_search_tools` | both | Find registry tools and their option schemas. |
| `oxi_run_tool` | both | Run one registry tool by id. |
| `oxi_explain` | both | Show the route and the paths that would be written. Writes nothing. |
| `oxi_run` | full | Run a filter string or a recipe. |
| `data_format`, `image_resize`, `pdf_merge`, … | full | One MCP tool per user tool. The name is the id with `.` and `-` turned into `_`. |

Codecs (`data.decode.json` and the rest) are not listed. Use `oxi_convert` for those.

Every mutating call accepts `dry_run: true`. The server returns the planner's route and the output paths, and does not create the file. Replies are JSON text (paths, byte sizes, probe reports, warnings). File bytes are not returned.

## Access

`--allow-dir` is repeatable. A path is refused with `E-MCP-PATH-DENIED` unless it stays inside one of those directories after symlinks are resolved. A missing output is checked from the deepest directory that already exists, so `../` and a symlink that points outside are refused too. With no `--allow-dir`, every path is refused.

`-` is refused. Stdin and stdout are the JSON-RPC stream; tools must not read or write them.

```
oxi-mcp --allow-dir ~/Documents --allow-dir ~/Downloads --jobs 4 --timeout 60s
```

`--mem-limit` takes sizes such as `512M` or `2G`. `--timeout` takes `500ms`, `60s` or `2m` (`0` means no limit; the default is 60 seconds). `-X` / `--experimental` enables experimental tools.

## Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS:

```json
{
  "mcpServers": {
    "oxibench": {
      "command": "oxi-mcp",
      "args": ["--allow-dir", "/Users/me/Documents", "--allow-dir", "/Users/me/Downloads"]
    }
  }
}
```

## Cursor

`~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "oxibench": {
      "command": "oxi-mcp",
      "args": ["--allow-dir", "/Users/me/Documents"]
    }
  }
}
```

## Any other client

The server is a stdio process. Send one JSON object per line.

```json
{"command": "oxi-mcp", "args": ["--allow-dir", "/absolute/path/you/trust"]}
```

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"example","version":"0"}}}
```

```json
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
```

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"oxi_convert","arguments":{"input":"/absolute/path/you/trust/note.json","output":"/absolute/path/you/trust/note.yaml","dry_run":true}}}
```

## Library

`serve` runs the same loop on any `BufRead` / `Write` pair. `serve_stdio` uses the process pipes. `McpConfig.allow_dirs` is the sandbox; `engine_config` is an `oxi::Config`; `allow_experimental` is the `-X` switch.
