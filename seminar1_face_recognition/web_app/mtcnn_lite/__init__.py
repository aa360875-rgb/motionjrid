"""MTCNN face detector vendored from facenet-pytorch 2.6.0 (MIT License, see LICENSE.md).

Copied so the web app does not depend on facenet-pytorch, whose pins (torch<2.3, numpy<2)
clash with current releases. Only the import path and weight paths were changed.
"""
from .mtcnn import MTCNN

__all__ = ["MTCNN"]
