import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const projectIconRpc = defineRpc({
  name: "project-icon.get",
  input: z.object({ projectId: z.string(), rasterizeSvg: z.boolean().optional() }),
  output: z.object({ data: z.string(), mimeType: z.string() }).nullable(),
});
