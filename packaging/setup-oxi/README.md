# setup-oxi

Composite action that downloads a released `oxi` binary, checks its SHA-256 against the published `SHA256SUMS`, and adds the `bin` directory to `PATH`.

External names. Change them in `install.sh` and `install.ps1` in this directory (they match the copies at the repository root):

- Repository: `oxibench/oxi`
- Site: `oxibench.foysalplanck.workers.dev`
- Intended public action: `oxibench/setup-oxi@v1`

From this repository, before that action repository exists:

```yaml
- uses: ./packaging/setup-oxi
  with:
    version: latest
```

```yaml
- uses: oxibench/setup-oxi@v1
  with:
    version: "0.1.0"
```

`version` is `latest`, `nightly`, or a version without a leading `v`. The installer does not use `sudo` and does not request Administrator. A checksum mismatch is a failed step.

There is no workflow that publishes this directory to `oxibench/setup-oxi`. That repository does not exist yet, and creating it is out of scope.
