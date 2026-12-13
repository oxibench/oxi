"""Oxibench from Python.

Two engine calls sit under this module: run a job, and probe a file.
``convert``, :class:`Pipeline` and the other helpers build that job in
Python, so a new tool shows up here without a binding change.

.. code-block:: python

    import oxi
    oxi.convert("report.docx", "report.pdf")
    info = oxi.probe("scan.pdf")
    oxi.Pipeline("scan.pdf").ocr(lang="eng").compress(quality=70).save("out.pdf")

This build links the full default family set (pdf, image, office, slides,
sheet, archive, data, font, crypto, text). On macOS it also links the native
``apple`` family: Vision OCR (``apple.ocr``, ``apple.ocr-pdf``,
``apple.ocr-doc``), Lift Subject (``apple.remove-bg``), barcodes
(``apple.barcode``) and ImageIO HEIC codecs. :func:`has_tool` reports what a
given build has.

Decoded images are not returned as NumPy arrays: the engine hands back
encoded file bytes, not a raster buffer, so there is no zero-copy path to
an ``ndarray``.
"""

from __future__ import annotations

import base64
import json
import os
import threading
from typing import Any, Callable, Mapping, Optional, Sequence, Union

from oxi._oxi import (
    CancelHandle,
    CancelledError,
    CorruptError,
    LimitError,
    OxiError,
    PasswordError,
    UnsupportedError,
    UsageError,
)
from oxi._oxi import _Engine

__version__ = "0.1.0"

__all__ = [
    "CancelHandle",
    "CancelledError",
    "CorruptError",
    "Engine",
    "LimitError",
    "OxiError",
    "PasswordError",
    "Pipeline",
    "UnsupportedError",
    "UsageError",
    "convert",
    "default_engine",
    "explain",
    "has_tool",
    "probe",
    "tools",
]


def __dir__() -> list[str]:
    """Only the public names. Imports such as ``os`` and ``json`` stay private."""
    return list(__all__)

for _cls in (
    OxiError,
    UsageError,
    UnsupportedError,
    CorruptError,
    LimitError,
    PasswordError,
    CancelledError,
    CancelHandle,
):
    _cls.__module__ = "oxi"

_BytesLike = Union[bytes, bytearray, memoryview]
_Input = Union[str, os.PathLike[str], _BytesLike, tuple]
_JSON = Union[None, bool, int, float, str, list, dict]

_default_lock = threading.Lock()
_default: Optional["Engine"] = None
_id_cache: dict[int, set[str]] = {}


def _usage(message: str, code: str = "E-USAGE", hint: Optional[str] = None) -> None:
    err = UsageError(message)
    err.code = code
    err.message = message
    err.hint = hint
    err.exit_code = 2
    err.location = None
    raise err


def _raise_failure(failure: Mapping[str, Any]) -> None:
    exit_code = int(failure.get("exit_code", 1))
    classes = {
        2: UsageError,
        3: UnsupportedError,
        4: CorruptError,
        5: LimitError,
        6: PasswordError,
        130: CancelledError,
    }
    message = str(failure.get("message") or failure.get("code") or "the input failed")
    err = classes.get(exit_code, OxiError)(message)
    err.code = str(failure.get("code") or "")
    err.message = message
    err.hint = failure.get("hint")
    err.exit_code = exit_code
    err.location = failure.get("location")
    raise err


def _raise_failures(summary: Mapping[str, Any]) -> None:
    failures = list(summary.get("failures") or [])
    if not failures:
        return
    if len(failures) == 1:
        _raise_failure(failures[0])
    codes = {f.get("exit_code") for f in failures}
    inputs = int(summary.get("inputs") or len(failures))
    if len(failures) >= inputs and len(codes) == 1:
        _raise_failure(failures[0])
    first = failures[0]
    err = OxiError(str(first.get("message") or "some inputs failed"))
    err.code = str(first.get("code") or "")
    err.message = str(first.get("message") or "")
    err.hint = first.get("hint")
    err.exit_code = 7
    err.location = first.get("location")
    raise err


