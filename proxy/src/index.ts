#!/usr/bin/env node
// The stdio MCP server Orca starts for agents (spec §3.1 contributes.mcpServers, §10): it holds no
// tokens and no Sentry logic, and forwards every tool call to the plugin's worker.
import { readFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createProxy } from './proxy.ts'
import { rendezvousDirs } from './worker-link.ts'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }

// Only cwd and HOME are relied on (§10.1): the cwd is the agent's worktree.
const proxy = createProxy({ dirs: rendezvousDirs(), cwd: process.cwd() })
const server = new Server({ name: 'sentry-for-orca', version }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: proxy.listTools() }))
server.setRequestHandler(CallToolRequestSchema, async (request) => proxy.callTool(request.params.name, request.params.arguments ?? {}))
server.onclose = () => proxy.close()
await server.connect(new StdioServerTransport())
