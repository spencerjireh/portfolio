"""N-panel. Deliberately thin -- the tuning happens in the redo panel (F9)."""

from bpy.types import Panel

OBJECT_NAME = "Rose"


class VIEW3D_PT_rose(Panel):
    bl_label = "Rose"
    bl_idname = "VIEW3D_PT_rose"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Rose"

    def draw(self, context):
        layout = self.layout
        obj = context.scene.objects.get(OBJECT_NAME)

        if obj is None:
            layout.label(text=f"No object named '{OBJECT_NAME}'", icon="ERROR")
            return

        col = layout.column(align=True)
        col.operator("rose.validate", icon="CHECKMARK")
        col.operator("rose.rebuild_furled", icon="MOD_SIMPLEDEFORM")

        keys = obj.data.shape_keys
        if keys and "Furled" in keys.key_blocks:
            box = layout.box()
            box.label(text="Preview the bud")
            box.prop(keys.key_blocks["Furled"], "value", text="Furled", slider=True)
            box.label(text="Set to 1, then F9 to tune", icon="INFO")

        info = layout.column(align=True)
        info.scale_y = 0.8
        mesh = obj.data
        info.label(text=f"{len(mesh.vertices):,} verts   {len(mesh.polygons):,} faces")