def _pick_timeout(timeout: Optional[int], timeout_ms: Optional[int]) -> Optional[int]:
    """``timeout`` and ``timeout_ms`` are the same thing, in milliseconds."""
    if timeout is not None and timeout_ms is not None and timeout != timeout_ms:
        _usage(
            "timeout and timeout_ms disagree",
            hint="pass one of them; both are milliseconds",
        )
    return timeout_ms if timeout_ms is not None else timeout


def _clean_opts(opts: Mapping[str, Any]) -> dict[str, Any]:
    clean: dict[str, Any] = {}
    for key, value in opts.items():
        if isinstance(value, os.PathLike):
            value = os.fspath(value)
        clean[str(key)] = value
    return clean


def _is_named_pair(value: object) -> bool:
    return (
        isinstance(value, tuple)
        and len(value) == 2
        and isinstance(value[1], str)
        and isinstance(value[0], (str, bytes, bytearray, memoryview, os.PathLike))
    )


def _coerce_input(value: object, name: Optional[str] = None) -> object:
    if _is_named_pair(value):
        pair = value  # type: ignore[assignment]
        return _coerce_input(pair[0], pair[1])
    if isinstance(value, memoryview):
        value = value.tobytes()
    if isinstance(value, bytearray):
        value = bytes(value)
    if isinstance(value, bytes):
        item: dict[str, str] = {
            "type": "bytes",
            "data": base64.b64encode(value).decode("ascii"),
        }
        if name:
            item["name"] = name
        return item
    if isinstance(value, os.PathLike):
        return os.fspath(value)
    if isinstance(value, str):
        return value
    raise TypeError(
        "an input must be a path, bytes, or a (bytes, name) pair; "
        f"got {type(value).__name__}"
    )


def _collect_inputs(inputs: Sequence[object], name: Optional[str]) -> list[object]:
    if len(inputs) == 1 and isinstance(inputs[0], list):
        items = list(inputs[0])
    else:
        items = list(inputs)
    if name is not None and len(items) != 1:
        _usage("name applies to a single input")
    out = []
    for index, item in enumerate(items):
        out.append(_coerce_input(item, name if index == 0 else None))
    return out


def _event_callback(
    on_event: Optional[Callable[[dict[str, Any]], None]],
    progress: Optional[Callable[[int, int, str], None]],
) -> Optional[Callable[[str], None]]:
    if on_event is None and progress is None:
        return None

    def callback(line: str) -> None:
        event = json.loads(line)
        if on_event is not None:
            on_event(event)
        if progress is not None and event.get("event") == "progress":
            progress(
                int(event.get("done") or 0),
                int(event.get("total") or 0),
                str(event.get("unit") or ""),
            )

    return callback


def _memory_bytes(summary: Mapping[str, Any]) -> Union[bytes, list[bytes]]:
    blobs = [
        record["data"]
        for record in summary.get("outputs") or []
        if isinstance(record.get("data"), (bytes, bytearray))
    ]
    if len(blobs) == 1:
        return bytes(blobs[0])
    return [bytes(blob) for blob in blobs]


def _inspect_or_bytes(summary: Mapping[str, Any]) -> Any:
    blobs = _memory_bytes(summary)
    if blobs:
        return blobs
    records = list(summary.get("inspect") or [])
    if len(records) == 1:
        return records[0].get("result")
    if records:
        return [record.get("result") for record in records]
    return blobs


