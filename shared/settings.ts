import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const groups = z.record(z.string(), z.array(z.object({ id: z.string(), name: z.string() })));
const order = z.record(z.string(), z.array(z.string()));

/** Groups and row order, shared by every client of this host (Mac, iPhone, iPad). */
export const hostLayoutSettings = defineSettings({
  id: "workstream-layout-host",
  scope: "host",
  version: 1,
  schema: z.object({ groupsByProject: groups.default({}), rowOrderByBucket: order.default({}) }),
});

/**
 * Collapsed sections, kept per device. Before 1.0 this document also held groups and row order;
 * those optional fields remain only so the sidebar can move them to the host document once.
 */
export const deviceLayoutSettings = defineSettings({
  id: "workstream-layout",
  scope: "device",
  version: 1,
  schema: z.object({
    collapsed: z.array(z.string()).default([]),
    groupsByProject: groups.optional(),
    rowOrderByBucket: order.optional(),
  }),
});

export type HostLayout = z.output<typeof hostLayoutSettings.schema>;
export type DeviceLayout = z.output<typeof deviceLayoutSettings.schema>;
export type Layout = HostLayout & { collapsed: string[] };
