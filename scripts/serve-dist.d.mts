import type { Server } from "node:http";

export function createDistServer(directory: string): Promise<Server>;