class Engine:
    """A configured Oxibench engine.

    Module-level :func:`convert`, :func:`probe` and :func:`tools` use a
    process-wide default engine. Build one of these to change limits or the
    worker count.

    ``run`` matches the engine: an invalid job or a cancel raises, and a
    failure of one input is recorded in the summary so the rest can finish.
    :func:`convert` and :meth:`Pipeline.run` raise on any failure.
    """

    def __init__(
        self,
        *,
        limits: Optional[Mapping[str, int]] = None,
        jobs: Optional[int] = None,
        mem_limit: Optional[int] = None,
        temp_dir: Optional[Union[str, os.PathLike[str]]] = None,
        font_dirs: Optional[Sequence[Union[str, os.PathLike[str]]]] = None,
        deterministic: Optional[bool] = None,
        timeout_ms: Optional[int] = None,
    ) -> None:
        """``timeout_ms`` sets ``limits["timeout_ms"]``: the per-input wall-time
        limit (0 means none; the library default is 60 s). ``deterministic``
        makes output byte-identical for identical input."""
        config: dict[str, Any] = {}
        if limits is not None:
            config["limits"] = dict(limits)
        if timeout_ms is not None:
            config.setdefault("limits", {})["timeout_ms"] = timeout_ms
        if jobs is not None:
            config["jobs"] = jobs
        if mem_limit is not None:
            config["mem_limit"] = mem_limit
        if temp_dir is not None:
            config["temp_dir"] = os.fspath(temp_dir)
        if font_dirs is not None:
            config["font_dirs"] = [os.fspath(path) for path in font_dirs]
        if deterministic is not None:
            config["deterministic"] = deterministic
        self._inner = _Engine(json.dumps(config))

    def run(
        self,
        job: Union[str, Mapping[str, Any]],
        *,
        on_event: Optional[Callable[[dict[str, Any]], None]] = None,
        progress: Optional[Callable[[int, int, str], None]] = None,
        cancel: Optional[CancelHandle] = None,
    ) -> dict[str, Any]:
        """Run a job dict or recipe JSON string.

        Memory outputs gain a ``data`` field of ``bytes``. Per-input failures
        are left in ``failures`` and do not raise.
        """
        text = job if isinstance(job, str) else json.dumps(job)
        summary_json, blobs = self._inner.run(
            text, _event_callback(on_event, progress), cancel
        )
        summary = json.loads(summary_json)
        outputs = summary.get("outputs") or []
        for record, blob in zip(outputs, blobs):
            if blob is not None:
                record["data"] = blob
        return summary

    def probe(
        self,
        source: Union[str, os.PathLike[str], _BytesLike],
        name: Optional[str] = None,
    ) -> dict[str, Any]:
        """Probe a path or bytes. ``name`` breaks detection ties for bytes."""
        if isinstance(source, memoryview):
            source = source.tobytes()
        if isinstance(source, (bytes, bytearray)):
            text = self._inner.probe_bytes(bytes(source), name)
        else:
            text = self._inner.probe_path(os.fspath(source))
        return json.loads(text)

    def explain(self, job: Union[str, Mapping[str, Any]]) -> list[str]:
        """Lines describing the tools and conversion routes for ``job``."""
        text = job if isinstance(job, str) else json.dumps(job)
        return list(self._inner.explain(text))

    def tools(self, *, all: bool = False) -> list[dict[str, Any]]:
        """Tools and their JSON Schema option objects.

        Codecs are included when ``all`` is true. The default list is the
        user-facing tools, the same set ``oxi tools --json`` prints.
        """
        return json.loads(self._inner.tools(all))


def default_engine() -> Engine:
    """The engine used by the module-level functions."""
    global _default
    with _default_lock:
        if _default is None:
            _default = Engine()
        return _default


def _pick(engine: Optional[Engine]) -> Engine:
    return engine if engine is not None else default_engine()


def _tool_ids(engine: Engine) -> set[str]:
    cached = _id_cache.get(id(engine))
    if cached is None:
        cached = {str(tool["id"]) for tool in engine.tools(all=True)}
        _id_cache[id(engine)] = cached
    return cached


def _resolve_step_name(name: str, engine: Engine) -> str:
    """Return a tool id or verb, or raise ``AttributeError`` for a typo."""
    known = _tool_ids(engine)
    if name in known:
        return name
    mapped = _attr_to_tool(name, engine)
    if mapped in known:
        return mapped
    verb = name.replace("_", "-")
    if any(
        tid.split(".", 1)[-1] in (name, verb) or tid.split(".", 1)[-1].replace("-", "_") == name
        for tid in known
    ):
        return name if "_" not in name else mapped
    raise AttributeError(f"'{Pipeline.__name__}' object has no attribute {name!r}")


def _attr_to_tool(name: str, engine: Engine) -> str:
    """Map ``pdf_compress`` to ``pdf.compress`` and ``text_line_endings`` to ``text.line-endings``."""
    if "_" not in name:
        return name
    dotted = name.replace("_", ".")
    family, _, rest = name.partition("_")
    hyphenated = f"{family}.{rest.replace('_', '-')}"
    if dotted == hyphenated:
        return dotted
    known = _tool_ids(engine)
    if dotted in known:
        return dotted
    if hyphenated in known:
        return hyphenated
    return dotted


