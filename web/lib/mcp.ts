import { tr, localizedTable } from './i18n.ts';
import { validateArgumentsWithMessages } from '../../scripts/mcp-tools.mjs';
export { MCP_TOOLS } from '../../scripts/mcp-tools.mjs';

const argumentErrors = localizedTable(() => ({
  unknownTool: (name: string) => tr('mcp.unknownTool', { name }),
  argumentObject: tr('mcp.argumentObject'),
  missingArguments: tr('mcp.missingArguments'),
  invalidRevision: tr('mcp.invalidRevision'),
  invalidAssetFlag: tr('mcp.invalidAssetFlag'),
  invalidPgn: tr('mcp.invalidPgn'),
  invalidTime: tr('mcp.invalidTime'),
  editObject: tr('mcp.editObject'),
  unsupportedField: tr('mcp.unsupportedField'),
}));

export function validateMcpArguments(name: string, value: unknown) {
  return validateArgumentsWithMessages(name, value, argumentErrors);
}

export const permissionLabels = localizedTable(() => ({
  get_project: tr('mcp.readProject'), includeAssetData: tr('mcp.readOriginals'),
  set_pgn: tr('mcp.replaceGame'), update_animation: tr('mcp.editAnimation'),
  seek_timeline: tr('mcp.seek'), history: tr('mcp.history'),
}));
type Permission = keyof typeof permissionLabels;
export type McpPermissions = Record<Permission, boolean>;
export const permissionKeys = Object.keys(permissionLabels) as Permission[];
export const allPermissions: McpPermissions = {
  get_project: true, includeAssetData: true, set_pgn: true, update_animation: true, seek_timeline: true, history: true,
};
export const readOnly: McpPermissions = {
  get_project: true, includeAssetData: false, set_pgn: false, update_animation: false, seek_timeline: false, history: false,
};

export const completedActions: Record<string, string> = localizedTable(() => ({
  get_project: tr('mcp.readDone'), set_pgn: tr('mcp.replaceDone'), update_animation: tr('mcp.editDone'),
  seek_timeline: tr('mcp.seekDone'), undo: tr('mcp.undoDone'), redo: tr('mcp.redoDone'),
}));

export function validateMcpRequest(name: string, value: unknown, permissions: McpPermissions) {
  const args = validateMcpArguments(name, value);
  const key = name === 'undo' || name === 'redo' ? 'history' : name as Permission;
  if (!permissions[key]) throw new Error(tr('mcp.denied', { action: permissionLabels[key] ?? name }));
  if (name === 'get_project' && args.includeAssetData && !permissions.includeAssetData) {
    throw new Error(tr('mcp.deniedOriginals'));
  }
  return args;
}

export type McpSettings = { port: number; permissions: McpPermissions };
export const mcpSettingsKey = 'plymotion.mcp.v1';
export const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;

export function loadMcpSettings(): McpSettings {
  try {
    const stored = localStorage.getItem(mcpSettingsKey);
    if (!stored) return { port: 4174, permissions: { ...allPermissions } };
    const { port, permissions } = JSON.parse(stored);
    const restored = { ...readOnly };
    for (const key of permissionKeys) restored[key] = permissions?.[key] === true;
    return { port: validPort(port) ? port : 4174, permissions: restored };
  } catch {
    return { port: 4174, permissions: { ...readOnly } };
  }
}

export function clientConfig(script: string, port: number, format: 'json' | 'toml') {
  const server = { command: 'node', args: [script, '--port', String(port)] };
  if (format === 'toml') return `[mcp_servers.plymotion]\ncommand = "node"\nargs = ${JSON.stringify(server.args)}\n`;
  return JSON.stringify({ mcpServers: { plymotion: server } }, null, 2);
}
