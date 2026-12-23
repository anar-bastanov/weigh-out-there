import { buildTexture } from "./texture.js";

// Builds planet textures off the main thread.
onmessage = ({ data: { id, look, seed, tw, th } }) => {
  const { tex, shiny } = buildTexture(look, seed, tw, th);
  postMessage({ id, tex, shiny }, [tex.buffer, shiny.buffer]);
};