def probe(
    source: Union[str, os.PathLike[str], _BytesLike],
    name: Optional[str] = None,
    *,
    engine: Optional[Engine] = None,
) -> dict[str, Any]:
    """Return the probe report for a path or for bytes.

    Bytes may be ``bytes``, ``bytearray`` or ``memoryview``. ``name`` is an
    optional file name used only to break detection ties.
    """
    return _pick(engine).probe(source, name)


def tools(*, all: bool = False, engine: Optional[Engine] = None) -> list[dict[str, Any]]:
    """List tools. Each entry has ``id``, ``summary`` and an ``options`` JSON Schema."""
    return _pick(engine).tools(all=all)


def _convert_job(
    src: Union[_Input, Sequence[_Input]],
    dst: Union[str, os.PathLike[str], None],
    *,
    format: Optional[str],
    name: Optional[str],
    overwrite: bool,
    password: Optional[str],
    strip_metadata: bool,
    via: Optional[str],
    timeout: Optional[int],
    convert_opts: Optional[Mapping[str, Any]],
) -> dict[str, Any]:
    if dst is None and format is None:
        _usage(
            "convert needs an output path or a format",
            code="E-OUTPUT-FORMAT",
            hint="pass a destination path, or format='yaml' to get bytes back",
        )
    inputs = _collect_inputs((src,), name)
    job: dict[str, Any] = {
        "inputs": inputs,
        "pipeline": {"version": 1, "steps": []},
        "overwrite": overwrite,
        "strip_metadata": strip_metadata,
    }
    if dst is None:
        job["output"] = {"type": "memory"}
    else:
        job["output"] = os.fspath(dst)
    if format is not None:
        job["format"] = format
    if password is not None:
        job["password"] = password
    if via is not None:
        job["via"] = via
    if timeout is not None:
        job["timeout"] = timeout
    if convert_opts:
        job["convert_opts"] = _clean_opts(convert_opts)
    return job


def has_tool(tool_id: str, *, engine: Optional[Engine] = None) -> bool:
    """Whether this build registers ``tool_id`` (codecs included).

    ``oxi.has_tool("apple.ocr")`` is true on macOS builds only.
    """
    return tool_id in _tool_ids(_pick(engine))


def explain(
    src: Union[_Input, Sequence[_Input]],
    dst: Union[str, os.PathLike[str], None] = None,
    *,
    format: Optional[str] = None,
    name: Optional[str] = None,
    password: Optional[str] = None,
    strip_metadata: bool = False,
    via: Optional[str] = None,
    convert_opts: Optional[Mapping[str, Any]] = None,
    engine: Optional[Engine] = None,
) -> list[str]:
    """What :func:`convert` would do, without writing anything.

    Returns the resolved tools and the planner's conversion route, one line
    each. A route through ``<vector>`` keeps vector content; ``<raster>``
    rasterizes. A missing route raises :class:`UnsupportedError`
    (``E-NO-ROUTE``) just as :func:`convert` would.
    """
    job = _convert_job(
        src,
        dst,
        format=format,
        name=name,
        overwrite=False,
        password=password,
        strip_metadata=strip_metadata,
        via=via,
        timeout=None,
        convert_opts=convert_opts,
    )
    return _pick(engine).explain(job)


def convert(
    src: Union[_Input, Sequence[_Input]],
    dst: Union[str, os.PathLike[str], None] = None,
    *,
    format: Optional[str] = None,
    name: Optional[str] = None,
    overwrite: bool = False,
    password: Optional[str] = None,
    strip_metadata: bool = False,
    via: Optional[str] = None,
    timeout: Optional[int] = None,
    timeout_ms: Optional[int] = None,
    convert_opts: Optional[Mapping[str, Any]] = None,
    on_event: Optional[Callable[[dict[str, Any]], None]] = None,
    progress: Optional[Callable[[int, int, str], None]] = None,
    cancel: Optional[CancelHandle] = None,
    engine: Optional[Engine] = None,
) -> Optional[Union[bytes, list[bytes]]]:
    """Convert ``src`` to ``dst``.

    ``dst`` is a file path, a directory (trailing separator), a template such
    as ``out/{stem}.pdf``, or omitted. With no ``dst``, pass ``format`` and
    the converted bytes are returned. ``src`` may be a path, bytes, a
    ``(bytes, name)`` pair, or a list of those.

    ``strip_metadata`` drops EXIF, author and document metadata; with the
    same format on both sides (``a.pdf`` to ``b.pdf``) it rewrites the file
    without its metadata. ``timeout_ms`` (alias ``timeout``) is the
    per-input wall-time limit in milliseconds, 0 for none.
    """
    job = _convert_job(
        src,
        dst,
        format=format,
        name=name,
        overwrite=overwrite,
        password=password,
        strip_metadata=strip_metadata,
        via=via,
        timeout=_pick_timeout(timeout, timeout_ms),
        convert_opts=convert_opts,
    )
    summary = _pick(engine).run(job, on_event=on_event, progress=progress, cancel=cancel)
    _raise_failures(summary)
    if dst is None:
        return _memory_bytes(summary)
    return None


