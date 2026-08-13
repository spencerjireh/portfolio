"""Operators. All real work lives in scripts/lib; these are shells."""

import importlib

import bpy
import numpy as np
from bpy.props import BoolProperty, FloatProperty
from bpy.types import Operator

import rose_furl
import rose_mesh

importlib.reload(rose_mesh)
importlib.reload(rose_furl)

OBJECT_NAME = "Rose"
PLATE_SLOTS = ("PLATE_ROSE", "PLATE_MADDER", "PLATE_SAGE", "PLATE_CRIMSON", "PLATE_BONE")
TRI_WARN = 40_000
TRI_ERROR = 55_000
# The budget lever is VERTICES, not triangles: positions 6B + morph deltas 6B +
# _ROSE 4B is 16 bytes a vertex, against 6 bytes a triangle for indices.
# Measured 9.2 gzipped bytes/vertex against a 300 KB ceiling.
VERT_WARN = 28_000


def _rose(context):
    obj = context.scene.objects.get(OBJECT_NAME) or context.active_object
    if obj is None or obj.type != "MESH":
        return None
    return obj


class ROSE_OT_rebuild_furled(Operator):
    """Derive the Furled bud from the sculpted Basis pose"""

    bl_idname = "rose.rebuild_furled"
    bl_label = "Rebuild Furled"
    # UNDO is what makes the redo panel re-run this on every slider drag, which
    # is the whole tuning loop. Blender restores pre-operator state first, so
    # the remove-then-add of the shape key is safe to repeat.
    bl_options = {"REGISTER", "UNDO"}

    lean_keep: FloatProperty(
        name="Keep Lean",
        description="Fraction of each petal's own lean it keeps when closed. Proportional, so a petal sculpted more upright moves less",
        default=rose_furl.DEFAULTS["lean_keep"], min=0.0, max=1.0,
    )
    lean_bias: FloatProperty(
        name="Lean Floor",
        description="Lean the most closed petal still holds, in radians",
        default=rose_furl.DEFAULTS["lean_bias"], min=0.0, max=1.0,
    )
    bend: FloatProperty(
        name="Bend",
        description="0 is a rigid hinge that preserves the sculpt exactly. Higher un-reflexes the tip, but shears the margin at large swings",
        default=rose_furl.DEFAULTS["bend"], min=0.0, max=1.0,
    )
    draw_in: FloatProperty(
        name="Draw In",
        description="Radial pull toward the axis, as a fraction of the attachment radius. A translation, never a scale",
        default=rose_furl.DEFAULTS["draw_in"], min=0.0, max=1.5,
    )
    z_keep: FloatProperty(
        name="Height Keep",
        description="Fraction of each petal's attachment height retained",
        default=rose_furl.DEFAULTS["z_keep"], min=0.0, max=1.5,
    )
    z_bias: FloatProperty(
        name="Lift",
        description="Uniform lift, as a fraction of the bloom's extent",
        default=rose_furl.DEFAULTS["z_bias"], min=-0.5, max=0.5,
    )
    roll: FloatProperty(
        name="Roll",
        description="Twist about each petal's own arm. Most likely thing to look broken; the bud is only on screen for 2.6s",
        default=rose_furl.DEFAULTS["roll"], min=-1.5, max=1.5,
    )
    only_selected: BoolProperty(
        name="Selected Islands Only",
        description="Rebuild only petals with a selected vertex, so hand-fixed ones survive a re-run",
        default=False,
    )

    @classmethod
    def poll(cls, context):
        return _rose(context) is not None

    def execute(self, context):
        obj = _rose(context)

        # In Edit or Sculpt mode the live BMesh has not been flushed to obj.data,
        # so every read below would be stale -- and would return a plausible
        # wrong answer rather than raising. Leave, work, come back.
        mode = obj.mode
        if mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        try:
            params = {k: getattr(self, k) for k in rose_furl.DEFAULTS if hasattr(self, k)}
            result = rose_furl.rebuild_furled(obj, params, self.only_selected, write=True)
        except rose_furl.FurlError as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        finally:
            if mode != "OBJECT":
                bpy.ops.object.mode_set(mode=mode)

        if result["shared"]:
            self.report({"WARNING"}, "mesh has multiple users; the key was written to all of them")
        skipped = len(result["skipped"])
        note = f", {skipped} skipped" if skipped else ""
        self.report({"INFO"}, f"Furled rebuilt: {result['moved']} of {result['islands']} islands closed{note}")
        return {"FINISHED"}


