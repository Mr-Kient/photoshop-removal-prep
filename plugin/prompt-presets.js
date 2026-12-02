module.exports = [
  {
    id: "red-region-inpainting",
    summary: "按红色标记移除人物、物体及其阴影和倒影",
    body: `Perform precise localized generative inpainting on Image 1.

Image 1 is the original photograph to be edited. Image 2 is a reference image showing the target removal region highlighted in red.

Remove all people, unwanted objects, and their associated cast shadows and reflections within the indicated region. Naturally reconstruct the occluded background, matching the surrounding architecture, ground textures, perspective, geometry and lighting.

CRITICAL REQUIREMENTS:
- Preserve the original framing and aspect ratio.
- Preserve the exact spatial positions of background features outside the removal region as closely as possible.
- Maintain the original exposure, white balance, colors, contrast, sharpness, photographic grain and depth of field.
- Do not beautify, recompose, denoise, sharpen or globally color-grade the image.
- Do not introduce new objects.
- Do not reproduce the red overlay.
- The result will be registered and composited back into a high-resolution photograph using a precise layer mask. Geometric consistency and seamless texture continuity are essential.

Return only the edited version of Image 1.`
  }
];