class Pipeline:
    """A chain of tools over one or more inputs.

    Calling a tool name appends a step. An unknown name raises ``AttributeError``.
    ``compress`` stays the verb
    ``compress``. ``pdf_compress`` becomes ``pdf.compress``. A hyphenated id
    such as ``text.line-endings`` is written ``text_line_endings``. Ids with
    several dots, such as codecs, go through :meth:`step`.

    :meth:`save` writes to a path, directory or template. :meth:`run` keeps
    the outputs in memory and returns ``bytes`` (or a list, when there are
    several). Inspect tools return their JSON result instead.
    """

    def __init__(
        self,
        *inputs: Union[_Input, Sequence[_Input]],
        name: Optional[str] = None,
        engine: Optional[Engine] = None,
        password: Optional[str] = None,
        strip_metadata: bool = False,
        via: Optional[str] = None,
        timeout: Optional[int] = None,
        timeout_ms: Optional[int] = None,
        convert_opts: Optional[Mapping[str, _JSON]] = None,
        allow_experimental: bool = True,
    ) -> None:
        self._engine = engine
        self._inputs = _collect_inputs(inputs, name)
        self._steps: list[dict[str, Any]] = []
        self._filter: Optional[str] = None
        self._format: Optional[str] = None
        self._password = password
        self._strip_metadata = strip_metadata
        self._via = via
        self._timeout = _pick_timeout(timeout, timeout_ms)
        self._convert_opts = _clean_opts(convert_opts or {})
        self._allow_experimental = allow_experimental

    def __getattr__(self, name: str) -> Callable[..., "Pipeline"]:
        if name.startswith("_"):
            raise AttributeError(name)
        tool = _resolve_step_name(name, _pick(self._engine))

        def method(**opts: Any) -> "Pipeline":
            self._filter = None
            self._steps.append({"tool": tool, "opts": _clean_opts(opts)})
            return self

        method.__name__ = name
        method.__doc__ = f"Append a `{tool}` step and return the pipeline."
        return method

    def step(self, tool: str, **opts: Any) -> "Pipeline":
        """Append ``tool`` (a full id or a verb) with keyword options."""
        self._filter = None
        self._steps.append({"tool": tool, "opts": _clean_opts(opts)})
        return self

    def _pipeline(self) -> Union[str, dict[str, Any]]:
        if self._filter is not None and not self._steps:
            return self._filter
        return {"version": 1, "steps": self._steps}

    def _job(
        self,
        *,
        output: object,
        overwrite: bool = False,
        format: Optional[str] = None,
        password: Optional[str] = None,
        timeout: Optional[int] = None,
    ) -> dict[str, Any]:
        chosen_format = format if format is not None else self._format
        chosen_password = password if password is not None else self._password
        chosen_timeout = timeout if timeout is not None else self._timeout
        job: dict[str, Any] = {
            "inputs": self._inputs,
            "pipeline": self._pipeline(),
            "output": output,
            "overwrite": overwrite,
            "strip_metadata": self._strip_metadata,
            "allow_experimental": self._allow_experimental,
        }
        if chosen_format:
            job["format"] = chosen_format
        if chosen_password is not None:
            job["password"] = chosen_password
        if self._via:
            job["via"] = self._via
        if chosen_timeout is not None:
            job["timeout"] = chosen_timeout
        if self._convert_opts:
            job["convert_opts"] = self._convert_opts
        return job

    def save(
        self,
        path: Union[str, os.PathLike[str]],
        overwrite: bool = False,
        *,
        on_event: Optional[Callable[[dict[str, Any]], None]] = None,
        progress: Optional[Callable[[int, int, str], None]] = None,
        cancel: Optional[CancelHandle] = None,
        password: Optional[str] = None,
        timeout: Optional[int] = None,
        timeout_ms: Optional[int] = None,
    ) -> list[str]:
        """Write to a path, a directory, or a template. Return the paths written.

        ``overwrite`` defaults to false: an existing file raises
        :class:`UsageError` with code ``E-IO-EXISTS``.
        """
        job = self._job(
            output=os.fspath(path),
            overwrite=overwrite,
            password=password,
            timeout=_pick_timeout(timeout, timeout_ms),
        )
        summary = _pick(self._engine).run(
            job, on_event=on_event, progress=progress, cancel=cancel
        )
        _raise_failures(summary)
        return [str(record.get("path")) for record in summary.get("outputs") or []]

    def run(
        self,
        *,
        format: Optional[str] = None,
        on_event: Optional[Callable[[dict[str, Any]], None]] = None,
        progress: Optional[Callable[[int, int, str], None]] = None,
        cancel: Optional[CancelHandle] = None,
        password: Optional[str] = None,
        timeout: Optional[int] = None,
        timeout_ms: Optional[int] = None,
        overwrite: bool = False,
    ) -> Any:
        """Run and return memory outputs.

        One file comes back as ``bytes``. Several come back as a list of
        ``bytes``. An inspect tool returns its JSON result.
        """
        job = self._job(
            output={"type": "memory"},
            overwrite=overwrite,
            format=format,
            password=password,
            timeout=_pick_timeout(timeout, timeout_ms),
        )
        summary = _pick(self._engine).run(
            job, on_event=on_event, progress=progress, cancel=cancel
        )
        _raise_failures(summary)
        return _inspect_or_bytes(summary)

    def to_recipe(self) -> dict[str, Any]:
        """The job dict this pipeline would run, with outputs kept in memory."""
        return self._job(output={"type": "memory"})

    @classmethod
    def from_recipe(
        cls,
        recipe: Union[str, Mapping[str, Any]],
        *,
        engine: Optional[Engine] = None,
    ) -> "Pipeline":
        """Rebuild a pipeline from :meth:`to_recipe` or from recipe JSON."""
        if isinstance(recipe, str):
            try:
                loaded = json.loads(recipe)
            except json.JSONDecodeError as exc:
                _usage(f"invalid recipe: {exc}", code="E-JOB-PARSE")
        else:
            loaded = dict(recipe)
        if not isinstance(loaded, dict):
            _usage("a recipe must be a JSON object", code="E-JOB-PARSE")
        pipe = cls(engine=engine)
        pipe._inputs = list(loaded.get("inputs") or [])
        body = loaded.get("pipeline") or {}
        if isinstance(body, str):
            pipe._filter = body
        elif isinstance(body, dict):
            pipe._steps = [dict(step) for step in body.get("steps") or []]
            output = body.get("output")
            if isinstance(output, str):
                pipe._format = output
        else:
            _usage("pipeline must be a recipe object or a filter string", code="E-JOB-PARSE")
        fmt = loaded.get("format")
        if isinstance(fmt, str):
            pipe._format = fmt
        password = loaded.get("password")
        if isinstance(password, str):
            pipe._password = password
        if "strip_metadata" in loaded:
            pipe._strip_metadata = bool(loaded["strip_metadata"])
        via = loaded.get("via")
        if isinstance(via, str):
            pipe._via = via
        if loaded.get("timeout") is not None:
            pipe._timeout = int(loaded["timeout"])
        opts = loaded.get("convert_opts") or {}
        if isinstance(opts, dict):
            pipe._convert_opts = dict(opts)
        if "allow_experimental" in loaded:
            pipe._allow_experimental = bool(loaded["allow_experimental"])
        return pipe

    def explain(self) -> list[str]:
        """What :meth:`run` would do: resolved tools and conversion routes."""
        return _pick(self._engine).explain(self._job(output={"type": "memory"}))
