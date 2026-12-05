"""Lazy-loaded faster-whisper transcription for saved meeting audio."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

_model: Any = None
_model_config: tuple[str, str, str, int] | None = None


def transcribe_file(path: Path) -> list[dict[str, Any]]:
    """Transcribe a complete audio file into timestamped, speaker-neutral segments."""
    global _model, _model_config
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise RuntimeError("Transcription dependency is missing. From the backend folder, run: .venv\\Scripts\\python.exe -m pip install -r requirements.txt") from exc
    requested_model = os.getenv("WHISPER_MODEL", "base")
    device = os.getenv("WHISPER_DEVICE", "cpu").strip() or "cpu"
    compute_type = os.getenv("WHISPER_COMPUTE_TYPE", "int8").strip() or "int8"
    cpu_threads = max(0, min(32, int(os.getenv("WHISPER_CPU_THREADS", "4"))))
    config = (requested_model, device, compute_type, cpu_threads)
    if _model is None or _model_config != config:
        _model = WhisperModel(requested_model, device=device, compute_type=compute_type, cpu_threads=cpu_threads)
        _model_config = config
    language = os.getenv("WHISPER_LANGUAGE", "").strip() or None
    beam_size = max(1, min(10, int(os.getenv("WHISPER_BEAM_SIZE", "5"))))
    segments, _ = _model.transcribe(
        str(path),
        language=language,
        beam_size=beam_size,
        vad_filter=True,
        word_timestamps=False,
    )
    return [{"start": float(segment.start), "end": float(segment.end), "speaker": None, "text": segment.text.strip()} for segment in segments if segment.text.strip()]
