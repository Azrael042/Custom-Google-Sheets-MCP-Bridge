import 'dotenv/config';
import express from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL;
const SECRET_TOKEN = process.env.SECRET_TOKEN;
const PORT = Number(process.env.PORT) || 3000;

if (!APPS_SCRIPT_URL || !SECRET_TOKEN) {
  console.error('Missing APPS_SCRIPT_URL or SECRET_TOKEN');
  process.exit(1);
}

const sessions = new Map();

const contextKeySchema = z.enum([
  'ongoing_issues',
  'preferences',
  'car_notes',
  'house_notes',
  'owner',
  'location',
]);

const equipmentInputSchema = z.object({
  name: z.string(),
  model: z.string().optional(),
  category: z.string().optional(),
  location: z.string().optional(),
  purchase_date: z.string().optional(),
  notes: z.string().optional(),
});

const taskInputSchema = z.object({
  name: z.string(),
  category: z.string(),
  equipment_id: z.string().optional(),
  frequency_days: z.number(),
  base_priority: z.number().optional(),
  climate_sensitive: z.boolean().optional(),
  equipment_needed: z.string().optional(),
  notes: z.string().optional(),
});

const shoppingItemSchema = z.object({
  item: z.string(),
  related_tasks: z.string().optional(),
  urgency: z.string().optional(),
  notes: z.string().optional(),
});

const toolArgSchemas = {
  get_status: z.object({}).strict(),
  list_equipment: z.object({}).strict(),
  list_tasks: z.object({}).strict(),
  get_context: z.object({}).strict(),
  list_shopping: z.object({}).strict(),
  get_history: z
    .object({
      limit: z.number().int().positive().optional(),
    })
    .strict(),
  add_equipment: z.object({ equipment: equipmentInputSchema }),
  update_equipment: z.object({
    equipment_id: z.string(),
    fields: z.record(z.unknown()),
  }),
  deactivate_equipment: z.object({ equipment_id: z.string() }),
  reactivate_equipment: z.object({ equipment_id: z.string() }),
  sync_equipment: z.object({ equipment_list: z.array(z.unknown()) }),
  add_task: z.object({ task: taskInputSchema }),
  suggest_tasks_for_equipment: z.object({
    equipment_id: z.string(),
    tasks: z.array(z.unknown()),
  }),
  mark_done: z.object({
    task_id: z.string(),
    notes: z.string().optional(),
  }),
  update_task: z.object({
    task_id: z.string(),
    fields: z.record(z.unknown()),
  }),
  deactivate_task: z.object({ task_id: z.string() }),
  reactivate_task: z.object({ task_id: z.string() }),
  update_context: z.object({
    key: contextKeySchema,
    value: z.unknown(),
  }),
  add_shopping_item: z.object({ item: shoppingItemSchema }),
  log_history: z.object({
    task_name: z.string(),
    action: z.enum(['COMPLETED', 'SKIPPED', 'DEFERRED']),
    task_id: z.string().optional(),
    notes: z.string().optional(),
  }),
};