class ROSE_OT_validate(Operator):
    """Check rose.blend against docs/rose-spec.md, and select what fails"""

    bl_idname = "rose.validate"
    bl_label = "Validate"
    bl_options = {"REGISTER"}

    @classmethod
    def poll(cls, context):
        return _rose(context) is not None

    def execute(self, context):
        obj = _rose(context)
        mode = obj.mode
        if mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")

        problems = []
        mesh = obj.data

        if obj.name != OBJECT_NAME:
            problems.append(f"object is named '{obj.name}', the bake looks for '{OBJECT_NAME}'")

        loc = tuple(round(v, 6) for v in obj.location)
        rot = tuple(round(v, 6) for v in obj.rotation_euler)
        scale = tuple(round(v, 6) for v in obj.scale)
        if loc != (0.0, 0.0, 0.0) or rot != (0.0, 0.0, 0.0) or scale != (1.0, 1.0, 1.0):
            problems.append("unapplied transform -- Ctrl+A > All Transforms")

        names = [s.material.name if s.material else "<empty>" for s in obj.material_slots]
        if not names:
            problems.append("no material slots; the four PLATE_* slots are required")
        unknown = [n for n in names if n not in PLATE_SLOTS]
        if unknown:
            problems.append(f"material slots {unknown} are not plates")

        keys = mesh.shape_keys
        key_names = [kb.name for kb in keys.key_blocks] if keys else []
        if key_names != ["Basis", "Furled"]:
            problems.append(f"shape keys are {key_names or 'absent'}, expected ['Basis', 'Furled']")

        strays = [o.name for o in context.scene.objects if o.type == "MESH" and o is not obj]
        if strays:
            problems.append(f"other mesh objects in the scene: {strays} (reference left in? the bake ignores them, but they bloat the file)")

        positions, edges = rose_mesh.mesh_arrays(mesh)
        island = rose_mesh.find_islands(len(positions), edges)
        count = int(island.max()) + 1 if island.size else 0

        # The weld detector. One island spanning two slots means two petals got
        # merged and will print as one ink, silently.
        mesh.calc_loop_triangles()
        nt = len(mesh.loop_triangles)
        tri_v = np.empty(nt * 3, dtype=np.int32)
        mesh.loop_triangles.foreach_get("vertices", tri_v)
        tri_m = np.empty(nt, dtype=np.int32)
        mesh.loop_triangles.foreach_get("material_index", tri_m)

        seen = [set() for _ in range(count)]
        for tri, mat in zip(tri_v.reshape(nt, 3), tri_m):
            seen[island[tri[0]]].add(int(mat))
        mixed = [i for i, s in enumerate(seen) if len(s) > 1]

        nv = len(positions)
        if nt > TRI_ERROR:
            problems.append(f"{nt:,} triangles is over the {TRI_ERROR:,} hard limit")
        elif nt > TRI_WARN:
            problems.append(f"{nt:,} triangles is over the {TRI_WARN:,} target")
        if nv > VERT_WARN:
            problems.append(f"{nv:,} vertices is over the ~{VERT_WARN:,} size budget (vertices, not triangles, drive the compressed size)")

        select = np.zeros(nv, dtype=bool)
        if mixed:
            problems.append(f"{len(mixed)} island(s) span more than one material slot -- a weld, or a mis-assigned face")
            for i in mixed:
                select |= island == i

        if select.any():
            mesh.vertices.foreach_set("select", select)
            mesh.update()
            bpy.ops.object.mode_set(mode="EDIT")
            self.report({"ERROR"}, f"{len(problems)} problem(s); offending islands selected in Edit Mode")
            for p in problems:
                print(f"  rose: {p}")
            return {"FINISHED"}

        if mode != "OBJECT":
            bpy.ops.object.mode_set(mode=mode)

        if problems:
            for p in problems:
                print(f"  rose: {p}")
            self.report({"WARNING"}, f"{len(problems)} problem(s); see the console")
            return {"FINISHED"}

        self.report({"INFO"}, f"OK -- {count} islands, {nv:,} verts, {nt:,} tris")
        return {"FINISHED"}
