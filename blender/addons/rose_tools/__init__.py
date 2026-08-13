"""
Rose Tools -- the sculpting half of the rose pipeline, inside Blender.

Install once:
    Preferences > File Paths > Script Directories > +  ->  <repo>/blender
    Preferences > Add-ons > search "Rose Tools" > enable

It then lives in git and is edited in place; there is no copy to keep in sync.
The bake runs with --factory-startup, so it never sees this and cannot depend
on it.

Two operators, both in the N-panel's "Rose" tab:

  Rebuild Furled   derives the bud from the sculpted Basis. Its parameters are
                   redo-panel sliders (F9): set Furled to 1 in the shape key
                   list and drag them, and the bud rebuilds live. That loop is
                   the entire reason this is an add-on and not a CLI.

  Validate         runs the bake's checks here, and SELECTS what it finds.
                   An accidental weld between two petals is the one
                   unrecoverable error in this pipeline -- it makes two petals
                   print as one ink and nothing anywhere reports it -- and
                   until now the only detector was `npm run bake` after a save.
"""

import importlib
import os
import sys

import bpy

bl_info = {
    "name": "Rose Tools",
    "author": "portfolio",
    "version": (1, 0, 0),
    "blender": (5, 2, 0),
    "location": "View3D > Sidebar > Rose",
    "description": "Derive the Furled bud and validate rose.blend against docs/rose-spec.md",
    "category": "Mesh",
}


def _repo_root():
    """
    Locate the repo so scripts/lib is importable.

    rose-spec.md rule 1 puts rose.blend at the repo root, so the open file is
    the reliable signal. The add-on's own location is the fallback for a fresh
    session with nothing loaded.
    """
    if bpy.data.filepath:
        candidate = os.path.dirname(bpy.data.filepath)
        if os.path.isdir(os.path.join(candidate, "scripts", "lib")):
            return candidate
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.abspath(os.path.join(here, "..", "..", ".."))


def _bootstrap():
    lib = os.path.join(_repo_root(), "scripts", "lib")
    if lib not in sys.path:
        sys.path.insert(0, lib)
    return lib


_bootstrap()

from . import ops, panel  # noqa: E402


def _classes():
    # Resolved after the reload in register(), not captured at import time, or
    # toggling the add-on would re-register the stale classes.
    return (ops.ROSE_OT_rebuild_furled, ops.ROSE_OT_validate, panel.VIEW3D_PT_rose)


def register():
    # Reloaded rather than imported once, so editing these modules in the repo
    # and toggling the add-on picks the change up without restarting Blender.
    _bootstrap()
    importlib.reload(ops)
    importlib.reload(panel)
    for cls in _classes():
        bpy.utils.register_class(cls)


def unregister():
    for cls in reversed(_classes()):
        try:
            bpy.utils.unregister_class(cls)
        except RuntimeError:
            pass