/** MCP tool definitions (JSON Schema input shapes for clients). */
const MCP_TOOLS = [
  {
    name: 'get_status',
    description: 'Get overall home maintenance tracker status.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_equipment',
    description: 'List all equipment records.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_tasks',
    description: 'List maintenance tasks.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_context',
    description: 'Get contextual notes and preferences from the sheet.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_shopping',
    description: 'List shopping list items.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_history',
    description: 'Get maintenance history; optional limit.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1 } },
      additionalProperties: false,
    },
  },
  {
    name: 'add_equipment',
    description: 'Add a piece of equipment.',
    inputSchema: {
      type: 'object',
      properties: {
        equipment: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            model: { type: 'string' },
            category: { type: 'string' },
            location: { type: 'string' },
            purchase_date: { type: 'string' },
            notes: { type: 'string' },
          },
          required: ['name'],
        },
      },
      required: ['equipment'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_equipment',
    description: 'Update fields on an equipment record.',
    inputSchema: {
      type: 'object',
      properties: {
        equipment_id: { type: 'string' },
        fields: { type: 'object', additionalProperties: true },
      },
      required: ['equipment_id', 'fields'],
      additionalProperties: false,
    },
  },
  {
    name: 'deactivate_equipment',
    description: 'Deactivate an equipment record.',
    inputSchema: {
      type: 'object',
      properties: { equipment_id: { type: 'string' } },
      required: ['equipment_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'reactivate_equipment',
    description: 'Reactivate an equipment record.',
    inputSchema: {
      type: 'object',
      properties: { equipment_id: { type: 'string' } },
      required: ['equipment_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'sync_equipment',
    description: 'Bulk sync equipment list with the sheet.',
    inputSchema: {
      type: 'object',
      properties: { equipment_list: { type: 'array' } },
      required: ['equipment_list'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_task',
    description: 'Add a maintenance task.',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            category: { type: 'string' },
            equipment_id: { type: 'string' },
            frequency_days: { type: 'number' },
            base_priority: { type: 'number' },
            climate_sensitive: { type: 'boolean' },
            equipment_needed: { type: 'string' },
            notes: { type: 'string' },
          },
          required: ['name', 'category', 'frequency_days'],
        },
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
  {
    name: 'suggest_tasks_for_equipment',
    description: 'Submit suggested tasks for a piece of equipment.',
    inputSchema: {
      type: 'object',
      properties: {
        equipment_id: { type: 'string' },
        tasks: { type: 'array' },
      },
      required: ['equipment_id', 'tasks'],
      additionalProperties: false,
    },
  },
  {
    name: 'mark_done',
    description: 'Mark a task as done.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['task_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_task',
    description: 'Update fields on a task.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        fields: { type: 'object', additionalProperties: true },
      },
      required: ['task_id', 'fields'],
      additionalProperties: false,
    },
  },
  {
    name: 'deactivate_task',
    description: 'Deactivate a task.',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string' } },
      required: ['task_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'reactivate_task',
    description: 'Reactivate a task.',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string' } },
      required: ['task_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_context',
    description:
      'Update a context key (ongoing_issues, preferences, car_notes, house_notes, owner, location).',
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          enum: [
            'ongoing_issues',
            'preferences',
            'car_notes',
            'house_notes',
            'owner',
            'location',
          ],
        },
        value: {},
      },
      required: ['key', 'value'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_shopping_item',
    description: 'Add an item to the shopping list.',
    inputSchema: {
      type: 'object',
      properties: {
        item: {
          type: 'object',
          properties: {
            item: { type: 'string' },
            related_tasks: { type: 'string' },
            urgency: { type: 'string' },
            notes: { type: 'string' },
          },
          required: ['item'],
        },
      },
      required: ['item'],
      additionalProperties: false,
    },
  },
  {
    name: 'log_history',
    description: 'Log a history entry (COMPLETED, SKIPPED, or DEFERRED).',
    inputSchema: {
      type: 'object',
      properties: {
        task_name: { type: 'string' },
        action: { type: 'string', enum: ['COMPLETED', 'SKIPPED', 'DEFERRED'] },
        task_id: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['task_name', 'action'],
      additionalProperties: false,
    },
  },
];

const toolActions = {
  get_status: 'get_status',
  list_equipment: 'list_equipment',
  list_tasks: 'list_tasks',
  get_context: 'get_context',
  list_shopping: 'list_shopping',
  get_history: 'get_history',
  add_equipment: 'add_equipment',
  update_equipment: 'update_equipment',
  deactivate_equipment: 'deactivate_equipment',
  reactivate_equipment: 'reactivate_equipment',
  sync_equipment: 'sync_equipment',
  add_task: 'add_task',
  suggest_tasks_for_equipment: 'suggest_tasks_for_equipment',
  mark_done: 'mark_done',
  update_task: 'update_task',
  deactivate_task: 'deactivate_task',
  reactivate_task: 'reactivate_task',
  update_context: 'update_context',
  add_shopping_item: 'add_shopping_item',
  log_history: 'log_history',
};

async function callSheet(action, params = {}) {
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: SECRET_TOKEN, action, ...params }),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`Apps Script HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok && data.error) throw new Error(data.error);
  return data;
}

function textResult(obj) {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
  };
}

async function runTool(name, rawArgs) {
  const action = toolActions[name];
  if (!action) throw new Error(`Unknown tool: ${name}`);

  const schema = toolArgSchemas[name];
  if (!schema) throw new Error(`No schema for tool: ${name}`);

  const args = schema.parse(rawArgs ?? {});

  const noParamActions = new Set([
    'get_status',
    'list_equipment',
    'list_tasks',
    'get_context',
    'list_shopping',
  ]);

  let params = {};
  if (!noParamActions.has(name)) {
    params = { ...args };
  }

  const result = await callSheet(action, params);
  return textResult(result);
}

/**
 * Factory: new MCP Server instance per SSE session (@modelcontextprotocol/sdk uses `Server`).
 */
function buildServer() {
  const server = new Server(
    { name: 'home-maintenance-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const args = request.params.arguments;
    try {
      return await runTool(toolName, args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: 'text', text: message }],
        isError: true,
      };
    }
  });

  return server;
}

const app = express();
app.use(express.json({ limit: '4mb' }));

app.get('/health', (req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

app.get('/sse', async (req, res) => {
  const transport = new SSEServerTransport('/messages', res);
  const sessionId = transport.sessionId;
  const server = buildServer();

  server.onclose = () => {
    sessions.delete(sessionId);
  };

  sessions.set(sessionId, { transport, server });

  try {
    await server.connect(transport);
  } catch (e) {
    sessions.delete(sessionId);
    const msg = e instanceof Error ? e.message : String(e);
    if (!res.headersSent) {
      res.status(500).end(msg);
    }
  }
});

app.post('/messages', async (req, res) => {
  const sessionId =
    typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
  if (!sessionId) {
    res.status(400).send('Missing sessionId');
    return;
  }

  const entry = sessions.get(sessionId);
  if (!entry) {
    res.status(404).send('Unknown session');
    return;
  }

  try {
    await entry.transport.handlePostMessage(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) {
      const msg = e instanceof Error ? e.message : String(e);
      res.status(500).end(msg);
    }
  }
});

app.listen(PORT, () => {
  console.log(`home-maintenance-mcp listening on port ${PORT}`);
});
