import { Rpc } from "@opencode/plugin/rpc"

const empty = { type: "object", additionalProperties: false } as const

export const BifrostRpc = Rpc.define({
  id: "bifrost.provider",
  methods: {
    state: {
      input: empty,
      output: {
        type: "object",
        properties: {
          connected: { type: "boolean" },
          keySource: { type: "string" },
          baseURL: { type: "string" },
          lastRefresh: { type: "number" },
          lastError: { type: "string" },
          refreshIntervalMs: { type: "number" },
          models: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                enabled: { type: "boolean" },
                context: { type: "number" },
                input: { type: "number" },
                output: { type: "number" },
                cost: { type: "string" },
                modalities: { type: "string" },
              },
              required: ["id", "name", "enabled"],
              additionalProperties: false,
            },
          },
        },
        required: ["connected", "keySource", "baseURL", "lastRefresh", "lastError", "refreshIntervalMs", "models"],
        additionalProperties: false,
      },
    },
    refresh: {
      input: empty,
      output: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          count: { type: "number" },
          baseURL: { type: "string" },
          error: { type: "string" },
        },
        required: ["ok", "count", "baseURL", "error"],
        additionalProperties: false,
      },
    },
    setModelEnabled: {
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          enabled: { type: "boolean" },
        },
        required: ["id", "enabled"],
        additionalProperties: false,
      },
      output: empty,
    },
    setSettings: {
      input: {
        type: "object",
        properties: {
          refreshIntervalMs: { type: "number" },
          baseURL: { type: "string" },
        },
        additionalProperties: false,
      },
      output: empty,
    },
  },
  events: {
    changed: { schema: empty },
  },
})
