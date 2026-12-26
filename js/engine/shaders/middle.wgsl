// middle.wgsl — the depth drawn in the middle of the picture, for the report
// key (js/engine/inspect.js). Used alone.

@group(0) @binding(0) var sceneDepth : texture_depth_2d;
@group(0) @binding(1) var<storage, read_write> middle : array<f32, 1>;

@compute @workgroup_size(1)
fn csMiddle() {
  middle[0] = textureLoad(sceneDepth, textureDimensions(sceneDepth) / 2u, 0);
}
