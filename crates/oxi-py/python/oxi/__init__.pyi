"""Type stubs for the oxibench Python package (imported as ``oxi``)."""

from __future__ import annotations

import os
from typing import Any, Callable, Mapping, Optional, Sequence, Union, overload

__version__: str

_BytesLike = Union[bytes, bytearray, memoryview]
_Path = Union[str, os.PathLike[str]]
_Input = Union[_Path, _BytesLike, tuple[Any, str]]
_Event = dict[str, Any]
_OnEvent = Callable[[_Event], None]
_Progress = Callable[[int, int, str], None]

class OxiError(Exception):
    """Base error. Subclasses follow the engine's exit-code classes."""

    code: str
    message: str
    hint: Optional[str]
    exit_code: int
    location: Optional[dict[str, Any]]

class UsageError(OxiError):
    """Bad options, paths, recipes, or an output that already exists. Exit code 2."""

class UnsupportedError(OxiError):
    """Unknown format or no conversion route. Exit code 3."""

class CorruptError(OxiError):
    """Corrupt or invalid input. Exit code 4."""

class LimitError(OxiError):
    """A resource limit was exceeded. Exit code 5."""

class PasswordError(OxiError):
    """A password is required or wrong. Exit code 6."""

class CancelledError(OxiError):
    """The run was cancelled. Exit code 130."""

class CancelHandle:
    """Cancel flag shared with a run. Call :meth:`cancel` from any thread."""

    def cancel(self) -> None: ...
    def is_cancelled(self) -> bool: ...

class Engine:
    """Engine with its own limits and worker count.

    :meth:`run` raises for an invalid job or a cancel. A failure of one input
    is a record in the returned summary. :func:`convert` and
    :meth:`Pipeline.run` raise that failure instead.
    """

    def __init__(
        self,
        *,
        limits: Optional[Mapping[str, int]] = ...,
        jobs: Optional[int] = ...,
        mem_limit: Optional[int] = ...,
        temp_dir: Optional[_Path] = ...,
        font_dirs: Optional[Sequence[_Path]] = ...,
        deterministic: Optional[bool] = ...,
        timeout_ms: Optional[int] = ...,
    ) -> None: ...
    def run(
        self,
        job: Union[str, Mapping[str, Any]],
        *,
        on_event: Optional[_OnEvent] = ...,
        progress: Optional[_Progress] = ...,
        cancel: Optional[CancelHandle] = ...,
    ) -> dict[str, Any]: ...
    def probe(
        self,
        source: Union[_Path, _BytesLike],
        name: Optional[str] = ...,
    ) -> dict[str, Any]: ...
    def explain(self, job: Union[str, Mapping[str, Any]]) -> list[str]: ...
    def tools(self, *, all: bool = ...) -> list[dict[str, Any]]: ...

def default_engine() -> Engine: ...
def probe(
    source: Union[_Path, _BytesLike],
    name: Optional[str] = ...,
    *,
    engine: Optional[Engine] = ...,
) -> dict[str, Any]: ...
def tools(*, all: bool = ..., engine: Optional[Engine] = ...) -> list[dict[str, Any]]: ...
def has_tool(tool_id: str, *, engine: Optional[Engine] = ...) -> bool: ...
def explain(
    src: Union[_Input, Sequence[_Input]],
    dst: Optional[_Path] = ...,
    *,
    format: Optional[str] = ...,
    name: Optional[str] = ...,
    password: Optional[str] = ...,
    strip_metadata: bool = ...,
    via: Optional[str] = ...,
    convert_opts: Optional[Mapping[str, Any]] = ...,
    engine: Optional[Engine] = ...,
) -> list[str]: ...

@overload
def convert(
    src: Union[_Input, Sequence[_Input]],
    dst: _Path,
    *,
    format: Optional[str] = ...,
    name: Optional[str] = ...,
    overwrite: bool = ...,
    password: Optional[str] = ...,
    strip_metadata: bool = ...,
    via: Optional[str] = ...,
    timeout: Optional[int] = ...,
    timeout_ms: Optional[int] = ...,
    convert_opts: Optional[Mapping[str, Any]] = ...,
    on_event: Optional[_OnEvent] = ...,
    progress: Optional[_Progress] = ...,
    cancel: Optional[CancelHandle] = ...,
    engine: Optional[Engine] = ...,
) -> None: ...
@overload
def convert(
    src: Union[_Input, Sequence[_Input]],
    dst: None = ...,
    *,
    format: str,
    name: Optional[str] = ...,
    overwrite: bool = ...,
    password: Optional[str] = ...,
    strip_metadata: bool = ...,
    via: Optional[str] = ...,
    timeout: Optional[int] = ...,
    timeout_ms: Optional[int] = ...,
    convert_opts: Optional[Mapping[str, Any]] = ...,
    on_event: Optional[_OnEvent] = ...,
    progress: Optional[_Progress] = ...,
    cancel: Optional[CancelHandle] = ...,
    engine: Optional[Engine] = ...,
) -> Union[bytes, list[bytes]]: ...

class Pipeline:
    """Chain of steps. Unknown attributes append a tool call and return ``self``."""

    def __init__(
        self,
        *inputs: Union[_Input, Sequence[_Input]],
        name: Optional[str] = ...,
        engine: Optional[Engine] = ...,
        password: Optional[str] = ...,
        strip_metadata: bool = ...,
        via: Optional[str] = ...,
        timeout: Optional[int] = ...,
        timeout_ms: Optional[int] = ...,
        convert_opts: Optional[Mapping[str, Any]] = ...,
        allow_experimental: bool = ...,
    ) -> None: ...
    def __getattr__(self, name: str) -> Callable[..., Pipeline]: ...
    def step(self, tool: str, **opts: Any) -> Pipeline: ...
    def save(
        self,
        path: _Path,
        overwrite: bool = ...,
        *,
        on_event: Optional[_OnEvent] = ...,
        progress: Optional[_Progress] = ...,
        cancel: Optional[CancelHandle] = ...,
        password: Optional[str] = ...,
        timeout: Optional[int] = ...,
        timeout_ms: Optional[int] = ...,
    ) -> list[str]: ...
    def run(
        self,
        *,
        format: Optional[str] = ...,
        on_event: Optional[_OnEvent] = ...,
        progress: Optional[_Progress] = ...,
        cancel: Optional[CancelHandle] = ...,
        password: Optional[str] = ...,
        timeout: Optional[int] = ...,
        timeout_ms: Optional[int] = ...,
        overwrite: bool = ...,
    ) -> Any: ...
    def to_recipe(self) -> dict[str, Any]: ...
    @classmethod
    def from_recipe(
        cls,
        recipe: Union[str, Mapping[str, Any]],
        *,
        engine: Optional[Engine] = ...,
    ) -> Pipeline: ...
    def explain(self) -> list[str]: ...
